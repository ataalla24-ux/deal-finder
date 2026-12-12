import { createHash } from 'node:crypto';
import { photoSubjectHash, normalizeApprovedDealImage } from '../scripts/deal-photo-contract.mjs';
import { load } from 'cheerio';
import { stripEnrichmentNotice } from './deal-enrichment-state.js';
import { lieferandoDiscoveryUrlFor, parseLieferandoDiscoveryEvidence } from './lieferando-discovery-evidence.js';

const clean = value => String(value || '').replace(/\s+/g, ' ').trim();
const fold = value => clean(value).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]/g, '');
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const menuUrl = /^https:\/\/www\.lieferando\.at\/(?:speisekarte|en\/menu)\/[a-z0-9]+(?:-[a-z0-9]+)*$/;
const campaign = /\bsuper[ -]?deals\b/i;
const claimFields = ['id','brand','url','approvedAt','postalCode','address','distance','location','latitude','longitude','title','description','promotionEvidence','price','originalPrice',
  'discount','discountPercent','minimumSpend','conditions','couponCode','validFrom','validOn','validUntil','expires'];
export const lieferandoClaimHash = deal => digest(claimFields.map(key => [key,
  key === 'description' ? clean(stripEnrichmentNotice(deal[key])) : deal[key] ?? null]));
export const lieferandoEditHash = (deal, edits = []) => digest(edits.filter(row => row.dealId
  ? row.dealId === deal.id : Boolean(row.url && row.url === deal.url)));
export function isLieferandoOfferDeal(deal) {
  if (!deal?.id || !Number.isFinite(Date.parse(deal.approvedAt))) return false;
  // A direct restaurant menu still needs current evidence if an older writer
  // mislabeled its merchant as the ordering platform. The label alone is not
  // proof of merchant identity, which still has to pass the source checks.
  if (menuUrl.test(deal.url)) return true;
  if (/^lieferando(?:\+| plus)?$/i.test(clean(deal.brand))) return false;
  return (deal.id === 'meta-ig-17957451630296459' && deal.url === 'https://www.instagram.com/reel/Df6-pVox_B_/' && deal.brand === 'Cios Grill')
    || (/lieferando/i.test(`${deal.title} ${deal.description}`) && campaign.test(`${deal.title} ${deal.description}`));
}
export function lieferandoMenuUrlFor(deal) {
  if (!isLieferandoOfferDeal(deal)) return null;
  if (menuUrl.test(deal.url)) return deal.url;
  // Reviewed primary menu identity for this already approved creator post. This
  // is a read destination only, never current discount evidence or a new pin.
  if (deal.id === 'meta-ig-17957451630296459' && deal.url === 'https://www.instagram.com/reel/Df6-pVox_B_/'
    && deal.brand === 'Cios Grill' && fold(deal.address || deal.distance) === 'franzjosefskai151010wien')
    return 'https://www.lieferando.at/speisekarte/cios-grill-am-schwedenplatz-franz-josefs-kai';
  return null;
}
const nextAt = now => new Date(+now + 24 * 3600000).toISOString();
const sealed = row => ({ ...row, receiptHash: digest(row) });

