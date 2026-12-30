// Fixed historical delivery only. No Slack API, approval state or provider
// lookup. A Power page can hold multiple offers with the same URL and text.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {normalizeDealWithGraphEvidence} from '../scraper/slack-notify.js';
import {advanceDealLifecycle} from '../scraper/deal-lifecycle.js';
import {upsertReviewFeedback} from '../scraper/deal-review-feedback.js';
import {dealImagePreviewBlock} from '../scraper/deal-image-pilot.js';
import {discoveryContentHash as hash,discoveryReceiptKey,loadDiscoveryState} from '../scraper/discovery-work-state.js';
import {acknowledgeDiscoveryOutbox,createDiscoveryLookup,discoveryCandidateHash,discoveryDeliveryReceipt} from '../scraper/discovery-work-handoff.js';

const rootDir=fileURLToPath(new URL('../',import.meta.url)),source='power',pending='docs/deals-pending-power.json';
const before='5f3a90927f842b00eff6489da17bc914b298cf62',after='a4835537f05f07eb80578ec93ac9d51b9d8696a8';
const id='power-food-a2c469f9a3ca',ts='1798588849.601279',thread='1798588849.069749';
const candidate='05343403d7f6af064a97eeadac820aba0ead617b67e6ed8824f813e68fb99962';
const options={cwd:rootDir,stdio:'pipe',maxBuffer:40*1024*1024,
  env:{PATH:process.env.PATH,GIT_NO_REPLACE_OBJECTS:'1',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'}};
const prefix='source-state/discovery-work/power/';
const cache=new Map();
export function historicalJSON(ref) {
  check([before+':'+pending,after+':docs/deals-pending-all.json',after+':docs/deal-review-feedback.json',
    after+':docs/deal-validity-report.json'].includes(ref));
  if(!cache.has(ref)) cache.set(ref,execFileSync('git',['show',ref],options));
  return JSON.parse(cache.get(ref));
}
function check(value) {if(!value)throw Error('unverified-power-receipt');}
function one(rows,match) {
  const found=rows.filter(match);
  check(found.length===1);
  return found[0];
}
const same=deal=>deal.id===id||discoveryCandidateHash(deal)===candidate;
const token=row=>discoveryReceiptKey(row.key,row.version);

export function verifyPowerDispatch(read=historicalJSON) {
  const input=one(read(before+':'+pending).deals,same);
  const output=name=>read(after+':docs/'+name+'.json');
  const card=one(output('deals-pending-all').deals,d=>d.id===id||d.slackTs===ts);
  const event=one(output('deal-review-feedback').events,e=>e.dealId===id||e.slackTs===ts);
  const report=output('deal-validity-report'),run=report.runProvenance,allowed=one(report.allowed,d=>d.id===id);
  check(hash(input)==='83cb6f3ce0ab7237a1b8bd42aa8072f0dc0e0ab1a459daeb1709030bdd06f803' && discoveryCandidateHash(input)===candidate);
  check(hash(card)==='368d79ca022e17c155b8cd2404d8e28c599b43e05e8c4dcc7d54a0e43387199f');
  check(hash(event)==='a385c6b48c907264c6bcc3a1b3b7f4c3ac01e452c75bdc7ae40b08f802b22ad6');
  check(hash(allowed)==='97d520d2e8b7d6fc27b4c8e7155f6eaa3e1b9e78aaf2f8573eff8410413ad290');
  check(run.checkoutSha===before && run.runId==='52640956617'
    && hash(run)==='b27655e3f126025ecf53e489cdff572530c21ff32318915ac9baa141e39d7b74');
  const {validatorPassedAt,slackSentAt:at}=card.pipelineLifecycle;
  // markDealSlackSent records the actual send clock on the image, while the
  // public lifecycle and review history retain only its whole seconds.
  const sent=new Date(card.pendingDealImage.sentAt);
  check([card,event].every(r=>r.slackTs===ts && r.slackThreadTs===thread)
    && card.pendingDealImage.slackMessageTs===ts && dealImagePreviewBlock(card,{enabled:true,now:sent})
    && +sent>=Math.floor(Number(ts)*1000) && Math.floor(+sent/1000)*1000===Date.parse(at));
  // Reproduce only the recorded normalization and validation metadata.
  // Never simulate a rendered merchant page or invent new validity evidence.
  const {validOn,validFrom,validUntil,city,address,...base}=normalizeDealWithGraphEvidence(input,source,new Map());
  const {sourceDate,sourceDateSource,expirySource}=allowed;
  check(![validOn,validFrom,validUntil,city,address].some(Boolean) && sourceDate===input.discoveredAt
    && allowed.url===input.url && allowed.urlStatus==='HTTP 200' && !allowed.reasons.length);
  const passed=advanceDealLifecycle({...base,pubDate:sourceDate,sourcePublishedAt:sourceDate,
    pubDateSource:sourceDateSource,sourcePublishedAtSource:sourceDateSource,expirySource,expiresSource:expirySource,
    expiryKind:'recurring',expiryDisplayText:input.expires,dateConfidence:'low',validity:card.validity,
    officialFoodReverifiedAt:card.officialFoodReverifiedAt},'validator-passed',{at:validatorPassedAt});
  const rendered=advanceDealLifecycle({...passed,slackTs:ts,slackThreadTs:thread},'slack-sent',{at});
  const projection={...rendered,imageApprovalRequired:true,pendingDealImage:card.pendingDealImage,order:1};
  check(hash(projection)===hash(card) && hash(upsertReviewFeedback({},projection,{at,slackSentAt:at}).events[0])===hash(event));
  return {input,sent};
}

function originalPowerState(current) {
  const manifest=execFileSync('git',['show',before+':'+prefix+'manifest.json'],options);
  const {source:name,root:head,parts,indexes}=JSON.parse(manifest);
  check(name===source);
  // loadDiscoveryState authenticated the entire current payload, including
  // its manifest digest. Only an advanced producer needs the older files.
  if(manifest.equals(fs.readFileSync(path.join(rootDir,prefix,'manifest.json'))))return current;
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'power-receipt-'));
  try {
    const dir=path.join(root,prefix),ids=[head,...parts,...indexes];
    check(ids.length<=10001 && ids.every(v=>/^[a-f0-9]{64}$/.test(v)));
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,'manifest.json'),manifest);
    const input=ids.map(v=>before+':'+prefix+v+'.json\n').join('');
    const bytes=execFileSync('git',['cat-file','--batch'],{...options,input});
    let offset=0;
    for(const v of ids) {
      const end=bytes.indexOf(10,offset);
      const size=Number(/^[a-f0-9]{40} blob (\d+)$/.exec(bytes.toString('ascii',offset,end))?.[1]);
      check(end>=offset && size>0 && size<=8*1024*1024 && bytes[end+1+size]===10);
      fs.writeFileSync(path.join(dir,v+'.json'),bytes.subarray(end+1,end+1+size),{flag:'wx',mode:0o600});
      offset=end+2+size;
    }
    check(offset===bytes.length);
    return loadDiscoveryState(source,{root});
  } finally {fs.rmSync(root,{recursive:true,force:true});}
}

