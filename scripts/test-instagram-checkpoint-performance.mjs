import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {syncBuiltinESMExports} from 'node:module';
import childProcess from 'node:child_process';
import crypto,{createHash} from 'node:crypto';
import {loadDiscoveryState,saveDiscoveryState,readInstagramPublicationState} from '../scraper/discovery-work-state.js';
import {publishDiscoveryCheckpoint} from './discovery-work-publish.mjs';

const source='meta-instagram';
const hash=value=>createHash('sha256').update(String(value)).digest('hex');
const now=new Date('2026-12-22T13:02:54Z');
const key=hash('meta performance fixture');
const state=()=>({
  source,version:1,inFlight:null,receipts:{},outbox:[],
  queue:Array.from({length:320},(_,i)=>({
    key:hash('key'+i),version:hash(i),status:'open',reason:'pending',
    firstSeenAt:now.toISOString(),item:{
      id:String(i),caption:'Wien – Café ☕ '+i+' '+hash(i).repeat(8),nested:{z:2,a:1},
      list:[true,'X',null,JSON.parse('{"ä":"ß","10":10,"2":2,"__proto__":{}}')],
    },
  })),
});

function setup(t) {
  const parent=fs.mkdtempSync(path.join(os.tmpdir(),'instagram-checkpoint-performance-'));
  t.after(()=>fs.rmSync(parent,{recursive:true,force:true}));
  const root=path.join(parent,'runner'),remote=path.join(parent,'central');
  const options={root,key,now};
  const data=state();
  const saved=saveDiscoveryState(source,data,options);
  const manifest=path.join(root,saved.files[0]);
  const m=JSON.parse(fs.readFileSync(manifest));
  const file=id=>path.join(path.dirname(manifest),id+'.json');
  return {parent,root,remote,options,data,saved,m,manifest,file};
}

function replaceExport(t,mod,name,fn) {
  const mock=t.mock.method(mod,name,fn(mod[name]));
  syncBuiltinESMExports();
  t.after(()=>{mock.mock.restore();syncBuiltinESMExports();});
}

test('the original v2 manifest, pack IDs and digest include exactly the same canonical bytes',t=>{
  const f=setup(t);
  // Derived using the previous writer on a81a1de3cc, including numeric keys,
  // multi-byte characters, nested arrays and an own "__proto__" property.
  assert.equal(f.saved.files.length,71);
  assert.equal(f.saved.digest,'37807d3d9ac252e1dd68765984166ffc25cf1d8a7ae45e6f54923e3100f4c002');
  assert.equal(hash(fs.readFileSync(f.manifest)),'104283bc8ceaad23c0cf76748cd56cffbff7270cb8d76922867573d60e8da0ea');
  assert.deepEqual(loadDiscoveryState(source,f.options),f.data);
  assert.equal(saveDiscoveryState(source,f.data,f.options).changed,false);
  assert.throws(()=>loadDiscoveryState(source,{...f.options,maxStateBytes:1000}),{code:'DISCOVERY_STATE_CAPACITY'});
  assert.throws(()=>loadDiscoveryState(source,{...f.options,key:hash('wrong')}),/invalid-discovery-state/);
});

test('one synchronous publication reuses exact packs, verifies different envelopes and never shares mutable rows',t=>{
  const f=setup(t);
  fs.cpSync(f.root,f.remote,{recursive:true});
  const other=path.join(f.parent,'re-encrypted');
  saveDiscoveryState(source,f.data,{...f.options,root:other});
  let opened=0;
  replaceExport(t,crypto,'createDecipheriv',original=>(...args)=>{opened++;return original(...args);});
  const snapshot=readInstagramPublicationState(f.options);
  assert.equal(opened,f.saved.files.length-1);
  snapshot.state.queue[0].item.caption='mutated local object';
  opened=0;
  assert.deepEqual(snapshot.remote(f.remote).state,f.data);
  assert.equal(opened,1+f.m.indexes.length);
  opened=0;
  assert.deepEqual(snapshot.remote(other).state,f.data);
  assert.equal(opened,f.saved.files.length-1);
  const file=path.join(f.remote,path.relative(f.root,f.file(f.m.parts[0])));
  const envelope=JSON.parse(fs.readFileSync(file));
  envelope.tag=(envelope.tag.startsWith('A')?'B':'A')+envelope.tag.slice(1);
  fs.writeFileSync(file,JSON.stringify(envelope)+'\n');
  assert.throws(()=>snapshot.remote(f.remote),/invalid-discovery-state/);
});

