import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {catalog,rotation,coverageRotation,merchantUrl,buildInstagramRoster} from './catalog.mjs';
import {isPublicIPv4,createReader,retryUntil} from './network.mjs';
import {readWebMerchant,reviewInstagram,instagramPostKey} from './signals.mjs';
import {runCoverage,saveCoverageResult,verifyNewReportPath} from './run.mjs';

const at=new Date('2026-12-03T17:00:00Z');
const shop={name:'Pizza Shop',kind:'restaurant',address:'Testgasse 21 1120 Wien',postcode:'1120',
  website:'https://pizzashop.at/',instagram:'pizzashop',sourceUrl:'https://www.openstreetmap.org/node/1'};
const directory={merchants:[shop]};
const t=catalog(directory)[0];

test('catalog requires an explicit Vienna venue, excludes Vorteilsclub and rotates distinct domains',()=>{
 assert.equal(t.addresses[0],shop.address);
 const result=catalog({merchants:[shop,{...shop,website:'https://vorteilsclub.wien.at/meine-vorteile/test'},
  {...shop,website:'https://outside.at',postcode:'2340',address:'Testgasse 21 2340 Mödling'},
  {...shop,website:'https://notdistrict.at',postcode:'1990',address:'Testgasse 21 1990 Wien'},
  {...shop,website:'https://wrongdistrict.at',postcode:'1230',address:'Testgasse 21 1120 Wien'},
  {...shop,website:'https://www.pizzashop.at/aktionen'}]});
 assert.equal(result.length,1);
 for(const u of ['https://vorteilsclub.wien.at/','https://pizzashop.at/checkout/','https://pizzashop.at/%2flogin','https://pizzashop.at/?paid=yes','https://127.0.0.1/','https://a.at:8443/','https://a.at@evil.at/','file:///etc/hosts'])
   assert.equal(merchantUrl(u),'',u);
 const big=Array.from({length:400},(_,i)=>({key:String(i)}));
 assert.equal(new Set([...rotation(big,'2026-12-03',100),...rotation(big,'2026-12-04',100)].map(x=>x.key)).size,200);
});

test('same merchant origin only, public IP pinned, robots, redirects and persisted limits',async()=>{
 for(const ip of ['0.0.0.0','127.0.0.1','169.254.169.254','100.64.1.1','192.0.2.1','10.0.0.1','198.18.0.1','::1'])assert.equal(isPublicIPv4(ip),false);
 assert.equal(isPublicIPv4('8.8.8.8'),true);
 const traffic=[];
 const r=createReader({targets:[t],spacing:0,limit:2,resolve:async()=> '8.8.8.8',
  request:async(u,ip,type)=>{
   traffic.push([u.href,ip,type]);
   if(type==='robots')return {status:200,body:'User-agent: *\nDisallow: /hidden'};
   return u.pathname==='/jump'?{status:302,body:'not followed'}:{status:429,retryAfter:'172800'};
  }});
 assert.equal((await r.read('https://outside.at/')).reason,'outside-registry-host');
 assert.deepEqual(await r.read('https://pizzashop.at/hidden'),{reason:'robots-disallowed'});
 assert.deepEqual(await r.read('https://pizzashop.at/jump'),{reason:'http-302',pageAttempted:true});
 assert.deepEqual(await r.read(t.url),{reason:'http-429',pageAttempted:true});
 assert.equal((await r.read('https://pizzashop.at/next')).reason,'page-limit');
 assert.ok(r.cooldowns['pizzashop.at']>Date.now()+864e5);
 assert.equal(traffic.length,3);
 assert.ok(traffic.every(x=>x[1]==='8.8.8.8'));
 const prior=createReader({targets:[t],cooldowns:r.cooldowns,resolve:()=>assert.fail('paused origin was not to be contacted')});
 assert.equal((await prior.read(t.url)).reason,'known-cooldown');
 assert.ok(retryUntil('Wed, 09 Dec 2026 12:00:00 GMT',864e5,+at)>+at+5*864e5);
 const privateOrigin=createReader({targets:[t],resolve:async()=> '169.254.169.254',request:()=>assert.fail('private IP must never be reached')});
 assert.equal((await privateOrigin.read(t.url)).reason,'non-public-dns');
});

