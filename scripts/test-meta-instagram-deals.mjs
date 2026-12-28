import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  buildConfig,
  classifyPromotion,
  extractMentionedUsernames,
  findViennaEvidence,
  loadAccountCatalog,
  normalizeAdLibraryItem,
  normalizeGraphMediaItem,
  runMetaInstagramCollector,
  retainMetaOutbox,
  selectAccountShard,
  selectHashtagShard,
} from '../scraper/meta-instagram-deals.js';
import { runCheck as runMetaInstagramGraphHealthCheck } from './check-meta-instagram-graph.mjs';
import { modelForTask, OPENAI_MODEL_TIMEOUT_MS } from '../scraper/ai-credit-budget.js';
import { validateApprovalCandidates } from '../scraper/slack-approve.js';
import { hasOriginalViennaExclusion, originalViennaHashtag } from '../scraper/vienna-hashtag-evidence.js';

const now = new Date('2026-07-17T10:00:00.000Z');
const config = buildConfig({
  META_INSTAGRAM_VERIFIED_ACCOUNTS: 'ciosgrill',
  META_INSTAGRAM_MAX_POST_AGE_HOURS: '72',
  META_INSTAGRAM_MAX_POST_AGE_WITH_EXPIRY_DAYS: '7',
  META_AD_LIBRARY_MAX_AGE_DAYS: '30',
}, now);
const hardAgeConfig = buildConfig({ META_INSTAGRAM_MAX_POST_AGE_WITH_EXPIRY_DAYS: '30' }, now);
assert.equal(config.mediaLlmTimeoutMs, OPENAI_MODEL_TIMEOUT_MS);
assert.equal(buildConfig({ META_INSTAGRAM_MEDIA_LLM_MODEL: 'gpt-6-luna' }, now).mediaLlmModel, modelForTask('vision'));
assert.equal(buildConfig({ META_INSTAGRAM_MEDIA_LLM_TIMEOUT_MS: '30000' }, now).mediaLlmTimeoutMs, 30000,
  'explicit media model deadlines remain bounded configuration');
assert.equal(hardAgeConfig.maxOrganicAgeWithExpiryDays, 7, 'Meta configuration cannot widen social-post age beyond seven days');
const boundedHashtagConfig = buildConfig({ META_INSTAGRAM_MAX_HASHTAGS_PER_RUN: '99' }, now);
assert.equal(boundedHashtagConfig.maxHashtagsPerRun, 30, 'Meta hashtag selection stays within the platform search ceiling');

assert.equal(classifyPromotion('Heute 1+1 gratis auf alle Kaffees').accepted, true);
assert.equal(classifyPromotion('20 % Rabatt auf alle Burger').type, 'rabatt');
{
  const sample = [
    'Fenstertausch in Wien. Alle Beträge sind Richtwerte inklusive 20 % USt.',
    'Die Vorsorgeuntersuchung können alle ab 18 mit Wohnsitz in Österreich einmal im Jahr kostenlos machen. In Wien findet die Messe statt.',
    'The crisis helpline Telefonseelsorge 142 is free and open day and night. Wien',
    'Train in Vienna. Claim your free page to get your own Reel with a Collab invite.',
  ];
  for (const description of sample) {
    assert.equal(classifyPromotion(description).reason, 'incidental-non-offer', description);
    assert.equal(classifyPromotion(description + ' Heute 20 % Rabatt auf Burger.').type, 'rabatt');
    assert.equal(classifyPromotion(description + ' Heute 1+1 gratis bei Kaffee.').type, 'bogo');
    assert.deepEqual(retainMetaOutbox([], [{ id: 'meta-ig-10', description, pubDate: now.toISOString() }], now), []);
  }
  const time = new Date('2026-12-14T07:25:03Z');
  const menu = { id: '18106761872167127', permalink: 'https://www.instagram.com/p/Dg5uXzcCKkG/',
    timestamp: '2026-12-13T20:21:13Z', media_type: 'CAROUSEL_ALBUM',
    caption: 'Unser neues Wochenmenü vom 14.12. bis 18.12. ist da. Menüpreis: 11,90 € Freitag: 12,90 € ☕ Espresso: 1,00 € 📍 Märzstraße 138, 1140 Wien 🕦 Mo–Fr, 11:30–14:00 Uhr 📞 Tischreservierung: 06644516792 #Wochenmenü #wien' };
  const lookup = (changes) => normalizeGraphMediaItem({ ...menu, ...changes }, { sourceType: 'hashtag', sourceName: '#wien' }, config, time).deal;
  assert.equal(lookup({})?.brand, 'Nuje');
  assert.equal(lookup({})?.title, 'Espresso zum Mittagsmenü für 1 € bei Nuje');
  for (const changes of [{ id: '9999' },{ permalink:'https://www.instagram.com/p/Different/' },
    { caption: menu.caption.replace('06644516792', '06644516791') }, { caption:menu.caption.replace('138','137') },
    { is_repost:true }, { name:'Expliziter Anbieter' }]) {
    const row = lookup(changes);
    assert.notEqual(row?.brand, 'Nuje');
    assert.notEqual(row?.brand, 'Wochenmenü');
  }
}

{
  const checkedAt = new Date('2026-11-23T13:02:00Z');
  const captionAt = '2026-11-23T10:59:40Z';
  const venue = '1170 Wien';
  const ads = [
    { id: '17893406397686731', permalink: 'https://www.instagram.com/reel/DgFONdjorPG/',
      title: 'What makes this spot special?', apparentBenefit: 'special',
      caption: 'Looking for a smash burger in Vienna? What makes this spot special? 100% Austrian halal beef. Umami Lab, Hernalser Gürtel 47, 1170 Vienna. *Ad' },
    { id: '18347786665286888', permalink: 'https://www.instagram.com/reel/DgFMjcRhMBN/',
      title: 'Waffeln und wenn du Glück hast gibts eines davon sogar gratis', apparentBenefit: 'gratis',
      caption: 'Crêpes, Bubble Waffeln, Milchshakes und wenn du Glück hast gibts eines davon sogar gratis. Nascheck, Wien.' },
  ];
  const context = { sourceType: 'hashtag', sourceName: '#viennafood' };
  const raw = ({ id, permalink, caption }) => ({ id, permalink, caption, timestamp: captionAt, media_type: 'VIDEO' });
  for (const source of ads) {
    const result = normalizeGraphMediaItem(raw(source), context, config, checkedAt);
    assert.equal(result.deal, null);
    assert.equal(result.rejection, 'food-recommendation-without-guaranteed-benefit');
  }
  const approvalOptions = { now: checkedAt, existingDeals: [], requireMap: false, approvalCachedReviewOnly: true,
    inspectDealUrlHealth: async url => ({ status: 200, ok: true, finalUrl: url }) };
  const previous = ads.map(row => ({ id: `meta-ig-${row.id}`, brand: 'Wiener Lokal', title: row.title,
    description: row.caption, category: 'essen', type: 'rabatt', originSource: 'Meta Instagram Hashtag API',
    url: row.permalink, distance: venue, sourcePublishedAt: captionAt, promotionEvidence: row.apparentBenefit,
    pipelineLifecycle: { manualDecision: 'approved' } }));
  const approval = await validateApprovalCandidates(previous, approvalOptions);
  assert.equal(approval.allowedDeals.length, 0);
  for (const row of approval.results) assert(row.decision.reasons.some(reason => /food-recommendation-without-guaranteed-benefit/.test(reason)));

  const regularDiscount = `${ads[0].caption} Diese Woche gibt es 20 % Rabatt auf alle Burger mit dem Code BURGER20.`;
  const guaranteedFree = 'Bei Kauf eines Burgers erhalten alle Gäste gratis Pommes in 1170 Wien.';
  const separateOffer = `${ads[1].caption} Heute bekommen alle Gäste 20 % Rabatt auf Waffeln mit dem Code WAFFEL20.`;
  for (const [caption, expected] of [[regularDiscount, 'rabatt'], [guaranteedFree, 'gratis'], [separateOffer, 'rabatt']]) {
    const published = normalizeGraphMediaItem(raw({ ...ads[0], caption }), context, config, checkedAt).deal;
    assert.equal(published?.type, expected);
    const validated = await validateApprovalCandidates([published], approvalOptions);
    assert.equal(validated.allowedDeals.length, 1, validated.results[0]?.decision.reasons.join(', '));
  }
}
assert.equal(classifyPromotion('Mit dem Vorteilsclub sparst du 25 % auf Tickets.').accepted, true);
assert.equal(classifyPromotion('Das Ergebnis der Studie: Testosteron stieg um 47 Prozent.').accepted, false);
assert.equal(classifyPromotion('100 % Geschmack und Energie für deinen Tag.').accepted, false);
assert.equal(classifyPromotion('Comment LUXURY for four spots; one is completely FREE.').accepted, false);
assert.equal(
  classifyPromotion('Frauen zahlen 50 Cent fürs Klogehen, Männer benutzen das Pissoir gratis.').accepted,
  false,
  'free public infrastructure is not a consumer deal',
);
assert.equal(
  classifyPromotion('Neue kostenlose Trinkwasserstationen in Wien.').accepted,
  false,
  'public drinking-water infrastructure is not a promotion',
);
assert.equal(
  classifyPromotion('Vienna is reviewing whether to make public toilets free for everyone.').accepted,
  false,
  'free public toilets are infrastructure news, not a consumer deal',
);
assert.equal(
  classifyPromotion('In fünf Wiener Parks gibt es kostenlose Ladestationen für Smartphones.').accepted,
  false,
  'public charging infrastructure is not a promotion',
);
assert.equal(
  classifyPromotion('Unsere Filiale bietet einen gratis Kundenparkplatz.').accepted,
  false,
  'a permanent parking amenity is not a promotion',
);
assert.equal(
  classifyPromotion('SUPER PROMO VIENNA: 3 giorni con volo da Napoli €230 per persona.').accepted,
  false,
  'an inbound foreign travel package is not a Vienna-local deal',
);
assert.equal(
  classifyPromotion('Flight from Vienna: 20 % discount with code VIE20.').accepted,
  true,
  'the inbound-travel exclusion must not block offers departing from Vienna',
);
assert.equal(
  classifyPromotion('Vienna trip from 13 to 15 October for €199. Vienna ti aspetta per un viaggio da sogno. #Viaggiare').accepted,
  false,
  'foreign packages whose destination is Vienna are not local Vienna deals',
);
assert.equal(classifyPromotion('Die Führungen durch das Parlament sind kostenlos.').type, 'gratis');
const mixedPriceAndTrial = classifyPromotion('Matcha für 1€ in Wien. Mit der App zwei Monate kostenlos testen.');
assert.equal(mixedPriceAndTrial.type, 'rabatt', 'the advertised product price wins over a secondary free app trial');
assert.match(mixedPriceAndTrial.evidence, /1\s*€/);
const discountBeforeRegularPrices = classifyPromotion('10% Rabattcode LISAMARIA. Erwachsene ab 24,90 € und Kinder ab 19,90 €.');
assert.equal(discountBeforeRegularPrices.type, 'rabatt');
assert.match(discountBeforeRegularPrices.evidence, /10\s*%\s*Rabattcode/i);
assert.match(classifyPromotion('€10 Rabatt mit Code ALFIES10.').evidence, /€10\s*Rabatt/i);
assert.equal(classifyPromotion('Regulärer Eintritt für Erwachsene ab 24,90 €.').accepted, false, 'a regular from-price is not a deal');
assert.equal(
  classifyPromotion("Lieblingsrestaurant in Wien? Die Burger sind gut und es gibt gratis Saucen und Nachfüllungen.").accepted,
  false,
  'a restaurant recommendation with a standard inclusion is not a promotion',
);
assert.equal(
  classifyPromotion('Mein Lieblingsrestaurant bietet heute 20 % Rabatt auf alle Burger.').accepted,
  true,
  'recommendation language must not hide an explicit promotion',
);
assert.equal(
  classifyPromotion('Food-Tipp in Wien: Die Schüler-Combo gibt es für nur €9,90.').accepted,
  true,
  'recommendation language must not hide an explicit euro-prefix offer',
);
assert.equal(
  classifyPromotion('Von Montag bis Freitag gibt es den Mittagsteller für nur €10,80 in 1090 Wien.').accepted,
  true,
  'a promotional euro-prefix price must work without a later English translation',
);
assert.equal(
  classifyPromotion('Mittagsangebot in Wien: Hauptspeise um nur €12,90. Reservierung per Telefon.').accepted,
  true,
  'reservation wording must not suppress an independently priced food offer',
);
assert.equal(classifyPromotion('Diese Woche ist der zweite Kaffee on us.').type, 'bogo');
assert.equal(classifyPromotion('Heute geht die Vorspeise aufs Haus.').type, 'gratis');
assert.equal(
  classifyPromotion('SEPTEMBER IN WIEN: 8 IDEEN - TEIL 2. Viele weitere Events findest du auf meinem Blog. Musicalfest am 19. September, gratis! Vienna Coffee Festival von 11. bis 13. September. Tag des Sports am 26. September, gratis! #wientipps').accepted,
  false,
  'an editorial multi-event roundup must not combine one event offer with another event date',
);
assert.equal(classifyPromotion('Gewinnspiel: Gewinne ein Abendessen').accepted, false);
assert.equal(
  classifyPromotion('Wer die meisten Teller stapelt, gewinnt den Hauptpreis: einen Monat täglich gratis K-Chicken.').accepted,
  false,
  'winner-only challenge prizes are not directly redeemable deals',
);
assert.equal(
  classifyPromotion('1 Like = 1 Minute kostenlose Studiozeit. Like das Reel und markier einen Artist. Jede Minute wird verschenkt.').accepted,
  false,
  'engagement-generated pooled giveaways are not guaranteed deals',
);
assert.equal(
  classifyPromotion('Grand Cultural Evening in 1210 Wien: FREE ENTRY! Dance, Food und Tombola.').accepted,
  true,
  'an incidental tombola must not hide independently guaranteed free entry',
);
assert.equal(classifyPromotion('Schönes neues Sommermenü').accepted, false);
assert.equal(classifyPromotion('Neue gluten-free Pizza jetzt in Wien').accepted, false);
assert.equal(classifyPromotion('Gluten-free Pizza: heute 20 % Rabatt in Wien').type, 'rabatt');
assert.equal(
  classifyPromotion('Vom 14. bis 25. September gibt es kostenlose Schnupperkurse in 1060 Wien.').type,
  'gratis',
  'inflected German free terms remain free offers',
);
assert.equal(
  classifyPromotion('Die Mitgliedschaft bei FOODPOINT ist kostenlos und unverbindlich.').accepted,
  false,
  'a free membership without a consumer promotion is not a deal',
);
assert.equal(
  classifyPromotion('Come experience the HCI Kitchen, contact us and book with us for FREE!').accepted,
  false,
  'a free booking action without a stated free service is lead generation, not a deal',
);
assert.equal(
  classifyPromotion('Book your FREE dance class in 1110 Vienna.').accepted,
  true,
  'required booking must not hide an independently stated free class',
);
const birthdayEntryPromotion = classifyPromotion(
  'Kostenlose Fotobox und gratis Süßigkeiten. Birthday Special: Du hast Geburtstag? Ihr zahlt jeweils nur €10 Eintritt.',
);
assert.equal(birthdayEntryPromotion.type, 'rabatt', 'the concrete birthday entry price outranks free paid-event add-ons');
assert.match(birthdayEntryPromotion.evidence, /Birthday Special.+€10 Eintritt/i);
assert.equal(
  classifyPromotion('Birthday Special in 1010 Wien: Du zahlst nur €10 Eintritt.').accepted,
  true,
  'an explicit birthday entry special is independently strong deal evidence',
);

