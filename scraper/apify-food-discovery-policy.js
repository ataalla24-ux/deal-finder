import { createHash } from 'node:crypto';
import { RUN_CAP_USD } from './apify-discovery-client.js';
import { normalizeApifyItem, realPostTimestamp } from './import-apify-instagram-deals.js';
import { discoveryRejection, isVorteilsclubDeal, VORTEILSCLUB_REJECTION } from './deal-discovery-policy.js';
import { getAdFoodBenefitRejection, isFoodDrinkSource } from './food-discovery-utils.js';
import { canonicalInstagramPostKey } from './deal-evidence-utils.js';
import { evaluateInstagramOfferTiming } from './instagram-ai-validity-utils.js';
import { parseExpiryShape } from './expiry-utils.js';
import { relativeCaptionValidity } from '../apify/instagram-vienna-food-offers/src/validity-utils.js';
import { concreteFoodOfferTitle, socialOfferDisplayText } from './offer-title-utils.js';
import { ambiguousFoodOffer, isSocialRepost, organicFoodPhrase, socialFoodDraft } from './social-food-signals.js';
import { isViennaFoodGuide, moderatedFoodBloggers } from './instagram-food-bloggers.js';
import { coverageUsername } from './instagram-daily-coverage.js';
import { moderationReasonForDeal } from './deal-moderation-utils.js';

