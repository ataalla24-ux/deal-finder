import assert from 'node:assert/strict';
import { menuTitleReview, preparePublicationTitle, verifiedSelectionList } from '../scraper/pre-publication-title.js';
import { retainBlockedApproval, validateApprovalCandidates } from '../scraper/slack-approve.js';
import { advanceDealLifecycle } from '../scraper/deal-lifecycle.js';
import { publicationTitleIssue, isBenefitOnlyTitle, isConditionOnlyOfferTitle, needsSourceBackedTitle } from '../scraper/offer-title-utils.js';
import { inspectSourceBackedQuality } from '../scraper/source-backed-quality.js';

const base = {
  id: 'community:pretitle', submissionId: 'pretitle', originSource: 'community-submission',
  source: 'Community Submission', brand: 'Testcafe', category: 'essen', type: 'rabatt',
  title: 'Sichere dir 20 Prozent Rabatt auf Pizza mit Gutschein für Neukunden',
  description: 'Nur bei Abholung, ab 20 € Mindestbestellwert. Originalbedingungen bleiben bestehen.',
  address: 'Testgasse 1, 1010 Wien', distance: 'Testgasse 1, 1010 Wien', url: '',
  submittedAt: '2026-11-05T10:00:00Z', expiresOriginal: '06.11.2026',
  price: '20', votes: 7, evidence: { caption: 'Unveränderte Originalquelle' },
};
const edited = preparePublicationTitle(base);
assert.equal(edited.title, '20 % auf Pizza mit Gutschein für Neukunden');
assert.ok(edited.description.startsWith(base.description));
assert.ok(edited.description.endsWith(base.title));
assert.deepEqual(edited.prePublicationTitleEdit, { version: 1, method: 'local-evidence-rules',
  originalTitle: base.title, title: edited.title });
assert.deepEqual(preparePublicationTitle(edited), edited, 'repeated checks are idempotent');
assert.equal(base.title.startsWith('Sichere'), true, 'do not mutate queue evidence');
for (const field of Object.keys(base).filter(key => !['title', 'description'].includes(key))) {
  assert.deepEqual(edited[field], base[field], `preserve ${field}`);
}
for (const protection of [
  { liveEditedFields: ['title'] }, { slackEditedFields: ['title'] }, { editedInSlack: true },
  { slackEditedAt: 'today' }, { slackFormEditTs: '123' }, { liveEditedAt: 'today' },
  { liveEditedFields: ['description'] }, { campaignId: 'paid-ad' }, { isBusiness: true },
]) {
  const manual = { ...base, ...protection };
  assert.strictEqual(preparePublicationTitle(manual), manual, JSON.stringify(protection));
}
assert.strictEqual(preparePublicationTitle(base, { existingIds: new Set([base.id]) }), base);
for (const title of [
  '1+1 Pizza gratis mit Gutschein',
  'Bis zu 50 % auf ausgewählte Speisen für Mitglieder bei Abholung ab 30 €',
  '2 Döner kaufen, den dritten gratis erhalten',
  '1+1 Kinotickets am Dienstag für Magenta-Kunden',
  'Ein langer, aber notwendiger Titel mit vollständigen Bedingungen für Neukunden ab 30 € bei Abholung',
  'Pizza für',
]) assert.equal(preparePublicationTitle({ ...base, title }).title, title, title);
const unsafe = { ...base, title: 'Aufgepasst: Pizza für Neukunden ab 30 € – jetzt alle Teilnahmebedingungen genau lesen!',
  description: 'Pizza für 2 €. Nur für Neukunden ab 30 €.' };
assert.equal(preparePublicationTitle(unsafe).title, unsafe.title, 'do not replace conditions with a simpler offer sentence');
assert.equal(preparePublicationTitle({ ...base, title: 'Aufgepasst: Gratis Pizza nur solange der Vorrat reicht',
  description: 'Gratis Burger.' }).title, 'Aufgepasst: Gratis Pizza nur solange der Vorrat reicht',
  'do not swap products or drop stock limits through caption sentence selection');
assert.equal(preparePublicationTitle({ ...base, title: 'Wrap zum Aktionspreis von 1 Euro für nur 2 Tage' }).title,
  'Wrap für 1 € für 2 Tage');
assert.equal(preparePublicationTitle({ ...base, title: 'GRATIS Kaffee zu jedem Frühstück' }).title,
  'Gratis Kaffee zu jedem Frühstück');
assert.equal(preparePublicationTitle({ ...base, title: 'Ein GRATIS-Geschenk zu jedem Menü' }).title,
  'Ein Gratis-Geschenk zu jedem Menü');

