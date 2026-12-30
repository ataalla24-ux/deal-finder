import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {randomBytes} from 'node:crypto';
import {coverageSnapshot} from './vienna-coverage-snapshot.mjs';
import {generatedRegistry} from './firecrawl-registry-snapshot.mjs';
import {discoverySourceChanged,firecrawlRegistryChange,instagramRemoteSourceChanged,publishDiscoveryCheckpoint} from './discovery-work-publish.mjs';
import {loadDiscoveryState,saveDiscoveryState} from '../scraper/discovery-work-state.js';

const registry='reviews/vienna-coverage-registry.json', report='docs/vienna-coverage-report.json';
const daily='source-state/vienna-daily.json', directory='reviews/vienna-merchant-directory.json';
const subject='Refresh Vienna merchant discovery';
const now='2026-12-28T19:11:00.749Z', checked='2026-12-28T18:35:12.000Z';
const url='https://wiener-kaffee.example/';

function fixture(t) {
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'firecrawl-registry-'));
  const env={GIT_CONFIG_GLOBAL:os.devNull,GIT_CONFIG_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:'file',
    GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_TERMINAL_PROMPT:'0'};
  const previous=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));
  Object.assign(process.env,env);
  t.after(()=>{
    for(const [key,value] of Object.entries(previous)) {
      if(value===undefined) delete process.env[key]; else process.env[key]=value;
    }
    fs.rmSync(tmp,{recursive:true,force:true});
  });
  const git=(cwd,...args)=>execFileSync('git',['-c','user.name=Offline','-c','user.email=test@example.invalid',
    '-c','gc.auto=0',...args],{cwd,encoding:'utf8',timeout:15000,env:{...env,PATH:process.env.PATH,HOME:tmp}}).trim();
  const writer=path.join(tmp,'writer'),root=path.join(tmp,'worker');
  const at=(...args)=>git(writer,...args);
  const write=(file,value)=>{
    const dest=path.join(writer,file);
    fs.mkdirSync(path.dirname(dest),{recursive:true});
    fs.writeFileSync(dest,JSON.stringify(value)+'\n');
  };
  const read=file=>JSON.parse(fs.readFileSync(path.join(writer,file),'utf8'));
  const commit=(label=subject)=>{
    at('add','--all');
    at('commit','-qm',label);
    return at('rev-parse','HEAD');
  };
  const build=(time=now)=>{
    const snapshot=coverageSnapshot(read,new Date(time));
    write(registry,snapshot.registry);
    write(report,{...snapshot.report,venueSearch:{localChecks:1}});
    return snapshot;
  };
  git(tmp,'init','-q','--initial-branch=main',writer);
  fs.writeFileSync(path.join(writer,'.gitignore'),'.discovery-work-local/\n');
  for(const name of ['reviews/map-geocode-cache.json','reviews/vienna-merchant-offer-state.json',
    'docs/instagram-merchant-registry.json','docs/instagram-graph-post-evidence.json',
    'docs/meta-instagram-scan-state.json','docs/tiktok-scanner-report.json']) write(name,{});
  write('reviews/map-location-catalog.json',{locations:[]});
  write(directory,{generatedAt:checked,merchants:[{id:'node/11',name:'Kaffeehaus',kind:'cafe',
    website:url,address:'Wiener Straße 1, 1110 Wien',observedAt:checked}]});
  write('reviews/vienna-merchant-website-state.json',{});
  write(daily,{version:1,websites:{[url]:{status:'ok',checkedAt:checked}},offers:{}});
  build('2026-12-28T18:40:00.000Z');
  const base=commit('Preflight base');
  // A separate checkout sees the writer's objects while HEAD stays fixed.
  git(tmp,'clone','-q','--shared',writer,root);
  return {tmp,writer,root,git,at,write,read,build,commit,base,
    check:head=>generatedRegistry({root,base,head}),reset:()=>at('switch','--detach','-q',base)};
}

