import { test } from 'node:test';
import assert from 'node:assert/strict';
import { districtSiteIndex, districtWebsiteEvidence } from '../scraper/vienna-district-evidence.js';
import { dailyCache } from '../scraper/vienna-daily-cache.js';
import { merchantPageObservation } from '../scraper/merchant-offer-discovery.js';
import { merchantFailureRecovery } from '../scraper/merchant-source-recovery.js';

const now = new Date('2026-12-30T12:15:00.000Z'), at = now.toISOString();
const yesterday = new Date(+now - 86400000).toISOString();
const url = 'https://restaurant.example/wien';
const merchant = { name:'Restaurant Wien', website:url, rotationDistrict:13, observedAt:yesterday,
  id:'node/3', sourceUrl:'https://www.openstreetmap.org/node/3', kind:'restaurant' };
const directory = { merchants:[merchant] };
const proof = (pageUrl=url, observedAt=at) => ({ pageUrl, observedAt, basis:'same-merchant-host-response',
  handles:[], offerUrls:[], socialLinks:{} });
function ok(pageUrl=url, checkedAt=at, extra={}) {
  return { status:'ok', policyVersion:2, checkedAt, lastSuccessfulAt:checkedAt, handles:[], offerUrls:[],
    coverageLinkEvidence:proof(pageUrl, checkedAt), homepageDeals:[], ...extra };
}
const evidence = row => districtWebsiteEvidence(directory, { [url]:row }, now)[13];

test('one latest homepage per exact URL, hints can recur and only aggregate counts leave the row',()=>{
  const second = 'https://second.example/';
  const data = { merchants:[merchant,{...merchant,name:' Restaurant Wien '},{...merchant,website:second}] };
  const state = {
    [url]:ok(url+'/',at,{homepageDeals:[{id:'secret-one', evidence:{checkedAt:yesterday}},{id:'secret-two'}]}),
    [second]:ok(second), 'https://unknown.example/':ok('https://unknown.example/')
  };
  const before = structuredClone(state);
  const rows = districtWebsiteEvidence(data,state,now);
  assert.equal(rows.length,24);
  assert.deepEqual(rows.flat(),rows[13]);
  assert.deepEqual(rows[13],[{url,status:'ok',candidates:2,at},{url:second,status:'ok',candidates:0,at}]);
  assert.deepEqual(rows[0],[]);
  assert.deepEqual(state,before);
});

test('same-day evidence observes Vienna midnight, DST and the asOf cutoff',()=>{
  const winter = '2026-12-29T23:00:00.000Z';
  assert.equal(evidence(ok(url,winter)).length,1);
  for (const stamp of ['2026-12-29T22:59:59.999Z','2026-12-30T12:15:00.001Z',
    '2026-12-30','2026-12-30T12:00:00+02:00','2026-11-60T12:00:00.000Z',null])
    assert.deepEqual(evidence(ok(url,stamp)),[]);
  const summer = new Date('2026-07-14T22:00:00.000Z');
  const late = ok(url,'2026-07-14T22:04:00Z');
  assert.equal(districtWebsiteEvidence(directory,{[url]:late},summer).flat().length,0);
  assert.equal(districtWebsiteEvidence(directory,{[url]:late},summer,new Date(+summer+300000))[13][0].at,
    '2026-07-14T22:04:00.000Z');
  assert.deepEqual(districtWebsiteEvidence(directory,{[url]:late},new Date(+summer-1),new Date(+summer+300000)).flat(),[]);
  assert.equal(districtWebsiteEvidence(null,null,new Date(NaN)).length,24);
});

test('conflicting assignments across aliases are excluded and no receipt is copied to another site',()=>{
  const alias = 'https://www.restaurant.example/wien/';
  for (const change of [{name:'Other'}, {rotationDistrict:7}, {rotationDistrict:0},
    {rotationDistrict:'13'}, {rotationDistrict:24}, {name:''}]) {
    const data = {merchants:[merchant,{...merchant,website:alias,...change},merchant]};
    const sites = districtSiteIndex(data);
    assert.equal(sites.get(url),0);
    assert.equal(sites.get(alias),0);
    assert.deepEqual(districtWebsiteEvidence(data,{[url]:ok(),[alias]:ok(alias)},now).flat(),[]);
  }
  assert.deepEqual(districtWebsiteEvidence(directory,{[alias]:ok(alias)},now).flat(),[]);
  assert.equal(evidence(ok(alias))[0].status,'ok');
  for(const other of [url+'/other','https://unrelated.example/wien',url+'?x=secret'])
    assert.equal(evidence(ok(other))[0].status,'incomplete');
});

test('no account URLs, query strings, fragments, credentials or sensitive paths in returned evidence',()=>{
  for(const website of [url+'?utm_source=secret',url+'#secret','https://user:pw@restaurant.example/',
    'https://restaurant.example/login','https://restaurant.example/%74oken/secret',
    'https://auth.example.at/','https://restaurant.example/sign-in',
    'https://127.0.0.1/','https://lan.local/', 'http://restaurant.example/',null]) {
    const data={merchants:[{...merchant,website}]};
    assert.equal(districtSiteIndex(data).size,0);
    assert.deepEqual(districtWebsiteEvidence(data,{[website]:ok(website)},now).flat(),[]);
  }
});

