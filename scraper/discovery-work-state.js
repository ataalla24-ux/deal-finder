import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash, createHmac, createCipheriv, createDecipheriv, randomBytes, hkdfSync} from 'node:crypto';
import {gzipSync, gunzipSync} from 'node:zlib';

const ROOT=fileURLToPath(new URL('../',import.meta.url));
const MAX_FILE=8*1024*1024;
const MAX_STATE=128*1024*1024;
const INDEX_ROWS=64;
const HEX=/^[a-f0-9]{64}$/;
const SOURCE=/^[a-z][a-z0-9-]{0,63}$/;
const object=v=>v!==null && typeof v==='object' && !Array.isArray(v);
const fail=()=>{throw Error('invalid-discovery-state');};
export class DiscoveryStateCapacityError extends Error {
  constructor(kind,actual,limit) {
    super('discovery-state-capacity');
    this.name='DiscoveryStateCapacityError';
    this.code='DISCOVERY_STATE_CAPACITY';
    this.kind=kind;this.actual=actual;this.limit=limit;
  }
}
function bounded(kind,actual,limit) {
  if(actual>limit)throw new DiscoveryStateCapacityError(kind,actual,limit);
  return actual;
}
export const discoveryReceiptKey=(key,version)=>createHash('sha256').update(JSON.stringify([String(key),String(version)])).digest('hex');
export const canonicalDiscoveryJSON=value=>JSON.stringify(value,(_key,v)=>object(v)
  ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
export const discoveryContentHash=value=>createHash('sha256').update(canonicalDiscoveryJSON(value)).digest('hex');
export const hasDiscoveryStateKey=(key=process.env.DISCOVERY_STATE_KEY)=>typeof key==='string' && HEX.test(key);

function configuration(source,options) {
  if(typeof source!=='string'||!SOURCE.test(source)) fail();
  // Tests may shrink the capacity to exercise the exact production path.
  // No option can increase the hard limit or change the on-disk format.
  const maxBytes=options.maxStateBytes??MAX_STATE;
  if(!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>MAX_STATE)fail();
  const key=options.key ?? process.env.DISCOVERY_STATE_KEY;
  if(!hasDiscoveryStateKey(key)) throw Error('discovery-state-key-required');
  const root=path.resolve(options.root || ROOT);
  const dir=path.join(root,'source-state','discovery-work',source);
  // Never follow a workspace symlink into an unrelated directory or key file.
  for(let p=dir;p!==root;p=path.dirname(p)) {
    try {if(!fs.lstatSync(p).isDirectory() || fs.lstatSync(p).isSymbolicLink()) fail();}
    catch(e){if(e.code!=='ENOENT') throw e;}
  }
  const secret=Buffer.from(hkdfSync('sha256',Buffer.from(key,'hex'),Buffer.from('freefinder-discovery-state-v1'),Buffer.from(source),32));
  return {dir,source,secret,maxBytes};
}
const fingerprint=(secret,value)=>createHmac('sha256',secret).update(value).digest('hex');
function readJSON(file) {
  const stat=fs.lstatSync(file);
  if(!stat.isFile() || stat.isSymbolicLink() || stat.size>MAX_FILE) fail();
  try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch{fail();}
}
function atomic(file,value) {
  const temp=file+'.'+process.pid+'.'+randomBytes(8).toString('hex')+'.tmp';
  let fd;
  try {
    fd=fs.openSync(temp,'wx',0o600);
    fs.writeFileSync(fd,JSON.stringify(value)+'\n');fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
    fs.renameSync(temp,file);
  } finally {if(fd!==undefined) fs.closeSync(fd);try{fs.unlinkSync(temp);}catch(e){if(e.code!=='ENOENT') throw e;}}
}
function seal(value,config,id) {
  const bytes=gzipSync(Buffer.from(canonicalDiscoveryJSON(value)));
  bounded('compressed-file',bytes.length,MAX_FILE/2);
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',config.secret,iv);
  cipher.setAAD(Buffer.from(JSON.stringify(['freefinder-discovery-state',1,config.source,id])));
  const body=Buffer.concat([cipher.update(bytes),cipher.final()]);
  return {v:1,iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),body:body.toString('base64')};
}
function open(envelope,config,id) {
  try {
    if(!object(envelope) || Object.keys(envelope).sort().join(',')!=='body,iv,tag,v' || envelope.v!==1) fail();
    const decode=(s,n)=>{if(typeof s!=='string' || s.length>MAX_FILE) fail();const b=Buffer.from(s,'base64');
      if(b.toString('base64')!==s || (n && b.length!==n)) fail();return b;};
    const decipher=createDecipheriv('aes-256-gcm',config.secret,decode(envelope.iv,12));
    decipher.setAAD(Buffer.from(JSON.stringify(['freefinder-discovery-state',1,config.source,id])));
    decipher.setAuthTag(decode(envelope.tag,16));
    const clear=Buffer.concat([decipher.update(decode(envelope.body)),decipher.final()]);
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(gunzipSync(clear,{maxOutputLength:MAX_STATE})));
  } catch {fail();}
}
function manifest(config) {
  let m;
  try{m=readJSON(path.join(config.dir,'manifest.json'));}catch(e){
    if(e.code!=='ENOENT') throw e;
    // A nonempty store with a lost manifest is not a fresh installation.
    try { if(fs.readdirSync(config.dir).length) fail(); }
    catch(error) {if(error.code!=='ENOENT') throw error;}
    return null;
  }
  const hash=v=>typeof v==='string' && HEX.test(v);
  if(!object(m)||![1,2].includes(m.version)||m.source!==config.source||!hash(m.digest)||!Array.isArray(m.parts)
    || (m.version===2 ? !Array.isArray(m.indexes) : m.indexes!==undefined) || !hash(m.root)) fail();
  const ids=[...m.parts,...(m.indexes||[])];
  if(ids.length>10000||new Set([m.root,...ids]).size!==ids.length+1||ids.some(v=>!hash(v))) fail();
  return m;
}

