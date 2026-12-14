import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { lookupVenueHints,buildVenueHints } from '../scraper/vienna-search-catalog.js';

const now = new Date('2026-12-14T12:00:00Z');
const observedAt = '2026-12-12T00:00:00.000Z';
const venue = (number,fields={})=>({id:'node/'+number,sourceUrl:'https://www.openstreetmap.org/node/'+number,
  name:'Café Jasmin',kind:'cafe',address:'Kleine Gasse 3 1070 Wien',postcode:'1070',observedAt,...fields});
const row=venue(1);
const url='https://jasmin.at/';
const fromTags = tags=>buildVenueHints({merchants:[row]},{[row.id]:{tags}},observedAt);

test('OSM links are bound to an exact place and recent observation, preserving menu paths only on the merchant domain',()=>{
  const hints=fromTags({website:url,operator:'Never serialize', 'website:menu':url+'karte.pdf','menu:website':'https://third-party.at/karte'});
  assert.deepEqual(lookupVenueHints(row,{hints,now}),[{kind:'website',url},{kind:'menu',url:url+'karte.pdf'}]);
  assert.doesNotMatch(JSON.stringify(hints),/Never serialize|third-party/);
  for (const patch of [{name:'Jasmin'}, {sourceUrl:venue(2).sourceUrl},{address:'Kleine Gasse 4'},{reason:'moderated'}]) {
    assert.deepEqual(lookupVenueHints({...row,...patch},{hints,now}),[]);
  }
  for(const stamp of ['2025-12-01','2026-12-15','broken']) {
    assert.deepEqual(lookupVenueHints(row,{hints:{...hints,observedAt:stamp},now}),[]);
  }
});

test('rejects unsafe URLs, service platforms, unrelated profiles and redirects',()=>{
  for (const website of ['http://jasmin.at/','https://127.0.0.1/','https://foo.internal/','https://admin:pw@jasmin.at/',
    url+'login', url+'?token=redacted',url+'../deal','https://www.westfield.com/de/','https://vorteilsclub.wien.at/',
    'https://www.thefork.at/','https://www.instagram.com/p/ABC/','https://www.facebook.com/share/','https://lieferando.at/']) {
    assert.deepEqual(lookupVenueHints({...row,website},{now,hints:fromTags({website})}),[],website);
  }
  const hints=fromTags({website:'https://jasmin.eatbu.com/',url:'https://www.facebook.com/jasmin.at/',instagram:'jasmin.1070'});
  assert.deepEqual(lookupVenueHints(row,{now,hints}).map(x=>x.kind),['directory','social','instagram']);
});

test('exact names only, compatible kind and address, no ambiguous domains or generic names',()=>{
  const search=(target,...merchants)=>lookupVenueHints(target,{now,directory:{merchants}});
  const donor=venue(2,{website:url});
  assert.deepEqual(search(row,donor),[{url,kind:'website'}]);
  for (const change of [{name:'Café Jasminblüte'},{address:'Kleine Gasse 30 1070 Wien'},{postcode:'1080'},{kind:'restaurant'}]) {
    assert.deepEqual(search(row,{...donor,...change}),[]);
  }
  assert.deepEqual(search(row,donor,venue(3,{website:'https://other.at/'})),[]);
  assert.deepEqual(search({...row,name:'Wiener Würstelstand'},{...donor,name:'Wiener Würstelstand'}),[]);
  assert.deepEqual(search({...row,address:''},{...donor,website:url+'filialen/other'}),[{url,kind:'website'}]);
});

test('map evidence needs exact merchant, house number and compatible Vienna postcode',()=>{
  const exact={name:row.name,address:'Kleine Gasse 3, 1070 Wien',evidenceUrl:url,confidence:1};
  const find=patch=>lookupVenueHints(row,{now,places:{locations:[{...exact,...patch}]}});
  assert.deepEqual(find({}),[{url,kind:'website'}]);
  for (const fields of [{address:''},{confidence:0.5},{name:'Jasmin'},{address:'Kleine Gasse 3, 1080 Wien'}]) assert.deepEqual(find(fields),[]);
});

test('registry evidence is branch-bound, with no mentions or cross-host website profiles',()=>{
  const branch={...row,sourceIds:['source'],businessId:'brand',directoryObservedAt:observedAt};
  const source={id:'source',platform:'website',url,roles:['homepage'],branchIds:[row.id],lastSeenAt:observedAt,provenance:['directory-tag']};
  const evidence={basis:'same-merchant-host-response',observedAt,pageUrl:url,socialLinks:{instagram:['https://www.instagram.com/jasmin.at/']}};
  const find=(patch,link={})=>lookupVenueHints(row,{now,registry:{branches:[branch],businesses:[{id:'brand',name:row.name}],sources:[{...source,...patch}]},
    websites:{[url]:{status:'ok',coverageLinkEvidence:{...evidence,...link}}}});
  assert.deepEqual(find({}).map(r=>r.kind),['website','instagram']);
  for (const patch of [{branchIds:['node/2']},{provenance:['website-mention']},{blockedByModeration:true}]) assert.deepEqual(find(patch),[]);
  for (const patch of [{pageUrl:'https://other.at/'},{observedAt:'2026-04-01'},{socialLinks:{instagram:['first','second']}}]) assert.deepEqual(find({},patch),[{url,kind:'website'}]);
});

test('published hint catalog contains only dated attributed bounded public links, no contacts',()=>{
  const hints=JSON.parse(readFileSync(new URL('../reviews/vienna-search-hints.json',import.meta.url)));
  assert.match(hints.attribution,/OpenStreetMap/);
  assert.match(hints.licenseUrl,/openstreetmap.org\/copyright/);
  assert.equal(hints.observedAt,observedAt);
  assert.ok(Object.keys(hints.locations).length>0);
  for (const [id,entry] of Object.entries(hints.locations)) {
    assert.match(id,/^(?:way|node|relation)\/\d+$/);
    assert.deepEqual(Object.keys(entry).sort(),['key','links']);
    assert.match(entry.key,/^[a-f0-9]{20}$/);
    assert.ok(entry.links.length>0 && entry.links.length<=8);
    assert.equal(new Set(entry.links.map(i=>i.url)).size,entry.links.length);
    for(const lead of entry.links) {
      assert.deepEqual(Object.keys(lead).sort(),['kind','url']);
      assert.match(lead.url,/^https:\/\//);
      assert.doesNotMatch(lead.url,/westfield\.|[?#]|vorteilsclub\./i);
    }
  }
});
