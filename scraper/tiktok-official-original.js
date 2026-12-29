// Read only the single public original identified by the API. Never load a
// script, player, media file, redirect, suggested video or authenticated feed.
import { TikTokApiError } from './tiktok-official-http.js';
import { load } from 'cheerio';
import robotsParser from 'robots-parser';
import { createHash } from 'node:crypto';
import { createTikTokOriginalInspections } from './tiktok-original-inspections.js';
import { tikTokPublicOnlyAccess } from './tiktok-search-discovery.js';
import { assessOriginalOffer } from './tiktok-official-offer.js';

const origin = 'https://www.tiktok.com';
const robotsUrl = origin + '/robots.txt';
const userAgent = 'FreeFinder/1.0 (+https://freefinder.at)';
const day = 86400000;
const urlPattern = /^https:\/\/www\.tiktok\.com\/@([a-zA-Z0-9._-]{2,40})\/video\/([1-9]\d{15,21})$/;
const checksKey = id => createHash('sha256').update(id).digest('hex').slice(0,32);
function identity(url) {
  const match = typeof url === 'string' && urlPattern.exec(url);
  if (!match || match[0] !== url || match[1].includes('..') || match[1].endsWith('.') ||
      /^(?:freefinder(?:at|wien)?|.*vorteilsclub.*)$/i.test(match[1].replace(/[._-]/g,''))) return;
  return { handle: match[1].toLowerCase(), id: match[2] };
}
function isPublic(item) {
  const restricted = (data, keys) => keys.some(k => data?.[k] != null && ![false,0,'0','false'].includes(data[k]));
  return (item?.privateItem === false || item?.privacyLevel === 'PUBLIC_TO_EVERYONE') &&
    (!('privacyLevel' in item) || item.privacyLevel === 'PUBLIC_TO_EVERYONE') &&
    !restricted(item, ['privateItem','isPrivate','secret','friendOnly','friendsOnly','isFriendsOnly',
      'followersOnly','followerOnly','isFollowersOnly','onlyFriends','isAdOnly','isDeleted']) &&
    !restricted(item.author,['privateAccount','isPrivate','secret']);
}

export function parseOfficialOriginal(html, url, now) {
  const expected = identity(url);
  const invalid = { status:'unverified' };
  if (!expected || !Number.isFinite(+now) || typeof html !== 'string' || html.length > 2_097_152) return invalid;
  const $ = load(html);
  if (/(?:security verification|verify (?:that )?you|captcha|sicherheitsüberprüfung|access denied|log in to tiktok|anmelden bei tiktok)/i.test($('title').text())
    || $('#captcha_container, #captcha-verify-container, iframe[src*="captcha"], form[action*="/login"]').length)
    return { status:'access-denied' };
  const same = value => typeof value === 'string' && value.replace(/\/$/,'').toLowerCase() === url.toLowerCase();
  for (const tag of $('head link[rel~="canonical"],head meta[property="og:url"]')) {
    if (!same($(tag).attr('href') || $(tag).attr('content'))) return {status:'mismatch'};
  }
  const candidates = [];
  for (const name of ['__UNIVERSAL_DATA_FOR_REHYDRATION__','SIGI_STATE']) {
    const script = $('script[id="' + name + '"]');
    if (!script.length) continue;
    if (script.length !== 1) return invalid;
    let data;
    try { data = JSON.parse(script.text()); } catch { return invalid; }
    const detail = data?.__DEFAULT_SCOPE__?.['webapp.video-detail'];
    if (name !== 'SIGI_STATE' && detail?.statusCode != null && ![0,'0'].includes(detail.statusCode)) return invalid;
    const item = name === 'SIGI_STATE' ? data?.ItemModule?.[expected.id] : detail?.itemInfo?.itemStruct;
    if (!item) return invalid;
    const owner = typeof item.author === 'string' ? item.author : item.author?.uniqueId;
    if (item.id !== expected.id || typeof owner !== 'string' || owner.toLowerCase() !== expected.handle)
      return { status:'mismatch' };
    if (!isPublic(item)) return { status:'restricted' };
    candidates.push({ caption:item.desc, createTime:item.createTime });
  }
  if (!candidates.length) return invalid;
  const {caption,createTime} = candidates[0];
  if (!candidates.every(c => c.caption === caption && String(c.createTime) === String(createTime))) return {status:'mismatch'};
  if (!['string','number'].includes(typeof createTime) || !/^[1-9]\d{9}$/.test(String(createTime))
      || Number(createTime)*1000 > +now) return {status:'undated'};
  if (+now - Number(createTime)*1000 > 7*day) return {status:'old'};
  if (typeof caption !== 'string' || !caption.trim() || caption.length > 1800 || !caption.isWellFormed()) return {status:'no-caption'};
  return {status:'read',post:{ url, caption:caption.trim(), createTime:Number(createTime) }};
}