test('web needs a concrete benefit plus literal validity or recurring schedule and an exact Vienna venue',()=>{
 const html=(caption,address=shop.address)=>`<body><header><a href="/aktionen/dezember">Aktionen</a><a href="https://elsewhere.at/aktionen">Andere</a></header><main><article><h2>${caption}</h2><p>Bestellung vor Ort.</p></article></main><footer>${address}</footer></body>`;
 const candidate=readWebMerchant(html('1+1 Pizza gratis – gültig vom 03.12.2026 bis 05.12.2026'),t,t.url,at);
 assert.equal(candidate.row.validUntil,'2026-12-05');assert.equal(candidate.row.address,shop.address);
 assert.deepEqual(candidate.next,['https://pizzashop.at/aktionen/dezember']);
 assert.equal(readWebMerchant(html('Pizza nur 7,90 €'),t,t.url,at).row,null);
 assert.equal(readWebMerchant(html('1+1 Pizza gratis nur am 03.12.2026','1020 Wien'),t,t.url,at).held.hold,'vienna-branch-not-confirmed');
 assert.equal(readWebMerchant(html('Gewinnspiel: 1+1 Pizza gratis'),t,t.url,at).row,null);
 assert.equal(readWebMerchant(html('1+1 Pizza gratis zur Eröffnung'),t,t.url,at).held.hold,'offer-period-not-verified');
});

test('shared domains with conflicting business names retain links without attributing an offer',()=>{
 const entries=[shop,{...shop,name:'Andere Bäckerei',postcode:'1230',address:'Bahngasse 8 1230 Wien'}];
 const shared=catalog({merchants:entries})[0];
 assert.equal(shared.ambiguousBusiness,true);
 const result=readWebMerchant(successBody,shared,shared.url,at);
 assert.equal(result.row,null);
 assert.equal(result.held.hold,'merchant-attribution-ambiguous');
 assert.deepEqual(result.next,['https://pizzashop.at/aktionen']);
 const chain=catalog({merchants:[shop,{...entries[1],name:shop.name}]})[0];
 assert.equal(chain.ambiguousBusiness,false);
 assert.equal(readWebMerchant(successBody,chain,chain.url,at).row.address,shop.address);
});

test('bounded rotation balances districts and categories, with persistent real-read ordering',()=>{
 const entries=['1010','1120','1230'].flatMap(district=>['cafe','bakery','restaurant'].flatMap(category=>
   [1,2,3].map(index=>({key:[district,category,index].join('-'),district,category}))));
 const first=coverageRotation(entries,'2026-12-03',3);
 assert.equal(new Set(first.map(row=>row.district)).size,3);
 const success=Object.fromEntries(first.map(row=>[row.key,{lastSuccessfulAt:at.toISOString(),lastAttemptAt:at.toISOString()}]));
 const second=coverageRotation(entries,'2026-12-03',3,success);
 assert.equal(new Set(second.map(row=>row.district)).size,3);
 for(const row of second)assert.notEqual(row.category,first.find(other=>other.district===row.district).category);
 assert.deepEqual(coverageRotation(entries,'2026-12-03',3,success),second);
 const locations=catalog({merchants:[shop,{...shop,address:'Bahngasse 8 1230 Wien',postcode:'1230',kind:'cafe'}]});
 assert.equal(locations[0].district,'multi-district');
 assert.equal(locations[0].category,'multi-category');
 assert.equal(locations[0].addresses.length,2);
});

