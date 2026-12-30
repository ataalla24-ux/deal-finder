import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomBytes} from 'node:crypto';
import {execFileSync,spawnSync} from 'node:child_process';
import {loadDiscoveryState,saveDiscoveryState,discoveryReceiptKey} from '../scraper/discovery-work-state.js';
import {acknowledgeDiscoveryOutbox,createDiscoveryLookup} from '../scraper/discovery-work-handoff.js';

const source='power', name='Power Pending Recovery', workflow='.github/workflows/power-pending-recovery.yml';
const pages='.github/workflows/pages-publication.yml', script='scripts/prepare-pages-publication.mjs';
// The two inserted lines of 8ba04ff. The publication module must not execute.
const yaml="name: pages-build-deployment\non:\n  workflow_run:\n    workflows:\n      - 'Power Scraper'\n    branches: [main]\n";
const writers='export const PAGES_WRITER_IDENTITIES = [\n  {"name": "Power Scraper", "path": ".github/workflows/power-scraper.yml", "workflowId": 262554955},\n];\nthrow Error("do not load Pages");\n';
const registered={
  [pages]:yaml.replace("      - 'Power Scraper'","      - 'Power Pending Recovery'\n      - 'Power Scraper'"),
  [script]:writers.replace('  {"name": "Power Scraper"', '  {"name": "Power Pending Recovery", "path": ".github/workflows/power-pending-recovery.yml", "workflowId": 473672526},\n  {"name": "Power Scraper"'),
};
const deal={id:'power-1',brand:'Bakery',title:'Kaffee',url:'https://example.test/coffee'};
const draft={key:'coffee',version:'a'.repeat(64),firstSeenAt:'2026-12-29T22:42:20.887Z',deal,
  parent:{key:'menu',version:'b'.repeat(64)}};
const initial={version:1,source,queue:[],outbox:[draft],receipts:{}};
const token=discoveryReceiptKey(draft.key,draft.version);
const at='2026-12-30T00:00:49.702Z', sent='2026-12-30T00:00:49.000Z';
const slackTs='1798588849.601279', slackThreadTs='1798588849.069749';
const card={...deal,slackTs,slackThreadTs,pipelineLifecycle:{stage:'slack-sent',slackSentAt:sent}};
const feedback={...deal,dealId:deal.id,slackTs,slackThreadTs,slackSentAt:sent};
const write=(dir,file,value)=>{
  fs.mkdirSync(path.dirname(path.join(dir,file)),{recursive:true});
  fs.writeFileSync(path.join(dir,file),typeof value==='string'?value:JSON.stringify(value)+'\n');
};

