import test from 'node:test';
import assert from 'node:assert/strict';
import { runDiscovery } from './discover-vienna-merchants.mjs';
import {extractMerchantOfferCandidates,merchantPageObservation} from '../scraper/merchant-offer-discovery.js';
import {discoveryProcessingSummary} from './discovery-work.mjs';
import {discoveryCandidateHash} from '../scraper/discovery-work-handoff.js';
import {dailyPageIntake,registerDailyPage,prepareDailyIntake} from './vienna-daily.mjs';
import {collectorState,openCollectorState} from '../scraper/discovery-collector-state.js';
import {discoveryStateFiles,loadDiscoveryState,saveDiscoveryState,readViennaPageContent,discoveryContentHash,discoveryReceiptKey} from '../scraper/discovery-work-state.js';
import {publishDiscoveryCheckpoint} from './discovery-work-publish.mjs';
import childProcess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {gunzipSync} from 'node:zlib';
import {randomBytes,createHash} from 'node:crypto';
import {mkdtempSync,rmSync,readFileSync,writeFileSync,unlinkSync,symlinkSync,existsSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const day = n => new Date(Date.parse('2026-12-15T22:00:00Z') + n*86400000);
const home = 'https://elfenhaus.example/';
const robots = home+'robots.txt';
const merchant = {id:'node/3',name:'Elfenhaus',kind:'restaurant',address:'Praterstraße 12',postcode:'1020',
  website:home,sourceUrl:'https://www.openstreetmap.org/node/3',observedAt:day(-1).toISOString()};
const blank = () => ({version:1,websites:{},offers:{}});
const plain = '<main><h1>Willkommen im Elfenhaus</h1><p>Restaurant in Wien</p></main>'
  + '<footer><a href="https://www.instagram.com/elfenhaus/">Instagram</a></footer>';
const pizza = '<article><h2>20 % Rabatt auf Pizza</h2><p>In Wien bis 24.12.2026. Nur bei Abholung.</p></article>';
const html = (body=plain,etag='"empty"')=>({body,status:200,headers:{'content-type':'text/html; charset=utf-8',etag}});
const allow = {status:200,headers:{},body:'User-agent: *\nDisallow: /private'};
const notModified = {status:304,headers:{},body:''};

function fixture({ledger=blank(),n=0,content=html(),robotsResponse=allow,claimError,work,
  merchants=[merchant],files={},patchResearch={},hooks={}}={}) {
  const now=day(n);
  const input={'reviews/vienna-merchant-directory.json':{generatedAt:now.toISOString(),merchants},...files};
  const trace=[],claims=[],writes=[],requests=[],waits=[];
  const request = async (url,hops,origin,permit,validators,asPdf)=>{
    trace.push(url);
    requests.push({url,validators:validators||{},asPdf:Boolean(asPdf),hops,origin,
      allowed:permit?.(url),unexpectedOrigin:permit?.('https://unrelated.example/'),unexpectedPath:permit?.(home+'private')});
    const response=url.endsWith('/robots.txt') ? robotsResponse : typeof content==='function' ? content(url) : content;
    return structuredClone({url,...response});
  };
  const research={moderation:{blockedUrls:[],hiddenDeals:[]},registry:{accounts:[]},index:{},brands:[],
    checks:{version:1,entries:{}},phones:{},...patchResearch};
  const execute=()=>runDiscovery({now,centreSources:[],curatedPages:[],research,
    read:(file,otherwise)=>structuredClone(input[file]??otherwise),
    save:file=>writes.push(file),log:()=>{},wait:async ms=>waits.push(ms),
    fetchImpl:async url=>{trace.push('unexpected API or directory read '+url);throw Error('Unexpected non-merchant traffic');},
    fetchPage:request,
    daily:{ledger:structuredClone(ledger),intake:work&&dailyPageIntake(work),
      record:(task,row,_policies,_count,observation)=>{
        if(work)registerDailyPage(work,task,row,observation);
      },checkpoint:async reservation=>{
      claims.push(structuredClone(reservation));
      trace.push('claim');
      // Deliberately yield: a fire-and-forget checkpoint must not pass.
      await new Promise(resolve=>setImmediate(resolve));
      if(claimError) throw claimError;
      trace.push('committed');
    },...hooks}});
  async function run() {
    const result=await execute();
    assert.deepEqual(writes,[],'daily-only work must not touch the live feed, queue, directory or legacy reports');
    assert.ok(trace.every(entry=>!entry.startsWith('unexpected API')));
    assert.ok(requests.every(q=>!q.asPdf && q.hops===0 && q.origin===new URL(q.url).origin
      && q.allowed && !q.unexpectedOrigin && !q.unexpectedPath));
    if(requests.length) {
      assert.equal(claims.length,1);
      assert.deepEqual(trace.slice(0,2),['claim','committed']);
    }
    return {result,homeRow:result.websites[home],requests,waits,urls:requests.map(q=>q.url),claims};
  }
  return {run,execute,claims,trace,writes,waits,requests};
}

test('daily worker encrypts the original before interpretation, leaves mixed evidence open and never exposes it',async t=>{
  const root=mkdtempSync(join(tmpdir(),'vienna-page-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const options={root,key:randomBytes(32).toString('hex'),now:day(0)};
  const work=openCollectorState('vienna-websites',options);
  const body=pizza+'<aside><img src="/aktion-2.png"></aside>';
  const {result,homeRow,urls}=await fixture({work,content:html(body)}).run();
  assert.deepEqual(urls,[robots,home]);
  const before=loadDiscoveryState('vienna-websites',options);
  assert.equal(before.queue[0].reason,'received');
  assert.equal(gunzipSync(Buffer.from(before.queue[0].item.content,'base64')).toString(),body);
  assert.equal(before.outbox.length,0);
  assert.equal(homeRow.homepageDeals.length,1);
  assert.equal(work.checkpoint().awaitingDelivery,1);
  const after=loadDiscoveryState('vienna-websites',options);
  assert.ok(after.queue.some(r=>r.reason==='media-or-evidence-missing'));
  assert.ok(after.queue.some(r=>r.children?.length===2));
  assert.doesNotMatch(JSON.stringify(result),/aktion-2\.png|_discoveryWork/);
});

function archiveFixture(t) {
  const root=mkdtempSync(join(tmpdir(),'vienna-archive-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const source='vienna-websites',options={root,key:randomBytes(32).toString('hex'),now:day(0)};
  const work=collectorState(source,null,options),intake=dailyPageIntake(work);
  const shared=html('<main>Wien</main>'+randomBytes(48000).toString('base64'));
  for(const [index,response] of [shared,shared,{...html(),rawBody:Buffer.from([255,0,254,1])},html()].entries()){
    const url=home+index;
    const {parent}=intake.capture({url},{...response,url},day(0));
    if(index===3)work.close(parent,'no-verified-offer');
    else work.defer(parent,'media-or-evidence-missing');
  }
  work.checkpoint();
  saveDiscoveryState(source,work.store,options);
  const before=loadDiscoveryState(source,options);
  const producer=openCollectorState(source,options);
  const daily=dailyPageIntake(producer);
  return {source,options,before,producer,daily,bodyFile:row=>join(root,'source-state/discovery-work',source,row.item.content.page+'.json')};
}

test('Vienna migration must be durable before host admission and never reclaims a failed slot',t=>{
  const {source,options,before}=archiveFixture(t);
  const busy=openCollectorState(source,options);
  busy.checkpoint=(_,commit)=>{assert.equal(commit.force,true);throw Error('discovery-main-race');};
  assert.throws(()=>prepareDailyIntake(busy),/discovery-main-race/);
  assert.deepEqual(loadDiscoveryState(source,options),before);
  const retry=openCollectorState(source,options);
  assert.ok(prepareDailyIntake(retry).canStart());
  assert.ok(loadDiscoveryState(source,options).queue.every(r=>r.item.content.page));
  const ready=openCollectorState(source,options);
  ready.checkpoint=()=>assert.fail('repeated migration');
  assert.ok(prepareDailyIntake(ready).canStart());
});

test('Vienna archive migrates only pending bodies losslessly and preserves each version, age, decision and retry',t=>{
  const {source,options,before,producer,daily,bodyFile}=archiveFixture(t);
  assert.deepEqual(loadDiscoveryState(source,options),before);
  assert.ok(daily.canStart());
  producer.checkpoint();
  const after=loadDiscoveryState(source,options);
  assert.ok(JSON.stringify(after).length<JSON.stringify(before).length/5);
  assert.deepEqual(after.decisions,before.decisions);
  assert.equal(after.queue[0].item.content.page,after.queue[1].item.content.page);
  assert.notEqual(after.queue[0].item.content.page,after.queue[2].item.content.page);
  const files=discoveryStateFiles(source,options);
  assert.equal(new Set(files).size,files.length);
  for(const [index,row] of after.queue.entries()) {
    const content=readViennaPageContent(row,options);
    assert.deepEqual({...row,item:{...row.item,content}},before.queue[index]);
    assert.ok(files.some(f=>join(options.root,f)===bodyFile(row)));
    assert.doesNotMatch(readFileSync(bodyFile(row),'utf8'),/content|vienna-page|elfenhaus/);
    assert.equal(daily.hasOriginal(row.item.url,row.item.html),true);
  }
  assert.equal(daily.hasOriginal(home+'0',after.queue[2].item.html),false);
  const closed=producer.pending()[0],firstHash=discoveryContentHash(before.queue[0].item);
  producer.close(closed,'no-verified-offer');
  producer.checkpoint();
  const terminal=loadDiscoveryState(source,options);
  const proof=Object.values(terminal.decisions).find(d=>d.key===closed.key);
  assert.equal(proof.originalHash,firstHash);
  assert.deepEqual(proof.item,before.queue[0].item);
  assert.ok(discoveryStateFiles(source,options).some(f=>join(options.root,f)===bodyFile(closed)));
  producer.close(producer.pending()[0],'no-verified-offer');
  producer.checkpoint();
  assert.ok(!discoveryStateFiles(source,options).some(f=>join(options.root,f)===bodyFile(closed)));
  assert.equal(readViennaPageContent(terminal.queue[0],options),before.queue[1].item.content);
});

test('Vienna only admits a verified body, including a second check when accepting a 304',t=>{
  const {source,options,producer,daily,bodyFile}=archiveFixture(t);
  producer.checkpoint();
  const after=loadDiscoveryState(source,options);
  const [first,,other]=after.queue,task={url:first.item.url};
  for(const bad of [{...first,key:other.key},{...first,version:other.version},
      {...first,item:{...first.item,content:other.item.content}},
      {...first,item:{...first.item,content:{page:'../../oops'}}}]) {
    assert.throws(()=>readViennaPageContent(bad,options),/invalid-discovery-state/);
    assert.throws(()=>saveDiscoveryState(source,{...after,queue:[bad]},options),/invalid-discovery-state/);
  }
  assert.deepEqual(loadDiscoveryState(source,options),after);
  const file=bodyFile(first),valid=readFileSync(file);
  assert.ok(daily.hasOriginal(task.url,first.item.html));
  const observation=daily.capture(task,notModified,day(1));
  writeFileSync(file,readFileSync(bodyFile(other)));
  assert.throws(()=>daily.hasOriginal(task.url,first.item.html));
  assert.throws(()=>registerDailyPage(producer,task,{status:'ok',dailyCache:{html:first.item.html}},observation));
  assert.throws(()=>loadDiscoveryState(source,options));
  assert.throws(()=>discoveryStateFiles(source,options));
  unlinkSync(file);
  assert.throws(()=>daily.hasOriginal(task.url,first.item.html));
  symlinkSync(bodyFile(other),file);
  assert.throws(()=>readViennaPageContent(first,options));
  unlinkSync(file);writeFileSync(file,valid);
  assert.deepEqual(loadDiscoveryState(source,options),after);
});

test('Vienna migration fails before replacing the original checkpoint on invalid body or exhausted metadata space',t=>{
  const {source,options,producer,before}=archiveFixture(t);
  const damaged=openCollectorState(source,options);
  damaged.pending()[0].item.content='not valid gzip';
  assert.throws(()=>dailyPageIntake(damaged));
  producer.store.extra='x'.repeat(32768);
  assert.throws(()=>saveDiscoveryState(source,producer.store,{...options,maxStateBytes:1024}),/discovery-state-capacity/);
  assert.throws(()=>saveDiscoveryState(source,before,{...options,maxStateBytes:128*1024*1024+1}),/invalid-discovery-state/);
  assert.deepEqual(loadDiscoveryState(source,options),before);
});

test('Vienna admission includes later journal growth and stays held at the original 96 MiB threshold',()=>{
  const work=collectorState('vienna-websites',null,{now:day(0)});
  const intake=dailyPageIntake(work);
  assert.ok(intake.canStart());
  work.store.completion={journal:'x'.repeat(96*1024*1024)};
  assert.equal(intake.canStart(),false);
  delete work.store.completion;
  assert.equal(intake.canStart(),false);
  assert.equal(intake.capacityHeld,true);
});

test('Vienna publisher reads bounded Git batches, stages exact sealed files and retires only stale parts',t=>{
  const {source,options,producer}=archiveFixture(t);
  producer.checkpoint();
  const active=discoveryStateFiles(source,options),contents=new Map(),entries=[];
  function add(file,data) {
    const hash=createHash('sha1').update(data).digest('hex');
    contents.set(hash,data);entries.push('100644 blob '+hash+' '+String(data.length).padStart(7)+'\t'+file);
  }
  for(const file of active)add(file,readFileSync(join(options.root,file)));
  for(let n=0;n<4;n++)add('source-state/discovery-work/'+source+'/'+String(n).repeat(64)+'.json',Buffer.alloc(7*1024*1024,n));
  producer.store.probe='next';
  producer.checkpoint();
  const next=discoveryStateFiles(source,options);
  const head='1'.repeat(40),published='2'.repeat(40);
  let batches=0,staged=[],removed=[];
  const actual=childProcess.spawnSync;
  t.after(()=>{childProcess.spawnSync=actual;syncBuiltinESMExports();});
  childProcess.spawnSync=(binary,args,opts)=>{
    assert.equal(binary,'git');
    const ok=stdout=>({status:0,stdout});
    switch(args[0]){
      case 'diff':case 'ls-files':case 'fetch':case 'read-tree':return ok('');
      case 'rev-parse':return ok(head);
      case 'ls-tree':return ok(entries.map(e=>args.includes('--name-only')?e.split('\t')[1]:e).join('\n'));
      case 'cat-file':{
        batches++;
        const batch=Buffer.concat(opts.input.trim().split('\n').flatMap(hash=>{
          const bytes=contents.get(hash);
          return [Buffer.from(hash+' blob '+bytes.length+'\n'),bytes,Buffer.from('\n')];
        }));
        assert.ok(batch.length<=24*1024*1024);
        return ok(batch);
      }
      case 'update-index':
        if(args.includes('--force-remove'))removed=opts.input.trim().split('\n');
        return ok('');
      case 'hash-object':
        staged=opts.input.trim().split('\n');
        return ok(staged.map(()=>head).join('\n'));
      case 'write-tree':return ok('5'.repeat(40));
      case '-c':return ok(published);
      case 'push':return ok('');
      default:assert.fail('unexpected Git operation');
    }
  };
  syncBuiltinESMExports();
  assert.equal(publishDiscoveryCheckpoint(source,{...options,allowPublish:true}).head,published);
  assert.equal(batches,2);
  assert.deepEqual(staged,next);
  assert.deepEqual(removed,entries.map(e=>e.split('\t')[1]).filter(file=>!next.includes(file)));
});

// All remotes, indexes and commits are confined to disposable local repos.
// Inject the other writer immediately before send, after all initial checks.
function viennaRace(t,scenario) {
  const actual=childProcess.spawnSync,previous=process.env.DISCOVERY_STATE_DURABLE;
  process.env.DISCOVERY_STATE_DURABLE='0';
  t.after(()=>{
    childProcess.spawnSync=actual;
    syncBuiltinESMExports();
    if(previous===undefined)delete process.env.DISCOVERY_STATE_DURABLE;
    else process.env.DISCOVERY_STATE_DURABLE=previous;
  });
  const {source,options,producer,before}=archiveFixture(t);
  const sandbox=mkdtempSync(join(tmpdir(),'vienna-git-race-'));
  t.after(()=>rmSync(sandbox,{recursive:true,force:true}));
  const {root}=options,remote=join(sandbox,'origin.git'),other=join(sandbox,'other');
  const isolated={GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_ALLOW_PROTOCOL:'file',
    GIT_TERMINAL_PROMPT:'0',GIT_AUTHOR_NAME:'Vienna Test',GIT_COMMITTER_NAME:'Vienna Test',
    GIT_AUTHOR_EMAIL:'local@example.invalid',GIT_COMMITTER_EMAIL:'local@example.invalid'};
  const git=(cwd,...args)=>{
    const r=actual('git',args,{cwd,encoding:'utf8',timeout:15000,env:{PATH:process.env.PATH,...isolated}});
    assert.equal(r.error,undefined);
    assert.equal(r.status,0,r.stderr);
    return r.stdout.trim();
  };
  git(sandbox,'init','--bare','--initial-branch=main',remote);
  git(root,'init','--initial-branch=main');
  writeFileSync(join(root,'.gitignore'),'.discovery-work-local/\n');
  git(root,'add','--','.gitignore',...discoveryStateFiles(source,options));
  git(root,'commit','-m','Initial Vienna originals');
  git(root,'remote','add','origin',remote);
  git(root,'push','origin','HEAD:refs/heads/main');
  git(sandbox,'clone','--no-hardlinks','--branch','main',remote,other);
  const base=git(root,'rev-parse','HEAD'),index=git(root,'write-tree');
  producer.checkpoint();
  const local=loadDiscoveryState(source,options);
  assert.ok(local.queue[0].item.content.page);
  const attempts=[],races=[];
  function advance() {
    if(scenario==='producer'){
      const peerOptions={...options,root:other};
      const state=loadDiscoveryState(source,peerOptions);
      state.queue[0].reason='original-needed';
      saveDiscoveryState(source,state,peerOptions);
      git(other,'add','--',...discoveryStateFiles(source,peerOptions));
    }else{
      const file=scenario==='source'?'scripts/vienna-daily.mjs'
        :scenario==='rules'?'docs/offer-policy.json':'source-state/other-writer.json';
      mkdirSync(join(other,file.split('/')[0]),{recursive:true});
      writeFileSync(join(other,file),JSON.stringify({turn:attempts.length})+'\n');
      git(other,'add','--',file);
    }
    git(other,'commit','-m','Concurrent writer '+attempts.length);
    git(other,'push','origin','HEAD:refs/heads/main');
    races.push(git(other,'rev-parse','HEAD'));
  }
  childProcess.spawnSync=(binary,args,opts)=>{
    assert.equal(binary,'git');
    assert.equal(opts.cwd,root);
    const env={PATH:process.env.PATH,...isolated};
    for(const k of ['GIT_INDEX_FILE','GIT_CONFIG_COUNT','GIT_CONFIG_KEY_0','GIT_CONFIG_VALUE_0','GIT_CONFIG_KEY_1','GIT_CONFIG_VALUE_1'])
      if(Object.hasOwn(opts.env,k))env[k]=opts.env[k];
    if(args[0]==='push'){
      assert.deepEqual(args.slice(1,3),['--porcelain','origin']);
      assert.match(args[3],/^[a-f0-9]{40}:refs\/heads\/main$/);
      attempts.push(args[3].slice(0,40));
      if(scenario==='429'||scenario==='transport')return {status:128,stdout:'',
        stderr:scenario==='429'?'HTTP 429 Too Many Requests':'error: RPC failed; curl 56 recv failure'};
      if(attempts.length===1||scenario==='continuous')advance();
    }
    return actual(binary,args,{...opts,env});
  };
  syncBuiltinESMExports();
  const publish=()=>publishDiscoveryCheckpoint(source,{...options,allowPublish:true,force:true});
  const readHead=()=>git(remote,'rev-parse','refs/heads/main');
  const unchanged=()=>{
    assert.equal(git(root,'rev-parse','HEAD'),base);
    assert.equal(git(root,'write-tree'),index);
    assert.deepEqual(loadDiscoveryState(source,options),local);
    assert.equal(readHead(),races.at(-1)??base);
    assert.ok(!existsSync(join(root,'.discovery-work-local',source+'.json')));
  };
  const confirmed=receipt=>{
    assert.equal(receipt.head,readHead());
    assert.equal(git(remote,'rev-parse',receipt.head+'^'),races[0]);
    assert.equal(git(remote,'show','main:source-state/other-writer.json'),'{"turn":1}');
    const check=join(sandbox,'check');
    git(sandbox,'clone','--no-hardlinks','--branch','main',remote,check);
    const readback=loadDiscoveryState(source,{...options,root:check});
    assert.deepEqual(readback,local);
    for(const [i,row] of readback.queue.entries())
      assert.equal(readViennaPageContent(row,{...options,root:check}),before.queue[i].item.content);
    assert.equal(git(root,'rev-parse','HEAD'),base);
    assert.equal(git(root,'write-tree'),index);
  };
  return {publish,attempts,races,unchanged,confirmed};
}

test('Vienna Git race rebases one rejected checkpoint on the new main without losing another writer or any original',t=>{
  const f=viennaRace(t,'independent');
  f.confirmed(f.publish());
  assert.equal(f.attempts.length,2);
  assert.equal(f.races.length,1);
});
for(const scenario of ['source','rules','producer'])test('Vienna Git race stops on a concurrent change to '+scenario,t=>{
  const f=viennaRace(t,scenario);
  assert.throws(f.publish,scenario==='producer'?/concurrent-discovery-producer-change/:/changed-discovery-source/);
  assert.equal(f.attempts.length,1);
  f.unchanged();
});
for(const scenario of ['429','transport'])test('Vienna Git race never retries a '+scenario+' error as a branch rejection',t=>{
  const f=viennaRace(t,scenario);
  assert.throws(f.publish,scenario==='429'?/discovery-git-push-rate-limit/:/discovery-git-push-transport/);
  assert.equal(f.attempts.length,1);
  f.unchanged();
});
test('Vienna Git race stops at three explicit non-fast-forward refusals',t=>{
  const f=viennaRace(t,'continuous');
  assert.throws(f.publish,/discovery-main-race/);
  assert.equal(f.races.length,3);
  assert.equal(new Set(f.attempts).size,3);
  f.unchanged();
});

test('304 never renews the stored body, a byte-identical 200 reuses the negative, and a changed page is evaluated',async()=>{
  const state=(n,previous)=>collectorState('vienna-websites',previous,{now:day(n)});
  let work=state(0);
  let {result}=await fixture({work}).run();
  assert.equal(work.checkpoint().closed,1);
  const [proof]=Object.values(work.store.decisions);
  assert.equal(proof.item.observedAt,day(0).toISOString());
  for(const [n,content] of [[1,notModified],[2,html()]]){
    work=state(n,work.store);
    const next=await fixture({ledger:result,n,content,work}).run();
    assert.deepEqual(next.urls,[robots,home]);
    result=next.result;
    assert.equal(work.checkpoint().added,0);
    assert.equal(Object.values(work.store.decisions)[0].item.observedAt,day(0).toISOString());
  }
  work=state(3,work.store);
  await fixture({ledger:result,n:3,content:html(pizza),work}).run();
  assert.equal(work.checkpoint().awaitingDelivery,1);
});

test('rejected content, an unreadable page and unexpected PDF bytes cannot certify a negative',async()=>{
  const responses=[html('<main>Gratis Kaffee in Wien</main>'),html('<main><img src="pic.jpg"></main>'),
    {...html('lossy'),rawBody:Buffer.from([37,80,68,70,0,255]),headers:{'content-type':'application/pdf'}}];
  for(const content of responses){
    const work=collectorState('vienna-websites',null,{now:day(0)});
    const {urls}=await fixture({work,content}).run();
    assert.deepEqual(urls,[robots,home]);
    assert.equal(work.checkpoint().closed,0);
    assert.ok(work.pending().length>0);
    const original=gunzipSync(Buffer.from(work.pending()[0].item.content,'base64'));
    assert.deepEqual(original,Buffer.from(content.rawBody||content.body));
  }
});

test('a failed raw save stops the worker and cannot become a provider error or a completed read',async()=>{
  const work=collectorState('vienna-websites',null,{now:day(0),save:()=>{throw Error('offline storage failure');}});
  const attempt=fixture({work,content:html(pizza)});
  await assert.rejects(attempt.execute(),/checkpoint-failed/);
  assert.deepEqual(attempt.requests.map(r=>r.url),[robots,home]);
  assert.equal(work.outgoing().length,0);
  assert.equal(work.pending()[0].reason,'received');
});

test('only an image with navigation text stays open across identical responses',async()=>{
  const body='<nav>Zur Startseite</nav><main><img src="/aktion-2.jpg"></main>';
  let work=collectorState('vienna-websites',null,{now:day(0)}),ledger=blank();
  for(const n of [0,1]){
    if(n)work=collectorState('vienna-websites',work.store,{now:day(n)});
    const {result,homeRow}=await fixture({ledger,n,work,content:html(body)}).run();
    ledger=result;
    assert.equal(homeRow.status,'ok');
    assert.deepEqual(homeRow.homepageDeals,[]);
    const stats=work.checkpoint();
    assert.equal(stats.pending,1);
    assert.equal(stats.closed,0);
    assert.equal(stats.added,n?0:1);
    assert.equal(work.pending()[0].reason,'media-or-evidence-missing');
    assert.equal(work.pending()[0].item.observedAt,day(0).toISOString());
  }
});

test('legacy cache needs one ordinary unconditional GET before resuming 304 reuse',async()=>{
  const first=await fixture().run();
  assert.ok(first.homeRow.dailyCache);
  let work=collectorState('vienna-websites',null,{now:day(1)});
  const full=await fixture({ledger:first.result,n:1,work}).run();
  assert.deepEqual(full.urls,[robots,home]);
  assert.deepEqual(full.requests[1].validators,{});
  assert.equal(full.result.report.run.parsed,1);
  assert.equal(work.checkpoint().closed,1);
  work=collectorState('vienna-websites',work.store,{now:day(2)});
  const reused=await fixture({ledger:full.result,n:2,work,content:notModified}).run();
  assert.deepEqual(reused.urls,[robots,home]);
  assert.deepEqual(reused.requests[1].validators,{'if-none-match':'"empty"'});
  assert.equal(reused.result.report.run.conditional,1);
  assert.equal(work.checkpoint().pending,0);
  assert.equal(Object.values(work.store.decisions)[0].item.observedAt,day(1).toISOString());
});

test('an unsolicited 304 without a private original leaves evidence open without an additional fetch',async()=>{
  const first=await fixture().run();
  const work=collectorState('vienna-websites',null,{now:day(1)});
  const next=await fixture({ledger:first.result,n:1,content:notModified,work}).run();
  assert.deepEqual(next.urls,[robots,home]);
  assert.deepEqual(next.requests[1].validators,{});
  assert.equal(next.result.report.run.conditional,0);
  assert.equal(work.checkpoint().pending,1);
  assert.equal(work.pending()[0].reason,'original-needed');
  assert.equal(work.pending()[0].item.originalAt,day(0).toISOString());
  assert.equal(work.pending()[0].item.content,undefined);
});

test('storage failure forbids subsequent visits by parallel workers and unresolved diagnostics survive positives',async()=>{
  let stopped;
  const work=collectorState('vienna-websites',null,{now:day(0),save:()=>{
    stopped=attempt.requests.length;
    throw Error('cannot save');
  }});
  const merchants=Array.from({length:12},(_,i)=>({...merchant,id:'node/'+(i+2),website:'https://test'+i+'.example/'}));
  const attempt=fixture({work,merchants});
  await assert.rejects(attempt.execute(),/checkpoint-failed/);
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(stopped>0);
  assert.equal(attempt.requests.length,stopped);
  assert.deepEqual(attempt.writes,[]);
  const next=collectorState('vienna-websites',null,{now:day(0)});
  const intake=dailyPageIntake(next),task={url:home};
  const observation=intake.capture(task,{...html(pizza),url:home},day(0));
  registerDailyPage(next,task,{status:'ok',rejected:{conditions:1},
    deals:[{id:'one',title:'Gratis Kaffee',url:home}]},observation);
  assert.equal(next.checkpoint().awaitingDelivery,1);
  assert.ok(next.pending().some(r=>r.reason==='verification-required'));
});

test('durable preclaim precedes robots and content; claim-only and completed replays are quiet',async()=>{
  const initial=blank();
  const first=await fixture({ledger:initial}).run();
  assert.deepEqual(initial,blank());
  assert.deepEqual(first.urls,[robots,home]);
  assert.deepEqual(first.waits,[500]);
  assert.equal(first.homeRow.status,'ok');
  assert.equal(first.homeRow.checkedAt,day(0).toISOString());
  assert.equal(first.claims.length,1);
  assert.equal(first.claims[0].report.status,'reserved');
  assert.match(first.claims[0].unconfirmed[0],/^[a-f0-9]{64}$/);
  assert.equal(first.claims[0].unconfirmed.length,1);
  assert.deepEqual(first.result.unconfirmed,[]);
  assert.equal(first.result.report.run.parsed,1);
  for(const ledger of [first.claims[0],first.result]) {
    const repeat=await fixture({ledger}).run();
    assert.deepEqual(repeat.urls,[]);
    assert.deepEqual(repeat.waits,[]);
  }
});

test('rejected reservation stops every merchant request, directory refresh and output write',async()=>{
  const conflict=new Error('claim rejected by offline fixture');
  const attempt=fixture({claimError:conflict});
  await assert.rejects(attempt.execute(),/claim rejected by offline fixture/);
  assert.deepEqual(attempt.trace,['claim']);
  assert.deepEqual(attempt.requests,[]);
  assert.deepEqual(attempt.writes,[]);
  assert.deepEqual(attempt.waits,[]);
});

test('conditional 304 and identical 200 each spend exactly one page, but only 200 renews the Instagram proof',async()=>{
  const first=await fixture().run();
  assert.ok(first.homeRow.dailyCache);
  assert.deepEqual(first.requests[1].validators,{});
  const second=await fixture({ledger:first.result,n:1,content:notModified}).run();
  assert.deepEqual(second.urls,[robots,home]);
  assert.deepEqual(second.requests.map(x=>x.validators),[{},{'if-none-match':'"empty"'}]);
  assert.equal(second.homeRow.checkedAt,day(1).toISOString());
  assert.equal(second.result.report.run.conditional,1);
  assert.equal(second.result.report.run.parsed,0);
  assert.equal(second.homeRow.coverageLinkEvidence.observedAt,day(0).toISOString());
  assert.deepEqual(second.homeRow.coverageLinkEvidence.socialLinks.instagram,['https://www.instagram.com/elfenhaus/']);
  const third=await fixture({ledger:second.result,n:2,content:html(plain,'"new"')}).run();
  assert.deepEqual(third.urls,[robots,home]);
  assert.deepEqual(third.requests[1].validators,{'if-none-match':'"empty"'});
  assert.equal(third.homeRow.coverageLinkEvidence.observedAt,day(2).toISOString());
  assert.equal(third.homeRow.dailyCache.at,day(0).toISOString());
  assert.equal(third.result.report.run.identical,1);
  assert.equal(third.result.report.run.parsed,0);
  assert.equal(third.homeRow.etag,'"new"');
  assert.deepEqual(third.homeRow.homepageDeals,[]);
});

test('changed bytes override a repeated tag, fresh positive terms are re-extracted, repeated candidates stay unique',async()=>{
  const first=await fixture().run();
  const changed=await fixture({ledger:first.result,n:1,content:html(pizza)}).run();
  assert.deepEqual(changed.requests[1].validators,{'if-none-match':'"empty"'});
  assert.equal(changed.homeRow.homepageDeals.length,1);
  const [deal]=changed.homeRow.homepageDeals;
  assert.equal(deal.reviewRequired,true);
  assert.equal(deal.evidence.checkedAt,day(1).toISOString());
  assert.equal(changed.result.report.run.reviewCandidates,1);
  assert.ok(!changed.homeRow.dailyCache);
  const repeated=await fixture({ledger:changed.result,n:2,content:html(pizza)}).run();
  assert.deepEqual(repeated.urls,[robots,home]);
  assert.deepEqual(repeated.requests[1].validators,{});
  assert.deepEqual(repeated.homeRow.homepageDeals.map(x=>x.id),[deal.id]);
  assert.equal(repeated.homeRow.checkedAt,day(2).toISOString());
  assert.deepEqual(repeated.homeRow.homepageDeals[0],deal,'unchanged terms keep the original candidate and timestamp');
  assert.equal(repeated.result.report.run.parsed,1);
  assert.equal(repeated.result.report.run.reviewCandidates,0);
  const withdrawn=await fixture({ledger:repeated.result,n:3,content:html()}).run();
  assert.deepEqual(withdrawn.homeRow.homepageDeals,[]);
  assert.deepEqual(withdrawn.requests[1].validators,{});
});

test('conditional retrieval cannot carry a previous merchant identity to a reassigned domain',async()=>{
  const first=await fixture().run();
  const changed={...merchant,id:'node/7',name:'Anderes Lokal',address:'Neuer Markt 3',
    sourceUrl:'https://www.openstreetmap.org/node/7'};
  const second=await fixture({ledger:first.result,n:1,merchants:[changed],
    content:html('<main>Willkommen im anderen Lokal</main>')}).run();
  assert.deepEqual(second.urls,[robots,home]);
  assert.deepEqual(second.requests[1].validators,{});
  assert.deepEqual(second.homeRow.coverageLinkEvidence.socialLinks,{});
});

test('robots veto and 429 stop further access; provider retry deadlines outlive a daily rollover',async()=>{
  const limited={status:429,headers:{'retry-after':'3456000'},body:''};
  for(const options of [{robotsResponse:{...allow,body:'User-agent: *\nDisallow: /'}},
    {robotsResponse:limited},{content:limited}]) {
    const first=await fixture(options).run();
    assert.deepEqual(first.urls,options.content?[robots,home]:[robots]);
    assert.equal(first.homeRow.status,'deferred');
    assert.ok(!first.homeRow.dailyCache);
    if(options.robotsResponse===limited || options.content===limited) {
      assert.equal(first.homeRow.httpStatus,429);
      assert.ok(Date.parse(first.homeRow.retryAt)>=+day(40));
    }
    const tomorrow=await fixture({ledger:first.result,n:1}).run();
    assert.deepEqual(tomorrow.urls,[]);
    assert.deepEqual(tomorrow.waits,[]);
  }
});

test('a same-day timeout is retried once after the full pause and its path counts only once',async()=>{
  const first=await fixture({n:2/24,content:{status:503,headers:{},body:''}}).run();
  assert.equal(first.homeRow.failureKind,'transient-source-error');
  assert.equal(first.homeRow.retryAt,day(8/24).toISOString());
  const early=await fixture({ledger:first.result,n:7/24}).run();
  assert.deepEqual(early.urls,[]);
  const recovered=await fixture({ledger:early.result,n:8/24}).run();
  assert.deepEqual(recovered.urls,[robots,home]);
  const report=recovered.result.report;
  assert.deepEqual(report.recovery,{due:1,selected:1,attempted:1,successful:1});
  assert.equal(report.checked,1);
  assert.equal(report.remaining,0);
  assert.equal(report.readable,1);
  assert.equal(report.totals.attempted,2);
  assert.equal(report.totals.failed,1);
  assert.equal(report.totals.successful,1);
  assert.equal(recovered.claims[0].report.recovery.attempted,0);
  const sameDay=await fixture({ledger:recovered.result,n:21/24}).run();
  assert.deepEqual(sameDay.urls,[]);
  assert.deepEqual(sameDay.result.report.recoveryTotals,{attempted:1,successful:1});
  const tomorrow=await fixture({ledger:sameDay.result,n:26/24}).run();
  assert.deepEqual(tomorrow.result.report.recoveryTotals,{attempted:0,successful:0});
});

test('a failed retry does not loop, and still has to pass fresh robots and longer provider pauses',async()=>{
  const failed={status:503,headers:{},body:''};
  const first=await fixture({n:2/24,content:failed}).run();
  const again=await fixture({ledger:first.result,n:8/24,content:failed}).run();
  assert.equal(again.homeRow.dailyRetryDay,'2026-12-16');
  assert.equal(again.homeRow.retryAt,day(20/24).toISOString());
  assert.deepEqual(again.result.report.recoveryTotals,{attempted:1,successful:0});
  assert.equal(again.result.report.checked,1);
  assert.equal(again.result.report.readable,0);
  const noLoop=await fixture({ledger:again.result,n:21/24}).run();
  assert.deepEqual(noLoop.urls,[]);
  const blocked=await fixture({ledger:first.result,n:8/24,robotsResponse:{...allow,body:'User-agent: *\nDisallow: /'}}).run();
  assert.deepEqual(blocked.urls,[robots]);
  assert.equal(blocked.homeRow.failureKind,'policy-deferred');
  const held=await fixture({n:2/24,content:{...failed,headers:{'retry-after':'43200'}}}).run();
  assert.deepEqual((await fixture({ledger:held.result,n:8/24}).run()).urls,[]);
  assert.deepEqual((await fixture({ledger:held.result,n:14/24}).run()).urls,[robots,home]);
});

test('blocked sources and shared provider holds remain ineligible before a daily read',async()=>{
  const cooldown={reason:'rate-limited',nextRetryAt:day(4).toISOString()};
  for(const opts of [{patchResearch:{moderation:{blockedUrls:[home],hiddenDeals:[]}}},
    {files:{'docs/power-scraper-report.json':{sources:[{url:home+'news',cooldown}]}}}]) {
    const blocked=await fixture(opts).run();
    assert.deepEqual(blocked.urls,[]);
  }
});

test('an unfinished reservation keeps its previously contacted host out of later batches',async()=>{
  const first=await fixture().run();
  const next=await fixture({ledger:first.claims[0],n:1}).run();
  assert.deepEqual(next.urls,[]);
  assert.deepEqual(next.result.unconfirmed,first.claims[0].unconfirmed);
});

test('one host uses one page slot per batch, including a discovered merchant offer path',async()=>{
  const offer=home+'angebote';
  const first=await fixture({content:html(plain+'<a href="/angebote">Angebote</a>')}).run();
  assert.deepEqual(first.urls,[robots,home]);
  assert.deepEqual(first.homeRow.offerUrls,[offer]);
  const second=await fixture({ledger:first.result,n:1,content:html(pizza)}).run();
  assert.deepEqual(second.urls,[robots,offer]);
  assert.equal(second.result.report.run.attempted,1);
  assert.equal(second.result.report.selectedOffers,1);
  assert.equal(second.result.offers[offer].status,'ok');
  assert.equal(second.result.offers[offer].deals.length,1);
  assert.equal(second.result.offers[offer].deals[0].reviewRequired,true);
  assert.equal(second.result.offers[offer].deals[0].url,offer);
  assert.deepEqual(second.homeRow,first.homeRow);
});

test('a same-day receipt from ordinary discovery cannot be billed as another daily check',async()=>{
  const files={'reviews/vienna-merchant-website-state.json':{
    [home]:{checkedAt:day(0).toISOString(),status:'ok',policyVersion:2,offerUrls:[],homepageDeals:[]}}};
  const scan=await fixture({files}).run();
  assert.deepEqual(scan.urls,[]);
});

test('unexpected 304 and robots throttling are never treated as fresh successful evidence',async()=>{
  for(const opts of [{content:notModified},{robotsResponse:{...allow,body:'User-agent: *\nCrawl-delay: 80'}}]) {
    const attempt=await fixture(opts).run();
    assert.deepEqual(attempt.urls,opts.content?[robots,home]:[robots]);
    assert.equal(attempt.homeRow.status,'deferred');
    assert.ok(!attempt.homeRow.lastSuccessfulAt);
    assert.ok(!attempt.homeRow.dailyCache);
    assert.equal(attempt.result.report.run.successful,0);
    assert.equal(attempt.result.report.run.failed,1);
  }
});

test('redirected robots, HTML robot challenges, moved content and forged 304s cannot renew contact evidence',async()=>{
  const first=await fixture().run();
  const malformed=[
    {robotsResponse:{...allow,url:home+'robots-copy'}},
    {robotsResponse:{...allow,body:'<!doctype html><title>Login</title>'}},
    {content:{...html(pizza),url:'https://other.example/'}},
    {content:{...html(pizza),url:home+'private'}},
    {content:{...notModified,headers:{etag:'"different"'}}},
    {content:{...notModified,body:'unexpected content'}},
    {content:{...notModified,headers:{'retry-after':'120'}}}
  ];
  for (const opts of malformed) {
    const attempt=await fixture({ledger:first.result,n:1,...opts}).run();
    assert.deepEqual(attempt.urls,opts.content?[robots,home]:[robots]);
    assert.equal(attempt.homeRow.status,'deferred');
    assert.equal(attempt.homeRow.lastSuccessfulAt,day(0).toISOString());
    assert.equal(attempt.homeRow.coverageLinkEvidence.observedAt,day(0).toISOString());
    assert.ok(!attempt.homeRow.dailyCache && !attempt.homeRow.homepageDeals?.length);
    assert.equal(attempt.result.report.run.conditional,0);
  }
});

test('overnight expiry requires a fresh parse and cannot resurrect the retained campaign',async()=>{
  const campaign=html(pizza.replace('24.12.2026','15.12.2026'));
  const first=await fixture({content:campaign}).run();
  assert.equal(first.homeRow.homepageDeals.length,1);
  const next=await fixture({content:campaign,n:1,ledger:first.result}).run();
  assert.deepEqual(next.urls,[robots,home]);
  assert.deepEqual(next.requests[1].validators,{});
  assert.equal(next.result.report.run.parsed,1);
  assert.deepEqual(next.homeRow.homepageDeals,[]);
  assert.equal(next.result.report.run.reviewCandidates,0);
  assert.ok(!next.homeRow.dailyCache);
});

test('aliases share a slot without copying receipts, and ambiguous owners cannot inherit an offer',async()=>{
  const second={...merchant,id:'node/4',sourceUrl:'https://www.openstreetmap.org/node/4'};
  const alias={...second,website:'https://www.elfenhaus.example/'};
  const first=await fixture({merchants:[merchant,alias]}).run();
  assert.deepEqual(first.urls,[robots,home]);
  assert.deepEqual(Object.keys(first.result.websites),[home]);
  const ambiguous=await fixture({merchants:[merchant,{...second,name:'Anderes Lokal'}],content:html(pizza)}).run();
  assert.equal(ambiguous.result.report.ambiguous,1);
  assert.deepEqual(ambiguous.homeRow.homepageDeals,[]);
  assert.ok(!ambiguous.homeRow.dailyCache);
});

test('stale directory and invalid ledger never trigger an Overpass recovery or write',async()=>{
  const directory='reviews/vienna-merchant-directory.json';
  const stale={generatedAt:day(-60).toISOString(),merchants:[{...merchant,observedAt:day(-60).toISOString()}]};
  const scan=await fixture({files:{[directory]:stale}}).run();
  assert.deepEqual(scan.urls,[]);
  const broken=fixture({ledger:{...blank(),websites:{[home]:{checkedAt:day(1).toISOString(),status:'ok'}}}});
  await assert.rejects(broken.execute(),/invalid/i);
  assert.deepEqual(broken.trace,[]);
  assert.deepEqual(broken.writes,[]);
});

test('a repeating weekday menu requires fresh source evidence each week',async()=>{
  const merchants=[{...merchant,name:'Akakiko',website:'https://akakiko.at/'}];
  const card = day => '<div class="dow-col" onclick="' + (day === 'Mittwoch' ? 'toMenu();' : '') + '"><div class="dow-foodbox">'
      + '<div class="dow-foodbox-dow">' + day + '</div><div class="dow-foodbox-name">Cashew Chicken</div>'
      + '<div class="dow-foodbox-name"><span class="dow-foodbox-oldprice">23,00</span>* 17,80</div></div></div>';
  const table = '<div class="dow-container">' + ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag'].map(card).join('')
      + '<div class="dow-row-weekend"><div class="dow-weekend-header">Nur Online</div>' + card('Samstag') + card('Sonntag')
      + '<div class="dow-asterisk">*Preis inklusive Spargel Kimchi und Hauptspeise berechnet.</div></div></div>';
  const first=await fixture({merchants}).run();
  const second=await fixture({merchants,ledger:first.result,n:1,content:html(table)}).run();
  const third=await fixture({merchants,ledger:second.result,n:8,content:html(table)}).run();
  const offer='https://akakiko.at/angebot';
  for(const [result,n] of [[second,1],[third,8]]) {
    assert.equal(result.result.offers[offer].deals[0].evidence.checkedAt,day(n).toISOString());
    assert.match(result.result.offers[offer].deals[0].evidence.weekdaySourceText,/^Mittwoch /);
    assert.deepEqual(result.requests[1].validators,{});
  }
});

test('malformed provider wait and server retry deadlines pause the host across the next slot',async()=>{
  for(const value of ['invalid','3456000']) {
    const first=await fixture({content:{status:503,headers:{'retry-after':value},body:''}}).run();
    assert.equal(first.homeRow.dailyHostUntil,first.homeRow.retryAt);
    const sibling={...merchant,website:home+'wien'};
    const next=await fixture({ledger:first.result,merchants:[sibling],n:1/24}).run();
    assert.deepEqual(next.urls,[]);
  }
});

test('official city pages use spare slots only, with local proof, date and human review',async()=>{
  const {cityPages}=await import('../scraper/vienna-official-categories.js');
  const {dailyIntake}=await import('../scraper/vienna-daily-intake.js');
  const now=day(1);
  const local={'reviews/vienna-merchant-directory.json':{generatedAt:now.toISOString(),merchants:[]},
    'docs/deal-moderation.json':{blockedUrls:[],hiddenDeals:[]},'docs/instagram-merchant-registry.json':{accounts:[]}};
  const read=(f,other)=>structuredClone(local[f]??other);
  const run=async(ledger=blank(),flag='',at=now)=>{
    const seen=[];
    let claimed;
    const result=await runDiscovery({now:at,read,save:()=>assert.fail(),wait:async()=>{},
      fetchPage:async(url,hops,origin,permit)=>{
        assert.ok(claimed);
        assert.equal(new URL(url).origin,origin);
        assert.equal(permit(url),true);
        assert.equal(permit(url+'?pay=1'),false);
        if(url.endsWith('/robots.txt')) return {url,...allow,...(flag==='robots'?{body:'User-agent: *\nDisallow: /'}:{})};
        const source=cityPages.find(s=>s.url===url);
        seen.push(url);
        return {url,...html('<title>'+ (flag==='wrong'?'Not here':source.name) +'</title>'+
          '<article><h2>Winterkonzert</h2><p>Eintritt frei in 1040 Wien bis 18.12.2026.</p></article>')};
      },daily:{city:true,ledger,checkpoint:async value=>{claimed=value;}}});
    return {result,seen};
  };
  const {result,seen}=await run();
  const take=(daily,when=now,pending=[])=>dailyIntake({daily,now:when,pending,read});
  assert.equal(seen.length,cityPages.length);
  assert.equal(result.report.remaining,0);
  assert.equal(result.report.checked,0);
  assert.equal(result.report.run.notStarted,0);
  assert.equal(result.report.city.successful,cityPages.length);
  const leads=take(result);
  assert.equal(leads.length,cityPages.length);
  assert.ok(leads.every(d=>d.reviewRequired && !d.approvedAt && d.evidence.textSample.includes('Wien')));
  assert.equal((await run(result,'',new Date(+now+3600000))).seen.length,0);
  assert.deepEqual(take(result,new Date(+now+86400001),leads),[]);
  const refreshed=await run(result,'',new Date(+now+86400000));
  assert.equal(refreshed.result.report.city.candidates,cityPages.length);
  assert.equal(refreshed.result.report.run.reviewCandidates,0);
  const {officialInventory}=await import('../scraper/vienna-official-categories.js');
  const grouped=Object.values(officialInventory(result,{sources:[]},now));
  assert.equal(grouped.reduce((n,x)=>n+x.existingPowerPages,0),8);
  assert.equal(grouped.reduce((n,x)=>n+x.parsedLast24h,0),cityPages.length);
  assert.equal(grouped.reduce((n,x)=>n+x.candidates,0),cityPages.length);
  const forged=structuredClone(result);
  for(const row of Object.values(forged.websites)) row.cityCards[0].approvedAt=now.toISOString();
  assert.deepEqual(take(forged),[]);
  const denied=await run(blank(),'robots');
  assert.deepEqual(denied.seen,[]);
  assert.deepEqual(take(denied.result,now,leads),[]);
  assert.equal(take((await run(blank(),'wrong')).result).length,0);
  local['docs/deal-moderation.json'].blockedUrls=[cityPages[0].url];
  assert.equal(take(result).length,cityPages.length-1);
  assert.ok(!(await run()).seen.includes(cityPages[0].url));
});

test('interrupted website pool seals only after workers join and saves no uncommitted parser input',async t=>{
  const {dailyCompletion,recordDailyStart,recoverDailyCompletion}=await import('../scraper/vienna-daily-plan.js');
  const {saveInterruptedDaily}=await import('./vienna-daily.mjs');
  const root=mkdtempSync(join(tmpdir(),'vienna-interruption-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const options={root,key:randomBytes(32).toString('hex')};
  const source='vienna-websites',work=collectorState(source,null,{now:day(0)});
  saveDiscoveryState(source,work.store,options);
  const before=loadDiscoveryState(source,options);
  const merchants=Array.from({length:12},(_,i)=>({...merchant,id:'node/'+(i+10),
    name:'Elfenhaus '+i,website:'https://elfenhaus-'+i+'.example/'}));
  let claim,live,cutoff,starts=0;
  const hooks={checkpoint:data=>{claim=data;live=dailyCompletion(data);},
    start:(task,clock)=>{recordDailyStart(live,task,clock);starts++;},
    record:()=>{throw Error('offline journal issue');},
    interrupted:(reservation,cursor)=>{
      assert.equal(claim,reservation);
      cutoff=cursor;
      saveInterruptedDaily(claim,live,cursor,options);
    }};
  const f=fixture({merchants,hooks});
  await assert.rejects(f.run(),/offline journal issue/);
  assert.equal(cutoff,4);
  assert.equal(starts,cutoff);
  const {completion,...rest}=loadDiscoveryState(source,options);
  assert.deepEqual(rest,before);
  assert.equal(completion.neverStarted.length,claim.reservation.targets.length-cutoff);
  assert.ok(completion.neverStarted.length>0);
  assert.deepEqual(recoverDailyCompletion(claim,completion,day(1)).unconfirmed,claim.unconfirmed.slice(0,cutoff));
});

const mixedBody=pizza+'<article><h2>Zweiter Kaffee gratis</h2><p>Mit jeder Bestellung einer Mehlspeise.</p></article>';
function readMixedPage(work,n,{body=mixedBody,oldParser=false,mutate=()=>{}}={}) {
  const task={url:home,homepageMerchant:merchant}, at=day(n);
  const diagnostics={};
  const valid=extractMerchantOfferCandidates(body,{url:home,merchant,pageKind:'homepage'},at,diagnostics);
  assert.equal(valid.length,2);
  assert.deepEqual(diagnostics,{});
  const capture=dailyPageIntake(work).capture(task,{url:home,...html(body)},at);
  const row={status:'ok',checkedAt:at.toISOString(),lastSuccessfulAt:at.toISOString(),
    policyVersion:2,homepageDeals:oldParser?valid.slice(0,1):valid,
    ...(oldParser && body===mixedBody && {rejected:{conditions:1}})};
  mutate(row,capture,task);
  Object.assign(row,merchantPageObservation(row));
  registerDailyPage(work,task,row,capture);
  work.checkpoint();
}

test('a later parser can stage a second offer on identical HTML without changing the prior draft',t=>{
  const root=mkdtempSync(join(tmpdir(),'vienna-mixed-recheck-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const source='vienna-websites', opts={root,key:randomBytes(32).toString('hex')};
  const load=n=>openCollectorState(source,{...opts,now:day(n)});
  let work=load(0);
  readMixedPage(work,0,{oldParser:true});
  assert.equal(work.outgoing().length,1);
  const prior=structuredClone(work.outgoing()[0]);
  const original=structuredClone(work.pending()[0]);
  assert.equal(work.pending()[1].reason,'verification-required');
  work=load(1);
  prepareDailyIntake(work);
  readMixedPage(work,1);
  assert.equal(work.outgoing().length,2);
  assert.deepEqual(work.outgoing()[0],prior);
  const added=work.outgoing()[1];
  assert.match(added.deal.title,/Kaffee/);
  assert.equal(added.deal.reviewRequired,true);
  assert.equal(added.deal.slackTs,undefined);
  assert.equal(added.deal.approvedAt,undefined);
  assert.equal(added.deal.evidence.checkedAt,day(1).toISOString());
  assert.deepEqual(work.pending()[0].children,original.children);
  assert.equal(added.parent.key,original.key+'#unresolved');
  assert.equal(work.pending()[0].item.observedAt,day(0).toISOString());
  const summary=discoveryProcessingSummary(source,work.store,day(1));
  assert.equal(summary.counts.invalidRecords,0);
  assert.equal(summary.counts.awaitingDelivery,2);
  assert.equal(summary.counts.awaitingChildren,2);
  assert.equal(summary.counts.decided,0);
  assert.equal(summary.balanceStatus,'balanced');
  assert.equal(summary.allTransitionsComplete,false);
  work=load(2);
  readMixedPage(work,2);
  assert.deepEqual(work.outgoing(),[prior,added]);
  assert.equal(work.store.counts.added,0);
  assert.equal(work.store.counts.closed,0);
});

test('the ordinary daily worker preserves an exact delivery and stages only the newly proven offer',async()=>{
  const source='vienna-websites', base=collectorState(source,null,{now:day(0)});
  readMixedPage(base,0,{oldParser:true});
  const saved=structuredClone(base.store), first=saved.outbox.pop();
  const {key,version,firstSeenAt,parent}=first;
  const token=discoveryReceiptKey(key,version);
  const receipt={key,version,firstSeenAt,parent,stage:'review-delivered',at:day(0).toISOString(),
    slackTs:'1000000000.000000',candidateHash:discoveryCandidateHash(first.deal)};
  saved.receipts[token]=structuredClone(receipt);
  const work=collectorState(source,saved,{now:day(1)});
  const {urls,homeRow}=await fixture({n:1,content:html(mixedBody),work}).run();
  assert.deepEqual(urls,[robots,home]);
  assert.equal(homeRow.homepageDeals.length,2);
  work.checkpoint();
  assert.deepEqual(work.store.receipts,{[token]:receipt});
  assert.equal(work.outgoing().length,1);
  assert.match(work.outgoing()[0].deal.title,/Kaffee/);
  assert.notEqual(discoveryCandidateHash(work.outgoing()[0].deal),receipt.candidateHash);
  const summary=discoveryProcessingSummary(source,work.store,day(1));
  assert.equal(summary.counts.invalidRecords,0);
  assert.equal(summary.counts.delivered,1);
  assert.equal(summary.counts.awaitingDelivery,1);
});

test('new text on a mixed page cannot dismiss a photo hold, and a replay does not duplicate drafts',()=>{
  const body=mixedBody+'<aside><img src="/aktion-2.jpg"></aside>';
  let work=collectorState('vienna-websites',null,{now:day(0)});
  readMixedPage(work,0,{body,oldParser:true});
  for(const n of [1,2]) {
    work=collectorState('vienna-websites',work.store,{now:day(n)});
    readMixedPage(work,n,{body});
    assert.equal(work.outgoing().length,2);
    const holds=work.pending().filter(r=>r.reason==='media-or-evidence-missing');
    assert.equal(holds.length,1);
    assert.equal(holds[0].item.deal,undefined);
    assert.equal(work.store.counts.closed,0);
    assert.equal(discoveryProcessingSummary('vienna-websites',work.store,day(n)).counts.invalidRecords,0);
  }
});

test('a mixed page keeps its prior hold on stale, incomplete, unbound, unverified or conflicting evidence',()=>{
  const source='vienna-websites';
  const base=collectorState(source,null,{now:day(0)});
  readMixedPage(base,0,{oldParser:true});
  for (const mutate of [
    (_,c)=>{delete c.receivedAt;}, (_,c)=>{c.receivedAt=day(0).toISOString();},
    (_,c)=>{c.body+='changed';}, (_,c)=>{c.metadata.finalUrl='https://other.invalid/';},
    (_,c)=>{c.metadata.type='application/pdf';}, (_,c)=>{c.metadata.owner='0'.repeat(64);},
    r=>{r.homepageDeals.shift();},r=>{r.homepageDeals.pop();},
    r=>{r.homepageDeals[0].title='Changed';},r=>{r.homepageDeals[1].title='Changed';},
    r=>{r.homepageDeals[1].slackTs='1000000000.000000';},r=>{r.homepageDeals[1].approvedAt=day(1).toISOString();},
    r=>{r.blocked=true;},r=>{r.retryAt=day(2).toISOString();},r=>{r.lastSuccessfulAt=day(0).toISOString();},
    r=>{r.httpStatus=403;},(_,c)=>{c.parent.children[0].version='0'.repeat(64);},
    r=>{r.rejected={conditions:1};},(_,c,t)=>{t.route={kind:'menu'};},
  ]) {
    const work=collectorState(source,structuredClone(base.store),{now:day(1)});
    readMixedPage(work,1,{mutate});
    assert.deepEqual(work.outgoing(),base.outgoing(),String(mutate));
    assert.equal(work.pending()[1].reason,'verification-required',String(mutate));
    assert.equal(work.store.counts.closed,0);
    assert.equal(work.store.counts.added,0);
  }
});

test('a 304 or a changed, missing or parked draft does not advance the old unresolved branch',()=>{
  const source='vienna-websites', base=collectorState(source,null,{now:day(0)});
  readMixedPage(base,0,{oldParser:true});
  const retry=collectorState(source,structuredClone(base.store),{now:day(1)});
  const task={url:home,homepageMerchant:merchant};
  const observation=dailyPageIntake(retry).capture(task,{url:home,...notModified},day(1));
  registerDailyPage(retry,task,{status:'ok',dailyCache:{html:base.pending()[0].item.html}},observation);
  assert.deepEqual(retry.pending(),base.pending());
  assert.deepEqual(retry.outgoing(),base.outgoing());
  for (const change of [
    w=>{w.outgoing()[0].deal.title+=' changed';},
    w=>{w.outgoing()[0].parent.version='0'.repeat(64);},
    w=>{w.pending()[1].item.pageVersion='0'.repeat(64);},
    w=>{w.park(w.outgoing()[0],'conflicting-offer');},
  ]) {
    const work=collectorState(source,structuredClone(base.store),{now:day(1)});
    change(work);
    const prior=structuredClone(work.outgoing());
    readMixedPage(work,1);
    assert.deepEqual(work.outgoing(),prior,String(change));
    assert.equal(work.pending()[1].reason,'verification-required');
    assert.equal(work.store.counts.added,0);
  }
});

test('all earlier and newly recovered offers need their own receipts before a mixed page can finish',()=>{
  const source='vienna-websites';
  let work=collectorState(source,null,{now:day(0)});
  readMixedPage(work,0,{oldParser:true});
  work=collectorState(source,work.store,{now:day(1)});
  readMixedPage(work,1);
  assert.equal(work.outgoing().length,2);
  for(const n of [2,3]) {
    const saved=structuredClone(work.store);
    const {key,version,firstSeenAt,parent,deal}=saved.outbox.pop();
    saved.receipts[discoveryReceiptKey(key,version)]={key,version,firstSeenAt,parent,stage:'review-delivered',
      at:day(n).toISOString(),slackTs:'100000000'+n+'.000000',candidateHash:discoveryCandidateHash(deal)};
    work=collectorState(source,saved,{now:day(n)});
    work.checkpoint();
    const report=discoveryProcessingSummary(source,work.store,day(n));
    assert.equal(report.counts.invalidRecords,0);
    assert.equal(report.counts.awaitingDelivery,3-n);
    assert.equal(report.counts.delivered,n-1);
    assert.equal(report.allTransitionsComplete,n===3);
    assert.equal(report.balanceStatus,'balanced');
  }
});

test('website failures use fixed categories, never raw page text or labels from other sources',()=>{
  const codes=['access-paused','policy-deferred','transient-source-error','source-unavailable','page-unavailable'];
  for(const source of ['vienna-websites','meta-instagram']) {
    const rows=[...codes,'source-unavailable: private-hostname','__proto__'].map((reason,i)=>({
      reason,firstSeenAt:day(0).toISOString(),key:'page:'+i,version:discoveryContentHash(i)}));
    const result=discoveryProcessingSummary(source,{source,updatedAt:day(0).toISOString(),queue:rows},day(1));
    assert.deepEqual(result.openReasons,source==='vienna-websites'
      ? {...Object.fromEntries(codes.map(k=>[k,1])),unclassified:2}
      : {'page-unavailable':1,unclassified:6});
    assert.equal(result.counts.openOperational,7);
    assert.doesNotMatch(JSON.stringify(result),/private-hostname|__proto__/);
  }
});

test('district report counts verified reads rather than reservations, and uses the existing HTTP slots',async()=>{
  const merchants=Array.from({length:24},(_,i)=>({...merchant,id:'node/'+(i+1),postcode:String(1010+10*(i%23)),
    sourceUrl:'https://www.openstreetmap.org/node/'+(i+1),website:'https://wien-'+i+'.example/'}));
  const deals=Array.from({length:22},(_,i)=>({id:'deal-'+i,postalCode:String(1010+i*10),title:'1+1 Pizza',type:'bogo'}));
  const files={'docs/deals.json':{deals},'docs/deal-map-locations.json':{locations:[]}};
  const {result,claims,requests}=await fixture({merchants,files}).run();
  assert.equal(claims[0].report.districtWebsites.covered,0);
  assert.equal(result.report.districtWebsites.covered,23);
  assert.deepEqual(result.report.districtWebsites.missing,[]);
  assert.equal(result.report.districtWebsites.rows[22].activeDeals,0);
  assert.equal(result.report.districtWebsites.rows[0].activeDeals,1);
  assert.equal(result.report.run.attempted,24);
  assert.equal(requests.length,48);
});

test('two failed districts get different eligible hosts in the next normal slice, no immediate retry or API',async()=>{
  const merchants=Array.from({length:552},(_,i)=>({...merchant,id:'node/'+(i+1),postcode:String(1010+10*(i%23)),
    sourceUrl:'https://www.openstreetmap.org/node/'+(i+1),website:'https://bezirk-'+(1+i%23)+'-'+i+'.example/'}));
  const content=url=>url.startsWith('https://bezirk-11-') ? {...html(),status:403} :
    url.startsWith('https://bezirk-22-') ? {...html(),status:503} : html();
  const first=await fixture({merchants,n:-23/24,content}).run();
  const report=first.result.report.districtWebsites;
  assert.equal(first.requests.length,46);
  assert.equal(report.covered,21);
  assert.deepEqual(report.missing,[11,22]);
  assert.equal(report.rows[10].blocked,1);
  assert.equal(report.rows[21].failed,1);
  assert.equal(report.rows[0].sitesWithoutCandidates,1);
  assert.doesNotMatch(JSON.stringify(report),/https:|example/);
  const next=await fixture({merchants,n:-22/24,ledger:first.result}).run();
  assert.equal(next.requests.length,46);
  assert.equal(next.claims[0].report.districtWebsites.covered,21);
  assert.equal(next.result.report.districtWebsites.covered,23);
  assert.equal(next.result.report.districtWebsites.rows[10].blocked,1);
  assert.equal(next.result.report.districtWebsites.rows[21].failed,1);
  assert.ok(next.urls.every(url=>!first.urls.includes(url)));
});

test('empty HTML, an HTTP 200 challenge and a 304 do not prove the district was scanned',async()=>{
  for(const [body,kind] of [['<title>Just a moment...</title><p>Please wait</p>','blocked'],
    ['<script>console.log("app")</script><div id="app"></div>','incomplete']]) {
    const {result}=await fixture({content:html(body)}).run();
    const report=result.report.districtWebsites;
    assert.equal(report.covered,0);
    assert.equal(report.rows[1][kind],1);
    assert.equal(report.rows[1].sitesWithoutCandidates,0);
  }
  const first=await fixture().run();
  const next=await fixture({ledger:first.result,n:1,content:notModified}).run();
  assert.equal(first.result.report.districtWebsites.covered,1);
  assert.equal(next.result.report.districtWebsites.covered,0);
  assert.equal(next.result.report.districtWebsites.rows[1].incomplete,1);
});