for (const title of [
  'Pro Rechnung kann ein Gutschein eingelöst werden',
  'Pro Rechnung ist nur ein Gutschein einlösbar',
  'Je Rechnung gilt nur ein Gutschein.',
  '🎟️ :ticket: Nur 1 Gutschein pro Bestellung einlösbar!',
  'Nicht mit anderen Rabatten oder Aktionen kombinierbar',
  'Nur bei Abholung',
]) {
  const deal = { ...base, title };
  assert.equal(isConditionOnlyOfferTitle(title), true, title);
  assert.equal(needsSourceBackedTitle(title), true, title);
  assert.ok(inspectSourceBackedQuality(deal).issues.some(issue => issue.code === 'condition-only-title'), title);
  assert.equal(isConditionOnlyOfferTitle(preparePublicationTitle(deal).title), true, 'the local editor does not invent an offer');
}
for (const title of [
  'AÏDA: Bis zu 20 € Rabatt mit Gutschein',
  'Pro Rechnung gibt es 20 € Rabatt mit Gutschein',
  'Ein Gutschein pro Bestellung spart 5 €',
  'Nur bei Abholung: Pizza für 7 €',
  '20 % Rabatt auf Kaffee, nur bei Abholung',
]) {
  assert.equal(isConditionOnlyOfferTitle(title), false, title);
  assert.equal(needsSourceBackedTitle(title), false, title);
  assert.ok(!inspectSourceBackedQuality({ ...base, title }).issues.some(issue => issue.code === 'condition-only-title'), title);
}
for (const title of ['38 % weniger', '38 % günstiger', '38 Prozent guenstiger!']) {
  assert.equal(isBenefitOnlyTitle(title), true, title);
  assert.equal(needsSourceBackedTitle(title), true, title);
  assert.ok(inspectSourceBackedQuality({ ...base, title }).issues.some(issue => issue.code === 'product-unspecified'), title);
}
for (const title of ['38 % weniger für Burger', '38 % weniger für 3 Burger', '38 % günstiger mit Burger-Menü']) {
  assert.equal(isBenefitOnlyTitle(title), false, title);
  assert.equal(isConditionOnlyOfferTitle(title), false, title);
  assert.equal(needsSourceBackedTitle(title), false, title);
  assert.equal(preparePublicationTitle({ ...base, title }).title, title);
}

const now = new Date('2026-11-05T12:00:00Z');
const approved = advanceDealLifecycle(base, 'manually-approved', { at: now, user: 'U_REVIEWER' });
for (const [title, reason] of [
  ['', 'missing-title'], ['📍🔥', 'missing-title'], ['Schokolade nur für', 'incomplete-title'],
  ['Kaffee heute gratis …', 'incomplete-title'], ['3 Mini-Bowls für 9,90 Schül', 'incomplete-title'],
  ['Kommentiere PIZZA!', 'social-title'], ['Gratis Suppe #food #Wien', 'social-title'],
  ['Pro Rechnung gilt nur ein Gutschein', 'condition-only-title'], ['20 % Rabatt', 'benefit-only-title'],
  ['Testcafe Deal', 'placeholder-title'], ['Aktion des Tages', 'placeholder-title'],
  ['A'.repeat(61), 'title-too-long'],
]) {
  const caption = '3 Mini-Bowls für 9,90 Schüleraktion für 1 Bowl';
  assert.equal(publicationTitleIssue({ title, brand: 'Testcafe', caption }), reason, title);
}
for (const title of [
  'Lachsfilet, Beilage, 1 Softdrink 0,2l: mehr als 27% (Coupon)',
  'Grießbrei-Tasting: 3 Mini-Bowls für 9,90',
  'Schüler-Döner ab 14 Uhr für Follower: Huhn 4,95€/Steak 5,95€',
  'Gratis Suppe oder Getränk zur Hauptspeise, Mo–Fr 11–15 Uhr',
]) assert.equal(publicationTitleIssue({ title }), '', title);
const confirmed = { ...approved, description: '20 % Rabatt bei Abholung.' };
const long = { ...confirmed, title: 'Testcafe: 2 Cheeseburger, Pommes und Getränk zum Preis von 14,40 €' };
const short = preparePublicationTitle(long, { approval: true });
assert.equal(short.title, 'Testcafe: 2 Cheeseburger, Pommes & Getränk für 14,40 €');
assert.ok(short.description.endsWith(long.title));
assert.equal(preparePublicationTitle(long).title, long.title, 'new shortening is not a live-feed edit');
for (const patch of [{slackEditedFields:['title']},{liveEditedAt:'yesterday'},{isBusiness:true},
  {pipelineLifecycle:{publishedAt:'yesterday'}},{approvedDealImage:{status:'locked'}},{pendingDealImage:{selectionVersion:8}}]) {
  const bound = { ...long, ...patch };
  assert.equal(preparePublicationTitle(bound, { approval: true }).title, long.title);
}
const official = { title:'1+1 Big Mac, McChicken, Filet-o-Fish, Crispy Veggie Burger oder McPops über foodora',
  officialFoodReverifiedAt:now.toISOString(),originSource:'power-official-food',url:'https://example.test/offer',
  evidence:{source:'official-merchant-page',sourceUrl:'https://example.test/offer',
    textSample:'Kauf eines Big Mac, McChicken, Filet-o-Fish, Crispy Veggie Burger oder McPops über foodora'} };
