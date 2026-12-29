import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomBytes} from 'node:crypto';
import {consumerOfferAssessment as assess, automaticSlackOfferAssessment as forSlack, filterDiscoveryDeals} from '../scraper/deal-discovery-policy.js';
import {getNonGuaranteedPromotionReason} from '../scraper/promotion-quality-utils.js';
import {validateDealsForSlack} from '../scraper/deal-validity-agent.js';
import {postSlackMessage, buildSlackMessage, prepareKey4ReviewDeals, prepareSocialFoodReviewDeals,
  selectFirecrawlReviewDeals, normalizeDealWithGraphEvidence, acknowledgeSlackDiscovery} from '../scraper/slack-notify.js';
import {deliverTikTokSlack} from '../scraper/tiktok-official-slack.js';
import {attachDiscoveryReceipts} from '../scraper/discovery-work-handoff.js';
import {saveDiscoveryState,loadDiscoveryState} from '../scraper/discovery-work-state.js';

const now = new Date('2026-12-17T17:00:00Z');
const card = {id:'fixture',title:'Gratis Pizza',category:'essen',brand:'Pizzeria Uno',address:'Testgasse 1, 1070 Wien',
  source:'Lokal',sourcePublishedAt:'2026-12-16T13:10:00.000Z',url:'https://example.test/offer',validUntil:'2026-12-19'};
const validate = (d, approval=true) => validateDealsForSlack([d], {now,communityApproval:approval,
  inspectDealUrlHealth:async url=>({ok:true,status:200,finalUrl:url,dateHints:{},contentHints:{}})});
const wheel = 'Glücksrad drehen und eine Pizza gratis bekommen!';
const clock = 'Stopp die Stoppuhr exakt bei 10,00 Sekunden und dein Burger ist gratis!';
const ad = 'Mit der digitalen Stempelkarte stempeln sich deine Gäste selbst am Aufsteller. Jetzt 14 Tage kostenlos testen.';