const merchant=(host,options={})=>({...shop,name:host,website:'https://'+host+'/',instagram:'',...options});
const mockReader=request=>options=>createReader({...options,spacing:0,resolve:async()=> '8.8.8.8',request});
const successBody='<body><main><h1>1+1 Pizza gratis vom 03.12.2026 bis 05.12.2026</h1></main>'
  + '<a href="/aktionen">Aktion</a><a href="/aktionen#menu">Dieselbe Aktion</a><footer>Testgasse 21 1120 Wien</footer></body>';
const hoursAgo=hours=>new Date(+at-hours*3600e3).toISOString();
test('observations separate guards, actual requests, empty pages, live sources and duplicate links',async()=>{
 const directory={merchants:[merchant('readable.at'),merchant('filtered.at'),merchant('missing.at'),
   merchant('empty.at'),merchant('badaddress.at',{postcode:'',address:'Wien',website:''})]};
 const actual=[];
 const result=await runCoverage({directory,at,pages:6,readerFactory:mockReader(async(url,_ip,type)=>{
   if(type==='robots')return {status:200,body:url.hostname==='filtered.at'?'User-agent: *\nDisallow: /':'User-agent: *\nAllow: /'};
   actual.push(url.href);
   if(url.hostname==='missing.at')return {status:404};
   return {status:200,body:url.hostname==='empty.at'?'':successBody};
 })});
 assert.equal(result.report.web.pageRequests,4);
 assert.equal(new Set(actual).size,4);
 assert.equal(result.report.web.coverage.districts['1120'].attemptedPages,4);
 assert.equal(result.report.web.coverage.districts['1120'].readablePages,2);
 assert.equal(result.report.web.coverage.districts['1120'].notRequestedPages,1);
 assert.equal(result.report.web.coverage.districtCategories['1120/restaurant'].reviewCandidates,1);
 assert.equal(result.report.web.coverage.unknownDistrictRows,1);
 assert.equal(result.report.web.coverage.rowsWithoutEligibleWebsite,1);
 assert.equal(result.state.visits['filtered.at'],undefined,'a refused robots path creates no content-visit proof');
 assert.equal(result.state.visits['missing.at'].lastSuccessfulAt,undefined);
 assert.equal(result.state.visits['empty.at'].lastSuccessfulAt,undefined);
 assert.equal(result.state.visits['readable.at'].lastSuccessfulAt,at.toISOString());
 assert.equal(result.report.instagram.newInstagramApiRequests,0);
});

test('expired transient legacy failures become due while active and alias holds still win',async()=>{
 const directory={merchants:['retry.at','waiting.at','www.limited.at','www.paused.at','www.power.at','fresh.at','pages.at'].map(host=>merchant(host))};
 const actual=[];
 const deadline=new Date(+at+7*864e5).toISOString();
 const result=await runCoverage({directory,at,pages:10,
   state:{cooldowns:{'paused.at':Date.parse(deadline)},visits:{'retry.at':{lastSuccessfulAt:hoursAgo(96)}}},
   legacyState:{
     'https://retry.at/':{status:'deferred',reason:'Request timeout',checkedAt:hoursAgo(7)},
     'https://waiting.at/':{status:'deferred',reason:'Request timeout',checkedAt:hoursAgo(2)},
     'https://limited.at/':{status:'deferred',reason:'HTTP 429',checkedAt:hoursAgo(48),retryAt:deadline},
     'https://fresh.at/':{status:'ok',checkedAt:hoursAgo(2)},
     'https://pages.at/':{status:'ok',checkedAt:hoursAgo(96),offerUrls:['https://pages.at/aktionen']},
   },
   offerState:{'https://www.pages.at/aktionen/':{status:'deferred',reason:'HTTP 404',checkedAt:hoursAgo(7),retryAt:deadline}},
   powerReport:{sources:[{url:'https://power.at/',cooldown:{reason:'rate-limited',nextRetryAt:deadline}}]},
   readerFactory:mockReader(async(url,_ip,type)=>{
     actual.push([url.hostname,url.pathname,type]);
     if(type==='robots')return {status:404};
     return url.hostname==='retry.at'?{status:429,retryAfter:'777600'}:{status:200,body:successBody};
   }),
 });
 assert.deepEqual(new Set(actual.map(([host])=>host)),new Set(['retry.at','pages.at']));
 assert.equal(actual.some(([,pathname])=>pathname==='/aktionen'),false,'page hold applies across www aliases');
 assert.equal(result.report.web.legacyRecentlyCheckedDomainsExcluded,1);
 assert.equal(result.report.web.domainsWithKnownPause,4);
 assert.equal(result.state.visits['retry.at'].lastSuccessfulAt,hoursAgo(96),'rate-limit response does not renew historic evidence');
 assert.equal(result.state.visits['retry.at'].lastAttemptAt,at.toISOString());
 assert.equal(result.state.cooldowns['paused.at'],Date.parse(deadline));
 assert(result.state.cooldowns['retry.at']>=+at+9*864e5);
 const heldLater=await runCoverage({directory:{merchants:[merchant('www.retry.at')]},at:new Date(+at+864e5),
   state:result.state,pages:1,readerFactory:mockReader(()=>assert.fail('provider cooldown must block the alternate alias'))});
 assert.equal(heldLater.report.web.pageRequests,0);
 assert.equal(heldLater.state.cooldowns['retry.at'],result.state.cooldowns['retry.at']);
});

