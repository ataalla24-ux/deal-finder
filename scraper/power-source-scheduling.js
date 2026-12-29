const HOUR = 3600000;
const timestamp = value => Number.isFinite(Date.parse(value)) ? Date.parse(value) : 0;
const httpStatus = result => Number(result.httpStatus || String(result.error).match(/HTTP (\d{3})/)?.[1] || 0);

function cooldownFor(result, previous, now) {
  // An obsolete optional page is not a merchant-wide outage. Access denials
  // and throttles still pause the entire source, including alternate pages.
  const candidates = (result.pages?.length ? result.pages : [result]).filter(item => item.error);
  if (!candidates.length && result.status !== 'ok' && result.error) candidates.push(result);
  const failures = candidates
    .filter(item => result.status !== 'ok' || item.url === result.url || [401, 403, 429].includes(httpStatus(item)));
  if (!failures.length) return null;
  const statuses = failures.map(httpStatus);
  const blocked = statuses.some(status => status === 401 || status === 403);
  const missing = statuses.some(status => status === 404 || status === 410);
  const limited = statuses.includes(429);
  const local = failures.every(row => row.error === 'coupon-tools-unavailable' && !httpStatus(row) && !row.retryAt);
  // Old reports counted failed runner setups as repeated merchant outages.
  // Respect their existing deadline, but don't multiply the next real outage.
  const previousLocal = previous?.lastError === 'coupon-tools-unavailable' && ['source-error', 'local-tools-unavailable'].includes(previous.reason);
  const count = local || previousLocal ? 1 : Math.min(10, Math.max(0, Number(previous?.consecutiveFailures) || 0) + 1);
  const baseHours = blocked || missing ? 72 : limited ? 24 : 6;
  const delay = Math.min(7 * 24, baseHours * 2 ** (count - 1)) * HOUR;
  // A merchant's Retry-After is a minimum, even when longer than our backoff cap.
  const next = Math.max(+now + delay, ...failures.map(item => timestamp(item.retryAt)));
  return {
    consecutiveFailures: count,
    lastAttemptAt: now.toISOString(),
    nextRetryAt: new Date(next).toISOString(),
    reason: blocked ? 'access-denied' : missing ? 'missing-endpoint' : limited ? 'rate-limited' : local ? 'local-tools-unavailable' : 'source-error',
    lastError: result.error || failures[0].error,
  };
}

function withSeedMaintenance(source, result, priorMissing = []) {
  if (!source.officialFood) return result;
  const seeds = new Set([source.url, ...(source.seeds || []), ...(source.directOnlyPages || [])]);
  const missing = [];
  for (const url of seeds) {
    const pause = url === source.url ? result.cooldown : result.pageCooldowns?.[url];
    const observed = (result.pages || []).find(page => page.url === url);
    const missingRoot = [404, 410].includes(httpStatus(observed || (!result.pages?.length && result.url === url ? result : {})))
      || priorMissing.some(row => row.url === url);
    if (pause?.reason === 'missing-endpoint' && (url !== source.url || missingRoot)) {
      missing.push({ url, reason: 'missing-endpoint', lastAttemptAt: pause.lastAttemptAt,
        consecutiveFailures: pause.consecutiveFailures, nextRetryAt: pause.nextRetryAt });
    }
  }
  return missing.length ? { ...result, seedMaintenance: missing } : result;
}

export function prioritizePowerSources(sources) {
  const isFood = source => source.officialFood || ['essen', 'trinken', 'kaffee'].includes(source.category);
  return [...sources].sort((a, b) => Number(isFood(b)) - Number(isFood(a)));
}

