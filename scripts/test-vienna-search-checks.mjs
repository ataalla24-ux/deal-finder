import test from 'node:test';
import assert from 'node:assert/strict';
import { runDiscovery } from './discover-vienna-merchants.mjs';
import { locationKey, readResearchInputs, researchLocations } from '../scraper/vienna-location-research.js';
import { readVenueData, reserveVenues, paths } from '../scraper/vienna-search-plan.js';
import { venuePhoneHash } from '../scraper/vienna-search-identity.js';

const start = Date.parse('2026-12-15T10:45:00.000Z');
const day = n => new Date(start + n * 86400000);
const directory = 'reviews/vienna-merchant-directory.json';
const accounts = 'docs/vienna-discovery-accounts.json';
const pending = 'docs/deals-pending-vienna-websites.json';
const websiteState = 'reviews/vienna-merchant-website-state.json';
const owner = n => 'offline-checks-'+n;
const home = 'https://jasmin1.at/';
const contact = home+'kontakt';
const title = '<title>Café Jasmin 1</title>';
const address = '<address>Kleine Gasse 1, 1020 Wien</address>';
const instagram = '<footer><a href="https://instagram.com/jasmin_wien/">Instagram</a></footer>';
const details = '<a href="/kontakt">Kontakt</a>';
const html = title + address + instagram;
const offer = '<section>Nur am 15.12.2026 50% Rabatt auf alle Pizzen in Wien</section>';
const row = id => ({id:'node/'+id,sourceUrl:'https://www.openstreetmap.org/node/'+id,kind:'cafe',name:'Café Jasmin '+id,
  address:'Kleine Gasse '+id, postcode:'1020', observedAt:day(-1).toISOString(), website:'',instagram:''});

function scene(merchants=[row(1)]) {
  const snapshot = {merchants,generatedAt:day(-1).toISOString()};
  const files = {
    [directory]:structuredClone(snapshot), [websiteState]:{},
    'docs/deal-moderation.json':{blockedUrls:[],hiddenDeals:[]}, 'docs/instagram-merchant-registry.json':{accounts:[]},
    [paths.checks]:{version:1,entries:{}}, [paths.plan]:{version:1,day:'1970-01-01',history:{},items:[]},
    [paths.web]:{version:1,entries:Object.fromEntries(merchants.map((merchant,i)=>[locationKey(merchant),
      {at:day(-1).toISOString(),urls:['https://jasmin'+(i+1)+'.at/']}]))},
  };
  const read = (file,fallback)=>structuredClone(files[file]??fallback);
  const checks=()=>files[paths.checks].entries[locationKey(merchants[0])];
  const reserve = n => {
    const plan = reserveVenues(readVenueData(read),day(n),'checks',owner(n));
    assert.ok(plan);
    files[paths.plan] = plan;
    return plan;
  };
  async function run(n,{body=html,robots='',robotStatus=200,robotHeaders={},status=200,headers={},token=owner(n),budget=200,redirect}={}) {
    const calls=[], waits=[], writes=[];
    const previous = process.env.VIENNA_WEBSITE_BUDGET;
    process.env.VIENNA_WEBSITE_BUDGET=String(budget);
    try {
      const report=await runDiscovery({read,now:day(n),checkOwner:token,centreSources:[],curatedPages:[],log:()=>{},
        save:(file,data)=>{writes.push(file); files[file]=structuredClone(data);},
        wait:async ms=>waits.push(ms),fetchImpl:async()=>assert.fail('unexpected Overpass read'),
        fetchPage:async (url,hops,origin,allow,validators,asPdf)=>{
          const robot=url.endsWith('/robots.txt');
          calls.push({url,robot,hops,origin,validators,asPdf,exact:allow?.(url),
            crossOrigin:allow?.('https://other.at/'),crossPath:allow?.(url+'unrelated')});
          return robot ? {url,status:robotStatus,body:robots,headers:robotHeaders}
            : {url:redirect || url,status,body,headers:{'content-type':'text/html; charset=utf-8',...headers}};
        }});
      assert.deepEqual(files[directory],snapshot);
      assert.deepEqual(files[pending].deals,[]);
      assert.equal(report.offerCandidates,0);
      assert.ok(report.totalPageSlotsUsed<=budget);
      assert.ok(writes.every(file=>[paths.checks,accounts,pending,'reviews/vienna-merchant-discovery-report.json',websiteState].includes(file)));
      assert.ok(calls.every(call=>call.origin===new URL(call.url).origin && call.exact && !call.crossOrigin && !call.crossPath));
      assert.ok(calls.every(call=>!call.asPdf && call.hops===0 && !Object.keys(call.validators||{}).length));
      return {report,calls,waits,urls:calls.map(c=>c.url),profiles:files[accounts].accounts,receipt:checks(),
        overlay:researchLocations(snapshot,readResearchInputs(read),day(n)).directory.merchants[0]};
    } finally {
      if (previous===undefined) delete process.env.VIENNA_WEBSITE_BUDGET;
      else process.env.VIENNA_WEBSITE_BUDGET=previous;
    }
  }
  return {files,reserve,run};
}

