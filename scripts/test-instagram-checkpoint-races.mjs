import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomBytes} from 'node:crypto';
import {syncBuiltinESMExports} from 'node:module';
import childProcess, {execFileSync} from 'node:child_process';
import {publishDiscoveryCheckpoint,discoveryFailureCode,rejectedInstagramMainUpdate} from './discovery-work-publish.mjs';
import {loadDiscoveryState,saveDiscoveryState,discoveryReceiptKey} from '../scraper/discovery-work-state.js';
import {discoveryCandidateHash} from '../scraper/discovery-work-handoff.js';

const source='meta-instagram', at='2026-12-22T09:00:00Z';
const candidate={key:'version1',version:'a'.repeat(64),deal:{id:'local',title:'Gratis Kaffee'}};
const receipt={key:candidate.key,version:candidate.version,at,stage:'slack-delivered',
  candidateHash:discoveryCandidateHash(candidate.deal),slackTs:'1797926400.000001'};
const initial={source,version:1,queue:[],outbox:[candidate],receipts:{}};
const acked={...initial,outbox:[],receipts:{[discoveryReceiptKey(candidate.key,candidate.version)]:receipt}};
const stored={...initial,queue:[{key:'retained',version:'b'.repeat(64)}]};
function counted(state) {
  const added=state.queue.length;
  return {...state,counts:{opening:1,received:added,repeated:0,added,pending:added,awaitingDelivery:1,closed:0}};
}
function setup(t,advance) {
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'meta-checkpoint-race-'));
  const root=path.join(temp,'collector'), rival=path.join(temp,'central'), remote=path.join(temp,'main.git');
  const key=randomBytes(32).toString('hex');
  const git=(cwd,...args)=>execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.invalid',
    '-c','commit.gpgsign=false','-c','gc.auto=0',...args],{cwd,encoding:'utf8',stdio:'pipe'}).trim();
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
  git(temp,'init','--initial-branch=main','--bare',remote);
  git(temp,'init','--initial-branch=main',rival);
  fs.mkdirSync(path.join(rival,'docs'));
  fs.writeFileSync(path.join(rival,'.gitignore'),'.discovery-work-local/\n');
  const seo='scripts/generate-seo-deals-page.mjs';
  const prior='// offers\nfunction cardDetails(deal, article) {\n  return {};\n}\n';
  if(advance.startsWith('seo-')) {
    fs.mkdirSync(path.join(rival,'scripts'));
    fs.writeFileSync(path.join(rival,seo),prior);
  }
  const withCounts=advance.startsWith('receipt-race-counted')?counted:state=>state;
  saveDiscoveryState(source,withCounts(initial),{root:rival,key});
  git(rival,'add','.');git(rival,'commit','-m','Initial state');
  git(rival,'remote','add','origin',remote);git(rival,'push','origin','main');
  git(temp,'clone','--depth=1','file://'+remote,root);
  const central=advance.startsWith('receipt-race');
  saveDiscoveryState(source,withCounts(central?acked:stored),{root,key});
  if(central) {
    // The collector already advanced once before Central first fetches.
    saveDiscoveryState(source,withCounts(stored),{root:rival,key});
    git(rival,'add','.');git(rival,'commit','-m','First collector batch');git(rival,'push','origin','main');
  }
  const actual=childProcess.spawnSync;
  let pushes=0;
  let firstRef;
  t.after(()=>{childProcess.spawnSync=actual;syncBuiltinESMExports();});
  childProcess.spawnSync=(cmd,args,opts)=>{
    if(cmd==='git' && args[0]==='push') {
      assert.deepEqual(args.slice(0,3),['push','--porcelain','origin']);
      assert.match(args[3],/^[a-f0-9]{40}:refs\/heads\/main$/);
      pushes++;
      if (['lost-ack','reset','repeated-reset','other-parent','rate','denied','wait'].includes(advance)) {
        const failure={status:128,stderr:'error: RPC failed; HTTP 502 curl 22 sensitive',stdout:''};
        if(advance==='rate') return {...failure,stderr:'error: RPC failed; HTTP 429 curl 22 sensitive'};
        if(advance==='denied') return {...failure,stderr:'error: RPC failed; HTTP 403 curl 22 sensitive'};
        if(advance==='wait') return {...failure,stderr:failure.stderr+'\nRetry-After: 120'};
        if(pushes===1) {
          firstRef=args[3];
          if(advance==='lost-ack') assert.equal(actual(cmd,args,opts).status,0);
          if(advance==='other-parent') {
            fs.writeFileSync(path.join(rival,'policy.js'),'export const revision=2;');
            git(rival,'add','.');git(rival,'commit','-m','Changed policy');git(rival,'push','origin','main');
          }
          return failure;
        }
        assert.equal(args[3],firstRef);
        if(advance==='repeated-reset') return failure;
      }
      if(advance==='timeout')return {status:null,error:new Error('timeout'),stdout:''};
      if(advance==='blocked')return {status:1,stdout:'!\tref:refs/heads/main\t[remote rejected] (access denied)'};
      if(pushes===1 || advance==='busy' || (central && pushes===2)) {
        fs.writeFileSync(path.join(rival,'docs/deals.json'),JSON.stringify({revision:pushes}));
        if(central) {
          saveDiscoveryState(source,withCounts({...stored,queue:[...stored.queue,...Array.from({length:pushes},(_,i)=>({key:'next-'+(i+1)}))]}),{root:rival,key});
          if(advance==='receipt-race-edited') saveDiscoveryState(source,acked,{root,key});
          if(advance==='receipt-race-terms') saveDiscoveryState(source,{...stored,
            outbox:[{...candidate,deal:{...candidate.deal,price:'5'}}]},{root:rival,key});
        }
        if(advance.startsWith('guides-')) {
          fs.mkdirSync(path.join(rival,'scripts'));
          fs.writeFileSync(path.join(rival,'scripts/generate-topic-guides.mjs'),'throw Error("blog script must not run");');
          fs.writeFileSync(path.join(rival,'scripts/test-vienna-seo-pages.mjs'),'// guide test');
          if(advance==='guides-runtime')fs.writeFileSync(path.join(rival,'scripts/commit-generated.mjs'),'// changed runtime');
          if(advance==='guides-producer')saveDiscoveryState(source,{...initial,queue:[{key:'other'}]},{root:rival,key});
        }
        if(advance==='ack'||advance==='guides-ack')saveDiscoveryState(source,acked,{root:rival,key});
        if(advance.startsWith('seo-')) {
          fs.writeFileSync(path.join(rival,'scripts/test-seo-deals-page.mjs'),'throw Error("must never run");');
          if(advance==='seo-blog') {
            for(const test of ['blog-backfill','blog-catchup','blog-held-recheck','blog-november',
              'server-blog-publication','server-blog-revision','vienna-seo-pages'])
              fs.writeFileSync(path.join(rival,'scripts/test-'+test+'.mjs'),'throw Error("unrelated blog test");');
          } else fs.writeFileSync(path.join(rival,seo),prior.replace('  return {};',[
            "  if (article === '/blog/coffee.html') {",
            "    return { caveat: 'Nur bei Abholung' };",
            "  }",
            "  return {};",
          ].join('\n'))+(advance==='seo-runtime'?'process.exit(1);\n':''));
        }
        if(advance==='producer')saveDiscoveryState(source,{...initial,queue:[{key:'other'}]},{root:rival,key});
        if(advance==='policy')fs.writeFileSync(path.join(rival,'policy.js'),'export const revision=2;');
        if(advance==='unknown-rotation') {
          fs.mkdirSync(path.join(rival,'reviews'));
          fs.writeFileSync(path.join(rival,'reviews/feed-rotation.json'),'{"version":1,"picks":[],"recent":[]}');
        }
        git(rival,'add','.');git(rival,'commit','-m','Central change');
        if(advance==='locked') {
          // Move main inside the remote's update phase, after the push
          // advertises its refs. Exercise Git's actual lock-race response.
          git(rival,'push','origin','HEAD:refs/heads/other');
          const other=git(rival,'rev-parse','HEAD');
          fs.writeFileSync(path.join(remote,'hooks','update'),
            '#!/bin/sh\nif [ "$2" != "'+other+'" ]; then git update-ref refs/heads/main '+other+' "$2"; fi\n',{mode:0o700});
        } else git(rival,'push','origin','main');
      }
    }
    return actual(cmd,args,opts);
  };
  syncBuiltinESMExports();
  return {publish:()=>publishDiscoveryCheckpoint(source,{root,key,allowPublish:true,force:true}),
    pushes:()=>pushes,receipt:()=>fs.existsSync(path.join(root,'.discovery-work-local',source+'.json')),
    read:()=>{
      const dest=path.join(temp,'result');git(temp,'clone',remote,dest);
      const feed=path.join(dest,'docs/deals.json');
      return {data:loadDiscoveryState(source,{root:dest,key}),feed:fs.existsSync(feed)?JSON.parse(fs.readFileSync(feed)):null};
    }};
}
test('two more media checkpoints during a Slack ACK preserve the newest counts and close only the delivered draft',t=>{
  const f=setup(t,'receipt-race-counted');
  assert.equal(f.publish().published,true);
  assert.equal(f.pushes(),3);
  const queue=[...stored.queue,{key:'next-1'},{key:'next-2'}];
  assert.deepEqual(f.read(),{data:{...acked,queue,counts:{opening:1,received:3,repeated:0,added:3,
    pending:3,awaitingDelivery:0,closed:1}},feed:{revision:2}});
});
test('consecutive collector updates during receipt publication preserve the latest intake and the single Slack receipt',t=>{
  const f=setup(t,'receipt-race');
  assert.equal(f.publish().published,true);
  assert.equal(f.pushes(),3);
  assert.equal(f.receipt(),true);
  assert.deepEqual(f.read(),{data:{...acked,queue:[...stored.queue,{key:'next-1'},{key:'next-2'}]},feed:{revision:2}});
});
for(const mode of ['seo-copy','seo-blog','seo-central','seo-runtime'])test('isolated SEO publication guard on checkpoint retry: '+mode,t=>{
  const env={GITHUB_ACTIONS:'true',GITHUB_REPOSITORY:'ataalla24-ux/deal-finder',GITHUB_REF:'refs/heads/main',
    GITHUB_WORKFLOW:mode==='seo-central'?'Central Deal Dispatch':'Meta Instagram Deal Discovery'};
  for(const [name,value] of Object.entries(env)) {
    const saved=process.env[name];
    t.after(()=>{if(saved===undefined)delete process.env[name];else process.env[name]=saved;});
    process.env[name]=value;
  }
  const f=setup(t,mode);
  const allowed=mode==='seo-copy'||mode==='seo-blog';
  if(allowed) {
    assert.equal(f.publish().published,true);
    assert.deepEqual(f.read(),{data:stored,feed:{revision:1}});
  } else assert.throws(f.publish,/changed-discovery-source/);
  assert.equal(f.receipt(),allowed);
});
for(const [mode,code] of [['receipt-race-edited','concurrent-discovery-producer-change'],
    ['receipt-race-terms','conflicting-discovery-candidate']])test('receipt publication rejects '+mode,t=>{
  const f=setup(t,mode);
  assert.throws(f.publish,err=>discoveryFailureCode(err)===code);
  assert.equal(f.pushes(),1);
  assert.equal(f.receipt(),false);
});
for(const mode of ['unrelated','ack','locked','guides-ack'])test('a proven main race retains new intake and '+mode+' updates',t=>{
  const f=setup(t,mode);
  assert.equal(f.publish().published,true);
  assert.equal(f.pushes(),2);
  assert.equal(f.receipt(),true);
  assert.deepEqual(f.read(),{data:mode.endsWith('ack')?{...acked,queue:stored.queue}:stored,feed:{revision:1}});
});
for(const [mode,count] of [['lost-ack',1],['reset',2]])test('verified transport recovery: '+mode,t=>{
  const f=setup(t,mode);
  assert.equal(f.publish().published,true);
  assert.equal(f.pushes(),count);
  assert.equal(f.receipt(),true);
  assert.deepEqual(f.read(),{data:stored,feed:null});
});
for(const [mode,code,attempts] of [['busy','discovery-main-race',3],['policy','changed-discovery-source',1],
  ['guides-runtime','changed-discovery-source',1],['guides-producer','concurrent-discovery-producer-change',1],
  ['unknown-rotation','changed-discovery-source',1],
  ['rate','discovery-git-push-rate-limit',1],['denied','discovery-git-push-access',1],
  ['wait','discovery-git-push-rate-limit',1],['other-parent','discovery-git-push-transport',1],
  ['repeated-reset','discovery-git-push-transport',2],
  ['producer','concurrent-discovery-producer-change',1],['timeout','discovery-git-push-failed',1],
  ['blocked','discovery-git-push-failed',1]])test('no false receipt on '+mode,t=>{
  const f=setup(t,mode);
  assert.throws(f.publish,err=>discoveryFailureCode(err)===code);
  assert.equal(f.pushes(),attempts);
  assert.equal(f.receipt(),false);
});
test('only a confirmed refusal on main is eligible for a fresh parent check',()=>{
  const refused="!\tHEAD:refs/heads/main\t[remote rejected] (cannot lock ref 'refs/heads/main': is at "+'a'.repeat(40)+' but expected '+'b'.repeat(40)+')';
  assert.equal(rejectedInstagramMainUpdate({stdout:refused,status:1}),true);
  // The runner and macOS report different messages for the identical race.
  for(const reason of ['incorrect old value provided','failed to update ref']) {
    const stdout='!\tHEAD:refs/heads/main\t[remote rejected] ('+reason+')\nDone\n';
    assert.equal(rejectedInstagramMainUpdate({stdout,status:1}),true);
    assert.equal(rejectedInstagramMainUpdate({stdout,status:1,error:Error('timed out')}),false);
  }
  for(const stdout of [refused.replace('main','another'),refused.replace('cannot lock','blocked'),
    '!\tHEAD:refs/heads/main\t[remote rejected] (pre-receive hook declined)','']) {
    assert.equal(rejectedInstagramMainUpdate({stdout,status:1}),false);
  }
  assert.equal(rejectedInstagramMainUpdate({stdout:refused,status:128}),false);
});
test('checkpoint diagnostics only expose known, fixed codes',()=>{
  assert.equal(discoveryFailureCode(new Error('conflicting-discovery-candidate')),'conflicting-discovery-candidate');
  assert.equal(discoveryFailureCode(new Error('sensitive raw data')),'discovery-checkpoint-failed');
});
