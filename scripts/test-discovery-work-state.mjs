import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {archiveViennaPages,readViennaPageContent,discoveryContentHash} from '../scraper/discovery-work-state.js';
import {loadDiscoveryState,saveDiscoveryState,discoveryStateFiles,discoveryReceiptKey} from '../scraper/discovery-work-state.js';
import {mergeDiscoveryPublication} from './discovery-work-publish.mjs';
import {discoveryCandidateHash} from '../scraper/discovery-work-handoff.js';
function fixture(t) {const root=fs.mkdtempSync(path.join(os.tmpdir(),'discovery-test-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return {root,key:randomBytes(32).toString('hex')};}
test('all ten thousand observations survive, stay encrypted and reuse unchanged packs',t=>{
  const options=fixture(t),source='sample';
  const payload={version:1,queue:Array.from({length:10000},(_,i)=>({key:String(i),version:'one',item:{caption:'Privater Text '+i,url:'https://example.test/'+i}})),receipts:{}};
  assert.equal(loadDiscoveryState(source,options),null);
  saveDiscoveryState(source,payload,options);
  assert.deepEqual(loadDiscoveryState(source,options),payload);
  const before=Object.fromEntries(discoveryStateFiles(source,options).map(f=>[f,fs.readFileSync(path.join(options.root,f),'utf8')]));
  for(const body of Object.values(before)) assert.equal(body.includes('Privater Text'),false);
  assert.equal(saveDiscoveryState(source,payload,options).changed,false);
  for(const [f,body] of Object.entries(before)) assert.equal(fs.readFileSync(path.join(options.root,f),'utf8'),body);
  payload.queue.push({key:'new',version:'two',item:{caption:'New'}});
  saveDiscoveryState(source,payload,options);
  const after=discoveryStateFiles(source,options);
  assert.ok(after.filter(f=>before[f]).length>after.length*0.8,'one new item must not re-encrypt most existing data');
  assert.deepEqual(loadDiscoveryState(source,options),payload);
});
test('wrong key, source substitution and corrupt/missing shard fail closed without losing the prior manifest',t=>{
  const options=fixture(t),source='sample',payload={queue:[{item:'do not drop'}]};saveDiscoveryState(source,payload,options);
  assert.throws(()=>loadDiscoveryState(source,{...options,key:randomBytes(32).toString('hex')}));
  const files=discoveryStateFiles(source,options),shard=path.join(options.root,files.at(-1)),bytes=fs.readFileSync(shard);
  fs.writeFileSync(shard,'{}');assert.throws(()=>loadDiscoveryState(source,options));assert.throws(()=>saveDiscoveryState(source,{queue:[]},options));
  fs.writeFileSync(shard,bytes);assert.deepEqual(loadDiscoveryState(source,options),payload);
  fs.unlinkSync(shard);assert.throws(()=>loadDiscoveryState(source,options));
});
test('missing keys and path escape cannot create cleartext fallbacks',t=>{
  const options=fixture(t);assert.throws(()=>saveDiscoveryState('sample',{}, {...options,key:''}),/key-required/);
  assert.throws(()=>saveDiscoveryState('../escape',{},options));
  fs.mkdirSync(path.join(options.root,'source-state'));fs.symlinkSync(os.tmpdir(),path.join(options.root,'source-state','discovery-work'));
  assert.throws(()=>saveDiscoveryState('sample',{},options));
});
test('a concurrent exact delivery acknowledgment preserves new collector work and cannot close a different version',()=>{
  const row={key:'one',version:'v1',deal:{id:'one'}};
  const base={queue:[],outbox:[row],receipts:{}};
  const receipt={key:'one',version:'v1',stage:'slack-delivered',at:'2026-12-18T07:00:00Z',slackTs:'1797577200.000001',candidateHash:discoveryCandidateHash(row.deal)};
  const remote={...base,outbox:[],receipts:{[discoveryReceiptKey('one','v1')]:receipt}};
  const local={...base,queue:[{key:'two'}],outbox:[row,{...row,version:'v2'}]};
  const merged=mergeDiscoveryPublication(base,remote,local);
  assert.equal(merged.queue.length,1);assert.deepEqual(merged.outbox.map(r=>r.version),['v2']);
  assert.deepEqual(mergeDiscoveryPublication(base,local,remote),merged);
  assert.throws(()=>mergeDiscoveryPublication(base,{...base,queue:[{key:'remote'}]},local),/concurrent/);
});

import {createDiscoveryLookup,stageDiscoveryOutboxes,acknowledgeDiscoveryOutbox} from '../scraper/discovery-work-handoff.js';
import {collectorState} from '../scraper/discovery-collector-state.js';
import {buildDiscoveryProcessingReport,discoveryProcessingSummary} from './discovery-work.mjs';
import {publishDiscoveryCheckpoint,publishDiscoverySources,discoverySourceChanged} from './discovery-work-publish.mjs';
test('preflight compares all source and policy inputs with exact exceptions for mutable output and linked dependencies',t=>{
  const {root}=fixture(t);
  fs.symlinkSync(os.tmpdir(),path.join(root,'node_modules'));
  for(const name of ['assets/discovery.config.json','source-state/limits-policy.json','docs/a.mjs',
    'reviews/private-approval.json','scripts/not-yet-staged.mjs','fixtures/updated.txt','node_modules-extra']) {
    assert.ok(discoverySourceChanged('docs/deals.json\0'+name+'\0',root));
  }
  assert.ok(discoverySourceChanged('node_modules\0'));
  assert.equal(discoverySourceChanged('node_modules\0reviews/vienna-merchant-directory.json\0docs/deals.json\0',root),false);
});

test('one failed collector does not prevent independent work from being saved or leak error details',()=>{
  const called=[];
  const result=publishDiscoverySources(['power','joe','tiktok-browser'],{force:true},(source,options)=>{
    assert.ok(options.force);
    called.push(source);
    if(source==='power')throw Error('sensitive raw data');
    return {published:true,source};
  });
  assert.deepEqual(called,['power','joe','tiktok-browser']);
  assert.equal(result.failures,1);
  assert.equal(result.results.filter(r=>r.published).length,2);
  assert.doesNotMatch(JSON.stringify(result),/sensitive raw data/);
});

const now=new Date('2026-12-18T07:00:00Z'),at=now.toISOString(),slackTs='1797577200.000001';
const deal={id:'one',url:'https://unit.invalid/offer',title:'Gratis Kaffee',distance:'1010 Wien',
  price:0,redemptionMethod:'coupon',evidence:{branch:'Mitte',checkedAt:at,minimum:10}};
const row={key:'one',version:'a'.repeat(64),firstSeenAt:at,deal};
const token=discoveryReceiptKey(row.key,row.version);
const receipt={key:row.key,version:row.version,stage:'slack-delivered',at,firstSeenAt:at,slackTs,candidateHash:discoveryCandidateHash(deal)};
const base={version:1,source:'power',updatedAt:at,queue:[],outbox:[row],receipts:{}};
const delivered={...base,outbox:[],receipts:{[token]:receipt}};

test('public Instagram accounting separates posts, versions and ads without closing work or exposing source strings',()=>{
  const queue=[
    {key:'post',version:'a',firstSeenAt:at,item:{id:'123'},reason:'pending'},
    {key:'post',version:'b',firstSeenAt:at,item:{id:'123'},reason:'carousel-next'},
    {key:'ad',version:'a',firstSeenAt:at,kind:'ad',item:{id:'456'},reason:'ad-evidence-pending'},
    {key:'unknown',version:'a',firstSeenAt:at,item:{id:'private-source-string'},reason:'private-source-string'},
  ];
  const retryAt=new Date(+now+3600000).toISOString();
  const state={...base,source:'meta-instagram',queue,outbox:[],hold:{code:'credit_balance_exhausted',retryAt,message:'private-message'}};
  const result=discoveryProcessingSummary('meta-instagram',state,now);
  assert.deepEqual(result.instagram,{openPostVersions:2,openDistinctPosts:1,openAdVersions:1,openDistinctAds:1,
    openUnknownVersions:1,modelPause:{active:true,code:'credit_balance_exhausted',retryAt}});
  assert.equal(result.counts.open,4);
  assert.equal(result.allCollectedResultsEvaluated,false);
  assert.deepEqual(result.openReasons,{pending:1,'carousel-next':1,'ad-evidence-pending':1,unclassified:1});
  assert.doesNotMatch(JSON.stringify(result),/private-/);
  assert.equal(discoveryProcessingSummary('meta-instagram',{...state,hold:{code:'private-code',retryAt}},now).instagram.modelPause.code,'provider-pause');
  assert.equal(discoveryProcessingSummary('meta-instagram',state,new Date(retryAt)).instagram.modelPause.active,false);
  assert.equal(discoveryProcessingSummary('power',base,now).instagram,undefined);
});

test('disabled TikTok acquisition and manual imports do not require daily intake but their stored work never disappears',t=>{
  const options={...fixture(t),now,env:{TIKTOK_CLOUD_SCAN_ENABLED:'false'}};
  let report=buildDiscoveryProcessingReport(options);
  assert.equal(report.sources.some(row=>['tiktok-browser','tiktok-import'].includes(row.source)),false);
  assert.deepEqual(report.inactiveAcquisition,[{source:'tiktok-import',reason:'manual-input',storedWorkIncluded:false},
    {source:'tiktok-browser',reason:'configured-disabled',storedWorkIncluded:false}]);
  for(const source of ['tiktok-browser','tiktok-import'])saveDiscoveryState(source,{...base,source,outbox:[],queue:[
    {key:source,version:'v1',firstSeenAt:at,reason:'original-needed'}]},options);
  report=buildDiscoveryProcessingReport(options);
  for(const source of ['tiktok-browser','tiktok-import']) {
    const row=report.sources.find(row=>row.source===source);
    assert.equal(row.counts.open,1);
    assert.equal(row.allCollectedResultsEvaluated,false);
    assert.equal(report.inactiveAcquisition.find(row=>row.source===source).storedWorkIncluded,true);
  }
  const unknown=buildDiscoveryProcessingReport({...fixture(t),now,env:{}});
  assert.equal(unknown.sources.find(row=>row.source==='tiktok-browser').status,'missing-intake-receipt');
});

test('a missing manifest with surviving pieces is a hard failure, not a fresh empty intake',t=>{
  const opts=fixture(t);
  saveDiscoveryState('power',base,opts);
  const files=discoveryStateFiles('power',opts);
  fs.unlinkSync(path.join(opts.root,files[0]));
  assert.throws(()=>loadDiscoveryState('power',opts),/invalid-discovery-state/);
  assert.throws(()=>saveDiscoveryState('power',delivered,opts),/invalid-discovery-state/);
  assert.equal(fs.existsSync(path.join(opts.root,files[0])),false);
});

test('same receipt token cannot close a different candidate, or one without a Slack timestamp',()=>{
  const changed={...base,outbox:[{...row,deal:{...deal,price:8}}]};
  assert.throws(()=>mergeDiscoveryPublication(base,delivered,changed),/conflicting-discovery-candidate/);
  assert.throws(()=>mergeDiscoveryPublication(base,changed,delivered),/conflicting-discovery-candidate/);
  assert.throws(()=>mergeDiscoveryPublication(base,null,changed),/missing-remote/);
  assert.throws(()=>mergeDiscoveryPublication(base,base,{...base,receipts:{[token]:{...receipt,slackTs:null}}}),/invalid-discovery/);
  const pending={...base,receipts:{[token]:{...receipt,stage:'candidate-retained'}}};
  assert.equal(mergeDiscoveryPublication(base,base,pending).outbox.length,1);
  const parked={...base,queue:[{key:row.key,version:row.version,parked:true,parkedCandidateHash:receipt.candidateHash}],outbox:[]};
  const merged=mergeDiscoveryPublication(base,parked,delivered);
  assert.equal(merged.queue.length,0);
  assert.deepEqual(merged.receipts,delivered.receipts);
  assert.equal(mergeDiscoveryPublication(base,delivered,{...parked,queue:[{...row,deal:undefined}]}).queue.length,1);
});

test('the material digest binds price, dates, terms and branch details, excluding only telemetry',()=>{
  for(const entry of [{id:'different'},{url:'https://other.invalid'},{title:'Kaffee'},{ownerUsername:'other'},
      {price:1},{distance:'1030 Wien'},{branch:'Süd'},{expiresOriginal:'Ends Friday'},
      {expiryDisplayText:'Am Montag'},{sourcePublishedAt:at},{createdAt:at},{redemptionMethod:'online'},
      {conditions:{membersOnly:true}},{evidence:{...deal.evidence,minimum:20}}]) {
    assert.notEqual(discoveryCandidateHash({...deal,...entry}),receipt.candidateHash);
  }
  assert.equal(discoveryCandidateHash({...deal,qualityScore:19,discoveredAt:at,
    evidence:{...deal.evidence,checkedAt:'2026-12-18T08:00:00Z',verifiedAt:at}}),receipt.candidateHash);
});

test('a Firecrawl recheck preserves a delivery only for identical original post evidence and offer terms',t=>{
  const opts={...fixture(t),now};
  const source='firecrawl2',dir=path.join(opts.root,'docs');fs.mkdirSync(dir);
  const offer={...deal,lastVerifiedAt:'2026-12-17T23:00:00Z',sourcePublishedAt:'2026-12-17T10:00:00Z',
    postVerification:{checkedAt:'2026-12-17T23:00:00Z',status:'verified-original-post',originalPostUrl:deal.url},
    evidence:{...deal.evidence,originalPost:{url:deal.url,checkedAt:'2026-12-17T23:00:00Z',captionSample:'Gratis Kaffee ab 10 €'}}};
  const current={...offer,lastVerifiedAt:at,postVerification:{...offer.postVerification,checkedAt:at},
    evidence:{...offer.evidence,originalPost:{...offer.evidence.originalPost,checkedAt:at}}};
  const next={...row,version:'b'.repeat(64),deal:offer};
  const prior={...receipt,candidateHash:discoveryCandidateHash(offer)};
  saveDiscoveryState(source,{...base,source,outbox:[next],receipts:{[token]:prior}},opts);
  const write=input=>fs.writeFileSync(path.join(dir,'deals-pending-'+source+'.json'),JSON.stringify({deals:[input]}));
  for(const diff of [
    {price:1},{distance:'1020 Wien'},{url:'https://unit.invalid/other'},{sourcePublishedAt:at},
    {conditions:['Members only']},{postVerification:{...current.postVerification,status:'unavailable'}},
    {evidence:deal.evidence},{evidence:{...current.evidence,originalPost:{...current.evidence.originalPost,captionSample:'Ab 20 €'}}},
    {evidence:{...current.evidence,lastVerifiedAt:at}},
  ]) {
    write({...current,...diff});
    assert.deepEqual(stageDiscoveryOutboxes(opts),{matched:0,files:0,reused:0});
  }
  write(current);
  assert.equal(createDiscoveryLookup(opts)(current)?.length,1);
  assert.deepEqual(stageDiscoveryOutboxes(opts),{matched:1,files:1,reused:1});
  assert.equal(loadDiscoveryState(source,opts).receipts[discoveryReceiptKey(next.key,next.version)].reusedFrom,token);
});

test('reuse needs a still selected gated offer and exact original delivery in the same source, writing no public metadata',t=>{
  const opts={...fixture(t),now};
  const dir=path.join(opts.root,'docs');fs.mkdirSync(dir);
  const file=path.join(dir,'deals-pending-power.json');
  const next={...row,key:'next',version:'b'.repeat(64)};
  const changed={...row,key:'different',version:'c'.repeat(64),deal:{...deal,conditions:['New']}};
  const pending={...delivered,outbox:[next,changed]};
  saveDiscoveryState('power',pending,opts);
  fs.writeFileSync(path.join(dir,'deals-pending-all.json'),JSON.stringify({deals:[deal]}));
  assert.equal(stageDiscoveryOutboxes(opts).reused,0);
  const content=JSON.stringify({deals:[deal,changed.deal]});
  fs.writeFileSync(file,content);
  saveDiscoveryState('food3',{...base,source:'food3',outbox:[next]},opts);
  fs.writeFileSync(path.join(dir,'deals-pending-food3.json'),content);
  assert.deepEqual(stageDiscoveryOutboxes(opts),{matched:3,files:2,reused:1});
  assert.equal(fs.readFileSync(file,'utf8'),content);
  const result=loadDiscoveryState('power',opts);
  const reused=result.receipts[discoveryReceiptKey(next.key,next.version)];
  assert.deepEqual(result.outbox,[changed]);
  assert.equal(reused.reusedFrom,token);
  assert.equal(reused.at,receipt.at);
  assert.equal(reused.slackTs,slackTs);
  assert.equal(loadDiscoveryState('food3',opts).outbox.length,1);
  assert.equal(stageDiscoveryOutboxes(opts).reused,0);
  const ackOpts={...opts,stage:'slack-delivered',slackTs,lookup:createDiscoveryLookup(opts)};
  const input={...changed.deal,_discoveryWork:{source:'food3',key:next.key,version:next.version}};
  assert.equal(acknowledgeDiscoveryOutbox({...input,submissionId:'forged'},ackOpts).acknowledged,0);
  assert.equal(acknowledgeDiscoveryOutbox({...input,price:3},ackOpts).acknowledged,0);
  assert.equal(acknowledgeDiscoveryOutbox(input,ackOpts).acknowledged,1);
  assert.equal(acknowledgeDiscoveryOutbox(input,ackOpts).acknowledged,0);
  assert.equal(loadDiscoveryState('food3',opts).outbox.length,1);
  assert.equal(fs.readFileSync(file,'utf8'),content);
});

test('a pending or incomplete prior delivery never closes a newly selected candidate',t=>{
  const opts={...fixture(t),now};
  const dir=path.join(opts.root,'docs');fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir,'deals-pending-power.json'),JSON.stringify({deals:[deal]}));
  for (const invalid of [{...receipt,stage:'candidate-retained'},{...receipt,slackTs:''},{...receipt,at:'unknown'}]) {
    saveDiscoveryState('power',{...base,outbox:[{...row,version:'b'.repeat(64)}],receipts:{[token]:invalid}},opts);
    assert.equal(stageDiscoveryOutboxes(opts).reused,0);
    assert.equal(loadDiscoveryState('power',opts).outbox.length,1);
  }
});

test('ordinary merchant-web offers have receipt bindings, private merchant submissions never do',t=>{
  const opts={...fixture(t),now};
  const source='vienna-merchants',merchant={...deal,id:'merchant-web-0123456789abcdef0123',originSource:'vienna-merchant-website'};
  const submitted={...merchant,id:'merchant:private'};
  const dir=path.join(opts.root,'docs');fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir,'deals-pending-vienna-websites.json'),JSON.stringify({deals:[merchant,submitted]}));
  saveDiscoveryState(source,{...base,source,outbox:[{...row,deal:merchant},{...row,key:'private',deal:submitted}]},opts);
  const lookup=createDiscoveryLookup(opts);
  assert.equal(lookup(merchant).length,1);
  assert.equal(lookup(submitted),undefined);
});

