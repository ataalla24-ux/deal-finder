import { cinemaRole, cinemaBinding } from '../scraper/approved-cinema-offer.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { extractApprovalSourceEvidence, hasOnlyPreviewDescription, preisjaegerThreadId } from '../scraper/approval-source-evidence.js';
import { extractIamstudentApprovalSourceEvidence, isSupportedIamstudentApprovalUrl, isReviewedIamstudentApprovalEvidence } from '../scraper/approval-iamstudent-source-evidence.js';
import { extractMarktguruCashbackEvidence, isSupportedMarktguruUrl, reviewedMarktguruCopy } from '../scraper/marktguru-cashback-evidence.js';
import { isReviewedDeliveryMenu, matchesDeliveryOffer, extractDeliveryOffer } from '../scraper/delivery-menu-evidence.js';
import { needsSourceBackedTitle } from '../scraper/offer-title-utils.js';
import { isLieferandoOfferDeal, lieferandoMenuUrlFor, createLieferandoDiscoveryObservation, assessLieferandoOfferValidity } from '../scraper/lieferando-offer-validity.js';
import { lieferandoDiscoveryUrlFor } from '../scraper/lieferando-discovery-evidence.js';
import { canonicalInstagramPostKey } from '../scraper/deal-evidence-utils.js';