test('automated cards need a customer benefit even if their source marked them as an offer',async t=>{
  let requests=0;
  t.mock.method(globalThis,'fetch',async()=>{requests++;throw Error('offline');});
  const inputs=[
    ['non-customer-free-claim',{title:'Tauben fahren gratis',category:'wien',metaGraphCaption:'Tauben fahren gratis. #humor',promotionEvidence:'gratis'}],
    ['free-viewing-reference',{title:'Clip verpasst? Folge kostenlos auf Joyn nachholen.',category:'wien',promotionEvidence:'kostenlos'}],
    ['free-entry-with-minimum-spend',{title:'Eintritt frei',category:'kultur',metaGraphCaption:'Eintritt frei, aber 15€ Mindestkonsumation pro Person. Keine Mindestkonsumation für U30.'}],
    ['free-entry-with-minimum-spend',{title:'Free entry',category:'kultur',terms:'Minimum spend: €15 per guest'}],
    ['promotion-without-saving',{title:'☝️ AKTION!',description:'Essbare Bilder für eine Torte: Preis 10 €.',promotionEvidence:'AKTION'}],
    ['promotion-without-saving',{title:'Lunch special: 8 dishes, €12.90 each',metaGraphCaption:'Lunch menu Mo–Fr 11:30–16:00 Uhr. Je 12,90 €.',promotionEvidence:'special'}],
    ['sale-without-saving',{title:'Ramen-Masterclass',description:'Ramen Kochkurs auch als Gutschein zum Verschenken. Buchung online.',socialFoodReview:true,expiryKind:'review-ttl'}],
    ['sale-without-saving',{title:'Gutscheine online kaufen',description:'Ein Geschenk für alle. Kostenloser Versand.'}],
    ['promotion-without-saving',{title:'Our Lunch Deal',socialFoodReview:true,description:'Lunch Deal Monday to Friday 12:00–15:00. Seasonal food in Vienna.'}],
    ['promotion-without-saving',{title:'Mittagsangebot',description:'Von Montag bis Freitag zum Mittagessen vorbeikommen!'}],
    ['housing-notification-service',{title:'Kostenlos',category:'wien',description:'Der Wohnungsalarm schickt dir eine Nachricht, wenn eine Genossenschaftswohnung frei wird. Kostenlos.'}],
    ['business-card-prototype',{title:'Kostenlos',category:'kaffee',description:'9 Stempel weg? Kommentiere KARTE und wir bauen dir deine als Entwurf. Kostenlos! #stempelkarte #café'}],
    ['free-flow-without-saving',{title:'Free-Flow-Empfang',category:'wien',description:'Menü für 175 € pro Person inkl. Free Flow Limonade.',promotionEvidence:'Free'}],
    ['matching-service-without-offer',{title:'Gratis, Link im Profil',category:'wien',description:'Mitspieler in Wien findest du bei uns. Gratis, Link im Profil.'}],
    ['ticket-price-without-saving',{title:'Familienticket für nur 38 €',description:'Zum Schokoladenfestival mit 2 Erwachsenen und 2 Kindern. Jetzt Tickets sichern.'}],
    ['offer-boilerplate',{title:'☝️ AKTION!',description:'Angebot – Details ansehen'}],
    ['offer-boilerplate',{title:'Pizzeria Uno: Angebot – Details ansehen'}],
  ];
  for (const [reason,fields] of inputs) {
    const deal={...card,...fields,originSource:'Meta Instagram Hashtag API'};
    assert.ok(['pass','review'].includes(assess(deal).status),reason);
    assert.equal(forSlack(deal).reason,reason);
    assert.deepEqual(filterDiscoveryDeals([deal]).deals,[deal]);
    const result=filterDiscoveryDeals([deal],{automatic:true});
    assert.deepEqual(result.deals,[]);
    assert.equal(result.heldCounts[reason]||result.reasonCounts[reason],1);
    assert.equal(await postSlackMessage('offline',null,0,deal),null);
    const tt={...deal,collectionMode:'official-api',distance:'1070 Wien',expires:card.validUntil,
      url:'https://www.tiktok.com/@pizza/video/7710010123312200001'};
    const delivery=await deliverTikTokSlack({deals:[tt],token:'fixture',channel:'C123456789',now});
    assert.equal(delivery.counts.suppressed,1);
  }
  assert.equal(requests,0);
});

