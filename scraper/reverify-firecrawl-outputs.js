import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { verifyFirecrawlDeals } from './firecrawl-post-verifier.js';
import {canonicalInstagramPostKey} from './deal-evidence-utils.js';
import {loadInstagramGraphEvidence} from './instagram-graph-evidence.js';
import {discoveryCandidateHash,discoveryPendingSources} from './discovery-work-handoff.js';
import {loadDiscoveryState,saveDiscoveryState,discoveryReceiptKey} from './discovery-work-state.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.join(__dirname, '..');
const DOCS_DIR = path.join(ROOT, 'docs');

export const FIRECRAWL_OUTPUTS = [
  { file: 'deals-pending-gastro2.json', sourceKey: 'firecrawl-key1-gastro' },
  { file: 'deals-pending-food3.json', sourceKey: 'firecrawl-key2-food' },
  { file: 'deals-pending-firecrawl2.json', sourceKey: 'firecrawl-key3-consumables' },
  { file: 'deals-pending-firecrawl4.json', sourceKey: 'firecrawl-key4-gastro' },
  { file: 'deals-pending-firecrawl5.json', sourceKey: 'firecrawl-key5-instagram-gastro' },
];

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function writeJsonAtomic(filePath, value) {
  const temporaryPath = `${filePath}.tmp-${process.pid}`;
  fs.writeFileSync(temporaryPath, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(temporaryPath, filePath);
}

// Only evidence generated in this verification pass can bridge two hashes.
// Compare all other fields (including unknown conditions and nested facts).
// The verifier can copy the exact expiry label and normalize absent text.
function customerFacts(input) {
  const deal=structuredClone(input);
  for(const name of ['pubDateSource','sourcePublishedAtSource','sourceKeys','evidenceSources',
    'metaGraphVerified','metaGraphAccepted','metaGraphRejection','metaGraphBlockingReason',
    'metaGraphMediaId','metaGraphCaption','metaGraphIsRepost'])delete deal[name];
  for(const name of ['address','ort','distance','location','metaGraphOcrText','expiresOriginal'])if(deal[name]==='')delete deal[name];
  if(deal.sourceAccountType==='merchant')delete deal.sourceAccountType;
  if(deal.expiresOriginal===deal.expiryDisplayText)delete deal.expiresOriginal;
  for(const name of ['status','publicationSource','httpStatus','reason','finalUrl'])delete deal.postVerification[name];
  const original=deal.evidence?.originalPost;
  if(original) {
    delete original.status;
    delete original.publicationSource;
    if(original.ocrSample==='')delete original.ocrSample;
  }
  if(deal.viennaEvidence?.type==='merchant-registry')delete deal.viennaEvidence.registryVerificationSource;
  return discoveryCandidateHash(deal);
}
function sameVerifiedPost(original,next,post,now) {
  if(post?.graphAccepted!==true || post.graphRejection || post.blockingReason || post.isRepost || !post.caption || !post.ownerUsername
    || !next.metaGraphVerified || next.metaGraphAccepted!==true || next.metaGraphBlockingReason || next.metaGraphIsRepost
    || next.postVerification?.status!=='verified-meta-graph' || next.metaGraphVerifiedAt!==post.verifiedAt
    || !(Date.parse(post.verifiedAt)<=+now) || !(Date.parse(post.sourcePublishedAt)<=Date.parse(post.verifiedAt))
    || next.metaGraphCaption!==post.caption || original.postCaption!==post.caption || post.url!==original.url
    || original.ownerUsername!==post.ownerUsername || original.sourcePublishedAt!==post.sourcePublishedAt
    || !['verified-original-post','verified-meta-graph'].includes(original.postVerification?.status)
    || original.metaGraphBlockingReason || original.metaGraphIsRepost || original.metaGraphAccepted===false
    || (original.sourceAccountType && original.sourceAccountType!==next.sourceAccountType)
    || (original.metaGraphMediaId && original.metaGraphMediaId!==post.mediaId)
    || (original.metaGraphCaption && original.metaGraphCaption!==post.caption))return false;
  return customerFacts(original)===customerFacts(next);
}
function bindVerifiedRows(source,input,verified,graph,settings) {
  const state=loadDiscoveryState(source,settings);
  if(!state?.outbox?.length)return;
  const identity=deal=>JSON.stringify([deal.id,deal.url]);
  function unique(rows,toDeal) {
    const map=new Map();
    for(const row of rows) {
      const deal=toDeal(row);
      if(!deal?.id||!deal.url)continue;
      const key=identity(deal);
      map.set(key,map.has(key)?null:row);
    }
    return map;
  }
  const before=unique(input,d=>d),outbox=unique(state.outbox,r=>r.deal);
  const active=new Set();
  let changed=false;
  for(const [id,next] of unique(verified,d=>d)) {
    const previous=before.get(id),row=outbox.get(id);
    if(!row||!previous||!next)continue;
    const token=discoveryReceiptKey(row.key,row.version),prior=state.receipts?.[token];
    if(prior && prior.stage!=='candidate-retained')continue;
    const originalHash=discoveryCandidateHash(row.deal),inputHash=discoveryCandidateHash(previous);
    const verifiedCandidateHash=discoveryCandidateHash(next);
    if(originalHash===verifiedCandidateHash)continue;
    // On retry the public pending file may already contain the previously
    // verified output. Never reconstruct that lineage from an ID or URL.
    if(inputHash!==originalHash && !(prior?.proof==='firecrawl-graph' && prior.source===source
      && prior.key===row.key && prior.version===row.version && prior.originalHash===originalHash
      && prior.verifiedCandidateHash===inputHash))continue;
    if(!sameVerifiedPost(row.deal,next,graph.get(canonicalInstagramPostKey(next.url)),settings.now))continue;
    active.add(token);
    if(prior?.originalHash===originalHash && prior.verifiedCandidateHash===verifiedCandidateHash && !prior.suspended)continue;
    state.receipts??={};
    state.receipts[token]={stage:'candidate-retained',proof:'firecrawl-graph',source,key:row.key,
      version:row.version,originalHash,inputHash,verifiedCandidateHash,at:settings.now.toISOString()};
    changed=true;
  }
  // An old Graph badge on the pending row is insufficient. A failed
  // verification suspends a prior bridge until a real retry confirms it.
  for(const [token,r] of Object.entries(state.receipts||{})) {
    if(r.stage==='candidate-retained' && r.proof==='firecrawl-graph' && !r.suspended && !active.has(token)) {
      r.suspended=true;
      changed=true;
    }
  }
  if(changed)saveDiscoveryState(source,state,settings);
}

export async function reverifyFirecrawlOutputs(options = {}) {
  const now = options.now instanceof Date ? options.now : new Date(options.now || Date.now());
  const docsDir = options.docsDir || DOCS_DIR;
  const outputs = Array.isArray(options.outputs) ? options.outputs : FIRECRAWL_OUTPUTS;
  const verifyDeals = options.verifyDeals || verifyFirecrawlDeals;
  const graph=options.graphEvidenceIndex || loadInstagramGraphEvidence(options.graphEvidencePath).byKey;
  const summaries = [];

  for (const output of outputs) {
    const filePath = path.join(docsDir, output.file);
    if (!fs.existsSync(filePath)) {
      summaries.push({ file: output.file, status: 'missing', before: 0, after: 0 });
      continue;
    }

    const payload = readJson(filePath);
    const deals = Array.isArray(payload) ? payload : (Array.isArray(payload?.deals) ? payload.deals : []);
    const verifiedDeals = await verifyDeals(deals, {
      graphEvidenceIndex: graph,
      sourceKey: output.sourceKey,
      now,
      maxNetworkVerifications: Number(options.maxNetworkVerifications || process.env.FIRECRAWL_POST_VERIFY_MAX || 80),
      networkMaxAgeDays: 7,
      maxAcceptedAgeDays: 7,
      concurrency: Number(options.concurrency || process.env.FIRECRAWL_POST_VERIFY_CONCURRENCY || 4),
      timeoutMs: Number(options.timeoutMs || process.env.FIRECRAWL_POST_VERIFY_TIMEOUT_MS || 6000),
    });

    const nextPayload = Array.isArray(payload)
      ? verifiedDeals
      : {
          ...payload,
          totalDeals: verifiedDeals.length,
          centralReverifiedAt: now.toISOString(),
          centralReverifiedFrom: deals.length,
          deals: verifiedDeals,
        };
    if (options.write !== false) {
      const settings={root:path.dirname(docsDir),key:options.key,now};
      const source=output.file.replace(/^deals-pending-/,'').replace(/\.json$/,'');
      if(verifyDeals===verifyFirecrawlDeals && path.basename(docsDir)==='docs' &&
        FIRECRAWL_OUTPUTS.some(r=>r.file===output.file&&r.sourceKey===output.sourceKey)
        && discoveryPendingSources[source]===source
        && (options.key || process.env.DISCOVERY_STATE_KEY || process.env.DISCOVERY_STATE_REQUIRED==='1')) {
        bindVerifiedRows(source,deals,verifiedDeals,graph,settings);
      }
      writeJsonAtomic(filePath, nextPayload);
    }
    summaries.push({
      file: output.file,
      status: 'verified',
      before: deals.length,
      after: verifiedDeals.length,
      removed: Math.max(0, deals.length - verifiedDeals.length),
    });
  }

  return summaries;
}

async function main() {
  const summaries = await reverifyFirecrawlOutputs();
  console.log('Central Firecrawl re-verification');
  for (const summary of summaries) {
    console.log(`  ${summary.file}: ${summary.status} ${summary.before} -> ${summary.after}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().catch((error) => {
    console.error(`Central Firecrawl re-verification failed: ${error?.stack || error}`);
    process.exitCode = 1;
  });
}
