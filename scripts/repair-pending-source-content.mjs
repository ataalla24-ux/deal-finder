import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { inferPreferredBrand } from '../scraper/deal-normalization-utils.js';

export const pendingSourceRowHash = deal => createHash('sha256').update(JSON.stringify(deal)).digest('hex');

// Owner-requested, one-row repair. Never creates a review decision: the normal
// photo-refresh path must issue its own new card after the identity changes.
export async function repairPendingSourceContent(document, payload, { liveDeals = [], now = new Date(), prepareMcflurry } = {}) {
  const targets = { merchant: 'meta-ig-18116992763200443', mcflurry: 'g2-qbviee' };
  if (!payload || !targets[payload.mode] || payload.dealId !== targets[payload.mode]) throw Error('Unsupported source repair target');
  const matches = document.deals.filter(deal => deal.id === payload.dealId);
  if (matches.length !== 1) throw Error('Source repair requires exactly one pending row');
  const deal = matches[0];
  if (!/^[a-f0-9]{64}$/.test(payload.expectedHash || '') || pendingSourceRowHash(deal) !== payload.expectedHash
    || !payload.expectedSlackTs || deal.slackTs !== payload.expectedSlackTs
    || !payload.expectedSourceUrl || deal.url !== payload.expectedSourceUrl) throw Error('Pending source changed; reload before repair');
  if (liveDeals.some(row => row.id === deal.id || row.slackTs === deal.slackTs)
    || deal.approvedDealImage?.status === 'locked' || deal.pipelineLifecycle?.publishedAt
    || deal.publishedAt || deal.pipelineLifecycle?.stage === 'published'
    || deal.pipelineLifecycle?.manualDecision === 'rejected' || deal.pipelineLifecycle?.stage === 'manually-rejected'
    || deal.rejectedAt || deal.manualDecision === 'rejected') throw Error('Published or rejected deal is protected');
  if (!deal.imageApprovalRequired || !deal.pendingDealImage || deal.pendingDealImage.slackMessageTs !== deal.slackTs
    || deal.pendingDealImage.sourceURL !== deal.url || deal.pendingDealImage.offerId !== deal.id)
    throw Error('Expected delivered image receipt is missing');
  let repaired;
  if (payload.mode === 'merchant') {
    if (deal.url !== 'https://www.instagram.com/reel/Dgc9X7EIA5Q/'
      || createHash('sha256').update(deal.metaGraphCaption || '').digest('hex') !== '459ea3426b0480458bbf8aab8a5c777614388c3b8a6de2bddd2e570eaa70169d')
      throw Error('Exact reviewed Hitomi source no longer matches');
    const brand = inferPreferredBrand(deal);
    if (deal.brand !== 'Instagram' || brand !== 'Hitomi Naschmarkt') throw Error('Merchant source does not prove the requested correction');
    repaired = { ...deal, brand };
  } else {
    const prepare = prepareMcflurry || (await import('../scraper/reviewed-mcflurry-coupon.js')).prepareReviewedMcflurryQueue;
    repaired = await prepare(structuredClone(deal), { now });
    if (!repaired || repaired.id !== deal.id || repaired.url === deal.url) throw Error('Current McFlurry source correction unavailable');
  }
  // Publication and photo review authority cannot be manufactured by this mode.
  for (const field of ['id', 'slackTs', 'slackThreadTs', 'pendingDealImage', 'approvedDealImage', 'approvedAt',
    'pipelineLifecycle', 'manualDecision', 'manualDecisionAt', 'manualDecisionUser', 'imageApprovalContextHash']) {
    if (JSON.stringify(repaired[field]) !== JSON.stringify(deal[field])) throw Error(`Source repair changed protected field: ${field}`);
  }
  document.deals[document.deals.indexOf(deal)] = repaired;
  return { dealId: deal.id, mode: payload.mode, beforeHash: payload.expectedHash, afterHash: pendingSourceRowHash(repaired),
    changedFields: [...new Set([...Object.keys(deal), ...Object.keys(repaired)])]
      .filter(field => JSON.stringify(deal[field]) !== JSON.stringify(repaired[field])) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = 'docs/deals-pending-all.json';
  const raw = fs.readFileSync(file, 'utf8');
  const document = JSON.parse(raw);
  const liveDeals = JSON.parse(fs.readFileSync('docs/deals.json', 'utf8')).deals;
  const result = await repairPendingSourceContent(document, JSON.parse(process.env.PENDING_DEAL_EDIT_PAYLOAD || '{}'), { liveDeals });
  if (fs.readFileSync(file, 'utf8') !== raw) throw Error('Pending file changed during source verification');
  fs.writeFileSync(file, JSON.stringify(document, null, 2) + '\n');
  fs.mkdirSync('.source-content-repair', { recursive: true });
  fs.writeFileSync('.source-content-repair/prepared.json', JSON.stringify(result));
  console.log(JSON.stringify(result));
}
