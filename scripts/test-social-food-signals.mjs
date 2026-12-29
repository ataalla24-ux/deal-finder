import assert from 'node:assert/strict';
import test from 'node:test';
import { buildConfig, classifyPromotion, normalizeGraphMediaItem, retainMetaOutbox } from '../scraper/meta-instagram-deals.js';
import { socialFoodDraft, foodOfferIntent, organicFoodPhrase } from '../scraper/social-food-signals.js';
import { classifyDiscoveryPost } from '../scraper/apify-food-discovery-policy.js';
import { automaticSlackOfferAssessment } from '../scraper/deal-discovery-policy.js';
import { normalizeDealWithGraphEvidence, validateAndDedupeDealsForSlack } from '../scraper/slack-notify.js';
import { offerRank } from '../scraper/instagram-media-order.js';
import { rankTikTokPreviews } from '../scraper/tiktok-preview-ranking.js';
import { processDiscoveryItems } from '../scraper/apify-food-discovery.js';

const now = new Date('2026-12-17T17:00:00Z');
const config = buildConfig({}, now);
const owner = { username: 'serinawien12', accountType: 'merchant', verifiedVienna: true };
const context = { sourceType: 'account', sourceName: '@serinawien12', account: owner };
const normalize = (item, at = now, ctx = context) => normalizeGraphMediaItem(item, ctx, config, at);

// Excerpts of the stored original captions, independent of rotating feed files.
const fish = { id: '18196229761414721', username: owner.username, timestamp: '2026-12-16T12:48:35Z',
  permalink: 'https://www.instagram.com/p/DhAo7Cwx_0r/',
  caption: '🐟 DIE GROSSE FISCHWOCHE BEI SERINA FRISCHMARKT IST DA! 🐟 🎉 SUPER ANGEBOTE ZUR FISCHWOCHE! 🎉 '
    + '🗓 Aktion gültig von: 16.12.2026 – 19.12.2026 ⚠️ Nur solange der Vorrat reicht! 🔥 UNSERE TOP-ANGEBOTE DER WOCHE: '
    + '🐟 Bonito (Palamut) – 1 kg: 7,99 € 🐟 Meeräsche (Kefal) – 1 kg: 2,99 € 🐟 Karpfen (Sazan) – 1 kg: 7,99 € '
    + '📍 Arndtstraße 42, 1120 Wien' };
const pickup = { id: '18030528350867728', timestamp: '2026-12-11T14:55:04Z', username: 'only.pizza.vienna',
  permalink: 'https://www.instagram.com/reel/Dgz_c_0gX9I/',
  caption: 'Dafür, dass du selbst zu uns gekommen bist? Gibt’s eine Pepsi GRATIS dazu. 🥤❤️ Bei direkter Bestellung und Abholung belohnen wir deinen Besuch – und deine Pizza wartet natürlich auch schon auf dich. 📍 Lassallestraße 11, 1020 Wien 🕓 Täglich 16:00–02:00 Uhr #onlypizza #pizzawien #pizzatime' };

test('one flyer item retains its own quantity, unit, price, dates and stock condition', () => {
  const { deal } = normalize(fish);
  assert.equal(deal.title, 'Fischwoche – 1 kg Meeräsche für 2,99 €');
  assert.equal(deal.validFrom.slice(0, 10), '2026-12-16');
  assert.equal(deal.validUntil.slice(0, 10), '2026-12-19');
  assert.equal(deal.description, fish.caption);
  assert.equal(normalize(fish, new Date('2026-12-20T08:00:00Z')).deal, null);
  assert.equal(socialFoodDraft(fish.caption.replace('2,99 €', '9,99 €')).title, 'Fischwoche – 1 kg Bonito für 7,99 €');
  assert.doesNotMatch(socialFoodDraft(fish.caption.replace('1 kg: 2,99', '100 g: 2,99')).title, /Meeräsche/);
  const drinks = '🥤🔥 NEUE KNALLER-ANGEBOTE BEI SERINA FRISCH-MARKT! 📅 Gültig vom 14.12. bis 19.12.2026 '
    + '⚡ Powerade (330 ml, + Pfand) – nur 0,55 € (statt 1,69 €) 🍫 Milka Ganze-Haselnüsse (95 g) – nur 1,98 € (statt 2,49 €)';
  assert.equal(socialFoodDraft(drinks).title, 'Powerade (330 ml) 0,55 € statt 1,69 € + Pfand');
  assert.equal(socialFoodDraft(drinks.replace('1,69', '0,51')), null);
});