assert.deepEqual(
  extractMentionedUsernames({
    caption: 'Milk Tea bei chastudio.vienna, Reservierung unter urbans.wien/reservierung und Details auf https://example.at/deal.',
  }),
  ['chastudio.vienna', 'urbans.wien'],
  'untagged Vienna-style merchant handles are learned, while ordinary URLs are ignored',
);
assert.deepEqual(extractMentionedUsernames({ caption: 'Mehr auf wien.orf.at, oesterreich.orf.at und cafe.co.at. Kaffee bei cafe.at und chastudio.vienna.' }),
  ['cafe.at', 'chastudio.vienna'], 'known website namespaces must not become Business Discovery accounts');
assert.deepEqual(extractMentionedUsernames({ caption: 'Direkt markiert: @cafe.co.at und @second_cafe. Kontakt mail@example.at.' }),
  ['cafe.co.at', 'second_cafe'], 'explicit Instagram mentions remain supported even when the name resembles a domain');

assert.deepEqual(
  findViennaEvidence({ targetLocations: [{ name: 'Vienna' }] }, null, config),
  { verified: true, source: 'meta-target-location', detail: 'Vienna' }
);
assert.equal(findViennaEvidence({ caption: 'Nur heute in 1070!' }, null, config).verified, true);
assert.equal(findViennaEvidence({ caption: 'Nur heute!', username: 'ciosgrill' }, { username: 'ciosgrill', verifiedVienna: true }, config).verified, true);
assert.equal(findViennaEvidence({ caption: 'Nur heute in Graz!' }, null, config).verified, false);
assert.equal(findViennaEvidence({ targetLocations: [{ name: 'Vienna', excluded: true }] }, null, config).verified, false,
'an explicitly excluded ad target is not Vienna delivery evidence');
assert.equal(findViennaEvidence({
  caption: 'Nur heute: Burger gratis!',
  username: 'viennaeats',
  sourceName: '@viennaeats',
  pageName: 'Vienna Eats',
}, { username: 'viennaeats', category: 'discovery', verifiedVienna: false }, config).verified, false,
'an unverified Vienna-named account is discovery context, not offer-location evidence');

{
  const read = caption => normalizeGraphMediaItem({ id:'17890002', username:'ciosgrill', caption,
    timestamp:'2026-07-17T08:30:00Z', permalink:'https://www.instagram.com/reel/ABC_123/' },
    { sourceType:'account', sourceName:'@ciosgrill', account:{ username:'ciosgrill',verifiedVienna:true } }, config, now);
  const tasting = 'Österreichs erster Grießbrei Spot - griessinger.official *Empfehlung 📍Heinestraße 3, 1020 Wien Tasting Special: 3 Mini Bowls für 9,90 Schüleraktion: 3,50€ für 1 Mini Bowl #grießbrei #vienna #dessert';
  const snack = read(tasting).deal;
  assert.equal(snack.title,'Grießbrei-Tasting: 3 Mini-Bowls für 9,90');
  assert.equal(snack.caption,tasting);
  assert.equal(snack.description,tasting, 'the second offer is retained, never merged into the first');
  assert.equal(read(tasting.replace('9,90 Schüler','8,50 € Schüler')).deal.title,'Grießbrei-Tasting: 3 Mini-Bowls für 8,50 €');
  assert.notEqual(read(tasting.replace('Tasting Special','Nur für Mitglieder! Tasting Special')).deal?.title, snack.title);
  const pair = 'Aktion für Schüler! 🔥Hühner Döner nur 4,75€ 🔥Steak Döner nur 6,25€ 🕖 Ab 09:00 📍Währinger Str. 9, 1090 Wien 👉Nur für unsere Follower! #wien';
  const offer = read(pair).deal;
  assert.equal(offer.title, 'Schüler-Döner ab 09 Uhr für Follower: Huhn 4,75€/Steak 6,25€');
  assert.equal(offer.caption, pair);
  assert.notEqual(read(pair.replace('09:00','09:30')).deal?.title, offer.title);
}

const graphFresh = normalizeGraphMediaItem({
  id: '17890001',
  caption: 'Nur heute: 1+1 Burger gratis!',
  permalink: 'https://www.instagram.com/p/ABC_123/?utm_source=test',
  timestamp: '2026-07-17T08:30:00.000Z',
  username: 'ciosgrill',
}, {
  sourceType: 'account',
  sourceName: '@ciosgrill',
  account: { username: 'ciosgrill', verifiedVienna: true },
}, config, now);
assert.ok(graphFresh.deal);
assert.equal(graphFresh.deal.pubDateSource, 'instagram-graph-timestamp');
assert.equal(graphFresh.deal.viennaEvidence.source, 'verified-merchant-registry');

{
  const checkedAt = new Date('2026-12-07T20:40:33.014Z');
  const item = {
    id: '18121169375059253', username: 'dimsumbabe_at', permalink: 'https://www.instagram.com/reel/DgnilDXNuCW/',
    timestamp: '2026-12-06T18:53:11.000Z', media_type: 'VIDEO', media_product_type: 'REELS',
    caption: '1+1 Fruchttee Bubbletea Aktion bei Dimsumbabe! Beim Kauf, ein Weiteres gratis dazu!♥️♨️ Nur für kurze Zeit!\n-\n#boba #bubbletea #aktion #wien #wienstagram',
  };
  const account = { username: item.username, accountType: 'merchant', verifiedVienna: false };
  const context = { sourceType: 'account', sourceName: '@dimsumbabe_at', account };
  const scan = (raw = item, observed = context, at = checkedAt) => normalizeGraphMediaItem(raw, observed, config, at);
  const accepted = scan().deal;
  assert.equal(accepted?.type, 'bogo', 'the original saved offer needs an exact city hashtag but no invented address');
  assert.deepEqual(accepted.viennaEvidence, { verified: true, source: 'instagram-caption-hashtag', detail: '#wien', scope: 'city' });
  assert.equal(accepted.viennaVerified, false);
  assert.equal(accepted.city, 'Wien');
  assert.equal(accepted.location, 'Wien');
  assert.equal(accepted.postalCode, '');
  assert.equal(accepted.address, undefined);
  assert.equal(accepted.expirySource, 'short-review-ttl');
  assert.equal(accepted.sourcePublishedAt, item.timestamp);
  assert.equal(scan(item, context, new Date('2026-12-10T08:06:06.946Z')).rejection, 'post-too-old',
    'a city hashtag never widens the original post age allowance');

  const positive = ['#WIEN', '(#Wien).', '#vienna', '✨#Vienna!', 'https://merchant.at/#Wien #vienna'];
  for (const [index, raw] of positive.entries()) {
    const tag = index < 2 ? '#wien' : '#vienna';
    assert.equal(originalViennaHashtag(raw), tag);
    assert.equal(scan({ ...item, caption: item.caption.replace('#wien #wienstagram', raw) }).deal?.viennaEvidence.detail, tag);
  }
  const noExactTag = ['#wienstagram', '#wiener', '#vienna2026', '#wien_cafe', '#vienna.cafe', '#wien-cafe',
    '#wienä', '#vienna\u0301', 'promo#wien', 'https://merchant.at/#wien', 'https://merchant.at/menu?tag=#wien'];
  const query = { sourceType: 'hashtag', sourceName: '#wien', account: { username: 'viennaeats', verifiedVienna: false } };
  for (const raw of noExactTag) {
    assert.equal(originalViennaHashtag(raw), '', raw);
    const seen = scan({ ...item, caption: item.caption.replace('#wien #wienstagram', raw),
      _mediaEvidence: { ocrText: '#wien' } }, query);
    assert.equal(seen.rejection, 'missing-vienna-evidence', raw);
  }
  const explicit = scan({ ...item, caption: `${item.caption} In 1150 Wien, Europaplatz 2.` }).deal;
  assert.equal(explicit?.viennaEvidence.source, 'content');
  assert.equal(explicit.viennaVerified, true);
  assert.equal(explicit.postalCode, '1150');
  for (const text of ['Nur in Graz.', 'Standort: Berlin.', 'Nicht in Wien erhältlich.', 'Wien ist ausgenommen.']) {
    assert.equal(scan({ ...item, caption: `${item.caption} ${text}` }).deal, null, text);
  }
  for (const text of ['Nicht in #Wien erhältlich.', '#Wien ist ausgenommen.', 'Ausgenommen #VIENNA.']) {
    assert.equal(hasOriginalViennaExclusion(text), true, text);
    const onlyExcluded = item.caption.replace('#wien #wienstagram', text);
    assert.equal(scan({ ...item, caption: onlyExcluded }).deal, null, text);
  }
  assert.equal(hasOriginalViennaExclusion('Nicht in #Wienerwald.'), false);
  assert.equal(hasOriginalViennaExclusion('Nicht in #Wien-cafe.'), false);
  assert.equal(scan({ ...item, is_repost: true }).rejection, 'missing-vienna-evidence');
  assert.equal(scan({ ...item, caption: `Repost @anderequelle ${item.caption}` }).rejection, 'missing-vienna-evidence');
  assert.equal(scan({ ...item, caption: `${item.caption} Nur bis 06.12.2026.` }).rejection, 'offer-expired');
  assert.equal(scan({ ...item, caption: 'Gewinnspiel: Gewinne Bubble Tea. Kommentiere und folge uns. #Wien' }).deal, null);
}