function officialReceipt(opts,fields={}) {
  const file=path.join(opts.root,'source-state','tiktok-api.json');
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const stamp=fields.lastUpdated??at;
  const body=JSON.stringify({version:1,lastUpdated:stamp,privateMode:true,status:'ok',review:'completed',reviewOnly:false,
    vault:{version:1,at:stamp,body:'private-encrypted-videos'},conflicts:0,needsReview:0,staleUnsentCount:0,
    originalBatch:{size:5,inspected:5,remaining:0,overflow:0},
    lanes:{original:{status:'completed',records:5,deferred:0}},counts:{capacity:0},
    media:{status:'no-new-media',available:0,selected:0},slack:{status:'idle',deferred:0},
    leads:[{url:'https://unit.invalid/video/private'}],...fields});
  fs.writeFileSync(file,body);
  return file;
}

test('the official TikTok API is a separate required receipt with no duplicate totals or private payload',t=>{
  const opts={...fixture(t),now,expected:['power']};
  saveDiscoveryState('power',delivered,opts);
  const build=()=>buildDiscoveryProcessingReport(opts);
  assert.equal(build().tiktokOfficial.status,'unknown');
  assert.equal(build().allCollectedResultsEvaluated,false);
  const file=officialReceipt(opts);
  const done=build();
  assert.equal(done.allTransitionsComplete,true);
  assert.equal(done.sources.length,1);
  assert.equal(done.totals.recordedVersions,1);
  assert.equal(done.tiktokOfficial.inspectedOriginals,5);
  const batch={size:24,known:2,inspected:5,remaining:19,overflow:0};
  officialReceipt(opts,{status:'degraded',originalBatch:batch,media:{status:'api-unavailable',selected:0,available:140}});
  const bytes=fs.readFileSync(file,'utf8');
  const open=build();
  assert.equal(open.status,'partial');assert.equal(open.allTransitionsComplete,false);
  assert.equal(open.allCollectedResultsEvaluated,false);
  assert.deepEqual(open.totals,done.totals);
  assert.equal(open.tiktokOfficial.remainingOriginals,19);
  assert.equal(fs.readFileSync(file,'utf8'),bytes);
  assert.doesNotMatch(JSON.stringify(open),/private-encrypted-videos|unit\.invalid|api-unavailable|vault|privateMode/);
  for(const entry of [{originalBatch:batch},{originalBatch:{...batch,remaining:0,overflow:19}},
    {originalBatch:{...batch,remaining:0,overflow:0}},
    {originalBatch:{...batch,remaining:-1}},{originalBatch:{...batch,size:2}},{review:'pending'},
    {privateMode:false},{vault:null},{reviewOnly:true},{status:'user-private-reason'},{counts:{capacity:1}},
    {media:{status:'completed',available:14,selected:2,complete:2}},{media:{status:'interrupted'}},
    {lastUpdated:new Date(+now-86400000).toISOString()},{lastUpdated:new Date(+now+1).toISOString()}]) {
    officialReceipt(opts,entry);
    const report=build();
    assert.equal(report.allCollectedResultsEvaluated,false);
    assert.equal(report.allTransitionsComplete,false);
    assert.doesNotMatch(JSON.stringify(report),/user-private-reason/);
  }
  officialReceipt(opts,{slack:{status:'partial',deferred:1}});
  assert.equal(build().allCollectedResultsEvaluated,true);
  assert.equal(build().tiktokOfficial.slackDeferred,1);
  assert.equal(build().allTransitionsComplete,false);
  fs.writeFileSync(file,'{');
  assert.equal(build().tiktokOfficial.status,'unknown');
  fs.unlinkSync(file);fs.symlinkSync('missing-private-state',file);
  assert.equal(build().allCollectedResultsEvaluated,false);
});