// A fresh HTTP 200, a 'Super Deals' category and an empty uninitialized offer
// array are NOT offer evidence. The actual 2026-12-10 SSR pages have both fetch
// completion flags false. This parser deliberately fails closed on that shape.
// Only a complete, exact restaurant page with one explicit, visible, unqualified
// Super Deals campaign statement can support a current rate or explicit end.
export function createLieferandoOfferObservation(deal, page, now = new Date(), edits = []) {
  const url = lieferandoMenuUrlFor(deal);
  const base = { version: 1, sourceKind: 'lieferando-current-promotion-v1', dealId: deal.id,
    sourceUrl: url, brand: deal.brand, approvedAt: deal.approvedAt, claimHash: lieferandoClaimHash(deal),
    editHash: lieferandoEditHash(deal, edits), checkedAt: now.toISOString(), nextAttemptAt: nextAt(now), status: 'unverified' };
  const unknown = reason => sealed({ ...base, reason });
  if (!url || page?.finalUrl !== url || page.status !== 200 || typeof page.html !== 'string'
    || Buffer.byteLength(page.html) > 4000000) return unknown('current-menu-unavailable');
  const $ = load(page.html);
  const canonical = $('link[rel=canonical]');
  if (canonical.length !== 1 || canonical.attr('href') !== url) return unknown('menu-identity-unconfirmed');
  let state;
  try { const scripts = $('script#__NEXT_DATA__'); if (scripts.length !== 1) return unknown('menu-state-unavailable');
    state = JSON.parse(scripts.text()).props.appProps.preloadedState;
  } catch { return unknown('menu-state-unavailable'); }
  const restaurant = state?.common?.menu?.restaurantInfo?.restaurant;
  const current = state?.menu?.restaurant;
  const slug = url.split('/').at(-1);
  const restaurantSlug = restaurant?.uniqueSlug;
  const restaurantName = restaurant?.brand?.name;
  const expectedName = url !== deal.url && deal.id === 'meta-ig-17957451630296459' ? "Cio's Grill am Schwedenplatz" : deal.brand;
  const postal = clean(deal.postalCode) || clean(`${deal.address || ''} ${deal.distance || ''}`).match(/\b(1(?:0[1-9]|1\d|2[0-3])0)\b/)?.[1];
  if (!restaurant?.id || restaurantSlug !== slug || fold(restaurantName) !== fold(expectedName)
    || current?.cdn?.restaurant?.httpStatusCode !== 200
    || String(current.cdn.restaurant.restaurantId) !== String(restaurant.id)
    || !postal || restaurant.location?.postalCode !== postal
    || url !== deal.url && fold(restaurant.location?.streetAddress) !== 'franzjosefskai15' || fold(restaurant.location?.city) !== 'wien') return unknown('menu-identity-unconfirmed');
  if (current.menu?.isOfferFetchFinished !== true || current.restaurantPromotions?.isFetchFinished !== true)
    return unknown('promotion-data-incomplete');
  if (state.common?.shippingType?.isDetected !== true || state.common?.shippingType?.selectedShippingType !== 'delivery') return unknown('ordering-channel-unconfirmed');
  $('script,style,noscript,template,svg,nav,footer,[hidden],[aria-hidden=true]').remove();
  $('[style]').filter((_, el) => /display\s*:\s*none|visibility\s*:\s*hidden/i.test($(el).attr('style'))).remove();
  if ($('main h1').length !== 1 || fold($('main h1').text()) !== fold(expectedName)) return unknown('visible-merchant-unconfirmed');
  const statements = new Set();
  $('main').find('[data-qa*="promotion"],[data-qa*="offer"],[data-test-id*="promotion"],[data-test-id*="offer"],article,section').each((_, el) => {
    const card = $(el);
    if (card.find('article,section').length || card.find('h2,h3,h4').length > 1) return;
    const copy = card.clone(); copy.find('br').replaceWith(' '); copy.find('p,li,div,h2,h3,h4,span').append(' ');
    const text = clean(copy.text());
    if (text.length <= 450 && campaign.test(text)) statements.add(text);
  });
  if (statements.size !== 1 || !campaign.test(`${deal.title} ${deal.description}`)) return unknown('campaign-not-unambiguously-confirmed');
  const text = [...statements][0];
  // Conditional/personalized rates, item prices, multiple percentages and other
  // campaigns require review. Never carry old item prices into a new rate.
  if (/abholung|collection|pickup|neukund|mitglied|personal|gutschein|code|\bapp\b|mindestens|bestellwert|\bab\s+\d|\b(?:€|EUR)\b|\d\s*€|\b(?:montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag|uhr|bis\s+\d)/i.test(text))
    return unknown('campaign-conditions-ambiguous');
  const ended = /^(?:Super[ -]?Deals[.:]?\s*)?(?:Keine Super[ -]?Deals (?:mehr )?verfügbar\.?|(?:Die )?Super[ -]?Deals(?:-Aktion)? (?:ist |sind )?(?:beendet|abgelaufen)\.?)$/i.test(text);
  const rate = text.match(/^(?:Super[ -]?Deals[.:]?\s*)?(?:bis zu\s+)?(?<!\d)([1-9]\d?)\s*%\s*(?:Rabatt\s*)?auf\s+(?:ausgewählte\s+)?(?:Lieferando[ -])?Super[ -]?Deals[.!]?$/i);
  const percents = [...text.matchAll(/(?<!\d)(\d{1,3})\s*%/g)].map(m => Number(m[1]));
  if (!ended && (!rate || new Set(percents).size !== 1 || percents[0] !== Number(rate[1]))) return unknown('current-discount-not-confirmed');
  const observation = { text, percent: ended ? null : Number(rate[1]), upTo: !ended && /bis zu/i.test(rate[0]),
    ended, serviceType: 'delivery', restaurantId: String(restaurant.id), slug, postalCode: postal };
  return sealed({ ...base, status: 'verified', observation, contentHash: digest(observation) });
}


