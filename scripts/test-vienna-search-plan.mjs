import { test } from 'node:test';
import assert from 'node:assert/strict';
import { locationKey } from '../scraper/vienna-location-research.js';
import {
  paths, clockDay, validPlan, readVenueData, openVenues, reserveVenues, admitted,
  searchTerm, venueWebGroups, venueUrl, venueWebLeads,
} from '../scraper/vienna-search-plan.js';

const now = new Date('2026-12-14T22:59:59Z');
const next = new Date('2026-12-14T23:00:00Z');
const at = days => new Date(+now+days*86400000).toISOString();
const owner = 'offline-web-1234';
const reserve = (data, instant=now,role='web',token=owner)=>reserveVenues(data,instant,role,token);
function row(id=1,patch={}) {
  const district=id%24;
  return {id:'node/'+id,sourceUrl:'https://www.openstreetmap.org/node/'+id,kind:'cafe',name:'Café Jasmin '+id,
    address:district?'Kleine Gasse '+id:'',postcode:district?String(1000+district*10):'',
    observedAt:at(-1),website:'',instagram:'',...patch};
}
function fixture(merchants=Array.from({length:192},(_,i)=>row(i+1))) {
  return {directory:{merchants},inputs:{index:{},brands:[],moderation:{blockedUrls:[],hiddenDeals:[]},registry:{accounts:[]}},
    websites:{},registry:{},places:{},addresses:{},phones:{},hints:{},web:{version:1,entries:{}},checks:{version:1,entries:{}},
    plan:{version:1,day:'1970-01-01',history:{},items:[]}};
}

test('50 unique locations per Vienna day across 23 districts and unknown, shared between workers',()=>{
  const data=fixture();
  const plan=reserve(data);
  assert.ok(validPlan(plan,now));
  assert.equal(plan.items.length,50);
  assert.equal(new Set(plan.items.map(r=>r.id)).size,50);
  assert.deepEqual(new Set(plan.items.map(r=>r.district)),new Set(Array.from({length:24},(_,i)=>i)));
  assert.equal(Object.keys(plan.history).length,50);
  assert.equal(plan.items.filter(i=>i.web).length,12);
  for(const item of plan.items) assert.equal(plan.history[item.key],plan.day);
  assert.doesNotMatch(JSON.stringify(plan),/Jasmin|Kleine Gasse/);
  data.plan=plan;
  assert.equal(reserve(data),null);
  assert.equal(reserve(data,now,'web','second-worker'),null);
  assert.equal(reserve(data,now,'local','other-local'),null);
  const checks=reserve(data,now,'checks','second-worker');
  assert.deepEqual(checks.items,plan.items);
  assert.deepEqual(checks.history,plan.history);
  assert.equal(reserve({...data,plan:checks},now,'checks','third-worker'),null);
  assert.equal(admitted({...data,plan:checks},now,'checks','second-worker').length,50);
  assert.deepEqual(admitted(data,now,'web','wrong-owner'),[]);
  assert.deepEqual(admitted(data,now,'checks',owner),[]);
});

test('winter and summer day rollover uses Vienna midnight, and history prefers unvisited locations',()=>{
  assert.equal(clockDay(now),'2026-12-14');
  assert.equal(clockDay(next),'2026-12-15');
  assert.equal(clockDay(new Date('2026-07-14T22:00:00Z')),'2026-07-15');
  const data=fixture();
  data.plan=reserve(data,now,'local','local-first');
  const ids=new Set(data.plan.items.map(i=>i.id));
  assert.equal(validPlan(data.plan,next),false);
  assert.deepEqual(admitted(data,next,'local','local-first'),[]);
  const nextPlan=reserve(data,next);
  assert.equal(nextPlan.items.length,50);
  assert.equal(nextPlan.day,'2026-12-15');
  assert.ok(nextPlan.items.every(i=>!ids.has(i.id)));
  assert.equal(Object.keys(nextPlan.history).length,100);
});

