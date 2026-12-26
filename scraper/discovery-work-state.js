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
function readBytes(file) {
  const stat=fs.lstatSync(file);
  if(!stat.isFile() || stat.isSymbolicLink() || stat.size>MAX_FILE) fail();
  return fs.readFileSync(file);
}
function captureFiles() {
  return {remaining:MAX_STATE,files:new Map(),packs:new Map()};
}
function rememberBytes(file,bytes,proof) {
  if(proof?.files) {
    // Limit only the optional in-memory copy. Even a whitespace-padded
    // envelope still follows the original full verification path.
    proof.remaining-=bytes.length;
    if(proof.remaining<0) {proof.files=null;proof.packs=null;}
    else proof.files.set(file,bytes);
  }
}
function readJSON(file,proof) {
  const bytes=readBytes(file);
  rememberBytes(file,bytes,proof);
  try{return JSON.parse(bytes.toString('utf8'));}catch{fail();}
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
function seal(encoded,config,id) {
  const bytes=gzipSync(Buffer.from(encoded));
  bounded('compressed-file',bytes.length,MAX_FILE/2);
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',config.secret,iv);
  cipher.setAAD(Buffer.from(JSON.stringify(['freefinder-discovery-state',1,config.source,id])));
  const body=Buffer.concat([cipher.update(bytes),cipher.final()]);
  return {v:1,iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),body:body.toString('base64')};
}
function open(envelope,config,id,maxOutputLength=MAX_STATE) {
  try {
    if(!object(envelope) || Object.keys(envelope).sort().join(',')!=='body,iv,tag,v' || envelope.v!==1) fail();
    const decode=(s,n)=>{if(typeof s!=='string' || s.length>MAX_FILE) fail();const b=Buffer.from(s,'base64');
      if(b.toString('base64')!==s || (n && b.length!==n)) fail();return b;};
    const decipher=createDecipheriv('aes-256-gcm',config.secret,decode(envelope.iv,12));
    decipher.setAAD(Buffer.from(JSON.stringify(['freefinder-discovery-state',1,config.source,id])));
    decipher.setAuthTag(decode(envelope.tag,16));
    const clear=Buffer.concat([decipher.update(decode(envelope.body)),decipher.final()]);
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(gunzipSync(clear,{maxOutputLength})));
  } catch {fail();}
}

// Vienna HTTP bodies have their own bounded, authenticated storage. Only
// the original gzip value moves. A receipt, row version or URL is never
// inferred from the file name. Keep the revision used to capture these rows
// even if a future collector introduces another interpretation.
const VIENNA='vienna-websites';
const PAGE_REVISION='discovery-20261218-1';
const PAGE_LIMIT=2_500_000;
const PAGE_ENCODED_LIMIT=4*1024*1024;
function pageIdentity(row) {
  const {url,finalUrl,html,kind,type,owner,bodyHash}=row.item;
  const material={url,finalUrl,html,kind,type,owner,bodyHash};
  if(typeof url!=='string'||row.key!=='page:'+url||!HEX.test(html)||!HEX.test(bodyHash)
    ||row.version!==discoveryContentHash([PAGE_REVISION,material]))fail();
  return material;
}
function checkPageContent(content,item) {
  if(typeof content!=='string'||content.length>PAGE_ENCODED_LIMIT)fail();
  const compressed=Buffer.from(content,'base64');
  if(compressed.toString('base64')!==content)fail();
  let bytes;
  try {bytes=gunzipSync(compressed,{maxOutputLength:item.kind==='sitemap'?1_048_576:PAGE_LIMIT});}
  catch {fail();}
  if(createHash('sha256').update(bytes).digest('hex')!==item.html)fail();
  // Capture uses a Buffer for PDF / lossy UTF-8. Never substitute decoded
  // text for those original bytes, including for a conditional response.
  const text=bytes.toString('utf8');
  if(!(Buffer.from(text).equals(bytes)&&discoveryContentHash(text)===item.bodyHash)
      &&discoveryContentHash(bytes)!==item.bodyHash)fail();
}
function pageFile(config,id) {
  if(config.source!==VIENNA||typeof id!=='string'||!HEX.test(id))fail();
  return path.join(config.dir,id+'.json');
}
function pageValue(content) {
  return {kind:'vienna-page-gzip-v1',content};
}
function readPage(config,row) {
  const material=pageIdentity(row),ref=row.item.content;
  if(typeof ref==='string'){checkPageContent(ref,material);return ref;}
  if(!object(ref)||Object.keys(ref).join()!=='page')fail();
  const value=open(readJSON(pageFile(config,ref.page)),config,ref.page,PAGE_ENCODED_LIMIT);
  if(!object(value)||value.kind!=='vienna-page-gzip-v1'
      ||fingerprint(config.secret,canonicalDiscoveryJSON(value))!==ref.page)fail();
  checkPageContent(value.content,material);
  return value.content;
}
export function readViennaPageContent(row,options={}) {
  const config=configuration(VIENNA,options);
  try {return readPage(config,row);}
  finally {config.secret.fill(0);}
}

