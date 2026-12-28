import test from 'node:test';
import assert from 'node:assert/strict';
import {collectorState} from '../scraper/discovery-collector-state.js';
import {needsSettlement} from '../scraper/discovery-archive.js';
import {discoveryReceiptKey} from '../scraper/discovery-work-state.js';
import {registerInstagramInputs,prepareInstagramInputs,classifyInstagramWork} from '../scraper/instagram-ai-agent.js';

const source='instagram-ai';
const now=new Date('2026-12-28T18:20:00Z');
const url='https://www.instagram.com/p/MockReceipt01/';
const seed=()=>({url,title:'Kaffee in Wien',source:'deferred-web'});
const post=(price='1')=>({...seed(),preview:{status:200,caption:'Kaffee für '+price+' Euro',pubDate:now.toISOString()}});
const rowFor=(work,candidate)=>[...registerInstagramInputs(work,[candidate]).values()][0];
const noModel={enabled:true,apiKey:'fixture-only',fetchImpl:()=>assert.fail('duplicate paid request')};
const denyRender={enabled:true,browserType:{launch:()=>assert.fail('unexpected browser launch')}};
const token=r=>discoveryReceiptKey(r.key,r.version);
const rejected={index:0,accept:false,confidence:0.97,reason:'No discount',brand:'',title:'',description:'',
  type:'rabatt',category:'',expires:''};
const completed=row=>({status:'complete',version:row.version,response:rejected});
function setup() {
  const work=collectorState(source,null,{now});
  const old=rowFor(work,post());
  const match=(name,row)=>name===source && old.key===row.key && old.version===row.version && !needsSettlement(row);
  return {work,old,resume:()=>collectorState(source,work.store,{now},match)};
}
async function preview(work,candidate,response,render=denyRender) {
  const rows=registerInstagramInputs(work,[candidate]);
  let attempts=0;
  const result=await prepareInstagramInputs(work,[candidate],rows,new Map(),{
    preview:{enabled:true,sleep:async()=>{},fetchPreview:async()=>{
      attempts++;
      return structuredClone(response);
    }},render,
  });
  return {...result,attempts};
}

test('repeating an archived post cannot select an unrelated active row with the same URL',async()=>{
  const {resume}=setup(),work=resume();
  const newer=rowFor(work,post('2'));
  const saved=structuredClone(newer);
  const old=post();
  const {attempts,ready,active}=await preview(work,old,null);
  assert.equal(attempts,0);
  assert.equal(active.length,0);
  assert.equal(ready.size,0);
  assert.deepEqual(work.pending(),[saved]);
  assert.equal((await classifyInstagramWork(active,work,ready,noModel)).requested.length,0);
  assert.equal(rowFor(work,post('2')),newer);
});

test('preview matching an archived revision must not render or classify that preview against its seed',async()=>{
  const {resume,old}=setup(),work=resume(),saved=structuredClone(old);
  const first=await preview(work,seed(),post().preview);
  assert.equal(first.attempts,1);
  assert.equal(first.active.length,0);
  assert.equal(first.ready.size,0);
  assert.equal((await classifyInstagramWork(first.active,work,first.ready,noModel)).requested.length,0);
  const next=await preview(resume(),seed(),post().preview);
  assert.equal(next.attempts,0);
  assert.equal(next.active.length,0);
  assert.deepEqual(old,saved);
  assert.equal(work.store.queue.length,2);
  assert.equal(work.store.queue[1].reason,'superseded-version');
  assert.deepEqual(work.store.receipts,{});
  assert.deepEqual(work.store.decisions,{});
});