test('outboxes are evaluated but not delivered. Missing, stale, inconsistent or private rows cannot yield green or leak data',t=>{
  const opts={...fixture(t),now,expected:['power']};
  officialReceipt(opts);
  assert.equal(buildDiscoveryProcessingReport(opts).allCollectedResultsEvaluated,false);
  const old='2026-12-16T06:00:00Z';
  saveDiscoveryState('power',{...base,outbox:[{...row,firstSeenAt:old}],receipts:{[token]:{...receipt,stage:'candidate-retained'}}},opts);
  const report=buildDiscoveryProcessingReport(opts);
  assert.equal(report.status,'partial');
  assert.equal(report.allCollectedResultsEvaluated,true);
  assert.equal(report.allTransitionsComplete,false);
  assert.equal(report.totals.delivered,0);
  assert.equal(report.totals.over24Hours,1);
  assert.equal(report.totals.awaitingDelivery,1);
  assert.equal(discoveryProcessingSummary('power',{...base,queue:[row]},now).status,'inconsistent');
  assert.equal(discoveryProcessingSummary('power',{...delivered,updatedAt:old},now).status,'stale');
  saveDiscoveryState('power',delivered,opts);
  assert.equal(buildDiscoveryProcessingReport(opts).allTransitionsComplete,true);
  saveDiscoveryState('private-merchant',{...base,source:'private-merchant',queue:[{...row,reason:'user-secret'}],outbox:[]},opts);
  const privateReport=buildDiscoveryProcessingReport(opts);
  assert.equal(privateReport.allCollectedResultsEvaluated,false);
  assert.doesNotMatch(JSON.stringify(privateReport),/Mitte|private-merchant|user-secret|unit\.invalid|Gratis Kaffee|1797577200/);
});

