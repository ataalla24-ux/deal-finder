import {createHash} from 'node:crypto';

// Scope this optimisation to ordinary scraper results. No paid placement,
// owner action, submitted card or edit can be hidden behind another source.
export function protectedDiscoveryRow(d) {
  return !!(d.submissionId || d.isBusiness || d.isBusinessAdvertisement || d.campaignId || d.forceKeep
    || d.businessSubmissionId || d.submittedContent || d.communitySingleApproval
    || d.editedInSlack || d.slackEditedAt || d.liveEditedAt || d.slackFormEditTs || d.slackEditedFields || d.liveEditedFields
    || /^(?:business|community|merchant-submission)(?:[-_:]|$)/i.test(d.id || '')
    || [d.source,d.originSource].some(v=>/^(?:business|community|merchant[- ]submission)(?:[-_ :]|$)/i.test(v || '')));
}

const literal = s => typeof s === 'string' ? s.normalize('NFC').trim().replace(/\s+/gu,' ') : '';
const date = value => {
  const match = /^(20\d\d-\d\d-\d\d)(?:T\d\d:\d\d:\d\d(?:\.\d{3})?Z)?$/.exec(value || '');
  return match && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString().slice(0,10) === match[1] ? match[1] : '';
};

// This is an extra, conservative match across sources with different URLs.
// Uncertain periods, inferred venue aliases and similar-looking copy do not count.
// Keep the original text for promo codes and case-sensitive instructions.
export function exactCampaignKey(d = {}) {
  if (protectedDiscoveryRow(d) || d.flight || d.carrierProvider || d.expiryEstimated
    || d.socialFoodReview || d.firecrawlReview || d.needsReview
    || /ttl|fallback|estimated|review|unknown|inferred/i.test([d.expiryKind,d.expirySource,d.expiresSource,d.dateConfidence].join(' '))
    || !literal(d.id) || !literal(d.originSource || d.source) || !literal(d.type)
    || !/^https:\/\//i.test(literal(d.url))) return '';
  try {
    const u=new URL(d.url);
    if (u.username || u.password || u.port || !/^[a-z0-9.-]{1,90}$/.test(u.hostname)) return '';
  } catch { return ''; }
  const brand = literal(d.brand).toLowerCase(), address = literal(d.address).toLowerCase();
  if (brand.length < 3 || /^(?:café|cafe|restaurant|wien|vienna|unbekannt|k\.a\.|unknown|food|deal|shop|geschäft)$/u.test(brand)
    || !/\p{L}{3,}[ .-]+\d+[a-z]?(?:[ /,-]|$)/u.test(address)
    || !/\b1(?:0[1-9]|1\d|2[0-3])0\s+(?:wien|vienna)\b/u.test(address)) return '';
  const day=date(d.validOn), from=date(d.validFrom), until=date(d.validUntil);
  if (d.validOn ? !day || d.validFrom || d.validUntil : !from || !until || from>until) return '';
  const title=literal(d.title), description=literal(d.description);
  if (!title || !description || !/(?:\b(?:gratis|kostenlos\w*|kostenfrei\w*|free)\b|\d+\s*(?:%|€|\+\s*\d+)|€\s*\d+)/iu.test(title+' '+description)) return '';
  // Include all known purchase restrictions. Unknown structures are compared
  // verbatim. Differences may leave two cards, never transfer their terms.
  const fields=['type','category','validOn','validFrom','validUntil','expires','expiresOriginal',
    'price','originalPrice','discount','discountPercent','quantity','product','productId','variant',
    'conditions','terms','eligibility','membershipRequired','redeem','redemption','redemptionType',
    'channel','minimumSpend','minOrderValue','couponCode','promoCode','code','days','locations',
    'location','branch','branches','coordinates','latitude','longitude','postalCode','distance','city',
    'offerText','promotionEvidence','caption','postCaption','metaGraphCaption','metaGraphOcrText'];
  const material=[brand,address,title,description,...fields.map(k=>d[k]??null),
    d.evidence?.textSample,d.evidence?.branchUrl,d.evidence?.conditions,d.evidence?.terms];
  return 'campaign:v1:'+createHash('sha256').update(JSON.stringify(material)).digest('hex');
}

// Candidates reach here only after independent validation. Keep the highest
// ranked original unchanged. Retain all other source IDs in the report, never
// use their photos, manual decisions, dates or addresses to repair the primary.
export function groupVerifiedCampaigns(rows) {
  const groups = new Map(), deals = [], campaigns = [], references = new Map();
  for (const row of rows) {
    const key=exactCampaignKey(row);
    if (!key || row.slackTs || row.approvedAt || row.approvalBlock || row.pipelineLifecycle?.manualDecision) continue;
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(row);
  }
  const skipped = new Set();
  for (const [key,group] of groups) {
    const ids=group.map(d=>d.id);
    if (new Set(group.map(d=>d.originSource || d.source)).size < 2 || new Set(ids).size < group.length) continue;
    const hosts=new Set();
    for (const d of group) {
      try {
        const u=new URL(d.url);
        if (!u.username && !u.password && /^[a-z0-9.-]{1,90}$/.test(u.hostname)) hosts.add(u.hostname);
        else { hosts.clear(); break; }
      } catch { hosts.clear(); break; }
    }
    if (!hosts.size) continue;
    campaigns.push({key,primaryId:ids[0],ids});
    references.set(ids[0],{count:ids.length,hosts:[...hosts].slice(0,5)});
    for (const row of group.slice(1)) skipped.add(row);
  }
  for (const row of rows) if (!skipped.has(row)) deals.push(row);
  return {deals,campaigns,references,removed:skipped.size};
}

// Older loose matches do not inspect structured redemption terms. For dated,
// venue-specific offers carry those terms into the fallback keys too. Never
// change the original post, provider-specific, or deal ID identity guards.
export function campaignTermsSuffix(d, exact=exactCampaignKey(d)) {
  if (!exact) return '';
  const variants=['couponCode','promoCode','code','channel','price','originalPrice','discount','discountPercent',
    'conditions','terms','eligibility','membershipRequired','redeem','redemption','redemptionType',
    'productId','variant','quantity','minimumSpend','minOrderValue','locations','branches','branch'];
  const terms=variants.map(k=>d[k]??null);
  if (!terms.some(v=>v!==null && v!==false && v!=='' && (!Array.isArray(v)||v.length))) return '';
  return ':terms:'+createHash('sha256').update(JSON.stringify(terms)).digest('hex');
}