// The worker may write hundreds of checkpoints in a single slot. Only
// reuse a verified binding inside this private producer session. Reads for
// a 304, closing a row or publishing a Git snapshot always reopen the file.
const archiveProofs=new WeakMap();
function pageReferences(config,payload,session) {
  if(config.source!==VIENNA)return [];
  const ids=new Set(),proof=archiveProofs.get(session);
  for(const row of payload?.queue||[]) {
    const ref=row?.item?.content;
    if(ref==null||typeof ref==='string')continue;
    const file=pageFile(config,ref.page);
    if(!object(ref)||Object.keys(ref).join()!=='page')fail();
    if(proof?.dir===config.dir && proof.keys.get(row.version)===ref.page) {
      pageIdentity(row);
      const st=fs.lstatSync(file);
      if(!st.isFile()||st.size>MAX_FILE)fail();
    } else readPage(config,row);
    ids.add(ref.page);
  }
  return [...ids].sort();
}

export function archiveViennaPages(rows,options,session) {
  const config=configuration(VIENNA,options);
  try {
    // Archive only after a normal first atomic save. A failed migration
    // leaves that old manifest and its complete inline payload readable.
    if(!manifest(config))return;
    const proof=archiveProofs.get(session)??{dir:config.dir,keys:new Map()};
    if(proof.dir!==config.dir)fail();
    for(const row of rows) {
      const content=row.item?.content;
      if(!content)continue;
      if(typeof content!=='string') {
        if(proof.keys.get(row.version)!==content.page)readPage(config,row);
        proof.keys.set(row.version,content.page);
        continue;
      }
      const material=pageIdentity(row);
      checkPageContent(content,material);
      const encoded=canonicalDiscoveryJSON(pageValue(content));
      bounded('page',Buffer.byteLength(encoded),PAGE_ENCODED_LIMIT);
      const id=fingerprint(config.secret,encoded),file=pageFile(config,id);
      const replacement={...row.item,content:{page:id}};
      if(!fs.existsSync(file))atomic(file,seal(encoded,config,id));
      if(readPage(config,{...row,item:replacement})!==content)fail();
      row.item=replacement;
      proof.keys.set(row.version,id);
    }
    archiveProofs.set(session,proof);
  } finally {config.secret.fill(0);}
}
function manifest(config,proof) {
  let m;
  try{m=readJSON(path.join(config.dir,'manifest.json'),proof);}catch(e){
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
  // partition() only receives JSON.parse(canonicalDiscoveryJSON(payload)).
  // Each nested JSON value already has canonical key order. The new ID/value
  // tuples and packs wrap those values in arrays without creating new keys.
  const rowJSON=config.source==='meta-instagram'?JSON.stringify:canonicalDiscoveryJSON;
  const add=value=>{const json=rowJSON(value);if(typeof json!=='string') fail();
    const id=fingerprint(config.secret,json);records.set(id,json);return id;};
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
      indexes.set(id,json);blocks.push(id);
    }
    return {kind,blocks};
  };
  const index=object(payload)?{version:2,kind:'object',entries:Object.entries(payload).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,encode(v,k)])}
    :{version:2,kind:'value',value:encode(payload)};
  const buckets=Array.from({length:64},()=>[]);
  for(const [id,json] of records) buckets[parseInt(id.slice(0,2),16)%64].push([id,json]);
  const packs=[];
  for(const bucket of buckets) {
    bucket.sort(([a],[b])=>a.localeCompare(b));let pack=[],size=0;
    // Both elements are already encoded: the ID is always lowercase hex
    // and json is the exact canonical value used for the row fingerprint.
    // The historical split counts tuples only, the total includes separators.
    for(const [id,json] of bucket) {
      const entry='["'+id+'",'+json+']';
      const length=Buffer.byteLength(entry);
      bounded('records',length,config.maxBytes);
      if(size+length>256*1024 && pack.length){packs.push('['+pack.join(',')+']');pack=[];size=0;}
      pack.push(entry);size+=length;
    }
    if(pack.length) packs.push('['+pack.join(',')+']');
  }
  return {index,packs,indexes,indexBytes};
}

