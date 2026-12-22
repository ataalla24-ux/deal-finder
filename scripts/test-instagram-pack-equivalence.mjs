import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {saveDiscoveryState,loadDiscoveryState} from '../scraper/discovery-work-state.js';

const hash=v=>createHash('sha256').update(v).digest('hex');
const key=hash('packed discovery writer reference');
const now=new Date('2026-12-22T11:11:11Z');
function fixture() {
  const values=Array.from({length:192},(_,i)=>({id:i,price:i/10,
    nested:[i%2===0,null,'Übergröße ☕\n\\ "\ud800',JSON.parse('{"ä":2,"2":3,"10":4,"__proto__":{}}')]}));
  // Tuple syntax costs 69 bytes, and the two string quotes add 2.
  for(const size of [256*1024-1,256*1024,256*1024+1]) values.push('a'.repeat(size-71));
  return {queue:values,again:[values[0]],empty:[],inFlight:{key:'test'},receipts:{
    'Zeile "1"':values[0],'ä':values[1],'01':'Wien'},extra:'ß'.repeat(2048)};
}

// Reference manifest hashes (including all ordered IDs) and exact records
// ceilings measured using the original v2 implementation in a81a1de3cc.
for(const [source,limit,manifestHash] of [
  ['meta-instagram',825725,'f6e2fb8ed38d3ceebcd8dec5448ee9fe28ebd96d81aa43656099e449e2800e1c'],
  ['merchant-web',825726,'c836cc44751db67a4a32414507587e18776373a5bc4e4f2230097e559552eff0'],
]) test(source+' keeps the exact v2 pack bytes, IDs and aggregate UTF-8 limit',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'discovery-pack-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const options={root,key,now,maxStateBytes:limit};
  const data=fixture();
  assert.throws(()=>saveDiscoveryState(source,data,{...options,maxStateBytes:limit-1}),
    {code:'DISCOVERY_STATE_CAPACITY',kind:'records',actual:limit,limit:limit-1});
  assert.deepEqual(fs.readdirSync(root),[]);
  const saved=saveDiscoveryState(source,data,options);
  assert.equal(hash(fs.readFileSync(path.join(root,saved.files[0]))),manifestHash);
  assert.deepEqual(loadDiscoveryState(source,options),data);
  assert.equal(saveDiscoveryState(source,data,options).changed,false);
});
