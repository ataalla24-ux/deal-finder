// One delivery whose public dispatch succeeded but whose separate Meta
// checkpoint publication failed. No input parameters, Slack client or resend.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {advanceDealLifecycle} from '../scraper/deal-lifecycle.js';
import {upsertReviewFeedback} from '../scraper/deal-review-feedback.js';
import {historicalGraphRecord} from '../scraper/instagram-media-checkpoint.js';
import {acknowledgeSlackDiscovery,normalizeDealWithGraphEvidence,validateAndDedupeDealsForSlack} from '../scraper/slack-notify.js';
import {discoveryCandidateHash,discoveryDeliveryReceipt} from '../scraper/discovery-work-handoff.js';
import {discoveryContentHash as hash,discoveryReceiptKey,loadDiscoveryState,readInstagramPublicationState,
  saveDiscoveryState} from '../scraper/discovery-work-state.js';
import {mergeDiscoveryPublication} from './discovery-work-publish.mjs';

const rootDir=fileURLToPath(new URL('../',import.meta.url));
const before='5372a5584fccd19a9a3dc3e4024e9b26f3c5dc35',after='22b1da55571518230e797cf88b5fb7d88c6d4f95';
const source='meta-instagram',prefix='source-state/discovery-work/meta-instagram/';
const selection='docs/deals-pending-meta-instagram.json';
const id='meta-ig-18109195697564854',ts='1798587232.390659',thread='1798587232.276789';
const sent=new Date(Math.floor(Number(ts)*1000)),postKey='instagram:DhfUjyggCGc';
const candidate='d4ed43a3edd2640f8bf58641de1d89cb2e3d794a6515cc31eebcdbf0b0c0ecac';
const digests={
  input:'9be3e3fc195fe849965c9e4dbebb6a578d86f9604478c88e14175fb12c5cecdf',
  card:'6b2e584593077364a7603ac5b361e8d189fc797448a757ecc7e3d0898e98504d',
  event:'911c7f5141492d5eeb5f72689bd47a208f7271bc91b9aa863a2d0c0818ce18fd',
  post:'990e173076d4577a7ea77dc25435e2d03e6d7df356bb9c91a8e512c109271ac2',
  allowed:'a60368eea45d1bc4e98a9c4e948dbd5c07999f62617bb707a9ac882a9c5edb28',
};
function check(value) {if(!value) throw Error('unverified-receipt');}
function one(rows,match) {
  const found=rows.filter(match);
  check(found.length===1);
  return found[0];
}
function git(args,input) {
  return execFileSync('git',args,{cwd:rootDir,input,maxBuffer:40*1024*1024,stdio:'pipe',
    env:{PATH:process.env.PATH,GIT_NO_REPLACE_OBJECTS:'1',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'}});
}
const read=(sha,file)=>JSON.parse(git(['show',sha+':'+file]));
const same=(deal,input)=>deal?.id===id||deal?.url===input.url||deal?.evidence?.mediaId===input.evidence.mediaId;

// A later dispatch can roll the aggregate queue and report forward. Only the
// two immutable snapshots attest to the original input and sent representation.
export async function verifyDispatch(readJSON=read) {
  const pending=readJSON(before,selection).deals;
  const input=one(pending,d=>d.id===id);
  check(hash(input)===digests.input && discoveryCandidateHash(input)===candidate);
  one(pending,d=>same(d,input));
  const output=name=>readJSON(after,'docs/'+name+'.json');
  const card=one(output('deals-pending-all').deals,d=>same(d,input)||d.slackTs===ts);
  const event=one(output('deal-review-feedback').events,e=>e.dealId===id||e.postKey===postKey||e.url===input.url||e.slackTs===ts);
  const report=output('deal-validity-report'),run=report.runProvenance;
  const allowed=one(report.allowed,d=>d.id===id||d.url===input.url);
  const post=one(output('instagram-graph-post-evidence').posts,p=>p.postKey===postKey||p.mediaId===input.evidence.mediaId||p.url===input.url);
  const seen=output('slack-seen-posts').seenAtByKey['instagram:p:DhfUjyggCGc'];
  for(const [name,row] of Object.entries({card,event,post,allowed})) check(hash(row)===digests[name]);
  check(run.repository==='ataalla24-ux/deal-finder' && run.runId==='52637369085' && run.runAttempt==='1'
    && run.event==='workflow_run' && run.checkoutSha===before && run.headSha===before);
  check(post.mediaId===input.evidence.mediaId && post.caption===input.caption && post.postKey===event.postKey);
  check(allowed.url===input.url && allowed.urlStatus==='HTTP 200' && !allowed.reasons.length);
  check([card,event].every(row=>row.slackTs===ts && row.slackThreadTs===thread));
  const {validatorPassedAt,slackSentAt:at}=card.pipelineLifecycle;
  check(event.slackSentAt===at && Date.parse(at)===Math.floor(+sent/1000)*1000
    && seen==='2026-12-29T23:33:52.478Z' && Date.parse(seen)>=+sent);
  const graphEvidence=new Map([[postKey,post]]);
  const normalized=normalizeDealWithGraphEvidence(input,source,graphEvidence);
  const {allowedDeals}=await validateAndDedupeDealsForSlack([normalized],{
    now:new Date(validatorPassedAt),graphEvidence,
    // Use only the successful URL check bound above. No online revalidation.
    inspectDealUrlHealth:async url=>{
      check(url===allowed.url);
      return {ok:true,status:200,finalUrl:url,dateHints:{},contentHints:{}};
    },
  });
  const passed=advanceDealLifecycle(one(allowedDeals,d=>d.id===id),'validator-passed',{at:validatorPassedAt});
  const rendered=advanceDealLifecycle({...passed,slackTs:ts,slackThreadTs:thread},'slack-sent',{at});
  const projection={...rendered,validity:{...rendered.validity,checkedAt:card.validity.checkedAt},
    imageApprovalRequired:true,imagePreparationState:'product-image-missing',order:1};
  check(hash(projection)===digests.card && hash(upsertReviewFeedback({},projection,{slackSentAt:at,at}).events[0])===digests.event);
  return {input,projection};
}

// If another producer has advanced, authenticate the original encrypted
// outbox separately, using batched reads of only the pinned manifest's files.
function originalCheckpoint(current,tmp) {
  const manifest=read(before,prefix+'manifest.json');
  check(manifest.source===source && manifest.digest==='218c4ffca9a5d01c764f2ef8cf0698154c2a52c8c6911bba0a35539ab15eb538');
  if(current.digest===manifest.digest) return current.state;
  const dir=path.join(tmp,prefix);
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify(manifest));
  const ids=[manifest.root,...manifest.indexes,...manifest.parts];
  check(ids.length<=10001 && ids.every(v=>/^[a-f0-9]{64}$/.test(v)));
  for(let i=0;i<ids.length;i+=64) {
    const group=ids.slice(i,i+64);
    const bytes=git(['cat-file','--batch'],group.map(v=>before+':'+prefix+v+'.json\n').join(''));
    let offset=0;
    for(const v of group) {
      const end=bytes.indexOf(10,offset),match=/^[a-f0-9]{40} blob (\d+)$/.exec(bytes.toString('ascii',offset,end));
      const size=Number(match?.[1]);
      check(end>=offset && size>0 && size<=8*1024*1024 && bytes[end+1+size]===10);
      fs.writeFileSync(path.join(dir,v+'.json'),bytes.subarray(end+1,end+1+size),{flag:'wx',mode:0o600});
      offset=end+2+size;
    }
    check(offset===bytes.length);
  }
  return current.remote(tmp).state;
}

function selected(root,input) {
  const file=path.join(root,selection);
  if(!fs.existsSync(file)) return false;
  check(fs.lstatSync(path.dirname(file)).isDirectory() && fs.lstatSync(file).isFile());
  const rows=JSON.parse(fs.readFileSync(file,'utf8')).deals.filter(d=>same(d,input));
  check(rows.length<=1);
  return rows.length===1 && discoveryCandidateHash(rows[0])===candidate;
}
const token=row=>discoveryReceiptKey(row.key,row.version);
function draft(state,input,key) {
  check(state?.source===source && state.version===1);
  const rows=state.outbox.filter(row=>row.key===key||same(row.deal,input));
  check(rows.length<=1);
  const row=rows[0];
  if(!row || row.key!==key || discoveryCandidateHash(row.deal)!==candidate) return;
  check(row.status==='candidate' && row.reason==='verified-candidate' && /^[a-f0-9]{64}$/.test(row.version)
    && !row.parent && !state.receipts[token(row)] && !state.decisions[token(row)]
    && !state.queue.some(q=>token(q)===token(row)) && !state.receiptPending?.includes(token(row))
    && (!state.inFlight||token(state.inFlight)!==token(row)));
  return row;
}

// Run the real sender's private binding and ACK path on the single verified
// draft in isolation. Nothing is written to the checkout before all checks pass.
async function isolatedReceipt(tmp,proof,row) {
  const root=path.join(tmp,'ack');
  fs.mkdirSync(path.join(root,'docs'),{recursive:true});
  fs.writeFileSync(path.join(root,selection),JSON.stringify({deals:[proof.input]}));
  saveDiscoveryState(source,{version:1,source,queue:[],outbox:[row],receipts:{}},{root});
  const ack=await acknowledgeSlackDiscovery(proof.projection,'slack-delivered',sent,root);
  check(ack?.acknowledged===1);
  const receipt=loadDiscoveryState(source,{root}).receipts[token(row)];
  check(discoveryDeliveryReceipt(token(row),receipt) && receipt.candidateHash===candidate
    && receipt.slackTs===ts && receipt.stage==='slack-delivered' && receipt.at===sent.toISOString());
  return receipt;
}

export async function reconcile(root=rootDir,fixtureRoot) {
  // Tests may compare two independently encrypted fixture directories. The
  // checkout itself always requires the fixed Git history, even via import.
  check(!fixtureRoot || fs.realpathSync(root)!==fs.realpathSync(rootDir));
  const proof=await verifyDispatch(),{input}=proof;
  const {key}=historicalGraphRecord({item:{id:input.evidence.mediaId}});
  const options={root,mediaSession:{}};
  const current=readInstagramPublicationState(options),state=current.state;
  check(state);
  const row=draft(state,input,key);
  const receipts=Object.entries(state.receipts).filter(([,r])=>r.key===key||r.candidateHash===candidate||r.slackTs===ts);
  check(receipts.length<=1);
  if(!receipts.length && (!row || !selected(root,input))) return 'not-pending';
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'confirmed-receipt-'));
  try {
    const original=fixtureRoot ? current.remote(fixtureRoot).state : originalCheckpoint(current,tmp);
    const frozen=draft(original,input,key);
    if(receipts.length) {
      const [handle,r]=receipts[0];
      check(!row && frozen && handle===token(frozen) && r.firstSeenAt===frozen.firstSeenAt
        && discoveryDeliveryReceipt(handle,r) && r.key===key && r.candidateHash===candidate
        && r.slackTs===ts && r.stage==='slack-delivered' && !r.reusedFrom && !r.verifiedCandidateHash
        && Math.abs(Date.parse(r.at)-sent)<1000);
      return 'already-confirmed';
    }
    if(!frozen || token(row)!==token(frozen) || row.firstSeenAt!==frozen.firstSeenAt) return 'not-pending';
    check(Date.parse(frozen.firstSeenAt)<=Date.parse(frozen.at) && Date.parse(frozen.at)<=+sent);
    const receipt=await isolatedReceipt(tmp,proof,frozen);
    const nextReceipts={...state.receipts,[token(row)]:receipt};
    const next=mergeDiscoveryPublication(state,state,{...state,receipts:nextReceipts});
    check(next.queue.length===state.queue.length && next.outbox.length===state.outbox.length-1
      && !next.outbox.includes(row) && hash(next.receipts)===hash(nextReceipts));
    check(current.confirm() && selected(root,input));
    const saved=saveDiscoveryState(source,next,options);
    check(saved.changed && readInstagramPublicationState({root}).digest===saved.digest);
    return 'reconciled';
  } finally {fs.rmSync(tmp,{recursive:true,force:true});}
}

if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  globalThis.fetch=async()=>{throw Error('offline-only');};
  try {
    check(process.argv.length===2);
    const status=await reconcile();
    if(process.env.GITHUB_OUTPUT)fs.appendFileSync(process.env.GITHUB_OUTPUT,'changed='+(status==='reconciled')+'\nstatus='+status+'\n');
    console.log('Meta receipt:',status);
  } catch {
    console.error('Meta receipt: verification failed');
    process.exitCode=1;
  }
}