export function loadDiscoveryState(source,options={}) {
  return readState(source,options);
}

// These values come from JSON.parse, never from a caller's live objects.
// Skip a second sort only when *every* object is already in canonical order.
// Ambiguous numeric property order and legacy encodings use the old path.
function ordered(value) {
  if(value===null||typeof value!=='object') return true;
  if(Array.isArray(value)) return value.every(ordered);
  let previous;
  for(const key of Object.keys(value)){
    if((previous!==undefined && key<previous)||!ordered(value[key])) return false;
    previous=key;
  }
  return true;
}

// Only a successful authenticated read may populate this private per-run
// cache. A caller supplies an opaque session, never a proof or a digest.
const verifiedMedia = new WeakMap();
function previousRead(config,session) {
  const proof=verifiedMedia.get(session);
  return proof?.dir===config.dir && proof.maxBytes===config.maxBytes
    && proof.binding===fingerprint(config.secret,'instagram-checkpoint-session') ? proof : null;
}
function matchesRead(proof,dir) {
  if(!proof?.files || !proof.json) return false;
  for(const [file,bytes] of proof.files) {
    if(!bytes.equals(readBytes(path.join(dir,path.basename(file))))) return false;
  }
  return true;
}

function readState(source,options,proof) {
  const config=configuration(source,options);
  const instagram=source==='meta-instagram';
  try {
    const m=manifest(config,proof);if(!m) return null;
    const records=new Map();let total=0;
    for(const id of m.parts) {
      const file=path.join(config.dir,id+'.json');
      const checked=proof?.reuse?.packs?.get(id);
      let pack,encoded;
      // The remote reader below is bound to the same source and key. Only
      // identical authenticated ciphertext for this ID can reuse plaintext.
      if(checked && checked.bytes.equals(readBytes(file))) {
        rememberBytes(file,checked.bytes,proof);
        proof.packs?.set(id,checked);
        encoded=checked.json;
      } else {
        pack=open(readJSON(file,proof),config,id);
        if(!Array.isArray(pack)) fail();
        if(instagram && ordered(pack)) encoded=JSON.stringify(pack);
        else {
          encoded=canonicalDiscoveryJSON(pack);
          if(instagram) pack=JSON.parse(encoded);
        }
        if(fingerprint(config.secret,encoded)!==id) fail();
        proof?.packs?.set(id,{bytes:proof.files.get(file),json:encoded});
      }
      total=bounded('records',total+Buffer.byteLength(encoded),config.maxBytes);
      for(const row of pack??JSON.parse(encoded)) {
        if(!Array.isArray(row)||row.length!==2||!HEX.test(row[0])||records.has(row[0])
          ||(pack && fingerprint(config.secret,instagram?JSON.stringify(row[1]):canonicalDiscoveryJSON(row[1]))!==row[0])) fail();
        records.set(row[0],row[1]);
      }
    }
    const index=open(readJSON(path.join(config.dir,m.root+'.json'),proof),config,m.root);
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
          const block=open(readJSON(path.join(config.dir,id+'.json'),proof),config,id);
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
    const json=instagram && ordered(payload)?JSON.stringify(payload):canonicalDiscoveryJSON(payload);
    if(blocks.size!==(m.indexes?.length||0)||fingerprint(config.secret,json)!==m.digest) fail();
    bounded('payload',Buffer.byteLength(json),config.maxBytes);
    if(source===VIENNA)pageReferences(config,payload,options.viennaSession);
    if(proof) proof.digest=m.digest;
    if(instagram && options.mediaSession && proof?.files && proof.packs) {
      // Keep immutable canonical text only. Consumers get their own parsed
      // copy and can never change what a later receipt merge sees.
      proof.dir=config.dir;
      proof.maxBytes=config.maxBytes;
      proof.binding=fingerprint(config.secret,'instagram-checkpoint-session');
      proof.json=json;
      delete proof.reuse;
      verifiedMedia.set(options.mediaSession,proof);
    }
    return payload;
  } finally {config.secret.fill(0);}
}