const graphCreatorMerchant = normalizeGraphMediaItem({
  id: 'graph-creator-merchant',
  caption: 'Heute 30 % Rabatt auf Sushi bei @tennosushiofficial, Landstraßer Hauptstraße 1, 1030 Wien.',
  permalink: 'https://www.instagram.com/reel/GRAPHCREATORMERCHANT/',
  timestamp: '2026-07-17T08:30:00.000Z',
  username: 'lisa.maria.b',
}, {
  sourceType: 'account',
  sourceName: '@lisa.maria.b',
  account: { username: 'lisa.maria.b', accountType: 'creator' },
}, config, now);
assert.ok(graphCreatorMerchant.deal);
assert.equal(graphCreatorMerchant.deal.sourceAccountType, 'creator');
assert.equal(graphCreatorMerchant.deal.scoutUsername, 'lisa.maria.b');
assert.equal(graphCreatorMerchant.deal.merchantUsername, 'tennosushiofficial');
assert.notEqual(graphCreatorMerchant.deal.brand, 'lisa.maria.b');

const graphStoreOpening = {
  id: '17983655247129007',
  caption: '✨ NEU ERÖFFNET IN WIEN 1090! ✨ Willkommen bei Bombshell Beauty – feiere unsere Eröffnung mit uns! 🖤 🎉 ERÖFFNUNG × BLACK FRIDAY 🎉 🔥 50 % Rabatt auf Laser-Haarentfernung, HIFU und Gesichtsbehandlungen. ✨ 30 % Rabatt auf Head Spa, Wimpern, Nageldesign und Permanent Make-up. Entdecke deinen neuen Lieblingsplatz für Beauty und Entspannung. 💫 📍 Nußdorfer Straße 3, 1090 Wien 📲 Sichere dir deinen Termin: bombshellbeauty.at 📅 Nur bis 30.11.2026 · Nicht mit anderen Aktionen kombinierbar. #BombshellBeautyWien #NeueröffnungWien #BlackFridayWien #Wien1090 #Alsergrund',
  permalink: 'https://www.instagram.com/reel/DgGlT_CuELj/',
  timestamp: '2026-11-23T23:40:58.000Z',
};
const normalizeOpening = raw => normalizeGraphMediaItem(raw, { sourceType: 'hashtag', sourceName: '#neueröffnungwien' },
  config, new Date('2026-11-24T08:29:52.602Z')).deal;
const openingDeal = normalizeOpening(graphStoreOpening);
assert.equal(openingDeal.brand, 'Bombshell Beauty');
assert.equal(openingDeal.merchantUsername, undefined);
assert.equal(openingDeal.evidence.entityResolution.resolutionMethod, 'unresolved-owner');
assert.equal(openingDeal.expires, '2026-11-30T23:59:59.999Z');
for (const destination of ['differentmerchant.at', 'bombshellbeauty.at.other.example']) {
  assert.notEqual(normalizeOpening({ ...graphStoreOpening,
    caption: graphStoreOpening.caption.replace('bombshellbeauty.at', destination) }).brand, 'Bombshell Beauty',
  'the domain of a different or lookalike hostname cannot corroborate a caption name');
}

const graphPianoDiscount = normalizeGraphMediaItem({
  id: 'graph-piano-discount',
  caption: 'Schulstart = Klavierstart! Jetzt 10 % Rabatt auf alle gebrauchten Pianos & Flügel sichern! Nur von 01.09. bis 15.10.2026. 📍 Klavier Galerie | Kaiserstraße 10, 1070 Wien #KlavierGalerie #Wien',
  permalink: 'https://www.instagram.com/reel/GRAPHPIANO/',
  timestamp: '2026-07-17T08:30:00.000Z',
}, { sourceType: 'hashtag', sourceName: '#wien' }, config, now);
assert.ok(graphPianoDiscount.deal);
assert.equal(graphPianoDiscount.deal.brand, 'Klavier Galerie');
assert.equal(graphPianoDiscount.deal.category, 'shopping');
assert.equal(graphPianoDiscount.deal.title, '10 % Rabatt auf alle gebrauchten Pianos & Flügel sichern');

const graphRestaurantRoth = normalizeGraphMediaItem({
  id: 'graph-restaurant-roth',
  caption: 'Von Montag bis Freitag servieren wir Ihnen im Restaurant ROTH unseren abwechslungsreichen Mittagsteller für nur €10,80 – frisch und köstlich. Täglich von 11:30 bis 15:00 Uhr. Restaurant ROTH 📍Währinger Straße 1, 1090 Wien. #RestaurantROTH #ViennaEats #FoodMoments',
  permalink: 'https://www.instagram.com/p/GRAPHRESTAURANTROTH/',
  timestamp: '2026-07-17T08:30:00.000Z',
}, { sourceType: 'hashtag', sourceName: '#viennaeats' }, config, now);
assert.ok(graphRestaurantRoth.deal);
assert.equal(graphRestaurantRoth.deal.brand, 'Restaurant ROTH');
assert.equal(graphRestaurantRoth.deal.category, 'essen');
assert.equal(graphRestaurantRoth.deal.title, 'Mittagsteller um 10,80 € von Montag bis Freitag');
assert.equal(graphRestaurantRoth.deal.expiryKind, 'recurring');

const graphFreeEntryWithIncidentalDrinks = normalizeGraphMediaItem({
  id: 'graph-free-entry-afterfive',
  caption: 'After work, into SOUL. This September, SOUL. takes over Volksgarten Pavillon for a Friday afternoon open air. Together with YSL Beauty, expect a special photobooth, exclusive goodies and a little luck for some free welcome drinks at the wheel. SOUL. Friday September 11 • 5 PM – 12 AM • Volksgarten Pavillon, Vienna • House Music · Open Air • Free Entry* *Online registration',
  permalink: 'https://www.instagram.com/p/GRAPHAFTERFIVE/',
  timestamp: '2026-07-17T08:30:00.000Z',
  name: 'Afterfive',
}, { sourceType: 'hashtag', sourceName: '#vienna' }, config, now);
assert.ok(graphFreeEntryWithIncidentalDrinks.deal);
assert.equal(graphFreeEntryWithIncidentalDrinks.deal.title, 'Gratis-Eintritt zum Open-Air-Event: Volksgarten Pavillon');
assert.equal(graphFreeEntryWithIncidentalDrinks.deal.category, 'kultur');
assert.match(graphFreeEntryWithIncidentalDrinks.deal.promotionEvidence, /free entry/i, 'guaranteed entry outranks chance-based free drinks');

const graphInboundViennaPackage = normalizeGraphMediaItem({
  id: 'graph-inbound-vienna-package',
  caption: 'VIENNA, dove l’eleganza incontra la magia. Vienna ti aspetta per un viaggio da sogno. #Viaggiare #boeing777travel',
  permalink: 'https://www.instagram.com/reel/GRAPHINBOUNDVIENNA/',
  timestamp: '2026-07-17T08:30:00.000Z',
  _mediaEvidence: {
    ai: {
      isDeal: true,
      confidence: 0.9,
      offerText: 'Vienna trip from 13 to 15 October for €199',
      locationText: 'Vienna',
      validityText: 'DAL 13 AL 15 OTTOBRE',
      exclusion: 'none',
    },
  },
}, { sourceType: 'hashtag', sourceName: '#vienna' }, config, now);
assert.equal(graphInboundViennaPackage.deal, null);
assert.equal(graphInboundViennaPackage.rejection, 'excluded-promotion-type');

const graphOutboundTravelPackage = normalizeGraphMediaItem({
  id: 'graph-outbound-travel-package',
  caption: 'UMRAH ab Wien: Hotel, Transfer und Flug nach Mekka & Medina für nur €890. Wie teuer ist das Essen dort?',
  permalink: 'https://www.instagram.com/reel/GRAPHOUTBOUNDTRAVEL/',
  timestamp: '2026-07-17T08:30:00.000Z',
}, { sourceType: 'hashtag', sourceName: '#wien' }, config, now);
assert.ok(graphOutboundTravelPackage.deal);
assert.equal(graphOutboundTravelPackage.deal.category, 'reisen', 'incidental food/OCR text must not classify a travel package as food');

const graphDevaHouseholdOffer = normalizeGraphMediaItem({
  id: 'graph-deva-household',
  name: 'Angebote',
  caption: 'Aktuelle Angebote bei DEVA! 📍Wienerbergstraße 8A, 1120 Wien. Ob Haushalt, Reinigung oder Küche – tolle Produkte zu attraktiven Preisen. #angebote #haushalt #aktion #wien',
  permalink: 'https://www.instagram.com/p/GRAPHDEVA/',
  timestamp: '2026-07-17T08:30:00.000Z',
  _mediaEvidence: {
    ocrText: 'SLEEPY div. SORTEN 2,99€ statt 4,49€',
    assetCount: 1,
    imageCount: 1,
    ai: {
      isDeal: true,
      confidence: 0.9,
      offerText: 'SLEEPY diverse sorts for 2.99€ (discounted from 4.49€)',
      locationText: 'Wienerbergstraße 8A, 1120 Wien',
      validityText: '',
      exclusion: 'none',
    },
  },
}, { sourceType: 'hashtag', sourceName: '#wien' }, config, now);
assert.ok(graphDevaHouseholdOffer.deal);
assert.equal(graphDevaHouseholdOffer.deal.brand, 'DEVA');
assert.equal(graphDevaHouseholdOffer.deal.category, 'shopping');
assert.equal(graphDevaHouseholdOffer.deal.title, 'SLEEPY verschiedene Sorten um 2,99 € statt 4,49 €');
assert.doesNotMatch(graphDevaHouseholdOffer.deal.description, /Bildtext:|AI-Angebotsbeleg:/);
assert.match(graphDevaHouseholdOffer.deal.description, /SLEEPY/);