test('verified homepage becomes a website and IG discovery source only, with one shared page slot', async()=>{
  const {files,reserve,run}=scene();
  assert.equal(reserve(0).items.length,1);
  const {report,profiles,overlay,urls,waits,receipt}=await run(0,{body:html+offer});
  assert.deepEqual(urls,[home+'robots.txt',home]);
  assert.deepEqual(waits,[500]);
  assert.equal(report.totalPageSlotsUsed,1);
  assert.equal(report.sitesAttemptedThisRun,1);
  assert.equal(report.venueChecks.verified,1);
  assert.equal(receipt.verified.basis,'directory-address');
  assert.equal(overlay.researchSource,'verified-search');
  assert.equal(overlay.website,home);
  assert.equal(overlay.reviewedProfile.username,'jasmin_wien');
  assert.deepEqual(profiles.map(p=>p.username),['jasmin_wien']);
  assert.equal(profiles[0].verifiedVienna,false);
  assert.deepEqual(files[websiteState],{});
  assert.doesNotMatch(JSON.stringify(receipt),/Rabatt|Pizzen/);
  assert.deepEqual((await run(0)).urls,[]);
});

test('wrong branch, conflicting district and redirected pages cannot set a website or Instagram profile',async()=>{
  for(const options of [{body:html.replace('Gasse 1','Gasse 10')},{body:html.replace('1020','1030')},
    {redirect:home+'impressum'},{headers:{'content-type':'text/plain'}}]) {
    const {reserve,run}=scene();
    reserve(0);
    const {receipt,profiles,overlay}=await run(0,options);
    assert.ok(['deferred','conflict','unconfirmed'].includes(receipt.status));
    assert.ok(!receipt.verified);
    assert.deepEqual(profiles,[]);
    assert.equal(overlay.website,'');
    assert.equal(reserve(1).items.length,0);
  }
});

test('contact evidence joins two daily reservations on the same origin in either order',async()=>{
  for(const firstAddress of [false,true]) {
    const {reserve,run}=scene();
    reserve(0);
    const first = await run(0,{body:title+details+(firstAddress?address:instagram)});
    assert.equal(first.receipt.next,contact);
    assert.deepEqual(first.urls,[home+'robots.txt',home]);
    assert.deepEqual(first.profiles,[]);
    assert.equal(first.receipt.status,firstAddress?'verified':'pending');
    assert.equal(reserve(1).items.length,1);
    const next=await run(1,{body:title+(firstAddress?instagram:address)});
    assert.deepEqual(next.urls,[home+'robots.txt',contact]);
    assert.equal(next.report.totalPageSlotsUsed,1);
    assert.equal(next.receipt.verified.source,firstAddress?home:contact);
    assert.equal(next.receipt.linked.source,firstAddress?contact:home);
    assert.deepEqual(next.profiles.map(p=>p.username),['jasmin_wien']);
    assert.equal(next.overlay.website,home);
    assert.deepEqual(next.receipt.visited,[home,contact]);
  }
});