test('malformed dates, owners, repeated items, oversized or corrupted ledgers fail closed',()=>{
  const data=fixture();
  for(const patch of [{version:0},{history:null},{history:[]},{history:'bad'},{day:'2026-02-31'},{day:'2026-12-15'}]) {
    assert.throws(()=>reserve({...data,plan:{...data.plan,...patch}}),JSON.stringify(patch));
  }
  assert.throws(()=>reserve(data,now,'admin'));
  assert.throws(()=>reserve(data,now,'web','short'));
  const plan=reserve(data), [first,second,...rest]=plan.items;
  for(const patch of [{items:[...plan.items,first]},{items:[first,first]},{items:[first,{...second,key:first.key},...rest]},
    {items:[{...first,key:'not-a-key'}]},{owners:null},{history:null},{createdAt:at(1)}]) {
    const bad={...plan,...patch};
    assert.equal(validPlan(bad,now),false,JSON.stringify(Object.keys(patch)));
    assert.throws(()=>reserve({...data,plan:bad}));
    assert.deepEqual(admitted({...data,plan:bad},now,'web',owner),[]);
  }
});

test('mandatory moderation and search history inputs must be readable objects',()=>{
  const data=fixture([]);
  const files={'docs/deal-moderation.json':data.inputs.moderation,'docs/instagram-merchant-registry.json':data.inputs.registry,
    [paths.web]:data.web,[paths.checks]:data.checks,[paths.plan]:data.plan,'reviews/vienna-merchant-directory.json':data.directory};
  const read=(name,patch)=>readVenueData((file,fallback)=>file===name?patch:files[file]??fallback);
  assert.deepEqual(read().directory,data.directory);
  assert.throws(()=>read('docs/deal-moderation.json',{}));
  assert.throws(()=>read('docs/instagram-merchant-registry.json',{}));
  for(const path of [paths.web,paths.checks]) for(const entries of [null,[],'bad']) {
    assert.throws(()=>read(path,{version:1,entries}),path+' '+String(entries));
  }
});

test('skip covered, stale, future, conflicted, moderated and unbound rows plus stale observations after reservation',()=>{
  const first=row(1), conflict=row(2);
  const data=fixture([first,conflict,row(3,{instagram:'jasmin.3'}),row(4,{website:'https://jasmin.at/'}),
    row(5,{instagramConflict:true}),row(6,{name:'Hidden Jasmin'}),row(7,{observedAt:at(-50)}),
    row(8,{observedAt:at(1)}),row(9,{sourceUrl:first.sourceUrl}),row(10,{name:' '})]);
  data.inputs.index={observedAt:at(-1),locations:{[conflict.id]:{key:locationKey(conflict),district:3}}};
  data.inputs.moderation.hiddenDeals=[{text:'Hidden Jasmin'}];
  assert.deepEqual([...openVenues(data,now).keys()],[first.id]);
  data.plan=reserve(data);
  assert.equal(admitted(data,now,'web',owner).length,1);
  for(const patch of [{name:'New name'},{address:'Other Street 4'},{kind:'restaurant'},{website:'https://jasmin.at/'},
    {observedAt:at(-46)},{instagram:'brand.new'}]) {
    const changed={...data,directory:{merchants:[{...first,...patch}]}};
    assert.deepEqual(admitted(changed,now,'web',owner),[],JSON.stringify(patch));
  }
});