export async function runScheduledPowerSource(source, previousReport, collect, now = new Date(), couponRuntime) {
  const sameMerchant = previousReport?.sources?.filter(item => item.source === source.name) || [];
  const previous = sameMerchant.find(item => item.url === source.url)
    || sameMerchant.find(item => ['access-denied', 'rate-limited'].includes(item.cooldown?.reason)
      || [401, 403, 429].includes(httpStatus(item)));
  const previousTime = timestamp(previousReport?.finishedAt);
  const cooldown = previous?.cooldown || (previous?.status === 'error' && previousTime
    ? cooldownFor(previous, null, new Date(previousTime)) : null);
  if (timestamp(cooldown?.nextRetryAt) > +now) {
    return withSeedMaintenance(source, {
      source: source.name, url: source.url, status: 'deferred',
      operationalStatus: 'cooldown', deals: 0, rows: [], durationMs: 0,
      ...(source.officialFood ? { sourceKind: 'official-food' } : {}),
      cooldown,
      ...(previous?.pageCooldowns ? { pageCooldowns: previous.pageCooldowns } : {}),
    }, previous?.seedMaintenance);
  }
  const pageCooldowns = Object.fromEntries(Object.entries(previous?.pageCooldowns || {})
    .filter(([, value]) => timestamp(value.nextRetryAt) > +now));
  // The Austrian coupon index only leads to media. Don't spend a request
  // when this runner cannot verify it. Keep prior merchant state unchanged.
  if (source.couponMedia === 'nordsee-at-v1' && couponRuntime?.available === false) {
    return withSeedMaintenance(source, {
      source: source.name, url: source.url, sourceKind: 'official-food', status: 'deferred',
      operationalStatus: 'coupon-tools-unavailable', error: 'coupon-tools-unavailable',
      deals: 0, rows: [], durationMs: 0, cooldown, pageCooldowns,
      localTools: { stage: /^(packages|ffmpeg|ffprobe|pdfimages|pdfinfo|pdftotext|pdftoppm|tesseract)$/.test(couponRuntime.stage)
        ? couponRuntime.stage : 'unknown', retryOnNextEligibleRun: true,
        missingPackages: (couponRuntime.missing || '').split(' ').filter(pkg => /^(ffmpeg|poppler-utils|tesseract-ocr(?:-deu|-eng)?)$/.test(pkg)) },
    }, previous?.seedMaintenance);
  }
  const previousDetailUrl = source.cashbackCampaigns ? previous?.pages?.findLast(page => page.url !== source.url)?.url : undefined;
  // Only a local PDF layout failure qualifies, and only on a later admitted
  // run. Provider denials, rate limits and transport failures never switch URL.
  // Retry the newly supported twelve-card CPDF template once. If structural
  // verification rejects a different fifteen-object sheet, keep the normal
  // single-image fallback on the next admitted run.
  const oldMaskLayout = previous?.pages?.some(page=>page.media?.some(asset=>
    asset.kind==='pdf' && asset.pdfLayout?.reason==='object-limit' && asset.pdfLayout.pages===1
      && asset.pdfLayout.objects===15 && !asset.pdfLayout.checkedComposite));
  const retryCouponImage = !oldMaskLayout && source.couponMedia==='nordsee-at-v1' && previous?.url===source.url
    && cooldown?.reason==='source-error' && cooldown.lastError==='unsupported-coupon-pdf-layout'
    && timestamp(cooldown.nextRetryAt)>0;
  const result = await collect({ ...source, pageCooldowns, ...(previousDetailUrl ? { previousDetailUrl } : {}),
    ...(retryCouponImage ? { retryCouponImage:true } : {}) });
  for (const page of result.pages || []) {
    if (page.status === 'ok') delete pageCooldowns[page.url];
    else if (page.error && page.url !== source.url && ![401, 403, 429].includes(httpStatus(page))) {
      const pause = cooldownFor(page, previous?.pageCooldowns?.[page.url], now);
      if (pause) pageCooldowns[page.url] = pause;
    }
  }
  return withSeedMaintenance(source, { ...result, ...(Object.keys(pageCooldowns).length ? { pageCooldowns } : {}),
    cooldown: cooldownFor(result, cooldown, now) });
}
