import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runDiscovery } from './discover-vienna-merchants.mjs';
import rows from '../scraper/centre-merchant-sources.json' with { type: 'json' };
import { centreProfiles, centreSources, retailRotation, matchesRetailPost } from '../scraper/centre-merchant-catalog.js';
import { canonicalOfferUrl } from '../scraper/merchant-offer-discovery.js';
import { merchantCoverageWebsite, merchantCoverageProfile } from '../scraper/vienna-merchant-discovery.js';
import { selectRotatingFirecrawlTargets } from '../scraper/firecrawl-agent-utils.js';
import { searchFreshInstagramPosts } from '../scraper/firecrawl-search-utils.js';
import { selectCoverageAccounts } from '../scraper/instagram-source-scheduler.js';
import { selectInstagramFoodAccounts } from '../scraper/instagram-food-source-policy.js';
import { normalizeDeal, validateAndDedupeDealsForSlack } from '../scraper/slack-notify.js';

const now = new Date('2026-12-14T13:00:00Z');
const iso = now.toISOString();
const home = 'https://restaurant.example.at/';
const shop = 'https://shop.example.at/';
const food = { name:'Bistro', kind:'food', centres:['scs'], website:home };
const retail = { name:'Schuhwelt', kind:'retail', centres:['scs','donauzentrum'], website:shop, offerUrl:shop+'sale' };
const foodBody = '<article><h2>20 % Rabatt auf Pizza</h2><p>In Wien, bis 19.12.2026. Nur bei Abholung.</p></article>';
const shopBody = '<article><h2>20 % auf alle Winterschuhe</h2><p>Gültig bis 19.12.2026 in der Filiale im Donau Zentrum</p></article>';
const D = 'reviews/vienna-merchant-directory.json', W = 'reviews/vienna-merchant-website-state.json';
const O = 'reviews/vienna-merchant-offer-state.json', P = 'docs/power-scraper-report.json';
const queue = 'docs/deals-pending-vienna-websites.json';
async function simulate(sources, { files={}, merchants=[{name:'Bistro', website:home, observedAt:iso}], response, robots='' }={}) {
  const calls = [];
  files[D] = {generatedAt:iso, merchants};
  const report = await runDiscovery({ now, read:(file, fallback)=>files[file] || fallback,
    save:(file,data)=>{ files[file]=data; }, centreSources:sources, curatedPages:[], log:()=>{}, wait:async()=>{},
    fetchImpl:async()=>assert.fail('unexpected refresh'), fetchPage:async(url, hops, origin, allowed) => {
      calls.push(url);
      if (url.endsWith('robots.txt')) return {url,status:200,body:robots || 'User-agent: *\nAllow: /',headers:{}};
      if (!allowed(url)) throw new Error('Robots redirect policy deferred');
      return response?.(url, origin, allowed) || {url,status:200,body:url.startsWith(shop)?shopBody:foodBody,headers:{'content-type':'text/html'}};
    } });
  return {calls,report,files,deals:files[queue].deals};
}

test('curated data contains only pinned merchant pages and canonical profile links', () => {
  assert.equal(centreSources({}).length, rows.length);
  assert.equal(new Set(rows.map(r=>r.website)).size,rows.length);
  for (const row of rows) {
    assert.ok(['food','retail'].includes(row.kind));
    assert.ok(row.centres.length && row.centres.every(c=>['donauzentrum','scs'].includes(c)));
    if (row.instagram) {
      const ig = 'https://www.instagram.com/'+row.instagram+'/';
      assert.equal(merchantCoverageProfile(ig,'instagram'),ig);
      assert.equal(merchantCoverageWebsite(row.profileSource), row.profileSource);
    }
    if (row.kind==='retail') {
      assert.equal(row.branchProof.length,row.centres.length);
      assert.ok(row.branchProof.every(url=>url.startsWith('https://')&&!url.includes('westfield.com/')));
    } else {
      assert.ok(row.centres.every(c=>row.directoryIds[c].every(id=>/^\d+$/.test(id))));
      if (row.offerUrl) assert.equal(canonicalOfferUrl(row.offerUrl,row.website),row.offerUrl);
    }
  }
});

