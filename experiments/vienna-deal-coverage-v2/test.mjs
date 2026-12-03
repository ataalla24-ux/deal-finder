import test from 'node:test';
import assert from 'node:assert/strict';
import {catalog,rotation,merchantUrl,buildInstagramRoster} from './catalog.mjs';
import {isPublicIPv4,createReader,retryUntil} from './network.mjs';
import {readWebMerchant,reviewInstagram,instagramPostKey} from './signals.mjs';

const at=new Date('2026-12-03T17:00:00Z');
const shop={name:'Pizza Shop',kind:'restaurant',address:'Testgasse 21 1120 Wien',postcode:'1120',
  website:'https://pizzashop.at/',instagram:'pizzashop',sourceUrl:'https://www.openstreetmap.org/node/1'};
const directory={merchants:[shop]};
const t=catalog(directory)[0];

test('catalog requires an explicit Vienna venue, excludes Vorteilsclub and rotates distinct domains',()=>{
 assert.equal(t.addresses[0],shop.address);
 const result=catalog({merchants:[shop,{...shop,website:'https://vorteilsclub.wien.at/meine-vorteile/test'},
  {...shop,website:'https://outside.at',postcode:'2340',address:'Testgasse 21 2340 Mödling'},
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
 assert.equal((await r.read('https://pizzashop.at/hidden')).reason,'robots-disallowed');
 assert.equal((await r.read('https://pizzashop.at/jump')).reason,'http-302');
 assert.equal((await r.read(t.url)).reason,'http-429');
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