// Detached top-level entries keep a changed observation from re-encrypting
// every other post. Record contents and ordering are both authenticated.
function partition(payload,config) {
  const records=new Map(),indexes=new Map();
  const add=value=>{const json=canonicalDiscoveryJSON(value);if(typeof json!=='string') fail();
    const id=fingerprint(config.secret,json);records.set(id,value);return id;};
  // The root authenticates block order, including repeated identical blocks.
  // A single model receipt only changes its block and the small root.
  let indexBytes=0;
  const encode=(value,name)=>{
    if((name==='inFlight'||(!object(value)&&!Array.isArray(value))) &&
        Buffer.byteLength(canonicalDiscoveryJSON(value))<=4096) return {kind:'inline',value};
    const array=Array.isArray(value);
    if(!array&&!object(value)) return {kind:'value',ref:add(value)};
    const kind=array?'array':'object';
    const rows=array ? value.map(add)
      : Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,add(v)]);
    if(rows.length<=INDEX_ROWS) return array ? {kind,refs:rows} : {kind,entries:rows};
    const blocks=[];
    for(let i=0;i<rows.length;i+=INDEX_ROWS) {
      const block={kind,rows:rows.slice(i,i+INDEX_ROWS)},json=canonicalDiscoveryJSON(block);
      indexBytes=bounded('index',indexBytes+Buffer.byteLength(json),config.maxBytes);
      const id=fingerprint(config.secret,json);
      indexes.set(id,block);blocks.push(id);
    }
    return {kind,blocks};
  };
  const index=object(payload)?{version:2,kind:'object',entries:Object.entries(payload).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,encode(v,k)])}
    :{version:2,kind:'value',value:encode(payload)};
  const buckets=Array.from({length:64},()=>[]);
  for(const [id,value] of records) buckets[parseInt(id.slice(0,2),16)%64].push([id,value]);
  const packs=[];
  for(const bucket of buckets) {
    bucket.sort(([a],[b])=>a.localeCompare(b));let pack=[],size=0;
    for(const entry of bucket) {
      const length=Buffer.byteLength(canonicalDiscoveryJSON(entry));
      bounded('records',length,config.maxBytes);
      if(size+length>256*1024 && pack.length){packs.push(pack);pack=[];size=0;}
      pack.push(entry);size+=length;
    }
    if(pack.length) packs.push(pack);
  }
  return {index,packs,indexes,indexBytes};
}

