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

test('Meta alone can replay successive rotations from a shallow checkout with other checkpoint commits', t => {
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