test('concrete food offers, discounts and genuinely free events retain the original safeguards',()=>{
  const positives=[
    {title:'Mit 165 Punkten Dürüm gratis',expiryKind:'review-ttl'},
    {title:'Gratis Kaffee für alle',caption:'Tauben fahren gratis. Eröffnung in Wien: Gratis Kaffee für alle! #humor'},
    {title:'AKTION! 1+1 Döner für 5 €'},
    {title:'Zur Eröffnung: Kebap für 1 €'},
    {title:'AKTION Kebap + Pepsi für 5 €'},
    {title:'Kaffee-Aktion: Montag von 08:00 bis 09:00 Uhr für 2,50 €'},
    {title:'Lunch special: 10 € statt 14 €'},
    {title:'Lunch Deal',metaGraphOcrText:'1+1 Pizza zum Mittagessen'},
    {title:'Gratis Kaffee zum Free-Flow-Brunch',description:'Jeder Gast bekommt einen Kaffee gratis.'},
    {title:'1+1 Ticket für 15 €',category:'kultur'},
    {title:'Familienticket 38 € statt 55 €',category:'kultur'},
    {title:'Kostenloses Freiluftmuseum',category:'kultur'},
    {title:'Gratis Tennis-Training',category:'wien',description:'Mitspieler finden und kostenlos trainieren. Link im Profil.'},
    {title:'Mittagsangebot',description:'Zum Mittagsteller gibt es einen Kaffee gratis.'},
    {title:'Mit der Stempelkarte den zehnten Kaffee gratis',description:'Neues Design für unsere Stempelkarte. Jeder zehnte Kaffee ist gratis.'},
    {title:'Konzert am 19. Februar – Eintritt frei',category:'kultur',validUntil:'2027-02-19',description:'Live in Wien beim Jubiläum am 17.12.2026. Nächstes Konzert in Wien am 19.02.2027, Eintritt frei.'},
    {title:'AKTION! 50 % Cashback beim Kauf für 15 €'},
    {title:'AKTION! Bilder für 10 €',metaGraphOcrText:'-30 % auf alle Bilder'},
    {title:'Kochkurs als Geschenk',description:'Als Gutschein zum Verschenken – 30 % Rabatt!'},
    {title:'Gutschein-Aktion',description:'Gutscheine online kaufen. 50 € statt 65 €.'},
    {title:'Geschenkgutschein',description:'Zum Verschenken: 50 € Gutschein für nur 40 €.'},
    {title:'Kostenloser Kochkurs',description:'Jetzt anmelden.'},
    {title:'15 € für die VIP-Loge. Eintritt frei, keine Mindestkonsumation.',category:'kultur'},
    {title:'Eintritt frei, Mindestkonsumation entfällt. Optionale Führung 15 €.',category:'kultur'},
    {title:'Kostenloser Museumseintritt',category:'kultur'},
  ];
  for (const fields of positives) {
    const deal={...card,...fields};
    assert.deepEqual(forSlack(deal),assess(deal),fields.title);
    assert.deepEqual(filterDiscoveryDeals([deal],{automatic:true}).deals,[deal],fields.title);
  }
  for (const submission of [{originSource:'community-submission'},{businessSubmissionId:'one'},{id:'merchant:two'}]) {
    const deal={...card,title:'AKTION! Torte für 10 €',...submission};
    assert.deepEqual(forSlack(deal),assess(deal));
  }
  const excluded={...card,title:'AKTION! 1+1 Bier um 5 €'};
  assert.equal(forSlack(excluded).status,'exclude');
  assert.equal(forSlack({...card,category:'kultur',title:'Konzert mit freiem Eintritt',description:'Rückblick auf das letzte Konzert.'}).reason,'original-post-required');
  const website={...card,id:'merchant-web-123',title:'AKTION! Torte für 10 €'};
  assert.equal(forSlack(website).reason,'promotion-without-saving');
  const baseline={...card,title:'Eröffnungsaktion: Kebap für 1 €'};
  assert.deepEqual(forSlack(baseline),assess(baseline));
});

test('business trial requires product, operator audience and sales CTA in one source',()=>{
  for (const caption of [ad,
    'Mit der digitalen Stempelkarte im Handy. Im Apple & Google Wallet, ohne App. Welches Kaffeehaus in Wien braucht das? Jetzt 14 Tage kostenlos testen!',
    'Dein Stammgast bringt seinen Kumpel mit. Mit der digitalen Stempelkarte lädt er Freunde ein. Jetzt 14 Tage kostenlos testen.']) {
    assert.equal(assess({...card,title:'Jetzt 14 Tage kostenlos testen',caption}).reason,'business-lead-generation');
  }
  for(const description of ['Jeder zehnte Kaffee gratis mit unserer digitalen Stempelkarte.',
    'Eröffnung in Wien. Gratis Kebap für die ersten 100 Gäste.',
    'Gratis Pizza für alle Gäste. Unsere digitale Stempelkarte für deine Gäste jetzt 14 Tage kostenlos testen.']) {
    assert.equal(assess({...card,description}).status,'pass',description);
  }
});

