import test from 'node:test';
import assert from 'node:assert/strict';
import { buildConfig, normalizeGraphMediaItem } from '../scraper/meta-instagram-deals.js';
import { automaticSlackOfferAssessment, filterDiscoveryDeals } from '../scraper/deal-discovery-policy.js';
import { graphFoodPriceOffer, instagramFoodPriceOffer } from '../scraper/instagram-food-price-offers.js';
import { publicationTitleIssue } from '../scraper/offer-title-utils.js';
import { buildSlackMessage, normalizeDealWithGraphEvidence, validateAndDedupeDealsForSlack } from '../scraper/slack-notify.js';

const now = new Date('2026-12-30T19:00:00Z');
const config = buildConfig({}, now);
const check = (rows, extra = {}) => validateAndDedupeDealsForSlack(rows, {
  now, inspectDealUrlHealth: async url => ({ok:true, status:200, finalUrl:url, dateHints:{}, contentHints:{}}), ...extra
});
const post = { id:'18007332009030366', username:'firstonewien', timestamp:'2026-12-30T10:20:18Z',
  permalink:'https://www.instagram.com/reel/Dhka_MPCfYX/' };
const first = 'Frohes Neues Jahr 2026! 🔥 3 Shawarmas um 10€ / 3 شاورما بـ 10 يورو بس 🔥 📅 28 Dez - 01 Jan 📍 FIRST ONE - Sechshauser Str. 58, 1150 Wien';
const lunch = 'All You Can Eat in Wien ab 15,90 €?! 🍣 Mittagsaktion: 15,90 € pro Person (Mo–Do, 11–16 Uhr, außer Feiertage) 🥢 Regulär: 22,90 € pro Person 📍 Zushi Market – Donau-City-Straße 13D, 1220 Wien';
function collect(caption, patch = {}, at = now) {
  const raw = {...post,caption,...patch};
  const context = {sourceType:'account',sourceName:'@'+raw.username,account:{username:raw.username,accountType:'merchant'}};
  const {deal} = normalizeGraphMediaItem(raw,context,config,at);
  return deal && normalizeDealWithGraphEvidence(deal, 'meta-instagram', new Map());
}

test('dated low-price bundles quote the whole bundle and survive both discovery and Slack checks', async () => {
  for (const phrase of ['3 Shawarmas um 10 €','2 Pizzen für 9,90 €','2 Burger für 8 EUR','2 Cappuccinos um 4 €']) {
    const row = collect(phrase + ' in Wien vom 28.12. bis 31.12.2026');
    assert.ok(row, phrase);
    assert.equal(row.title, phrase);
    assert.equal(row.offerKind,'low-price');
    assert.equal(row.category,'essen');
    assert.equal(filterDiscoveryDeals([row],{automatic:true}).deals.length,1);
    const result = await check([row]);
    assert.equal(result.allowedDeals.length,1,JSON.stringify(result.validation.report));
    assert.match(buildSlackMessage(result.allowedDeals[0],1), /Preis-Tipp \(kein Rabatt behauptet\)/);
  }
});

test('ambiguous New Year caption is a Slack question and cannot receive unchecked approval',async()=>{
  const row=collect(first);
  assert.equal(automaticSlackOfferAssessment(row).reason,'offer-year-conflict');
  const result=await check([row]);
  assert.equal(result.allowedDeals.length,1);
  assert.match(buildSlackMessage(result.allowedDeals[0],1),/Neujahrsgruß/);
  const approval=await check([row],{communityApproval:true});
  assert.equal(approval.allowedDeals.length,0);
  assert.match(approval.validation.results[0].decision.reasons.join(' '),/offer-year-conflict/);
  assert.equal(automaticSlackOfferAssessment(collect(first.replace('2026!','2027!'))).status,'pass');
});

test('a saved Graph row without new classifier fields gets the same year warning before any rescan', async () => {
  const row=normalizeDealWithGraphEvidence({
    id:'meta-ig-'+post.id, source:'Instagram', originSource:'Meta Instagram Business Discovery',
    url:post.permalink, sourcePublishedAt:post.timestamp, sourcePublishedAtSource:'instagram-graph-timestamp',
    caption:first, description:first, title:'3 Shawarmas um 10 € / 3 شاورما بـ 10 يورو بس',
    brand:'First One',category:'wien',type:'rabatt',promotionEvidence:'um 10€',
    validFrom:'2026-12-28T00:00:00.000Z',validUntil:'2027-01-01T23:59:59.999Z',
  }, 'meta-instagram', new Map());
  const result=await check(filterDiscoveryDeals([row],{automatic:true}).deals);
  assert.equal(result.allowedDeals.length,1);
  const draft=result.allowedDeals[0];
  const saved=JSON.stringify(draft);
  const card=buildSlackMessage(draft,1);
  assert.equal(card.split('\n')[0],'*1. 3 Shawarmas um 10 €*');
  assert.match(card,/Preis-Tipp.*kein Rabatt behauptet/);
  assert.match(card,/Aktionsjahr unklar/);
  assert.doesNotMatch(card,/Startet am:|Gültig bis:|Gefundene Gültigkeit:/);
  assert.equal(JSON.stringify(draft),saved);
  assert.equal(buildSlackMessage({...draft,editedInSlack:true,title:'Geprüfter Titel'},1).split('\n')[0],'*1. Geprüfter Titel*');
  assert.match(card,/Vor der Freigabe prüfen.*Neujahrsgruß/s);
  assert.equal((await check(result.allowedDeals,{communityApproval:true})).allowedDeals.length,0);
});