assert.ok(verifiedSelectionList(official, official, now));
for (const patch of [{title:official.title+' extra'}, {originSource:'community-submission'},
  {officialFoodReverifiedAt:'yesterday'}, {url:'https://elsewhere.test'}, { evidence:{...official.evidence,textSample:'Nur Big Mac'} }])
  assert.equal(verifiedSelectionList({...official,...patch}, official, now), false);

const fetchBefore = globalThis.fetch;
try {
  globalThis.fetch = () => { throw new Error('no network/model/Slack request allowed'); };
  const result = await validateApprovalCandidates([approved], { now, existingDeals: [], requireMap: false });
  assert.equal(result.allowedDeals.length, 1, JSON.stringify(result.results));
  assert.equal(result.allowedDeals[0].title, edited.title, 'the actual pre-publication boundary uses the editor');
  assert.equal(result.allowedDeals[0].pipelineLifecycle.manualDecision, 'approved');
  assert.equal(result.allowedDeals[0].evidence.caption, base.evidence.caption);
  const options = { now, existingDeals: [], requireMap: false };
  assert.equal((await validateApprovalCandidates([long], options)).allowedDeals[0].title, short.title);
  for (const title of ['Kaffee und Kuchen für', 'Kaffee für 1 € #Wien #food',
    'Sonderpreis auf ausgewählte Frühlingsrollen nur bei Abholung ab 25 €']) {
    const held = await validateApprovalCandidates([{ ...confirmed, title }], options);
    assert.equal(held.allowedDeals.length, 0, title);
    assert.ok(held.results[0].decision.reasons.some(reason => reason.startsWith('Inhaltsprüfung ausstehend:')), title);
    assert.equal(held.blockedDeals[0].title, title);
    assert.equal(held.blockedDeals[0].pipelineLifecycle.manualDecision, 'approved');
    const replay = await validateApprovalCandidates([{ ...confirmed, title }], { ...options, existingDeals:[{ ...confirmed, title }] });
    assert.equal(replay.allowedDeals.length, 1, 'this gate never retracts an older live deal');
  }
  const blocked = await validateApprovalCandidates([base], { now, existingDeals: [], requireMap: false });
  assert.equal(blocked.allowedDeals.length, 0, 'editing is not a human approval');
  const expired = await validateApprovalCandidates([{ ...approved, validUntil: '2026-11-04', expires: '2026-11-04' }],
    { now, existingDeals: [], requireMap: false });
  assert.equal(expired.allowedDeals.length, 0, 'title editing never bypasses validity checks');
} finally { globalThis.fetch = fetchBefore; }
console.log('PASS: local pre-publication titles, factual/manual protection, idempotence and actual approval boundary');

// A shorter title cannot settle a conditional menu discount or a restricted
// centre offer. Neither a generic HTTP 200 nor a previous date is evidence.
const menuDraft=(title,url,distance)=>({
  id:'fixture-'+distance,brand:'Fixture',title,description:title+' – '+distance,url,distance,
  category:'essen',type:'rabatt',originSource:'Firecrawl Gastro #2',source:'Firecrawl Gastro #2',
  pipelineLifecycle:{stage:'manually-approved',manualDecision:'approved'},
});
const menuCards=[
  menuDraft('Burger Bundle (Burger, Beilage und Dip nach Wahl) um 6,60 € statt 10,99 € – 40 % Rabatt; laut Seite bis zu 50 % mit Lieferando+.',
    'https://www.lieferando.at/speisekarte/fixture-a','Beispielgasse 2, 1110 Wien'),
  menuDraft('40 % auf ausgewählte Produkte, z. B. Pizza Diavola 8,40 € statt 14,00 € sowie Pizza Margherita + Coca-Cola 9,00 € statt 15,00 €',
    'https://www.lieferando.at/speisekarte/fixture-b','Beispielgasse 3, 1050 Wien'),
  menuDraft('WESTFIELD CLUB-Angebot: Lord Bacon + Steak Pommes + Getränk um 14,90 € oder 2 CHEESEBURGER’ISTA + Steak Pommes + Getränk um 14,40 € (bis zu 40 % Rabatt)',
    'https://www.westfield.com/en/austria/donauzentrum/restaurants/offers/westfield-club-bis-40percent/174849','Donau Zentrum, Wien'),
];
const proposed=menuCards.map(d=>menuTitleReview(d));
assert.deepEqual(proposed.map(d=>d.title),[
  'Burger-Bundle für 6,60 € statt 10,99 €','40 % auf ausgewählte Produkte wie Pizza Diavola',
  'Westfield Club – bis zu 40 % auf ausgewählte Menüs',
]);
for(const d of menuCards) {
  assert.equal(menuTitleReview(d,new Set([d.id])),null);
  for(const patch of [{slackEditedFields:['title']},{liveEditedAt:'yesterday'},{isBusiness:true},
    {pipelineLifecycle:{manualDecision:'rejected'}},{originSource:'community-submission'},
    {description:d.description+' ab 40 €'},{title:d.title+' nur bei Abholung'}])
    assert.equal(menuTitleReview({...d,...patch}),null);
}
for(const [d,from,to] of [[menuCards[0],'40 %','30 %'],[menuCards[1],'8,40','9,40']])
  assert.equal(menuTitleReview(menuDraft(d.title.replace(from,to),d.url,d.distance)),null);