export function reconcilePower(root=rootDir,fixtureRoot) {
  check(Boolean(fixtureRoot)===(fs.realpathSync(root)!==fs.realpathSync(rootDir)));
  const {input,sent}=verifyPowerDispatch();
  const state=loadDiscoveryState(source,{root});
  const original=fixtureRoot ? loadDiscoveryState(source,{root:fixtureRoot}) : originalPowerState(state);
  check([original,state].every(s=>s?.source===source && s.version===1));
  const row=one(original.outbox,r=>same(r.deal)),handle=token(row),snapshot=row.item.snapshot;
  const {_discoveryWork,...deal}=row.deal;
  check(hash(deal)===hash(input) && hash(row.item.deal)===hash(input) && row.item.parserVersion==='complete-2'
    && snapshot.finalUrl===input.url && snapshot.httpStatus===200 && !snapshot.truncated
    && row.parent.key===snapshot.url && row.key===snapshot.url+'#offer-'+candidate
    && row.version===hash(['discovery-20261218-1',{version:'complete-2',dealHash:candidate}])
    && hash(_discoveryWork)===hash({source,key:row.key,version:row.version}) && Date.parse(row.firstSeenAt)<=+sent);
  const matches=s=>Object.entries(s.receipts).filter(([k,r])=>k===handle||r.candidateHash===candidate||r.slackTs===ts);
  const related=state.outbox.filter(r=>same(r.deal)||r.key===row.key),receipts=matches(state);
  check(!matches(original).length && related.length<=1 && receipts.length<=1);
  const receipt={key:row.key,version:row.version,parent:row.parent,firstSeenAt:row.firstSeenAt,
    stage:'slack-delivered',at:sent.toISOString(),slackTs:ts,candidateHash:candidate};
  if(receipts.length) {
    const [key,prior]=receipts[0];
    check(!related.length && key===handle && discoveryDeliveryReceipt(key,prior) && hash(prior)===hash(receipt));
    return 'already-confirmed';
  }
  if(!related.length || hash(related[0])!==hash(row))return 'not-pending';
  check([original,state].every(s=>!s.decisions[handle] && !s.queue.some(q=>token(q)===handle)));
  const lookup=createDiscoveryLookup({root,sources:[source]});
  if(!lookup(input)?.length)return 'not-pending';
  check(lookup(input).length===1 && JSON.parse(fs.readFileSync(path.join(root,pending))).deals.filter(same).length===1);
  // The normal handoff reopens the authenticated state and accepts the
  // collector's selected input only. Verify the complete single-row delta.
  const result=acknowledgeDiscoveryOutbox(input,{root,lookup,stage:receipt.stage,slackTs:ts,now:sent});
  const expected={...state,outbox:state.outbox.filter(r=>r!==related[0]),receipts:{...state.receipts,[handle]:receipt}};
  check(result.acknowledged===1 && hash(loadDiscoveryState(source,{root}))===hash(expected));
  return 'reconciled';
}

if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  globalThis.fetch=async()=>{throw Error('offline-only');};
  try {
    check(process.argv.length===2);
    const status=reconcilePower();
    if(process.env.GITHUB_OUTPUT)fs.appendFileSync(process.env.GITHUB_OUTPUT,'changed='+(status==='reconciled')+'\nstatus='+status+'\n');
    console.log('Power receipt:',status);
  } catch {
    console.error('Power receipt: verification failed');
    process.exitCode=1;
  }
}