test('bounded sanitized search terms and no more than four groups of three',()=>{
  const data=fixture();
  const all=[...openVenues(data,now).values()].map(v=>({...v,item:{web:true}}));
  const groups=venueWebGroups(all);
  assert.deepEqual(groups.map(g=>g.length),[3,3,3,3]);
  assert.equal(new Set(groups.flat().map(v=>v.key)).size,12);
  const venue=all[0];
  assert.equal(searchTerm({...venue,row:row(1,{name:'Café'})}),'');
  assert.equal(searchTerm({...venue,address:'',district:0}),'');
  assert.match(searchTerm({...venue,address:'',district:23}),/"1230"/);
  const term=searchTerm({...venue,row:row(1,{name:'Jasmin") OR site:other.at\n ( "Test'})});
  assert.equal(term.match(/"/g)?.length,4);
  assert.doesNotMatch(term,/site:|\n|\) OR|@/);
  assert.equal(venueWebGroups([{...venue,item:{web:false}}]).length,0);
});

test('recent queries, completed checks and failed follow-up waits are not immediate fresh work',()=>{
  const data=fixture([row(1),row(2),row(3),row(4)]);
  const [a,b,c,d]=data.directory.merchants.map(locationKey);
  data.web.entries[a]={at:at(-1),urls:[]};
  data.checks.entries[b]={at:at(-1)};
  data.checks.entries[c]={at:at(-1),next:'https://jasmin.at/',retryAt:at(1)};
  data.web.entries[d]={at:at(-2),urls:['https://jasmin.at/']};
  const plan=reserve(data);
  assert.deepEqual(plan.items.map(i=>i.key),[d,a]);
  assert.ok(plan.items.every(i=>!i.web));
});

test('directory snippets contribute host counts only and blocked URLs, posts and handles cannot enter leads',()=>{
  const r=row(1,{name:'Café Jasmin'});
  const data=fixture([r]);
  data.inputs.moderation.blockedUrls=['https://jasmin-blocked.at/'];
  data.inputs.registry.accounts=[{username:'jasmin_blocked',blockedByModeration:true}];
  const venue=openVenues(data,now).get(r.id);
  const urls=['https://firmen.wko.at/secret','https://www.herold.at/private-listing','https://herold.at/again',
    'https://www.firmenabc.at/another','https://www.westfield.com/jasmin','https://jasmin-blocked.at/',
    'https://instagram.com/jasmin_blocked/','https://www.instagram.com/p/ABC/','https://instagram.com/jasmin_wien/',
    'https://www.jasmin.at/','https://www.jasmin.at/','https://unrelated.at/','https://jasmin-thirteenth.at/'];
  const result=venueWebLeads(venue,urls.map(url=>({url,title:'Café Jasmin Wien',description:'do not store'})),now);
  assert.deepEqual(result.directories.sort(),['firmenabc.at','herold.at','wko.at']);
  assert.deepEqual(result.profiles,['jasmin_wien']);
  assert.deepEqual(result.urls,['https://www.jasmin.at/']);
  assert.doesNotMatch(JSON.stringify(result),/secret|private-listing|do not store|blocked|thirteenth/);
});

test('no URL admission for generic, irrelevant, incomplete or forged sources',()=>{
  const r=row(1,{name:'Café Jasmin'});
  const venue=openVenues(fixture([r]),now).get(r.id);
  for(const raw of ['http://jasmin.at/','https://www.herold.at/jasmin','https://jasmin.at/login',
    'https://www.westfield.com/jasmin','https://jasmin.at/?token=x','https://jasmin.at@other.at/']) {
    assert.equal(venueUrl(raw,r.name),'',raw);
  }
  for(const title of ['Café Jasmin Graz','Café Jasmin 1990','Café Jasminblüte Wien','Pizzeria Andere Wien']) {
    const result=venueWebLeads(venue,[{url:'https://jasmin.at/',title}],now);
    assert.deepEqual(result.urls,[],title);
  }
});

test('district deficits, changes and rotation share 50 slots and the same twelve web leads',()=>{
  const locations=Array.from({length:300},(_,i)=>row(1+i,{postcode:i<195?'1100':String(1010+10*(i%23)),
    ...(i<12?{directoryChange:'new-entry',firstObservedAt:at(-1)}:{})}));
  const data=fixture(locations);
  const a=reserve(data);
  assert.deepEqual(a,reserve(data));
  assert.equal(a.items.length,50);
  assert.equal(a.items.filter(r=>r.web).length,12);
  const slices=Object.groupBy(a.items,i=>i.allocation);
  assert.equal(slices.change.length,10);
  assert.equal(slices.change.filter(r=>r.web).length,3);
  assert.equal(slices.rotation.length,10);
  assert.equal(new Set(slices.rotation.map(i=>i.district)).size,10);
  assert.equal(slices.gap.length,30);
  assert.ok(slices.gap.filter(r=>r.district===10).length>=19);
  assert.ok(validPlan(a,now));
  const later=reserve({...data,plan:a},next);
  assert.ok(later.items.filter(i=>i.allocation==='change').every(i=>!a.history[i.key]));
  const empty=reserve(fixture());
  assert.equal(empty.items.filter(i=>i.allocation==='gap').length,40);
  assert.equal(empty.items.filter(i=>i.allocation==='rotation').length,10);
});