function fixture(t) {
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'central-pages-'));
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
  const root=path.join(temp,'central'), other=path.join(temp,'other'), remote=path.join(temp,'main.git');
  const key=randomBytes(32).toString('hex');
  const env={PATH:process.env.PATH,HOME:temp,TMPDIR:temp,GIT_ALLOW_PROTOCOL:'file',GIT_TERMINAL_PROMPT:'0',
    GIT_AUTHOR_NAME:'Offline',GIT_AUTHOR_EMAIL:'local@test.invalid',GIT_COMMITTER_NAME:'Offline',
    GIT_COMMITTER_EMAIL:'local@test.invalid',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:os.devNull,
    GITHUB_ACTIONS:'true',GITHUB_REPOSITORY:'ataalla24-ux/deal-finder',GITHUB_REF:'refs/heads/main',
    GITHUB_WORKFLOW:'Central Deal Dispatch',GITHUB_JOB:'dispatch-deals',COMMUNITY_ONLY_DISPATCH:'false',
    GITHUB_WORKFLOW_REF:'ataalla24-ux/deal-finder/.github/workflows/daily-digest.yml@refs/heads/main',
    GITHUB_RUN_ID:'52640956617',GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:'1'.repeat(40),
    GITHUB_EVENT_NAME:'workflow_run',GITHUB_EVENT_PATH:path.join(temp,'event.json'),
    DISCOVERY_STATE_DURABLE:'1',DISCOVERY_STATE_KEY:key};
  const repository={full_name:env.GITHUB_REPOSITORY};
  write(temp,'event.json',{action:'completed',repository,workflow_run:{name,path:workflow,workflow_id:473672526,
    head_repository:repository,head_branch:'main',head_sha:env.GITHUB_SHA,id:52640793433,conclusion:'success'}});
  const git=(cwd,...args)=>execFileSync('git',args,{cwd,env,stdio:'pipe',encoding:'utf8'}).trim();
  const head=()=>git(remote,'rev-parse','main');
  function advance(files,subject='Offline fixture') {
    for(const [file,value] of Object.entries(files))write(other,file,value);
    git(other,'add','.');git(other,'commit','-m',subject);git(other,'push','origin','main');
    return head();
  }
  git(temp,'init','--initial-branch=main','--bare',remote);
  git(temp,'init','--initial-branch=main',other);
  git(other,'remote','add','origin',remote);
  for(const file of ['scripts/discovery-work-publish.mjs','scripts/workflow-preflight-source.mjs',
    'scripts/instagram-rotation-snapshot.mjs','scraper/discovery-work-state.js','scraper/discovery-work-handoff.js'])
    write(other,file,fs.readFileSync(path.join(import.meta.dirname,'..',file),'utf8'));
  saveDiscoveryState(source,initial,{root:other,key});
  saveDiscoveryState('idle',{version:1,source:'idle',queue:[],outbox:[],receipts:{}},{root:other,key});
  const checkout=advance({'package.json':{type:'module'},'.gitignore':'.discovery-work-local/\n',
    [pages]:yaml,[script]:writers,[workflow]:'name: '+name+'\non: workflow_dispatch\n',
    '.github/workflows/daily-digest.yml':'name: "Central Deal Dispatch"\n',
    'docs/deals-pending-power.json':{deals:[deal]},'docs/deals-pending-all.json':{deals:[]},
    'docs/deal-review-feedback.json':{events:[]},'docs/deal-validity-report.json':{}});
  git(temp,'clone','--depth=1','file://'+remote,root);
  const proof={repository:env.GITHUB_REPOSITORY,checkoutSha:checkout,headSha:env.GITHUB_SHA,runId:env.GITHUB_RUN_ID,
    runAttempt:'1',event:'workflow_run',triggeringRun:{runId:'52640793433',name,headSha:env.GITHUB_SHA}};
  write(root,'docs/deals-pending-all.json',{deals:[card]});
  write(root,'docs/deal-review-feedback.json',{events:[feedback]});
  write(root,'docs/deal-validity-report.json',{runProvenance:proof,allowed:[{...deal,reasons:[]}]});
  const options={root,key};
  const ack=acknowledgeDiscoveryOutbox(deal,{...options,stage:'slack-delivered',slackTs,now:at,
    lookup:createDiscoveryLookup(options)});
  assert.equal(ack.acknowledged,1);
  const local=loadDiscoveryState(source,options);
  const run=(overrides={},extra=[])=>{
    const result=spawnSync(process.execPath,['scripts/discovery-work-publish.mjs','--force',...extra],
      {cwd:root,env:{...env,...overrides},encoding:'utf8',timeout:30000});
    assert.ok([0,1].includes(result.status),result.stderr);
    return JSON.parse(result.stdout);
  };
  const refuse=(overrides,extra)=>{
    const prior=head(), result=run(overrides,extra);
    assert.ok(result.results.find(row=>row.source===source)?.pending,JSON.stringify(result));
    assert.equal(head(),prior);
    assert.equal(fs.existsSync(path.join(root,'.discovery-work-local/power.json')),false);
  };
  return {other,root,temp,remote,key,advance,head,git,options,local,run,refuse};
}

test('Central publishes an exact delivery across the paired Pages insertion and keeps a concurrent queue',t=>{
  const f=fixture(t);
  const queue=[{key:'online',version:'c'.repeat(64)}];
  saveDiscoveryState(source,{...initial,queue},{root:f.other,key:f.key});
  const parent=f.advance(registered), result=f.run();
  assert.equal(result.failures,0,JSON.stringify(result));
  assert.deepEqual(result.results.find(row=>row.source==='idle'),{source:'idle',published:false,reason:'unchanged'});
  assert.equal(fs.existsSync(path.join(f.root,'.discovery-work-local/idle.json')),false);
  assert.equal(f.git(f.remote,'rev-parse','main^'),parent);
  assert.ok(f.git(f.remote,'diff','--name-only',parent,'main').split('\n')
    .every(file=>file.startsWith('source-state/discovery-work/power/')));
  f.git(f.temp,'clone',f.remote,'checked');
  assert.deepEqual(loadDiscoveryState(source,{root:path.join(f.temp,'checked'),key:f.key}),{...f.local,queue});
});