test('robots and Retry-After denial stop discovery and preserve host cooldown',async()=>{
  const retry={'retry-after':'3456000'};
  for (const options of [{robots:'User-agent: *\nDisallow: /'},{robotStatus:429,robotHeaders:retry},
    {robotStatus:200,robotHeaders:retry},{status:429,headers:retry}]) {
    const {reserve,run}=scene();
    reserve(0);
    const {report,receipt,profiles,urls}=await run(0,options);
    assert.equal(report.venueChecks.deferred,1);
    assert.equal(receipt.status,'deferred');
    assert.deepEqual(profiles,[]);
    assert.deepEqual(urls,options.status?[home+'robots.txt',home]:[home+'robots.txt']);
    if (!options.robots) {
      assert.equal(receipt.httpStatus,options.robotStatus||options.status);
      assert.ok(Date.parse(receipt.retryAt)>=+day(40));
    }
    assert.equal(reserve(1).items.length,0);
    assert.deepEqual((await run(1)).urls,[]);
  }
});

test('research uses only available page slots and a maximum of 20 distinct hosts',async()=>{
  for(const budget of [0,3,200]) {
    const {reserve,run}=scene(Array.from({length:60},(_,i)=>row(i+1)));
    assert.equal(reserve(0).items.length,50);
    const {calls,report}=await run(0,{budget,body:'<p>unconfirmed</p>'});
    const slots=Math.min(20,budget);
    assert.equal(report.totalPageSlotsUsed,slots);
    assert.equal(report.venueChecks.planned,slots);
    assert.equal(calls.length,2*slots);
    assert.equal(new Set(calls.map(c=>c.origin)).size,slots);
  }
});

test('mismatched reservation owner, missing current reservation or blocked source gets no transport', async()=>{
  const {files,reserve,run}=scene();
  assert.deepEqual((await run(0)).urls,[]);
  reserve(0);
  assert.deepEqual((await run(0,{token:'other-owner'})).urls,[]);
  files['docs/deal-moderation.json'].blockedUrls=[home];
  assert.deepEqual((await run(0)).urls,[]);
  assert.deepEqual((await run(1)).urls,[]);
});

test('a contact-bound unique phone digest corroborates the exact merchant without storing a phone',async()=>{
  const merchant={...row(1),address:''};
  const {files,reserve,run}=scene([merchant]);
  const digest=venuePhoneHash('+43 1 555 1234');
  const tel={key:locationKey(merchant),digest};
  files['reviews/vienna-search-phones.json']={observedAt:day(-1).toISOString(),locations:{[merchant.id]:tel}};
  reserve(0);
  const {receipt,profiles}=await run(0,{body:title+instagram+'<footer><a href="tel:015551234">Telefon</a></footer>'});
  assert.equal(receipt.verified.basis,'unique-phone');
  assert.equal(receipt.verified.digest,digest);
  assert.doesNotMatch(JSON.stringify(receipt),/015551234/);
  assert.deepEqual(profiles.map(p=>p.username),['jasmin_wien']);
});

test('two branches on a shared host use one check and cannot inherit each other’s evidence',async()=>{
  const sibling={...row(2),name:row(1).name};
  const {files,reserve,run}=scene([row(1),sibling]);
  files[paths.web].entries[locationKey(sibling)].urls=[home];
  assert.equal(reserve(0).items.length,2);
  const {report,profiles,urls}=await run(0);
  assert.equal(report.venueChecks.planned,1);
  assert.deepEqual(urls,[home+'robots.txt',home]);
  assert.equal(Object.keys(files[paths.checks].entries).length,1);
  assert.ok(profiles.every(p=>p.merchants.every(m=>m.sourceUrl===row(1).sourceUrl)));
});

test('same-host access hold or a second credible host prevents all new transport',async()=>{
  for (const kind of ['host hold','ambiguous host']) {
    const {files,reserve,run}=scene();
    if (kind==='host hold') files[websiteState]['https://www.jasmin1.at/news']={
      status:'deferred',checkedAt:day(-1).toISOString(),httpStatus:429,retryAt:day(3).toISOString()};
    else files[paths.web].entries[locationKey(row(1))].urls.push('https://cafejasmin1.at/');
    reserve(0);
    const {report,urls}=await run(0);
    assert.deepEqual(urls,[]);
    assert.equal(report.venueChecks.planned,0);
  }
});