test('replay the exact registry and daily evidence only for the five Firecrawl sources',t=>{
  const f=fixture(t);
  const first=f.build();
  assert.equal(first.registry.branches[0].postcode,'1110');
  assert.equal(first.inputs.websiteState[url].checkedAt,checked);
  assert.equal(first.report.totals.directoryBranches,1);
  assert.equal(first.registry.sources[0].lastSuccessfulAt,checked);
  f.commit();
  f.write('source-state/unrelated-receipt.json',{version:1});
  f.commit('Checkpoint unrelated source');
  f.build('2026-12-28T19:14:00.000Z');
  const head=f.commit();
  assert.equal(f.check(head),true);
  assert.equal(discoverySourceChanged(registry+'\0'),true,'ordinary local preflight stays strict');
  const scope=(source,inputs=[registry])=>firecrawlRegistryChange(source,inputs,f.root,f.base,head);
  for(const source of ['firecrawl2','gastro2','food3','firecrawl4','firecrawl5']) assert.equal(scope(source),true,source);
  for(const source of ['firecrawl3','meta-instagram','vienna-websites','vienna-merchants','tiktok-browser','power'])
    assert.equal(scope(source),false,source);
  assert.equal(scope('firecrawl2',[registry,'reviews/new-policy.json']),false);
  assert.equal(scope('firecrawl2',[report]),false);
  assert.equal(scope('firecrawl2',[]),false);
  assert.equal(f.git(f.root,'rev-parse','HEAD'),f.base);
});

test('only the saved-media worker can replay the previous Instagram inputs of a concurrent Vienna update',t=>{
  const f=fixture(t);
  const scope={GITHUB_ACTIONS:'true',GITHUB_REPOSITORY:'ataalla24-ux/deal-finder',GITHUB_REF:'refs/heads/main',
    GITHUB_WORKFLOW:'Instagram Media Review',GITHUB_JOB:'review'};
  const previous=Object.entries(scope).map(([k])=>[k,process.env[k]]);
  t.after(()=>{for(const [k,v] of previous){if(v===undefined)delete process.env[k];else process.env[k]=v;}});
  const blocked=(head,extra={})=>{
    Object.assign(process.env,scope,extra);
    return instagramRemoteSourceChanged(f.at('diff','--name-only',f.base,head).split('\n'),f.root,f.base,head);
  };
  const instagram='docs/instagram-merchant-registry.json';
  f.write(instagram,{generatedAt:checked});
  f.commit('Central deal dispatch 2026-12-28T18:50Z');
  const saved=f.build();
  f.at('restore','--',registry,report);
  f.write(instagram,{generatedAt:'2026-12-28T19:00:00.000Z'});
  f.commit('Central deal dispatch 2026-12-28T19:00Z');
  f.write(registry,saved.registry);f.write(report,saved.report);
  const head=f.commit();
  assert.equal(f.check(head),false);
  assert.equal(blocked(head),false);
  assert.equal(f.check(head),false,'the media proof is not a Firecrawl proof');
  for(const delta of [{GITHUB_REF:'refs/heads/other'},{GITHUB_WORKFLOW:'Meta Instagram Deal Discovery'},
    {GITHUB_JOB:'other'},{GITHUB_WORKFLOW:'Central Deal Dispatch'},{GITHUB_REPOSITORY:'other/repo'}])
    assert.equal(blocked(head,delta),true);
  f.write(registry,{...saved.registry,branches:[]});f.write(report,{...saved.report,changed:true});
  assert.equal(blocked(f.commit()),true);
  f.write('scraper/other.js','changed');
  assert.equal(blocked(f.commit('Different producer')),true);
});

test('reject forged output, input drift, mismatched clocks and a bad intermediate revision',t=>{
  const f=fixture(t);
  const cases=[
    ['edited branch',()=>{const r=f.read(registry);r.branches[0].postcode='1220';f.write(registry,r);}],
    ['different report',()=>{const r=f.read(report);r.totals.directoryBranches++;f.write(report,r);}],
    ['wrong clock',()=>f.write(report,{...f.read(report),generatedAt:'2026-12-28T19:12:00.749Z'})],
    ['drift after build',()=>{const r=f.read(directory);r.merchants[0].name='Changed';f.write(directory,r);}],
    ['absent report',()=>f.at('restore','--',report)],
    ['unrelated output',()=>f.write('docs/deals.json',{deals:[]})],
    ['executable registry',()=>fs.chmodSync(path.join(f.writer,registry),0o755)],
    ['noncanonical bytes',()=>fs.appendFileSync(path.join(f.writer,registry),' ')],
  ];
  for(const [label,edit] of cases) {
    f.reset();
    f.build();
    edit();
    assert.equal(f.check(f.commit()),false,label);
  }
  f.reset();
  f.build();
  assert.equal(f.check(f.commit('Unverified writer')),false);
  f.build('2026-12-28T19:14:00.000Z');
  assert.equal(f.check(f.commit()),false,'a later valid refresh must not hide a prior bad one');
});