test('same conservative decision before ordinary, Key4, social, Firecrawl and official TikTok Slack requests',async t=>{
  let calls=0;
  t.mock.method(globalThis,'fetch',async()=>{calls++;throw Error('offline');});
  for (const description of [clock,wheel,ad,'Gratis Pizza nur beim Kauf von zwei Bier.']) {
    const d={...card,description,originSource:'firecrawl4',url:'https://www.instagram.com/p/TestFoodOne/',
      key4Decision:{status:'review',reasons:['not-verified-vienna']},socialFoodReview:true,
      evidence:{socialFoodAudit:{foodDrinkScore:2,dealSignal:true,viennaSignal:true,verifiedViennaSignal:true}}};
    assert.equal(assess(d).status,'exclude',description);
    assert.equal(filterDiscoveryDeals([d],{automatic:true}).deals.length,0);
    assert.equal(prepareKey4ReviewDeals([d]).deals.length,0);
    assert.equal(prepareSocialFoodReviewDeals([d],{now}).deals.length,0);
    assert.equal(selectFirecrawlReviewDeals([{deal:{...d,source:'Firecrawl Gastro #2'},
      decision:{allowed:false,reasons:['kein konkretes Angebot erkennbar'],sourceAgeDays:1}}],{now}).deals.length,0);
    assert.equal(await postSlackMessage('fixture',null,0,d),null);
    const tt={...card,description,collectionMode:'official-api',distance:'1070 Wien',expires:card.validUntil,
      url:'https://www.tiktok.com/@pizza/video/7710010123312200001'};
    const result=await deliverTikTokSlack({deals:[tt],token:'fixture',channel:'C123456789',now});
    assert.equal(result.counts.suppressed,1);
    assert.equal((await validate({...card,description})).allowedDeals.length,0);
  }
  assert.equal(calls,0);
  assert.equal(getNonGuaranteedPromotionReason('Spielabend. Gratis Kaffee für die ersten 100 Gäste.'),'');
  assert.match(getNonGuaranteedPromotionReason(clock),/Gewinnspiel/);
});

test('independent food benefit receives one question. Shared purchase terms stay blocking',async()=>{
  for (const second of ['Gewinnspiel: Ein Gutschein zu gewinnen.', 'Bier heute 1+1.']) {
    const description='Gratis Pizza für alle Gäste. '+second;
    const d={...card,description,caption:description};
    assert.equal(assess(d).reason,'separate-offer-required');
    assert.match(buildSlackMessage(d,1),/unabhängig einlösbare Essensaktion/);
    assert.equal((await validate(d)).allowedDeals.length,0);
    assert.equal(assess({...d,description:'Gratis Pizza für alle Gäste.'}).status,'pass');
    assert.equal(assess({...d,description:description+' Nur bei Kauf von Bier.'}).status,'exclude');
  }
  assert.equal(assess({...card,description:'Alkoholfreies Bier gratis.'}).status,'pass');
  assert.equal(assess({...card,description:'Bier gratis. Die Pizza kostet 10 €.'}).reason,'alcohol-offer');
  assert.equal(assess({...card,caption:'Nur in Frankfurt. #wien'}).reason,'non-vienna-location');
  assert.equal(assess({...card,caption:'Nur in der SCS Vösendorf.'}).status,'pass');
});

test('Da Luigi size comparison survives without generic deal words. A split price never establishes the upgrade',async()=>{
  const text='Jede Pizza in 33 cm zum Preis der 26er. Nur bei Abholung. Montag bis Donnerstag.';
  const upgrade={...card,title:'Pizza in 33 cm zum Preis der 26er',brand:'Da Luigi',description:text};
  assert.equal(assess(upgrade).status,'pass');
  const valid=await validate(upgrade);
  assert.equal(valid.allowedDeals.length,1,JSON.stringify(valid.results[0].decision.reasons));
  for (const altered of [{title:'Pizza in 26 cm zum Preis der 33er'}, {title:'Pizza in 33 cm',description:'Zum Preis der 26er.'}]) {
    const result=await validate({...upgrade,description:'',...altered});
    assert.equal(result.allowedDeals.length,0);
  }
});

