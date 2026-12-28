import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recoveryTargets, recoveryMenuUrl } from '../scraper/vienna-recovery-targets.js';
import { locationKey } from '../scraper/vienna-location-research.js';

const now=new Date('2026-12-16T10:00:00Z');
const stamp=(days=0)=>new Date(+now-days*86400000).toISOString();
const url='https://beislblau.example/alt', page='https://www.beislblau.example/de/';
const home='https://www.beislblau.example/';
const offer=page+'aktionen', menu=page+'speisekarte/';
const merchant={id:'node/123',name:'Beisl Blau',kind:'restaurant',address:'Blaue Gasse 13',postcode:'1080',
  website:url,sourceUrl:'https://www.openstreetmap.org/node/123',observedAt:stamp(1)};
const key=locationKey(merchant);
const brand={name:merchant.name,kinds:['restaurant'],website:home,proof:home+'kontakt'};
const directory={merchants:[merchant]};
const links={basis:'same-merchant-host-response',pageUrl:page,observedAt:stamp(3),
  offerUrls:[offer,offer+'/'],menuUrls:[menu,menu.slice(0,-1)]};
const failure={status:'deferred',checkedAt:stamp(1),lastSuccessfulAt:stamp(2),policyVersion:2,
  failureKind:'page-unavailable',httpStatus:404,coverageLinkEvidence:links};
const base={url,merchant,row:failure,now,directory,inputs:{}};
const expected=[{kind:'canonical',url:page},{kind:'offer',url:offer},{kind:'menu',url:menu}];
const run=change=>recoveryTargets({...base,...change});
const withLinks=values=>({...failure,coverageLinkEvidence:{...links,...values}});

test('canonical www and path receipts rank ahead of replacements, offers and menus without changing inputs',()=>{
  const data={...base,inputs:{brands:[brand]}};
  const copy=structuredClone(data);
  assert.deepEqual(run(data),[expected[0],{kind:'replacement',url:home},...expected.slice(1)]);
  assert.deepEqual(data,copy);
  for(const pageUrl of [url.replace('https://','https://www.'),'https://beislblau.example/de']) {
    assert.deepEqual(run({row:withLinks({pageUrl,offerUrls:[],menuUrls:[]})}),[{kind:'canonical',url:pageUrl}]);
  }
  assert.deepEqual(run({row:withLinks({pageUrl:url+'/'})}),[]);
  assert.deepEqual(run({row:{...failure,coverageLinkEvidence:null,offerUrls:[offer],menuUrls:[menu]}}),[]);
});

test('coverage evidence is bound to the exact clock sequence and real merchant response',()=>{
  for(const patch of [{basis:'legacy-homepage-response'},{observedAt:null},{observedAt:'2026-11-31T12:00:00Z'},
    {observedAt:stamp(-1)},{observedAt:stamp(1)},{observedAt:stamp(45)},{observedAt:stamp(46)},
    {pageUrl:'https://branch.beislblau.example/'},{pageUrl:'https://beislblau.example.evil.test/'}]) {
    assert.deepEqual(run({row:withLinks(patch)}),[]);
  }
  for(const patch of [{lastSuccessfulAt:null},{lastSuccessfulAt:stamp(0)},{checkedAt:stamp(-1)},
    {policyVersion:1},{blocked:true},{centrePage:'food'},{recoveryProof:{}},{failureKind:'access-paused'},
    {httpStatus:401},{httpStatus:403},{httpStatus:429}]) assert.deepEqual(run({row:{...failure,...patch}}),[]);
  assert.deepEqual(run({row:withLinks({observedAt:stamp(44.99)})}),expected);
});