test('unverified source, missing parse, skip, planning and cached flags never count as a read',()=>{
  for(const extra of [{status:'planned'}, {status:'skipped'}, {skipped:true}, {planned:true},
    {cacheHit:true}, {fromCache:true}, {cached:true}, {cityPage:url}, {retailDeals:[]}, {deals:[]}])
    assert.deepEqual(evidence(ok(url,at,extra)),[]);
  for(const extra of [{policyVersion:1}, {coverageLinkEvidence:null}, {lastSuccessfulAt:yesterday},
    {coverageLinkEvidence:{...proof(),basis:'legacy-homepage-response'}}, {homepageDeals:undefined},
    {homepageDeals:[null]}, {incomplete:true}, {retryAt:yesterday}, {httpStatus:302}]) {
    const [item]=evidence(ok(url,at,extra));
    assert.equal(item.status,'incomplete');
    assert.equal(item.candidates,null);
  }
  const owner={...merchant,researchSource:'place-match',researchLabel:'Restaurant Wien',researchReference:'place-1'};
  const data={merchants:[owner]};
  const row=ok(url,at,{researchWebsite:url,researchLabel:owner.researchLabel,researchReference:'other-place'});
  assert.equal(districtWebsiteEvidence(data,{[url]:row},now)[13][0].status,'incomplete');
  row.researchReference='place-1';
  assert.equal(districtWebsiteEvidence(data,{[url]:row},now)[13][0].status,'ok');
});

test('real cache receipts distinguish a new byte-identical HTTP 200 from a validator-only 304',()=>{
  const task={url,homepageMerchant:merchant};
  const page={url,status:200,body:'<main>Willkommen im Restaurant Wien.</main>',
    headers:{etag:'"site-v1"','content-type':'text/html'}};
  const row=ok(url,yesterday);
  const old=dailyCache({task,now:new Date(yesterday)}).record(page,{...row,...merchantPageObservation(row)});
  assert.ok(old.dailyCache);
  assert.deepEqual(evidence(old),[]);
  const recheck=dailyCache({task,previous:old,now});
  const validation=recheck.reuse({url,status:304,headers:{}});
  assert.equal(validation.lastSuccessfulAt,at);
  assert.equal(evidence(validation)[0].reason,'stale-proof');
  assert.equal(evidence({...validation,httpStatus:304})[0].reason,'not-modified');
  assert.deepEqual(evidence(recheck.reuse(page)),[{url,status:'ok',candidates:0,at}]);
});

test('only allowlisted diagnostics distinguish access blocks, transport errors and incomplete reads',()=>{
  for(const [error,phase,status] of [
    [{message:'Robots policy deferred'},'robots','blocked'],
    [{httpStatus:403},'robots','blocked'], [{httpStatus:429},'page','blocked'],
    [{code:'ENOTFOUND'},'robots','failed'], [{message:'Request timeout'},'page','failed'],
    [{httpStatus:503},'page','failed'], [{message:'Merchant identity unconfirmed'},'parse','incomplete']
  ]) {
    const receipt=merchantFailureRecovery(error,undefined,now,true,phase);
    const [item]=evidence({status:'deferred',checkedAt:at,lastSuccessfulAt:yesterday,
      coverageLinkEvidence:proof(url,yesterday),...receipt,reason:'secret-host',homepageDeals:[{id:'old'}]});
    assert.equal(item.status,status);
    assert.equal(item.candidates,null);
    assert.equal(item.phase,phase);
    assert.doesNotMatch(JSON.stringify(item),/secret-host|old/);
  }
  const [unproven]=evidence({status:'deferred',checkedAt:at,failurePhase:'secret-phase'});
  assert.equal(unproven.status,'incomplete');
  assert.ok(!('phase' in unproven));
});

test('only observed districts contribute to the public summary and exact source lists stay local',async()=>{
  const {districtWebsites,districtReport,districtSummary}=await import('../scraper/vienna-district-rotation.js');
  const sites=districtWebsites(directory,{[url]:ok()},now);
  const accounts=Array.from({length:24},()=>[]);
  accounts[1].push({username:'cafe_test',status:'ok',posts:0,at});
  accounts[2].push({username:'cafe_unknown',status:'incomplete',posts:null,at});
  accounts[13].push({username:'cafe_down',status:'failed',posts:null,at});
  const coverage=districtReport(sites,undefined,accounts);
  assert.equal(coverage.covered,2);
  assert.equal(coverage.missing.length,21);
  assert.ok(coverage.missing.includes(2));
  assert.equal(coverage.rows[0].accountsWithoutPosts,1);
  assert.equal(coverage.rows[1].incomplete,1);
  assert.equal(coverage.rows[12].failed,1);
  assert.equal(coverage.rows[12].sitesWithoutCandidates,1);
  const summary=districtSummary({day:'2026-12-30',...coverage});
  assert.match(summary,/2\/23 Bezirke/);
  assert.doesNotMatch(JSON.stringify(coverage)+summary,/example|cafe_|username|https:/);
});