test('Serina flyer retains an item price and its own validity, independently from adjacent items',async()=>{
  const caption='Gültig vom 14.12. bis 19.12.2026 ⚡ Powerade (330 ml, + Pfand) – nur 0,55 € (statt 1,69 €) 🍫 Milka Ganze-Haselnüsse (95 g) – nur 1,98 € (statt 2,49 €)';
  const good={...card,brand:'Serina',title:'Powerade (330 ml) 0,55 € statt 1,69 € + Pfand',caption};
  assert.equal(assess(good).status,'pass');
  const wrong={...good,title:'Powerade (330 ml) 1,98 € statt 2,49 € + Pfand'};
  assert.equal(assess(wrong).reason,'product-price-conflict');
  assert.equal((await validate(wrong)).allowedDeals.length,0);
  const exception={...good,caption:caption.replace('Powerade','Nur am 17.12.2026 Powerade')};
  assert.equal(assess(exception).reason,'product-date-conflict');
  assert.equal((await validate(exception)).allowedDeals.length,0);
  assert.equal(assess({...exception,validOn:'2026-12-17',validUntil:''}).status,'pass');
});

test('Only Pizza pickup is its own offer. A repost, regular menu or unconfirmed period is never a new confirmed campaign',()=>{
  const d={...card,brand:'Only Pizza',title:'Pepsi gratis bei direkter Bestellung und Abholung',
    caption:'Bei direkter Bestellung und Abholung Pepsi gratis. Auch auf Lieferando & Foodora.'};
  assert.equal(assess(d).status,'pass');
  assert.equal(assess({...d,caption:'Repost: '+d.caption}).reason,'original-post-required');
  assert.equal(assess({...d,metaGraphIsRepost:true}).status,'hold');
  const review={...d,expiryKind:'review-ttl'};
  assert.match(buildSlackMessage(review,1),/Welchen Einlösezeitraum/);
  assert.match(buildSlackMessage(review,1),/kein Angebotsende/);
  assert.equal(assess({...card,title:'Pizza Margherita 12 €'}).reason,'price-without-offer');
});

test('municipal club stays blocked after cosmetic edits to the private submission',async()=>{
  const submitted={...card,id:'community:one',submissionId:'one',originSource:'community-submission',
    submittedContent:{url:'https://vorteilsclub.wien.at/aktion'},pipelineLifecycle:{manualDecision:'approved'}};
  const result=await validate(submitted);
  assert.equal(result.allowedDeals.length,0);
  assert.equal(result.results[0].decision.urlStatus,'not-checked');
});

test('private receipt follows the normalized selected row, never serializes and cannot ACK an unrelated deal',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'discovery-ack-'));
  const previous=process.env.DISCOVERY_STATE_KEY;
  t.after(()=>{fs.rmSync(root,{recursive:true,force:true});if(previous===undefined)delete process.env.DISCOVERY_STATE_KEY;else process.env.DISCOVERY_STATE_KEY=previous;});
  process.env.DISCOVERY_STATE_KEY=randomBytes(32).toString('hex');
  const sources=['sample-a','sample-b'];
  const row={key:'one',version:'a'.repeat(64),deal:card,firstSeenAt:now.toISOString()};
  for (const source of sources) saveDiscoveryState(source,{version:1,outbox:[row],receipts:{}},{root});
  const raw=attachDiscoveryReceipts([card],{root,sources}).deals[0];
  const normalized=normalizeDealWithGraphEvidence(raw,'fixture',new Map());
  const sent={...normalized,slackTs:'1797277800.000123'};
  assert.doesNotMatch(JSON.stringify(sent),/_discoveryWork|keyHash|candidateHash/);
  await acknowledgeSlackDiscovery(normalized,'slack-delivered',now,root);
  await acknowledgeSlackDiscovery({...sent,id:'other'},'slack-delivered',now,root);
  for(const source of sources)assert.equal(loadDiscoveryState(source,{root}).outbox.length,1);
  assert.equal((await acknowledgeSlackDiscovery(sent,'review-delivered',now,root)).acknowledged,2);
  for(const source of sources) {
    const state=loadDiscoveryState(source,{root});
    assert.equal(state.outbox.length,0);
    assert.equal(Object.values(state.receipts)[0].stage,'review-delivered');
  }
});