const brokenOcr = 'oe N ! F > j . ! In li 1% u | f B | N je Se a J P = | Pr ce EB a gif ee A eee IL 7 Zz a al | g > [je =a p>';
const captionWithOffer = 'GRATIS BERLINER STYLE GEMÜSE-KEBAB! Am 23.09.2026 ab 12:00 Uhr gibt es Gemüse-Kebap GRATIS. Solange der Vorrat reicht! Neubaugasse 9, 1070 Wien.';
const h11Graph = normalizeGraphMediaItem({
  id: 'h11-caption-with-noisy-ocr', username: 'h11_grill', name: 'H11 Döner & Pizza',
  caption: captionWithOffer, permalink: 'https://www.instagram.com/reel/DdlWabRNluS/',
  timestamp: '2026-09-22T08:52:52.000Z', _mediaEvidence: { ocrText: brokenOcr, imageCount: 1 },
}, { sourceType: 'account', sourceName: '@h11_grill' }, config, new Date('2026-09-23T09:00:00Z'));
assert.ok(h11Graph.deal);
assert.match(h11Graph.deal.title, /GRATIS BERLINER STYLE GEMÜSE-KEBAB/);
assert.doesNotMatch(h11Graph.deal.title, /1%|\| f B/);
assert.equal(h11Graph.deal.type, 'gratis');
assert.equal(h11Graph.deal.category, 'essen');
assert.equal(h11Graph.deal.description, captionWithOffer);
assert.equal(h11Graph.deal.caption, captionWithOffer, 'Expiry retains the literal post independently of display/OCR copy');
assert.equal(h11Graph.deal.evidence.mediaEvidence.ocrText, brokenOcr, 'Raw OCR is retained for review, never discarded');
const imageOfferWithNoise = normalizeGraphMediaItem({
  id: 'confirmed-image-with-noisy-ocr', username: 'h11_grill',
  caption: 'Unser neuer Wochenplan in 1070 Wien.', permalink: 'https://www.instagram.com/reel/CONFIRMEDIMAGE/',
  timestamp: '2026-09-22T08:52:52.000Z',
  _mediaEvidence: { ocrText: brokenOcr, ai: { isDeal: true, confidence: 0.95,
    offerText: 'Gemüse-Kebab gratis', locationText: 'Neubaugasse 9, 1070 Wien',
    validityText: '23.09.2026 ab 12 Uhr, solange der Vorrat reicht', exclusion: 'none' } },
}, { sourceType: 'account', sourceName: '@h11_grill' }, config, new Date('2026-09-23T09:00:00Z'));
assert.ok(imageOfferWithNoise.deal);
assert.equal(imageOfferWithNoise.deal.title, 'Gemüse-Kebab gratis');
assert.equal(imageOfferWithNoise.deal.type, 'gratis');
assert.match(imageOfferWithNoise.deal.description, /solange der Vorrat reicht/);
assert.doesNotMatch(imageOfferWithNoise.deal.description, /1%|Bildtext:/);

const graphEditorialRoundup = normalizeGraphMediaItem({
  id: 'graph-editorial-roundup',
  caption: 'SEPTEMBER IN WIEN: 8 IDEEN - TEIL 2. Viele weitere Events findest du auf meinem Blog (link in bio). MUSICALFEST am 19. September, gratis! VIENNA COFFEE FESTIVAL von 11. bis 13. September. TAG DES SPORTS am 26. September, gratis! VEGANMANIA vom 18. bis 20. September, Eintritt kostenlos. #wienevents #wientipps',
  permalink: 'https://www.instagram.com/reel/GRAPHEDITORIALROUNDUP/',
  timestamp: '2026-07-17T08:30:00.000Z',
}, { sourceType: 'hashtag', sourceName: '#wienevents' }, config, now);
assert.equal(graphEditorialRoundup.deal, null);
assert.equal(graphEditorialRoundup.rejection, 'excluded-promotion-type');

const graphRecurringBierraum = normalizeGraphMediaItem({
  id: 'graph-recurring-bierraum',
  caption: 'Und weil ihr uns besonders am Herzen liegt: Jeden Dienstag gibt es 20 % Rabatt auf alle Pasta-Gerichte! 🍝 📍Restaurant Bierraum 1170. Wattgasse 52 #bierraum #viennafood',
  permalink: 'https://www.instagram.com/reel/GRAPHBIERRAUM/',
  timestamp: '2026-07-17T08:30:00.000Z',
}, { sourceType: 'hashtag', sourceName: '#viennafood' }, config, now);
assert.ok(graphRecurringBierraum.deal);
assert.equal(graphRecurringBierraum.deal.brand, 'Restaurant Bierraum');
assert.equal(graphRecurringBierraum.deal.title, 'Jeden Dienstag: 20 % Rabatt auf alle Pasta-Gerichte');
assert.equal(graphRecurringBierraum.deal.expiryKind, 'recurring');
assert.equal(graphRecurringBierraum.deal.expirySource, 'recurring-schedule');
assert.equal(graphRecurringBierraum.deal.validUntil, '');
assert.equal(graphRecurringBierraum.deal.expires, '');

const graphRecurringOlderThanThreeDays = normalizeGraphMediaItem({
  id: 'graph-recurring-older-than-three-days',
  caption: 'Jeden Dienstag gibt es 20 % Rabatt auf alle Pasta-Gerichte. Restaurant Bierraum, Wattgasse 52, 1170 Wien.',
  permalink: 'https://www.instagram.com/reel/GRAPHRECURRINGOLD/',
  timestamp: '2026-07-13T08:30:00.000Z',
  username: 'ciosgrill',
}, {
  sourceType: 'account',
  sourceName: '@ciosgrill',
  account: { username: 'ciosgrill', verifiedVienna: true },
}, config, now);
assert.ok(
  graphRecurringOlderThanThreeDays.deal,
  'a recurring offer posted 3–7 days ago remains current without weakening the seven-day hard cap',
);

const rotatingAccountConfig = buildConfig({
  META_INSTAGRAM_MAX_ACCOUNTS_PER_RUN: '4',
  META_INSTAGRAM_ACCOUNT_RESCAN_HOURS: '6',
  META_INSTAGRAM_SHARD_INDEX: '0',
}, now);
const rotatingMerchantAccounts = Array.from({ length: 6 }, (_, index) => ({
  username: `rotationmerchant${index}`,
  accountType: 'merchant',
  priority: 100 - index,
}));
const selectedAfterCooldown = selectAccountShard(rotatingMerchantAccounts, rotatingAccountConfig, {
  accountPerformance: Object.fromEntries(rotatingMerchantAccounts.slice(0, 4).map((account) => [
    account.username,
    { lastRunAt: now.toISOString(), recentFetched: 20, recentNewAccepted: 4 },
  ])),
}, now);
assert.deepEqual(
  selectedAfterCooldown.slice(0, 2).map((account) => account.username).sort(),
  ['rotationmerchant4', 'rotationmerchant5'],
  'accounts not scanned inside the cooldown window get the proven-account slots first',
);

const graphRestaurantWeek = normalizeGraphMediaItem({
  id: 'graph-restaurant-week',
  caption: 'RESTAURANTWOCHE IN DER SPELUNKE. Von 31.08. bis 05.09.2026 gibt es ein 3-Gänge-Menü für € 39,50 pro Person. Spelunke Handschrift. 📍 Taborstraße 1, 1020 Wien #spelunke #restaurantwoche',
  permalink: 'https://www.instagram.com/p/GRAPHRESTAURANTWEEK/',
  timestamp: '2026-07-17T08:30:00.000Z',
}, { sourceType: 'hashtag', sourceName: '#viennafood' }, config, now);
assert.ok(graphRestaurantWeek.deal);
assert.equal(graphRestaurantWeek.deal.brand, 'Spelunke');
assert.equal(graphRestaurantWeek.deal.title, '3-Gänge-Menü um 39,50 € zur Restaurantwoche');

const graphFreeBookingOnly = normalizeGraphMediaItem({
  id: 'graph-free-booking-only',
  caption: 'Here is what happens in the HCI Kitchen: healthy cooking tips, delicious food and the Saladmaster experience. Come experience it for yourself, book with us for FREE! 📍 Franz-Hochedlinger-Gasse 4, 1020 Vienna. #HealthyCookingInnovation',
  permalink: 'https://www.instagram.com/reel/GRAPHFREEBOOKING/',
  timestamp: '2026-07-17T08:30:00.000Z',
}, { sourceType: 'hashtag', sourceName: '#wienevents' }, config, now);
assert.equal(graphFreeBookingOnly.deal, null);
assert.equal(graphFreeBookingOnly.rejection, 'excluded-promotion-type');

const graphBirthdayEntrySpecial = normalizeGraphMediaItem({
  id: '18112258564928369',
  caption: 'Bereit für eine Nacht voller Beats & Vibes? Freitag, 11/09, Babenberger Passage, 1010 Wien. Kostenlose Fotobox und gratis Süßigkeiten. Birthday Special: Du hast Geburtstag? Komm mit einer Begleitperson und ihr zahlt jeweils nur €10 Eintritt! Deine ASIANNIGHT.',
  permalink: 'https://www.instagram.com/reel/DcjQzjUqxfP/',
  timestamp: '2026-07-17T08:30:00.000Z',
}, { sourceType: 'hashtag', sourceName: '#wien' }, config, now);
assert.ok(graphBirthdayEntrySpecial.deal);
assert.equal(graphBirthdayEntrySpecial.deal.brand, 'ASIANNIGHT');
assert.equal(graphBirthdayEntrySpecial.deal.title, 'Birthday-Special: Eintritt um 10 € bei ASIANNIGHT');
assert.equal(graphBirthdayEntrySpecial.deal.type, 'rabatt');
assert.equal(graphBirthdayEntrySpecial.deal.validUntil, '2026-09-11T23:59:59.999Z');

const graphFreeCourses = normalizeGraphMediaItem({
  id: 'free-courses',
  name: 'Bezirksvorstehung 6. Bezirk',
  caption: 'Von 14. bis 25. September gibt es kostenlose Schnupperkurse für Jung und Alt in 1060 Wien.',
  permalink: 'https://www.instagram.com/p/FREECOURSES/',
  timestamp: '2026-07-17T08:30:00.000Z',
  username: 'bezirksvorstehung_mariahilf',
}, {
  sourceType: 'account',
  sourceName: '@bezirksvorstehung_mariahilf',
  account: { username: 'bezirksvorstehung_mariahilf', verifiedVienna: true },
}, config, now);
assert.ok(graphFreeCourses.deal);
assert.equal(graphFreeCourses.deal.type, 'gratis');
assert.equal(graphFreeCourses.deal.title, 'Kostenlose Schnupperkurse bei Bezirksvorstehung 6. Bezirk');

const graphMissingTimestamp = normalizeGraphMediaItem({
  id: '17890002',
  caption: 'Wien: 20 % Rabatt auf Pizza',
  permalink: 'https://www.instagram.com/reel/DEF456/',
}, { sourceType: 'hashtag', sourceName: '#wienaktion' }, config, now);
assert.equal(graphMissingTimestamp.rejection, 'missing-source-published-at');

const hashtagOnlySignals = normalizeGraphMediaItem({
  id: 'hashtag-only-signals',
  caption: 'Unsere Cocktailanlage kann für Events gemietet werden. #happyhour #Wien',
  permalink: 'https://www.instagram.com/reel/HASHTAGONLY/',
  timestamp: '2026-07-17T08:30:00.000Z',
}, { sourceType: 'hashtag', sourceName: '#wienevents' }, config, now);
assert.equal(hashtagOnlySignals.rejection, 'no-concrete-offer', 'a city hashtag never supplies the promotion itself');