test('a Monday-only product cannot take the whole week from a multi-day flyer', () => {
  const caption = '📅 Gültig vom 14.12. bis 19.12.2026 ⚡ NUR AM MONTAG, 14.12.2026: 🥛 Ömür Joghurt (2,5 kg) – nur 3,49 €! '
    + '⭐ UNSERE HIGHLIGHTS DIESE WOCHE: 🫒 Tariş Olivenöl (1000 ml) – 10,99 € (statt 16,99 €) 📍 1120 Wien';
  assert.equal(normalize({ ...fish, caption }).rejection, 'ambiguous-product-validity');
  assert.equal(socialFoodDraft(caption), null);
  assert.deepEqual(retainMetaOutbox([], [{ ...normalize(fish).deal, caption }], now), []);
});

test('Only Pizza offers Pepsi on pickup, its business hours do not extend the deal', () => {
  const ctx = { sourceType: 'account', account: { ...owner, username: pickup.username } };
  const first = new Date('2026-12-11T15:00:00Z');
  const { deal } = normalize(pickup, first, ctx);
  assert.equal(deal.title, 'Pepsi gratis bei direkter Bestellung und Abholung');
  assert.equal(deal.description, pickup.caption);
  assert.equal(deal.expirySource, 'short-review-ttl');
  assert.equal(normalize(pickup, now, ctx).rejection, 'post-too-old');
  assert.equal(socialFoodDraft(pickup.caption.replace('und Abholung', 'ab 25 € und Abholung')), null);
  assert.equal(socialFoodDraft(pickup.caption.replace('Pepsi', 'Pizza')), null);
  const recurring = normalize({ ...pickup, caption: 'Jeden Montag 1+1 Pizza in Wien. 🕓 Täglich 16:00–02:00 Uhr' }, now, ctx);
  assert.equal(recurring.deal.expiryKind, 'recurring');
});

test('reposts, competing merchants, negations and quantity prices never establish a free item', () => {
  for (const caption of ['Kein Gratis Kaffee in Wien', 'Wien: kein 1+1 auf Pizza', '2 für 1,99 € bei Pizza in Wien', '2 for 1 € at Pizza Vienna']) {
    assert.equal(classifyPromotion(caption).accepted, false, caption);
    assert.equal(foodOfferIntent(caption), -1);
  }
  assert.equal(classifyPromotion('2 für 1 auf Pizza in Wien').type, 'bogo');
  assert.equal(normalize({ ...fish, is_repost: true }).rejection, 'non-original-repost');
  assert.equal(normalize({ ...fish, caption: 'Repost @abc 1+1 Pizza in Wien' }).rejection, 'non-original-repost');
  assert.equal(normalize({ ...fish, username: 'other', caption: '1+1 gratis auf Kaffee' }).rejection, 'source-owner-mismatch');
  const creator = { sourceType: 'account', account: { username: 'foodpage', accountType: 'creator' } };
  const post = { ...fish, username: 'foodpage', caption: 'Heute 1+1 Pizza in Wien bei @pizzawien und @cafewien' };
  assert.equal(normalize(post, now, creator).rejection, 'ambiguous-merchant');
  const result = normalize({ ...post, caption: 'Heute 1+1 Pizza in Wien bei @pizzawien',
    _mediaEvidence: { ocrText: 'bei @anderescafe' } }, now, creator);
  assert.equal(result.deal.merchantUsername, 'pizzawien');
});

test('foreign-language hints rank originals for inspection, never grant admission by themselves', () => {
  for (const caption of ['Döner bedava Wien', 'Ücretsiz kahve Wien', 'Kava besplatno Wien', 'Caffè omaggio Wien', 'Free coffee Vienna']) {
    assert.equal(foodOfferIntent(caption), 1, caption);
    assert.equal(offerRank({ item: { ...fish, caption } }, null, now), 11);
  }
  for (const text of ['@pizza #bedava', 'Pizza free shipping', 'Gluten-free Pizza', 'Pizza nur im Gewinnspiel gratis']) {
    assert.ok(foodOfferIntent(text) <= 0, text);
  }
  assert.equal(normalize({ ...fish, caption: 'Döner bedava Wien' }).deal, null);
  const cards = ['Kaffee 3 € in Wien', 'Ücretsiz kahve Wien'].map((text, i) => ({ url: 'clip' + i, text, dateLabel: 'heute' }));
  assert.deepEqual(rankTikTokPreviews(cards, { now, maxPosts: 1 }).selected, [cards[1]]);
});