// Capture the actual independent public JSON read, never the replay clock. The
// website's initial HTML/403 is retained separately and is not retried here.
export function createLieferandoDiscoveryObservation(deal, page, now = new Date(), edits = []) {
  const url = lieferandoMenuUrlFor(deal);
  const parsed = parseLieferandoDiscoveryEvidence(deal, page, { now, menuUrl: url });
  const at = Number.isFinite(Date.parse(page?.checkedAt)) ? new Date(page.checkedAt) : now;
  const base = { version: 1, sourceKind: 'lieferando-discovery-offer-v1', dealId: deal.id,
    sourceUrl: url, brand: deal.brand, approvedAt: deal.approvedAt, claimHash: lieferandoClaimHash(deal),
    editHash: lieferandoEditHash(deal, edits), checkedAt: at.toISOString(), nextAttemptAt: nextAt(at) };
  if (parsed.status !== 'verified') return sealed({ ...base, status: 'unverified', reason: parsed.reason });
  return sealed({ ...base, status: 'verified', observation: parsed.observation, apiSource: parsed.source,
    contentHash: digest(parsed.observation) });
}

function verifiedMerchantCandidate(deal, row, edits) {
  if (!/^lieferando(?:\+| plus)?$/i.test(clean(deal.brand)) || !menuUrl.test(deal.url)
    || row.status !== 'verified' || row.sourceKind !== 'lieferando-discovery-offer-v1'
    || typeof row.brand !== 'string' || row.brand !== clean(row.brand) || !row.brand || row.brand.length > 100
    || /[<>]|https?:\/\/|^lieferando(?:\+| plus)?$/i.test(row.brand)) return null;

  const manual = new Set([...(deal.liveEditedFields || []), ...(deal.slackEditedFields || [])]);
  for (const edit of edits.filter(item => item.dealId ? item.dealId === deal.id : item.url === deal.url)) {
    for (const key of [...Object.keys(edit), ...(edit.clearFields || [])]) manual.add(key);
  }
  if (manual.has('brand') || deal.photoUrl || deal.approvedDealImage
    || deal.liveEditedAt && !deal.liveEditedFields?.length
    || (deal.editedInSlack || deal.slackEditedAt || deal.slackFormEditTs) && !deal.slackEditedFields?.length) return null;

  const patch = { brand: row.brand };
  // Only clear the known platform logo installed by the previous normalizer.
  // A custom logo, image, address or any other field retains its owner.
  if (!manual.has('logoUrl') && deal.logoUrl === 'https://freefinder.at/assets/brand-logos/lieferando-lieferando-at.png') {
    patch.logoUrl = '';
    if (!manual.has('logo') && deal.logo === '🛵' && deal.category === 'essen') patch.logo = '🍴';
  }
  return patch;
}