const read = (root, file, fallback) => { try { return JSON.parse(fs.readFileSync(path.join(root, file), 'utf8')); } catch (e) { if (e.code === 'ENOENT') return fallback; throw e; } };
const digest = value => createHash('sha256').update(value).digest('hex');
const clean = value => String(value || '').replace(/\s+/g, ' ').trim();
const identity = value => clean(value).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const carrierSupported = url => /^https:\/\/www\.drei\.at\/de\/dreiplus\/ersparnisse\/[a-z0-9-]+\/$/.test(url || '');
const publicSupported = url => isSupportedIamstudentApprovalUrl(url) || isSupportedMarktguruUrl(url)
  || Boolean(preisjaegerThreadId(url)) && !/[?#]/.test(url);
const supported = url => carrierSupported(url) || publicSupported(url);
const pendingDescription = deal => deal.enrichmentPending === true && deal.enrichmentFields?.includes('description');
const dueDescription = (deal, now) => pendingDescription(deal) && !(Date.parse(deal.enrichmentNextReviewAt) > +now);
const editedCopyFields = deal => [...(deal.liveEditedFields || []), ...(deal.slackEditedFields || [])];
const editableSource = deal => !deal.forceKeep && !deal.campaignId && !deal.isBusiness && !deal.isBusinessAdvertisement
  && !(deal.liveEditedAt && !deal.liveEditedFields?.length)
  && !((deal.editedInSlack || deal.slackEditedAt || deal.slackFormEditTs) && !deal.slackEditedFields?.length);
const reviewablePublicCopy = (deal, now) => {
  if (!editableSource(deal) || pendingDescription(deal) && !dueDescription(deal, now)) return false;
  const fields = editedCopyFields(deal);
  return !fields.includes('title') && needsSourceBackedTitle(deal.title)
    || !fields.includes('description') && (dueDescription(deal, now) || hasOnlyPreviewDescription(deal))
    || !fields.some(key => key.startsWith('valid') || key.startsWith('expir'))
      && ![deal.expires, deal.validOn, deal.validUntil, deal.expiresOriginal].some(clean);
};
// An already complete card can lose its source when the 24-hour cache expires.
// Only extend the existing quality rotation to exact approved public URLs and
// reviewed Wolt menus. Never fall back to menu HTML for Lieferando discovery.
const reviewableProof = (deal, now) => (publicSupported(deal.url)
    || /^https:\/\/wolt\.com\//.test(deal.url) && isReviewedDeliveryMenu(deal))
  && editableSource(deal) && !deal.liveForceKeep && !editedCopyFields(deal).length
  && !pendingDescription(deal) && clean(deal.brand) && clean(deal.title)
  && typeof deal.approvedAt === 'string' && Date.parse(deal.approvedAt) <= +now
  && (!deal.pipelineLifecycle || deal.pipelineLifecycle.stage === 'published'
    && deal.pipelineLifecycle.manualDecision === 'approved');
const sameMerchant = (left, right, url) => identity(left) === identity(right)
  || url === 'https://www.drei.at/de/dreiplus/ersparnisse/madame-tussauds/'
    && [left, right].every(value => ['madametussauds', 'madametussaudswien'].includes(identity(value)));

// Drei names the programme in the breadcrumb. The approved card names the
// cinemas instead. Bind this one role difference to the whole reviewed offer,
// including the fresh paragraphs and the exact approved copy and period.
async function carrierMerchantMatches(deal, parsed, root, now) {
  if (!cinemaRole(deal)) return sameMerchant(parsed.brand, deal.brand, deal.url);
  if (deal.id !== 'benefit-drei-plus-1g2bha9' || deal.originSource !== 'member-benefits-scraper'
    || parsed.brand !== 'DreiKinoDonnerstag' || parsed.carrierProvider !== 'drei-plus') return false;
  const { providerOfferProof } = await import('./provider-offer-proof.mjs');
  const proof = providerOfferProof(deal, { now, context: {
    facts: read(root, 'reviews/historical-offer-facts.json', null),
    members: { source: parsed.originSource, deals: [parsed] },
  } });
  return proof?.kind === 'official-carrier-benefit' && proof.level === 'current'
    && proof.verifiedAt === now.toISOString() && proof.sourceUrl === deal.url;
}

// Only call with the complete evidence from a successful, exact current page
// read. Approval and maintenance share this cache shape, without a second GET.
export function createMaintenanceSourceEntry(deal, evidence, now = new Date()) {
  if (!publicSupported(deal?.url) || evidence?.sourceUrl !== deal.url || evidence.blockingReason
    || typeof evidence.caption !== 'string' || !evidence.caption.trim() || evidence.caption.length > 16000
    || isSupportedIamstudentApprovalUrl(deal.url) && !isReviewedIamstudentApprovalEvidence(deal, evidence)
    || isSupportedMarktguruUrl(deal.url) && !reviewedMarktguruCopy(deal, evidence)
    || !Number.isFinite(+now)) return null;
  return { url: deal.url, brand: deal.brand, status: 'verified', text: evidence.caption, hash: digest(evidence.caption),
    checkedAt: now.toISOString(), nextAttemptAt: new Date(+now + 86400000).toISOString(), parserVersion: 4,
    sourceKind: 'approval-source-caption', approvalSourceEvidence: evidence };
}

export function maintenanceEvidenceFor(deals, cache, now = new Date()) {
  const result = new Map();
  for (const deal of deals) {
    const row = cache?.entries?.[deal.url];
    // Failed or absent current public evidence must not fall back to an old
    // queue caption merely because this already published row needs details.
    const delivery = isReviewedDeliveryMenu(deal);
    if ((publicSupported(deal.url) || delivery) && pendingDescription(deal)) result.set(deal.id, { blockingReason: 'maintenance-current-source-unavailable' });
    if (!row || row.status !== 'verified' || !(supported(deal.url) || delivery) || row.url !== deal.url
      || !sameMerchant(row.brand, deal.brand, deal.url) || typeof row.text !== 'string' || !row.text.trim()
      || row.text.length > 16000 || row.hash !== digest(row.text)
      || !Number.isFinite(Date.parse(row.checkedAt)) || Date.parse(row.checkedAt) > +now
      || +now - Date.parse(row.checkedAt) > 24 * 3600000) continue;
    if ((cinemaRole(row) || cinemaRole(deal)) && row.cinemaBinding !== cinemaBinding(deal)) continue;
    if (publicSupported(deal.url) && (row.parserVersion !== 4 || row.sourceKind !== 'approval-source-caption'
      || row.approvalSourceEvidence?.caption !== row.text || !createMaintenanceSourceEntry(deal, row.approvalSourceEvidence, now))) continue;
    if (delivery && (row.dealId !== deal.id || row.parserVersion !== 1 || row.sourceKind !== 'delivery-offer-card'
      || !matchesDeliveryOffer(deal, row.text, now))) continue;
    result.set(deal.id, { ...(delivery ? { deliveryOffer: true } : {}), officialText: row.text, verifiedAt: row.checkedAt, sourceUrl: row.url, contentHash: row.hash,
      ...(publicSupported(deal.url) ? { approvalSourceEvidence: row.approvalSourceEvidence } : {}) });
  }
  return result;
}

// Refresh only already known offer pages through the existing robots/cooldown
// aware adapter. This does not crawl listings, approve deals or invent codes.
export async function refreshMaintenanceEvidence({ root = process.cwd(), now = new Date(), clock = () => new Date(), fetchPage, fetchImpl = fetch, apply = true, offline = false, requireSameDay = false, renewRedemptions = false } = {}) {
  const localDay = date => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna' }).format(date);
  if (requireSameDay && fs.existsSync(path.join(root, `reviews/${localDay(now)}-daily-blog.json`))) {
    return { report: { checkedAt: now.toISOString(), status: 'existing-daily-blog', sourceRequests: 0, offerPageAttempts: 0 } };
  }
  const feed = read(root, 'docs/deals.json', {}), live = feed.deals || [];
  const integrityPolicy = read(root, 'reviews/live-deal-integrity-policy.json', {});
  const freshnessEnabled = integrityPolicy.enabled === true && integrityPolicy.lieferandoFreshness?.enabled === true;
  const edits = read(root, 'docs/live-deal-edits.json', {}).edits || [];
  const recovery = freshnessEnabled ? read(root, 'reviews/live-deal-integrity-state.json', {}).quarantined || [] : [];
  // Retain already-approved hidden offers in the same bounded refresh rotation.
  // Reading is not recovery; the integrity gate independently checks moderation,
  // edit hashes, current source proof and all normal publication rules.
  const deals = [...new Map([...live, ...recovery.filter(r => r.kind?.startsWith('lieferando-') && !r.recoveredAt)
    .map(r => r.originalDeal).filter(d => d && !live.some(x => x.id === d.id))].map(d => [d.id,d])).values()];
  const dynamicDelivery = deal => freshnessEnabled && isLieferandoOfferDeal(deal) && Boolean(lieferandoMenuUrlFor(deal));
  const cache = read(root, 'reviews/maintenance-source-evidence.json', { version: 1, entries: {} });
  cache.entries ||= {};
  const rotate = renewRedemptions && !offline && !requireSameDay && integrityPolicy.enabled === true;
  // These unpublished drafts participate only in the same bounded discovery
  // reader. Never add them to live, quarantine, redemption or copy maintenance.
  let pendingDelivery = [];
  if (rotate && freshnessEnabled && cache.lieferandoOffers) {
    const drafts = read(root, 'docs/deals-pending-all.json', {}).deals;
    if (Array.isArray(drafts) && drafts.some(d => d?.pendingDealImage?.supersedesSlackMessageTs
      && d.url?.startsWith?.('https://www.lieferando.at/'))) {
      const { pendingLieferandoProofs } = await import('../scraper/lieferando-pending-proof.js');
      pendingDelivery = pendingLieferandoProofs({ drafts, events: read(root, 'docs/deal-review-feedback.json', {}).events,
        moderation: read(root, 'docs/deal-moderation.json', null), active: deals, recovery, edits, cache, now });
    }
  }
  const proofOnly = new Set(rotate ? live.filter(d => reviewableProof(d, now)
    && !(publicSupported(d.url) && reviewablePublicCopy(d, now))) : []);
  // Cached readers and lightweight Slack state commits do not install parsers.
  const { createCarrierFetcher, parseDreiDetail } = offline
    ? {} : await import('../scraper/carrier-benefits.js');
  let sourceRequests = 0;
  const boundedFetch = (...args) => {
    if (sourceRequests >= 5) throw Error('Maintenance source request limit');
    sourceRequests++;
    return fetchImpl(...args);
  };
  const pauseState = offline ? {} : read(root, 'docs/carrier-benefit-pause.json', {});
  const carrierOrigins = new Set();
  const client = fetchPage || offline ? null : createCarrierFetcher({ now, state: pauseState, maxRequests: 5,
    fetchImpl: (url, init) => {
      // Reaching the detail request proves the fetcher's robots cache is warm.
      if (carrierSupported(url)) carrierOrigins.add(new URL(url).origin);
      return boundedFetch(url, init);
    }, recordPause: state => {
      if (apply) fs.writeFileSync(path.join(root, 'docs/carrier-benefit-pause.json'), JSON.stringify(state, null, 2) + '\n');
    } });
  const get = async url => {
    if (fetchPage) { sourceRequests++; return fetchPage(url); }
    if (carrierSupported(url)) return client.fetchPage(url);
    const response = await boundedFetch(url, { redirect: 'manual', signal: AbortSignal.timeout(12000),
      headers: { 'user-agent': 'FreeFinderWien/1.0 (public offer maintenance)', 'accept-language': 'de-AT,de;q=0.9' } });
    if (response.status !== 200 || response.url && response.url !== url || !/text\/html/i.test(response.headers.get('content-type') || '')) {
      await response.body?.cancel();
      throw Object.assign(Error('Public source unavailable'), { httpStatus: response.status, retryAfter: response.headers.get('retry-after') });
    }
    let size = 0; const chunks = [];
    for await (const part of response.body) { size += part.length; if (size > 4000000) throw Error('Public source HTML limit'); chunks.push(part); }
    return { html: Buffer.concat(chunks).toString('utf8'), finalUrl: url, status: 200 };
  };
  // The first-party public discovery API supplies completed restaurant offers;
  // uninitialised menu HTML does not. This replaces, rather than adds to, the
  // existing request allowance and never falls back to another source on error.
  const getDiscovery = async url => {
    const response = await boundedFetch(url, { redirect: 'manual', credentials: 'omit', signal: AbortSignal.timeout(12000),
      headers: { 'user-agent': 'FreeFinderWien/1.0 (public offer maintenance)', accept: 'application/json',
        'accept-language': 'de-AT,de;q=0.9' } });
    const headers = Object.fromEntries(['date', 'age', 'content-type', 'retry-after'].map(name => [name, response.headers.get(name)]));
    if (response.status !== 200 || response.url && response.url !== url
      || !/^application\/json(?:\s*;|$)/i.test(headers['content-type'] || '') || headers['retry-after'] !== null) {
      await response.body?.cancel();
      throw Object.assign(Error('Lieferando discovery unavailable'), {
        httpStatus: response.status, retryAfter: headers['retry-after'], providerPause: headers['retry-after'] !== null,
      });
    }
    let size = 0; const chunks = [];
    for await (const part of response.body) {
      size += part.length;
      if (size > 4000000) throw Error('Lieferando discovery JSON limit');
      chunks.push(part);
    }
    return { url, finalUrl: url, status: 200, body: Buffer.concat(chunks).toString('utf8'), checkedAt: clock().toISOString(), headers };
  };
  let checkedRouteUrls = [];
  const readRouteUrls = new Set();
  let allowDeliveryPage, hostPause, refreshRoutes;
  if (renewRedemptions && !offline) {
    const { checkDueRedemptionPages, allowFoodOfferPage } = await import('./food-redemption-sources.mjs');
    const { merchantOfferHostPauseUntil } = await import('../scraper/source-http-policy.js');
    const states = [read(root, 'reviews/vienna-merchant-website-state.json', {}), read(root, 'reviews/vienna-merchant-offer-state.json', {})];
    const power = read(root, 'docs/power-scraper-report.json', {});
    const socialPause = read(root, 'docs/reviewed-social-source-pause.json', {});
    hostPause = url => {
      const origin = new URL(url).origin;
      const deadlines = [pauseState[origin]?.retryAt, socialPause[origin]?.retryAt].filter(Boolean);
      for (const entry of Object.values(cache.entries)) {
        if (entry.url && new URL(entry.url).origin === origin && ([401, 403, 429].includes(entry.httpStatus) || entry.providerPause === true)) {
          deadlines.push(entry.nextAttemptAt);
        }
      }
      for (const state of states) {
        const deadline = merchantOfferHostPauseUntil(url, state, now, power);
        if (deadline) deadlines.push(deadline);
      }
      const active = deadlines.filter(value => !(Date.parse(value) <= +now));
      if (!active.length) return null;
      const times = active.map(Date.parse);
      return { nextAttemptAt: times.every(Number.isFinite) ? new Date(Math.max(...times)).toISOString() : null };
    };
    const paused = url => Boolean(hostPause(url));
    const getRobots = async url => {
      const response = await boundedFetch(url, { redirect: 'manual', signal: AbortSignal.timeout(9000),
        headers: { 'user-agent': 'FreeFinderWien/1.0 (public offer maintenance)', accept: 'text/plain' } });
      if (response.status === 404) { await response.body?.cancel(); return ''; }
      if (response.status !== 200 || response.url && response.url !== url || !/text\/(?:plain|html)/i.test(response.headers.get('content-type') || '')) {
        await response.body?.cancel();
        throw Object.assign(Error('robots-unavailable'), { httpStatus: response.status, retryAfter: response.headers.get('retry-after') });
      }
      let size = 0; const chunks = [];
      for await (const part of response.body) { size += part.length; if (size > 512000) throw Error('robots-limit'); chunks.push(part); }
      const text = Buffer.concat(chunks).toString('utf8');
      // Some servers return valid robots directives with an HTML media type.
      if (/<(?:!doctype|html|body|form|script)\b/i.test(text) || /text\/html/i.test(response.headers.get('content-type') || '') && !/^\s*user-agent\s*:/im.test(text))
        throw Error('robots-not-readable');
      return text;
    };
    cache.foodRedemptions ||= {};
    const deliveryUrls = deals.filter(d => isReviewedDeliveryMenu(d) || dynamicDelivery(d) || proofOnly.has(d))
      .map(d => dynamicDelivery(d) ? lieferandoMenuUrlFor(d) : d.url);
    allowDeliveryPage = url => !paused(url) && allowFoodOfferPage({ url, state: cache.foodRedemptions, now,
      getRobots, remaining: () => 5 - sourceRequests, deliveryUrls });
    const manifest = read(root, 'reviews/deal-redemptions.json', { reviews: [] });
    for (const row of manifest.reviews) if (row.recheck?.kind === 'official-food-page') readRouteUrls.add(row.recheck.url);
    refreshRoutes = async usedOfferSlots => {
      // The exact reviewed voucher is both an offer and a redemption route.
      // Reuse a successful route response instead of scheduling a second GET.
      let voucher;
      const seen = await checkDueRedemptionPages({ manifest, usedOfferSlots,
        live: deals, state: cache.foodRedemptions, now, getRobots, remaining: () => 5 - sourceRequests, paused,
        getPage: async url => {
          const page = await get(url);
          if (rotate && isSupportedIamstudentApprovalUrl(url)) voucher = page;
          return page;
        } });
      if (voucher) for (const deal of deals) {
        const row = cache.foodRedemptions.pages?.[deal.id];
        if (row?.status !== 'matched' || row.checkedAt !== now.toISOString() || row.url !== deal.url
          || deal.url !== voucher.finalUrl || !seen.includes(deal.url) || !isSupportedIamstudentApprovalUrl(deal.url)
          || Date.parse(cache.entries[deal.url]?.nextAttemptAt) > +now) continue;
        const evidence = extractIamstudentApprovalSourceEvidence(voucher.html, deal.url, voucher.finalUrl);
        const entry = createMaintenanceSourceEntry(deal, evidence, now);
        if (entry && entry.hash === row.contentHash) cache.entries[deal.url] = entry;
      }
      return seen;
    };
  }
  const missing = deals.filter(d => hasOnlyPreviewDescription(d) || pendingDescription(d));
  const candidates = deals.filter(d => carrierSupported(d.url) || proofOnly.has(d) || publicSupported(d.url) && reviewablePublicCopy(d, now)
    || allowDeliveryPage && dynamicDelivery(d)
    || allowDeliveryPage && isReviewedDeliveryMenu(d) && dueDescription(d, now)
      && editableSource(d) && !editedCopyFields(d).includes('description'));
  candidates.push(...pendingDelivery);
  const selected = [...new Map(candidates.map(d => [dynamicDelivery(d) ? `lieferando:${d.id}` : d.url, d])).values()]
    .sort((a, b) => (freshnessEnabled || rotate ?
      (Date.parse((dynamicDelivery(a) ? cache.lieferandoOffers?.[a.id] : cache.entries[a.url])?.checkedAt) || 0)
        - (Date.parse((dynamicDelivery(b) ? cache.lieferandoOffers?.[b.id] : cache.entries[b.url])?.checkedAt) || 0) : 0)
      || Number(dueDescription(b, now)) - Number(dueDescription(a, now))
      || (requireSameDay ? Number(b.category === 'essen') - Number(a.category === 'essen') : 0)
      || (Date.parse(cache.entries[a.url]?.checkedAt) || 0) - (Date.parse(cache.entries[b.url]?.checkedAt) || 0));
  const deferred = new Map();
  const note = (deal, reason, deadlines = []) => {
    const times = deadlines.map(Date.parse).filter(value => Number.isFinite(value) && value > +now);
    deferred.set(deal.id, { reason, nextAttemptAt: times.length ? new Date(Math.max(...times)).toISOString() : null });
  };
  // Keep the exact response in memory only. Every matching due approved deal is
  // assessed independently, without a second HTTP request or offer-page slot.
  const discoveryPages = new Map();
  let requests = 0;
  const refreshOffer = async deal => {
    const lieferando = dynamicDelivery(deal);
    const sourceUrl = lieferando ? lieferandoDiscoveryUrlFor(deal, lieferandoMenuUrlFor(deal)) : deal.url;
    if (!sourceUrl) { note(deal, 'discovery-menu-identity-unconfirmed'); return; }
    const previous = lieferando ? cache.lieferandoOffers?.[deal.id] : cache.entries[sourceUrl];
    const freshDayNeeded = !lieferando && requireSameDay && previous?.status === 'verified'
      && Number.isFinite(Date.parse(previous.checkedAt)) && localDay(new Date(previous.checkedAt)) !== localDay(now);
    const delivery = lieferando || isReviewedDeliveryMenu(deal);
    const parserVersion = lieferando ? 2 : delivery ? 1 : publicSupported(sourceUrl) ? 4 : 3;
    const hostPauses = publicSupported(sourceUrl) || lieferando ? Object.values(cache.entries).filter(row => {
      try { return new URL(row.url).origin === new URL(sourceUrl).origin && ([401, 403, 429].includes(row.httpStatus) || row.providerPause === true)
        && (!Number.isFinite(Date.parse(row.nextAttemptAt)) || Date.parse(row.nextAttemptAt) > +now); } catch { return false; }
    }) : [];
    const origin = new URL(sourceUrl).origin;
    const routePause = cache.foodRedemptions?.pauses?.[origin];
    const routeRobots = cache.foodRedemptions?.robots?.[origin];
    const knownRoute = Object.values(cache.foodRedemptions?.pages || {}).some(proof => proof.url === sourceUrl)
      || readRouteUrls.has(sourceUrl);
    const routeBlocked = Date.parse(routePause) > +now || knownRoute && Date.parse(routeRobots?.expiresAt) > +now
      && !routeRobots.paths.includes(sourceUrl);
    const originPause = pauseState[origin]?.retryAt;
    const externalPause = lieferando || rotate && !delivery ? hostPause?.(sourceUrl) : null;
    if (offline) { note(deal, 'offline'); return; }
    if (hostPauses.length || externalPause || originPause && (!Number.isFinite(Date.parse(originPause)) || Date.parse(originPause) > +now)) {
      note(deal, 'host-pause', [...hostPauses.map(row => row.nextAttemptAt), originPause, externalPause?.nextAttemptAt]); return;
    }
    if (routeBlocked) { note(deal, 'source-access-pause', [routePause, routeRobots?.expiresAt]); return; }
    if (checkedRouteUrls.includes(sourceUrl)) { note(deal, 'checked-by-redemption-refresh'); return; }
    const sameTransport = lieferando ? previous?.sourceKind === 'lieferando-discovery-offer-v1' : previous?.parserVersion === parserVersion;
    if ((sameTransport || proofOnly.has(deal)) && Date.parse(previous?.nextAttemptAt) > +now && !freshDayNeeded) {
      note(deal, 'source-cooldown', [previous.nextAttemptAt]); return;
    }
    const route = cache.foodRedemptions?.pages?.[deal.id];
    if (rotate && !lieferando && route?.url === sourceUrl && Date.parse(route.retryAt) > +now) {
      note(deal, 'redemption-cooldown', [route.retryAt]); return;
    }
    const reuseDiscovery = lieferando && discoveryPages.has(sourceUrl);
    if (lieferando && !reuseDiscovery && Date.parse(cache.entries[sourceUrl]?.nextAttemptAt) > +now) {
      note(deal, 'source-cooldown', [cache.entries[sourceUrl].nextAttemptAt]); return;
    }
    // A cold carrier needs both robots.txt and its page. One remaining HTTP
    // slot used to cause a failed "attempt" and a spurious 24-hour cooldown.
    const httpNeeded = client && carrierSupported(sourceUrl) && !carrierOrigins.has(origin) ? 2 : 1;
    if (!reuseDiscovery && (requests >= 4 || sourceRequests + httpNeeded > 5)) { note(deal, 'run-request-budget'); return; }
    if ((delivery || proofOnly.has(deal)) && !lieferando && !await allowDeliveryPage(sourceUrl)) {
      const external = hostPause(sourceUrl);
      const gate = cache.foodRedemptions?.robots?.[origin];
      const until = cache.foodRedemptions?.pauses?.[origin];
      if (external) note(deal, 'source-access-pause', [external.nextAttemptAt]);
      else if (Date.parse(until) > +now || Date.parse(gate?.expiresAt) > +now && !gate.paths.includes(sourceUrl)) {
        note(deal, 'source-access-pause', [until, !gate?.paths.includes(sourceUrl) && gate?.expiresAt]);
      } else note(deal, 'run-request-budget');
      return;
    }
    if (!reuseDiscovery) requests++;
    let next = { url: sourceUrl, parserVersion, checkedAt: now.toISOString(), nextAttemptAt: new Date(+now + 86400000).toISOString(), status: 'deferred' };
    let observedDiscovery = false;
    try {
      const page = lieferando ? reuseDiscovery ? discoveryPages.get(sourceUrl) : await getDiscovery(sourceUrl) : await get(sourceUrl);
      if (lieferando) discoveryPages.set(sourceUrl, page);
      if (page.finalUrl !== sourceUrl) throw Error('unexpected-source-redirect');
      if (page.status && page.status !== 200) throw Object.assign(Error('source-http'), { httpStatus: page.status });
      if (lieferando) {
        cache.lieferandoOffers ||= {};
        const observation = createLieferandoDiscoveryObservation(deal, page, clock(), edits);
        cache.lieferandoOffers[deal.id] = observation;
        observedDiscovery = true;
        next = { ...next, checkedAt: observation.checkedAt, nextAttemptAt: observation.nextAttemptAt,
          httpStatus: page.status, reason: observation.reason || 'current-promotion-handled-by-integrity' };
      } else if (delivery) {
        const text = extractDeliveryOffer(deal, page.html, page.finalUrl, now);
        next = text ? { ...next, status: 'verified', sourceKind: 'delivery-offer-card', dealId: deal.id, brand: deal.brand,
          text, hash: digest(text) } : { ...next, reason: 'promotion-not-confirmed-on-current-menu' };
      } else if (publicSupported(sourceUrl)) {
        const evidence = isSupportedIamstudentApprovalUrl(sourceUrl)
          ? extractIamstudentApprovalSourceEvidence(page.html, sourceUrl, page.finalUrl)
          : isSupportedMarktguruUrl(sourceUrl) ? extractMarktguruCashbackEvidence(page.html, sourceUrl, page.finalUrl)
            : extractApprovalSourceEvidence(page.html, sourceUrl, page.finalUrl);
        const entry = createMaintenanceSourceEntry(deal, evidence, now);
        next = entry || { ...next, reason: evidence?.blockingReason || 'source-not-confirmed' };
      } else {
        const parsed = parseDreiDetail(page.html, sourceUrl, { previous: deals, now });
        if (!parsed.deal) next.reason = parsed.reason || 'source-not-confirmed';
        else if (!await carrierMerchantMatches(deal, parsed.deal, root, now)) next.reason = 'merchant-identity-changed';
        else {
          const text = clean(parsed.deal.evidence?.textSample);
          if (!text || text.length > 16000) throw Error('invalid-source-text');
          next = { ...next, status: 'verified', brand: deal.brand, text, hash: digest(text), sourceKind: 'official-page-paragraphs',
            ...(cinemaRole(deal) ? { cinemaBinding: cinemaBinding(deal) } : {}) };
        }
      }
    } catch (error) {
      const failedAt = lieferando ? clock() : now;
      if (lieferando) next = { ...next, checkedAt: failedAt.toISOString(), nextAttemptAt: new Date(+failedAt + 86400000).toISOString() };
      next.reason = error.providerPause ? 'source-retry-after' : error.httpStatus ? `source-http-${error.httpStatus}` : 'source-unavailable-or-invalid';
      if (lieferando && Number.isInteger(error.httpStatus)) next.httpStatus = error.httpStatus;
      if ([401, 403, 429].includes(error.httpStatus) || error.providerPause) {
        next.httpStatus = error.httpStatus;
        if (error.providerPause) next.providerPause = true;
        const retry = /^\d+$/.test(error.retryAfter || '') ? +failedAt + Number(error.retryAfter) * 1000 : Date.parse(error.retryAfter);
        next.nextAttemptAt = new Date(Math.max(+failedAt + 86400000, Number.isFinite(retry) ? retry : 0)).toISOString();
      }
    }
    if (lieferando && !observedDiscovery) {
      cache.lieferandoOffers ||= {};
      cache.lieferandoOffers[deal.id] = createLieferandoDiscoveryObservation(deal, null, new Date(next.checkedAt), edits);
      // The failed observation remains distinct from an ended offer. Keep the
      // real provider deadline in the shared host cache, even beyond 24 hours.
    }
    cache.entries[sourceUrl] = next;
  };

  // Redemption pages (including robots) and old copy sources can otherwise
  // consume the entire allowance before a stale restaurant is reached. Alternate
  // a bounded head start with the original order, persisting the turn only in
  // the existing evidence cache. A previously monitored restaurant is eligible
  // on upgrade. A first-ever read still uses the normal rotation.
  const deliveryQueue = selected.filter(dynamicDelivery);
  const served = new Set();
  const priorityTurn = cache.lieferandoPriorityNext ?? deliveryQueue.some(deal => cache.lieferandoOffers?.[deal.id]);
  if (priorityTurn) for (const deal of deliveryQueue) {
    if (requests >= 3) break;
    await refreshOffer(deal);
    served.add(deal.id);
  }
  const priorityRequests = requests;
  if (deliveryQueue.length) cache.lieferandoPriorityNext = priorityRequests === 0;
  // The redemption reader already reserves one offer slot for maintenance,
  // but it cannot know whether that slot needs an additional robots request.
  // Share this same reservation between the oldest eligible failed read and
  // the normal oldest-first turn. Never take a restaurant or redemption slot.
  const rotation = rotate ? selected.filter(d => !dynamicDelivery(d) && !readRouteUrls.has(d.url)
    && typeof d.approvedAt === 'string' && Date.parse(d.approvedAt) <= +now) : [];
  const current = maintenanceEvidenceFor(rotation, cache, now);
  const due = rotation.filter(d => !current.get(d.id)?.officialText);
  const retry = !priorityRequests && cache.maintenanceRetryNext !== false && due.find(deal => {
    const row = cache.entries[deal.url];
    return row?.url === deal.url && row.status === 'deferred' && clean(row.reason)
      && Date.parse(row.checkedAt) <= +now && Date.parse(row.nextAttemptAt) <= +now;
  });
  const head = retry && retry !== due[0] ? [retry, ...due.filter(deal => deal !== retry)] : due;
  let prioritizedRetry;
  if (!priorityRequests) for (const deal of head) {
    await refreshOffer(deal);
    served.add(deal.id);
    if (!sourceRequests) continue;
    if (deal === retry && deal !== due[0]) {
      prioritizedRetry = deal.id;
      cache.maintenanceRetryNext = false;
    } else if (cache.maintenanceRetryNext === false) cache.maintenanceRetryNext = true;
    break;
  }
  if (refreshRoutes) {
    checkedRouteUrls = await refreshRoutes(requests);
    requests += checkedRouteUrls.length;
  }
  for (const deal of selected) if (!served.has(deal.id)) await refreshOffer(deal);
  const verified = maintenanceEvidenceFor(deals, cache, now);
  const unresolvedReason = deal => {
    if (!editableSource(deal) || editedCopyFields(deal).includes('description')) return { reason: 'manual-copy-protected', nextAttemptAt: null };
    if (deferred.has(deal.id)) return deferred.get(deal.id);
    if (pendingDescription(deal) && !dueDescription(deal, now)) return { reason: 'not-due', nextAttemptAt: deal.enrichmentNextReviewAt };
    if (canonicalInstagramPostKey(deal.url)) return { reason: 'handled-by-social-evidence', nextAttemptAt: null };
    const previous = cache.entries[deal.url];
    const next = Date.parse(previous?.nextAttemptAt);
    return { reason: (supported(deal.url) || isReviewedDeliveryMenu(deal)) ? previous?.reason || 'refresh-deferred' : 'no-reviewed-source-adapter',
      nextAttemptAt: Number.isFinite(next) && next > +now ? new Date(next).toISOString() : null };
  };
  const lieferandoNow = freshnessEnabled ? clock() : now;
  const lieferandoReport = freshnessEnabled ? deals.filter(isLieferandoOfferDeal).map(deal => ({ id: deal.id,
    ...assessLieferandoOfferValidity(deal, { now: lieferandoNow, cache, edits, policy: integrityPolicy }),
    ...(deferred.has(deal.id) ? { deferred: deferred.get(deal.id) } : {}) })) : [];
  const report = { ...(freshnessEnabled ? { lieferando: lieferandoReport, lieferandoPriorityRequests: priorityRequests } : {}), checkedAt: now.toISOString(), missingDescriptions: missing.length, offerPageAttempts: requests,
    ...(pendingDelivery.length ? { pendingLieferando: pendingDelivery.map(({ id }) => ({ id,
      ...(deferred.has(id) ? { deferred: deferred.get(id) } : { observation: cache.lieferandoOffers[id].status }) })) } : {}),
    sourceRequests,
    ...(rotate ? { sourceRotation: {
      due: due.map(d => d.id),
      ...(prioritizedRetry ? { prioritizedRetry } : {}),
      refreshed: due.filter(d => verified.get(d.id)?.officialText).map(d => d.id),
      waiting: due.filter(d => !verified.get(d.id)?.officialText).map(d => {
        const row = cache.entries[d.url];
        return { id: d.id, ...(deferred.get(d.id) || { reason: row?.reason || 'unconfirmed', nextAttemptAt: row?.nextAttemptAt || null }) };
      }),
    } } : {}),
    verified: missing.filter(d => verified.get(d.id)?.officialText).map(d => d.id),
    unresolved: missing.filter(d => !verified.get(d.id)?.officialText).map(d => {
      const entry = cache.entries[d.url], at = Date.parse(entry?.checkedAt);
      const lastAttemptAt = entry?.url === d.url && Number.isFinite(at) && at <= +now ? entry.checkedAt : null;
      return { id: d.id, title: d.title, ...unresolvedReason(d), lastAttemptAt };
    }),
    noAutomaticApproval: true };
  if (apply) for (const [file, value] of [['reviews/maintenance-source-evidence.json', cache], ['reviews/maintenance-source-report.json', report]]) {
    fs.writeFileSync(path.join(root, file), JSON.stringify(value, null, 2) + '\n');
  }
  return { cache, report };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { report } = await refreshMaintenanceEvidence({ offline: process.argv.includes('--offline'), apply: !process.argv.includes('--read-only'), requireSameDay: process.argv.includes('--blog-day'), renewRedemptions: process.argv.includes('--food-redemptions') });
  console.log(JSON.stringify(report, null, 2));
}
