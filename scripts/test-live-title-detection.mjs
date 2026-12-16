import assert from 'node:assert/strict';
import test from 'node:test';
import { isIncompleteLiveTitle, needsLiveTitleRepair, needsSourceBackedTitle } from '../scraper/offer-title-utils.js';
import { basicCopyHold } from '../scraper/approval-two-stage.js';
import { copyReviewReasons, maintainDeals } from './automatic-deal-maintenance.mjs';
import { captureApprovedExpiryEvidence } from './approved-expiry-evidence.mjs';

const now = new Date('2026-12-14T11:00:00Z');
const policy = { version: 1, enabled: true, automaticLocalCopy: true };
const caption = 'Unser Wochenmenü vom 14.12. bis 18.12. Menüpreis: 11,90 € Freitag: 12,90 € Espresso: 1,00 €';
const menu = {
  id: 'meta-ig-18106761872167127', metaGraphMediaId: '18106761872167127', evidence: { mediaId: '18106761872167127' },
  brand: 'Wochenmenü', title: 'Preis-Tipp: Espresso um 1 € bei Wochenmenü', offerKind: 'low-price',
  url: 'https://www.instagram.com/p/Dg5uXzcCKkG/', approvedAt: '2026-12-14T10:08:09.997Z',
  validFrom: '2026-12-14', validUntil: '2026-12-18', expiryKind: 'range', metaGraphCaption: caption,
  metaGraphVerified: true, metaGraphIsRepost: false, metaGraphAccepted: true, promotionEvidence: 'Espresso: 1,00 €',
  priceEvidence: { productKind: 'coffee', product: 'Espresso', currency: 'EUR', amount: 1, evidence: 'Espresso: 1,00 €' },
  description: 'Details werden ergänzt. ' + caption, enrichmentPending: true, enrichmentFields: ['description'],
};
menu.approvedExpiryEvidence = captureApprovedExpiryEvidence(menu, { sourceText: caption, verifiedAt: menu.approvedAt, now });

test('menu tags do not establish the venue and approval still needs the merchant', () => {
  assert.match(basicCopyHold(menu, { caption }), /Anbieter/);
  assert.deepEqual(copyReviewReasons(menu, new Set(), needsLiveTitleRepair), ['title', 'description']);
  assert.deepEqual(copyReviewReasons({ ...menu, enrichmentPending: false }, new Set(['title'])), ['description']);
  assert.equal(needsLiveTitleRepair('Espresso um 1 € zum Mittagsmenü bei NUJE', caption), false);
  assert.equal(needsLiveTitleRepair('Preis-Tipp: Espresso um 1 € bei NUJE', caption), true);
  assert.equal(needsLiveTitleRepair('Preis-Tipp: Espresso um 1 € bei NUJE', 'Espresso: 1,00 € #Wochenmenü'), false);
  assert.equal(needsLiveTitleRepair('Gratis Kaffee bei Wochenmenü Wien GmbH'), false);
});

test('a current exact price list can repair a generated title locally without completing the description', () => {
  const first = maintainDeals([menu], { now, policy });
  assert.deepEqual(first.deals, [{ ...menu, title: 'Wochenmenü · Espresso um 1 €' }]);
  assert.equal(first.report.corrected[0].method, 'explicit-source-menu-price');
  assert.deepEqual(first.report.review[0].fields, ['description']);
  const again = maintainDeals(first.deals, { now, policy, state: first.state });
  assert.equal(again.changed, false);
  assert.equal(again.state.corrections.length, 1);
  for (const patch of [{ metaGraphIsRepost: true }, { forceKeep: true }, { liveEditedFields: ['title'] },
    { title: menu.title + ' mit App' }, { approvedAt: now.toISOString() }, { metaGraphCaption: caption + ' nur mit App' },
    { priceEvidence: { ...menu.priceEvidence, amount: 0.1 } }, { brand: 'Andere' }, { metaGraphBlockingReason: 'blocked' }]) {
    const changed = { ...menu, ...patch };
    assert.deepEqual(maintainDeals([changed], { now, policy, state: first.state }).deals, [changed]);
  }
  for (const options of [{ now: new Date(+now + 86400000) }, { edits: [{ dealId: menu.id, title: menu.title }] },
    { sourceEvidence: new Map([[menu.id, { graphAccepted: false }]]) }, { policy: { ...policy, automaticLocalCopy: false } }]) {
    assert.deepEqual(maintainDeals([menu], { now, policy, state: first.state, ...options }).deals, [menu]);
  }
});

test('live review catches visibly clipped lists, words and incomplete German phrases', () => {
  for (const title of [
    'Frühstück mit Kaffee und', 'Pizza für', 'Gratis Kaffee zur', '20 % auf eine', '2 Menüs zum Preis von',
    '1+1 Döner bei', 'Gratis Obst zum Menü,', 'Menü mit Pommes &', 'Brunch: Tee /',
    'Gratis Getränk (bei Abholung', 'Eintritt für Kinder…', 'Mittagsmenü ab 5 € ...',
    'Gutschein für Neukunden –', '1+1 Kinder-',
  ]) {
    assert.equal(isIncompleteLiveTitle(title), true, title);
    assert.equal(needsLiveTitleRepair(title), true, title);
  }
});

