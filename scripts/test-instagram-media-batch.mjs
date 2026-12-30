import test from 'node:test';
import assert from 'node:assert/strict';
import {batchSelection,batchSnapshot,inventory} from './instagram-media-batch.mjs';
import {historicalGraphRecord} from '../scraper/instagram-media-checkpoint.js';
import {buildConfig} from '../scraper/meta-instagram-deals.js';
import {enrichInstagramGraphMedia} from '../scraper/instagram-media-evidence.js';
import {discoveryReceiptKey} from '../scraper/discovery-work-state.js';

const now=new Date('2026-12-30T08:30:00Z');
const state=(...items)=>({version:4,mediaBacklog:items});
function entry(id) {
  return {item:{id,username:'testcafe',caption:'Kaffee in Wien',timestamp:'2026-12-30T07:00:00Z',
    media_type:'IMAGE',media_url:'https://cdninstagram.com/media/'+id,permalink:'https://www.instagram.com/p/Wien'+id+'/'},
    context:{sourceType:'account',sourceName:'@testcafe',account:{username:'testcafe',accountType:'merchant',category:'food'}}};
}
const a=entry('123456'),b=entry('345678'),c=entry('567890'),d=entry('789012');
const ref=row=>historicalGraphRecord(row);
const token=row=>discoveryReceiptKey(ref(row).key,ref(row).version);
test('a batch can only narrow the current queue and never supplies media',()=>{
  const edited=structuredClone(a);
  edited.item.media_url='https://invalid.example/dead';
  assert.deepEqual([...batchSelection(state(edited,b),state(a,c))],[a.item.id]);
  assert.equal(batchSelection(state(a),state(b)).size,0);
  for(const s of [state(a,a),state({item:{id:'not-a-number'}}),{version:2,mediaBacklog:[a]}])
    assert.throws(()=>batchSelection(s,state(a)));
  for(const sha of ['HEAD','main','-p','0'.repeat(39),'f'.repeat(40)+':x']) assert.throws(()=>batchSnapshot(sha));
});
test('inventory counts authenticated versions without exposing their contents or inferring decisions from exits',()=>{
  const unknown=entry('821235');
  const current=state(a,c);
  const dataset={source:'meta-instagram',queue:[
    {...ref(a),reason:'private text or url',status:'open',evidence:{reviewGap:'truncated-text'}},
    {...ref(c),reason:'model-receipt-pending',status:'open'}],receiptPending:[token(c)],receipts:{},outbox:[],
    decisions:{[token(b)]:{...ref(b),reason:'model-generic-content',status:'excluded'}}};
  const archive={archivedVersion:(_,k)=>k===ref(d).key,isArchived:()=>false};
  const result=inventory(state(a,b,c,d,unknown),current,dataset,now,archive);
  assert.deepEqual(result.originalVersions,{open:1,excluded:1,'waiting-for-response':1,archived:1,unconfirmed:1});
  assert.deepEqual(result.listedReasons,{'truncated-text':1,'waiting-for-response':1});
  assert.equal(result.waitingForResponse,1);
  assert.doesNotMatch(JSON.stringify(result),/123456|private text|testcafe|https:/);
});
test('do not attribute other revisions, ID caches or inactive work to a listed version',()=>{
  const edited=structuredClone(a);
  edited.item.caption='An updated offer';
  const review={reviewGap:'truncated-text'};
  const compat={...state(a,b,c,d),mediaEvidence:{[a.item.id]:review,[b.item.id]:review}};
  const dataset={source:'meta-instagram',queue:[
    {...ref(edited),evidence:review,status:'open'},
    {...ref(c),reason:'historical-current-proof-required',evidence:review,status:'open'},
    {...ref(d),reason:'pending',status:'open'}],mediaCache:{[d.item.id]:review}};
  const result=inventory(state(a,b,c,d),compat,dataset,now,{archivedVersion:()=>false,isArchived:()=>false});
  assert.equal(result.stillListed,4);
  assert.deepEqual(result.listedReasons,{'unmatched-version':2,'historical-current-proof-required':1,pending:1});
});
test('targeted reads retain other pending entries, respect delayed retries and never call a live provider',async()=>{
  const cfg=buildConfig({OPENAI_API_KEY:'fake-offline',META_INSTAGRAM_MEDIA_PROCESS_ALL:'1',
    META_INSTAGRAM_MEDIA_LOCAL_REVIEW:'1',META_INSTAGRAM_MEDIA_LLM_ENABLED:'1',META_INSTAGRAM_MEDIA_VISION_ENABLED:'1',
    META_INSTAGRAM_MEDIA_MAX_POSTS_PER_RUN:'0',META_INSTAGRAM_MEDIA_LLM_MAX_CALLS_PER_RUN:'0'},now);
  const delayed={...b,mediaRetry:{attempts:1,until:'2026-12-30T12:00:00.000Z'}};
  const backlog=[a,delayed,c], read=[];
  const result=await enrichInstagramGraphMedia([],cfg,now,{
    mediaBatch:batchSelection(state(a,b,d),state(...backlog)),backlog,tools:{tesseract:true},prioritizeOffers:true,
    analyzeItem:async item=>{read.push(item.id);return {ocrText:'Kaffee in Wien',imageCount:1,
      assetCount:1,availableAssetCount:1,downloadAttempts:1,errors:[],warnings:[],visionImages:['data:image/jpeg;base64,QQ==']};},
    openAiFetchImpl:async()=>assert.fail('offline only'),
    classifyOcr:async()=>({isDeal:false,confidence:1,offerText:'',locationText:'',validityText:'',exclusion:'generic-content'}),
    evidenceReason:()=> 'no-concrete-offer'});
  assert.deepEqual(read,[a.item.id]);
  assert.equal(result.backlog.find(r=>r.item.id===b.item.id).mediaRetry.until,delayed.mediaRetry.until);
  assert.ok(result.backlog.some(r=>r.item.id===c.item.id && !r.mediaLastAttemptAt));
  assert.ok(!result.entries.some(r=>r.item.id===d.item.id));
});