const originalMenus=structuredClone(menuCards);
const requested=[];
const menuChecks=await validateApprovalCandidates(menuCards,{now,existingDeals:[],requireMap:false,
  inspectDealUrlHealth:async url=>{
    requested.push(url);
    return {checkedAt:now.toISOString(),status:200,finalUrl:url,dateHints:{},contentHints:{}};
  }});
assert.deepEqual(requested.sort(),menuCards.slice(0,2).map(d=>d.url));
assert.equal(menuChecks.allowedDeals.length,0);
for (const [i,row] of menuChecks.results.entries()) {
  assert.equal(row.deal.title,originalMenus[i].title);
  assert.equal(row.deal.description,originalMenus[i].description);
  assert.equal(row.deal.pipelineLifecycle.manualDecision,'approved');
  assert.ok(row.decision.reasons.some(reason=>reason.includes(proposed[i].question) && reason.endsWith(proposed[i].title)));
}
assert.ok(menuChecks.results[2].decision.reasons.some(reason=>reason.includes('westfield-authorized-source-required')));
console.log('PASS: three bounded menu title drafts, original approvals intact, no unverified offers or restricted requests');
const unseen=menuCards.map(d=>{
  const title=d.title.replaceAll('Burger','Bowl').replace('Pizza Diavola','Suppe mit Brot')
    .replace('Pizza Margherita','Vollkornsemmel').replace('Lord Bacon','Hummus Wrap')
    .replace('CHEESEBURGER’ISTA','Mini Falafel').replaceAll('Steak Pommes','Salat');
  return menuDraft(title,d.url,d.distance);
});
assert.equal(menuTitleReview(unseen[0]).title,'Bowl-Bundle für 6,60 € statt 10,99 €');
assert.equal(menuTitleReview(unseen[1]),null,'a conditional label is not summarized');
const pasta=menuDraft(unseen[1].title.replace('Suppe mit Brot','Pasta Verdura'),unseen[1].url,unseen[1].distance);
assert.equal(menuTitleReview(pasta).title,'40 % auf ausgewählte Produkte wie Pasta Verdura');
assert.equal(menuTitleReview(unseen[2]).title,'Westfield Club – bis zu 40 % auf ausgewählte Menüs');
for (const label of ['nur ab 15 €','Abholung ab','Bestellung nur','ohne Beilage','gratis Fritten','Bier','@Account']) {
  assert.equal(menuTitleReview(menuDraft(pasta.title.replace('Pasta Verdura',label),pasta.url,pasta.distance)),null);
}

// Update the existing notice at most once when the question first changes.
// No additional message or reaction is needed on a subsequent identical check.
try {
  const calls=[];
  globalThis.fetch=async (url,options)=>{
    calls.push({url,body:JSON.parse(options.body)});
    return Response.json({ok:true,ts:'1.234567'});
  };
  const draft={...menuCards[0],approvalBlock:{noticeTs:'1.234567',notifiedSignature:'old'}};
  const reasons=menuChecks.results[0].decision.reasons;
  const notified=await retainBlockedApproval(draft,reasons);
  await retainBlockedApproval(notified,reasons);
  assert.equal(calls.length,1);
  assert.equal(calls[0].url,'https://slack.com/api/chat.update');
  assert.equal(calls[0].body.ts,'1.234567');
  assert.ok(calls[0].body.text.includes(proposed[0].question));
  assert.equal(notified.pipelineLifecycle.manualDecision,'approved');
} finally { globalThis.fetch=fetchBefore; }