test('a session reuses only complete authenticated reads and never a caller mutation',t=>{
  const f=setup(t);
  const options={...f.options,mediaSession:{}};
  fs.cpSync(f.root,f.remote,{recursive:true});
  const first=readInstagramPublicationState(options);
  first.state.queue[0].reason='forged';
  let opened=0;
  replaceExport(t,crypto,'createDecipheriv',original=>(...args)=>{opened++;return original(...args);});
  assert.equal(saveDiscoveryState(source,f.data,options).changed,false);
  assert.equal(opened,0);
  const after={...f.data,inFlight:{owner:'new owner'}};
  saveDiscoveryState(source,after,options);
  const next=readInstagramPublicationState(options);
  assert.deepEqual(next.state,after);
  opened=0;
  const original=next.remote(f.remote);
  assert.deepEqual(original.state,f.data);
  original.state.queue[0].item.caption='new mutation';
  assert.deepEqual(next.remote(f.remote).state,f.data);
  assert.equal(opened,0);
  assert.throws(()=>readInstagramPublicationState({...options,key:hash('wrong')}),/invalid-discovery-state/);
  assert.throws(()=>saveDiscoveryState(source,{}, {...options,maxStateBytes:8}),/discovery-state-capacity/);
  const file=path.join(f.remote,path.relative(f.root,f.file(f.m.parts[0])));
  const bytes=fs.readFileSync(file);
  bytes[10]^=1;fs.writeFileSync(file,bytes);
  assert.throws(()=>next.remote(f.remote),/invalid-discovery-state/);
});

test('a cache never hides tampering on a later save or publication',t=>{
  const f=setup(t);
  const options={...f.options,mediaSession:{}};
  readInstagramPublicationState(options);
  for(const file of [f.manifest,f.file(f.m.root),f.file(f.m.indexes[0]),f.file(f.m.parts[0])]) {
    const bytes=fs.readFileSync(file),changed=Buffer.from(bytes);
    const stat=fs.statSync(file);
    changed[1]=0;
    fs.writeFileSync(file,changed);
    fs.utimesSync(file,stat.atime,stat.mtime);
    assert.throws(()=>saveDiscoveryState(source,f.data,options),/invalid-discovery-state/);
    assert.throws(()=>saveDiscoveryState(source,{...f.data,inFlight:{owner:'b'}},options),/invalid-discovery-state/);
    assert.throws(()=>readInstagramPublicationState(options),/invalid-discovery-state/);
    fs.writeFileSync(file,bytes);
  }
  assert.deepEqual(readInstagramPublicationState(options).state,f.data);
});

test('changed manifest, block, pack or symlink is rejected even with the original size and modification time',t=>{
  const f=setup(t);
  const snapshot=readInstagramPublicationState(f.options);
  for(const file of [f.manifest,f.file(f.m.root),f.file(f.m.indexes[0]),f.file(f.m.parts[0])]) {
    const stat=fs.statSync(file),data=fs.readFileSync(file);
    const changed=Buffer.from(data);
    changed[changed.length-1]^=1;
    fs.writeFileSync(file,changed);
    fs.utimesSync(file,stat.atime,stat.mtime);
    assert.throws(snapshot.confirm,/invalid-discovery-state/);
    fs.writeFileSync(file,data);
    assert.equal(snapshot.confirm(),true);
  }
  const link=f.file(f.m.parts[1]);
  fs.renameSync(link,link+'.copy');
  fs.symlinkSync(link+'.copy',link);
  assert.throws(snapshot.confirm,/invalid-discovery-state/);
});

