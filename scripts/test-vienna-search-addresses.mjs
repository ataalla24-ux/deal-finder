import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { locationKey } from '../scraper/vienna-location-research.js';
import { searchAddress, hasDirectoryAddress } from '../scraper/vienna-search-addresses.js';

const row = {id:'node/1',name:'Testhaus',kind:'cafe',address:'',postcode:''};
const index = (target, fields={}) => ({locations:{[target.id]:{
  key:locationKey(target),district:1,address:'Marktstraße 8 1010 Wien',
  distanceCm:700,nextCm:1400,...fields,
}}});

test('Complete directory addresses work alone and override proximity',()=>{
  const own = {...row,address:'Dr.-Karl-Lueger-Platz 4b, 1010 Wien'};
  assert.equal(searchAddress(own),'Dr.-Karl-Lueger-Platz 4b 1010 Wien');
  assert.equal(searchAddress(own,index(own)),searchAddress(own));
  assert.ok(hasDirectoryAddress(own));
  assert.equal(searchAddress({...row,address:'Lange Gasse 3–5/4',postcode:'1080'}),'Lange Gasse 3-5/4 1080 Wien');
  assert.equal(searchAddress({...row,address:'Lange Gasse 3',rotationDistrict:8}),'Lange Gasse 3 1080 Wien');
});

test('District-only completion requires a current identity and a real street number',()=>{
  const own = {...row,address:'Hoher Markt 8-9'};
  assert.equal(searchAddress(own),'');
  assert.equal(searchAddress(own,index(own)),'Hoher Markt 8-9 1010 Wien');
  assert.ok(hasDirectoryAddress(own,index(own)));
  assert.equal(searchAddress({...own,name:'New'},index(own)),'');
  assert.equal(searchAddress({...row,address:'Hoher Markt',postcode:'1010'}),'');
});

test('Unique nearby addresses are query hints, never own addresses',()=>{
  for (const address of ['', 'Wien','1010','1010 Wien']) {
    const target = {...row,address};
    assert.equal(searchAddress(target,index(target)),'Marktstraße 8 1010 Wien');
    assert.equal(hasDirectoryAddress(target,index(target)),false);
    assert.equal(searchAddress(target,{}),'');
  }
  for (const fields of [{name:'New'},{kind:'restaurant'},{address:'1010 Wien'},{postcode:'1010'},{id:'node/2'}]) {
    assert.equal(searchAddress({...row,...fields},index(row)),'');
  }
});

test('Reject close alternatives, excessive distance, conflicts and malformed hints',()=>{
  for (const fields of [
    {distanceCm:701,nextCm:2000},{distanceCm:-1},{nextCm:1399},
    {distanceCm:1,nextCm:1199},{nextCm:undefined},{distanceCm:'500'},
    {district:24},{district:2},{district:null},{key:'stale'},
    {address:'Andersgasse 1 1240 Wien'},{address:'1010 Wien'},{address:'Andersgasse 5'},
  ]) assert.equal(searchAddress(row,index(row,fields)),'');
  for (const fields of [
    {rotationDistrict:2},{conflict:true},{postcode:'1020'},{address:'1020 Wien'},
    {address:'Marktstraße 7 1010 Wien',postcode:'1020'},{address:'Marktstraße 7 1010 Wien',district:2},
  ]) {
    const target = {...row,...fields};
    assert.equal(searchAddress(target,index(target)),'');
  }
});

test('No fallback on partial or malformed data, ambiguous numbers or query operators',()=>{
  for (const address of [
    'Marktstraße', '9 1010 Wien','Marktstraße 0','Marktstraße 3, 5','Marktstraße 2/3/4',
    'Stand 5 1010 Wien','Wien 5 1010 Wien','a.test 4 1010 Wien','site:elsewhere 8',
    'Marktstraße 7\n1010 Wien','Marktstraße 9 1234 Wien','Marktstraße 7 1010 Berlin',{},
  ]) {
    const target = {...row,address};
    assert.equal(searchAddress(target,index(target)),'');
  }
});

test('Search index contains only attributed, bounded hints or district references',()=>{
  const file = new URL('../reviews/vienna-search-addresses.json',import.meta.url);
  const data = JSON.parse(readFileSync(file,'utf8'));
  assert.ok(data.attribution.some(t=>t.includes('Stadt Wien') && t.includes('CC BY 4.0')));
  assert.ok(data.attribution.some(t=>t.includes('OpenStreetMap') && t.includes('ODbL')));
  assert.ok(Object.keys(data.locations).length);
  for (const [id,hit] of Object.entries(data.locations)) {
    assert.match(id,/^(?:node|way|relation)\/[1-9]\d*$/);
    assert.match(hit.key,/^[a-f0-9]{20}$/);
    assert.ok(Number.isInteger(hit.district) && hit.district>=1 && hit.district<=23);
    assert.ok(Object.keys(hit).every(k=>['key','district','address','distanceCm','nextCm'].includes(k)));
    if (hit.address) {
      assert.equal(searchAddress(row,index(row,{...hit,key:locationKey(row)})),hit.address);
    } else {
      assert.deepEqual(Object.keys(hit).sort(),['district','key']);
    }
  }
});
