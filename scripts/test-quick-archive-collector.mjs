import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {archiveToken,archiveGuard,archiveCut,archiveCommit,needsSettlement} from '../scraper/discovery-archive.js';
import {collectorState,archivedCollectorRows} from '../scraper/discovery-collector-state.js';
import {archiveViennaPages,discoveryReceiptKey,loadDiscoveryState,readViennaPageContent,saveDiscoveryState} from '../scraper/discovery-work-state.js';
import {acknowledgeDiscoveryOutbox,attachDiscoveryReceipts} from '../scraper/discovery-work-handoff.js';
import {dailyPageIntake,prepareDailyIntake,registerDailyPage} from './vienna-daily.mjs';

const before=new Date('2026-11-15T10:00:00Z'),now=new Date('2026-12-28T19:00:00Z');
const token=row=>discoveryReceiptKey(row.key,row.version);
const deal={id:'fixture',title:'Kaffee gratis',url:'https://demo.invalid/coffee'};
function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'archive-collector-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  return {root,key:randomBytes(32).toString('hex'),now};
}
// Exact, isolated inventory. Never substitute a live file, key or environment setting.
function inventory(source,rows) {
  const secret=randomBytes(32).toString('hex');
  const tags=rows.map(row=>archiveToken(source,row.key,row.version,secret)).sort();
  const bytes=Buffer.from(JSON.stringify({version:1,snapshot:archiveCommit,cut:archiveCut,tags}));
  const lookup=archiveGuard(bytes,createHash('sha256').update(bytes).digest('hex'));
  return (name,row)=>!needsSettlement(row)&&lookup(name,row.key,row.version,secret);
}

test('archive preserves originals and pauses without reactivating exact versions or suppressing new evidence',()=>{
  const source='apify-discovery',start=collectorState(source,null,{now:before});
  const material={caption:'Gratis Kaffee'};
  const old=start.receive('post',{...material,locator:'signed-a'},material);
  start.defer(old,'ocr-failed');
  const active=start.receive('other',{...material,locator:'signed-a'},material);
  start.defer(active,'ocr-failed');
  const pauses={mediaHold:'2026-12-30T09:00:00Z',searchRetryAt:+now+120000,activeAgentJob:'fixture'};
  Object.assign(start.store,pauses);
  start.checkpoint();
  const original=structuredClone(old),match=inventory(source,[old]);
  const work=collectorState(source,start.store,{now},match);
  assert.deepEqual(work.pending(),[active]);
  assert.equal(work.firstSeen(old.key,material),before.toISOString());
  assert.equal(work.receive(old.key,{...material,locator:'signed-b'},material),undefined);
  work.defer(old,'should-not-change');
  work.close(old,'should-not-close');
  assert.throws(()=>work.split(old,[{key:'part',item:{}}]),/invalid-collector-split/);
  assert.throws(()=>work.stage(old,deal),/invalid-collector-handoff/);
  const retry=work.receive(active.key,{...material,locator:'signed-b'},material);
  assert.equal(retry.item.locator,'signed-b');
  assert.equal(retry.reason,'ocr-failed');
  const fresh=work.receive(old.key,{caption:'Gratis Espresso'});
  assert.notEqual(fresh.version,old.version);
  const counts=work.checkpoint();
  assert.equal(counts.pending,3); // physical balance, including the archived original
  assert.equal(counts.added,1);
  assert.equal(counts.repeated,2);
  assert.deepEqual(work.store.queue[0],original);
  assert.deepEqual(work.store.decisions,{});
  assert.deepEqual(work.store.receipts,{});
  const resumed=collectorState(source,structuredClone(work.store),{now},match);
  assert.deepEqual(resumed.pending(),[active,fresh]);
  assert.deepEqual(resumed.evidenceRows(),[original,active,fresh]);
  for(const [key,value] of Object.entries(pauses))assert.equal(resumed.store[key],value);
  const other='apify-import';
  assert.equal(collectorState(other,{...work.store,source:other},{now},match).pending().length,3);
});

test('settlement and exact candidate receipts take precedence over a prior inventory match',()=>{
  const source='instagram-ai',work=collectorState(source,null,{now:before});
  const rows=Array.from({length:8},(_,i)=>work.receive('version-'+i,{url:deal.url}));
  work.checkpoint();
  const match=inventory(source,rows);
  const [submitted,uncertain,retained,waiting,flying,held,candidate,quiet]=rows;
  submitted.model={status:'submitted'};
  uncertain.model={status:'uncertain'};
  work.store.receipts[token(retained)]={stage:'candidate-retained'};
  work.store.receiptPending=[token(waiting)];
  work.store.inFlight={key:flying.key,version:flying.version};
  held.reason='model-receipt-pending';
  candidate.retainedCandidate=deal;
  const snapshot=structuredClone(work.store);
  const next=collectorState(source,work.store,{now},match);
  assert.deepEqual(next.pending(),rows.slice(0,-1));
  assert.deepEqual([...archivedCollectorRows(source,next.store,match)],[quiet]);
  next.checkpoint();
  for(const key of ['queue','outbox','inFlight','receiptPending','receipts'])
    assert.deepEqual(next.store[key],snapshot[key]);
});

