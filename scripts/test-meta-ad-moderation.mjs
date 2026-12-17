import assert from 'node:assert/strict';
import test from 'node:test';
import { filterModeratedDeals, moderationReasonForDeal } from '../scraper/deal-moderation-utils.js';
import { duplicateDealKey, mergeDuplicateDealRecords } from '../scraper/deal-evidence-utils.js';
import { hasFreshActiveAdEvidence } from '../scraper/meta-ad-library-coverage.js';

const link = id => 'https://www.facebook.com/ads/library/?id=' + id;
const old = '1631954261718261';
const current = '1676790030894570';
const hidden = { id: 'meta-ad-' + old, url: link(old), provider: '', text: '',
  originSource: 'Meta Ad Library API', reason: 'aus Slack Live-Review entfernt',
  removedAt: '2026-11-03T14:55:29.327Z' };
const policy = { hiddenDeals: [hidden] };
const ad = id => ({ id: 'meta-ad-' + id, originSource: 'Meta Ad Library API', url: link(id),
  brand: 'Café Beispiel', title: 'Kaffee gratis in Wien', pubDateSource: 'meta-ad-delivery-start',
  pubDate: '2026-12-16T00:00:00Z', evidence: { metaAdId: id, platforms: ['instagram'],
    activeAdStatus: 'ACTIVE', activeAdCheckedAt: '2026-12-17T16:34:55.908Z' } });
const fresh = ad(current);
const blocked = (entry, rules = policy) => assert.ok(moderationReasonForDeal(entry, rules));

test('one historical ad removal does not suppress other individually identified ads', () => {
  const removed = ad(old);
  const next = ad('99999999999999991');
  const another = ad('99999999999999992');
  assert.equal(duplicateDealKey(fresh), 'meta-ad:' + current);
  assert.equal(duplicateDealKey(removed), 'meta-ad:' + old);
  const input = [removed, fresh, next, another];
  assert.deepEqual(filterModeratedDeals(input, policy).deals, [fresh, next, another]);
  assert.equal(mergeDuplicateDealRecords([...input, { ...fresh, title: 'Kaffee' }]).deals.length, 4);
  blocked({ ...removed, title: 'Neuer Titel' });
  blocked({ ...fresh, description: 'Gleiche Aktion ' + link(old) });
  assert.ok(hasFreshActiveAdEvidence(fresh, new Date('2026-12-17T18:33:53Z')));
  assert.ok(!hasFreshActiveAdEvidence(fresh, new Date('2026-12-19T18:33:53Z')));
});

test('noncanonical, ambiguous or contradictory incoming identities stay held', () => {
  for (const url of [null, '', fresh.url + '&id=' + current, fresh.url + '&id=' + old,
    fresh.url + '&ID=' + old, fresh.url + '#x', fresh.url + '&ref=abc', link(''),
    link('abc'), link('00' + current), link('%31' + current.slice(1)), link(old),
    fresh.url.replace('https:', 'http:'), fresh.url.replace('www.', 'www.x@www.'),
    fresh.url.replace('.com/', '.com.example/'), fresh.url.replace('library', 'library/archive')]) {
    blocked({ ...fresh, url });
  }
  for (const changes of [{ id: 'renamed' }, { id: 'meta-ad-' + old }, { id: undefined },
    { originSource: 'Website' }, { evidence: undefined }, { postUrl: link(old) }, { metaAdId: old }]) {
    blocked({ ...fresh, ...changes });
  }
  for (const changes of [{metaAdId: old}, {metaAdId: Number(current)}, {activeAdStatus: 'INACTIVE'},
    {activeAdCheckedAt: ''}, {platforms: []}, {platforms: ['audience_network']}]) {
    blocked({ ...fresh, evidence: { ...fresh.evidence, ...changes } });
  }
});

