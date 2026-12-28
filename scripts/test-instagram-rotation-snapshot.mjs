import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {rotationPath, updateRecommendations} from './feed-rotation.mjs';
import {stampDealsFeedFile} from './deals-feed-contract.mjs';
import {isGeneratedInstagramRotation} from './instagram-rotation-snapshot.mjs';
import {discoverySourceChanged, instagramRemoteSourceChanged} from './discovery-work-publish.mjs';

const feed = 'docs/deals.json';
const at = '2026-12-22T18:31:08.504Z';
const offer = id => ({id, brand:'Pizzeria '+id, title:'1+1 Pizza gratis', description:'Mitnahme in Wien.',
  category:'essen', type:'bogo', dateConfidence:'high', expiryKind:'end', validUntil:'2027-12-31',
  pipelineLifecycle:{manualDecision:'approved'}});

function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'instagram-rotation-'));
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  const root = path.join(tmp,'writer');
  const git = (cwd,...args) => execFileSync('git',['-c','user.name=Offline','-c','user.email=test@example.invalid',...args],{
    cwd,encoding:'utf8',env:{PATH:process.env.PATH,HOME:tmp,GIT_CONFIG_GLOBAL:os.devNull,GIT_CONFIG_NOSYSTEM:'1',
      GIT_ALLOW_PROTOCOL:'file',GIT_TERMINAL_PROMPT:'0'},
  }).trim();
  const write = (file,value) => {
    fs.mkdirSync(path.dirname(path.join(root,file)),{recursive:true});
    fs.writeFileSync(path.join(root,file),JSON.stringify(value,null,2)+'\n');
  };
  const read = file => JSON.parse(fs.readFileSync(path.join(root,file),'utf8'));
  const commit = () => {
    git(root,'add','.');
    git(root,'commit','-qm','Offline snapshot');
    return git(root,'rev-parse','HEAD');
  };
  const stamp = (nowIso=at) => stampDealsFeedFile(path.join(root,feed),{nowIso,redemptionManifest:null});
  const rotate = (date=at) => {
    updateRecommendations({root,now:new Date(date)});
    stamp(date);
  };
  git(tmp,'init','-q','--initial-branch=main','writer');
  write(rotationPath,{version:1,day:'2026-12-21',picks:[],recent:[]});
  write('docs/deal-of-the-day.json',{});
  write('docs/deal-of-the-week.json',{});
  write(feed,{deals:Array.from('abcdefghij',offer)});
  stamp('2026-12-21T18:00:00.000Z');
  const base = commit();
  return {root,base,read,write,commit,rotate,stamp,git,tmp,check:head=>isGeneratedInstagramRotation({root,base,head})};
}

test('Meta can replay successive rotations from a shallow checkout with other checkpoint commits', t => {
  const f = fixture(t), local = path.join(f.tmp,'local');
  f.git(f.tmp,'clone','-q','--depth=1',pathToFileURL(f.root).href,local);
  f.rotate(); const first = f.commit();
  f.write('source-state/checkpoint.json',{v:1}); f.commit();
  f.rotate('2026-12-23T09:00:00.000Z'); f.commit();
  f.write('source-state/checkpoint.json',{v:2}); const head = f.commit();
  f.git(local,'fetch','-q','origin','main');
  const changes = new Set(f.git(local,'diff','--name-only',f.base,head,'--').split('\n'));
  assert.equal(f.check(first),true);
  assert.equal(instagramRemoteSourceChanged(changes,local,f.base,head),false);
  assert.equal(discoverySourceChanged([...changes].join('\0')),true);
  assert.equal(discoverySourceChanged(rotationPath+'\0'),true);
  assert.equal(f.git(local,'status','--porcelain'),'');
  assert.equal(f.git(local,'rev-parse','HEAD'),f.base);
});

test('source, policy and moderation changes cannot ride along with a real rotation', t => {
  const f = fixture(t);
  for (const file of ['scripts/feed-rotation.mjs','reviews/new-policy.json','docs/deal-moderation.json','docs/instagram-watchlist.json']) {
    f.rotate(); f.write(file,{changed:true});
    assert.equal(f.check(f.commit()),false,file);
    f.git(f.root,'switch','-q','--detach',f.base);
  }
});

