import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createCandidate} from '../scraper/vienna-promo-radar.js';
import {screenDiscoveryRows} from '../scraper/discovery-admission.js';
import {exactCampaignKey,groupVerifiedCampaigns} from '../scraper/discovery-campaign.js';
import {filterDuplicateDealsInRun,filterAlreadyQueuedDeals,validateAndDedupeDealsForSlack,buildPendingDealMessage,loadQueuedDealDuplicateKeys} from '../scraper/slack-notify.js';

const now=new Date('2026-12-16T12:05:00Z');
const fresh='2026-12-16T06:00:00Z';
const old='2026-06-01T04:35:12Z';
const later=(ms)=>new Date(+now+ms);
const item={title:'Gratis Kaffee in Wien',link:'https://news.google.com/rss/articles/123',
  sourceName:'Wiener Zeitung',sourceUrl:'https://press.example.at/',pubDate:fresh};
const pack={query:'wien gratis kaffee',category:'kaffee',required:[/kaffee/i]};
const campaign={id:'a',title:'Gratis Kaffee bei Kauf einer Torte',description:'Am 18.12.2026 gibt es in Wien einen Kaffee gratis bei Kauf einer Torte.',
  type:'gratis',category:'kaffee',brand:'Beispielcafé',address:'Testgasse 1, 1080 Wien',url:'https://cafe.example.at/aktion',source:'Lokaler Kalender',
  validOn:'2026-12-18'};
const copy={...campaign,id:'b',url:'https://events.example.at/angebote',source:'Kulturkalender'};
const church={id:'church-1',brand:'Kirche',title:'Gemeinde',source:'Kirchen Verzeichnis',url:'https://gemeinde.example.at/',
  type:'gratis',category:'kirche',pubDate:fresh,address:'Testgasse 1, 1080 Wien',expires:'So 10:00 Uhr'};
const news={...campaign,validOn:'',description:'In Wien gibt es einen Kaffee gratis bei Kauf einer Torte.',id:'vpr-123',source:'Vienna Promo Radar',originSource:'Google News RSS',pubDate:fresh,url:item.link};
const health=async finalUrl=>({status:200,finalUrl,dateHints:{},contentHints:{}});
test('news maker ignores missing, future, stale and unrelated headlines without assigning fallback discounts',()=>{
  assert.equal(createCandidate(item,pack,now).type,'gratis');
  assert.equal(createCandidate({...item,pubDate:'2026-11-31T12:00:00Z'},pack,now),null);
  assert.equal(createCandidate({...item,pubDate:'Wed, 16 Dec 2026 10:00:00 GMT'},pack,now).type,'gratis');
  assert.equal(createCandidate({...item,title:'2 für 1 beim Brunch in Wien'},pack,now).type,'bogo');
  for(const pubDate of ['',undefined,'unknown',old,'2026-12-17T10:00Z','2026-11-24T23:59:00+01:00'])
    assert.equal(createCandidate({...item,pubDate},pack,now),null,pubDate);
  assert.equal(createCandidate({...item,pubDate:'2026-11-25T01:00:00Z'},pack,now).type,'gratis');
  for(const title of ['Neueröffnung in Wien','Heiligabend im Grand Hotel','Schöne Angebote in Wien'])
    assert.equal(createCandidate({...item,title,description:'Andere Meldung Gratis Kaffee'},pack,now),null);
});

test('static directories and stale persisted RSS do not reach any URL inspection',async()=>{
  let inspected=0;
  const r=await validateAndDedupeDealsForSlack([church,{...church,source:'Freikirchen Wien',title:'Termine und Gottesdienste'},
    {...news,pubDate:old},{...news,pubDate:null},{...news,title:'Eröffnung am 18.12.',description:'Neue Filiale in Wien',type:'rabatt'}],
    {now,inspectDealUrlHealth:async url=>{inspected++;return health(url)}});
  assert.equal(inspected,0);
  assert.deepEqual(r.validation.report.discoveryScreen.counts,{directoryOnly:2,rssOld:1,rssUndated:1,rssMissingBenefit:1});
  assert.equal(r.validation.summary.total,0);
});

test('a newly announced free concert gets full validation even from the same directory',async()=>{
  const event={...church,title:'Weihnachtskonzert, Eintritt frei am 18. Dezember',description:'Kostenloses Weihnachtskonzert in Wien am 18.12.2026',
    expires:'2026-12-18',validOn:'2026-12-18',category:'kultur'};
  let inspected=0;
  const r=await validateAndDedupeDealsForSlack([church,event],{now,inspectDealUrlHealth:async url=>{inspected++;return health(url)}});
  assert.equal(inspected,1);
  assert.equal(r.validation.results.length,1);
  assert.equal(r.validation.results[0].deal.title,event.title);
  assert.equal(r.validation.results[0].decision.allowed,true,JSON.stringify(r.validation.results[0].decision.reasons));
});

