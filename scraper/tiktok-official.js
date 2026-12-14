import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { officialClient, groups, TikTokApiError } from './tiktok-official-http.js';
import { inspectApiOriginals, originalHistory } from './tiktok-official-original.js';
import { collectCommercial } from './tiktok-official-commercial.js';
import { collectDiscovery } from './tiktok-official-discovery.js';
import { collectDisplay } from './tiktok-official-display.js';
import { collectBusiness } from './tiktok-official-business.js';
import { tikTokPublicPostRetryAt } from './tiktok-search-discovery.js';

const day = 86400000;
const pattern = /^https:\/\/(?:(?:www|m)\.)?tiktok\.com\/@([\w.-]{2,40})\/video\/([1-9]\d{15,21})\/?$/;
const authKeys = ['TIKTOK_DISPLAY_ACCESS_TOKEN', 'TIKTOK_ORGANIC_ACCESS_TOKEN', 'TIKTOK_BUSINESS_ID',
  'TIKTOK_BUSINESS_ACCESS_TOKEN', 'TIKTOK_ADVERTISER_ID', 'TIKTOK_COMMERCIAL_CLIENT_KEY',
  'TIKTOK_COMMERCIAL_CLIENT_SECRET', 'TIKTOK_COMMERCIAL_ACCESS_TOKEN'];