test('three-day cooldown applies only to actual successful pilot reads across future runs',async()=>{
 const entries=[merchant('already-read.at'),merchant('previous-failure.at'),merchant('www.held.at')];
 const until=+at+5*864e5;
 const first=await runCoverage({directory:{merchants:entries},at,pages:3,state:{cooldowns:{'held.at':until}},
   readerFactory:mockReader(async(url,_ip,type)=>{
     if(type==='robots')return {status:404};
     return url.hostname==='previous-failure.at'?{status:404}:{status:200,body:'<main>Heute keine Aktion.</main>'};
   })});
 assert.equal(first.report.web.pageRequests,2);
 assert.equal(first.state.visits['already-read.at'].lastSuccessfulAt,at.toISOString());
 assert.equal(first.state.visits['previous-failure.at'].lastSuccessfulAt,undefined);
 const secondAt=new Date(+at+864e5), reached=[];
 const second=await runCoverage({directory:{merchants:[...entries,merchant('new.at')]},at:secondAt,pages:5,state:first.state,
   readerFactory:mockReader(async(url,_ip,type)=>{
     if(type==='robots')return {status:404};
     reached.push(url.hostname);
     return {status:200,body:'<main>Heute keine Aktion.</main>'};
   })});
 assert.deepEqual(new Set(reached),new Set(['previous-failure.at','new.at']));
 assert.equal(second.report.web.pageRequests,2,'no same-visit repeats to fill unused page slots');
 assert.equal(second.report.web.pilotRecentlyReadDomainsExcluded,1);
 assert.equal(second.state.cooldowns['held.at'],until);
 const afterWindow=await runCoverage({directory:{merchants:[entries[0]]},at:new Date(+at+3*864e5),pages:1,state:second.state,
   readerFactory:mockReader(async(_url,_ip,type)=>type==='robots'?{status:404}:{status:200,body:'<main>Heute keine Aktion.</main>'})});
 assert.equal(afterWindow.report.web.pageRequests,1);
 assert.equal(afterWindow.report.web.pilotRecentlyReadDomainsExcluded,0);
});

