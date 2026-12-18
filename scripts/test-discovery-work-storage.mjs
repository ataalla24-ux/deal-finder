import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash,createHmac,createCipheriv,randomBytes,hkdfSync} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {canonicalDiscoveryJSON as json,discoveryReceiptKey,discoveryStateFiles,DiscoveryStateCapacityError,
  loadDiscoveryState,saveDiscoveryState} from '../scraper/discovery-work-state.js';
import {createGraphCheckpoint} from '../scraper/instagram-media-checkpoint.js';

const now=new Date('2026-12-18T07:00:00Z'),at=i=>new Date(+now-i*10000).toISOString();
const hash=v=>createHash('sha256').update(String(v)).digest('hex');
function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'discovery-index-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  return {root,now,key:randomBytes(32).toString('hex')};
}
const directory=({root},source)=>path.join(root,'source-state','discovery-work',source);
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));

test('packed records, repeated index blocks and raw bytes use symmetric capacity checks before any mutation',t=>{
  const opts=fixture(t),source='limits',dir=directory(opts,source);
  const previous={queue:[{item:'open original'}],outbox:[{deal:'awaiting confirmation'}]};
  saveDiscoveryState(source,previous,opts);
  const snapshot=()=>fs.readdirSync(dir).sort().map(file=>[file,fs.readFileSync(path.join(dir,file),'utf8')]);
  const before=snapshot();
  for(const [kind,maxStateBytes,payload] of [
    ['records',26*1024,{queue:Array.from({length:116},(_,id)=>({id,label:'ö'.repeat(90)}))}],
    // Two references to the same block count twice, even if stored once.
    ['index',8192,{queue:Array(128).fill(1)}],
    ['index',512,{queue:Array(12).fill(1)}],
    ['payload',1200,{queue:Array(3).fill('ü'.repeat(340))}],
  ]){
    if(kind!=='payload')assert.ok(Buffer.byteLength(json(payload))<=maxStateBytes);
    const limited={...opts,maxStateBytes};
    const capacity=e=>e instanceof DiscoveryStateCapacityError&&e.code==='DISCOVERY_STATE_CAPACITY'
      &&e.kind===kind&&e.actual>e.limit&&e.limit===maxStateBytes;
    assert.throws(()=>saveDiscoveryState(source,payload,limited),capacity);
    assert.deepEqual(snapshot(),before);
    assert.deepEqual(loadDiscoveryState(source,limited),previous);
    const target=fixture(t);
    assert.throws(()=>saveDiscoveryState(source,payload,{...target,maxStateBytes}),capacity);
    assert.equal(fs.existsSync(directory(target,source)),false);
    saveDiscoveryState(source,payload,target);
    assert.throws(()=>loadDiscoveryState(source,{...target,maxStateBytes}),capacity);
    assert.deepEqual(loadDiscoveryState(source,target),payload);
  }
  assert.throws(()=>saveDiscoveryState(source,previous,{...opts,maxStateBytes:128*1024*1024+1}),/invalid-discovery-state/);
  assert.deepEqual(snapshot(),before);
});

test('an oversized compressed file cannot leave a partial first snapshot',t=>{
  const opts=fixture(t),source='oversize';
  const payload={queue:[{note:'other pending record'},{document:randomBytes(4*1024*1024+8192).toString('base64')}]};
  assert.throws(()=>saveDiscoveryState(source,payload,opts),{code:'DISCOVERY_STATE_CAPACITY',kind:'compressed-file'});
  assert.equal(fs.existsSync(directory(opts,source)),false);
  assert.equal(loadDiscoveryState(source,opts),null);
});