test('ingredient percentages and narrative comparisons in the backlog do not signal savings', () => {
  const rank = caption => offerRank({ item: { ...fish, caption } }, null, now);
  for (const caption of ['Das 100% vegane Restaurant', '100 % Arabica Kaffee', '100% Wagyu Patty, Bacon',
    'Die Feier im Café findet wie gewohnt statt.', 'Burger frisch ausgesucht statt tiefgekühlt']) {
    assert.ok(rank(caption) < 6, caption);
  }
  for (const caption of ['Kaffee 1,50 € statt 3 €', '100 % Rabatt auf Burger', '20 % auf Pizza', '50% off sushi']) {
    assert.ok(rank(caption) >= 8, caption);
  }
  const cards = ['Wien: 100 % vegan', '100 % Rabatt auf Burger in Wien'].map((text, i) => ({ url: 'clip' + i, text, dateLabel: 'heute' }));
  assert.equal(rankTikTokPreviews(cards, { now }).recentLocalOfferCount, 1);
});

test('Apify moves strong hints ahead of ordinary posts while keeping eight OCR slots and skipping reposts', async () => {
  const items = Array.from({ length: 10 }, (_, i) => ({ ...fish, url: 'https://www.instagram.com/p/TestFood' + i + '/',
    displayUrl: 'https://s.cdninstagram.com/test.jpg', caption: 'Unser Kaffee in Wien', ownerUsername: owner.username }));
  items[8].caption = 'Döner bedava Wien';
  items[9].caption = 'Repost @anbieter 1+1 Kaffee in Wien';
  const seen = [];
  const result = await processDiscoveryItems(items, { now, ocr: async item => {
    seen.push(item); return { ocrText: '', errors: [] };
  } });
  assert.equal(seen.length, 8);
  assert.equal(seen[0], items[8]);
  assert.ok(!seen.includes(items[9]));
  assert.equal(result.deals.length, 0);
});

import { normalizeDealRecord } from '../scraper/deal-normalization-utils.js';
import { foodReviewPriority, foodReviewQuestion, withoutStoreHours } from '../scraper/social-food-signals.js';
test('the phone order is separate from pickup, and neither delivery directory is the merchant',()=>{
  const text='Dann komm bei ONLY PIZZA vorbei. Bei direkter telefonischer Bestellung gibt’s eine Pepsi GRATIS dazu! 🥤 📞 +43 1 9474583 📍 Lassallestraße 11, 1020 Wien 🕓 Täglich von 16:00 bis 02:00 Uhr 🚗 Lieferung in den 2., 3., 20., 21. & 22. Bezirk 🛵 Auch auf Lieferando & Foodora #onlypizza #viennafood';
  const raw={id:'18159765517547717',caption:text,timestamp:'2026-12-17T13:13:03Z',permalink:'https://www.instagram.com/reel/DhDQem7RwWS/'};
  const get=change=>normalize({...raw,...change},now,{sourceType:'hashtag',sourceName:'#viennafood'}).deal;
  const d=get({});
  assert.equal(d.brand,'Only Pizza');
  assert.equal(d.title,'Pepsi gratis bei direkter telefonischer Bestellung');
  assert.notEqual(d.expirySource,'recurring-schedule');
  assert.equal(normalizeDealRecord(d).location,'Lassallestraße 11, 1020 Wien');
  assert.equal(get({is_repost:true}),null);
  const x=get({caption:text.replace('9474583','8888888')});
  assert.doesNotMatch(x?.brand||'',/foodora|lieferando/iu);
  assert.notEqual(x?.title,d.title);
  assert.equal(withoutStoreHours('Aktion täglich von 16:00 bis 02:00 Uhr'),'Aktion täglich von 16:00 bis 02:00 Uhr');
});
test('urgent and attractive offers rank up, weak signals cannot skip approval',()=>{
  const rank=title=>foodReviewPriority({title});
  assert.ok(rank('Nur heute gratis Kaffee')>rank('Gratis Kaffee'));
  assert.ok(rank('Döner für 1 € zur Eröffnung')>rank('Döner um 11 €'));
  assert.ok(rank('Burger 50 % Rabatt')>rank('Burger 100 % vegan'));
  assert.equal(rank('Repost gratis Kaffee'),0);
  assert.equal(rank('Kein Gratis Kaffee'),0);
  assert.match(foodReviewQuestion({expiryKind:'review-ttl'}),/Einlösezeitraum/);
  assert.match(foodReviewQuestion({scoutUsername:'test'}),/Lokal/);
});

