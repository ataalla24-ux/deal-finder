const DAY_MS = 86400000;
const HOUR_MS = DAY_MS / 24;
const mediaId = entry => String(entry?.item?.id || '').trim();

// Only retain a count and a deadline. Neither the signed URL, the response
// headers nor any OCR verdict can grant access to evidence on another item.
function savedRetry(entry) {
  const retry = entry?.mediaRetry;
  if (!retry) return null;
  const until = typeof retry.until === 'string' ? Date.parse(retry.until) : NaN;
  const attempts = Number.isSafeInteger(retry.attempts) ? Math.min(6, Math.max(1, retry.attempts)) : 1;
  // Corrupt holds cannot authorize a download. The normal publication-age
  // cutoff still removes the row and this hold with it.
  const fallback = Date.parse(entry.item?.timestamp) + 7 * DAY_MS + 1;
  const deadline = Number.isFinite(until) ? until : fallback;
  return Number.isFinite(deadline) ? { attempts, until: new Date(deadline).toISOString() } : null;
}

export function mediaRetryDeferred(entry, now) {
  const retry = savedRetry(entry);
  return Boolean(retry && Date.parse(retry.until) > +now);
}

// Called only for a completed media attempt. AI-only budget deferrals and
// skipped runs must never increment the failure count or slide the deadline.
export function noteMediaAttempt(entry, evidence, now) {
  if (!mediaId(entry) || !evidence || mediaRetryDeferred(entry, now)) return;
  const providerUntil = typeof evidence.mediaRetryAt === 'string' ? Date.parse(evidence.mediaRetryAt) : NaN;
  if (!evidence.retryableFailure && !(providerUntil > +now)) {
    delete entry.mediaRetry;
    return;
  }
  const attempts = Math.min(6, (savedRetry(entry)?.attempts || 0) + 1);
  const refused = evidence.errors?.some(message => /media HTTP (?:401|403|429)\b/i.test(message));
  const wait = Math.min(DAY_MS, (refused ? 6 : 1) * HOUR_MS * 2 ** (attempts - 1));
  // Cap our own wait only. A longer provider deadline always wins.
  entry.mediaRetry = { attempts, until: new Date(Math.max(+now + wait, providerUntil || 0)).toISOString() };
}

function mediaUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password
      || !/(^|\.)(fbcdn\.net|cdninstagram\.com|instagram\.com)$/.test(url.hostname)
      || [...url.searchParams.keys()].some((key) => /access.?token|appsecret|authorization/i.test(key))) return '';
    return url.href;
  } catch { return ''; }
}

export function storedItem(item, child = false) {
  const result = {};
  for (const key of ['is_repost', 'isRepost', 'metaGraphIsRepost']) {
    if (item?.[key] === true) result[key] = true;
  }
  for (const key of ['id', 'username', 'caption', 'timestamp', 'media_type']) {
    if (typeof item?.[key] === 'string') result[key] = item[key];
  }
  if (['REELS','FEED','STORY'].includes(item?.media_product_type)) result.media_product_type=item.media_product_type;
  for (const key of ['permalink', 'media_url', 'thumbnail_url']) {
    const url = mediaUrl(item?.[key]);
    if (url) result[key] = url;
  }
  if (!child && Array.isArray(item?.children?.data)) {
    result.children = { data: item.children.data.map((entry) => storedItem(entry, true)) };
    // Never persist Meta paging URLs (they can contain the access token).
    if (item.children.incomplete || item.children.paging?.next) result.children.incomplete=true;
  }
  return result;
}

export function storedContext(context) {
  const result = {};
  for (const key of ['sourceType', 'sourceName']) {
    if (typeof context?.[key] === 'string') result[key] = context[key];
  }
  if (context?.account) {
    result.account = {};
    if (context.account.graphRotationReplacement===true) result.account.graphRotationReplacement=true;
    for (const key of ['username', 'name', 'displayName', 'category', 'accountType', 'verifiedVienna', 'foodFocused']) {
      const value = context.account[key];
      if (typeof value === 'string' || typeof value === 'boolean') result.account[key] = value;
    }
  }
  return result;
}