// A publisher only needs to save again if the receipt merge changes the
// local payload. Bind the read to every validated byte, including the root,
// index blocks, file types and manifest. Never use a filesystem timestamp.
export function readInstagramPublicationState({root,key=process.env.DISCOVERY_STATE_KEY,mediaSession}) {
  const proof=captureFiles();
  const source='meta-instagram';
  const config=configuration(source,{root,key});
  let prior;
  try {prior=previousRead(config,mediaSession);}
  finally {config.secret.fill(0);}
  proof.reuse=prior;
  const state=readState(source,{root,key,mediaSession},proof);
  const confirm=()=>{
    if(!state) fail();
    if(!proof.files) return false;
    const config=configuration(source,{root,key});
    try {
      for(const [file,bytes] of proof.files) if(!bytes.equals(readBytes(file))) fail();
      return true;
    } finally {config.secret.fill(0);}
  };
  const remote=dir=>{
    if(prior) {
      const remoteConfig=configuration(source,{root:dir,key});
      try {
        if(matchesRead(prior,remoteConfig.dir)) return {state:JSON.parse(prior.json),digest:prior.digest};
      } finally {remoteConfig.secret.fill(0);}
    }
    const verified={reuse:proof};
    const value=readState(source,{root:dir,key},verified);
    return {state:value,digest:verified.digest};
  };
  return {state,digest:proof.digest,confirm,remote};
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
    const meta=source==='meta-instagram';
    const prior=meta && previous && previousRead(config,options.mediaSession);
    const matched=prior && previous.digest===prior.digest && matchesRead(prior,config.dir);
    const validated=matched ? prior : meta && previous && previous.digest!==digest ? captureFiles() : null;
    if(previous && !matched) readState(source,options,validated);
    const pages=pageReferences(config,payload,options.viennaSession);
    if(previous?.digest===digest) return {changed:false,source,digest,files:stateFiles(config,previous,pages,options)};
    const {index,packs,indexes,indexBytes}=partition(JSON.parse(json),config),parts=[];
    // The decoded reader also bounds packed records, including IDs. Check
    // both representations before replacing a usable manifest.
    bounded('pieces',packs.length+indexes.size,10000);
    const rootJSON=canonicalDiscoveryJSON(index);
    bounded('index',indexBytes+Buffer.byteLength(rootJSON),config.maxBytes);
    bounded('records',packs.reduce((size,pack)=>size+Buffer.byteLength(pack),0),config.maxBytes);
    const at=new Date(options.now ?? Date.now()).toISOString();
    // Validate the per-file compressed ceiling as well, before touching the
    // workspace. A failed first save must not leave a manifest-less store.
    const prepared=[];
    const prepare=encoded=>{const id=fingerprint(config.secret,encoded);
      const file=path.join(config.dir,id+'.json');
      // Identical bytes from this very save were already opened and checked,
      // including every row and the complete payload. Recheck the file before
      // reuse and still compare the exact canonical cleartext to the new pack.
      const checked=validated?.packs?.get(id);
      if(checked) {
        if(!checked.bytes.equals(readBytes(file))||checked.json!==encoded) fail();
      }
      else if(fs.existsSync(file)){const stored=open(readJSON(file),config,id);if(canonicalDiscoveryJSON(stored)!==encoded) fail();}
      else prepared.push([file,seal(encoded,config,id)]);return id;};
    for(const pack of packs) parts.push(prepare(pack));
    const refs=Array.from(indexes.values(),prepare);
    const root=prepare(rootJSON);
    fs.mkdirSync(config.dir,{recursive:true,mode:0o700});
    for(const [file,envelope] of prepared)atomic(file,envelope);
    const next={version:2,source,savedAt:at,digest,root,parts,indexes:refs};
    atomic(path.join(config.dir,'manifest.json'),next);
    return {changed:true,source,digest,files:stateFiles(config,next,pages,options)};
  } finally {config.secret.fill(0);}
}

function stateFiles(config,m,pages,options) {
  return ['manifest',m.root,...(m.indexes||[]),...m.parts,...pages]
    .map(id=>path.relative(path.resolve(options.root||ROOT),path.join(config.dir,id+'.json')));
}
export function discoveryStateFiles(source,options={}) {
  const config=configuration(source,options);
  try {const m=manifest(config);if(!m) return [];
    // Enumerate only references in the authenticated current root. The
    // publisher drops superseded parts from its Git index, never a live body.
    const pages=source===VIENNA
      ? [...new Set((readState(source,{...options,viennaSession:undefined}).queue||[])
          .map(row=>row.item?.content?.page).filter(Boolean))].sort() : [];
    return stateFiles(config,m,pages,options);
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