test('two Graph originals for one explicit lunch comparison produce one card with the terms intact',async()=>{
  const originals=[
    ['17999837700089386','DhkqAYvo3cb','12:31:26'],
    ['18444866629199322','DhkqUoCIs43','12:34:19'],
  ].map(([id,code,time])=>collect(lunch,{id,username:'zushimarket',timestamp:'2026-12-30T'+time+'Z',
    permalink:'https://www.instagram.com/reel/'+code+'/'}));
  for (const row of originals) {
    assert.ok(row);
    assert.equal(publicationTitleIssue(row),'');
    assert.equal(row.title,'All You Can Eat mittags 15,90 € statt 22,90 € pro Person');
    assert.match(row.promotionEvidence,/15,90 €.*Mo–Do, 11–16 Uhr, außer Feiertage.*22,90 € pro Person/);
    assert.ok(buildSlackMessage(row,1).includes(row.promotionEvidence));
    assert.ok(buildSlackMessage({...row,description:'All You Can Eat'},1).includes(row.promotionEvidence));
    assert.equal(row.description,lunch);
    assert.equal(automaticSlackOfferAssessment(row).status,'pass');
  }
  const result=await check(originals);
  assert.equal(result.allowedDeals.length,1,JSON.stringify(result.validation.report));
  assert.equal(result.duplicateRemoved,1);
  assert.equal((await check(result.allowedDeals,{communityApproval:true})).allowedDeals.length,1);
});

test('ordinary menu and buffet prices, mixed products, units and false comparisons do not supply a deal',()=>{
  for (const caption of [
    'All You Can Eat in Wien ab 20,90 € pro Person.',
    'Buffet in Wien Mo–Do 12,90 € pro Person, Fr–So 14,90 € pro Person',
    'Mittagsmenü 12,90 € inklusive Suppe und Nachspeise, Montag bis Freitag in Wien',
    '3 Shawarmas um 10 € in Wien', '2 Pizzen für 25 € in Wien bis 31.12.2026',
    lunch.replace('22,90','15,90'), lunch.replace('22,90','13,90'), lunch.replace('ab 15,90','ab 12,90'),
    lunch.replace('22,90 € pro Person','22,90 € pro Tisch'), lunch.replace('Regulär','Abends'),
    lunch.replace('Regulär','Abendbuffet regulär'), lunch.replace('Mo–Do','Kinder Mo–Do'),
    lunch.replace('15,90 € pro Person','ab 15,90 € pro Person'),
  ]) {
    assert.equal(instagramFoodPriceOffer(caption,post.timestamp),null,caption);
    const row=collect(caption);
    if(row) assert.equal(filterDiscoveryDeals([row],{automatic:true}).deals.length,0,caption);
  }
});

test('a different source, summaries, hashtags, OCR or crossed caption fields cannot invent a comparison',()=>{
  const row=collect(lunch);
  for(const delta of [{originSource:'Meta Ad Library API'}, {id:'other-source'}, {metaGraphCaption:'Buffet 15,90 €'},
    {caption:'Buffet 15,90 €',metaGraphOcrText:'Regulär 22,90 € pro Person'}, {caption:''},
    {metaGraphBlockingReason:'source-owner-mismatch'}, {metaGraphIsRepost:true}]) {
    assert.equal(graphFoodPriceOffer({...row,...delta}),null);
  }
  assert.equal(collect('Buffet in Wien', {_mediaEvidence:{ocrText:lunch}}),null);
  assert.equal(collect(lunch.replace('Mittagsaktion','#Mittagsaktion')),null);
  assert.equal(collect(lunch.replace('Regulär','Pizza. Regulär')),null);
});

test('expired, non-local, negated, per-unit, business and non-guaranteed offers stay out',async()=>{
  const valid='3 Shawarmas um 10 € in Wien vom 28.12. bis 31.12.2026';
  for(const caption of [valid.replace('Wien','Graz'), valid.replace('10 €','10 € pro Person'),
    valid.replace('10 €','10 €/kg'), valid.replace('10 €','10 € Aufpreis'),valid.replace('10 €','10 € je Stück'),
    'Repost: '+valid, 'Kein Angebot: '+valid,'Gewinnspiel: '+valid,'Nur für Mitarbeiter: '+valid,
    'Beispiel für Gastronomen: '+valid,'Ausverkauft! '+valid, valid+' inklusive Bier', valid+' und 1 Pizza für 9 €']) {
    const row=collect(caption);
    if (!row || !filterDiscoveryDeals([row],{automatic:true}).deals.length) continue;
    assert.equal((await check([row])).allowedDeals.length,0,caption);
  }
  assert.equal(collect(valid,{},new Date('2027-01-02T18:00:00Z')),null);
  assert.equal(collect(lunch,{is_repost:true}),null);
  assert.equal(collect(lunch,{},new Date('2027-02-01T10:00:00Z')),null);
});