test('terminal evidence is sampled by bytes, all original hashes, open and pending rows survive',()=>{
  const state=collectorState('power',null,{now});
  const html='x'.repeat(1024*1024);
  for(let i=0;i<18;i++)state.close(state.receive('closed-'+i,{html}),'parsed');
  state.receive('open',{html});
  state.stage(state.receive('pending',{html}),deal);
  state.checkpoint();
  const closed=Object.values(state.store.decisions);
  assert.equal(closed.length,18);
  assert.ok(closed.every(r=>r.originalHash.length===64&&r.reason==='parsed'));
  assert.ok(closed.filter(r=>r.item).length<16);
  assert.equal(state.pending()[0].item.html.length,html.length);
  assert.equal(state.outgoing()[0].item.html.length,html.length);
});

test('state publication preflight rejects a symlink or untrusted restart receipt before spawning Git',t=>{
  const options={...fixture(t),allowPublish:true};
  const dir=path.join(options.root,'.discovery-work-local');
  fs.mkdirSync(dir);
  const file=path.join(dir,'power.json');
  fs.writeFileSync(file,JSON.stringify({head:'--dangerous-argument',at:+now}));
  assert.throws(()=>publishDiscoveryCheckpoint('power',options),/invalid-discovery-local-receipt/);
  fs.unlinkSync(file);fs.symlinkSync(os.tmpdir(),file);
  assert.throws(()=>publishDiscoveryCheckpoint('power',options),/invalid-discovery-local-receipt/);
});