test('a pending handoff still needs the exact ACK; archived parents and children never become decisions',t=>{
  const options=fixture(t),source='vienna-websites',work=collectorState(source,null,{now:before});
  const parent=work.receive('original',{body:'before'});
  const [candidate]=work.split(parent,[{key:'offer',item:{deal}}]);
  work.stage(candidate,deal);
  const unresolved=work.receive('open',{body:'other'});
  const children=[{key:'hold',item:{unreadable:true}},{key:'new',item:{text:'ok'}}];
  const [hold,other]=work.split(unresolved,children);
  work.close(other,'no-offer');
  work.checkpoint();
  const match=inventory(source,[parent,candidate,hold]);
  saveDiscoveryState(source,work.store,options);
  const resume=()=>collectorState(source,loadDiscoveryState(source,options),{now},match);
  const pending=resume();
  assert.deepEqual(pending.pending(),[unresolved]);
  assert.equal(pending.outgoing().length,1);
  const attached=attachDiscoveryReceipts([deal],options).deals[0];
  const ack={...options,stage:'slack-delivered',slackTs:'1798484400.000001'};
  assert.equal(acknowledgeDiscoveryOutbox({...attached,title:'other'},ack).acknowledged,0);
  assert.equal(acknowledgeDiscoveryOutbox(attached,ack).acknowledged,1);
  assert.equal(acknowledgeDiscoveryOutbox(attached,ack).acknowledged,0);
  const after=resume(),newParent=after.receive('original',{body:'changed'});
  const [hidden,visible]=after.split(newParent,[children[0],{key:'new',item:{text:'new offer'}}]);
  assert.equal(hidden,undefined);
  assert.ok(visible);
  after.close(visible,'no-offer');
  after.close(newParent,'missing-child-is-not-a-decision',true);
  assert.equal(after.checkpoint().awaitingDelivery,0);
  assert.deepEqual(after.pending(),[unresolved,newParent]);
  assert.deepEqual(after.store.queue.find(row=>row.key==='hold'),hold);
  assert.deepEqual(after.store.queue[0],parent);
  for(const row of [parent,unresolved,hold,newParent])assert.equal(after.store.decisions[token(row)],undefined);
  assert.deepEqual(Object.keys(after.store.receipts),[token(candidate)]);
});

test('archived Vienna HTML still supports verified 304s and cannot suppress a changed HTTP 200',t=>{
  const options=fixture(t),source='vienna-websites',work=collectorState(source,null,{now:before});
  const task={url:deal.url},response={url:task.url,status:200,headers:{'content-type':'text/html'},body:'<main>Kaffee</main>'};
  const {parent}=dailyPageIntake(work).capture(task,response,before);
  work.defer(parent,'media-or-evidence-missing');
  work.checkpoint();
  saveDiscoveryState(source,work.store,options);
  const match=inventory(source,[parent]),session={};
  let forced=0;
  const state=collectorState(source,loadDiscoveryState(source,options),{now,save:(payload,commit)=>{
    if(commit.force)forced++;
    saveDiscoveryState(source,payload,options);
  }},match);
  state.archiveOriginals=()=>archiveViennaPages(state.evidenceRows(),options,session);
  state.verifyOriginal=row=>Boolean(readViennaPageContent(row,options));
  const intake=prepareDailyIntake(state),html=parent.item.html;
  assert.equal(forced,1);
  assert.equal(state.pending().length,0);
  assert.ok(intake.hasOriginal(task.url,html));
  const archived=loadDiscoveryState(source,options).queue[0];
  assert.equal(readViennaPageContent(archived,options),parent.item.content);
  assert.equal(archived.firstSeenAt,parent.firstSeenAt);
  const conditional=intake.capture(task,{status:304},now);
  const ok={status:'ok',dailyCache:{html}};
  registerDailyPage(state,task,ok,conditional);
  assert.equal(state.pending().length,0);
  assert.equal(intake.capture(task,response,now).parent,undefined);
  assert.ok(intake.capture(task,{...response,body:'<main>Neu: Gratis Kaffee!</main>'},now).parent);
  assert.equal(state.pending().length,1);
  const file=join(options.root,'source-state/discovery-work',source,archived.item.content.page+'.json');
  const bytes=readFileSync(file);
  writeFileSync(file,'{}');
  assert.throws(()=>intake.hasOriginal(task.url,html));
  assert.throws(()=>registerDailyPage(state,task,ok,conditional));
  writeFileSync(file,bytes);
  assert.deepEqual(loadDiscoveryState(source,options).queue[0],archived);
});

test('a later successful read on the same Vienna URL recovers independently of an archived failed attempt',()=>{
  const source='vienna-websites',work=collectorState(source,null,{now:before}),task={url:deal.url};
  const failure={status:'deferred',checkedAt:before.toISOString(),httpStatus:503,failureKind:'unavailable'};
  registerDailyPage(work,task,failure);
  work.checkpoint();
  const [failed]=work.store.queue;
  const original=structuredClone(failed),match=inventory(source,[failed]);
  const resumed=collectorState(source,work.store,{now},match);
  registerDailyPage(resumed,task,{...failure,checkedAt:now.toISOString()});
  assert.equal(resumed.pending().length,0);
  const intake=dailyPageIntake(resumed);
  const capture=intake.capture(task,{status:200,url:task.url,body:'<main>Kaffee gratis</main>',
    headers:{'content-type':'text/html'}},now);
  assert.notEqual(capture.parent.version,failed.version);
  registerDailyPage(resumed,task,{status:'ok',checkedAt:now.toISOString(),homepageDeals:[deal]},capture);
  assert.equal(resumed.checkpoint().awaitingDelivery,1);
  assert.equal(resumed.outgoing()[0].parent.version,capture.parent.version);
  assert.deepEqual(resumed.store.queue[0],original);
  assert.deepEqual(resumed.store.decisions,{});
  assert.deepEqual(resumed.store.receipts,{});
});