export function mergeMediaBacklog(entries, previous, now, maxAgeDays = 7) {
  const merged = [...entries];
  const live = new Map();
  for (const entry of entries) {
    const id = mediaId(entry);
    if (!live.has(id)) live.set(id, []);
    live.get(id).push(entry);
  }
  let resumed = 0, invalid = 0;
  const expiredIds = new Set(), attempted = new Set();
  for (const entry of Array.isArray(previous) ? previous : []) {
    const id = mediaId(entry);
    const published = Date.parse(entry?.item?.timestamp || '');
    if (!id || !Number.isFinite(published) || published > +now) { invalid++; continue; }
    if (+now - published > maxAgeDays * DAY_MS) {
      expiredIds.add(id);
      if (Date.parse(entry.mediaLastAttemptAt) <= +now) attempted.add(id);
      continue;
    }
    if (!live.has(id)) {
      const restored = { item: storedItem(entry.item), context: storedContext(entry.context) };
      live.set(id, [restored]);
      merged.push(restored);
      resumed += 1;
    }
    const retry = savedRetry(entry);
    // A profile and a hashtag may rediscover the same ID with different
    // expiring CDN signatures. Keep fresh metadata on every live copy.
    for (const match of live.get(id)) {
      match.mediaQueuedAt = entry.mediaQueuedAt;
      match.mediaLastAttemptAt = entry.mediaLastAttemptAt;
      if (retry && !(Date.parse(match.mediaRetry?.until) >= Date.parse(retry.until))) {
        match.mediaRetry = retry;
      }
    }
  }
  const retryDeferred = new Set(merged.filter(entry => mediaRetryDeferred(entry, now)).map(mediaId)).size;
  return { entries: merged, resumed, expired: expiredIds.size, expiredIds: [...expiredIds],
    expiredUnattempted: expiredIds.size - attempted.size, invalid, retryDeferred };
}

export function saveMediaBacklog(entries, cache, now, config, shouldAnalyzeEntry, shouldRetain) {
  // A single ranked copy ran. The preferred source context used for storage
  // may differ, so transfer only its attempt metadata, never its media proof.
  const attempts = new Map();
  for (const entry of entries) {
    const id = mediaId(entry), current = attempts.get(id);
    const at = Date.parse(entry?.mediaLastAttemptAt) || 0;
    const prior = Date.parse(current?.mediaLastAttemptAt) || 0;
    if (!current || at > prior || (at === prior && (Date.parse(entry?.mediaRetry?.until) || 0)
      > (Date.parse(current.mediaRetry?.until) || 0))) attempts.set(id, entry);
  }
  const pending = entries.filter((entry) => {
    const item = entry?.item;
    const evidence = item?._mediaEvidence || cache[item?.id];
    const published = Date.parse(item?.timestamp || '');
    if (!mediaId(entry) || !Number.isFinite(published) || published > +now
      || +now - published > config.maxOrganicAgeWithExpiryDays * DAY_MS
      || shouldRetain?.(entry) === false) return false;
    if (config.mediaProcessAll && (evidence?.reviewGap || evidence?.aiFailure?.needsReceipt)) return true;
    if (shouldAnalyzeEntry?.(entry) === false) return false;
    if (savedRetry(attempts.get(mediaId(entry)))) return true;
    return !evidence || evidence.aiPending || evidence.aiError || evidence.retryableFailure
      || evidence.warnings?.some((warning) => /tesseract timeout/i.test(warning));
  }).map((entry) => {
    const latest = attempts.get(mediaId(entry));
    const retry = savedRetry(latest);
    return {
      item: storedItem(entry.item), context: storedContext(entry.context),
      mediaQueuedAt: entry.mediaQueuedAt || now.toISOString(),
      mediaLastAttemptAt: latest.mediaLastAttemptAt || '',
      ...(retry && { mediaRetry: retry }),
    };
  }).filter((entry) => entry.item.media_url || entry.item.thumbnail_url || entry.item.children?.data?.length);
  const byId = new Map();
  for (const entry of pending) {
    const previous = byId.get(entry.item.id);
    if (!previous || (!previous.context.account?.verifiedVienna && entry.context.account?.verifiedVienna)) {
      byId.set(entry.item.id, entry);
    }
  }
  return [...byId.values()];
}