test('new price or missing original evidence still gets its own revision and only one model request',async()=>{
  const {resume,old}=setup(),work=resume();
  const {ready,active,attempts}=await preview(work,seed(),post('2').preview,{enabled:false});
  assert.equal(attempts,1);
  assert.equal(active.length,1);
  const row=ready.get(old.key);
  assert.notEqual(row.version,old.version);
  assert.equal(row.item.preview.caption,post('2').preview.caption);
  let calls=0;
  const fresh=await classifyInstagramWork(active,work,ready,{...noModel,fetchImpl:async()=>{
    calls++;
    assert.equal(row.model.status,'submitted');
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({deals:[rejected]})}}]});
  }});
  assert.equal(fresh.requested.length,1);
  assert.equal(calls,1);
  assert.equal(row.model.status,'complete');
  const again=resume();
  const replay=await preview(again,post('2'),null);
  assert.equal(replay.attempts,0);
  assert.equal(replay.active.length,1);
  assert.equal((await classifyInstagramWork(replay.active,again,replay.ready,noModel)).requested.length,0);
  assert.equal(replay.active[0].modelReviewed,true);
  const more={...post('2'),sourceDeal:{url,originalCaption:'Gilt bis Freitag'}};
  assert.notEqual(rowFor(again,more).version,row.version);
});

test('a pending or completed model receipt survives an older seed, known URL and restart',async()=>{
  for(const status of ['submitted','uncertain','complete']){
    const {work,old}=setup();
    old.model=status==='complete'?completed(old):{status,version:old.version,at:now.toISOString()};
    old.reason=status==='complete'?'verification-required':'model-receipt-pending';
    const before=structuredClone(old);
    const next=collectorState(source,work.store,{now});
    const result=await preview(next,seed(),post().preview);
    assert.equal(result.attempts,1);
    assert.equal(result.active.length,status==='complete'?1:0);
    assert.equal((await classifyInstagramWork(result.active,next,result.ready,noModel)).requested.length,0);
    const known=new Map([[old.key,'already-queued-in-slack']]);
    assert.equal(registerInstagramInputs(next,[post()],known).size,0);
    assert.deepEqual(old,before);
    const fresh=rowFor(next,post('4'));
    assert.notEqual(fresh.version,old.version);
    assert.deepEqual(old,before);
    assert.equal(next.pending().includes(old),true);
  }
});

test('in-flight, pending and retained references cannot be overwritten by a superseding version',async()=>{
  for(const setupHold of [
    (s,r)=>s.inFlight={key:r.key,version:r.version},
    (s,r)=>s.receiptPending=[token(r)],
    (s,r)=>s.receipts[token(r)]={stage:'candidate-retained'},
    (s,r)=>r.reason='candidate-handoff-pending',
    (s,r)=>r.model={status:'complete',version:'0'.repeat(64),response:rejected},
  ]){
    const {work,old}=setup();
    setupHold(work.store,old);
    const saved=structuredClone(work.store);
    const next=collectorState(source,work.store,{now});
    const result=await preview(next,post(),null);
    assert.equal(result.attempts,0);
    assert.equal(result.active.length,0);
    assert.ok(rowFor(next,post('3')));
    assert.deepEqual(old,saved.queue[0]);
    for(const k of ['receipts','receiptPending','inFlight']) assert.deepEqual(next.store[k],saved[k]);
  }
});

test('an exact handoff or terminal decision does not reappear under a preview key or alter the outbox',async()=>{
  for(const action of ['stage','close']){
    const {work,old}=setup();
    if(action==='stage') work.stage(old,{id:'coffee',url,title:'Kaffee in Wien'});
    else work.close(old,'no-offer');
    work.checkpoint();
    const saved=structuredClone(work.store);
    const next=collectorState(source,work.store,{now});
    const result=await preview(next,seed(),post().preview);
    assert.equal(result.attempts,1);
    assert.equal(result.active.length,0);
    assert.equal(result.ready.size,0);
    for(const k of ['receipts','decisions','outbox']) assert.deepEqual(next.store[k],saved[k]);
  }
});

test('model gate rejects stale and duplicate candidate bindings before any paid request',async()=>{
  const {work,old}=setup(),ready=new Map([[old.key,old]]);
  let calls=0;
  const submit=items=>classifyInstagramWork(items,work,ready,{...noModel,fetchImpl:async()=>{calls++;}});
  await assert.rejects(submit([post('3')]),/missing-instagram-work-row/);
  await assert.rejects(submit([post(),post()]),/missing-instagram-work-row/);
  work.stage(old,{id:'coffee',url,title:'Coffee'});
  await assert.rejects(submit([post()]),/missing-instagram-work-row/);
  assert.equal(calls,0);
});