test('food review orders independent evidence after OCR without joining unrelated products',()=>{
  const score=foodReviewPriority;
  const neutral={title:'Unser Angebot'};
  const photo=ocrText=>({...neutral,evidence:{mediaEvidence:{ocrText}}});
  assert.ok(score(photo('Nur heute: Kaffee gratis'))>score(photo('Kaffee gratis')));
  assert.ok(score(photo('1+1 Waffel'))>=4);
  assert.ok(score(photo('Pizza 6,00 € statt 10,00 €'))>=4);
  assert.equal(score(photo('Pizza 8,00 € statt 10,00 €')),0);
  assert.equal(score({title:'Pizza',metaGraphOcrText:'1+1 auf Schuhe'}),0);
  assert.equal(score(photo('Kaffee 2 €')),0);
  assert.equal(score(photo('50 % auf Software')),0);
  assert.equal(score(photo('Pizza gratis Lieferung')),0);
  assert.equal(score({...photo('Gratis Döner'),metaGraphIsRepost:true}),0);
  for(const terms of ['Mindestbestellwert 20 €','2 € Liefergebühr','Bis zu 50 %','Nur für Mitglieder'])
    assert.ok(score({...photo('Kaffee gratis'),terms})<4);
  assert.ok(score({...photo('Kaffee gratis'),terms:'Ohne Mindestbestellwert'})>=4);
});

const offerClock = new Date('2026-12-29T09:00:00Z');
const offerConfig = buildConfig({ META_INSTAGRAM_DAILY_COVERAGE:'1', META_INSTAGRAM_FOOD_SOURCES_ONLY:'1' }, offerClock);
function socialDrafts(caption, { timestamp='2026-12-29T06:00:00Z', ocrText='', isRepost=false } = {}) {
  const username='cafe_example', permalink='https://www.instagram.com/p/DhhYiBmAAAA/';
  const item={ id:'12345678901234567', caption, timestamp, username, permalink, media_type:'IMAGE', isRepost };
  const ctx={ sourceType:'account', sourceName:'@'+username, account:{username, accountType:'merchant'} };
  return [
    normalizeGraphMediaItem({ ...item, _mediaEvidence:{ocrText} }, ctx, offerConfig, offerClock).deal,
    classifyDiscoveryPost({ ...item, ownerUsername:username, url:permalink }, { now:offerClock, ocrText }).deal,
  ];
}

test('organic food phrases preserve the original through both collectors and the normal Slack checks', async () => {
  const inspectDealUrlHealth = async url => ({ ok:true, status:200, finalUrl:url, checkedAt:offerClock.toISOString(),
    dateHints:{}, contentHints:{} });
  for (const [type,examples] of Object.entries({
    gratis:['Ein Kaffee geschenkt','Kaffee für 0 Euro','Ein Kaffee geht aufs Haus'],
    bogo:['2 Pizza zum Preis von 1','Zwei Pizzen zum Preis von einer','Pizza kaufen, zweite Pizza gratis','Buy one pizza, get one free'],
    rabatt:['Pizza zum halben Preis','Pizza um die Hälfte reduziert','Pizza 50 % billiger'],
  })) for (const example of examples) {
    const caption = example+'. In Wien bis 31.12.2026.';
    const drafts = socialDrafts(caption);
    for (const raw of drafts) {
      assert.equal(raw?.type, type, example);
      assert.equal(raw.caption || raw.originalCaption, caption);
      assert.equal(raw.description, caption);
      assert.ok(!raw.approvedAt && !raw.pipelineLifecycle?.manualDecision && !raw.publishedAt);
      const card = normalizeDealWithGraphEvidence(raw,raw.originSource,new Map());
      assert.equal(card.type, type, example);
      assert.match(card.title,/Kaffee|Pizz/iu);
      assert.equal(normalizeDealRecord(card).type, type, example);
      assert.ok(foodReviewPriority(card) >= 4, example);
      assert.ok(!['hold','exclude'].includes(automaticSlackOfferAssessment(card).status), example);
      const result = await validateAndDedupeDealsForSlack([card], { now:offerClock, inspectDealUrlHealth });
      assert.equal(result.allowedDeals.length,1,example);
    }
    assert.equal(drafts[1].reviewRequired,true);
    assert.ok(caption.includes(drafts[0].promotionEvidence));
  }
});

