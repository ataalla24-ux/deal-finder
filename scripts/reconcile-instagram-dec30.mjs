// Four confirmed replies from run 52825405975. No live sender, current
// validator decisions or approvals. Bind every proof before a single save.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {advanceDealLifecycle} from '../scraper/deal-lifecycle.js';
import {upsertReviewFeedback} from '../scraper/deal-review-feedback.js';
import {dealImagePreviewBlock,markDealImagePreviewSent} from '../scraper/deal-image-pilot.js';
import {historicalGraphRecord} from '../scraper/instagram-media-checkpoint.js';
import {acknowledgeSlackDiscovery,normalizeDealWithGraphEvidence,prepareSlackImageDeals,validateAndDedupeDealsForSlack} from '../scraper/slack-notify.js';
import {discoveryCandidateHash,discoveryDeliveryReceipt} from '../scraper/discovery-work-handoff.js';
import {discoveryContentHash as hash,discoveryReceiptKey,loadDiscoveryState,readInstagramPublicationState,
  saveDiscoveryState} from '../scraper/discovery-work-state.js';
import {mergeDiscoveryPublication} from './discovery-work-publish.mjs';
import {readArchivedInstagram} from './instagram-media-batch.mjs';
import {receiptSummary} from './verify-instagram-dec30-receipts.mjs';