test('private snapshots use only authenticated version references from the requested commit',async t=>{
  const {default:fs}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {execFileSync}=await import('node:child_process');
  const {saveDiscoveryState}=await import('../scraper/discovery-work-state.js');
  const {privateVersions}=await import('./instagram-media-batch.mjs');
  const root=fs.mkdtempSync(join(tmpdir(),'private-album-test-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
  git('init','-q','--object-format=sha1');
  const key='1'.repeat(64), source='meta-instagram';
  const altered=structuredClone(a);
  altered.item.caption='An updated offer';
  const prior={version:1,source,inFlight:null,receipts:{},outbox:[],
    queue:[{...ref(a),reason:'pending',status:'open',firstSeenAt:now.toISOString()},
      {...ref(b),reason:'pending',status:'open',firstSeenAt:now.toISOString()}]};
  const snapshot=state(...[a,b,c].map(({item:{id,media_type,timestamp}})=>({privateWork:true,item:{id,media_type,timestamp}})));
  const commit=()=>{
    saveDiscoveryState(source,prior,{root,key,now});
    git('add','source-state');
    git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','fixture');
    return git('rev-parse','HEAD');
  };
  const sha=commit();
  prior.queue.push({...ref(altered),reason:'pending',status:'open',firstSeenAt:now.toISOString()});
  const edited=commit();
  assert.throws(()=>privateVersions('HEAD',snapshot,root,key));
  assert.throws(()=>privateVersions(sha,snapshot,root,'2'.repeat(64)));
  const versions=privateVersions(sha,snapshot,root,key);
  assert.equal(versions.size,2);
  assert.deepEqual(Object.keys(versions.get(a.item.id)),['key','version']);
  assert.equal(privateVersions(edited,snapshot,root,key).get(a.item.id),null);
  const dataset={...prior,queue:[{...ref(altered),reason:'pending',status:'open'}],decisions:{
    [token(a)]:{...ref(a),status:'excluded',reason:'reel-prefilter'},
    [token(b)]:{...ref(b),status:'excluded',reason:'model-negative'}}};
  const r=inventory(snapshot,state(altered),dataset,now,undefined,versions);
  assert.deepEqual(r.originalVersions,{excluded:2,'redacted-version':1});
  assert.deepEqual(r.listedReasons,{'unmatched-version':1});
  assert.doesNotMatch(JSON.stringify(r),/123456|testcafe|updated|cdninstagram|Kaffee/);
  const dir=join(root,'source-state/discovery-work/meta-instagram');
  fs.symlinkSync('manifest.json',join(dir,'a'.repeat(64)+'.json'));
  git('add','source-state');
  git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','bad fixture');
  assert.throws(()=>privateVersions(git('rev-parse','HEAD'),snapshot,root,key));
});