test('compare fixed rebates with mandatory fees on one assertion, never across items',()=>{
  const cost={...card,title:'5 € Rabatt auf Pizza',metaGraphOcrText:'Pizza mit 5 € Rabatt zzgl. 5 € Servicegebühr'};
  assert.equal(assess(cost).status,'pass');
  assert.equal(forSlack(cost).reason,'mandatory-fee-cancels-saving');
  const held=filterDiscoveryDeals([cost],{automatic:true});
  assert.equal(held.deals.length,0);
  assert.equal(held.heldCounts['mandatory-fee-cancels-saving'],1);
  assert.deepEqual(filterDiscoveryDeals([cost]).deals,[cost]);
  for(const field of [{originSource:'community-submission'},{businessSubmissionId:'s'},{id:'merchant:test'}])
    assert.equal(forSlack({...cost,...field}).status,'pass');
  for(const metaGraphOcrText of ['Pizza mit 5 € Rabatt zzgl. 4,90 € Servicegebühr',
    'Pizza mit 5 € Rabatt. Burger zzgl. 6 € Servicegebühr','Pizza mit 5 € Rabatt zzgl. 6 € Servicegebühr nur bei Lieferung',
    'Pizza mit 5 € Rabatt zzgl. 5 € Servicegebühr oder gratis Abholung']) {
    assert.equal(forSlack({...cost,metaGraphOcrText}).reason,'net-food-benefit');
  }
  assert.equal(forSlack({...cost,description:'Dazu gratis Kaffee'}).status,'review');
});

test('one question for uncertain net benefit, retain ordinary review and human approval',()=>{
  const d={...card,title:'Gratis Kaffee',redemptionConditions:'Ab 25 € Mindestbestellwert'};
  assert.equal(forSlack(d).status,'review');
  assert.equal(forSlack(d).reason,'net-food-benefit');
  assert.equal(filterDiscoveryDeals([d],{automatic:true}).deals.length,1);
  assert.equal(buildSlackMessage(d,1,{},[]).split('Welcher Preisvorteil bleibt').length,2);
  assert.equal(forSlack({...d,redemptionConditions:'Ohne Mindestbestellwert'}).status,'pass');
  assert.equal(forSlack({...d,expiryKind:'review-ttl'}).reason,'unknown-period');
  assert.equal(forSlack({...d,metaGraphOcrText:'Gewinnspiel: Gewinne eine Pizza!'}).status,'exclude');
});

test('review candidates bind zero price, on-the-house wording and 2for1 to an actual product', async()=>{
  const {concreteFoodPhrase}=await import('../scraper/deal-discovery-policy.js');
  for (const text of ['2for1 Pizza','Pizza 2 for 1','Kaffee für 0 Euro','Ein Kaffee geht aufs Haus']) {
    const d={...card,title:text,description:text,caption:text};
    assert.equal(concreteFoodPhrase(d),true,text);
    assert.ok(['pass','review'].includes(forSlack(d).status),text);
    assert.equal((await validate(d,false)).allowedDeals.length,1,text);
  }
  for(const text of ['Kaffee für 0,99 Euro','2 for 1 € Pizza','Pizza 2 for 1,99 €','2for1 #Pizza',
    'Kaffee. Geht aufs Haus.', 'Kein Kaffee geht aufs Haus','Kaffee für 0 Euro Versand','2for1 Lieferung']) {
    assert.equal(concreteFoodPhrase({title:'2for1 Pizza',caption:text}),false,text);
  }
  for(const text of ['Gratis WLAN beim Kaffee','Gratis Lieferung bei Pizza','Gratis Newsletter der Pizzeria',
    'Pizza für 10 € statt 5 €','Pizza 9,90 € statt 9,90 €','Gratis Kaffee – Aktion beendet']) {
    for(const approval of [false,true]) {
      const row={...card,title:text,description:text,caption:text,promotionEvidence:'Gratis'};
      assert.equal((await validate(row,approval)).allowedDeals.length,0,text);
    }
  }
  for(const text of ['Gratis WLAN. Gratis Kaffee.','Gratis Lieferung. 1+1 Pizza.',
    'Pizza 5 € statt 10 €','Newsletter abonnieren und gratis Kaffee bekommen']) {
    assert.equal((await validate({...card,title:text,description:text},false)).allowedDeals.length,1,text);
  }
});