const recommendationOnly = normalizeGraphMediaItem({
  id: 'recommendation-only',
  caption: "Lieblingsrestaurant in Wien? Die Burger sind gut und es gibt gratis Saucen und Nachfüllungen.",
  permalink: 'https://www.instagram.com/reel/RECOMMENDATION/',
  timestamp: '2026-07-17T08:30:00.000Z',
}, { sourceType: 'hashtag', sourceName: '#wienessen' }, config, now);
assert.equal(recommendationOnly.rejection, 'general-recommendation');

const graphOldWithoutExpiry = normalizeGraphMediaItem({
  id: '17890003',
  caption: 'Wien: 20 % Rabatt auf Pizza',
  permalink: 'https://www.instagram.com/p/GHI789/',
  timestamp: '2026-07-13T08:30:00.000Z',
}, { sourceType: 'hashtag', sourceName: '#wienaktion' }, config, now);
assert.equal(graphOldWithoutExpiry.rejection, 'post-too-old');

const graphOldRelativeToday = normalizeGraphMediaItem({
  id: '17890003-relative',
  caption: 'Nur heute in Wien: 1+1 Burger gratis',
  permalink: 'https://www.instagram.com/p/RELATIVEOLD/',
  timestamp: '2026-07-15T08:30:00.000Z',
}, { sourceType: 'hashtag', sourceName: '#wienaktion' }, config, now);
assert.equal(graphOldRelativeToday.rejection, 'offer-expired', 'Nur heute is anchored to the real post day and cannot refresh on every run');

const graphTomorrow = normalizeGraphMediaItem({
  id: '17890003-tomorrow',
  caption: 'Nur morgen in Wien: 1+1 Burger gratis',
  permalink: 'https://www.instagram.com/p/RELATIVETOMORROW/',
  timestamp: '2026-07-17T08:30:00.000Z',
}, { sourceType: 'hashtag', sourceName: '#wienaktion' }, config, now);
assert.ok(graphTomorrow.deal, 'a published deal for tomorrow should reach Slack early');

const graphFutureRange = normalizeGraphMediaItem({
  id: '17890003-future',
  caption: 'Wien: 20 % Rabatt auf Pizza, gültig 20.07.–25.07.2026',
  permalink: 'https://www.instagram.com/p/FUTURERANGE/',
  timestamp: '2026-07-17T08:30:00.000Z',
}, { sourceType: 'hashtag', sourceName: '#wienaktion' }, config, now);
assert.ok(graphFutureRange.deal, 'published future Meta ranges should reach Slack before validFrom');

const graphNamedMonthRange = normalizeGraphMediaItem({
  id: '17890003-named-range',
  caption: 'Gratis Eintritt zum Kirtagsgelände in 1190 Wien, 20.–23. Juli 2026.',
  permalink: 'https://www.instagram.com/p/NAMEDRANGE/',
  timestamp: '2026-07-17T08:30:00.000Z',
}, { sourceType: 'hashtag', sourceName: '#gratisinwien' }, config, now);
assert.ok(graphNamedMonthRange.deal, 'named Instagram date ranges must not fall back to a review TTL');
assert.equal(graphNamedMonthRange.deal.validFrom, '2026-07-20T00:00:00.000Z');
assert.equal(graphNamedMonthRange.deal.validUntil, '2026-07-23T23:59:59.999Z');
assert.equal(graphNamedMonthRange.deal.expirySource, 'content-date');

const liveDateNow = new Date('2026-08-25T20:41:15.236Z');
const liveDateConfig = buildConfig({
  META_INSTAGRAM_MAX_POST_AGE_HOURS: '72',
  META_INSTAGRAM_MAX_POST_AGE_WITH_EXPIRY_DAYS: '7',
}, liveDateNow);
const graphRelativeParty = normalizeGraphMediaItem({
  id: 'live-relative-party',
  caption: 'THIS SATURDAY! SUMMER SPECIAL, entry ONLY 5 euro. Party time: 21.30-01h. Address: Windmühlgasse 28, 1060 Vienna.',
  permalink: 'https://www.instagram.com/reel/LIVERELATIVEPARTY/',
  timestamp: '2026-08-25T10:33:21.000Z',
}, { sourceType: 'hashtag', sourceName: '#viennaevents' }, liveDateConfig, liveDateNow);
assert.ok(graphRelativeParty.deal);
assert.equal(graphRelativeParty.deal.validFrom, '2026-08-29T00:00:00.000Z');
assert.equal(graphRelativeParty.deal.validUntil, '2026-08-29T23:59:59.999Z');
assert.doesNotMatch(graphRelativeParty.deal.validUntil, /^2028-/, 'clock times and street numbers must never create a 2028 expiry');

const graphOrdinalKidsClass = normalizeGraphMediaItem({
  id: 'live-ordinal-kids-class',
  caption: 'My FREE Kids Afro Dance Class is happening this Sunday, 30th August! Soundcube, Guglgasse 12, 1110 Vienna.',
  permalink: 'https://www.instagram.com/reel/LIVEORDINALKIDS/',
  timestamp: '2026-08-25T10:26:25.000Z',
}, { sourceType: 'hashtag', sourceName: '#viennaevents' }, liveDateConfig, liveDateNow);
assert.ok(graphOrdinalKidsClass.deal);
assert.equal(graphOrdinalKidsClass.deal.validUntil, '2026-08-30T23:59:59.999Z');

const graphEventClockTime = normalizeGraphMediaItem({
  id: 'live-event-clock-time',
  caption: 'EVENT-INFOS: Freitag, 18. September 2026. Einlass ab 18:00 Uhr. In Wien gibt es einen Monat täglich eine gratis Portion K-Chicken.',
  permalink: 'https://www.instagram.com/p/LIVEEVENTCLOCK/',
  timestamp: '2026-08-25T17:03:54.000Z',
}, { sourceType: 'hashtag', sourceName: '#viennafood' }, liveDateConfig, liveDateNow);
assert.ok(graphEventClockTime.deal);
assert.equal(graphEventClockTime.deal.validFrom, '2026-09-18T00:00:00.000Z');
assert.equal(graphEventClockTime.deal.validUntil, '2026-09-18T23:59:59.999Z');

const graphBilingualEvening = normalizeGraphMediaItem({
  id: 'live-bilingual-evening',
  caption: '19 сентября | 17:00, Erzherzog-Karl-Straße 25, 1220 Wien. Ich lade Sie herzlich ein. Freuen Sie sich auf einen ganz besonderen Abend. Die Teilnahme ist kostenlos.',
  permalink: 'https://www.instagram.com/p/LIVEBILINGUALEVENING/',
  timestamp: '2026-08-25T12:08:42.000Z',
}, { sourceType: 'hashtag', sourceName: '#viennaevents' }, liveDateConfig, liveDateNow);
assert.ok(graphBilingualEvening.deal);
assert.equal(graphBilingualEvening.deal.validFrom, '2026-09-19T00:00:00.000Z');
assert.equal(graphBilingualEvening.deal.validUntil, '2026-09-19T23:59:59.999Z');
assert.equal(graphBilingualEvening.deal.expirySource, 'content-date');

const graphWinnerOnlyChallenge = normalizeGraphMediaItem({
  id: 'live-winner-only-challenge',
  caption: 'K-Chicken Challenge in 1060 Wien. Wer die meisten Teller stapelt, gewinnt den Hauptpreis: einen Monat täglich eine gratis Portion.',
  permalink: 'https://www.instagram.com/p/LIVEWINNERCHALLENGE/',
  timestamp: '2026-08-25T17:03:54.000Z',
}, { sourceType: 'hashtag', sourceName: '#viennafood' }, liveDateConfig, liveDateNow);
assert.equal(graphWinnerOnlyChallenge.deal, null);
assert.equal(graphWinnerOnlyChallenge.rejection, 'excluded-promotion-type');

const graphEngagementGiveaway = normalizeGraphMediaItem({
  id: 'live-engagement-giveaway',
  caption: '1 Like = 1 Minute kostenlose Studiozeit. Like das Reel und markier einen Artist. Jede einzelne Minute wird verschenkt. Wien.',
  permalink: 'https://www.instagram.com/reel/LIVEENGAGEMENTGIVEAWAY/',
  timestamp: '2026-08-25T20:24:38.000Z',
}, { sourceType: 'account', sourceName: '@contentbude.at' }, liveDateConfig, liveDateNow);
assert.equal(graphEngagementGiveaway.deal, null);
assert.equal(graphEngagementGiveaway.rejection, 'excluded-promotion-type');

const graphOldWithFutureExpiry = normalizeGraphMediaItem({
  id: '17890004',
  caption: 'Wien: 20 % Rabatt auf Pizza, gültig bis 25.07.2026',
  permalink: 'https://www.instagram.com/p/JKL012/',
  timestamp: '2026-07-13T08:30:00.000Z',
}, { sourceType: 'hashtag', sourceName: '#wienaktion' }, config, now);
assert.ok(graphOldWithFutureExpiry.deal);
assert.equal(graphOldWithFutureExpiry.deal.validUntil, '2026-07-25T23:59:59.999Z');

const ad = normalizeAdLibraryItem({
  id: '998877',
  page_id: '1122',
  page_name: 'Kaffeehaus Test',
  ad_delivery_start_time: '2026-07-16T07:00:00.000Z',
  ad_delivery_stop_time: '2026-07-20T22:00:00.000Z',
  ad_creative_bodies: ['Happy Hour in Wien: zweiter Kaffee gratis'],
  ad_creative_link_titles: ['Nur bis Sonntag'],
  ad_snapshot_url: 'https://www.facebook.com/ads/archive/render_ad/?id=998877&access_token=super-secret-token',
  publisher_platforms: ['INSTAGRAM'],
  target_locations: [{ name: 'Vienna' }],
}, config, now);
assert.ok(ad.deal);
assert.equal(ad.deal.pubDate, '2026-07-16T07:00:00.000Z');
assert.equal(ad.deal.expirySource, 'meta-delivery-stop');
assert.equal(ad.deal.url, 'https://www.facebook.com/ads/library/?id=998877');
assert.doesNotMatch(JSON.stringify(ad), /super-secret-token/, 'credential-bearing snapshot URLs must never reach persisted deals');

const recurringAdWithStop = normalizeAdLibraryItem({
  id: 'recurring-ad-with-stop',
  page_id: '1122',
  page_name: 'Pasta Test',
  ad_delivery_start_time: '2026-07-16T07:00:00.000Z',
  ad_delivery_stop_time: '2026-07-25T22:00:00.000Z',
  ad_creative_bodies: ['Jeden Dienstag in Wien: 20 % Rabatt auf alle Pasta-Gerichte.'],
  ad_snapshot_url: 'https://www.facebook.com/ads/archive/render_ad/?id=recurring-ad-with-stop',
  publisher_platforms: ['INSTAGRAM'],
  target_locations: [{ name: 'Vienna' }],
}, config, now);
assert.ok(recurringAdWithStop.deal);
assert.equal(recurringAdWithStop.deal.expirySource, 'meta-delivery-stop');
assert.equal(recurringAdWithStop.deal.validUntil, '2026-07-25T22:00:00.000Z');

const futureAd = normalizeAdLibraryItem({
  id: 'future-ad',
  page_name: 'Kaffeehaus Zukunft',
  ad_delivery_start_time: '2026-07-18T07:00:00.000Z',
  ad_creative_bodies: ['Morgen in Wien: zweiter Kaffee gratis'],
  ad_snapshot_url: 'https://www.facebook.com/ads/archive/render_ad/?id=future-ad',
  publisher_platforms: ['INSTAGRAM'],
  target_locations: [{ name: 'Vienna' }],
}, config, now);
assert.equal(futureAd.rejection, 'ad-not-started', 'future ad campaigns must not appear before delivery starts');