test('a concurrent Vienna directory publication permits only unchanged states or independently proven Slack receipts',t=>{
  const f=fixture(t);
  const registry='reviews/vienna-coverage-registry.json',report='docs/vienna-coverage-report.json';
  const parent=f.advance({[registry]:{schemaVersion:1},[report]:{schemaVersion:1}},'Refresh Vienna merchant discovery');
  f.refuse({GITHUB_WORKFLOW:'Instagram Media Review'});
  f.refuse({},[source]);
  write(f.root,'docs/deal-review-feedback.json',{events:[]});
  f.refuse();
  write(f.root,'docs/deal-review-feedback.json',{events:[feedback]});
  saveDiscoveryState(source,{...f.local,queue:[{key:'producer'}]},f.options);
  f.refuse();
  saveDiscoveryState(source,f.local,f.options);
  const result=f.run();
  assert.equal(result.failures,0,JSON.stringify(result));
  assert.equal(result.results.find(row=>row.source==='idle').reason,'unchanged');
  assert.equal(f.git(f.remote,'rev-parse','main^'),parent);
  assert.equal(f.git(f.remote,'rev-parse','main:'+registry),f.git(f.remote,'rev-parse',parent+':'+registry));
  f.git(f.temp,'clone',f.remote,'checked');
  assert.deepEqual(loadDiscoveryState(source,{root:path.join(f.temp,'checked'),key:f.key}),f.local);
});

test('a lone registry edit, a different writer or a simultaneous policy change stays blocked',t=>{
  const registry='reviews/vienna-coverage-registry.json',report='docs/vienna-coverage-report.json';
  const publication={[registry]:{},[report]:{}};
  for(const [changes,label] of [[{[registry]:{}},'Refresh Vienna merchant discovery'],
      [publication,'Manual edit'],[{...publication,'docs/instagram-watchlist.json':{}},'Refresh Vienna merchant discovery'],
      [{...publication,'scraper/changed.js':'throw Error()'},'Refresh Vienna merchant discovery']]) {
    const f=fixture(t);
    f.advance(changes,label);
    f.refuse();
  }
});

test('wrong Central scope, misleading delivery evidence or a producer delta never advance a checkpoint',t=>{
  const f=fixture(t);
  f.advance(registered);
  for(const override of [{GITHUB_WORKFLOW:'Other'},{GITHUB_WORKFLOW_REF:'other'},{GITHUB_JOB:'other'},
    {GITHUB_REF:'refs/heads/test'},{GITHUB_RUN_ID:'123'},{COMMUNITY_ONLY_DISPATCH:'true'}]) f.refuse(override);
  f.refuse({},[source]);
  write(f.root,'docs/deal-review-feedback.json',{events:[]});
  f.refuse();
  write(f.root,'docs/deal-review-feedback.json',{events:[feedback]});
  for(const extra of [{price:'8.00'},{pendingDealImage:{slackMessageTs:slackTs,sentAt:sent}}]) {
    write(f.root,'docs/deals-pending-all.json',{deals:[{...card,...extra}]});
    f.refuse();
  }
  write(f.root,'docs/deals-pending-all.json',{deals:[card]});
  for(const delta of [{reusedFrom:'previous'},{slackTs:'1798588850.000000'},{candidateHash:'e'.repeat(64)},
    {stage:'review-delivered'},{firstSeenAt:sent}]) {
    saveDiscoveryState(source,{...f.local,receipts:{[token]:{...f.local.receipts[token],...delta}}},f.options);
    f.refuse();
  }
  saveDiscoveryState(source,{...f.local,queue:[{key:'producer'}]},f.options);
  f.refuse();
  saveDiscoveryState(source,f.local,f.options);
  const parent=f.head();
  assert.equal(f.run().failures,0);
  assert.equal(f.git(f.remote,'rev-parse','main^'),parent);
});

test('Pages registration must match the GitHub identity, current workflow and both literal lists exactly',t=>{
  const f=fixture(t);
  f.advance({[pages]:registered[pages]});
  f.refuse();
  for(const scriptText of [registered[script].replace('473672526','473672527'),
    registered[script].replace('power-pending-recovery.yml','other.yml'),
    registered[script].replace('Power Pending Recovery','Other'),registered[script]+'process.exit(1);\n']) {
    f.advance({[script]:scriptText});
    f.refuse();
  }
  f.advance({...registered,[workflow]:'name: '+name+'\non: push\n'});
  f.refuse();
  f.advance({[workflow]:'name: '+name+'\non: workflow_dispatch\n','scraper/slack-notify.js':'throw Error("changed producer");'});
  f.refuse();
});

test('an advanced remote draft cannot be acknowledged by its old receipt',t=>{
  const f=fixture(t);
  saveDiscoveryState(source,{...initial,outbox:[{...draft,deal:{...deal,title:'Other'}}]},{root:f.other,key:f.key});
  f.advance(registered);
  f.refuse();
});
