import { createHash } from 'node:crypto';
const sha = value => createHash('sha256').update(value).digest('hex');
const digest = value => sha(JSON.stringify(value));
const time = value => typeof value === 'string' && /^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value ? Date.parse(value) : NaN;
const one = (rows, key, value) => {
  const matches = Array.isArray(rows) ? rows.filter(row => row?.[key] === value) : [];
  return matches.length === 1 ? matches[0] : null;
};
const extraTerms = d => ['price','originalPrice','discount','discountPercent','minimumSpend','conditions','redemptionConditions',
  'redemption','redemptionCode','redemptionUrl','locations','couponCode','membershipRequired'].some(k => d[k] != null)
  || d.validUntil || d.validFrom || d.validOn || d.expires || d.validity?.expiryDate || d.validity?.reasons?.length;

// Only the HTTP observation, never a recommendation, a status summary or an AI answer.
function page(d, ctx, now, final = d.url) {
  const report = ctx.pages, r = one(report?.targetEvidence, 'dealID', d.id);
  if (report?.source !== 'github-live-deal-llm-review' || report.inProgress !== false
    || !r || r.sourceUrl !== d.url || r.finalUrl !== final || r.status !== 'ok' || r.httpStatus !== 200
    || r.invalid !== false || r.transientError !== false || r.blockedByProtection !== false
    || !(time(r.checkedAt) <= time(report.generatedAt) && time(report.generatedAt) <= +now)
    || typeof r.page?.textSnippet !== 'string' || typeof r.page.title !== 'string') return null;
  try {
    const u = new URL(final);
    if (u.protocol !== 'https:' || u.username || u.password || u.port || u.search || u.hash || r.finalHost !== u.hostname) return null;
  } catch { return null; }
  return r;
}

// The original block is a complete offer, not a keyword match. Require the exact
// same conditions on a subsequent independent read of that merchant/address.
// A recurring offer is never promoted to "redeemable now" by this comparison.
export function merchantBlockProof(d, context, now) {
  const e = d.evidence, p = page(d,context,now), lead = e?.directoryLead;
  if (!p || d.originSource !== 'vienna-merchant-website' || e?.source !== 'official-merchant-page'
    || e.extractionMethod !== 'semantic-block' || e.candidateLane !== 'merchant-website-review'
    || e.sourceUrl !== d.url || e.locationEvidenceUrl !== d.url || e.merchantSourceKey !== 'merchant-website:' + p.finalHost
    || lead?.website !== d.url || !d.brand || lead.name !== d.brand || !p.page.title.startsWith(d.brand + ' | ')
    || !/^[^\n]+ \d{1,3}\w? 1\d{3} Wien$/.test(lead.address) || !p.page.textSnippet.includes(lead.address)
    || (d.address && d.address !== lead.address) || extraTerms(d) || d.expiryKind !== 'recurring'
    || d.pipelineLifecycle?.stage !== 'published' || d.pipelineLifecycle.manualDecision !== 'approved'
    || !(time(e.checkedAt) <= time(d.approvedAt) && time(d.approvedAt) <= time(p.checkedAt))
    || typeof e.textSample !== 'string' || e.textSample.length < 40 || e.textSample !== d.description
    || sha(e.textSample) !== e.contentHash || !d.title || !e.textSample.includes(d.title)
    || p.page.textSnippet.split(e.textSample).length !== 2
    || /vorbei|beendet|ausverkauft|nicht mehr|abgelaufen|pausiert|geändert|ausgesetzt|geschlossen|nur noch|ausgenommen|außer /iu.test(p.page.textSnippet)) return null;
  // The text may survive verbatim even after a merchant adds eligibility,
  // minimum spend or fees next to it. Require a clear section boundary.
  const [before, after] = p.page.textSnippet.split(e.textSample).map(s=>s.trim());
  if (after && !/^Jetzt anrufen & vorbestellen Jetzt auch mit Lieferung Wir bringen Ihnen die Pizza ab sofort selbst nach Hause\./u.test(after))
    return null;
  if (/(?:nur (?:mit|für|bei|ab)|mindestbestell|mindesteinkauf|mitglieder|gutschein|coupon|gegen vorlage|kostenpflichtig|einmalig|gebühr|zuzahlung|aufpreis|aktionscode|rabattcode|nur solange|nur gültig)/iu.test(before)) return null;
  return { kind:'official-merchant-semantic-block', level:'original', reason:'recurring-terms-reobserved',
    text:e.textSample, verifiedAt:p.checkedAt, sourceUrl:d.url, sourceHash:e.contentHash, fields:['title','terms','venue'] };
}