test('organic aliases exclude amount prices, unrelated products, suggestions and separate evidence blocks', () => {
  for (const phrase of ['Zwei Pizzen zum Preis von 1,99 €','2 Pizza zum Preis von 1 Euro','2 Pizza zum Preis von 1, - €',
    'Zwei Pizzen zum Preis von einem Burger','Kein Kaffee geschenkt','Ein Kaffee geschenkt?',
    'Zweite Pizza zum halben Preis','Pizza zum halben Preis für Mitarbeiter','Pizza 50 % billiger als eine Jacke',
    'Pizza 130 % billiger','Pizza zum halben Preis?','#Pizza zum halben Preis','Pizza\nzum halben Preis',
    'Pizza zum halben Preis. Aktion beendet']) {
    const caption = phrase+'. In Wien bis 31.12.2026.';
    assert.deepEqual(socialDrafts(caption),[null,null],phrase);
  }
  for (const caption of ['Kaffee für 0,50 €','Kaffee für 0 Euro bei Bestellung','Ein Kaffee geschenkt beim Kauf einer Pizza',
    'Buy one pizza, get one free delivery','Buy one pizza, get one free topping','Ein Kaffee geschenkt bei Gewinnspiel',
    'Pizza zum halben Preis. Kaffee gratis!','Kaffee für 0 Euro. Nur ab 10 € Bestellwert.']) {
    assert.equal(organicFoodPhrase(caption),null,caption);
  }
  assert.deepEqual(socialDrafts('Pizza in Wien.',{ocrText:'Zum halben Preis'}),[null,null]);
  assert.equal(organicFoodPhrase('Pizza zum halben Preis!').evidence,'Pizza zum halben Preis');
  assert.equal(classifyPromotion('Pizza zum halben Preis in Wien').accepted,false,'paid ad classifier is unchanged');
});

test('both organic routes still require local, current, original evidence', () => {
  const today = 'Nur heute Pizza zum halben Preis. In Wien.';
  assert.deepEqual(socialDrafts(today,{ timestamp:'2026-12-28T15:00:00Z' }),[null,null]);
  assert.deepEqual(socialDrafts(today,{ isRepost:true }),[null,null]);
  for (const caption of ['Pizza zum halben Preis','Pizza zum halben Preis. Nur in Graz.',
    'Ein Kaffee geschenkt. In Wien bis 27.12.2026.','Pizza zum halben Preis. Gewinnspiel in Wien.']) {
    assert.deepEqual(socialDrafts(caption),[null,null],caption);
  }
});

test('a zero price needs a matching original, no other price and an unchanged draft', () => {
  const caption='Kaffee für 0 Euro. In Wien bis 31.12.2026.';
  const [meta, apify] = socialDrafts(caption);
  const type = row => normalizeDealWithGraphEvidence(row, row.originSource, new Map()).type;
  for (const draft of [meta, apify]) {
    for (const changes of [{ title:'Kaffee für 10 Euro' }, { description:'Kaffee für 2 Euro.' },
      { description:caption+' Bei Konsumation.', caption:caption+' Bei Konsumation.', originalCaption:caption+' Bei Konsumation.' },
      { description:caption+' Menüs um 5 €.', caption:caption+' Menüs um 5 €.', originalCaption:caption+' Menüs um 5 €.' },
      { originalCaption:'Nur Kaffee.' }, { metaGraphCaption:'Kaffee für 5 Euro' }, { originSource:'Text' },
      { caption:null, originalCaption:null }]) assert.equal(type({ ...draft, ...changes }), 'rabatt');
  }
});