const rootDir=fileURLToPath(new URL('../',import.meta.url));
const before='433c96fd587f3decc808078957c827040be16eec',after='028c64ca25e40365be3dd2e863dcebe2f33f09e1';
const digest='56496c5207a78e8a3491f5035c966d16e2d88647ff80140188d77716815a90f0';
const source='meta-instagram',selection='docs/deals-pending-meta-instagram.json';
const thread='1798659901.527919';
const pins=[
  [2,'18667398313058865','1798659902.758999','Dhk8EUERgqN','30e3f3f71fdbf1024ad55da1d8b0e79cbb0977e13ec0f98de6bda2d8ad01ebc0'],
  [4,'17917943259669905','1798659914.130279','DhkXna0MbI5','851d15e219f39c877c0c94fa58075cf025ce2d03a9291efcc16c681d4e0219ae'],
  [5,'18127416269069869','1798659924.334089','DhkXXmXMgV-','a5d3ceb8fa40e2f2c04cacd5611d82ccbd5a01c3e3cd7a8b23a77dd9ddea607b'],
  [18,'18220479031361844','1798659948.047329','DhkUjXnxQLe','0fafa0c807d7cca711f0d9a38191a245eb3d465e170b752263b729b7521e090c'],
];
const check=v=>{if(!v)throw Error('unverified-dec30-receipt');};
const one=(items,predicate)=>{const a=items.filter(predicate);check(a.length===1);return a[0];};
const token=row=>discoveryReceiptKey(row.key,row.version);
const same=(d,input)=>d?.id===input.id || d?.url===input.url || d?.evidence?.mediaId===input.evidence.mediaId;
const read=(sha,file)=>JSON.parse(execFileSync('git',['show',sha+':'+file],{
  cwd:rootDir,maxBuffer:64*1024*1024,stdio:'pipe',
  env:{PATH:process.env.PATH,GIT_NO_REPLACE_OBJECTS:'1',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'}}));

export async function verifyDispatch(readJSON=read) {
  const prior=readJSON(before,selection).deals;
  const output=name=>readJSON(after,'docs/'+name+'.json');
  const sent=output('deals-pending-all').deals,events=output('deal-review-feedback').events;
  const report=output('deal-validity-report'),run=report.runProvenance;
  const seen=output('slack-seen-posts').seenAtByKey,posts=output('instagram-graph-post-evidence').posts;
  check(run.repository==='ataalla24-ux/deal-finder' && run.runId==='52825405975' && run.runAttempt==='1'
    && run.event==='workflow_dispatch' && run.checkoutSha===before && run.headSha==='0af56aebdf8d93e350ffc14e95610fdd93358bd2');
  const proofs=[];
  for(const [order,mediaId,ts,code,expected] of pins) {
    const id='meta-ig-'+mediaId,key='instagram:'+code;
    const input=one(prior,d=>d.id===id);
    one(prior,d=>same(d,input));
    const card=one(sent,d=>same(d,input)||d.slackTs===ts);
    const event=one(events,e=>e.dealId===id||e.postKey===key||e.url===input.url||e.slackTs===ts);
    const post=one(posts,p=>p.postKey===key||p.mediaId===mediaId||p.url===input.url);
    const allowed=one(report.allowed,d=>d.id===id||d.url===input.url);
    const observed=seen['instagram:reel:'+code];
    check(hash({input,card,event,post,allowed,observed})===expected);
    check(post.mediaId===mediaId && input.evidence.mediaId===mediaId && post.caption===input.caption && post.postKey===event.postKey);
    check(allowed.url===input.url && allowed.urlStatus==='HTTP 200' && !allowed.reasons.length);
    check(card.order===order && [card,event].every(r=>r.slackTs===ts && r.slackThreadTs===thread));
    const {validatorPassedAt,slackSentAt:at}=card.pipelineLifecycle;
    const reply=Math.floor(Number(ts)*1000),sentAt=new Date(card.pendingDealImage?.sentAt||reply);
    check(event.slackSentAt===at && Date.parse(at)===Math.floor(reply/1000)*1000
      && reply<=+sentAt && +sentAt<=Date.parse(observed) && Date.parse(observed)-reply<1000);
    const graphEvidence=new Map([[key,post]]);
    const normalized=normalizeDealWithGraphEvidence(input,source,graphEvidence);
    let inspected=0;
    const {allowedDeals,validation}=await validateAndDedupeDealsForSlack([normalized],{
      now:new Date(validatorPassedAt),graphEvidence,inspectDealUrlHealth:async url=>{
        check(url===allowed.url);inspected++;
        return {ok:true,status:200,finalUrl:url,dateHints:{},contentHints:{}};
      },
    });
    check(inspected===1 && hash(validation.report.allowed)===hash([allowed]));
    const passed=advanceDealLifecycle(one(allowedDeals,d=>d.id===id),'validator-passed',{at:validatorPassedAt});
    const fresh={...passed,validity:{...passed.validity,checkedAt:card.validity.checkedAt}};
    // Revalidate the exact historical preview, never select another image.
    const now=new Date(card.pendingDealImage?.preparedAt||validatorPassedAt);
    const prepared=await prepareSlackImageDeals([fresh],{root:rootDir,now,prepareImage:async d=>{
      if(order===2) {
        check(!card.pendingDealImage && card.imagePreparationState==='product-image-missing');
        return {...d,imageApprovalRequired:true,imagePreparationState:'product-image-missing'};
      }
      const {slackMessageTs,sentAt:stamp,...preview}=card.pendingDealImage;
      check(slackMessageTs===ts && stamp===sentAt.toISOString() && preview.offerId===id
        && preview.sourceURL===input.url && preview.selectionVersion===4);
      const result={...d,imageApprovalRequired:true,pendingDealImage:preview};
      check(dealImagePreviewBlock(result,{enabled:true,now}));
      return result;
    }});
    check(prepared.ready.length===1 && !prepared.deferred.length);
    const projected=prepared.ready[0];
    const rendered=advanceDealLifecycle({...projected,slackTs:ts,slackThreadTs:thread},'slack-sent',{at});
    markDealImagePreviewSent(rendered,ts,sentAt);
    const projection={...rendered,order};
    check(hash(projection)===hash(card) && hash(upsertReviewFeedback({},projection,{slackSentAt:at,at}).events[0])===hash(event));
    proofs.push({projection,input,sentAt,ts,key:historicalGraphRecord({item:{id:mediaId}}).key});
  }
  return proofs;
}

function selected(root,proofs) {
  const file=path.join(root,selection);
  check(fs.lstatSync(path.dirname(file)).isDirectory() && fs.lstatSync(file).isFile());
  const rows=JSON.parse(fs.readFileSync(file,'utf8')).deals;
  return proofs.every(({input})=>{
    const found=rows.filter(d=>same(d,input));
    return found.length===1 && discoveryCandidateHash(found[0])===discoveryCandidateHash(input);
  });
}
function candidate(state,{key,input}) {
  const row=one(state.outbox,r=>r.key===key || same(r.deal,input));
  check(row.key===key && discoveryCandidateHash(row.deal)===discoveryCandidateHash(input)
    && !state.receipts[token(row)] && !state.decisions[token(row)] && !row.parent
    && !state.queue.some(q=>token(q)===token(row)));
  return row;
}
async function replay(proofs,rows) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'verified-instagram-delivery-'));
  try {
    fs.mkdirSync(path.join(root,'docs'));
    fs.writeFileSync(path.join(root,selection),JSON.stringify({deals:proofs.map(p=>p.input)}),{mode:0o600});
    saveDiscoveryState(source,{version:1,source,queue:[],outbox:rows,receipts:{},decisions:{}},{root});
    for(const {projection,sentAt} of proofs) {
      const result=await acknowledgeSlackDiscovery(projection,'slack-delivered',sentAt,root);
      check(result?.acknowledged===1);
    }
    const done=loadDiscoveryState(source,{root});
    check(!done.outbox.length && receiptSummary(done).matchedReceipt===4);
    return done.receipts;
  } finally {fs.rmSync(root,{recursive:true,force:true});}
}

export async function reconcile(root=rootDir,fixtureRoot) {
  check(!fixtureRoot || fs.realpathSync(root)!==fs.realpathSync(rootDir));
  const proofs=await verifyDispatch();
  const options={root,mediaSession:{}};
  const current=readInstagramPublicationState(options),state=current.state;
  const archive=fixtureRoot ? current.remote(fixtureRoot) : readArchivedInstagram(before,rootDir);
  check((fixtureRoot || archive.digest===digest) && receiptSummary(archive.state).pendingExact===4);
  const originals=proofs.map(proof=>candidate(archive.state,proof));
  const inventory=receiptSummary(state);
  if(inventory.matchedReceipt!==4 && inventory.pendingExact!==4)return 'not-pending';
  if(inventory.pendingExact && !selected(root,proofs))return 'not-pending';
  for(const [i,old] of originals.entries()) {
    const {ts,sentAt}=proofs[i];
    check(Date.parse(old.firstSeenAt)<=Date.parse(old.at) && Date.parse(old.at)<=+sentAt);
    if(inventory.matchedReceipt===4) {
      const receipt=state.receipts[token(old)];
      check(discoveryDeliveryReceipt(token(old),receipt) && receipt.firstSeenAt===old.firstSeenAt
        && receipt.slackTs===ts && receipt.candidateHash===discoveryCandidateHash(old.deal)
        && Math.abs(Date.parse(receipt.at)-sentAt)<1000);
    } else {
      const live=candidate(state,proofs[i]);
      check(token(live)===token(old) && live.firstSeenAt===old.firstSeenAt);
    }
  }
  if(inventory.matchedReceipt===4)return 'already-confirmed';
  const restored=await replay(proofs,originals);
  const receipts={...state.receipts,...restored};
  const next=mergeDiscoveryPublication(state,state,{...state,receipts});
  const kept=state.outbox.filter(r=>!Object.hasOwn(restored,token(r)));
  check(state.outbox.length-kept.length===4 && hash(next.outbox)===hash(kept)
    && hash(next.queue)===hash(state.queue) && hash(next.receipts)===hash(receipts)
    && receiptSummary(next).matchedReceipt===4);
  check(current.confirm() && selected(root,proofs));
  const saved=saveDiscoveryState(source,next,options);
  check(saved.changed && readInstagramPublicationState({root}).digest===saved.digest);
  return 'reconciled';
}

if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  globalThis.fetch=async()=>{throw Error('offline-only');};
  try {
    check(process.argv.length===2);
    const status=await reconcile();
    if(process.env.GITHUB_OUTPUT)fs.appendFileSync(process.env.GITHUB_OUTPUT,'changed='+(status==='reconciled')+'\nstatus='+status+'\n');
    console.log('Verified December 30 Instagram deliveries:',status);
  } catch {
    console.error('Instagram delivery verification failed');
    process.exitCode=1;
  }
}