test('a retired seed after a crash cannot mask a saved model result or be substituted for it',async()=>{
  const work=collectorState(source,null,{now});
  const first=await preview(work,seed(),post('2').preview,{enabled:false});
  const [successor]=first.ready.values();
  successor.model=completed(successor);
  work.checkpoint();
  const next=collectorState(source,structuredClone(work.store),{now});
  const rows=registerInstagramInputs(next,[seed()]);
  const resumed=rows.get(successor.key);
  assert.equal(resumed.version,successor.version);
  const items=[structuredClone(resumed.item)];
  const result=await prepareInstagramInputs(next,items,rows,new Map(),{
    preview:{enabled:true,fetchPreview:async()=>assert.fail('duplicate preview')},render:denyRender,
  });
  assert.equal(result.previewErrors.stats.attempted,0);
  assert.equal(result.active.length,1);
  assert.equal((await classifyInstagramWork(result.active,next,result.ready,noModel)).requested.length,0);
  assert.equal(items[0].modelReviewed,true);
  await assert.rejects(classifyInstagramWork([seed()],next,result.ready,noModel),/missing-instagram-work-row/);
});

test('pre-POST push failure restores only the unsent batch for the final publisher',async()=>{
  let saved,forced=0,writes=0,calls=0;
  const work=collectorState(source,null,{now,save(state,commit){
    saved=structuredClone(state);
    if(commit.force && ++forced===3)throw Error('discovery-git-push-failed');
  }});
  const items=Array.from({length:8},(_,i)=>({...post(),url:'https://www.instagram.com/p/MockBatch'+i+'/'}));
  const ready=registerInstagramInputs(work,items);
  const held=[...ready.values()].slice(0,2);
  for(const [i,row] of held.entries()){
    row.model={version:row.version,status:i?'submitted':'uncertain',at:'2026-12-27T18:20:00Z'};
    row.reason='model-receipt-pending';
  }
  const before=structuredClone(held);
  await assert.rejects(classifyInstagramWork(items,work,ready,{...noModel,now,
    localCheckpoint:{load:()=>structuredClone(saved),save:s=>{writes++;saved=structuredClone(s);}},
    fetchImpl:async()=>{
      calls++;
      return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({
        deals:[0,1,2,3].map(index=>({...rejected,index})),
      })}}]});
    },
  }),/discovery-git-push-failed/);
  assert.deepEqual([forced,calls,writes],[3,1,1]);
  assert.deepEqual(saved.queue.slice(0,2),before);
  assert.ok(saved.queue.slice(2,6).every(row=>row.model?.status==='complete'));
  assert.ok(saved.queue.slice(6).every(row=>!row.model && row.reason==='model-pending'));
  assert.deepEqual(saved,work.store);
});

test('a different saved checkpoint or a post-dispatch failure never releases a model hold',async()=>{
  for(const mode of ['stale','receipt','after']){
    let saved,calls=0,writes=0,forced=0,loads=0;
    const work=collectorState(source,null,{now,save(state,commit){
      saved=structuredClone(state);
      if(!commit.force || ++forced!==(mode==='after'?2:1))return;
      if(mode==='stale')saved.queue[0].model.at='2026-12-27T12:15:00Z';
      if(mode==='receipt')saved.receiptPending=[token(saved.queue[0])];
      throw Error('discovery-git-push-failed');
    }});
    const item=post(),ready=registerInstagramInputs(work,[item]);
    await assert.rejects(classifyInstagramWork([item],work,ready,{...noModel,now,
      localCheckpoint:{load:()=>{loads++;return structuredClone(saved);},save:()=>{writes++;}},
      fetchImpl:async()=>{calls++;throw Error('transport unavailable');},
      sleepImpl:async()=>{},
    }),/discovery-git-push-failed/);
    assert.equal(writes,0);
    assert.equal(loads,mode==='after'?0:1);
    assert.equal(calls,mode==='after'?1:0);
    assert.equal(saved.queue[0].model.status,mode==='after'?'uncertain':'submitted');
  }
});