test('ambiguous removals and wider scope never receive the single-ad exception', () => {
  for (const changes of [{id: undefined}, {id: 'meta-ad-other'}, {originSource: 'Instagram'},
    {url: link('')}, {url: link(old) + '&id=' + current}, {url: link(old) + '&id=' + old},
    {url: 'https://www.facebook.com/ads/library/'}, {text: 'anderer Text'}, {provider:'anderer Anbieter'},
    {campaignId: 'old'}, {scope: 'all'}, {reason:'alle Aktionen sperren'}, {removedAt: ''}]) {
    blocked(fresh, { hiddenDeals: [{ ...hidden, ...changes }] });
  }
  for (const url of ['facebook.com', '*.facebook.com', 'https://www.facebook.com/*', 'https://www.facebook.com/', 'https://facebook.com/ads/',
    'https://www.facebook.com/ads/library/', fresh.url]) {
    blocked(fresh, { hiddenDeals: [hidden, {url}] });
    blocked(fresh, { ...policy, blockedUrls: [url] });
  }
  for (const extra of [{blockedIds:[fresh.id]}, {blockedIds:[duplicateDealKey(fresh)]},
    {blockedProviders:['Café Beispiel']}, {blockedText:['Kaffee gratis']},
    {hiddenDeals:[hidden,{text:'Kaffee'}]}, {hiddenDeals:[hidden,{id:fresh.id}]}]) {
    blocked(fresh, { ...policy, ...extra });
  }
});

test('other URL rules retain their original scope', () => {
  blocked({url:'https://example.org/path?a=2'}, {hiddenDeals:[{url:'https://example.org/path?a=1'}]});
  assert.equal(moderationReasonForDeal({url:'https://example.org/path?a=2'}, policy), '');
  blocked({url:'https://www.instagram.com/reel/AbcD1/'}, {blockedUrls:['https://www.instagram.com/p/AbcD1/']});
});

import {screenFoodAds} from '../scraper/meta-ad-review.js';
test('do not send conflicting active rates, duplicate location-specific originals or plain gift cards',()=>{
  const at=new Date('2026-12-17T19:05:37Z');
  const description='Celebrate your special day with your favourite people in our restaurant. Enjoy 15% off all food on your birthday. Visit us at Hauptstraße 5, 1110 Vienna www.instagram.com';
  const create=(id,change={})=>({...ad(id),description,evidence:{...ad(id).evidence,pageId:'7654',foodBenefitRequired:true},...change});
  const first=create(current), second=create('888888888',{description:description.replace('15%','20%')});
  const otherBranch=create('999999999',{description:description.replace('Hauptstraße 5','Hauptstraße 15')});
  const prior={id:'meta-ig-1234',caption:description.replace(' www.instagram.com',''),slackTs:'1797127386.138829',
    sourcePublishedAt:first.pubDate};
  assert.deepEqual(screenFoodAds([first,second,otherBranch],[],at).deals,[otherBranch]);
  assert.deepEqual(screenFoodAds([first,otherBranch],[prior],at).deals,[otherBranch]);
  assert.equal(screenFoodAds([first],[{...prior,sourcePublishedAt:'2026-01-01T10:00:00Z'}],at).deals.length,1);
  assert.equal(screenFoodAds([first,{...second,validFrom:'2026-12-19'}],[],at).deals.length,2);
  assert.equal(screenFoodAds([first,{...second,submissionId:'community'}],[],at).deals.length,2);
  const gift=create(current,{description:'Verschenke zum Fest einen Gutschein für unsere Pizzeria.'});
  assert.equal(screenFoodAds([gift],[],at).deals.length,0);
  assert.equal(screenFoodAds([{...gift,description:'20 % Rabatt auf jeden Gutschein'}],[],at).deals.length,1);
});

import {ticketDrinkTitle} from '../scraper/meta-ad-review.js';
test('the drink is included in a paid weekend ticket, both prices must agree',()=>{
  const text="Winterangebot. Golf und Kaffee oder Tee im Dome gibt's gratis dazu. Winterticket 19 €, Sa und So von 10 bis 17 Uhr. 📍 Hauptstraße 5, 1210 Wien Winterticket: Unlimited Minigolf um 19 € Kaffee oder Tee im Dome inklusive example.at";
  assert.equal(ticketDrinkTitle(text),'Kaffee oder Tee gratis zum 19-€-Winterticket (Sa/So)');
  assert.equal(ticketDrinkTitle(text.replace('um 19','um 29')),'');
  assert.equal(ticketDrinkTitle('Gewinnspiel. '+text),'');
  assert.equal(ticketDrinkTitle(text.replace('Sa und So','Do und Fr')),'');
});