const afterNewYear = new Date('2027-01-02T12:00:00.000Z');
const yearlessExpired = normalizeGraphMediaItem({
  id: 'yearless-expired',
  caption: 'Wien: 20 % Rabatt, gültig bis 31.12.',
  permalink: 'https://www.instagram.com/p/YEARLESSEXPIRED/',
  timestamp: '2026-12-30T10:00:00.000Z',
}, { sourceType: 'hashtag', sourceName: '#wienaktion' }, config, afterNewYear);
assert.equal(yearlessExpired.rejection, 'offer-expired', 'yearless dates are anchored to publication year, not revived after New Year');

const accounts = Array.from({ length: 45 }, (_, index) => ({ username: `account${index}`, priority: 100 - index }));
const shard = selectAccountShard(accounts, { maxAccountsPerRun: 20, shardIndex: 2 });
assert.equal(shard.length, 20);
assert.equal(shard[0].username, 'account40');
assert.equal(shard[5].username, 'account0');

const approvalWinner = { username: 'approved.cafe', priority: 1, approvedDeals: 3, rejectedDeals: 0, approvalRate: 1 };
const approvalShard = selectAccountShard(
  [...accounts.slice(0, 12), approvalWinner],
  { maxAccountsPerRun: 6, shardIndex: 0 },
);
assert.equal(approvalShard[0].username, approvalWinner.username, 'final app approvals reserve an account slot before blind rotation');

const weightedAccounts = [
  ...Array.from({ length: 8 }, (_, index) => ({
    username: `merchant${index}.cafe`,
    accountType: 'merchant',
    manualApprovedDeals: index === 0 ? 1 : 6,
    manualRejectedDeals: index === 0 ? 0 : 0,
    priority: 50 - index,
  })),
  { username: 'foodiewien', accountType: 'creator', scoutApprovedDeals: 4, scoutRejectedDeals: 1, priority: 80 },
  { username: 'viennaeats', accountType: 'discovery', scoutApprovedDeals: 3, scoutRejectedDeals: 1, priority: 70 },
  { username: 'newaccountlead', accountType: 'unknown', priority: 10 },
];
const weightedShard = selectAccountShard(weightedAccounts, { maxAccountsPerRun: 10, shardIndex: 0 });
assert.equal(weightedShard.filter((account) => account.accountType === 'merchant').length, 7);
assert.equal(weightedShard.filter((account) => ['creator', 'discovery'].includes(account.accountType)).length, 2);
assert.equal(weightedShard.filter((account) => account.accountType === 'unknown').length, 1);
assert.notEqual(
  weightedShard[0].username,
  'merchant0.cafe',
  'one approval is smoothed and cannot outrank merchants with a meaningful successful sample',
);

const hashtagPool = Array.from({ length: 12 }, (_, index) => `wientag${index}`);
const hashtagState = {
  hashtagPerformance: {
    wientag10: { recentFetched: 10, recentAccepted: 99 },
    wientag11: { recentFetched: 10, recentAccepted: 40, recentNewAccepted: 4 },
  },
};
const hashtagShardA = selectHashtagShard(hashtagPool, { maxHashtagsPerRun: 6, shardIndex: 0 }, hashtagState);
const hashtagShardB = selectHashtagShard(hashtagPool, { maxHashtagsPerRun: 6, shardIndex: 1 }, hashtagState);
assert.equal(hashtagShardA.length, 6);
assert.equal(hashtagShardB.length, 6);
assert.equal(hashtagShardA[0], 'wientag11');
assert.equal(hashtagShardB[0], 'wientag11', 'a productive hashtag stays in the exploitation budget');
assert.notDeepEqual(hashtagShardA, hashtagShardB, 'the remaining hashtag budget explores a different shard');

const productiveHashtagPool = Array.from({ length: 12 }, (_, index) => `productive${index}`);
const productiveHashtagState = {
  hashtagPerformance: Object.fromEntries(productiveHashtagPool.slice(0, 6).map((tag, index) => [tag, {
    recentFetched: 20,
    recentNewAccepted: 6 - index,
  }])),
};
const productiveHashtagShard = selectHashtagShard(
  productiveHashtagPool,
  { maxHashtagsPerRun: 12, shardIndex: 0 },
  productiveHashtagState,
);
assert.deepEqual(
  productiveHashtagShard.slice(0, 6),
  productiveHashtagPool.slice(0, 6),
  'half of the hashtag budget stays reserved for proven net-new yield',
);

assert.deepEqual(
  extractMentionedUsernames({ caption: 'Deal bei @Merchant.One mit @second_cafe, nicht @freefinderwien.' }),
  ['merchant.one', 'second_cafe'],
  'mentioned merchants become Business Discovery candidates without targeting the app account',
);