import childProcess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {createHash} from 'node:crypto';
test('offline Git transport replays a racing ACK, preserves all newly collected versions and isolates the temporary index',t=>{
  const opts={...fixture(t),allowPublish:true,clock:()=>+now};
  const source='power',initial='1'.repeat(40),remote='2'.repeat(40),published='3'.repeat(40);
  const versions=new Map(),blobs=new Map();
  function snapshot(head,payload) {
    saveDiscoveryState(source,payload,opts);
    const entries=[];
    for(const file of discoveryStateFiles(source,opts)) {
      const body=fs.readFileSync(path.join(opts.root,file));
      const hash=createHash('sha1').update(body).digest('hex');
      blobs.set(hash,body);entries.push('100644 blob '+hash+'\t'+file+'\n');
    }
    versions.set(head,entries.join(''));
  }
  snapshot(initial,base);snapshot(remote,delivered);
  const next={key:'new',version:'c'.repeat(64),firstSeenAt:at,item:{caption:'private'}};
  saveDiscoveryState(source,{...base,queue:[next]},opts);
  const actual=childProcess.spawnSync;
  const calls=[];
  t.after(()=>{childProcess.spawnSync=actual;syncBuiltinESMExports();});
  childProcess.spawnSync=(binary,args,options)=>{
    assert.equal(binary,'git');calls.push(args[0]);
    const success=stdout=>({status:0,stdout});
    if(['read-tree','write-tree','update-index'].includes(args[0])){
      assert.equal(options.env.GIT_CONFIG_KEY_0,'gc.auto');
      assert.equal(options.env.GIT_CONFIG_VALUE_0,'0');
      assert.match(options.env.GIT_INDEX_FILE,/discovery-publish-/);
    }
    switch(args[0]) {
      case 'diff': case 'ls-files': case 'fetch': case 'read-tree':return success('');
      case 'rev-parse':return success(args[1]==='HEAD'?initial:args[1]==='origin/main'?remote:'4'.repeat(40));
      case 'ls-tree':return success(args.includes('--name-only')?versions.get(remote).replace(/^.*?\t/gm,''):versions.get(args[2]));
      case 'cat-file':return success(Buffer.concat(options.input.trim().split('\n').flatMap(hash=>{
        const body=blobs.get(hash);return [Buffer.from(hash+' blob '+body.length+'\n'),body,Buffer.from('\n')];
      })));
      case 'hash-object':return success(options.input.trim().split('\n').map(()=>initial).join('\n'));
      case 'update-index':
        for(const entry of options.input.trim().split('\n'))assert.match(entry,/^(?:100644 [a-f0-9]{40}\t)?source-state\/discovery-work\/power\/(?:[a-f0-9]{64}|manifest)\.json$/);
        return success('');
      case 'write-tree':return success('5'.repeat(40));
      case '-c':assert.equal(args[args.indexOf('-p')+1],remote);return success(published);
      case 'push':assert.deepEqual(args,['push','--porcelain','origin',published+':refs/heads/main']);return success('');
      default:assert.fail('unexpected Git operation');
    }
  };
  syncBuiltinESMExports();
  assert.equal(publishDiscoveryCheckpoint(source,opts).head,published);
  assert.equal(calls.filter(s=>s==='push').length,1);
  assert.equal(publishDiscoveryCheckpoint(source,opts).reason,'checkpoint-interval');
  const end=loadDiscoveryState(source,opts);
  assert.deepEqual(end.queue,[next]);assert.deepEqual(end.receipts,delivered.receipts);assert.deepEqual(end.outbox,[]);
});