test('neither a plausible extra history row nor another valid-looking pick is reproducible', t => {
  const f = fixture(t);
  f.rotate();
  const state = f.read(rotationPath), bundle = f.read(feed);
  f.write(rotationPath,{...state,recent:[...state.recent,{day:state.day,id:'other',merchant:'other',first:false}]});
  assert.equal(f.check(f.commit()),false);
  f.git(f.root,'switch','-q','--detach',f.base);
  const pick = state.picks.at(-1), replacement = bundle.deals.at(-1);
  const old = bundle.deals.find(d=>d.id===pick.id);
  delete old.pinnedRank; delete old.feedRotationRank;
  replacement.feedRotationRank = replacement.pinnedRank = pick.rank;
  state.recent.at(-1).id = pick.id = replacement.id;
  state.recent.at(-1).merchant = pick.merchant = 'pizzeria'+replacement.id;
  f.write(rotationPath,state); f.write(feed,bundle); f.stamp();
  assert.equal(f.check(f.commit()),false);
});

test('changed pins, invalid feed versions and non-regular or incomplete rotation snapshots fail closed', t => {
  const f = fixture(t);
  f.rotate(); const first = f.commit();
  const bundle = f.read(feed), deal = bundle.deals.find(d=>d.feedRotationRank);
  deal.pinnedRank = 2;
  f.write(feed,bundle); f.stamp();
  assert.equal(f.check(f.commit()),false,'later pin drift');
  f.git(f.root,'switch','-q','--detach',first);
  f.write(feed,{...f.read(feed),feedVersion:'ff1-wrong'});
  assert.equal(f.check(f.commit()),false,'wrong feed version');
  f.git(f.root,'switch','-q','--detach',first);
  fs.chmodSync(path.join(f.root,rotationPath),0o755);
  assert.equal(f.check(f.commit()),false,'mode change');
  f.git(f.root,'switch','-q','--detach',first);
  fs.unlinkSync(path.join(f.root,rotationPath));
  assert.equal(f.check(f.commit()),false,'missing rotation');
  assert.equal(f.check(f.base),false);
  assert.equal(f.check('origin/main'),false);
  assert.equal(f.check('1'.repeat(40)),false);
});