test('negative checks expire, and changed evidence and all submissions are still processed',async()=>{
  const r=await validateAndDedupeDealsForSlack([news],{now,inspectDealUrlHealth:health});
  assert.equal(r.allowedDeals.length,0);
  const oldScreen=r.validation.report.discoveryScreen;
  assert.equal(Object.keys(oldScreen.retry).length,1);
  assert.equal(screenDiscoveryRows([news],later(1),oldScreen).selected.length,0);
  const unchanged=screenDiscoveryRows([news],later(1),oldScreen).report([]);
  assert.deepEqual(unchanged.retry,oldScreen.retry);
  assert.equal(screenDiscoveryRows([news],later(6*3600000),unchanged).selected.length,1);
  for(const change of [{title:'Gratis Cappuccino am 18.12.'},{url:'https://example.at/new'},{validOn:'2026-12-19'},
    {description:'Neue Bedingungen'},{address:'Neugasse 1'},{evidence:{proof:'fresh'}}])
    assert.equal(screenDiscoveryRows([{...news,...change}],later(1),oldScreen).selected.length,1);
  for(const protection of [{isBusiness:true},{campaignId:'abc'},{submissionId:'x'}, {forceKeep:true},
    {id:'community:x',originSource:'community-submission'}, {id:'business:x'}, {slackTs:'1'}, {approvedAt:fresh}])
    assert.equal(screenDiscoveryRows([{...church,...protection}],now).selected.length,1);
});

test('one approved-for-review candidate per matching campaign with original URLs preserved separately',async()=>{
  let calls=0;
  const r=await validateAndDedupeDealsForSlack([campaign,copy],{now,inspectDealUrlHealth:async u=>{calls++;return health(u)}});
  assert.equal(calls,2);
  assert.equal(r.validation.report.allowed.length,2,JSON.stringify(r.validation.report.blocked));
  assert.equal(r.allowedDeals.length,1);
  assert.equal(r.duplicateRemoved,1);
  const [kept]=r.allowedDeals;
  assert.equal(kept.url,kept.id==='a'?campaign.url:copy.url);
  assert.equal(r.validation.report.campaigns.length,1);
  assert.deepEqual(new Set(r.validation.report.campaigns[0].ids),new Set(['a','b']));
  const message=buildPendingDealMessage(kept,1,{},r.references.get(kept.id));
  assert.match(message,/2 Quellenmeldungen/);
  assert.equal(loadQueuedDealDuplicateKeys([{...campaign,slackTs:'1'}]).has(exactCampaignKey(copy)),true);
});

test('independent source validation prevents promoting invalid evidence',async()=>{
  const r=await validateAndDedupeDealsForSlack([campaign,copy],{now,inspectDealUrlHealth:async url=>({
    ...await health(url),invalid:url===campaign.url,reason:'inactive'})});
  assert.equal(r.allowedDeals.length,1);
  assert.equal(r.allowedDeals[0].id,copy.id);
  assert.deepEqual(r.validation.report.campaigns,[]);
});

test('exact grouping preserves branch, term, period, code, channel, social and submission variants',()=>{
  assert.ok(exactCampaignKey(campaign));
  assert.equal(exactCampaignKey({...campaign,validOn:'2026-02-31'}),'');
  for(const change of [{address:'Testgasse 2, 1080 Wien'},{address:'Wien'}, {validOn:''}, {validOn:'2026-12-19'},
    {price:3}, {promoCode:'MORE'}, {couponCode:'abcd'}, {channel:'app'}, {minimumSpend:5}, {membershipRequired:true},
    {type:'rabatt'}, {description:'Nur für Neukunden'}, {caption:'Ausgenommen Samstage'}, {expiryKind:'review-ttl'},
    {id:'community:123'},{isBusiness:true},{approvedAt:fresh},{slackTs:'1'},{conditions:'nur Mo'},{branches:['Wien']},
    {url:'https://notallowed@cafe.example.at/aktion'}])
    assert.equal(groupVerifiedCampaigns([campaign,{...copy,...change}]).deals.length,2,JSON.stringify(change));
});

test('older loose title matches cannot collapse structured offer variants',()=>{
  const existing={...campaign,couponCode:'CODE1',price:5};
  for (const change of [{couponCode:'CODE2'},{price:7},{conditions:'nur Mo'},{branches:['Wien West']}]) {
    const variant={...copy,couponCode:'CODE1',price:5,...change};
    for (const url of [variant.url,existing.url]) {
      const row={...variant,url};
      assert.equal(filterDuplicateDealsInRun([existing,row]).deals.length,2);
      assert.equal(filterAlreadyQueuedDeals([row],loadQueuedDealDuplicateKeys([{...existing,slackTs:'1'}])).deals.length,1);
      assert.equal(filterDuplicateDealsInRun([existing,{...row,id:existing.id}]).deals.length,1);
    }
  }
});

test('RSS queries use product alternatives and never create local evidence',async()=>{
  const {feedUrl}=await import('../scraper/vienna-promo-radar.js');
  const query=new URL(feedUrl('wien gratis burger pizza kebab aktion')).searchParams.get('q');
  assert.match(query,/Burger OR Pizza/);
  for (const title of ['Gratis Kaffee in Graz','Gratis Kaffee für 1500 Personen','Gratis Kaffee',
    'Gratis Kaffee in Wien abgesagt','Gewinnspiel in Wien – gratis Kaffee']) {
    assert.equal(createCandidate({...item,title},pack,now),null,title);
  }
  assert.equal(createCandidate({...item,title:'Gratis Kaffee in 1070'},pack,now).type,'gratis');
});