test('a v1 snapshot stays byte-identical on a no-op, then migrates without losing observations',t=>{
  const opts=fixture(t),source='legacy',dir=directory(opts,source);
  fs.mkdirSync(dir,{recursive:true});
  // Write an independent, single-record v1 snapshot using only the legacy wire format.
  const key=hkdfSync('sha256',Buffer.from(opts.key,'hex'),Buffer.from('freefinder-discovery-state-v1'),Buffer.from(source),32);
  const mac=value=>createHmac('sha256',key).update(json(value)).digest('hex');
  function seal(value) {
    const id=mac(value),iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
    cipher.setAAD(Buffer.from(JSON.stringify(['freefinder-discovery-state',1,source,id])));
    const body=Buffer.concat([cipher.update(gzipSync(json(value))),cipher.final()]);
    fs.writeFileSync(path.join(dir,id+'.json'),JSON.stringify({v:1,iv:iv.toString('base64'),
      tag:cipher.getAuthTag().toString('base64'),body:body.toString('base64')}));
    return id;
  }
  const row={text:'old-private-caption'},payload={queue:[row]};
  const parts=[seal([[mac(row),row]])];
  const root=seal({kind:'object',entries:[['queue',{kind:'array',refs:[mac(row)]}]]});
  const file=path.join(dir,'manifest.json');
  const manifest=JSON.stringify({version:1,source,savedAt:now.toISOString(),digest:mac(payload),root,parts});
  fs.writeFileSync(file,manifest);
  assert.deepEqual(loadDiscoveryState(source,opts),payload);
  assert.equal(saveDiscoveryState(source,payload,opts).changed,false);
  assert.equal(fs.readFileSync(file,'utf8'),manifest);
  payload.queue.push(...Array.from({length:64},(_,i)=>({id:i})));
  saveDiscoveryState(source,payload,opts);
  assert.equal(read(file).version,2);
  assert.deepEqual(loadDiscoveryState(source,opts),payload);
});

test('2,048 rows survive publication using only active files, including repeated blocks, queue order and large scalars',t=>{
  const from=fixture(t),source='large',dest={...fixture(t),key:from.key};
  const queue=Array.from({length:2048},(_,i)=>({id:i%1024,nested:['private original '+(i%1024)]}));
  const receipts=Object.fromEntries(queue.map((row,i)=>[hash(i),row]));
  const payload={queue,receipts,enabled:true,owner:'runner',version:1,
    hold:null,notes:'x'.repeat(5000),inFlight:{key:hash('entry'),version:hash(2)}};
  saveDiscoveryState(source,{queue:queue.slice(0,70)},from);
  saveDiscoveryState(source,payload,from);
  const manifest=read(path.join(directory(from,source),'manifest.json'));
  assert.equal(manifest.indexes.length,16+32);
  fs.mkdirSync(directory(dest,source),{recursive:true});
  const active=discoveryStateFiles(source,from);
  assert.equal(active.length,2+manifest.parts.length+manifest.indexes.length);
  for(const file of active) {
    assert.match(file,/^source-state\/discovery-work\/large\/(?:[0-9a-f]{64}|manifest)\.json$/);
    const data=fs.readFileSync(path.join(from.root,file));
    assert.ok(!data.includes('private original'));
    fs.writeFileSync(path.join(dest.root,file),data);
  }
  assert.deepEqual(loadDiscoveryState(source,dest),payload);
  assert.equal(saveDiscoveryState(source,payload,dest).changed,false);
  payload.queue.reverse();
  saveDiscoveryState(source,payload,dest);
  assert.deepEqual(loadDiscoveryState(source,dest),payload);
});

test('interruption before manifest replacement preserves the previous root and every referenced block',t=>{
  const opts=fixture(t),source='resume',dir=directory(opts,source);
  const payload={queue:Array.from({length:257},(_,id)=>({id}))};
  const next=structuredClone(payload);
  next.queue[130].state='changed';
  saveDiscoveryState(source,payload,opts);
  const rename=fs.renameSync;
  const mock=t.mock.method(fs,'renameSync',(from,to)=>{
    if(to===path.join(dir,'manifest.json')) throw Error('interrupted');
    return rename(from,to);
  });
  assert.throws(()=>saveDiscoveryState(source,next,opts),/interrupted/);
  mock.mock.restore();
  assert.deepEqual(loadDiscoveryState(source,opts),payload);
  assert.equal(saveDiscoveryState(source,next,opts).changed,true);
  assert.deepEqual(loadDiscoveryState(source,opts),next);
});

test('missing, replaced, omitted, reordered or additional index blocks fail closed even on a no-op',t=>{
  const opts=fixture(t),source='tamper',dir=directory(opts,source);
  const file=path.join(dir,'manifest.json');
  const payload={queue:Array.from({length:128},(_,id)=>({id}))};
  saveDiscoveryState(source,payload,opts);
  const manifest=read(file),[a,b]=manifest.indexes;
  const reject=()=>{
    assert.throws(()=>loadDiscoveryState(source,opts));
    assert.throws(()=>saveDiscoveryState(source,payload,opts));
  };
  for(const indexes of [[a],[b,a],[a,b,b],[a,b,hash('extra')],null]) {
    fs.writeFileSync(file,JSON.stringify({...manifest,indexes}));
    reject();
  }
  fs.writeFileSync(file,JSON.stringify({...manifest,version:1,indexes:undefined}));
  reject();
  fs.writeFileSync(file,JSON.stringify(manifest));
  const first=path.join(dir,a+'.json'),original=fs.readFileSync(first);
  fs.unlinkSync(first);reject();
  fs.copyFileSync(path.join(dir,b+'.json'),first);reject();
  fs.writeFileSync(first,original);
  assert.deepEqual(loadDiscoveryState(source,opts),payload);
});