test('300 content and 360 robots ceilings survive 16 concurrent workers and all unavailable hosts',async()=>{
 const directory={merchants:Array.from({length:400},(_,i)=>merchant('site-'+i+'.at'))};
 const ok=await runCoverage({directory,at,pages:300,readerFactory:mockReader(async(_url,_ip,type)=>
   type==='robots'?{status:404}:{status:200,body:'<main>Heute keine Aktion.</main>'})});
 assert.equal(ok.report.web.pageRequests,300);
 assert(ok.report.web.robotsRequests<=360);
 assert.equal(Object.keys(ok.state.visits).length,300);
 const blocked=await runCoverage({directory,at,pages:300,readerFactory:mockReader(async(_url,_ip,type)=>{
   assert.equal(type,'robots');
   return {status:403};
 })});
 assert.equal(blocked.report.web.pageRequests,0);
 assert.equal(blocked.report.web.robotsRequests,360);
 assert.deepEqual(blocked.state.visits,{});
 assert.equal(Object.keys(blocked.state.cooldowns).length,360);
});

test('report path is checked before work, and an atomic no-overwrite race still retains provider state',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'ff-coverage-report-'));
 try{
   const out=path.join(dir,'report.json'),stateFile=path.join(dir,'state.json');
   await verifyNewReportPath(out,stateFile);
   await assert.rejects(verifyNewReportPath(out,out),/different files/);
   const prior={report:{status:'completed'},state:{cooldowns:{'held.at':42},lastDailyDay:'2026-12-03'}};
   await saveCoverageResult(prior,{out,stateFile});
   assert.deepEqual(JSON.parse(await fs.readFile(out,'utf8')),prior.report);
   assert.deepEqual(JSON.parse(await fs.readFile(stateFile,'utf8')),prior.state);
   await assert.rejects(verifyNewReportPath(out,stateFile),{code:'EEXIST'});
   const duplicate={report:{status:'later'},state:{cooldowns:{'held.at':84},lastDailyDay:'2026-12-04'}};
   await assert.rejects(saveCoverageResult(duplicate,{out,stateFile,priorDailyDay:prior.state.lastDailyDay}),{code:'EEXIST'});
   assert.deepEqual(JSON.parse(await fs.readFile(out,'utf8')),prior.report);
   assert.deepEqual(JSON.parse(await fs.readFile(stateFile,'utf8')),{cooldowns:{'held.at':84},lastDailyDay:'2026-12-03'});
   assert.deepEqual((await fs.readdir(dir)).sort(),['report.json','state.json']);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});

test('Instagram is passive: verified Vienna merchants, recent original evidence, short-code dedup',()=>{
 const registry={accounts:[{username:'pizzashop',accountType:'merchant',viennaVerified:true},{username:'blocked',blockedByModeration:true}]};
 const roster=buildInstagramRoster({merchants:[shop,{...shop,instagram:'blocked'}]},registry);
 assert.equal(roster.length,1);
 const live={ownerUsername:'pizzashop',url:'https://www.instagram.com/reel/C0abcdeFg/',graphAccepted:true,sourceAccountType:'merchant',
   verifiedAt:'2026-12-03T09:30:00Z',sourcePublishedAt:'2026-12-03T08:30:00Z',caption:'1+1 Pizza gratis in Testgasse 21, 1120 Wien. Gültig vom 03.12.2026 bis 05.12.2026.'};
 assert.equal(instagramPostKey(live.url),'C0abcdeFg');
 const result=reviewInstagram(roster,{posts:[live,{...live,isRepost:true,url:'https://www.instagram.com/reel/C0bcdefG1/'}]},{at});
 assert.equal(result.rows.length,1);assert.equal(result.newInstagramApiRequests,0);
 assert.equal(reviewInstagram(roster,{posts:[live]},{at,known:[{url:'https://www.instagram.com/p/C0abcdeFg/?x=1'}]}).duplicates,1);
 assert.equal(reviewInstagram(roster,{posts:[{...live,caption:'1+1 Pizza gratis in Testgasse 21, 1120 Wien.'}]},{at}).held[0].reason,'offer-period-not-verified');
 assert.equal(reviewInstagram(roster,{posts:[{...live,verifiedAt:'2026-11-26T01:00:00Z'}]},{at}).usableCachedPosts,0);
});