test('an original caption can expose an otherwise invisible word or clause cutoff', () => {
  const clipped = 'Eine kostenlose Kinderspeise pro Kind bis 12 Jahre, wenn die Begleitpersonen ebenfalls Speisen';
  const caption = 'Sonntags gibt es ' + clipped.toLowerCase() + ' bestellen.';
  assert.equal(isIncompleteLiveTitle(clipped, caption), true);
  assert.equal(isIncompleteLiveTitle(clipped + ' bestellen', caption), false);
  assert.equal(needsLiveTitleRepair('Gratis Essen, wenn Eltern Speisen', 'Gratis Essen, wenn Eltern Speisen bestellen.'), true);
  assert.equal(needsLiveTitleRepair('Rabatt auf alle Frühstücksmen', 'Heute: Rabatt auf alle Frühstücksmenüs.'), true);
  assert.equal(needsLiveTitleRepair('Rabatt auf alle Frühstücksmenüs', 'Heute: Rabatt auf alle Frühstücksmenüs.'), false);
  assert.equal(isIncompleteLiveTitle('Gratis Essen, wenn Eltern Speisen', 'Gratis Essen, wenn Familien Speisen bestellen.'), false);
  assert.equal(isIncompleteLiveTitle('Eintritt für Kinder', 'Sondereintritt für Kindergruppen'), false);
  assert.equal(isIncompleteLiveTitle('Eintritt für Kinder', 'Eintritt für Kinder bis 12 Jahre'), false);
});

test('live-only fallback and BOGO labels still need an offer, while concrete product titles do not', () => {
  for (const title of [
    '1+1 bei Dahab Döner', '1+1 bei DCIP Bistro', '1 + 1 Aktion bei Beispiel',
    '1+1-Deal', '1+1 gratis bei Beispiel', '🎉 1+1: Bei Beispiel',
    'Geteilter Deal-Link', 'Angebot des Tages',
  ]) assert.equal(needsLiveTitleRepair(title), true, title);
  for (const title of [
    '1+1 Döner bei Dahab Döner', '1+1 Nudeln bei DCIP Bistro', '1+1 gratis auf Pizza',
    '1+1-Angebot für Sushi', 'Kindermenü um 5,-', 'Freier Eintritt ab 60+',
    'Kaffee um 1 € (Mo–Fr)', 'Gratis Mittagessen für die ersten 50',
    '20 % Rabatt bei SHEIN', 'Schoko- und Vanilleeis um 2 €', '1+1 Fahrt mit dem Riesenrad',
  ]) assert.equal(needsLiveTitleRepair(title), false, title);
});

test('a length hint does not make a complete title unusable or change pre-approval detection', () => {
  const complete = '50 % auf Kindergerichte bis 12 Jahre, Mo–Fr 15:30–17:30';
  assert.equal(needsLiveTitleRepair(complete), true);
  assert.equal(isIncompleteLiveTitle(complete), false);
  assert.equal(needsLiveTitleRepair('Gratis Kaffee und'), true);
  assert.equal(needsSourceBackedTitle('Gratis Kaffee und'), false);
  assert.equal(needsLiveTitleRepair('1+1 Burger bei Test', '1+1 Pizza.'), true);
  assert.equal(needsLiveTitleRepair('Pro Rechnung nur ein Gutschein'), true);
});

test('drafts retain lunch variants, price tiers, clock, follower rule and actual coupon units', async()=>{
  const {structuredOfferTitle: draft}=await import('../scraper/offer-title-utils.js');
  const pair='Aktion für Schüler! 🔥Hühner Döner nur 4,75€ 🔥Steak Döner nur 6,25€ 🕖 Ab 09:00 📍Währinger Str. 9, 1090 Wien 👉Nur für unsere Follower! #wien';
  const menu='Burger & Beilage + 1 Softdrink 0,3 l: Mehr als 31 % Rabatt Gutschein. Gültig bis 05.01.2027';
  assert.equal(draft(pair).title,'Schüler-Döner ab 09 Uhr für Follower: Huhn 4,75€/Steak 6,25€');
  assert.equal(draft(menu).title,'Burger, Beilage, 1 Softdrink 0,3l: mehr als 31% (Coupon)');
  assert.equal(draft('Grießbrei! Tasting Special: 3 Mini Bowls für 9,90 €').title,'Grießbrei-Tasting: 3 Mini-Bowls für 9,90 €');
  for(const invalid of [pair.replace('09:00','09:30'),pair.replace('nur 4,75€','ab 4,75€'),
    'Früher Grießbrei, heute Eisbecher! Tasting Special: 3 Mini Bowls für 9,90 €',
    'Grießbrei nur für Schüler! Tasting Special: 3 Mini Bowls für 9,90 €',
    'Grießbrei Tasting Special: 3 Mini Bowls für 9,90 € nur mit Code',
    'Pizza um 4,90 € beim Kauf von zwei Getränken',menu.replace('Mehr als','Bis zu'),
    menu.replace('1 Softdrink','2 Softdrinks'),menu+' nur für Neukunden']) assert.equal(draft(invalid),null,invalid);
});

test('the coupon headline also preserves the original product and lower bound in the feed audit', async()=>{
  const {structuredOfferTitle}=await import('../scraper/offer-title-utils.js');
  const {evidenceMatchesTitle}=await import('./offer-proof-normalization.mjs');
  const text='Lachsfilet vom Grill & Beilage + 1 Softdrink 0,2 l: Mehr als 27 % Rabatt Gutschein. Gültig bis 05.01.2027 in allen teilnehmenden Restaurants in Österreich. Nicht gültig an Autobahnraststätten. Serviervorschlag';
  const {title,quote}=structuredOfferTitle(text);
  assert.equal(title,'Lachsfilet, Beilage, 1 Softdrink 0,2l: mehr als 27% (Coupon)');
  assert.equal(title.length,60);
  assert.doesNotMatch(title,/^[\w.]+:\s/i, 'no username-like prefix in production feed');
  assert.equal(text.startsWith(quote),true);
  assert.equal(evidenceMatchesTitle({title,description:text},text,new Date('2026-12-16T21:30Z')),true);
});