test('a concurrent pack edit during a save fails before replacing the old manifest',t=>{
  const f=setup(t),before=fs.readFileSync(f.manifest);
  const reused=f.file(f.m.parts[0]);
  let reads=0;
  replaceExport(t,fs,'readFileSync',original=>(name,...args)=>{
    const bytes=original(name,...args);
    if(name===reused && ++reads===2) bytes[0]^=1;
    return bytes;
  });
  assert.throws(()=>saveDiscoveryState(source,{...f.data,inFlight:{owner:'first'}},f.options),/invalid-discovery-state/);
  assert.equal(reads,2);
  assert.deepEqual(fs.readFileSync(f.manifest),before);
  assert.deepEqual(loadDiscoveryState(source,f.options),f.data);
});

test('before-model and after-model writes remain separately confirmed commits, a late file edit yields no receipt',t=>{
  const f=setup(t);
  f.options.mediaSession={};
  const git=(cwd,...args)=>childProcess.execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.invalid',
    '-c','commit.gpgsign=false',...args],{cwd,encoding:'utf8',stdio:'pipe'}).trim();
  const actualProtocol=process.env.GIT_ALLOW_PROTOCOL;
  process.env.GIT_ALLOW_PROTOCOL='file';
  t.after(()=>{if(actualProtocol===undefined)delete process.env.GIT_ALLOW_PROTOCOL;else process.env.GIT_ALLOW_PROTOCOL=actualProtocol;});
  git(f.parent,'init','--initial-branch=main','--bare',f.remote);
  git(f.root,'init','--initial-branch=main');
  fs.writeFileSync(path.join(f.root,'.gitignore'),'.discovery-work-local/\n');
  git(f.root,'add','.');git(f.root,'commit','-m','Initial state');
  git(f.root,'remote','add','origin',f.remote);git(f.root,'push','origin','main');
  const receipt=path.join(f.root,'.discovery-work-local',source+'.json');
  const publish=()=>publishDiscoveryCheckpoint(source,{...f.options,allowPublish:true,force:true});
  let parent=git(f.remote,'rev-parse','main');
  const {key:rowKey,version}=f.data.queue[0];
  const before={...f.data,inFlight:{key:rowKey,version,owner:'runner',at:now.toISOString()}};
  const after=structuredClone(f.data);
  after.queue[0].reason='model-returned';
  for(const [label,payload] of [['before',before],['after',after]]) {
    saveDiscoveryState(source,payload,f.options);
    const sent=publish();
    assert.equal(sent.published,true);
    assert.equal(sent.head,git(f.remote,'rev-parse','main'));
    assert.equal(sent.head,JSON.parse(fs.readFileSync(receipt)).head);
    assert.equal(git(f.remote,'rev-parse','main^'),parent);
    const dest=path.join(f.parent,label);
    git(f.parent,'clone',f.remote,dest);
    assert.deepEqual(loadDiscoveryState(source,{root:dest,key}),payload);
    parent=sent.head;
  }
  saveDiscoveryState(source,{...after,inFlight:{owner:'another'}},f.options);
  const prior=fs.readFileSync(receipt);
  replaceExport(t,childProcess,'spawnSync',original=>(cmd,args,opts)=>{
    if(cmd==='git' && args[0]==='fetch') fs.appendFileSync(f.manifest,' ');
    return original(cmd,args,opts);
  });
  assert.throws(publish,/invalid-discovery-state/);
  assert.deepEqual(fs.readFileSync(receipt),prior);
  assert.equal(git(f.remote,'rev-parse','main'),parent);
});