test('one page per merchant within the normal total, retail requires current proof and never becomes food', async () => {
  const {calls,files,report,deals}=await simulate([food,retail]);
  assert.deepEqual(calls.filter(url=>!url.endsWith('robots.txt')).sort(),[home,shop+'sale']);
  assert.equal(report.totalPageSlotsUsed,2);
  assert.equal(report.centreMerchants.coverage.scs.successful,2);
  assert.equal(deals.length,2);
  const item=deals.find(d=>d.originSource==='centre-retail-website');
  assert.equal(item?.category,'shopping');
  assert.equal(item?.needsReview,true);
  assert.equal(item?.approvedAt,undefined);
  assert.equal(files[O][retail.offerUrl].deals.length,0);
  assert.equal(deals.find(d=>d.originSource==='vienna-merchant-website').evidence.directoryLead.address,undefined);
  assert.equal(Object.keys(files).some(f=>/deals\.json|deal-map|slack/.test(f)),false);
  const repeat=await simulate([food,retail],{files,response:()=>({status:403,headers:{}})});
  assert.equal(repeat.deals.some(d=>d.category==='shopping'),false);
  assert.ok(!repeat.calls.includes(retail.offerUrl));
});

test('www aliases, cross-cache page pauses, Power and Retry-After also constrain OSM duplicates', async () => {
  const alias = 'https://www.restaurant.example.at/';
  const held = {status:'deferred',checkedAt:iso,httpStatus:503,recoveryVersion:1,retryAt:'2026-12-15T13:00:00Z'};
  for (const files of [{[O]:{[alias]:held}},{[W]:{[alias]:held}},{[P]:{sources:[{url:alias}]}},
    {[W]:{[alias+'other']:{...held,httpStatus:429}}},{[P]:{sources:[{url:alias+'news',pageCooldowns:{[alias]:{nextRetryAt:held.retryAt}}}]}}]) {
    const result=await simulate([food],{files});
    assert.deepEqual(result.calls,[]);
  }
});

test('ordinary Slack validation can review both types and deduplicates before delivery',async()=>{
  const {deals}=await simulate([food,retail]);
  const input=deals.map(deal=>normalizeDeal(deal,'vienna-websites'));
  const result=await validateAndDedupeDealsForSlack([...input,...input],{now,concurrency:1,
    inspectDealUrlHealth:async url=>({ok:true,status:200,checkedAt:iso,finalUrl:url,dateHints:{},contentHints:{}})});
  assert.deepEqual(result.allowedDeals.map(d=>d.id).sort(), input.map(d=>d.id).sort());
  assert.ok(result.allowedDeals.every(d=>!d.approvedAt && !d.slackTs));
});

test('a shop promotion mentioning only SCS remains a traceable lead outside the pending queue',async()=>{
  const {deals,report}=await simulate([retail],{response:url=>({
    url,status:200,body:url.startsWith(shop)?shopBody.replace('Donau Zentrum','SCS Vösendorf'):'',
    headers:{'content-type':'text/html'}})});
  assert.deepEqual(deals,[]);
  assert.equal(report.centreMerchants.rows[0].retailReview[0].scope,'scs-mentioned');
  assert.equal(report.centreMerchants.rows[0].retailReview[0].sourceUrl,retail.offerUrl);
});

test('duplicate offer URL uses stricter redirect checks, no candidates on redirect or robots exclusion', async () => {
  const offerUrl=home+'aktionen/';
  const site=()=>({[W]:{[home]:{checkedAt:iso,status:'ok',policyVersion:2,offerUrls:[offerUrl]}}});
  let guard;
  const {deals,calls}=await simulate([{...food,offerUrl}],{files:site(),response:(url,origin,allowed)=>{
    guard=[origin,allowed(url),allowed(url+'login'),allowed('https://www.westfield.com/')];
    return {status:200,url:url+'login',body:foodBody,headers:{'content-type':'text/html'}};
  }});
  assert.deepEqual(guard,[new URL(home).origin,true,false,false]);
  assert.deepEqual(calls,[home+'robots.txt',offerUrl]);
  assert.deepEqual(deals,[]);
  const denied=await simulate([{...food,offerUrl}],{files:site(),robots:'User-agent: *\nDisallow: /aktionen/'});
  assert.equal(denied.report.failedPages,1);
  assert.deepEqual(denied.deals,[]);
});