export function takeApiInputs(env) {
  const values = authKeys.map(key => {
    const value = env[key]?.trim();
    delete env[key];
    return value;
  });
  const [display, organic, businessId, discovery, advertiserId, key, secret, library] = values;
  return { display, organic, businessId, discovery, advertiserId, key, secret, library };
}
function canonical(value) {
  const match = typeof value === 'string' && pattern.exec(value);
  if (!match || match[0] !== value || /^(?:freefinder(?:at|wien)?|.*vorteilsclub.*)$/i.test(match[1].replace(/[._-]/g, ''))) return null;
  return { id: match[2], author: match[1], url: 'https://www.tiktok.com/@' + match[1] + '/video/' + match[2] };
}
function blockedEmbed(report, now) {
  if (!report?.apiDiscovery || !report.searchDiscovery) return true;
  const api = report.apiDiscovery;
  return [tikTokPublicPostRetryAt(api), api.publicNextRetryAt, api.postVisitStop?.retryAt,
    report.searchDiscovery.postVisitStop?.retryAt, report.cloudSession?.accessPauseUntil]
    .some(until => until && !(Date.parse(until) <= +now));
}
function inspectEmbed(reply, post) {
  if (!reply || reply.provider_name !== 'TikTok' || reply.type !== 'video') return null;
  const embedded = reply.embed_product_id;
  // No rendering, URL following or use of arbitrary markup as deal copy.
  const source = typeof reply.html === 'string' ? reply.html : '';
  const playerId = /<iframe\b[^>]*\bsrc=["']https:\/\/www\.tiktok\.com\/player\/v1\/(\d+)(?:[?"'])/i.exec(source)?.[1];
  const cite = /<blockquote\b[^>]*\bcite=["'](https:\/\/www\.tiktok\.com\/@[\w.-]+\/video\/\d+)["']/i.exec(source)?.[1];
  const ref = canonical(cite);
  const ids = [embedded, playerId, ref?.id].filter(id => id !== undefined);
  if (!ids.length || ids.some(id => id !== post.id) || (ref && ref.url !== post.url)) return null;
  const author = typeof reply.author_url === 'string' && reply.author_url.replace(/\/$/, '') === 'https://www.tiktok.com/@' + post.author;
  const caption = author && typeof reply.title === 'string' && reply.title.trim().length <= 1800 ? reply.title.trim() : '';
  return { caption };
}
const shortHash = id => createHash('sha256').update(id).digest('hex').slice(0,32);
function cleanHistory(previous, now) {
  if (!previous) return { holds: {}, checked: {} };
  const record = value => value && typeof value === 'object' && !Array.isArray(value);
  if (previous.version !== 1 || !record(previous.holds) || !record(previous.checked)) throw Error('invalid-api-state');
  const holds = {}, checked = {};
  for (const key of new Set(Object.values(groups))) {
    const at = previous.holds[key];
    if (at === undefined) continue;
    if (at === 'review') holds[key] = at;
    else if (typeof at !== 'string' || !Number.isFinite(Date.parse(at))) throw Error('invalid-api-deadline');
    else if (Date.parse(at) > +now) holds[key] = at;
  }
  for (const [hash, at] of Object.entries(previous.checked)) {
    if (!/^[a-f0-9]{32}$/.test(hash) || !Number.isSafeInteger(at) || at > +now) throw Error('invalid-embed-history');
    if (+now - at < 7 * day) checked[hash] = at;
  }
  return { holds, checked };
}

export async function collectOfficial({ inputs = {}, previous, browserReport, publicLinks = [], now = new Date(),
  permit = () => true, fetchImpl, clock, wait = sleep, embedLimit = 8, verifyOriginals = false, carry = [], privateMode = false, onMedia, focusHandles = [] } = {}) {
  const { holds, checked } = cleanHistory(previous, now);
  const originalChecks = originalHistory(previous, now);
  const publicLimit = Number.isSafeInteger(embedLimit) ? Math.min(8,Math.max(0,embedLimit)) : 0;
  const requests = {}, lanes = {}, rows = new Map(), ads = new Map();
  const client = officialClient({ fetchImpl, clock, holds, requests });
  const keywords = ['Wien gratis', 'Wien Aktion', 'Wien Rabatt', 'Wien', 'wienfood', 'viennafood', 'wienangebote', 'viennagiveaway'];
  const { display, organic, businessId, discovery, advertiserId, key, secret } = inputs;
  // TikTok client tokens expire after two hours. Use one fresh token per
  // collection when the renewable pair is present, even if a one-off test
  // token is still configured. Never retry a rejected pair with that token.
  let library = key && secret ? undefined : inputs.library;
  const record = (kind, hit) => {
    if (kind === 'ads' && typeof hit.id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(hit.id)) {
      ads.set(hit.id, { id: hit.id, ...(hit.url?.startsWith('https://library.tiktok.com/') ? { url: hit.url } : {}) });
    }
    const post = canonical(hit.url);
    if (!post || !permit(post.url) || (!['ads','commercial'].includes(kind) && hit.id && post.id !== hit.id)) return;
    if (hit.createTime !== undefined && (!Number.isSafeInteger(hit.createTime) ||
      hit.createTime * 1000 > +now || hit.createTime * 1000 < +now - 7 * day)) return;
    const existing = rows.get(post.id);
    // Don't join evidence across two different creators or dates.
    if (existing && (existing.url !== post.url || (hit.createTime && existing.createTime && hit.createTime !== existing.createTime))) {
      existing.conflict = true;
      return;
    }
    const row = existing || { ...post, kind };
    if (hit.createTime && !row.createTime) { row.createTime = hit.createTime; row.kind = kind; }
    if (!row.caption && hit.createTime && typeof hit.caption === 'string' && hit.caption.length <= 1800) row.caption = hit.caption.trim();
    rows.set(row.id, row);
  };
  async function lane(kind, configured, fn) {
    const stats = lanes[kind] = { status: 'not-configured', records: 0 };
    if (!configured) return;
    if (client.paused(kind)) { stats.status = 'paused'; return; }
    try {
      const result = await fn();
      for (const item of result) record(kind, item);
      stats.records = result.length;
      stats.status = 'completed';
    } catch (e) {
      stats.status = e instanceof TikTokApiError ? e.reason : 'invalid-data';
    }
  }
  await lane('display', display, () => collectDisplay({ call: client.bind('display', display), now }));
  await lane('mentions', organic && businessId, () => collectBusiness({
    kind: 'mentions', call: client.bind('mentions', organic), businessId, now,
  }));
  await lane('discovery', discovery && advertiserId, () => collectDiscovery({
    call: client.bind('discovery', discovery), now, advertiserId, keywords, includeDaily: privateMode && Boolean(onMedia),
  }));
  for (const kind of ['commercial','ads']) {
    const focusStats = {};
    await lane(kind, library || (key && secret), async () => {
      if (!library) library = await client.bind('token')({ path: '/v2/oauth/token/', method: 'POST',
        body: { client_key: key, client_secret: secret, grant_type: 'client_credentials' } });
      return collectCommercial({ kind, now, call: client.bind(kind, library), keywords, focusHandles, focusStats, onMedia: privateMode ? onMedia : undefined });
    });
    if (focusStats.calls) {
      lanes[kind].focus = focusStats;
      if (focusStats.invalid && lanes[kind].status === 'completed') lanes[kind].status = 'partial';
    }
  }
  // Only previously authenticated, encrypted Discovery originals may be
  // resumed without another trend search. Never infer a new publication date.
  if (privateMode) {
    for (const entry of carry) record('discovery',{url:entry.url});
  }
  for (const url of publicLinks.slice(0,120)) record('index', { url });
  const fromApi = row => verifyOriginals && ['discovery','commercial','ads'].includes(row.kind);
  const observations = new Map(carry.map(entry => [entry.url,entry.observedAt]));
  const held = blockedEmbed(browserReport, now);
  if (verifyOriginals) {
    const targets = [...rows.values()].filter(row => fromApi(row) && !row.conflict && !row.caption);
    // Within each retry tier give older queued items priority over fresh trends.
    if (privateMode) targets.sort((a,b) => (observations.get(a.url) ?? +now) - (observations.get(b.url) ?? +now));
    if (targets.length) lanes.original = await inspectApiOriginals({
      rows:targets, now, prior:originalChecks, client, browserReport:held ? null : browserReport,
      wait, limit:publicLimit, requests,
    });
  }
  const publicDelay = lanes.original?.embedDelay;
  if (lanes.original) delete lanes.original.embedDelay;
  const embed = lanes.embed = { status: 'no-links', records: 0, unmatched: 0 };
  const due = [...rows.values()].filter(row => !fromApi(row) && !row.conflict && !row.caption && !checked[shortHash(row.id)])
    .sort((a,b) => Number(Boolean(b.createTime)) - Number(Boolean(a.createTime)))
    .slice(0, Math.max(0, publicLimit-(requests.robots||0)-(requests.original||0)));
  if (held || client.paused('embed') || lanes.original?.status === 'paused' ||
      (requests.robots && (!publicDelay || lanes.original?.status?.startsWith('robots-')))) embed.status = 'paused';
  else if (due.length) {
    const call = client.bind('embed');
    embed.status = 'completed';
    for (const row of due) {
      try {
        if (requests.embed || requests.robots) await wait(publicDelay || 1200);
        const data = await call({ method: 'GET', path: '/oembed', query: { url: row.url } });
        const evidence = inspectEmbed(data, row);
        checked[shortHash(row.id)] = +now;
        if (!evidence) { embed.unmatched++; continue; }
        embed.records++;
        row.embedded = true;
        if (evidence.caption && row.createTime) row.caption = evidence.caption;
      } catch (e) {
        embed.status = e instanceof TikTokApiError ? e.reason : 'invalid-data';
        break;
      }
    }
  }
  const posts = [], leads = [], retained = new Map();
  // Keep unresolved, public URLs available between runs. Re-reading our own
  // cache must never refresh a link's age or supply evidence for a new author.
  for (const old of Array.isArray(previous?.leads) ? previous.leads.slice(0,120) : []) {
    const ref = canonical(old?.url);
    if (!ref || !permit(ref.url) || !['index','ads','commercial','mentions','discovery','display'].includes(old.source)
      || !['publication-date','caption'].includes(old.needs) || !Number.isSafeInteger(old.observedAt)
      || old.observedAt > +now || +now - old.observedAt >= 7 * day) continue;
    const embedVerified = old.embedVerified === true && Boolean(checked[shortHash(ref.id)]);
    if (!embedVerified && old.source === 'index') continue;
    retained.set(ref.id, { url: ref.url, source: old.source, needs: old.needs, observedAt: old.observedAt, embedVerified });
  }
  for (const row of rows.values()) {
    const old = retained.get(row.id);
    if (row.kind === 'index' && !row.conflict && !row.embedded && old?.url === row.url) continue;
    retained.delete(row.id);
    if (row.conflict) continue;
    if (row.caption && row.createTime) posts.push({ url: row.url, caption: row.caption, createTime: row.createTime });
    // The local inspection already classified these references. Do not
    // export unverified API URLs into the repository's public lead history.
    else if (fromApi(row)) continue;
    else if (row.kind !== 'index' || row.embedded) leads.push({ url: row.url, source: row.kind,
      needs: !row.createTime ? 'publication-date' : 'caption', observedAt: +now,
      embedVerified: row.embedded === true || (old?.url === row.url && old.embedVerified) });
  }
  leads.push(...retained.values());
  const report = { version: 1, lastUpdated: now.toISOString(), requests, lanes, holds, checked,
    ...(verifyOriginals || previous?.originalChecks ? {originalChecks} : {}),
    distinctVideoLinks: rows.size, completePosts: posts.length, conflicts: [...rows.values()].filter(v => v.conflict).length,
    needsReview: Math.min(120, leads.length), leads: leads.slice(0,120), adReferences: [...ads.values()].slice(0,40) };
  if (!privateMode) return { report, posts };
  const targets = [...rows.values()].filter(row => fromApi(row) && !row.conflict);
  // Keep the remaining batch out of public data. A previous retry marker
  // is not proof of a completed inspection.
  const pending = targets.filter(row => !row.inspected &&
    (observations.has(row.url) || !previous?.originalChecks?.[shortHash(row.id)]))
    .map(row => ({url:row.url,observedAt:observations.get(row.url) ?? +now}))
    .sort((a,b) => a.observedAt-b.observedAt);
  report.originalBatch = {
    size:targets.length, known:targets.filter(row => previous?.originalChecks?.[shortHash(row.id)]).length,
    inspected:targets.filter(row => row.inspected).length, remaining:Math.min(120,pending.length),
    overflow: Math.max(0,pending.length-120),
  };
  report.adCount = report.adReferences.length;
  report.leads = [];
  report.adReferences = [];
  return {report,posts,pending:pending.slice(0,120)};
}
