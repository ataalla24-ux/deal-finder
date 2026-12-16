import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALL_DEAL_IMAGE_ASSETS, dealImageAssetKeyForSelection, previewSelectionVersion } from '../scraper/deal-image-subject.js';
import { dealImagePreviewBlock } from '../scraper/deal-image-pilot.js';
import { readUnlabelledCatalogPhoto } from '../scraper/owned-catalog-photos.js';
import { isolatedPhotoRecovery, productPhotoRecovery, MISSING_PRODUCT_PHOTO } from '../scraper/approval-restored-source-retry.js';
import { validateOriginalDealPhotos } from './validate-original-deal-photos.mjs';

// Suggestions for editorial review only. Never transfer arbitrary text, IDs,
// URLs, accounts, quotes or unverified menu items into the artifact.
const motifs = [
  ['pizza-diavola', /\bpizza[ -]diavola\b/],
  ['alaska-pollock-breaded', /\balaska[ -]?seelachsfilets?\b.*\bgebacken\w*\b/],
  ['grey-mullet', /\bmeeräsche\b/],
  ['apple-spritzer', /\bapfelsaft\b.*\b(?:gespritzt|soda)\b/],
  ['orange-juice', /\borangensaft\b/],
  ['lemon-soda', /\bsoda[ -](?:zitrone|zitron)\b/],
  ['raspberry-soda', /\bsoda[ -]himbeer\w*\b/],
  ['donut', /\bdonuts?\b/],
  ['croissant', /\bcroissants?\b/],
  ['falafel-wrap', /\bfalafel[ -]?wrap\b/],
  ['sushi-box', /\bsushi[ -]?box\b/],
  ['dumplings', /\b(?:dumplings?|gyoza)\b/],
  ['pad-thai', /\bpad[ -]?thai\b/],
  ['ramen', /\bramen\b/],
  ['pasta-carbonara', /\b(?:spaghetti|pasta)[ -]carbonara\b/],
  ['ice-cream-cone', /\b(?:eistüte|eistüten|eisstanitzel)\b/],
  ['hot-chocolate', /\bhei(?:ß|ss)e schokolade\b/],
];
const target = 300;
const pct = (n,total) => total ? Math.round(n * 1000 / total) / 10 : null;
function eligible(row) {
  return !row.submissionId && !row.isBusiness && !row.businessId && !row.communitySingleApproval
    && !/^(?:community|business|merchant):/i.test(row.id)
    && ![row.source,row.originSource].some(v=>/^(?:community|business|merchant)[ -]submission/i.test(v));
}
function requireRows(rows) {
  if (!Array.isArray(rows) || rows.length > 20000 || rows.some(d=>typeof d?.id!=='string' || !d.id.trim()))
    throw Error('photo-audit-input-invalid');
}
function ageHours(at,now) {
  const ms = +now - Date.parse(at);
  return Number.isFinite(ms) && ms>=0 ? Math.floor(ms/3600000) : null;
}
function inspectCatalog(root) {
  const files = new Map(), hashes = new Set();
  for (const {key} of ALL_DEAL_IMAGE_ASSETS) {
    try {
      const row = readUnlabelledCatalogPhoto(root,key);
      if (row) { files.set(key,row.sha256); hashes.add(row.sha256); }
    } catch { /* Missing or damaged files do not count toward the goal. */ }
  }
  return {files, summary:{
    target, registered:ALL_DEAL_IMAGE_ASSETS.length, invalid:ALL_DEAL_IMAGE_ASSETS.length-files.size,
    sharedFileAliases:files.size-hashes.size,
    verifiedUniqueImages:hashes.size, toTarget:Math.max(0,target-hashes.size),
  }};
}