const name=i=>'cafe'+i%900,handle=i=>String(18100000000000000n+BigInt(i));
const evidence=i=>({
  ocrText:'Wien '+(1010+i%23*10)+' / Café Wien '+i+' – Winterkarte. Gratis Espresso? Montag – Samstag von 08:00 bis 14:00 Uhr. Im Lokal oder zum Mitnehmen.',
  ocrAnalyzedAt:at(10+i),imageCount:1,assetCount:1,availableAssetCount:1,downloadAttempts:1,errors:[],warnings:[],
  contentKey:hash('c'+i),contextKey:hash('x'+i),mediaIdentity:{sha256:hash('m'+i),size:10245+i},visionImageCount:1,
});
const verdict={isDeal:false,confidence:.99,offerText:'',locationText:'',validityText:'',exclusion:'generic-content'};
const entry=i=>({
  item:{id:handle(i),username:name(i),
    caption:'Unser Wiener Café '+i+' öffnet ab sofort täglich um 7:00 Uhr und serviert frische Mehlspeisen und die neuen Frühstückskreationen, direkt bei Station '+(i%123)+'! #wien #kaffee #lokal #angebot #kaffeehaus',
    timestamp:at(i+1),media_type:'IMAGE',media_url:'https://cdninstagram.com/media/'+hash('url'+i).slice(0,21)+'.jpg?oh='+hash('signature'+i),
    permalink:'https://www.instagram.com/p/'+hash(i).slice(0,11)+'/',_mediaEvidence:{...evidence(i),aiPending:true}},
  context:{sourceType:'account',sourceName:'@'+name(i),account:{username:name(i),accountType:'merchant',
    name:'Café Wien '+i,verifiedVienna:true,foodFocused:true,category:'food'}},
});

test('two durable checkpoints for one model decision reuse the other 47 index blocks and most ciphertext',t=>{
  const opts={...fixture(t),key:hash('benchmark-only')},source='meta-instagram';
  const previous={version:1,source,queue:[],outbox:[],decisions:{},receipts:{},mediaCache:{}};
  for(let i=1001;i<=2000;i++){
    previous.mediaCache[handle(i)]={...evidence(i),ai:verdict};
    const key=hash('key'+i),version=hash('version'+i);
    previous.decisions[discoveryReceiptKey(key,version)]={key,version,firstSeenAt:at(i+200),lastSeenAt:at(i+100),
      reason:'model-generic-content',status:'excluded',at:at(i),reviewedAt:at(i)};
  }
  const entries=Array.from({length:1000},(_,i)=>entry(i));
  let prior;
  const measurements=[];
  const save=p=>{
    const {files}=saveDiscoveryState(source,p,opts);
    assert.deepEqual(loadDiscoveryState(source,opts),p);
    const manifest=read(path.join(opts.root,files[0]));
    assert.equal(manifest.indexes.length,48);
    const sizes=new Map(files.map(f=>[f,fs.statSync(path.join(opts.root,f)).size]));
    if(prior) {
      const fresh=files.filter(f=>!prior.has(f));
      const total=paths=>paths.reduce((sum,f)=>sum+sizes.get(f),0);
      const blocks=fresh.filter(f=>manifest.indexes.includes(path.basename(f,'.json')));
      assert.equal(blocks.length,1);
      const indexBytes=total([files[1],...blocks]);
      const cipherBytes=total(fresh);
      assert.ok(indexBytes<10*1024);
      assert.ok(cipherBytes<64*1024);
      measurements.push({indexBytes,cipherBytes,manifestBytes:sizes.get(files[0])});
    }
    prior=sizes;
  };
  const phases=[];
  const cp=createGraphCheckpoint({owner:'synthetic-run',now,previous,save,onSaved:({phase,force})=>{
    if(force) phases.push(phase);
  }});
  cp.packet(entries);
  assert.ok(cp.beforeModel(entries[0],evidence(0)));
  assert.ok(cp.afterModel(entries[0],{...evidence(0),ai:verdict}));
  assert.deepEqual(phases,['before-model','after-model']);
  assert.equal(measurements.length,2);
  t.diagnostic(JSON.stringify(measurements));
});