function gitFixture(t) {
  const sandbox=fixture(t);
  const remote=path.join(sandbox.root,'remote.git'),producer=path.join(sandbox.root,'producer');
  const git=(cwd,args)=>{
    const result=childProcess.spawnSync('git',['-c','gc.auto=0','-c','maintenance.auto=false',
      '-c','commit.gpgsign=false','-c','user.name=Discovery Test','-c','user.email=discovery-test@example.invalid',...args],
    {cwd,encoding:'utf8',timeout:15000});
    assert.equal(result.error,undefined);
    assert.equal(result.status,0,result.stderr);
    return result.stdout.trim();
  };
  git(sandbox.root,['init','--bare','--initial-branch=main',remote]);
  git(sandbox.root,['init','--initial-branch=main',producer]);
  fs.mkdirSync(path.join(producer,'scraper'));
  fs.mkdirSync(path.join(producer,'docs'));
  fs.writeFileSync(path.join(producer,'.gitignore'),'.discovery-work-local/\n');
  fs.writeFileSync(path.join(producer,'scraper','source.js'),'export const revision = 1;\n');
  const publicBytes=JSON.stringify({deals:[deal]})+'\n';
  fs.writeFileSync(path.join(producer,'docs','deals.json'),publicBytes);
  fs.writeFileSync(path.join(producer,'docs','deals-pending-power.json'),publicBytes);
  for (const other of ['first', 'second', 'third']) {
    saveDiscoveryState(other,{...base,source:other},{root:producer,key:sandbox.key,now});
  }
  git(producer,['add','.']);
  git(producer,['commit','-m','Initial local fixture']);
  git(producer,['remote','add','origin',remote]);
  git(producer,['push','origin','HEAD:refs/heads/main']);
  const initialHead=git(producer,['rev-parse','HEAD']),initialIndex=git(producer,['write-tree']);
  const options={root:producer,key:sandbox.key,now,allowPublish:true,force:true,clock:()=>+now};
  const clone=name=>{
    const root=path.join(sandbox.root,name);
    git(sandbox.root,['clone','--no-hardlinks','--branch','main',remote,root]);
    return {...options,root};
  };

  return {git,producer,publicBytes,initialHead,initialIndex,options,clone};
}

function centralRace(t) {
  const {options,git,clone}=gitFixture(t);
  const source='vienna-websites',initial={...base,source};
  saveDiscoveryState(source,initial,options);
  const parent=publishDiscoveryCheckpoint(source,options);
  const central=clone('central'),ack=clone('ack');
  const data='<main>Private Vienna original</main>',url='https://unit.invalid/menu';
  const material={url,finalUrl:url,kind:'page',html:createHash('sha256').update(data).digest('hex'),
    bodyHash:discoveryContentHash(data)};
  const content=gzipSync(data).toString('base64');
  const page={key:'page:'+url,version:discoveryContentHash(['discovery-20261218-1',material]),
    item:{...material,content}};
  archiveViennaPages([page],options,{});
  const next={...initial,queue:[page]};
  saveDiscoveryState(source,next,options);
  const advanced=publishDiscoveryCheckpoint(source,options);
  const file='source-state/discovery-work/'+source+'/'+page.item.content.page+'.json';
  assert.equal(fs.existsSync(path.join(central.root,file)),false);
  assert.notEqual(parent.head,advanced.head);
  return {options,git,clone,source,central,ack,initial,next,advanced,file,content};
}

test('Central adopts a concurrent Vienna page and merges delivery only after importing its authenticated original',t=>{
  const {options,git,clone,source,central,ack,next,advanced,file,content}=centralRace(t);
  const adopted=publishDiscoveryCheckpoint(source,central);
  assert.equal(adopted.head,advanced.head,'no new commit for an unchanged consumer');
  assert.deepEqual(loadDiscoveryState(source,central),next);
  assert.deepEqual(fs.readFileSync(path.join(central.root,file)),fs.readFileSync(path.join(options.root,file)));
  assert.equal(publishDiscoveryCheckpoint(source,central).head,advanced.head);
  saveDiscoveryState(source,{...delivered,source},ack);
  const published=publishDiscoveryCheckpoint(source,ack);
  assert.equal(git(ack.root,['rev-parse',published.head+'^']),advanced.head);
  const readback=clone('checked');
  for(const opts of [readback,ack]) {
    const state=loadDiscoveryState(source,opts);
    assert.deepEqual(state,{...next,outbox:[],receipts:delivered.receipts});
    assert.equal(readViennaPageContent(state.queue[0],opts),content);
    assert.deepEqual(fs.readFileSync(path.join(opts.root,file)),fs.readFileSync(path.join(options.root,file)));
  }
});

test('Central cannot overwrite a corrupt or redirected Vienna original or record a successful merge',t=>{
  const {source,central,initial,file}=centralRace(t);
  const target=path.join(central.root,file),receipt=path.join(central.root,'.discovery-work-local',source+'.json');
  for(const redirect of [false,true]) {
    if(redirect)fs.symlinkSync('manifest.json',target);
    else fs.writeFileSync(target,'{}');
    assert.throws(()=>publishDiscoveryCheckpoint(source,central),/invalid-discovery-state/);
    assert.deepEqual(loadDiscoveryState(source,central),initial);
    assert.equal(fs.existsSync(receipt),false);
    if(redirect)assert.equal(fs.readlinkSync(target),'manifest.json');
    else assert.equal(fs.readFileSync(target,'utf8'),'{}');
    fs.unlinkSync(target);
  }
});