test('relative one-day offers use Vienna publication days, also during daylight saving', async()=>{
  for(const [published,checked,allowed] of [
    ['2026-12-28T23:15:00Z','2026-12-29T09:00:00Z',true],
    ['2026-12-28T15:00:00Z','2026-12-28T23:15:00Z',false],
    ['2026-07-14T22:30:00Z','2026-07-15T10:00:00Z',true],
    ['2026-07-14T14:00:00Z','2026-07-14T22:20:00Z',false],
  ]) {
    const row={...card,title:'Nur heute Kaffee gratis',validUntil:'',sourcePublishedAt:published,sourcePublishedAtSource:'url.publicationdate'};
    const result=await validateDealsForSlack([row],{now:new Date(checked),
      inspectDealUrlHealth:async url=>({ok:true,status:200,finalUrl:url,dateHints:{},contentHints:{}})});
    assert.equal(result.results[0].decision.allowed,allowed,checked);
    if(!allowed)assert.match(result.results[0].decision.reasons.join(' '),/relative Kurz-Aktion abgelaufen/);
  }
});

test('priority treats internal review deadlines as unknown and never calls approval or adds a delivery',async()=>{
  const {sortSlackDelivery,compareSlackDeals}=await import('../scraper/slack-notify.js');
  const {editorialSignal,editorialPeriod,urgentEditorialRank}=await import('../scraper/editorial-priority.js');
  const today={...card,id:'today',title:'1+1 Pizza',qualityScore:55,validUntil:'2026-12-17'};
  const tomorrow={...card,id:'tomorrow',title:'Gratis Kaffee',qualityScore:80,validUntil:'2026-12-18'};
  const stale={...card,id:'ttl',title:'Gratis Kaffee',qualityScore:100,expiryKind:'review-ttl',validUntil:'2026-12-17'};
  const later={...card,id:'later',title:'1+1 Burger',validUntil:'2027-01-01',qualityScore:99};
  const rows=[stale,later,tomorrow,today];
  const before=JSON.stringify(rows);
  assert.deepEqual(sortSlackDelivery([...rows],now).map(d=>d.id),['today','tomorrow','later','ttl']);
  assert.equal(JSON.stringify(rows),before);
  assert.ok(compareSlackDeals(stale,today)>0);
  assert.equal(editorialPeriod(stale,now).end,'');
  assert.equal(editorialPeriod({...today,validUntil:'2026-02-31'},now).status,'conflict');
  assert.equal(editorialPeriod({...today,validOn:'2026-12-18'},now).status,'conflict');
  assert.equal(editorialPeriod({...today,expires:'2026-12-17T15:00:00Z',expiresPrecision:'minute'},now).expired,true);
  for(const title of ['Gratisversand auf Kaffee','Pizza, Gratis WLAN','Gratis Newsletter','2 für 1,99 € Pizza',
    'Bis zu 60 % Rabatt','2. Pizza 50 % Rabatt','50 % Rabatt auf den günstigsten Artikel','3+1 gratis auf Pizza',
    'Gratis Kaffee ab 10 € Mindestwert','Kaffee gratis mit Treuekarte','Gewinnspiel um Gratis Kaffee']) {
    assert.equal(urgentEditorialRank({...today,title},now),0,title);
  }
  assert.equal(editorialSignal({title:'1+1 in der Ausstellungsstraße'}).museum,false);
  assert.equal(editorialSignal({title:'Pizza 6 € statt 10 €'}).discount,40);
  assert.equal(editorialSignal({title:'Pizza 12 € statt 10 €'}).kind,'conflict');
  for(const patch of [{dateConfidence:'low'},{approvalBlock:{}},{queueValidationBlocked:true},{expiryEstimated:true}])
    assert.equal(urgentEditorialRank({...today,...patch},now),0);
});