export function loadDiscoveryState(source,options={}) {
  const config=configuration(source,options);
  try {
    const m=manifest(config);if(!m) return null;
    const records=new Map();let total=0;
    for(const id of m.parts) {
      const pack=open(readJSON(path.join(config.dir,id+'.json')),config,id);
      if(!Array.isArray(pack)||fingerprint(config.secret,canonicalDiscoveryJSON(pack))!==id) fail();
      total=bounded('records',total+Buffer.byteLength(canonicalDiscoveryJSON(pack)),config.maxBytes);
      for(const row of pack) {
        if(!Array.isArray(row)||row.length!==2||!HEX.test(row[0])||records.has(row[0])
          ||fingerprint(config.secret,canonicalDiscoveryJSON(row[1]))!==row[0]) fail();
        records.set(row[0],row[1]);
      }
    }
    const index=open(readJSON(path.join(config.dir,m.root+'.json')),config,m.root);
    const rootJSON=canonicalDiscoveryJSON(index);
    if(fingerprint(config.secret,rootJSON)!==m.root || index?.version!==(m.version===2?2:undefined)) fail();
    let indexBytes=bounded('index',Buffer.byteLength(rootJSON),config.maxBytes);
    const blocks=new Map();
    const expand=v=>{
      if(m.version!==2||!Array.isArray(v.blocks)||!v.blocks.length) fail();
      return v.blocks.flatMap(id=>{
        // Only the authenticated root determines which blocks may be opened.
        if(!blocks.has(id)){
          if(m.indexes[blocks.size]!==id) fail();
          const block=open(readJSON(path.join(config.dir,id+'.json')),config,id);
          const json=canonicalDiscoveryJSON(block);
          if(fingerprint(config.secret,json)!==id || !Array.isArray(block?.rows) ||
            !block.rows.length || block.rows.length>INDEX_ROWS) fail();
          blocks.set(id,{...block,size:Buffer.byteLength(json)});
        }
        const block=blocks.get(id);
        indexBytes=bounded('index',indexBytes+block.size,config.maxBytes);
        if(block.kind!==v.kind) fail();
        return block.rows;
      });
    };
    const get=id=>{if(!HEX.test(id)||!records.has(id)) fail();return records.get(id);};
    const pairs=entries=>{if(!Array.isArray(entries)||entries.some(e=>!Array.isArray(e)||e.length!==2||typeof e[0]!=='string')
      ||new Set(entries.map(e=>e[0])).size!==entries.length) fail();return entries;};
    const decode=v=>{
      if(v?.kind==='inline' && m.version===2) return v.value;
      if(v?.kind==='array') return (Array.isArray(v.refs)?v.refs:expand(v)).map(get);
      if(v?.kind==='object') return Object.fromEntries(pairs(v.entries??expand(v)).map(([k,id])=>[k,get(id)]));
      if(v?.kind==='value') return get(v.ref);fail();};
    const payload=index?.kind==='object'?Object.fromEntries(pairs(index.entries).map(([k,v])=>[k,decode(v)]))
      :index?.kind==='value'?decode(index.value):fail();
    const json=canonicalDiscoveryJSON(payload);
    if(blocks.size!==(m.indexes?.length||0)||fingerprint(config.secret,json)!==m.digest) fail();
    bounded('payload',Buffer.byteLength(json),config.maxBytes);
    return payload;
  } finally {config.secret.fill(0);}
}

export function saveDiscoveryState(source,payload,options={}) {
  const config=configuration(source,options);
  try {
    const json=canonicalDiscoveryJSON(payload);
    if(typeof json!=='string') fail();
    bounded('payload',Buffer.byteLength(json),config.maxBytes);
    const digest=fingerprint(config.secret,json),previous=manifest(config);
    // Validate the old state even for a no-op. A matching digest alone is not
    // evidence that all its pieces survived an interrupted checkout.
    if(previous) loadDiscoveryState(source,options);
    if(previous?.digest===digest) return {changed:false,source,digest,files:discoveryStateFiles(source,options)};
    const {index,packs,indexes,indexBytes}=partition(JSON.parse(json),config),parts=[];
    // The decoded reader also bounds packed records, including IDs. Check
    // both representations before replacing a usable manifest.
    bounded('pieces',packs.length+indexes.size,10000);
    bounded('index',indexBytes+Buffer.byteLength(canonicalDiscoveryJSON(index)),config.maxBytes);
    bounded('records',packs.reduce((size,pack)=>size+Buffer.byteLength(canonicalDiscoveryJSON(pack)),0),config.maxBytes);
    const at=new Date(options.now ?? Date.now()).toISOString();
    // Validate the per-file compressed ceiling as well, before touching the
    // workspace. A failed first save must not leave a manifest-less store.
    const prepared=[];
    const prepare=value=>{const id=fingerprint(config.secret,canonicalDiscoveryJSON(value));
      const file=path.join(config.dir,id+'.json');
      if(fs.existsSync(file)){const stored=open(readJSON(file),config,id);if(canonicalDiscoveryJSON(stored)!==canonicalDiscoveryJSON(value)) fail();}
      else prepared.push([file,seal(value,config,id)]);return id;};
    for(const pack of packs) parts.push(prepare(pack));
    const refs=Array.from(indexes.values(),prepare);
    const root=prepare(index);
    fs.mkdirSync(config.dir,{recursive:true,mode:0o700});
    for(const [file,envelope] of prepared)atomic(file,envelope);
    atomic(path.join(config.dir,'manifest.json'),{version:2,source,savedAt:at,digest,root,parts,indexes:refs});
    return {changed:true,source,digest,files:discoveryStateFiles(source,options)};
  } finally {config.secret.fill(0);}
}

export function discoveryStateFiles(source,options={}) {
  const config=configuration(source,options);
  try {const m=manifest(config);if(!m) return [];
    return ['manifest',m.root,...(m.indexes||[]),...m.parts].map(id=>path.relative(path.resolve(options.root||ROOT),path.join(config.dir,id+'.json')));
  }finally{config.secret.fill(0);}
}
export function listDiscoverySources(options={}) {
  const dir=path.join(options.root||ROOT,'source-state','discovery-work');
  try{
    for(const folder of [path.dirname(dir),dir]) if(!fs.lstatSync(folder).isDirectory()) fail();
    const entries=fs.readdirSync(dir,{withFileTypes:true});
    if(entries.some(e=>e.isSymbolicLink() || (e.isDirectory() && !SOURCE.test(e.name)))) fail();
    return entries.filter(e=>e.isDirectory()).map(e=>e.name).sort();
  }
  catch(e){if(e.code==='ENOENT') return [];throw e;}
}