test('real local Git publishes twice, reads remote binary blobs and merges a racing delivery ACK',t=>{
  const source='power';
  const {git,producer,publicBytes,initialHead,initialIndex,options,clone}=gitFixture(t);
  const nativeSpawn = childProcess.spawnSync;
  let fetches = 0, pushes = 0;
  try {
    childProcess.spawnSync = (command,args,options) => {
      if(command==='git' && args[0]==='fetch') fetches++;
      if(command==='git' && args[0]==='push') pushes++;
      return nativeSpawn(command,args,options);
    };
    syncBuiltinESMExports();
    const batch = publishDiscoverySources(['first', 'second', 'third'],options);
    assert.equal(batch.failures,0);
    assert.ok(batch.results.every(row=>row.head===initialHead));
    assert.equal(fetches,1,'share one read only for unchanged, authenticated sources');
    assert.equal(pushes,0);
  } finally { childProcess.spawnSync=nativeSpawn;syncBuiltinESMExports(); }

  saveDiscoveryState(source,base,options);
  const first=publishDiscoveryCheckpoint(source,options);
  assert.equal(first.published,true);
  assert.notEqual(first.head,initialHead);
  assert.equal(git(producer,['rev-parse',first.head+'^']),initialHead);
  assert.deepEqual(loadDiscoveryState(source,clone('first-readback')),base);

  const next={key:'new',version:'c'.repeat(64),firstSeenAt:at,item:{caption:'Grüße aus Wien ☕'}};
  const secondState={...base,queue:[next]};
  saveDiscoveryState(source,secondState,options);
  const second=publishDiscoveryCheckpoint(source,options);
  assert.equal(second.published,true);
  assert.notEqual(second.head,first.head);
  assert.equal(git(producer,['rev-parse',second.head+'^']),first.head);
  const consumer=clone('consumer');
  assert.deepEqual(loadDiscoveryState(source,consumer),secondState);

  const later={key:'later',version:'d'.repeat(64),firstSeenAt:at,item:{caption:'Another retained original'}};
  saveDiscoveryState(source,{...secondState,queue:[next,later]},options);
  assert.equal(acknowledgeDiscoveryOutbox(deal,{...consumer,stage:'slack-delivered',slackTs,
    lookup:createDiscoveryLookup(consumer)}).acknowledged,1);
  const ack=publishDiscoveryCheckpoint(source,consumer);
  assert.equal(ack.published,true);
  assert.equal(git(consumer.root,['rev-parse',ack.head+'^']),second.head);
  const merged=publishDiscoveryCheckpoint(source,options);
  assert.equal(merged.published,true);
  assert.equal(git(producer,['rev-parse',merged.head+'^']),ack.head);
  const readback=clone('final-readback');
  const expected={...secondState,queue:[next,later],outbox:[],receipts:delivered.receipts};
  assert.deepEqual(loadDiscoveryState(source,readback),expected);
  assert.deepEqual(loadDiscoveryState(source,options),expected);
  assert.equal(fs.readFileSync(path.join(readback.root,'docs','deals.json'),'utf8'),publicBytes);
  assert.equal(git(readback.root,['diff','--name-only',initialHead,'HEAD','--','scraper','.gitignore','docs']),'');
  assert.equal(git(producer,['rev-parse','HEAD']),initialHead);
  assert.equal(git(producer,['write-tree']),initialIndex);
  assert.equal(publishDiscoveryCheckpoint(source,options).head,merged.head,'an identical forced retry creates no commit');
});

test('orphaned model reservations never report completion and stale counters never claim a balance',()=>{
  const counts={opening:1,received:0,repeated:0,added:0,pending:0,awaitingDelivery:1,closed:0};
  const valid=discoveryProcessingSummary('power',{...base,counts},now);
  assert.equal(valid.balanceStatus,'balanced');
  const stale=discoveryProcessingSummary('power',{...delivered,counts},now);
  assert.equal(stale.balanceStatus,'unknown');assert.equal(stale.reportedRun,null);
  assert.equal(stale.status,'processed','confirmed post-collection acknowledgement can reduce outstanding work');
  const orphaned=discoveryProcessingSummary('power',{...base,outbox:[],counts:{...counts,awaitingDelivery:0,pending:1}},now);
  assert.equal(orphaned.status,'inconsistent');assert.equal(orphaned.allCollectedResultsEvaluated,false);
  assert.equal(discoveryProcessingSummary('power',{...delivered,counts:{...counts,opening:5}},now).complete,false);
  for(const entry of [{receiptPending:[token]},{inFlight:{key:row.key,version:row.version}}]) {
    const report=discoveryProcessingSummary('power',{...delivered,...entry},now);
    assert.equal(report.status,'inconsistent');
    assert.equal(report.counts.orphanModelReceipts,1);
    assert.equal(report.allTransitionsComplete,false);
  }
});

test('legacy Vienna reservations are reported separately and never released by the report writer',t=>{
  const source='vienna-websites',opts={...fixture(t),now,expected:[source]};
  officialReceipt(opts);
  saveDiscoveryState(source,{...delivered,source},opts);
  const file=path.join(opts.root,'source-state','vienna-daily.json');
  const body=JSON.stringify({version:1,unconfirmed:Array.from({length:935},(_,i)=>i.toString(16).padStart(64,'0'))});
  fs.writeFileSync(file,body);
  const report=buildDiscoveryProcessingReport(opts);
  assert.equal(report.status,'partial');assert.equal(report.allCollectedResultsEvaluated,true);
  assert.equal(report.allTransitionsComplete,false);
  assert.equal(report.websiteReservations.unconfirmed,935);
  assert.equal(report.websiteReservations.distinctHosts,935);
  assert.equal(report.websiteReservations.unboundHostsForReview,935);
  assert.equal(report.websiteReservations.awaitingCompletionHosts,0);
  assert.equal(report.totals.recordedVersions,1);
  assert.equal(fs.readFileSync(file,'utf8'),body);
});


