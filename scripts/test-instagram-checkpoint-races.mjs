import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomBytes} from 'node:crypto';
import {syncBuiltinESMExports} from 'node:module';
import childProcess, {execFileSync} from 'node:child_process';
import {publishDiscoveryCheckpoint,discoveryFailureCode} from './discovery-work-publish.mjs';
import {loadDiscoveryState,saveDiscoveryState,discoveryReceiptKey} from '../scraper/discovery-work-state.js';
import {discoveryCandidateHash} from '../scraper/discovery-work-handoff.js';

const source='meta-instagram', at='2026-12-22T09:00:00Z';
const candidate={key:'version1',version:'a'.repeat(64),deal:{id:'local',title:'Gratis Kaffee'}};
const receipt={key:candidate.key,version:candidate.version,at,stage:'slack-delivered',
  candidateHash:discoveryCandidateHash(candidate.deal),slackTs:'1797926400.000001'};
const initial={source,version:1,queue:[],outbox:[candidate],receipts:{}};
const acked={...initial,outbox:[],receipts:{[discoveryReceiptKey(candidate.key,candidate.version)]:receipt}};
const stored={...initial,queue:[{key:'retained',version:'b'.repeat(64)}]};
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
  saveDiscoveryState(source,initial,{root:rival,key});
  git(rival,'add','.');git(rival,'commit','-m','Initial state');
  git(rival,'remote','add','origin',remote);git(rival,'push','origin','main');
  git(temp,'clone','--depth=1','file://'+remote,root);
  saveDiscoveryState(source,stored,{root,key});
  const actual=childProcess.spawnSync;
  let pushes=0;
  t.after(()=>{childProcess.spawnSync=actual;syncBuiltinESMExports();});
  childProcess.spawnSync=(cmd,args,opts)=>{
    if(cmd==='git' && args[0]==='push') {
      assert.deepEqual(args.slice(0,3),['push','--porcelain','origin']);
      assert.match(args[3],/^[a-f0-9]{40}:refs\/heads\/main$/);
      pushes++;
      if(advance==='timeout')return {status:null,error:new Error('timeout'),stdout:''};
      if(advance==='blocked')return {status:1,stdout:'!\tref:refs/heads/main\t[remote rejected] (access denied)'};
      if(pushes===1 || advance==='busy') {
        fs.writeFileSync(path.join(rival,'docs/deals.json'),JSON.stringify({revision:pushes}));
        if(advance==='ack')saveDiscoveryState(source,acked,{root:rival,key});
        if(advance==='producer')saveDiscoveryState(source,{...initial,queue:[{key:'other'}]},{root:rival,key});
        if(advance==='policy')fs.writeFileSync(path.join(rival,'policy.js'),'export const revision=2;');
        git(rival,'add','.');git(rival,'commit','-m','Central change');git(rival,'push','origin','main');
      }
    }
    return actual(cmd,args,opts);
  };
  syncBuiltinESMExports();
  return {publish:()=>publishDiscoveryCheckpoint(source,{root,key,allowPublish:true,force:true}),
    pushes:()=>pushes,receipt:()=>fs.existsSync(path.join(root,'.discovery-work-local',source+'.json')),
    read:()=>{
      const dest=path.join(temp,'result');git(temp,'clone',remote,dest);
      return {data:loadDiscoveryState(source,{root:dest,key}),feed:JSON.parse(fs.readFileSync(path.join(dest,'docs/deals.json')))};
    }};
}
for(const mode of ['unrelated','ack'])test('a proven main race retains new intake and '+mode+' updates',t=>{
  const f=setup(t,mode);
  assert.equal(f.publish().published,true);
  assert.equal(f.pushes(),2);
  assert.equal(f.receipt(),true);
  assert.deepEqual(f.read(),{data:mode==='ack'?{...acked,queue:stored.queue}:stored,feed:{revision:1}});
});
for(const [mode,code,attempts] of [['busy','discovery-main-race',3],['policy','changed-discovery-source',1],
  ['producer','concurrent-discovery-producer-change',1],['timeout','discovery-git-operation-failed',1],
  ['blocked','discovery-git-operation-failed',1]])test('no false receipt on '+mode,t=>{
  const f=setup(t,mode);
  assert.throws(f.publish,err=>discoveryFailureCode(err)===code);
  assert.equal(f.pushes(),attempts);
  assert.equal(f.receipt(),false);
});
test('checkpoint diagnostics only expose known, fixed codes',()=>{
  assert.equal(discoveryFailureCode(new Error('conflicting-discovery-candidate')),'conflicting-discovery-candidate');
  assert.equal(discoveryFailureCode(new Error('sensitive raw data')),'discovery-checkpoint-failed');
});