export function assessLieferandoOfferValidity(original, { now = new Date(), cache = {}, edits = [], policy = {} } = {}) {
  let deal = original;
  if (!isLieferandoOfferDeal(deal)) return null;
  const unverified = reason => ({ status: 'unverified', reason });
  const row = cache.lieferandoOffers?.[deal.id];
  if (!row) return unverified(lieferandoMenuUrlFor(deal) ? 'current-offer-proof-missing' : 'verified-menu-url-missing');
  const { receiptHash, ...unsigned } = row;
  const discovery = row.sourceKind === 'lieferando-discovery-offer-v1';
  const at = Date.parse(row.checkedAt), maxAge = Math.min(24, policy.lieferandoFreshness?.maxAgeHours || 24) * 3600000;
  if (row.version !== 1 || !['lieferando-current-promotion-v1','lieferando-discovery-offer-v1'].includes(row.sourceKind) || receiptHash !== digest(unsigned)
    || row.dealId !== deal.id || row.sourceUrl !== lieferandoMenuUrlFor(deal)
    || row.approvedAt !== deal.approvedAt || row.editHash !== lieferandoEditHash(deal, edits)
    || !Number.isFinite(at) || at > +now || +now - at >= maxAge) return unverified('current-offer-proof-stale-or-unbound');
  if (row.status !== 'verified' || row.contentHash !== digest(row.observation)) return unverified(row.reason || 'current-offer-unconfirmed');
  const identityPatch = row.brand === deal.brand ? null : verifiedMerchantCandidate(deal, row, edits);
  if (row.brand !== deal.brand && !identityPatch) return unverified('current-offer-proof-stale-or-unbound');
  // Merely naming the merchant in a receipt cannot authorize a repair. The
  // full claim below must match that observation or the exact saved replay.
  if (identityPatch) deal = { ...deal, ...identityPatch };
  if (discovery && (row.apiSource?.apiUrl !== lieferandoDiscoveryUrlFor(deal, lieferandoMenuUrlFor(deal))
    || row.apiSource?.readAt !== row.checkedAt || !/^[a-f0-9]{64}$/.test(row.apiSource?.bodyHash || '')
    || !Number.isFinite(Date.parse(row.apiSource?.sourceAt)) || Date.parse(row.apiSource.sourceAt) > +now
    || +now - Date.parse(row.apiSource.sourceAt) >= maxAge)) return unverified('current-api-proof-stale-or-unbound');
  const o = row.observation;
  const provenance = { kind: row.sourceKind, sourceUrl: row.sourceUrl, verifiedAt: row.checkedAt, checkedAt: row.checkedAt,
    sourceHash: row.contentHash, contentHash: row.contentHash, currentRead: true };
  if (o?.serviceType !== 'delivery' || o.postalCode !== (clean(deal.postalCode) || clean(`${deal.address || ''} ${deal.distance || ''}`).match(/\b(1(?:0[1-9]|1\d|2[0-3])0)\b/)?.[1]) || !o.restaurantId || o.slug !== row.sourceUrl.split('/').at(-1)
    || !(campaign.test(`${deal.title} ${deal.description}`) || discovery && /ausgewählte Produkte/i.test(deal.title))) return unverified('campaign-binding-changed');
  const currentClaimHash = lieferandoClaimHash(deal);
  const prior = cache.lieferandoCorrections?.[deal.id];
  const boundPrior = prior?.version === 1 && prior.dealId === deal.id
    && prior.sourceKind === row.sourceKind && prior.sourceUrl === row.sourceUrl
    && prior.approvedAt === row.approvedAt && prior.editHash === row.editHash
    && /^[a-f0-9]{64}$/.test(prior.inputHash || '') && /^[a-f0-9]{64}$/.test(prior.resultHash || '')
    && Number.isFinite(Date.parse(prior.checkedAt)) && Date.parse(prior.checkedAt) <= at;
  // Old receipts retain only their original one-way, same-observation use.
  // They cannot authorize a fresh read bound to a different published copy.
  const legacyPrior = prior && prior.version === undefined && prior.observationClaimHash === undefined;
  const alreadyCorrected = (boundPrior || legacyPrior) && prior.sourceHash === row.contentHash
    && prior.resultHash === currentClaimHash && (prior.observationClaimHash || prior.inputHash) === row.claimHash;
  if (row.claimHash !== currentClaimHash) {
    // The persistent owner edit may replay the exact old input after a new API
    // read of our last published result. Keep both that input and the actual
    // observed claim: they differ after a later rate change (30 -> 20 -> 25).
    const unchangedEditReplay = boundPrior && [prior.inputHash, prior.replayClaimHash].includes(currentClaimHash)
      && (prior.resultHash === row.claimHash && at > Date.parse(prior.checkedAt)
        || prior.observationClaimHash === row.claimHash && prior.sourceHash === row.contentHash && prior.checkedAt === row.checkedAt);
    if (!alreadyCorrected && !unchangedEditReplay) return unverified('published-claim-changed-since-read');
  }
  const approvedCopy = `${deal.title} ${clean(stripEnrichmentNotice(deal.description))}`;
  if (new Set([...approvedCopy.matchAll(/(?<!\d)([1-9]\d?)\s*%/g)].map(m => Number(m[1]))).size !== 1
    || /abholung|collection|pickup|neukund|stammkund|bestandskund|student|premium|mitglied|personal|gutschein|\bcode\b|\bapp\b|mindestens|bestellwert|\bab\s+\d|\d\s*\+\s*\d|\b(?:montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)s?\b|\b(?:uhr|abends|mittags|morgens|vormittags|nachmittags)\b/i.test(approvedCopy))
    return unverified('approved-ordering-or-eligibility-scope-ambiguous');
  if (discovery && (o.offerType !== 'ItemLevelDiscount' || o.scope !== 'selected-products' || o.ended !== false))
    return unverified('unsupported-current-api-offer');
  if (o.ended === true) return { status: 'ended', reason: 'explicit-current-super-deals-ended', provenance };
  if (!Number.isInteger(o.percent) || o.percent < 1 || o.percent > 99) return unverified('invalid-current-discount');
  // Broader claim fields require their own current product/condition proof.
  if (['price','originalPrice','discount','discountPercent','minimumSpend','conditions','couponCode'].some(k => deal[k] != null && deal[k] !== ''))
    return unverified('structured-price-or-conditions-need-review');
  const patch = discovery ? {
    title: `${o.percent} % auf ausgewählte Produkte bei Lieferando – ${deal.brand}`,
    description: `Lieferando zeigt für ${deal.brand} ${o.percent} % Rabatt auf ausgewählte Produkte. Die teilnehmenden Artikel, aktuellen Preise und Verfügbarkeit stehen im Bestellmenü. Der Rabatt gilt nicht pauschal für das gesamte Sortiment.`,
    ...(deal.promotionEvidence ? { promotionEvidence: `${o.percent}% auf ausgewählte Produkte bei Lieferando` } : {})
  } : {
    title: `${deal.brand}: ${o.upTo ? 'bis zu ' : ''}${o.percent} % auf Lieferando-Super-Deals`,
    description: `Bei ${deal.brand} gelten bei Lieferung über Lieferando ${o.upTo ? 'bis zu ' : ''}${o.percent} % Rabatt auf ausgewählte Super Deals. Maßgeblich sind die aktuell im Bestellmenü angezeigten Aktionsartikel. Der Rabatt gilt nicht pauschal für das gesamte Sortiment.`,
    ...(deal.promotionEvidence ? { promotionEvidence: `${o.upTo ? 'bis zu ' : ''}${o.percent}% Lieferando Super Deals` } : {})
  };
  const manualCopy = Boolean(deal.liveEditedAt && !deal.liveEditedFields?.length
    || (deal.editedInSlack || deal.slackEditedAt || deal.slackFormEditTs) && !deal.slackEditedFields?.length) || [...(deal.liveEditedFields || []), ...(deal.slackEditedFields || [])].some(k => ['title','description','promotionEvidence'].includes(k))
    || edits.some(e => (e.dealId ? e.dealId === deal.id : e.url === deal.url) && ['title','description','promotionEvidence'].some(k => Object.hasOwn(e,k)));
  if (manualCopy && !policy.lieferandoFreshness?.manualOverrides?.some(o => o.id === deal.id && o.url === deal.url
    && o.brand === deal.brand && o.approvedAt === deal.approvedAt && o.editHash === lieferandoEditHash(deal, edits)))
    return unverified('new-owner-copy-awaits-current-authorization');
  const resultHash = lieferandoClaimHash({ ...deal, ...patch });
  // Retain the authorised persistent edit as the lineage root even when this
  // run updates our corrected live copy before the edit-replay writer runs.
  // A legacy receipt can be upgraded only through its proven forward match.
  const preserveInput = boundPrior && [prior.inputHash, prior.resultHash, prior.replayClaimHash].includes(currentClaimHash)
    || legacyPrior && alreadyCorrected;
  const correctionLineage = { version: 1, dealId: deal.id,
    inputHash: preserveInput ? prior.inputHash : currentClaimHash, resultHash,
    observationClaimHash: row.claimHash, sourceHash: row.contentHash,
    sourceKind: row.sourceKind, sourceUrl: row.sourceUrl, approvedAt: row.approvedAt,
    editHash: row.editHash, checkedAt: row.checkedAt };
  if (!identityPatch && resultHash === currentClaimHash) return { status: 'confirmed', reason: 'current-super-deals-confirmed', provenance, correctionLineage };
  // A rate-only correction can preserve an existing product-bound review. A
  // changed selected subject or malformed lock still needs a new photo review;
  // the normal publisher separately validates the actual image and receipt.
  if (deal.approvedDealImage?.status === 'locked'
    && (!normalizeApprovedDealImage(deal.approvedDealImage, deal.id, deal.photoUrl)
      || !photoSubjectHash(deal) || photoSubjectHash(deal) !== photoSubjectHash({ ...deal, ...patch })))
    return unverified('changed-offer-needs-bound-photo-review');
  return { status: 'changed', reason: 'current-super-deals-copy-reconciled', patch: { ...identityPatch, ...patch }, provenance,
    ...(identityPatch ? { merchantIdentity: { from: original.brand, to: identityPatch.brand } } : {}),
    inputHash: currentClaimHash, observationClaimHash: row.claimHash, resultHash, correctionLineage };
}