function demandFor(d,files) {
  const key=dealImageAssetKeyForSelection(d,{catalogVersion:2,selectionVersion:previewSelectionVersion(d)});
  if (key) return {task:files.has(key)?'recheck-preview':'repair-catalog'};
  const title=String(d.title||'').slice(0,600).normalize('NFC').toLowerCase();
  if (/\b(?:ohne|ausgenommen|nicht|kein\w*)\b/.test(title)) return {task:'check-exclusions'};
  const motif=motifs.find(([,pattern])=>pattern.test(title))?.[0];
  if (motif) return files.has(motif) ? {task:'check-existing-variant'} : {task:'verify-product-and-source',motif};
  if (/\b(?:lieferando\+|nur für mitglieder)/.test(title)) return {task:'check-membership-terms'};
  if (/\bauf (?:die |deine |jede )?bestellung\b/.test(title)) return {task:'check-order-conditions'};
  if (/\bausgewählte\w* (?:produkte|artikel|gerichte)\b/.test(title)) return {task:'confirm-discounted-item'};
  if (/\b(?:sortiment|auf alles|bis zu \d+\s*%)/.test(title)) return {task:'check-assortment'};
  return {task:'identify-product-or-variant'};
}

// One-based positions refer to the exact public queue file in this checkout.
// An eligibility time is only a lower bound. The regular job still applies
// thread capacity, moderation, Slack reactions, source and approval checks.
export async function auditProductPhotos({root=process.cwd(), pending, live, now=new Date()}) {
  requireRows(pending);
  requireRows(live);
  if (!(now instanceof Date) || !Number.isFinite(+now)) throw Error('photo-audit-clock-invalid');
  const {files,summary}=inspectCatalog(root);
  const published=new Set(live.map(d=>d.id));
  const liveCheck=await validateOriginalDealPhotos(live,{root});
  const queue={photoRequired:0, verifiedPreviewReceipts:0, previewReceiptsToInspect:[],
    missingBeforeDecision:0, blockedElsewhereWithMissingImage:0,
    approvedPhotoHolds:0, distinctMissingMotifs:0};
  const day=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Vienna'}).format(now);
  const holds=[], backlog=new Map(), unidentified=new Map();
  for (const [index,d] of pending.entries()) {
    if (!eligible(d) || published.has(d.id) || d.publishedAt || d.pipelineLifecycle?.publishedAt
      || d.pipelineLifecycle?.manualDecision==='rejected') continue;
    const image=d.pendingDealImage;
    if (d.imageApprovalRequired===true) {
      queue.photoRequired++;
      if (image?.slackMessageTs && image.slackMessageTs===d.slackTs
        && ageHours(image.sentAt,now)!==null && Date.parse(image.sentAt)>=Date.parse(image.preparedAt)
        && dealImagePreviewBlock(d,{enabled:true,now})
        && (image.sourceKind!=='owned-catalog' || image.catalogVersion!==2 || files.get(image.key)===image.sha256))
        queue.verifiedPreviewReceipts++;
      else if (image?.slackMessageTs) queue.previewReceiptsToInspect.push(index+1);
    }
    const reasons=Array.isArray(d.approvalBlock?.reasons)?d.approvalBlock.reasons:[];
    const held=reasons.some(r=>typeof r==='string' && r.startsWith('Bildfreigabe ausstehend:'));
    const missing=d.imagePreparationState==='product-image-missing' && !image && !d.photoUrl;
    if (!held && !missing) continue;
    const approved=d.pipelineLifecycle?.manualDecision==='approved';
    if (!held && (reasons.length || approved)) { queue.blockedElsewhereWithMissingImage++; continue; }
    if (!held) queue.missingBeforeDecision++;
    const cardHours=ageHours(d.pipelineLifecycle?.slackSentAt || d.slackSentAt,now);
    const expired=[d.validUntil,d.validOn,d.expires].some(v=>typeof v==='string' && /^\d{4}-\d\d-\d\d$/.test(v) && v<day);
    const task=expired ? {task:'check-expiry'} : reasons.length>1 ? {task:'resolve-other-blocks'}
      : held && !reasons.includes(MISSING_PRODUCT_PHOTO) ? {task:'check-photo-binding'}
      : demandFor(d,files);
    const queuePosition=index+1;
    if (held) {
      if (approved) queue.approvedPhotoHolds++;
      const retry=isolatedPhotoRecovery(d,now) || productPhotoRecovery(d,{root,now,generatedPhotos:'0'});
      const when=retry?.retryNotBefore;
      holds.push({queuePosition,approved,cardHours,...task,
        cause:reasons.includes(MISSING_PRODUCT_PHOTO)?'product-image-missing':'photo-binding-or-review',
        hoursSinceCheck:ageHours(d.approvalBlock.checkedAt,now),
        retry:!retry?'ordinary-review-or-manual-check':when?'cooldown':'eligible-for-rotation',
        retryNotBefore:when?new Date(when).toISOString():null});
    }
    // Retain a path to discovering previously unseen products beyond the
    // vocabulary. Matching titles only group work, never establish a motif.
    // These keys are local to this invocation and never leave the process.
    const groupMap=task.motif?backlog:unidentified;
    const hint=task.motif || (task.task==='identify-product-or-variant'
      && String(d.title||'').normalize('NFC').trim().toLowerCase().replace(/\s+/gu,' '));
    if (!hint) continue;
    if (!groupMap.has(hint)) groupMap.set(hint,new Map());
    const group=groupMap.get(hint);
    if (!group.has(d.id) || approved) group.set(d.id,{queuePosition,approved,cardHours});
  }
  const prioritize=groups=>Array.from(groups,([hint,offers])=>{
    const rows=[...offers.values()];
    return {...(groups===backlog?{motif:hint}:{}), distinctOffers:rows.length, approvedHolds:rows.filter(x=>x.approved).length,
      oldestCardHours:rows.reduce((v,r)=>r.cardHours!==null && (v===null||r.cardHours>v)?r.cardHours:v,null),
      positions:rows.map(r=>r.queuePosition)};
  }).sort((a,b)=>b.approvedHolds-a.approvedHolds || b.distinctOffers-a.distinctOffers
    || (b.oldestCardHours??-1)-(a.oldestCardHours??-1) || a.positions[0]-b.positions[0]);
  const demand=prioritize(backlog);
  queue.distinctMissingMotifs=demand.length;
  return {version:1, checkedAt:now.toISOString(),viennaDay:day,scope:'repository-snapshot-only',
    live:{deals:live.length, photosChecked:liveCheck.checked,invalid:liveCheck.errors,
      verifiedPercent:pct(liveCheck.checked-liveCheck.errors,live.length)},
    queue:{...queue,previewReceiptPercent:pct(queue.verifiedPreviewReceipts,queue.photoRequired)},
    catalog:summary, holds, demand, needsIdentification:prioritize(unidentified),
    instructions:[
      'Use positions in docs/deals-pending-all.json of the audited checkout, counting from 1.',
      'Card age starts at delivery. Retry time is earliest eligibility, subject to normal rotation.',
      'Identify products in grouped titles before commissioning anything. Distinct titles may still refer to the same item.',
      'Confirm the offer, product and variant first. Never infer eligibility from a suggestion.',
      'Check existing assets before adding a distinct rights-cleared original with its provenance.',
      'Use node scripts/extend-product-photo-catalog.mjs with a reviewed private manifest. Check the dry run first.',
      'Validate file, subject and public bytes. Require separate Slack confirmation before publication.',
    ]};
}

if (process.argv[1] && fileURLToPath(import.meta.url)===path.resolve(process.argv[1])) {
  try {
    const snapshots={};
    const read=file=>{
      if (fs.statSync(file).size>30_000_000) throw Error('queue-too-large');
      const bytes=fs.readFileSync(file);
      snapshots[file]=createHash('sha256').update(bytes).digest('hex');
      const payload=JSON.parse(bytes);
      return Array.isArray(payload)?payload:payload.deals;
    };
    const report=await auditProductPhotos({pending:read('docs/deals-pending-all.json'),live:read('docs/deals.json')});
    process.stdout.write(JSON.stringify({...report,snapshots},null,2)+'\n');
    if (report.live.invalid || report.catalog.invalid) console.error('::warning::Review the photo audit for invalid files or bindings.');
    console.error('Photo audit | holds '+report.holds.length+' | verified originals '+report.catalog.verifiedUniqueImages
      +'/'+target+' | proposed motifs '+report.demand.length+' | live errors '+report.live.invalid);
  } catch {
    console.error('Photo audit could not verify the checkout. No report published.');
    process.exitCode=1;
  }
}