test('Vienna can commit encrypted work across a separately saved reservation and verified feed rotation only',async t=>{
  const {isGeneratedViennaRotation}=await import('./instagram-rotation-snapshot.mjs');
  const {publishDiscoveryCheckpoint}=await import('./discovery-work-publish.mjs');
  const {collectorState}=await import('../scraper/discovery-collector-state.js');
  const {saveDiscoveryState,loadDiscoveryState}=await import('../scraper/discovery-work-state.js');
  const f=fixture(t), root=path.join(f.tmp,'worker'), remote=path.join(f.tmp,'origin.git');
  const file='source-state/vienna-daily.json',slot=Math.floor(Date.parse(at)/3600000);
  const marker='Reserve Vienna daily website slot '+slot+' [skip ci]';
  const env={GITHUB_WORKFLOW:'Vienna Daily Websites',GITHUB_REPOSITORY:'ataalla24-ux/deal-finder',
    GITHUB_REF:'refs/heads/main',GITHUB_ACTIONS:'true',GITHUB_RUN_ID:'827367',GITHUB_RUN_ATTEMPT:'1',
    GIT_ALLOW_PROTOCOL:'file',GIT_CONFIG_GLOBAL:os.devNull,GIT_CONFIG_NOSYSTEM:'1',DISCOVERY_STATE_DURABLE:'0'};
  const previous=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));
  Object.assign(process.env,env);
  t.after(()=>{for(const [k,v] of Object.entries(previous))if(v===undefined)delete process.env[k];else process.env[k]=v;});
  const {reserveDaily,recordDailyStart,recordDailyCompletion}=await import('../scraper/vienna-daily-plan.js');
  const tasks=[{url:'https://test-a.example/'},{url:'https://test-b.example/'}];
  const claim=JSON.parse(JSON.stringify(reserveDaily({version:1,unconfirmed:[]},
    {slot,tasks,localDay:at.slice(0,10),report:{day:at.slice(0,10)}},new Date(at))));
  fs.writeFileSync(path.join(f.root,'.gitignore'),'.discovery-work-local/\n');
  f.write(file,{version:1,lastSlot:slot-1});
  f.commit();
  f.git(f.tmp,'clone','-q','--bare',f.root,remote);
  f.git(f.tmp,'clone','-q','--depth=1',pathToFileURL(remote).href,root);
  f.rotate();f.commit();
  f.write(file,claim);
  const head=f.commit();
  f.git(f.root,'push','-q',remote,'HEAD:main');
  fs.writeFileSync(path.join(root,file),JSON.stringify(claim,null,2)+'\n');
  f.git(root,'commit','-qm',marker,'--only','--',file);
  const base=f.git(root,'rev-parse','HEAD');
  f.git(root,'fetch','-q','origin','main');
  const accepts=(patch={},target=head)=>isGeneratedViennaRotation({root,base,head:target,env:{...env,...patch}});
  assert.equal(accepts(),true);
  for(const delta of [{GITHUB_RUN_ID:'2'},{GITHUB_RUN_ATTEMPT:'2'},{GITHUB_ACTIONS:'false'},
      {GITHUB_REF:'refs/heads/test'},{GITHUB_WORKFLOW:'Central Deal Dispatch'},{GITHUB_REPOSITORY:'foreign/repo'}])
    assert.equal(accepts(delta),false);
  fs.appendFileSync(path.join(root,file),' ');
  assert.equal(accepts(),false);
  f.git(root,'restore','--',file);
  const source='vienna-websites',options={root,key:'cb'.repeat(32),now:new Date(at)};
  const work=collectorState(source,null,options);
  saveDiscoveryState(source,work.store,options);
  const before=loadDiscoveryState(source,options);
  process.env.GITHUB_RUN_ID='2';
  assert.throws(()=>publishDiscoveryCheckpoint(source,{...options,allowPublish:true,force:true}),/changed-discovery-source/);
  assert.equal(f.git(remote,'rev-parse','main'),head);
  process.env.GITHUB_RUN_ID=env.GITHUB_RUN_ID;
  const receipt=publishDiscoveryCheckpoint(source,{...options,allowPublish:true,force:true});
  assert.equal(receipt.head,f.git(remote,'rev-parse','main'));
  assert.equal(f.git(remote,'rev-parse','main^'),head);
  assert.equal(f.git(remote,'rev-parse','main:'+feed),f.git(f.root,'rev-parse',head+':'+feed));
  const check=path.join(f.tmp,'readback');
  f.git(f.tmp,'clone','-q',remote,check);
  assert.deepEqual(loadDiscoveryState(source,{...options,root:check}),before);
  f.write(file,{...claim,report:{status:'complete'}});
  const changed=f.commit();
  f.git(f.root,'push','-q',remote,'HEAD:refs/heads/check');
  f.git(root,'fetch','-q','origin','check');
  assert.equal(accepts({},changed),false);
  // The runner commits its final report separately before the forced save.
  const {dailyCompletion,sealDailyCompletion}=await import('../scraper/vienna-daily-plan.js');
  const {discoveryContentHash}=await import('../scraper/discovery-work-state.js');
  const completion=dailyCompletion(claim);
  recordDailyStart(completion,tasks[0],new Date(at));
  recordDailyCompletion(completion,tasks[0],{status:'ok',checkedAt:at},{});
  sealDailyCompletion(completion,claim.reservation,1);
  const result={version:1,lastSlot:slot,reservedAt:at,unconfirmed:[],
    report:{status:'completed',day:claim.report.day,run:{notStarted:1,attempted:1},
      completion:{slot,recorded:1,digest:discoveryContentHash(completion)}}};
  const writeResult=(dir,value)=>fs.writeFileSync(path.join(dir,file),JSON.stringify(value,null,2)+'\n');
  const finish=value=>{
    writeResult(check,value);
    f.git(check,'commit','-qm','Record Vienna daily website slot '+slot+' [skip ci]','--only','--',file);
    f.git(check,'push','-q','origin','HEAD:main');
    f.git(root,'fetch','-q','origin','main');
    return f.git(check,'rev-parse','HEAD');
  };
  const final=finish(result);
  const verify=(journal,target=final)=>isGeneratedViennaRotation({root,base,head:target,env,completion:journal});
  assert.equal(verify(completion),false,'not locally written');
  writeResult(root,result);
  assert.equal(verify(completion),true);
  assert.equal(verify(undefined),false);
  for (const delta of [{neverStarted:[]},{claim:'a'.repeat(64)},{binding:'1'.repeat(64)},
      {slot:slot-1},{completed:{}},{interruptedAt:0},{started:{unknown:at}}]) assert.equal(verify({...completion,...delta}),false);
  assert.throws(()=>publishDiscoveryCheckpoint(source,{...options,allowPublish:true,force:true}),/changed-discovery-source/);
  before.completion=completion;
  saveDiscoveryState(source,before,options);
  const saved=publishDiscoveryCheckpoint(source,{...options,allowPublish:true,force:true});
  assert.equal(saved.head,f.git(remote,'rev-parse','main'));
  assert.equal(f.git(remote,'rev-parse','main^'),final);
  f.git(check,'pull','-q','--ff-only','origin','main');
  assert.deepEqual(loadDiscoveryState(source,{...options,root:check}).completion,completion);
  const amended={...result,unexpected:true};
  writeResult(root,amended);
  assert.equal(verify(completion,finish(amended)),false,'extra ledger commit');
});