export const DAY = 86_400_000;
export const MIN_SCAN_SPACING_MS = 6 * 3_600_000;
export const TAGS = ['wienfood', 'viennafood', 'esseninwien', 'wienisst', 'gratiswien', 'wienkaffee', 'neueroeffnungwien', 'wienpizza'];
export const LIMITS = Object.freeze({ profiles: 22, hashtags: 4, perSource: 1, posts: 26, ocrPosts: 8, dailyUsd: 0.15, cycleUsd: 4.65 });
const handle = value => String(value || '').replace(/^@/, '').toLowerCase();
const plain = value => String(value || '').replace(/#[\p{L}\p{N}_]+/gu, ' ').trim();
const vienna = value => /\b(?:wien|vienna|1(?:0[1-9]|1\d|2[0-3])0)\b/i.test(value);

export function discoverySources(watchlist = {}, registry = {}, graph = {}, now = new Date()) {
  const registered = new Map((registry.accounts || []).map(a => [handle(a.username), a]));
  const profiles = new Map();
  for (const row of watchlist.accounts || []) {
    const username = handle(row.username);
    const known = registered.get(username);
    if (!/^[a-z0-9_.]{1,30}$/.test(username) || isVorteilsclubDeal({ username }) || known?.blockedByModeration || row.category === 'drinks') continue;
    if (!isFoodDrinkSource({ ...row, description: row.note })) continue;
    profiles.set(username, {
      key: `profile:${username}`, kind: 'profile', username,
      url: `https://www.instagram.com/${username}/`, priority: Number(row.priority) || 0,
    });
  }
  // Only independently evidenced, previously approved Vienna food merchants can
  // fill unused watchlist slots. An account mention or a fresh verification of
  // an old post alone does not establish current activity.
  const fresh = value => { const t = Date.parse(value); return t <= +now && t >= +now - 7 * DAY; };
  const watchHandles = new Set((watchlist.accounts || []).map(row => handle(row.username)));
  for (const post of graph.posts || []) {
    const username = handle(post.ownerUsername), known = registered.get(username);
    if (!known || !/^[a-z0-9_.]{1,30}$/.test(username) || isVorteilsclubDeal({ username }) || known.blockedByModeration || known.accountType !== 'merchant'
        || !known.viennaVerified || !(known.manualApprovedDeals > 0) || !(known.foodDrinkHits > 0)
        || !known.topCategories?.some(c => ['essen', 'kaffee', 'food'].includes(c.value))
        || post.sourceAccountType !== 'merchant' || post.isRepost !== false || post.blockingReason
        || post.sourcePublishedAtSource !== 'instagram-graph-timestamp' || !post.sourceTypes?.includes('account')
        || !post.postKey || post.postKey !== canonicalInstagramPostKey(post.url)
        || !fresh(post.sourcePublishedAt) || !fresh(post.verifiedAt)) continue;
    if (!profiles.has(username) && watchHandles.has(username)) continue;
    const row = profiles.get(username) || { key: `profile:${username}`, kind: 'profile', username,
      url: `https://www.instagram.com/${username}/`, priority: 0 };
    row.verifiedMerchant = true;
    profiles.set(username, row);
  }
  return [...profiles.values(), ...TAGS.map(tag => ({ key: `hashtag:${tag}`, kind: 'hashtag', url: `https://www.instagram.com/explore/tags/${tag}/`, priority: 0 }))];
}

export function selectDiscoverySources(pool, state, now = new Date()) {
  const available = pool.filter(s => !(Date.parse(state.sources?.[s.key]?.retryAt) > +now));
  const ordered = kind => available.filter(s => s.kind === kind).sort((a, b) =>
    (Date.parse(state.sources?.[a.key]?.lastAttemptAt) || 0) - (Date.parse(state.sources?.[b.key]?.lastAttemptAt) || 0)
    || b.priority - a.priority || a.key.localeCompare(b.key));
  return [...ordered('profile').slice(0, LIMITS.profiles), ...ordered('hashtag').slice(0, LIMITS.hashtags)];
}

const object = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const instant = value => typeof value === 'string' && value.endsWith('Z') ? Date.parse(value) : NaN;
const waiting = (deadline, now) => deadline != null && deadline !== '' && !(instant(deadline) <= +now);
const unavailable = row => row?.blockedByModeration || row?.isPrivate || row?.private || row?.is_private;

function graphHold(meta, name, now, tag = false) {
  const failures = tag ? meta.sourceFailures.hashtags : meta.sourceFailures.accounts;
  if (!tag && waiting(meta.accountRetryAfter[name], now)) return true;
  if (!Object.hasOwn(failures, name)) return false;
  const failure = failures[name];
  // Graph keeps a 30-day minimum on code 110, including older stored receipts.
  if (!(instant(failure?.cooldownUntil) <= +now) || !(instant(failure?.lastAt) <= +now)) return true;
  return String(failure.code) === '110' && instant(failure.lastAt) + 30 * DAY > +now;
}

function blockedProfile(name, moderation) {
  const url = 'https://www.instagram.com/' + name + '/';
  if (moderationReasonForDeal({ brand: '@' + name, url }, moderation)) return true;
  for (const entry of moderation.blockedUrls) {
    try {
      const target = new URL(typeof entry === 'string' ? entry : entry.url || entry.value, url);
      if (!/^(?:www\.|m\.)?instagram\.com$/i.test(target.hostname)) continue;
      const account = decodeURIComponent(target.pathname).match(/^\/(?:_u\/)?@?([a-z0-9._]+)\/?$/i);
      if (account && handle(account[1]) === name) return true;
    } catch { return true; }
  }
  return moderation.blockedProviders.some(row => {
    const key = handle(typeof row === 'string' ? row : row?.provider || row?.value).trim();
    return !key || name === key || name.startsWith(key + '.') || name.startsWith(key + '_');
  });
}

// A public hashtag can also return a post from a held profile. Never use
// the hashtag result to fetch that profile's media during the hold.
export function discoveryPostHold(raw, { moderation, meta, state, now }) {
  const name = coverageUsername(raw.ownerUsername);
  if (unavailable(raw) || unavailable(raw.owner)) return 'private-or-blocked-account';
  if (meta && (!name || graphHold(meta, name, now) || waiting(state.sources?.['profile:' + name]?.retryAt, now)))
    return 'source-unavailable';
  if (moderation && (blockedProfile(name, moderation) || moderationReasonForDeal({
    url: raw.url || raw.postUrl, brand: name, description: raw.caption,
  }, moderation))) return 'moderation-blocked-post';
  return '';
}

// Use only existing local receipts. A missing state file is not proof of
// uncovered accounts. A failed, private or moderated source is never a gap.
export function planDiscoverySources({ watchlist, registry, graph, moderation, meta, state, now = new Date() }) {
  const coverage = { status: 'unavailable', considered: 0, addedGuides: 0, verifiedMerchants: 0,
    blocked: 0, metaHeld: 0, apifyHeld: 0, apifyRecent: 0, metaChecked24h: 0, gaps: 0 };
  const updated = instant(meta?.updatedAt);
  if (!Array.isArray(watchlist?.accounts) || !Array.isArray(registry?.accounts)
      || !Array.isArray(graph?.posts) || !object(state?.sources)
      || !['blockedProviders', 'blockedUrls', 'hiddenDeals', 'blockedIds', 'blockedText'].every(k => Array.isArray(moderation?.[k]))
      || meta?.version !== 4 || !(updated <= +now && updated > +now - DAY)
      || !object(meta.accountPerformance) || !Object.keys(meta.accountPerformance).length
      || !object(meta.accountRetryAfter) || !object(meta.sourceFailures?.accounts) || !object(meta.sourceFailures?.hashtags)
      || !object(meta.dailyCoverage?.attemptedAt)) return { pool: [], coverage };
  coverage.status = 'available';
  const catalog = discoverySources(watchlist, registry, graph, now);
  const existing = new Set([...watchlist.accounts, ...catalog].map(row => handle(row.username)));
  const blocked = new Set([...registry.accounts, ...watchlist.accounts].filter(unavailable).map(row => handle(row.username)));
  for (const seed of moderatedFoodBloggers(moderation)) {
    const name = coverageUsername(seed.username);
    // New guides are editorial leads only. Never override an excluded
    // watchlist entry or give a guide the approval status of a merchant.
    if (!name || existing.has(name) || !isViennaFoodGuide(seed) || isVorteilsclubDeal(seed)) continue;
    existing.add(name);
    catalog.push({ key: 'profile:' + name, kind: 'profile', username: name, priority: 0,
      url: 'https://www.instagram.com/' + name + '/' });
    coverage.addedGuides++;
  }
  const pool = catalog.filter(source => {
    const previous = state.sources[source.key];
    if (source.kind === 'hashtag') {
      return !waiting(previous?.retryAt, now) && !graphHold(meta, source.key.slice(8), now, true)
        && !moderationReasonForDeal({ url: source.url }, moderation);
    }
    const name = source.username;
    coverage.considered++;
    if (source.verifiedMerchant) coverage.verifiedMerchants++;
    const omit = reason => { coverage[reason]++; return false; };
    if (coverageUsername(name) !== name || blocked.has(name) || name === 'freefinder.at'
        || blockedProfile(name, moderation)) return omit('blocked');
    const performance = meta.accountPerformance[name];
    const success = instant(performance?.lastRunAt);
    const attempt = meta.dailyCoverage.attemptedAt[name];
    if (graphHold(meta, name, now) || unavailable(performance)
        || (Object.hasOwn(meta.accountPerformance, name) && !(success <= +now))
        || (attempt != null && !(instant(attempt) <= success))) return omit('metaHeld');
    if (waiting(previous?.retryAt, now)) return omit('apifyHeld');
    if (success >= +now - DAY) return omit('metaChecked24h');
    if (previous?.lastAttemptAt && !(instant(previous.lastAttemptAt) < +now - DAY)) return omit('apifyRecent');
    coverage.gaps++;
    return true;
  });
  return { pool, coverage };
}

export function discoveryPlanStillEligible(sources, pool, state, now) {
  if (!Array.isArray(sources) || !sources.length || waiting(state.retryAt, now)) return false;
  const available = new Map(pool.map(row => [row.key, row]));
  const matches = sources.every(row => {
    const current = available.get(row?.key);
    return current && available.delete(row.key) && current.username === row.username
      && current.url === row.url && current.kind === row.kind;
  });
  return matches && ['profile', 'hashtag'].every(kind =>
    sources.filter(row => row.kind === kind).length <= LIMITS[kind + 's']);
}

export function reservationReason(state, budget, runKey, now = new Date(), purpose = 'scan') {
  if (!['scan', 'hashtag-test', 'profile-test'].includes(purpose)) return 'invalid-purpose';
  if (!budget.allowed) return budget.reason;
  if (waiting(state.retryAt, now)) return 'channel-cooldown';
  const reservations = state.reservations || [];
  if (reservations.some(r => r.key === runKey)) return 'workflow-already-reserved';
  if (purpose === 'hashtag-test') {
    if (budget.runCapUsd !== .01) return 'invalid-validation-cap';
    if (state.hashtagValidationReservedAt) return 'hashtag-validation-already-reserved';
  } else if (purpose === 'profile-test') {
    if (budget.runCapUsd !== RUN_CAP_USD) return 'invalid-validation-cap';
    if (state.profileValidationReservedAt) return 'profile-validation-already-reserved';
  } else if (reservations.some(r => +now - Date.parse(r.at) < MIN_SCAN_SPACING_MS)) return 'minimum-six-hour-spacing';
  const day = now.toISOString().slice(0, 10);
  const sum = rows => rows.reduce((n, r) => n + Number(r.capUsd), 0);
  if (reservations.some(r => !Number.isFinite(r.capUsd) || r.capUsd < 0 || !Number.isFinite(Date.parse(r.at)))) return 'invalid-budget-ledger';
  if (sum(reservations.filter(r => r.at.startsWith(day))) + budget.runCapUsd > LIMITS.dailyUsd + 1e-9) return 'daily-budget-reserved';
  if (sum(reservations.filter(r => Date.parse(r.at) >= Date.parse(budget.cycle.startAt))) + budget.runCapUsd > LIMITS.cycleUsd + 1e-9) return 'cycle-budget-reserved';
  return '';
}

export function postIdentity(raw) {
  return canonicalInstagramPostKey(raw?.url || raw?.postUrl || '');
}

export function postFingerprint(raw) {
  const images = [raw.displayUrl, ...(raw.childPosts || []).map(p => p.displayUrl)]
    .filter(Boolean).map(url => { try { return new URL(url).pathname; } catch { return ''; } }).sort();
  return createHash('sha256').update(JSON.stringify([
    String(raw.caption || '').trim(), images, realPostTimestamp(raw).iso,
    raw.locationName || '', handle(raw.ownerUsername),
  ])).digest('hex');
}

function nonViennaRejection(signal, location) {
  if (!vienna(signal) && /\b(?:in|aus|nach|to)\s+(?:graz|linz|salzburg|innsbruck|berlin|muenchen|münchen|munich)\b/i.test(signal)) {
    return 'non-vienna-offer-text';
  }
  if (/\b(?:graz|linz|salzburg|innsbruck|berlin|muenchen|münchen|munich)\b/i.test(location) && !vienna(location)) {
    return 'non-vienna-location';
  }
  return '';
}

export function earlyPostRejection(raw, now = new Date(), registry = {}) {
  if (unavailable(raw) || unavailable(raw?.owner)) return 'private-or-blocked-account';
  if (isVorteilsclubDeal(raw) || isVorteilsclubDeal(raw?.postUrl)) return VORTEILSCLUB_REJECTION;
  if (!postIdentity(raw)) return 'missing-post-url';
  if (handle(raw.ownerUsername) === 'freefinder.at') return 'own-promotional-repost';
  if (isSocialRepost(raw)) return 'non-original-repost';
  const ambiguity = ambiguousFoodOffer(raw.caption);
  if (ambiguity) return ambiguity;
  const date = Date.parse(realPostTimestamp(raw).iso);
  if (!Number.isFinite(date)) return 'missing-real-post-date';
  if (date > +now + 600_000) return 'future-post-date';
  if (date < +now - 7 * DAY) return 'post-older-than-seven-days';
  if ((registry.accounts || []).some(a => handle(a.username) === handle(raw.ownerUsername) && unavailable(a))) return 'moderation-blocked-account';
  return discoveryRejection(String(raw.caption || ''))
    || (/\b(?:gewinnspiel|verlosung|giveaway)\b/i.test(raw.caption || '') ? 'giveaway' : '')
    || nonViennaRejection(plain(raw.caption), plain(raw.locationName));
}

// Calendar dates refer to Vienna, not the runner's UTC midnight (also across DST).
function viennaBoundary(date, end) {
  if (!date) return '';
  const day = new Date(date).toISOString().slice(0, 10);
  const target = Date.parse(`${day}T${end ? '23:59:59.999' : '00:00:00.000'}Z`);
  let utc = target;
  const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Vienna', timeZoneName: 'longOffset' });
  for (let i = 0; i < 2; i++) {
    const zone = fmt.formatToParts(new Date(utc)).find(p => p.type === 'timeZoneName')?.value || '';
    const match = zone.match(/GMT([+-])(\d{2}):(\d{2})/);
    if (!match) throw new Error('unknown-vienna-offset');
    const minutes = (Number(match[2]) * 60 + Number(match[3])) * (match[1] === '+' ? 1 : -1);
    utc = target - minutes * 60_000;
  }
  return new Date(utc).toISOString();
}

export function classifyDiscoveryPost(raw, { now = new Date(), registry = {}, ocrText = '' } = {}) {
  const reject = earlyPostRejection(raw, now, registry);
  if (reject) return { deal: null, rejectReason: reject };
  const username = handle(raw.ownerUsername);
  const account = (registry.accounts || []).find(a => handle(a.username) === username);
  const signal = [plain(raw.caption), plain(ocrText)].filter(Boolean).join('\n');
  const ambiguity = ambiguousFoodOffer(signal);
  if (ambiguity) return { deal: null, rejectReason: ambiguity };
  if (/\b(?:kein\w*|nicht|no|not)\s+(?:1\s*[+&]\s*1|2\s*(?:für|fuer|for)\s*1|bogo)\b/i.test(signal)) {
    return { deal: null, rejectReason: 'negated-offer' };
  }
  // Only a complete original caption can supply a new product phrase.
  // Preserve all exclusions, terms, evidence and the existing OCR path.
  const offer = !ocrText && organicFoodPhrase(raw.caption);
  const phrase = offer && signal.includes(offer.evidence) ? offer : null;
  const foodCheck = text => getAdFoodBenefitRejection(text.replace(/\bBurgers\b/gi, 'Burger').replace(/\bKaffees\b/gi, 'Kaffee'));
  let foodReason = foodCheck(signal);
  if (phrase && ['no-consumer-food-benefit','non-food-ad'].includes(foodReason))
    foodReason = foodCheck(signal.replace(phrase.evidence, phrase.alias));
  if (foodReason) return { deal: null, rejectReason: foodReason };
  const location = plain(raw.locationName);
  const trusted = account?.accountType === 'merchant' && account.viennaVerified === true;
  const foreign = nonViennaRejection(signal, location);
  if (foreign) return { deal: null, rejectReason: foreign };
  if (!vienna(location) && !vienna(signal) && !trusted) return { deal: null, rejectReason: 'missing-vienna-evidence' };
  const published = realPostTimestamp(raw).iso;
  const timing = evaluateInstagramOfferTiming({ signal, pubDate: published, now, maxAgeDays: 7 });
  const relative = relativeCaptionValidity(signal, now, published);
  const captionDate = parseExpiryShape(plain(raw.caption), { now, referenceDate: new Date(published) });
  const until = viennaBoundary(relative?.validUntil || timing.offerWindow?.endDate || captionDate.validUntil || captionDate.validOn, true);
  const from = viennaBoundary(relative?.validFrom || timing.offerWindow?.startDate || captionDate.validFrom || captionDate.validOn, false);
  if (timing.yesterdayOnly || (until && Date.parse(until) < +now)) return { deal: null, rejectReason: 'expired-offer' };
  const bogo = phrase?.type === 'bogo' || /\b(?:1\s*[+&]\s*1|2\s*(?:für|fuer|for)\s*1|bogo)\b/i.test(signal);
  const benefitText = signal
    .replace(/\b(?:gluten|sugar|lactose|dairy|alcohol|caffeine|cruelty|plastic|smoke|fat|nut|gmo)[- ]free\b/gi, '')
    .replace(/\b(?:gratis|kostenlos\w*|free)\s+(?:wifi|wlan|parking|lieferung|versand|shipping|delivery)\b/gi, '');
  const free = phrase?.type === 'gratis' || /\b(?:gratis|kostenlos\w*|geschenkt|free|umsonst)\b/i.test(benefitText);
  const result = normalizeApifyItem({
    url: raw.url || raw.postUrl, postPublishedAt: published,
    caption: signal, description: signal, ownerUsername: username, ownerFullName: raw.ownerFullName,
    locationText: vienna(location) ? location : '', offerKind: bogo ? 'bogo' : free ? 'free' : 'discount',
    validUntil: until, validFrom: from, explicitValidityDetected: Boolean(until),
    ...(trusted ? { viennaEvidence: { type: 'merchant-registry', values: [username] } } : {}),
  }, { now });
  if (!result.deal) return result;
  // Keep the paid quantity visible. A later reader must not infer a free
  // single item from "buy one pizza, get one free".
  const phraseTitle = phrase?.type === 'bogo' ? '1+1 – ' + phrase.evidence : phrase?.evidence;
  const title = (trusted && !ocrText && socialFoodDraft(raw.caption)?.title) || phraseTitle
    || concreteFoodOfferTitle(signal) || result.deal.title;
  const qualityScore = Math.min(95, (bogo || free ? 80 : 65) + (until ? 5 : 0) + (trusted || vienna(location) ? 5 : 0));
  const expires = until || new Date(Date.parse(published) + 3 * DAY).toISOString();
  if (Date.parse(expires) <= +now) return { deal: null, rejectReason: 'review-window-ended' };
  return { rejectReason: '', deal: {
    ...result.deal, title, expires, validUntil: expires, qualityScore, votes: 0,
    validFrom: from,
    expirySource: until ? 'social-post-content-date' : 'post-age-review-ttl',
    expiryEstimated: !until,
    description: socialOfferDisplayText(plain(raw.caption), ocrText),
    hot: false, reviewRequired: true, reviewTier: 'review',
    originSource: 'Apify 2 Vienna Food Discovery', discoveredBy: 'apify2-profile-hashtag',
    originalCaption: String(raw.caption || '').slice(0, 12_000), ocrText: String(ocrText || '').slice(0, 4000),
    contentHash: postFingerprint(raw),
    evidenceNote: ocrText ? 'Caption and local OCR; human verification required.' : 'Public post; human verification required.',
  } };
}

export function mergeDiscoveryPending(previous, fresh, rejectedKeys = [], now = new Date()) {
  const byPost = new Map();
  const rejected = new Set(rejectedKeys);
  for (const deal of [...previous, ...fresh]) {
    const key = postIdentity(deal);
    if (isSocialRepost(deal) || ambiguousFoodOffer(deal.originalCaption || deal.caption)) continue;
    if (!key || isVorteilsclubDeal(deal) || rejected.has(key) || Date.parse(deal.expires) <= +now || !Number.isFinite(Date.parse(deal.expires))) continue;
    const old = byPost.get(key);
    // Keep first observation; re-fetching never extends an unconfirmed offer's TTL.
    byPost.set(key, { ...deal, discoveredAt: old?.discoveredAt || deal.discoveredAt,
      ...(old?.expiryKind === 'review-ttl' && deal.expiryKind === 'review-ttl'
        ? { expires: old.expires, validUntil: old.validUntil } : {}) });
  }
  const hashes = new Set();
  return [...byPost.values()].sort((a, b) => b.qualityScore - a.qualityScore).filter(d => {
    if (d.contentHash && hashes.has(d.contentHash)) return false;
    if (d.contentHash) hashes.add(d.contentHash);
    return true;
  });
}