// Only these reviewed records are information listings. A new deal from the
// same venue, an edited address, price, deadline or event is never exempted.
const listings = new Map([
  ['hillsong-vienna-kirche', ['22fc35d8599bb8706f577b51323b945d8ae284015171cf4f7fca988d440cc848','Hillsong Wien - Austria']],
  ['cig-wien-kirche', ['d420b118b2ae933f92d2fe9509827e161fd52e5c059a9948783c1353d36c4300','CIG Wien · Internationale Kirche in Wien – Come as you are','https://www.cigwien.at/']],
  ['icf-wien-kirche', ['84105e2622cc277277ed4f3efdbf2f4718c65fd858131fd3bde0a2bf6c44277f','ICF Wien - Kirche erleben','https://icf.church/wien/de/']],
  ['jesuszentrum-events', ['a680b17390fe535ec1a8dae45f7eae0151ddb4d376291164d39539e213f0b646','Events - VCC JesusZentrum']],
  ['top-6', ['266d00b433924682059e79226fd84d8b1fe5269c2fc8ae79202695a869c104ea','Lebensmittel teilen statt wegwerfen – foodsharing']],
]);

export function listingProof(d, proof, ctx, now) {
  const listing = listings.get(d.id);
  if (!listing || extraTerms(d) || digest([d.id,d.brand,d.url,d.title,d.description,d.address,d.type,d.category]) !== listing[0]) return null;
  const r = page(d,ctx,now,listing[2]);
  const reachable = r?.page.title === listing[1] && +now - time(r.checkedAt) < 86400000;
  const details = { pageIdentityVerified:reachable, lastPageRead:r?.checkedAt || null };
  if (d.id === 'top-6') {
    const ref = one(ctx.manifest?.reviews,'dealId',d.id);
    if (proof?.reason !== 'redemption-without-offer-proof' || !ref
      || digest(ref) !== 'b85d7265629ad276c09d84d3f6687dd7cb7973f8fe8f1495412e8ed65028ea42'
      || ref.expectedTitle !== d.title || ref.expectedDescription !== d.description || ref.sourceUrl !== d.url
      || !(time(ref.verifiedAt) <= +now)) return null;
    const points = ctx.locations?.locations;
    const sites = Array.isArray(points) ? points.filter(p => Array.isArray(p?.dealIds) && p.dealIds.includes(d.id)) : [];
    const official = sites.filter(p => p.source === 'official_public_foodsharing_point_marker_and_address'
      && /^foodsharing-public-\d+$/.test(p.id) && p.evidenceUrl === 'https://foodsharing.at/fairteiler/' + p.id.split('-').at(-1)
      && time(p.reviewedAt) <= +now && /1\d{3} Wien/.test(p.address));
    return { kind:'foodsharing-public-pickup', level:'information', reason:'pickup-access-and-sites-need-review',
      sourceUrl:ref.evidence[0].url, sourceHash:ref.evidence[0].sha256, verifiedAt:ref.evidence[0].verifiedAt,
      fields:['pickup-rules'], details:{...details, listed:sites.length, originalSiteReferences:new Set(official.map(p=>p.id)).size,
        accessVerified:false, inventoryVerified:false} };
  }
  if (proof?.kind !== 'official-venue' || proof.reason !== 'venue-evidence-only' || d.url !== proof.sourceUrl) return null;
  const currentAddress = reachable && r.page.textSnippet.includes(d.address);
  return { ...proof, level:'information', details:{...details,currentAddress, scheduleVerified:false},
    reason:!reachable ? 'venue-page-needs-review' : !currentAddress ? 'venue-address-and-schedule-need-review' : 'venue-schedule-needs-review' };
}