export function originalHistory(previous, now) {
  const input = previous?.originalChecks;
  if (input === undefined) return {};
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length > 2000)
    throw Error('invalid-original-history');
  const retained = {};
  for (const [hash,entry] of Object.entries(input)) {
    const {at,until,unresolvedAttempts} = entry || {};
    if (!/^[a-f0-9]{32}$/.test(hash) || !Number.isSafeInteger(at) || at > +now || at <= 0 ||
        (unresolvedAttempts !== undefined && (!Number.isSafeInteger(unresolvedAttempts) || unresolvedAttempts < 1 || unresolvedAttempts > 3)) ||
        !Number.isSafeInteger(until) || until > at+7*day || until < at)
      throw Error('invalid-original-history');
    if (at+7*day > +now) retained[hash] = {at,until,...(unresolvedAttempts && {unresolvedAttempts})};
  }
  return retained;
}

export async function inspectApiOriginals({rows, now, prior, client, browserReport, wait, limit, requests}) {
  const stats = {status:'no-links', records:0, available:rows.length, deferred:rows.length, outcomes:{}, location:{}, validity:{}, offers:0};
  const increment = (field,key) => { stats[field][key] = (stats[field][key] || 0)+1; };
  if (!rows.length) return stats;
  if (client.paused('embed') || !browserReport?.apiDiscovery || !browserReport.searchDiscovery ||
      tikTokPublicOnlyAccess(browserReport, now).publicNextRetryAt) {
    stats.status = 'paused';
    return stats;
  }
  const inspections = createTikTokOriginalInspections(browserReport.originalInspections,{now});
  const eligible = rows.filter(row => identity(row.url) && !(prior[checksKey(row.id)]?.until > +now) && !inspections.deferred(row.url))
    .sort((a,b) => (prior[checksKey(a.id)]?.at || 0) - (prior[checksKey(b.id)]?.at || 0));
  stats.cached = rows.length-eligible.length;
  if (limit < 2 || !eligible.length) return stats;
  try {
    const robots = await client.publicDocument(robotsUrl, userAgent, limit >= 3 ? wait : undefined);
    if (!robots || !/^user-agent\s*:/im.test(robots)) { stats.status = 'robots-unavailable'; return stats; }
    const policy = robotsParser(robotsUrl, robots);
    const interval = Math.max(1500,(policy.getCrawlDelay(userAgent)||0)*1000);
    if (!Number.isFinite(interval) || interval > 30000) { stats.status='robots-deferred'; return stats; }
    if (policy.isAllowed(origin+'/oembed',userAgent) === true) stats.embedDelay = interval;
    stats.status = 'completed';
    for (const row of eligible) {
      if ((requests.original||0)+(requests.robots||0)+(requests.embed||0) >= limit) break;
      if (policy.isAllowed(row.url,userAgent) !== true) { increment('outcomes','robots-disallowed'); continue; }
      await wait(interval);
      // A retry can fail before the parser runs. It must remain in the
      // encrypted continuation even if an older check exists for the ID.
      row.inspected = false;
      const html = await client.publicDocument(row.url,userAgent);
      const result = html === null ? {status:'unavailable'} : parseOfficialOriginal(html,row.url,now);
      let outcome = result.status;
      // Only a dated original counts as processed. Keep failed attempts
      // distinct from verified, expired and non-offer records.
      // Old publication time alone does not establish an expired offer.
      // Retain the private reference under its existing retry policy.
      if (outcome === 'access-denied') client.stopPublic();
      if (result.post) {
        if (row.createTime && row.createTime !== result.post.createTime) {
          outcome = 'mismatch';
          row.conflict = true;
        } else {
          const checked = assessOriginalOffer(result.post,now);
          stats.records++;
          row.inspected = true;
          if (checked.offer) stats.offers++;
          increment('location',checked.location);
          increment('validity',checked.validity);
          outcome = checked.status;
          if (outcome === 'eligible') {
            row.caption = result.post.caption;
            row.createTime = result.post.createTime;
          }
        }
      }
      increment('outcomes',outcome);
      // Persist only opaque retry keys. A confirmed candidate must survive
      // review failures and will be deduplicated by the actual outbox.
      const key = checksKey(row.id);
      // Repeated inconclusive reads otherwise consume the same seven slots
      // twice a day. Keep the original queued and cool off for 1h, 24h, 48h.
      const unresolvedAttempts = ['unverified','mismatch','undated','no-caption'].includes(outcome)
        ? Math.min(3,(prior[key]?.unresolvedAttempts || 0)+1) : 0;
      const ttl = unresolvedAttempts ? [0,day/24,day,2*day][unresolvedAttempts]
        : ['old','expired','restricted'].includes(outcome) ? 7*day
        : ['no-offer','no-vienna','unconfirmed','future'].includes(outcome) ? day/4 : outcome==='eligible' ? 0 : day/24;
      if (prior[key] || Object.keys(prior).length < 2000)
        prior[key] = {at:+now,until:+now+ttl,...(unresolvedAttempts && {unresolvedAttempts})};
    }
    if (stats.outcomes['robots-disallowed'] && !requests.original) stats.status = 'robots-disallowed';
    else if (['mismatch','unverified','undated','invalid'].some(reason=>stats.outcomes[reason])) stats.status='partial';
  } catch (e) {
    stats.status = e instanceof TikTokApiError ? e.reason : 'invalid-data';
    if (e instanceof TikTokApiError && e.document) stats.document = e.document;
  }
  stats.deferred = Math.max(0,rows.length-(requests.original||0));
  return stats;
}