test('manual static sources do not invent a daily scrape but open work remains incomplete',()=>{
 const report=discoveryProcessingSummary('freikirchen',{...delivered,source:'freikirchen'},new Date(+now+60*86400000));
 assert.equal(report.complete,true);assert.equal(report.sourceSnapshotMaxAgeHours,null);
 const open=discoveryProcessingSummary('freikirchen',{...base,source:'freikirchen'},new Date(+now+60*86400000));
 assert.equal(open.complete,false);
});

test('batch identifies the failed 21st source without copying raw error data or losing adjacent results',()=>{
  const sources=Array.from({length:22},(_,i)=>i===20?'vienna-websites':'source-'+i);
  const batch=publishDiscoverySources(sources,{},source=>{
    if(source==='vienna-websites') throw Error('changed-discovery-source');
    return {published:true};
  });
  assert.equal(batch.failures,1);
  assert.deepEqual(batch.results.map(row=>row.source),sources);
  assert.deepEqual(batch.results[20],{published:false,source:'vienna-websites',phase:'checkpoint',
    reason:'changed-discovery-source',lastConfirmedHead:null,pending:true});
});

test('operational, blocked, historic and delivery ages partition the backlog without closing unreviewed work',t=>{
  const source='meta-instagram',opts={...fixture(t),now,expected:[source]};
  const old=new Date(+now-86400000).toISOString();
  const queue=['age-window-unreviewed','version-changed','pending','metadata-missing','historical-current-proof-required','pending']
    .map((reason,i)=>({key:'post-'+i,version:'v',item:{id:String(i)},reason,firstSeenAt:i===5?at:old}));
  const state={...base,source,queue,outbox:[{...row,firstSeenAt:old}]};
  saveDiscoveryState(source,state,opts);
  const report=buildDiscoveryProcessingReport(opts);
  for(const counts of [report.totals,report.sources[0].counts]){
    assert.equal(counts.open,6);
    assert.deepEqual([counts.openOperational,counts.openHistorical,counts.openBlocked,counts.awaitingDelivery],[2,2,2,1]);
    assert.deepEqual([counts.over24HoursOperational,counts.over24HoursHistorical,counts.over24HoursBlocked,counts.over24HoursDelivery],[1,2,2,1]);
    assert.equal(counts.over24Hours,6);
  }
  assert.equal(report.allTransitionsComplete,false);
  assert.deepEqual(report.backlogAlerts,{operational:true,historical:true,blocked:true,delivery:true,unknownAge:false});
  assert.deepEqual(loadDiscoveryState(source,opts).queue,queue);
  const history=discoveryProcessingSummary(source,{...state,queue:queue.slice(0,2),outbox:[]},now);
  assert.deepEqual(history.backlogAlerts,{operational:false,historical:true,blocked:false,delivery:false,unknownAge:false});
  assert.equal(history.allCollectedResultsEvaluated,false);
});

for(const mode of ['unrelated','concurrent-ack','local-edit','new-code','refused','transport']) {
  test('ordinary collector retries only a confirmed main race with the original submission: '+mode,t=>{
    const {options,git,clone,producer}=gitFixture(t);
    const source='power',queue=[{key:'retained',version:'c'.repeat(64),firstSeenAt:at,item:{caption:'New'}}];
    saveDiscoveryState(source,base,options);
    if(mode==='concurrent-ack') {
      publishDiscoveryCheckpoint(source,options);
      saveDiscoveryState(source,{...base,queue},options);
    }
    const other=clone('rival');
    const actual=childProcess.spawnSync;
    let attempts=0;
    t.after(()=>{childProcess.spawnSync=actual;syncBuiltinESMExports();});
    childProcess.spawnSync=(cmd,args,opts)=>{
      if(cmd==='git' && args[0]==='push' && opts.cwd===producer && ++attempts===1) {
        if(mode==='transport')return {status:128,stderr:'error: RPC failed; HTTP 502',stdout:''};
        if(mode==='refused')return {status:1,stdout:'!\tref:refs/heads/main\t[remote rejected] (access denied)'};
        fs.mkdirSync(path.join(other.root,'scripts'),{recursive:true});
        fs.writeFileSync(path.join(other.root,'scripts',mode==='new-code'?'runtime.mjs':'editorial-revisit.mjs'),'// update');
        fs.writeFileSync(path.join(other.root,'scripts/test-blog-catchup.mjs'),'// independent blog tests');
        fs.writeFileSync(path.join(other.root,'scripts/blog-vienna-guides.mjs'),'// Vienna editorial copy');
        if(mode==='concurrent-ack')saveDiscoveryState(source,delivered,other);
        git(other.root,['add','.']);git(other.root,['commit','-m','Concurrent writer']);
        git(other.root,['push','origin','main']);
        if(mode==='local-edit')saveDiscoveryState(source,{...base,queue:[{key:'altered'}]},options);
      }
      return actual(cmd,args,opts);
    };
    syncBuiltinESMExports();
    const publish=()=>publishDiscoveryCheckpoint(source,options);
    if(['unrelated','concurrent-ack'].includes(mode)) {
      assert.equal(publish().published,true);
      assert.equal(attempts,2);
      assert.deepEqual(loadDiscoveryState(source,clone('result')),mode==='concurrent-ack'?{...delivered,queue}:base);
    } else {
      assert.throws(publish,mode==='new-code'?/changed-discovery-source/:mode==='local-edit'
        ?/concurrent-discovery-producer-change/:/discovery-git-push-/);
      assert.equal(attempts,1);
      assert.ok(!fs.existsSync(path.join(producer,'.discovery-work-local/power.json')));
    }
  });
}