test('unknown, ambiguous, stale and reassigned merchant identities do not qualify',()=>{
  for(const m of [null,{...merchant,name:'Someone Else'},{...merchant,address:'Changed'},
    {...merchant,sourceUrl:'https://irrelevant.example/'},{...merchant,instagramConflict:true}]) {
    assert.deepEqual(run({merchant:m}),[]);
  }
  for(const observedAt of [stamp(45),stamp(-1),'']) {
    const m={...merchant,observedAt};
    assert.deepEqual(run({merchant:m,directory:{merchants:[m]}}),[]);
  }
  const other={...merchant,id:'way/4',name:'Other',website:home};
  for(const rows of [[],[merchant,other],[merchant,merchant]]) assert.deepEqual(run({directory:{merchants:rows}}),[]);
  for(const patch of [{addressConflict:true},{district:2}]) {
    assert.deepEqual(run({inputs:{index:{locations:{[merchant.id]:{key,...patch}}}}}),[]);
  }
  assert.deepEqual(run({inputs:{checks:{entries:{[key]:{status:'conflict'}}}}}),[]);
});

test('only safe, public HTML menu links on the first-party origin qualify',()=>{
  for(const suffix of ['menue','speisekarte/','our-menu/','unsere-speisekarte','mittagstisch/speisen','mittagsmen%C3%BC','menue.html','wochenkarte.php']) {
    assert.equal(recoveryMenuUrl(page+suffix,page),page+suffix);
  }
  const invalid=['https://beislblau.example/menu','https://other.example/menu',
    'https://user@www.beislblau.example/menu','http://www.beislblau.example/menu',menu,
    ...['account/menu','bestellen/menu','login/menu','konto/menu','auth/menu','jobangebote/menu',
    'checkout/menu','tracking/menu','api/menu','download/menu','catering/menu','login%2Fmenu',
    'menu?utm_source=x','menu#x','menu.pdf','menu.pdf/karte','..//menu','menu.json','menu%20','action',
    'wp-admin/menu','menue?','newsletter/subscribe/menu','menue#','%2e%2e/menu'].map(s=>page+s)];
  for(const raw of invalid) assert.equal(recoveryMenuUrl(raw,raw===menu?menu:page),'');
  for(const domain of ['westfield.at','at.westfield.com','instagram.com','lieferando.at','www.google.com',
    'www.yelp.at','opentable.at','x.com','localhost','192.168.0.1','host.internal','host.nip.io',
    'login.beislblau.example','shop.beislblau.example','admin.beislblau.example']) {
    const origin='https://'+domain+'/';
    assert.equal(recoveryMenuUrl(origin+'menu',origin),'');
    const m={...merchant,website:origin};
    assert.deepEqual(run({url:origin,merchant:m,directory:{merchants:[m]},row:withLinks({pageUrl:origin+'de'})}),[]);
  }
});

test('reject tracked, cross-origin and active benefit links and overlong link arrays',()=>{
  const invalid=[url+'/aktionen',page+'jobs/aktion',page+'aktionen?utm_source=test',page+'login/deals',
    page+'konto/deals',page+'angebote#x',page+'aktionen/einloesen',page+'deals.pdf',
    'https://beislblau.example/deals','https://other.example/aktionen'];
  assert.deepEqual(run({row:withLinks({offerUrls:invalid,menuUrls:Array(4).fill(menu)})}),[expected[0]]);
  assert.deepEqual(run({row:withLinks({offerUrls:Array(11).fill(offer),menuUrls:[url+'/menu']})}),[expected[0]]);
});

test('fresh 404/410 or unavailable sources use curated, same-host official replacements only',()=>{
  const row={...failure,coverageLinkEvidence:null};
  const replacement=[{kind:'replacement',url:home}];
  for(const [httpStatus,failureKind] of [[404,'page-unavailable'],[410,'page-unavailable'],[0,'source-unavailable']]) {
    assert.deepEqual(run({row:{...row,httpStatus,failureKind},inputs:{brands:[brand]}}),replacement);
  }
  for(const patch of [{name:'Other'},{kinds:['bar']},{proof:'https://other.example/'},{website:home+'login'},
    {proof:home+'proof?token=X'},{website:'https://other.example/',proof:'https://other.example/'}]) {
    assert.deepEqual(run({row,inputs:{brands:[{...brand,...patch}]}}),[]);
  }
  assert.deepEqual(run({row,inputs:{brands:[brand,brand]}}),[]);
  assert.deepEqual(run({row:{...row,httpStatus:0,failureKind:'policy-deferred'},inputs:{brands:[brand]}}),[]);
  assert.deepEqual(run({row,inputs:{index:{observedAt:stamp(3),locations:{[merchant.id]:{key,place:{name:merchant.name,website:home}}}}}}),[]);
});