test('editorial priorities accept BOGO spellings and 30 percent savings, excluding misleading unit prices',async()=>{
  const {editorialSignal,urgentEditorialRank}=await import('../scraper/editorial-priority.js');
  const rank = title => urgentEditorialRank({title,validUntil:'2026-12-17'},now);
  for(const title of ['1+1 Pizza','1 + 1 Pizza','2für1 Pizza','2 für 1 Pizza','2fuer1 Pizza','2for1 Pizza',
    '2 for 1 Pizza','2 Pizza zum Preis von 1','Zwei Pizzen zum Preis von einer','BOGO Pizza']) {
    assert.equal(editorialSignal({title}).kind,'pair',title);
    assert.equal((await validate({...card,title,description:title,caption:title},false)).allowedDeals.length,1,title);
  }
  for(const title of ['-30 % auf Pizza','30% Rabatt','Pizza 7 € statt 10 €','Pizza 0,00 €']) assert.ok(rank(title)>0,title);
  for(const title of ['-29 % auf Pizza','29,99% Rabatt','Rabatt bis zu 60 % auf Pizza','Pizza 7,01 € statt 10 €',
    '2 Pizza zum Preis von 1,99 €','Pizza 5,0 €','50 % auf die zweite Pizza','50 % auf das 2. Ticket',
    '50 % Rabatt ab dem zweiten Artikel','50 % nur für jedes zweite Stück']) assert.equal(rank(title),0,title);
});

test('free museum admission in either word order still requires an affirmative, non-contest claim',async()=>{
  const museum={...card,category:'wien',source:'Museum',brand:'Museum am Ring'};
  for(const title of ['Eintritt frei im Museum','Freier Eintritt im Museum','Alle erhalten freien Eintritt im Museum',
    'Sonderausstellung mit freiem Eintritt']) {
    assert.equal((await validate({...museum,title,description:title},false)).allowedDeals.length,1,title);
  }
  for(const title of ['Kein freier Eintritt','Keinen freien Eintritt im Museum','Freier Eintritt ist nicht möglich',
    'Freier Eintritt wird verlost','Freien Eintritt gewinnen','Kein Eintritt frei','Freier','Eintritt']) {
    assert.equal((await validate({...museum,title,description:title},false)).allowedDeals.length,0,title);
  }
});

test('the original food clause supports explicit price reductions without assuming a saving for a different product',async()=>{
  const {concreteFoodPhrase}=await import('../scraper/deal-discovery-policy.js');
  for(const text of ['Pizza zum halben Preis','Pizza 50 % billiger']) {
    const d={...card,title:text,description:text,caption:text};
    assert.equal(concreteFoodPhrase(d),true,text);
    assert.equal(concreteFoodPhrase(d,{freeOnly:true}),false,text);
    assert.equal((await validate(d,false)).allowedDeals.length,1,text);
  }
  for(const caption of ['Pizza. Zum halben Preis.', 'Pizza 0 % billiger','Pizza 150 % billiger',
    'Keine Pizza zum halben Preis','Kaffee für 0 Euro Pfand','Kaffee für 0 Euro Liefergebühr',
    'Versandkosten für Pizza 50 % billiger','Pizza zum halben Preis gewinnen']) {
    assert.equal(concreteFoodPhrase({title:'Pizza zum halben Preis',caption}),false,caption);
  }
});