test('missing or non-regular inputs and changes to code, policy or moderation fail closed',t=>{
  const f=fixture(t);
  for(const name of ['scripts/collector.mjs','reviews/new-policy.json','docs/deal-moderation.json','docs/instagram-watchlist.json']) {
    f.reset();f.write(name,{changed:true});f.commit('Other owner');
    f.build();assert.equal(f.check(f.commit()),false,name);
  }
  for(const scenario of ['missing','malformed','link']) {
    f.reset();
    const snapshot=f.build();
    f.at('restore','--',registry,report);
    const file=path.join(f.writer,daily);
    if(scenario==='malformed') f.write(daily,{version:0});
    else {
      fs.unlinkSync(file);
      if(scenario==='link') fs.symlinkSync('../reviews/vienna-merchant-directory.json',file);
    }
    f.commit('Prior daily state');
    f.write(registry,snapshot.registry);f.write(report,snapshot.report);
    assert.equal(f.check(f.commit()),false,scenario);
  }
});

test('no merge, unrelated history, non-immutable ref or stale checkout can supply the proof',t=>{
  const f=fixture(t);
  f.at('switch','-q','-c','merchant');
  f.build();const valid=f.commit();
  assert.equal(f.check(valid),true);
  f.at('switch','-q','main');
  f.write('docs/side.json',{});const side=f.commit('Other writer');
  f.at('merge','-q','--no-ff','merchant','-m','Merge');
  assert.equal(f.check(f.at('rev-parse','HEAD')),false);
  for(const head of [f.base,side,'origin/main','a'.repeat(40)])assert.equal(f.check(head),false);
  f.git(f.root,'switch','-q','--detach',side);
  assert.equal(f.check(valid),false,'cached proof still requires the checkout to match');
  assert.equal(generatedRegistry({root:f.root,base:side,head:valid}),false,'the base must be an ancestor');
});

test('shallow Firecrawl writer preserves the concurrent merchant update, with real encrypted readback',t=>{
  const f=fixture(t), origin=path.join(f.tmp,'origin.git'),root=path.join(f.tmp,'collector');
  f.git(f.tmp,'clone','-q','--bare',f.writer,origin);
  f.git(f.tmp,'clone','-q','--depth=1',pathToFileURL(origin).href,root);
  const key=randomBytes(32).toString('hex'), opts={root,key,allowPublish:true,force:true};
  const source='firecrawl2';
  const save=name=>saveDiscoveryState(name,{version:1,source:name,queue:[],outbox:[],decisions:{},receipts:{},
    activeAgentJob:'offline-hidden-id',activeAgentInput:{jobId:'offline-hidden-id',target:{url},at:now}},opts);
  save(source);
  const expected=loadDiscoveryState(source,opts);
  f.build();const head=f.commit();
  f.at('push','-q',origin,'HEAD:main');
  save('power');
  assert.throws(()=>publishDiscoveryCheckpoint('power',opts),/changed-discovery-source/);
  assert.equal(f.git(origin,'rev-parse','main'),head);
  const result=publishDiscoveryCheckpoint(source,opts);
  assert.equal(result.head,f.git(origin,'rev-parse','main'));
  assert.equal(f.git(origin,'rev-parse','main^'),head);
  for(const file of [registry,report])assert.equal(f.git(origin,'rev-parse','main:'+file),f.at('rev-parse',head+':'+file));
  assert.equal(f.git(root,'rev-parse','HEAD'),f.base);
  const readback=path.join(f.tmp,'readback');
  f.git(f.tmp,'clone','-q',origin,readback);
  assert.deepEqual(loadDiscoveryState(source,{root:readback,key}),expected);
  assert.equal(loadDiscoveryState('power',{root:readback,key}),null);
  fs.appendFileSync(path.join(root,registry),' ');
  assert.throws(()=>publishDiscoveryCheckpoint(source,opts),/uncommitted-discovery-source/);
  assert.equal(f.git(origin,'rev-parse','main'),result.head);
});