test('a later profile block suppresses admission even when the website is verified',async()=>{
  const {files,reserve,run}=scene();
  reserve(0);
  const first=await run(0,{body:title+instagram+details});
  assert.equal(first.receipt.linked.username,'jasmin_wien');
  files['docs/instagram-merchant-registry.json'].accounts=[{username:'jasmin_wien',blockedByModeration:true}];
  reserve(1);
  const second=await run(1,{body:title+address});
  assert.equal(second.overlay.website,home);
  assert.deepEqual(second.profiles,[]);
});

test('conflicting profiles across a homepage and contact page remain unverified',async()=>{
  const {reserve,run}=scene();
  reserve(0);
  await run(0,{body:title+instagram+details});
  reserve(1);
  const result=await run(1,{body:html.replace('jasmin_wien','other_wien')});
  assert.equal(result.receipt.status,'conflict');
  assert.equal(result.overlay.website,'');
  assert.deepEqual(result.profiles,[]);
});

test('replaying the same owner on one Vienna day cannot consume tomorrow’s contact check',async()=>{
  for (const proof of [address,instagram]) {
    const {reserve,run}=scene();
    reserve(0);
    const first=await run(0,{body:title+details+proof});
    assert.equal(first.receipt.next,contact);
    const replay=await run(0);
    assert.deepEqual(replay.urls,[]);
    assert.equal(replay.report.totalPageSlotsUsed,0);
    assert.deepEqual(replay.receipt,first.receipt);
  }
});

test('a transient contact failure preserves earlier evidence and resumes after cooldown without redating it',async()=>{
  const {reserve,run}=scene();
  reserve(0);
  const first=await run(0,{body:title+address+details+'<a href="/impressum">Impressum</a>'});
  assert.equal(first.receipt.verified.source,home);
  reserve(1);
  const deferred=await run(1,{status:503});
  assert.equal(deferred.report.venueChecks.deferred,1);
  assert.deepEqual(deferred.urls,[home+'robots.txt',contact]);
  assert.ok(Date.parse(deferred.receipt.retryAt)>=+day(1)+6*3600000);
  assert.deepEqual(deferred.receipt.verified,first.receipt.verified);
  assert.deepEqual(deferred.receipt.visited,first.receipt.visited);
  assert.deepEqual(deferred.receipt.queue,first.receipt.queue);
  assert.equal(deferred.receipt.next,contact);
  assert.equal(deferred.overlay.website,home);
  assert.deepEqual(deferred.profiles,[]);
  assert.deepEqual((await run(1)).urls,[]);
  assert.equal(reserve(2).items.length,1);
  const resumed=await run(2,{body:title+instagram});
  assert.deepEqual(resumed.urls,[home+'robots.txt',contact]);
  assert.deepEqual(resumed.receipt.verified,first.receipt.verified);
  assert.deepEqual(resumed.profiles.map(p=>p.username),['jasmin_wien']);
});

test('private lookup failures count toward total failed pages without publishing candidate URLs',async()=>{
  const {reserve,run}=scene();
  reserve(0);
  const {report}=await run(0,{status:429,headers:{'retry-after':'120'}});
  assert.equal(report.status,'completed-with-errors');
  assert.equal(report.venueChecks.deferred,1);
  assert.equal(report.failedPages,1);
  assert.equal(report.successfulPages,0);
  assert.doesNotMatch(JSON.stringify(report),/jasmin1\.at/i);
});

test('profile of a different explicitly addressed branch cannot borrow the homepage identity',async()=>{
  for (const other of ['Andere Gasse 3, 1180 Wien','Andere Gasse 3, 1020 Wien']) {
    const {reserve,run}=scene();
    reserve(0);
    const first=await run(0,{body:title+address+details});
    assert.equal(first.receipt.verified.source,home);
    reserve(1);
    const result=await run(1,{body:title+'<address>'+other+'</address>'+instagram});
    assert.deepEqual(result.profiles,[],other);
    assert.ok(!result.receipt.linked,other);
  }
});