test('verified replacement requires exact location and fresh address or telephone evidence',()=>{
  const row={...failure,coverageLinkEvidence:null};
  const verified={source:home+'kontakt',home,basis:'directory-address',at:stamp(2)};
  const digest='sha256:'+'1'.repeat(64);
  const phones={observedAt:stamp(6),locations:{[merchant.id]:{key,digest}}};
  const check=(patch={},extra={},slot=key)=>run({row,inputs:{checks:{entries:{[slot]:{at:stamp(1),
    status:'verified',home,verified:{...verified,...patch}}}},...extra}});
  const replacement=[{kind:'replacement',url:home}];
  assert.deepEqual(check(),replacement);
  for(const patch of [{basis:'hint'},{home:url},{source:url},{source:home+'login'},{at:stamp(45)},{at:stamp(0)}])
    assert.deepEqual(check(patch),[]);
  assert.deepEqual(check({}, {}, 'wrong-location'),[]);
  assert.deepEqual(check({basis:'unique-phone',digest},{phones}),replacement);
  assert.deepEqual(check({basis:'unique-phone',digest:'wrong'},{phones}),[]);
  assert.deepEqual(check({basis:'unique-phone',digest},{phones:{...phones,observedAt:stamp(121)}}),[]);
  assert.deepEqual(check({},{brands:[{...brand,website:home+'other'}]}),[]);
});

test('healthy homepages permit menus only, including fresh same-location OSM menu hints',()=>{
  const row={...failure,status:'ok',failureKind:undefined,httpStatus:200};
  const link=url+'/menu';
  const hints={schemaVersion:1,observedAt:stamp(1),locations:{[merchant.id]:{key,links:[
    {kind:'menu',url:link},{kind:'menu',url:'https://external.example/menu'},{kind:'website',url:url+'/speisekarte'}]}}};
  assert.deepEqual(run({row,inputs:{brands:[brand],hints}}),[expected[2],{kind:'menu',url:link}]);
  for(const patch of [{observedAt:stamp(45)},{locations:{[merchant.id]:{...hints.locations[merchant.id],key:'wrong'}}}]) {
    assert.deepEqual(run({row,inputs:{hints:{...hints,...patch}}}),[expected[2]]);
  }
});

test('only an exact verified 200 can renew an expired link, keeping time through transient errors',()=>{
  const row=withLinks({observedAt:stamp(46)});
  const proof={from:url,url:page,kind:'canonical',key,identity:true,httpStatus:200,at:stamp(3)};
  const ok={status:'ok',policyVersion:2,checkedAt:proof.at,lastSuccessfulAt:proof.at,recoveryProof:proof,
    coverageLinkEvidence:{basis:links.basis,pageUrl:page,observedAt:proof.at}};
  const check=record=>run({row,state:{[page]:record}});
  assert.deepEqual(check(ok),[expected[0]]);
  assert.deepEqual(check({...ok,status:'deferred',checkedAt:stamp(1),failureKind:'transient-source-error',httpStatus:503}),[expected[0]]);
  for(const patch of [{identity:false},{httpStatus:304},{at:stamp(46)},{at:stamp(-1)},
    {from:home},{url:home},{kind:'offer'},{key:'wrong'}]) {
    assert.deepEqual(check({...ok,recoveryProof:{...proof,...patch}}),[]);
  }
  for(const patch of [{lastSuccessfulAt:stamp(4)},{checkedAt:stamp(1)},{policyVersion:1},{dailyCache:{}},
    {coverageLinkEvidence:null},{coverageLinkEvidence:{...ok.coverageLinkEvidence,pageUrl:url}},{httpStatus:304},
    {status:'deferred',failureKind:'access-paused',httpStatus:403}]) assert.deepEqual(check({...ok,...patch}),[]);
  assert.deepEqual(run({row:{...row,coverageLinkEvidence:null},state:{[page]:ok}}),[]);
});