const unconfigured = await runMetaInstagramCollector({
  now,
  env: { META_INSTAGRAM_REQUIRE_SOURCE: '1' },
  write: false,
});
assert.equal(unconfigured.report.status, 'not-configured');
assert.equal(unconfigured.shouldFail, true);

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meta-instagram-test-'));
const outputPath = path.join(tempDir, 'deals.json');
const reportPath = path.join(tempDir, 'report.json');
const statePath = path.join(tempDir, 'state.json');
const userAccessToken = 'auto-discovery-user-token';
const pageAccessToken = 'auto-discovery-page-token';
const autoDiscoveryConfig = {
  ...buildConfig({
    INSTAGRAM_ACCESS_TOKEN: userAccessToken,
    META_INSTAGRAM_MAX_RETRIES: '0',
  }, now),
  explicitAccounts: ['autocafe'],
  hashtags: [],
  maxAccountsPerRun: 1,
  outputPath,
  reportPath,
  statePath,
};
const autoDiscoveryRun = await runMetaInstagramCollector({
  now,
  config: autoDiscoveryConfig,
  paths: {
    watchlistPath: path.join(tempDir, 'missing-watchlist.json'),
    registryPath: path.join(tempDir, 'missing-registry.json'),
  },
  fetchImpl: async (rawUrl) => {
    const url = new URL(rawUrl);
    if (url.pathname.endsWith('/me/accounts')) {
      assert.equal(url.searchParams.get('access_token'), userAccessToken);
      return new Response(JSON.stringify({
        data: [{
          id: 'page-123',
          access_token: pageAccessToken,
          instagram_business_account: { id: 'ig-123', username: 'freefinderwien' },
        }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url.pathname.endsWith('/ig-123')) {
      assert.equal(url.searchParams.get('access_token'), pageAccessToken);
      assert.match(url.searchParams.get('fields'), /media_url/);
      assert.match(url.searchParams.get('fields'), /children\{/);
      return new Response(JSON.stringify({
        business_discovery: {
          username: 'autocafe',
          name: 'Auto Café',
          media: {
            data: [{
              id: 'auto-media-1',
              caption: 'Heute in 1020 Wien: 1+1 Kaffee gratis.',
              permalink: 'https://www.instagram.com/p/AUTO_DISCOVERY_1/',
              timestamp: '2026-07-17T09:00:00.000Z',
            }, {
              id: 'auto-media-2',
              caption: 'Heute in 1020 Wien: 1+1 Kaffee gratis.',
              permalink: 'https://www.instagram.com/reel/AUTO_DISCOVERY_2/',
              timestamp: '2026-07-17T09:01:00.000Z',
            }],
          },
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    throw new Error(`unexpected Meta test URL: ${url.pathname}`);
  },
  write: false,
});
assert.equal(autoDiscoveryRun.report.sources.instagramGraph.identity.status, 'ok');
assert.equal(autoDiscoveryRun.report.sources.instagramGraph.identity.source, 'facebook-managed-pages');
assert.equal(autoDiscoveryRun.payload.totalDeals, 1, 'Graph discovery collapses identical offer crossposts before dispatch');
assert.doesNotMatch(JSON.stringify(autoDiscoveryRun), /auto-discovery-(?:user|page)-token/, 'identity discovery tokens must stay out of reports and output');

const backfillConfig = {
  ...buildConfig({
    INSTAGRAM_ACCESS_TOKEN: 'backfill-token',
    INSTAGRAM_USER_ID: 'ig-backfill-user',
    META_INSTAGRAM_ACCOUNTS: 'a.broken,b.good',
    META_INSTAGRAM_HASHTAGS: '',
    META_INSTAGRAM_MAX_ACCOUNTS_PER_RUN: '1',
    META_INSTAGRAM_MAX_ACCOUNT_BACKFILL: '1',
    META_INSTAGRAM_SHARD_INDEX: '0',
    META_INSTAGRAM_MEDIA_OCR_ENABLED: '0',
    META_INSTAGRAM_MAX_RETRIES: '0',
  }, now),
  hashtags: [],
  outputPath: path.join(tempDir, 'backfill-output.json'),
  reportPath: path.join(tempDir, 'backfill-report.json'),
  statePath: path.join(tempDir, 'backfill-state.json'),
};
const backfillRun = await runMetaInstagramCollector({
  now,
  config: backfillConfig,
  paths: {
    watchlistPath: path.join(tempDir, 'missing-watchlist.json'),
    registryPath: path.join(tempDir, 'missing-registry.json'),
    candidatePaths: [],
  },
  fetchImpl: async (rawUrl) => {
    const url = new URL(rawUrl);
    const fields = url.searchParams.get('fields') || '';
    if (fields.includes('business_discovery.username(a.broken)')) {
      return new Response(JSON.stringify({
        error: { message: 'Invalid user id', code: 110 },
      }), { status: 400, headers: { 'content-type': 'application/json' } });
    }
    if (fields.includes('business_discovery.username(b.good)')) {
      return new Response(JSON.stringify({
        business_discovery: {
          username: 'b.good',
          name: 'Backfill Cafe',
          media: {
            data: [{
              id: 'backfill-media-1',
              caption: 'Heute in 1020 Wien: 1+1 Kaffee gratis.',
              permalink: 'https://www.instagram.com/p/BACKFILLPOST1/',
              timestamp: '2026-07-17T09:00:00.000Z',
            }],
          },
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    throw new Error(`unexpected backfill URL: ${rawUrl}`);
  },
  write: false,
});
assert.deepEqual(
  backfillRun.report.selectedAccounts.map((account) => account.username),
  ['a.broken', 'b.good'],
  'an invalid account is replaced by the next reserve account in the same run',
);
assert.equal(backfillRun.report.sources.instagramGraph.accountAttempts, 2);
assert.equal(backfillRun.report.sources.instagramGraph.successfulAccounts, 1);
assert.equal(backfillRun.report.sources.instagramGraph.backfillAttempts, 1);
assert.equal(backfillRun.payload.totalDeals, 1, 'account backfill recovers the deal that a failed slot would have missed');

const candidatePath = path.join(tempDir, 'candidate-accounts.json');
fs.writeFileSync(candidatePath, JSON.stringify({
  deals: [{
    ownerUsername: 'new.graph.cafe',
    category: 'kaffee',
    viennaVerified: true,
    url: 'https://www.instagram.com/p/CANDIDATEPOST/',
  }],
}));
const candidateCatalog = loadAccountCatalog(buildConfig({}, now), {
  watchlistPath: path.join(tempDir, 'missing-watchlist.json'),
  registryPath: path.join(tempDir, 'missing-registry.json'),
  candidatePaths: [candidatePath],
});
assert.equal(candidateCatalog.length, 1);
assert.equal(candidateCatalog[0].username, 'new.graph.cafe');
assert.equal(candidateCatalog[0].verifiedVienna, false, 'candidate queues may target an account but cannot self-verify its Vienna location');

const mentionCandidatePath = path.join(tempDir, 'mention-candidates.json');
fs.writeFileSync(mentionCandidatePath, JSON.stringify({
  deals: [{
    ownerUsername: 'food.discovery',
    caption: 'Neues 1+1-Angebot bei @merchant.from.caption in 1070 Wien.',
    sourcePublishedAt: '2026-07-17T09:00:00.000Z',
  }],
}));
const blockedRegistryPath = path.join(tempDir, 'blocked-registry.json');
fs.writeFileSync(blockedRegistryPath, JSON.stringify({
  accounts: [
    { username: 'blocked.merchant', blockedByModeration: true },
    { username: 'allowed.merchant', priorityScore: 70 },
  ],
}));
const feedbackCatalog = loadAccountCatalog(buildConfig({
  META_INSTAGRAM_ACCOUNTS: 'blocked.merchant',
}, now), {
  watchlistPath: path.join(tempDir, 'missing-watchlist.json'),
  registryPath: blockedRegistryPath,
  candidatePaths: [mentionCandidatePath],
});
assert.equal(feedbackCatalog.some((account) => account.username === 'blocked.merchant'), false, 'moderated providers never consume Graph account slots');
assert.equal(feedbackCatalog.some((account) => account.username === 'merchant.from.caption'), true, 'caption mentions feed the account discovery loop');

const learnedCatalog = loadAccountCatalog(buildConfig({}, now), {
  watchlistPath: path.join(tempDir, 'missing-watchlist.json'),
  registryPath: blockedRegistryPath,
  candidatePaths: [],
}, {
  discoveredAccounts: {
    'fresh.graph.merchant': {
      username: 'fresh.graph.merchant',
      priority: 98,
      lastCandidateAt: '2026-07-17T09:00:00.000Z',
    },
    'blocked.merchant': {
      username: 'blocked.merchant',
      priority: 99,
      lastCandidateAt: '2026-07-17T09:00:00.000Z',
    },
  },
});
assert.equal(learnedCatalog.some((account) => account.username === 'fresh.graph.merchant'), true, 'Graph discoveries feed the account catalog');
assert.equal(learnedCatalog.some((account) => account.username === 'blocked.merchant'), false, 'moderation also applies to learned Graph accounts');

const learningStatePath = path.join(tempDir, 'learning-state.json');
const learningConfig = {
  ...buildConfig({
    INSTAGRAM_ACCESS_TOKEN: 'learning-token',
    INSTAGRAM_USER_ID: 'ig-learning-user',
    META_INSTAGRAM_HASHTAGS: 'wienessen',
    META_INSTAGRAM_MEDIA_OCR_ENABLED: '0',
    META_INSTAGRAM_MAX_RETRIES: '0',
  }, now),
  explicitAccounts: [],
  hashtags: ['wienessen'],
  outputPath: path.join(tempDir, 'learning-output.json'),
  reportPath: path.join(tempDir, 'learning-report.json'),
  statePath: learningStatePath,
};
const learningFetch = async (rawUrl) => {
  const url = new URL(rawUrl);
  if (url.pathname.endsWith('/ig_hashtag_search')) {
    return new Response(JSON.stringify({ data: [{ id: 'learning-hashtag-id' }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  if (url.pathname.endsWith('/learning-hashtag-id/recent_media')) {
    return new Response(JSON.stringify({
      data: [{
        id: 'learning-media-1',
        username: 'new.graph.cafe',
        caption: 'Heute in 1070 Wien: 1+1 Kaffee gratis bei @partner.cafe.',
        permalink: 'https://www.instagram.com/p/LEARNINGPOST1/',
        timestamp: '2026-07-17T09:00:00.000Z',
      }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  throw new Error(`unexpected learning URL: ${url.pathname}`);
};
const firstLearningRun = await runMetaInstagramCollector({
  now,
  config: learningConfig,
  paths: {
    watchlistPath: path.join(tempDir, 'missing-watchlist.json'),
    registryPath: path.join(tempDir, 'missing-registry.json'),
    candidatePaths: [],
  },
  fetchImpl: learningFetch,
  write: false,
});
assert.equal(firstLearningRun.report.newDeals, 1);
assert.equal(firstLearningRun.report.sources.instagramGraph.newAccepted, 1);
assert.equal(firstLearningRun.state.discoveredAccounts['new.graph.cafe'].priority, 98);
assert.equal(firstLearningRun.state.discoveredAccounts['partner.cafe'].priority, 88);
assert.equal(firstLearningRun.report.accountDiscovery.newThisRun, 2);

fs.writeFileSync(learningStatePath, JSON.stringify({
  ...firstLearningRun.state,
  discoveredAccounts: {},
}));
const repeatedLearningRun = await runMetaInstagramCollector({
  now: new Date(now.getTime() + 60 * 60 * 1000),
  config: learningConfig,
  paths: {
    watchlistPath: path.join(tempDir, 'missing-watchlist.json'),
    registryPath: path.join(tempDir, 'missing-registry.json'),
    candidatePaths: [],
  },
  fetchImpl: learningFetch,
  write: false,
});
assert.equal(repeatedLearningRun.payload.totalDeals, 1, 'observation state must never suppress collector output');
assert.equal(repeatedLearningRun.report.newDeals, 0, 'the same post is no longer counted as net-new');
assert.equal(repeatedLearningRun.report.sources.instagramGraph.newAccepted, 0);
assert.equal(repeatedLearningRun.state.hashtagPerformance.wienessen.recentNewAccepted, 0.75);

const cooldownStatePath = path.join(tempDir, 'cooldown-state.json');
const cooldownConfig = {
  ...buildConfig({
    INSTAGRAM_ACCESS_TOKEN: 'cooldown-token',
    INSTAGRAM_USER_ID: 'ig-cooldown-user',
    META_INSTAGRAM_ACCOUNTS: 'broken.account',
    META_INSTAGRAM_HASHTAGS: '',
    META_INSTAGRAM_MEDIA_OCR_ENABLED: '0',
    META_INSTAGRAM_MAX_RETRIES: '0',
  }, now),
  hashtags: [],
  outputPath: path.join(tempDir, 'cooldown-output.json'),
  reportPath: path.join(tempDir, 'cooldown-report.json'),
  statePath: cooldownStatePath,
};
const firstCooldownRun = await runMetaInstagramCollector({
  now,
  config: cooldownConfig,
  paths: {
    watchlistPath: path.join(tempDir, 'missing-watchlist.json'),
    registryPath: path.join(tempDir, 'missing-registry.json'),
    candidatePaths: [],
  },
  fetchImpl: async () => new Response(JSON.stringify({
    error: { message: 'Invalid user id', code: 110 },
  }), { status: 400, headers: { 'content-type': 'application/json' } }),
  write: false,
});
assert.equal(firstCooldownRun.shouldFail, true);
assert.equal(firstCooldownRun.state.sourceFailures.accounts['broken.account'].code, '110');
assert.equal(firstCooldownRun.state.sourceFailures.accounts['broken.account'].cooldownHours, 720);
const legacyCooldownState = structuredClone(firstCooldownRun.state);
legacyCooldownState.sourceFailures.accounts['broken.account'].cooldownHours = 168;
legacyCooldownState.sourceFailures.accounts['broken.account'].cooldownUntil = new Date(now.getTime() + 168 * 60 * 60 * 1000).toISOString();
fs.writeFileSync(cooldownStatePath, JSON.stringify(legacyCooldownState));
let cooldownRequests = 0;
const secondCooldownRun = await runMetaInstagramCollector({
  now: new Date(now.getTime() + 200 * 60 * 60 * 1000),
  config: cooldownConfig,
  paths: {
    watchlistPath: path.join(tempDir, 'missing-watchlist.json'),
    registryPath: path.join(tempDir, 'missing-registry.json'),
    candidatePaths: [],
  },
  fetchImpl: async () => {
    cooldownRequests += 1;
    throw new Error('a cooling-down source must not be requested');
  },
  write: false,
});
assert.equal(cooldownRequests, 0);
assert.equal(secondCooldownRun.report.sources.instagramGraph.skippedCooldown.accounts, 1);
assert.equal(secondCooldownRun.state.sourceFailures.accounts['broken.account'].cooldownHours, 720, 'legacy weekly code-110 cooldowns migrate to one month');
assert.equal(secondCooldownRun.report.sources.instagramGraph.status, 'degraded');
assert.equal(secondCooldownRun.shouldFail, false, 'cooldown is a controlled degraded state, not a total collector outage');

let repeatedFailureRequests = 0;
const repeatedFailureRun = await runMetaInstagramCollector({
  now: new Date(now.getTime() + 720 * 60 * 60 * 1000),
  config: cooldownConfig,
  paths: {
    watchlistPath: path.join(tempDir, 'missing-watchlist.json'),
    registryPath: path.join(tempDir, 'missing-registry.json'),
    candidatePaths: [],
  },
  fetchImpl: async () => {
    repeatedFailureRequests += 1;
    return new Response(JSON.stringify({
      error: { message: 'Invalid user id again', code: 110 },
    }), { status: 400, headers: { 'content-type': 'application/json' } });
  },
  write: false,
});
assert.equal(repeatedFailureRequests, 1);
assert.equal(repeatedFailureRun.state.sourceFailures.accounts['broken.account'].count, 2);
assert.equal(repeatedFailureRun.state.sourceFailures.accounts['broken.account'].cooldownHours, 720, 'invalid Graph accounts stay quarantined for one month');

const lastGoodPayload = {
  lastUpdated: '2026-07-16T10:00:00.000Z',
  source: 'meta-instagram',
  totalDeals: 1,
  deals: [{ id: 'last-good', title: 'Last good Meta deal' }],
};
const lastGoodState = {
  version: 1,
  hashtagIds: { gratiswien: '123' },
  seenIds: { 'meta-ad-last-good': '2026-07-16T10:00:00.000Z' },
};
fs.writeFileSync(outputPath, JSON.stringify(lastGoodPayload));
fs.writeFileSync(statePath, JSON.stringify(lastGoodState));

const unconfiguredPreserved = await runMetaInstagramCollector({
  now,
  env: {
    META_INSTAGRAM_REQUIRE_SOURCE: '1',
    META_INSTAGRAM_OUTPUT_PATH: outputPath,
    META_INSTAGRAM_REPORT_PATH: reportPath,
    META_INSTAGRAM_STATE_PATH: statePath,
  },
});
assert.equal(unconfiguredPreserved.report.status, 'not-configured');
assert.deepEqual(JSON.parse(fs.readFileSync(outputPath, 'utf8')), lastGoodPayload, 'missing configuration must preserve last-good output');
assert.deepEqual(JSON.parse(fs.readFileSync(statePath, 'utf8')), lastGoodState, 'missing configuration must preserve state');

const failedPreserved = await runMetaInstagramCollector({
  now,
  env: {
    META_AD_LIBRARY_ACCESS_TOKEN: 'test-token',
    META_AD_LIBRARY_SEARCH_TERMS: 'Wien gratis',
    META_AD_LIBRARY_MAX_PAGES_PER_TERM: '1',
    META_INSTAGRAM_MAX_RETRIES: '0',
    META_INSTAGRAM_OUTPUT_PATH: outputPath,
    META_INSTAGRAM_REPORT_PATH: reportPath,
    META_INSTAGRAM_STATE_PATH: statePath,
  },
  fetchImpl: async () => new Response('{"error":{"message":"temporary outage"}}', {
    status: 503,
    headers: { 'content-type': 'application/json' },
  }),
});
assert.equal(failedPreserved.report.status, 'failed');
assert.equal(failedPreserved.shouldFail, true);
assert.deepEqual(JSON.parse(fs.readFileSync(outputPath, 'utf8')), lastGoodPayload, 'an all-source failure must preserve last-good output');
const failedDeliveryState = JSON.parse(fs.readFileSync(statePath, 'utf8'));
assert.deepEqual(failedDeliveryState.seenIds, lastGoodState.seenIds, 'an all-source failure must preserve delivery state');
assert.deepEqual(failedDeliveryState.hashtagIds, lastGoodState.hashtagIds);
assert.equal(failedDeliveryState.adLibraryFailure.status, 503, 'API cooldown is retained without marking any deal delivered');

const apiRun = await runMetaInstagramCollector({
  now,
  env: {
    META_AD_LIBRARY_ACCESS_TOKEN: 'test-token',
    META_AD_LIBRARY_SEARCH_TERMS: 'Wien gratis',
    META_AD_LIBRARY_MAX_PAGES_PER_TERM: '1',
    META_INSTAGRAM_STATE_PATH: path.join(tempDir, 'isolated-ad-state.json'),
  },
  fetchImpl: async (url) => {
    assert.match(String(url), /ads_archive/);
    assert.match(String(url), /publisher_platforms/);
    return new Response(JSON.stringify({
      data: [{
        id: 'api-test-ad',
        page_id: 'page-test',
        page_name: 'Wien Kaffee Test',
        ad_delivery_start_time: '2026-07-17T08:00:00.000Z',
        ad_creative_bodies: ['Heute in Wien: ein Espresso gratis'],
        ad_snapshot_url: 'https://www.facebook.com/ads/archive/render_ad/?id=api-test-ad&access_token=api-response-secret',
        publisher_platforms: ['INSTAGRAM'],
        target_locations: [{ name: 'Vienna' }],
      }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  },
  write: false,
});
assert.equal(apiRun.report.status, 'ok');
assert.equal(apiRun.payload.totalDeals, 1);
assert.equal(apiRun.report.sources.adLibrary.fetched, 1);
assert.doesNotMatch(JSON.stringify(apiRun), /api-response-secret/, 'API response tokens must not enter payload, report, or state');

const thrownSecret = 'audit-secret-123';
const thrownNetworkFailure = await runMetaInstagramCollector({
  now,
  env: {
    META_AD_LIBRARY_ACCESS_TOKEN: thrownSecret,
    META_AD_LIBRARY_SEARCH_TERMS: 'Wien gratis',
    META_AD_LIBRARY_MAX_PAGES_PER_TERM: '1',
    META_INSTAGRAM_MAX_RETRIES: '0',
    META_INSTAGRAM_STATE_PATH: path.join(tempDir, 'isolated-ad-state.json'),
  },
  fetchImpl: async (url) => {
    throw new Error(`network failure for ${url}`);
  },
  write: false,
});
assert.doesNotMatch(JSON.stringify(thrownNetworkFailure), new RegExp(thrownSecret), 'thrown network errors must redact access tokens before entering reports');

fs.writeFileSync(statePath, JSON.stringify({
  ...lastGoodState,
  seenIds: { 'meta-ad-api-test-ad': '2026-07-17T09:00:00.000Z' },
}));
const observedButUndelivered = await runMetaInstagramCollector({
  now,
  env: {
    META_AD_LIBRARY_ACCESS_TOKEN: 'test-token',
    META_AD_LIBRARY_SEARCH_TERMS: 'Wien gratis',
    META_AD_LIBRARY_MAX_PAGES_PER_TERM: '1',
    META_INSTAGRAM_OUTPUT_PATH: outputPath,
    META_INSTAGRAM_REPORT_PATH: reportPath,
    META_INSTAGRAM_STATE_PATH: statePath,
  },
  fetchImpl: async () => new Response(JSON.stringify({
    data: [{
      id: 'api-test-ad',
      page_id: 'page-test',
      page_name: 'Kaffee Test',
      ad_delivery_start_time: '2026-07-17T08:00:00.000Z',
      ad_creative_bodies: ['Heute in Wien: ein Espresso gratis'],
      ad_snapshot_url: 'https://www.facebook.com/ads/archive/render_ad/?id=api-test-ad',
      publisher_platforms: ['INSTAGRAM'],
      target_locations: [{ name: 'Vienna' }],
    }],
  }), { status: 200, headers: { 'content-type': 'application/json' } }),
  write: false,
});
assert.equal(observedButUndelivered.payload.totalDeals, 1, 'observed state is not proof of Slack delivery and must not suppress output');

const healthMissing = await runMetaInstagramGraphHealthCheck({
  env: {
    META_INSTAGRAM_REQUIRE_SOURCE: '1',
    META_INSTAGRAM_AUTH_REPORT_PATH: path.join(tempDir, 'missing-health.json'),
  },
  write: false,
});
assert.equal(healthMissing.ok, false);
assert.equal(healthMissing.report.status, 'missing-credentials');

const healthOk = await runMetaInstagramGraphHealthCheck({
  env: {
    INSTAGRAM_ACCESS_TOKEN: 'graph-user-token',
    META_INSTAGRAM_MAX_RETRIES: '0',
    META_INSTAGRAM_AUTH_REPORT_PATH: path.join(tempDir, 'ok-health.json'),
  },
  fetchImpl: async (rawUrl) => {
    const url = new URL(rawUrl);
    if (url.pathname.endsWith('/me') && url.searchParams.get('fields')?.includes('instagram_business_account')) {
      return new Response(JSON.stringify({
        id: 'user-1',
        name: 'FreeFinder Admin',
        instagram_business_account: { id: 'ig-health-1', username: 'freefinderwien' },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url.pathname.endsWith('/ig-health-1/media')) {
      return new Response(JSON.stringify({
        data: [{
          id: 'media-1',
          caption: 'Heute in Wien: Espresso gratis',
          permalink: 'https://www.instagram.com/p/HEALTH1/',
          timestamp: '2026-07-17T08:00:00.000Z',
        }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url.pathname.endsWith('/ig-health-1') && url.searchParams.get('fields')?.includes('business_discovery')) {
      return new Response(JSON.stringify({
        business_discovery: {
          username: 'ciosgrill',
          name: 'CIOS Grill',
          media: { data: [] },
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    throw new Error(`unexpected healthcheck URL: ${url.pathname}`);
  },
  write: false,
});
assert.equal(healthOk.ok, true);
assert.equal(healthOk.report.status, 'ok');
assert.doesNotMatch(JSON.stringify(healthOk.report), /graph-user-token/, 'healthcheck report must not include access tokens');

const configuredHealthRequests = [];
const configuredHealth = await runMetaInstagramGraphHealthCheck({
  env: {
    INSTAGRAM_ACCESS_TOKEN: 'configured-user-token',
    INSTAGRAM_USER_ID: 'ig-health-configured',
    META_INSTAGRAM_MAX_RETRIES: '0',
    META_INSTAGRAM_AUTH_REPORT_PATH: path.join(tempDir, 'configured-health.json'),
  },
  fetchImpl: async (rawUrl) => {
    const url = new URL(rawUrl);
    configuredHealthRequests.push(url);
    if (url.pathname.endsWith('/me')) {
      assert.equal(url.searchParams.get('fields'), 'id,name');
      return new Response(JSON.stringify({ id: 'user-configured', name: 'FreeFinder Admin' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.pathname.endsWith('/ig-health-configured/media')) {
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.pathname.endsWith('/ig-health-configured') && url.searchParams.get('fields')?.includes('business_discovery')) {
      return new Response(JSON.stringify({
        business_discovery: {
          username: 'ciosgrill',
          name: 'CIOS Grill',
          media: { data: [] },
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    throw new Error(`unexpected configured healthcheck URL: ${url.pathname}`);
  },
  write: false,
});
assert.equal(configuredHealth.ok, true);
assert.equal(configuredHealth.report.status, 'ok');
assert.equal(configuredHealthRequests.some((url) => url.pathname.endsWith('/me/accounts')), false);
assert.doesNotMatch(JSON.stringify(configuredHealth.report), /configured-user-token/, 'configured healthcheck report must not include access tokens');

fs.writeFileSync(statePath, JSON.stringify({ version: 1, hashtagIds: {}, seenIds: {} }));
const rotatingAds = Array.from({ length: 5 }, (_, index) => ({
  id: `rotation-${index + 1}`,
  page_id: `page-${index + 1}`,
  page_name: `Kaffee ${index + 1}`,
  ad_delivery_start_time: `2026-07-17T0${8 - index}:00:00.000Z`,
  ad_creative_bodies: [`Heute in Wien: Espresso ${index + 1} gratis`],
  ad_snapshot_url: `https://www.facebook.com/ads/archive/render_ad/?id=rotation-${index + 1}`,
  publisher_platforms: ['INSTAGRAM'],
  target_locations: [{ name: 'Vienna' }],
}));
const rotationOptions = {
  now,
  env: {
    META_AD_LIBRARY_ACCESS_TOKEN: 'test-token',
    META_AD_LIBRARY_SEARCH_TERMS: 'Wien gratis',
    META_AD_LIBRARY_MAX_PAGES_PER_TERM: '1',
    META_INSTAGRAM_MAX_DEALS_PER_RUN: '2',
    META_INSTAGRAM_OUTPUT_PATH: outputPath,
    META_INSTAGRAM_REPORT_PATH: reportPath,
    META_INSTAGRAM_STATE_PATH: statePath,
  },
  fetchImpl: async () => new Response(JSON.stringify({ data: rotatingAds }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  }),
};
const rotationRun = (minuteOffset) => runMetaInstagramCollector({
  ...rotationOptions,
  now: new Date(now.getTime() + minuteOffset * 60 * 1000),
});
const rotationFirst = await rotationRun(0);
const rotationSecond = await rotationRun(1);
const rotationThird = await rotationRun(2);
const rotationFourth = await rotationRun(3);
const firstBatchIds = new Set(rotationFirst.payload.deals.map((deal) => deal.id));
const secondBatchIds = new Set(rotationSecond.payload.deals.map((deal) => deal.id));
assert.equal(firstBatchIds.size, 2);
assert.equal(secondBatchIds.size, 2);
assert.equal([...firstBatchIds].some((id) => secondBatchIds.has(id)), false, 'rows beyond the per-run limit must rotate into the next batch');
assert.equal(rotationSecond.report.newDeals, 0, 'accepted rows beyond the output cap must not inflate net-new yield on the next run');
assert.deepEqual(
  rotationFourth.payload.deals.map((deal) => deal.id),
  ['meta-ad-rotation-2', 'meta-ad-rotation-3'],
  'rotation continues by oldest observation after every row has been seen once',
);
assert.equal(rotationThird.payload.deals.length, 2);

fs.rmSync(tempDir, { recursive: true, force: true });

console.log('meta instagram collector tests passed');

{
  const body='Bei Direktbuchung erhalten Sie zusätzlich ein Guthaben für unser Restaurant. Buchen Sie jetzt und sparen Sie 20 % auf Ihre Auszeit in Wien.';
  const item=normalizeAdLibraryItem({id:'12734',page_name:'Hotel Wien',ad_delivery_start_time:'2026-07-16T07:00:00.000Z',
    ad_creative_bodies:[body,body],ad_creative_link_titles:['20% Off Vienna Stays','20% Off Vienna Stays'],
    ad_snapshot_url:'https://www.facebook.com/ads/archive/render_ad/?id=12734',publisher_platforms:['instagram']},config,now);
  assert.equal(item.deal?.category,'reisen',item.rejection);
  assert.equal(item.deal.description.split('Direktbuchung').length,2);
}
