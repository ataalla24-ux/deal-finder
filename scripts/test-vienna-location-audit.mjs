import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { auditLocations, locationKey, markDirectoryChanges, researchLocations, researchUrl } from '../scraper/vienna-location-research.js';

const now = new Date('2026-12-14T16:00:00Z');
const at = n=>new Date(+now+n*86400000).toISOString();
const website='https://klee.example/';
const key='ca23bdde-3699-4c80-a493-1191ed62626d';
const cafe=(n,values={})=>({id:'node/'+n,sourceUrl:'https://www.openstreetmap.org/node/'+n,name:'Café Klee',
  kind:'cafe',postcode:'',address:'Seegasse 2',observedAt:at(-2),website:'',instagram:'',...values});
const snapshot=(venue,add={})=>({observedAt:at(-2),locations:{[venue.id]:{key:locationKey(venue),district:3,
  place:{name:'Klee',id:key,website,match:'address'},...add}}});
function report(merchants, inputs={}, extra={}) {
  const registry={sources:[{id:'mention',platform:'instagram'}],branches:merchants.map(v=>({
    id:v.id,sourceIds:v.mention||v.instagram||v.website?['mention']:[]}))};
  return auditLocations({directory:{merchants},registry,websites:{},offers:{},power:{},scans:{},inputs,now,...extra});
}
test('candidate websites are tied to the exact location and are never treated as successful reads without matching evidence',()=>{
  const v=cafe(1),index=snapshot(v),inputs={index};
  const receipt={checkedAt:at(-1),status:'ok',lastSuccessfulAt:at(-1),researchLabel:v.name,
    researchWebsite:website,researchReference:key};
  const check=(r,patch={})=>report([{...v,...patch}],inputs,{websites:{[website]:r}}).rows[0];
  assert.equal(check(receipt).websiteRead,true);
  for (const delta of [{researchWebsite:''},{researchReference:'unknown'},{status:'error'},
    {lastSuccessfulAt:at(-46)},{checkedAt:at(1)},{lastSuccessfulAt:at(0)}])
    assert.equal(check({...receipt,...delta}).websiteRead,false);
  for (const patch of [{name:'Other'},{kind:'restaurant'},{address:'Seegasse 3'},{postcode:'1190'},{observedAt:at(-46)}])
    assert.equal(check(receipt,patch).website,'');
  for(const observedAt of [at(1),at(-121)])assert.equal(report([v],{index:{...index,observedAt}}).summary.website,0);
  assert.equal(report([v],{index,moderation:{blockedUrls:[website]}}).summary.website,0);
});
test('directory tags and site links are counted by branch, mentions and future or failed scans cannot close gaps',()=>{
  const merchants=[cafe(1,{mention:true}),cafe(2,{instagram:'klee.wien',postcode:'1010'}),
    cafe(3,{instagram:'klee.wien',postcode:'1160'}),cafe(4,{website}),cafe(5,{instagram:'blocked'})];
  const inputs={registry:{accounts:[{username:'blocked',blockedByModeration:true}]}};
  const check=checkpoint=>report(merchants,inputs,{scans:{sources:{'account:klee.wien':{checkpoint}}}}).summary;
  const good=check({lastSuccessfulAt:at(-1)});
  assert.equal(good.previouslyWithoutReference,0);
  assert.equal(good.withoutEligibleSource,2);
  assert.equal(good.withoutRecentRead,3);
  assert.equal(good.uniqueInstagram,1);
  assert.equal(good.instagramRead,2);
  assert.equal(good.districts.length,24);
  assert.equal(good.districts.reduce((sum,row)=>sum+row.locations,0),5);
  assert.doesNotMatch(JSON.stringify(good),/klee|Seegasse|node\//i);
  for(const checkpoint of [{lastSuccessfulAt:at(-46)},{lastSuccessfulAt:at(1)},
    {lastSuccessfulAt:at(-2),lastAttemptAt:at(-1)}]) assert.equal(check(checkpoint).instagramRead,0);
});
test('a change, opening date and initial import are distinguished, local dates validated',()=>{
  const initial={merchants:[cafe(1)]};
  assert.equal(markDirectoryChanges({},initial).merchants[0].directoryChange,undefined);
  const updated=markDirectoryChanges(initial,{generatedAt:at(-2),merchants:[cafe(1,{name:'Other'}),cafe(2),
    cafe(3,{openingDate:'2026-12-28'}),cafe(4,{openingDate:'2026-12-29'}),cafe(5,{openingDate:'2026-12-32'})]});
  const summary=report(updated.merchants).summary;
  assert.equal(summary.changedNames,1);
  assert.equal(summary.newEntries,3);
  assert.equal(summary.possibleOpenings,1);
});
test('conflicting addresses and unsafe links stay out of automatic collection',()=>{
  const v=cafe(1,{website,instagram:'klee.wien'});
  const data=report([v],{index:snapshot(v,{addressConflict:website})});
  assert.equal(data.summary.withoutEligibleSource,1);
  assert.equal(report([v],{moderation:{blockedUrls:['https://www.instagram.com/klee.wien/']}}).summary.instagram,0);
  for(const url of ['https://www.westfield.com/at','https://foo.westfield.at/','https://u:p@cafe.example/',
    'https://linktr.ee/kleewien','https://klee.example/login','https://klee.example/?token=1']){
    assert.equal(researchUrl(url),'');
    const venues=researchLocations({merchants:[cafe(1,{website:url})]}, {}, now).directory.merchants;
    assert.equal(venues[0].website,'');
  }
});
test('supplementary directory contacts do not survive a fresh directory without that tag',()=>{
  const v=cafe(1),index=snapshot(v,{place:null,contact:{observedAt:v.observedAt,instagram:'klee.wien',website}});
  assert.equal(report([v],{index}).summary.both,1);
  assert.equal(report([{...v,observedAt:at(-1)}],{index}).summary.withoutEligibleSource,1);
});
test('curated brand sources and index contain bounded public references with provenance',()=>{
  const read=file=>JSON.parse(readFileSync(new URL('../reviews/'+file,import.meta.url)));
  const index=read('vienna-place-index.json'), brands=read('vienna-brand-websites.json');
  assert.match(index.attribution.join(' '),/OpenStreetMap.*Stadt Wien.*Overture/);
  const host=u=>new URL(researchUrl(u)).hostname.replace(/^www\./,'');
  for (const [id,row] of Object.entries(index.locations)){
    assert.match(id,/^(node|way|relation)\/\d+$/);
    assert.match(row.key,/^[a-f0-9]{20}$/);
    if(row.district)assert.ok(Number.isInteger(row.district)&&row.district>=1&&row.district<=23);
    if(row.place)assert.ok(researchUrl(row.place.website),row.place.website);
    if(row.reviewed)brands.push(row.reviewed);
  }
  for(const b of brands){
    assert.equal(host(b.proof),host(b.website));
    if(b.instagram)assert.equal(host(b.instagramProof),host(b.website));
  }
});

test('Wild Bean Cafe is a brand source only for exact cafe entries and never proves branch participation',()=>{
  const brands=JSON.parse(readFileSync(new URL('../reviews/vienna-brand-websites.json',import.meta.url)));
  const url='https://www.bp.com/de_at/austria/home/produkte-und-services/fuer-sie/kaffee-und-genuss.html';
  const merchant=cafe(42,{name:'Wild Bean Cafe',postcode:'1110'});
  const lookup=(override={},more={})=>researchLocations({merchants:[{...merchant,...override}]},{brands,...more},now).directory.merchants[0];
  const found=lookup();
  assert.equal(found.website,url);
  assert.equal(found.researchSource,'official-brand');
  assert.equal(found.address,merchant.address);
  assert.equal(found.reviewedProfile,undefined);
  assert.equal(lookup({website}).website,website);
  for(const delta of [{name:'Bean Cafe'},{kind:'restaurant'},{brand:'Another brand'},{observedAt:at(-46)}])
    assert.equal(lookup(delta).website,'');
  assert.equal(lookup({}, {moderation:{blockedUrls:[url]}}).website,'');
});