test('centre rotation replaces ordinary slots without increasing page or offer limits', async () => {
  const sources=Array.from({length:250},(_,i)=>({...food,website:'https://m'+i+'.example.at/', offerUrl:'https://m'+i+'.example.at/aktionen'}));
  const {calls,report}=await simulate(sources,{response:url=>({url,status:404,headers:{}})});
  assert.equal(report.totalPageSlotsUsed,report.pageSlotBudget);
  assert.equal(report.offerPagesAttemptedThisRun,Math.min(40, Math.floor(report.pageSlotBudget/5)));
  assert.equal(calls.length,2*report.totalPageSlotsUsed);
  assert.equal(new Set(calls).size,calls.length);
});

test('one own profile can fill a restaurant gap, never an old, ambiguous, blocked or unrelated link', () => {
  const site=rows.find(row=>row.kind==='food' && !row.instagram).website;
  const url='https://www.instagram.com/examplebistro/';
  const read=(proof={},blocked)=>centreProfiles('food',{[site]:{status:'ok',lastSuccessfulAt:iso,
    coverageLinkEvidence:{pageUrl:site,observedAt:iso,basis:'same-merchant-host-response',socialLinks:{instagram:[url]},...proof}}},
    now,blocked).find(p=>p.username==='examplebistro');
  assert.ok(read());
  assert.equal(read({observedAt:'2026-10-01T10:00:00Z'}),undefined);
  assert.equal(read({pageUrl:'https://other.example.at/'}),undefined);
  assert.equal(read({socialLinks:{instagram:[url,url]}}),undefined);
  assert.equal(read({basis:'legacy-homepage-response'}),undefined);
  assert.equal(read({},new Set(['examplebistro'])),undefined);
});

test('food focus cannot replace exclusions or rescan waiting periods', () => {
  const base={name:'Restaurant',category:'food',accountType:'merchant'};
  const featured={...base,username:'zzbistro',centreMerchant:{centres:['scs'],website:home}};
  const list=Array.from({length:100},(_,i)=>({...base,username:'restaurant'+i}));
  const {accounts,excluded}=selectInstagramFoodAccounts([...list,featured,{...featured,username:'ownerblocked',blockedByModeration:true}]);
  assert.ok(excluded.some(a=>a.username==='ownerblocked'));
  const config={foodAccountShare:1,maxAccountsPerRun:20};
  const picks=selectCoverageAccounts(accounts,config,{},now);
  assert.equal(picks.length,20);
  assert.ok(picks.some(p=>p.username===featured.username && !p.verifiedVienna));
  assert.ok(!selectCoverageAccounts(accounts,config,{accountPerformance:{zzbistro:{lastRunAt:iso}}},now)
    .some(p=>p.username===featured.username));
});

test('retail discovery retains old grocery rotation, never duplicates a target or exceeds four', () => {
  const profiles=centreProfiles('retail');
  const base=[profiles[0].url,...Array.from({length:7},(_,i)=>'seed'+i)];
  const seen=new Set();
  for(let i=0;i<profiles.length+8;i++){
    const targets=retailRotation(base,profiles,4,new Date(+now+i*86400000),selectRotatingFirecrawlTargets);
    assert.equal(new Set(targets).size,4);
    assert.equal(targets.length,4);
    targets.forEach(url=>seen.add(url));
  }
  for(const url of [...base,...profiles.map(r=>r.url)])assert.ok(seen.has(url));
});

test('retail search needs a named original owner and the verified caption must still match', async () => {
  const target='https://www.instagram.com/schuhwelt/';
  const posts=await searchFreshInstagramPosts({search:async()=>({web:['Schuhe','@schuhwelt on Instagram','@andere on Instagram'].map((title,i)=>({
    title,url:'https://www.instagram.com/p/ShopOffer00'+i+'/',description:'30 % Rabatt in Wien'}))})},
    target,{requireOwner:true,now});
  assert.deepEqual(posts.map(p=>p.ownerUsername),['schuhwelt']);
  const map=new Map([[target,'schuhwelt']]);
  const deal={ownerUsername:'schuhwelt',discoveryTarget:target,postCaption:'20 % in Wien',
    postVerification:{status:'verified-original-post',ownerUsername:'schuhwelt'}};
  assert.ok(matchesRetailPost(deal,map));
  for (const patch of [{ownerUsername:'andere'},{postCaption:'Vösendorf'}, {postCaption:'außer in Wien'}, {postVerification:{status:'timestamp-only'}}])
    assert.equal(matchesRetailPost({...deal,...patch},map),false);
});
