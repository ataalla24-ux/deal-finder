import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bogoTitleMismatch, correctedBogoTitle, explicitBogoProduct } from '../scraper/offer-title-utils.js';
import { buildConfig, normalizeGraphMediaItem } from '../scraper/meta-instagram-deals.js';
import { merchantInstructionCampaign } from '../scraper/deal-evidence-utils.js';
import { buildStructuredSocialTitle, normalizeSocialDeal } from '../scraper/normalize-live-deals.js';
import { buildSlackMessage, filterAlreadyQueuedDeals, loadLiveDealDuplicateKeys, normalizeDeal } from '../scraper/slack-notify.js';
import { validateApprovalCandidates } from '../scraper/slack-approve.js';
import { assessLiveDealDuplicates, canMergeApprovedDealRecords, classifyDealDuplicatePair } from './live-deal-duplicates.mjs';
import { copyReviewReasons, maintainDeals } from './automatic-deal-maintenance.mjs';
import { readApprovedExpiryEvidence } from './approved-expiry-evidence.mjs';

const [newer, keeper, bowl] = JSON.parse(readFileSync(new URL('./fixtures/zushi-campaigns-20261202.json', import.meta.url)));
const now = new Date('2026-12-02T18:35:00Z');
const policy = { version: 1, enabled: true, automaticLocalCopy: true };
const buffet = 'All You Can Eat & Drink Buffet';
const correct = '1+1 ' + buffet;

test('verified original product wins over an included drink, from Graph extraction through Slack preview', () => {
  const item = { id: newer.metaGraphMediaId, caption: newer.metaGraphCaption, permalink: newer.url,
    timestamp: newer.sourcePublishedAt, username: newer.ownerUsername, media_type: 'VIDEO' };
  const draft = normalizeGraphMediaItem(item, { sourceType: 'business-discovery', sourceName: newer.ownerUsername }, buildConfig({}, now), now).deal;
  assert.equal(draft.title, correct);
  assert.equal(draft.caption, newer.metaGraphCaption);
  assert.equal(normalizeDeal({ ...draft, title: newer.title, brand: newer.brand }, 'ig').title, correct);
  assert.equal(buildStructuredSocialTitle(newer), correct);
  assert.equal(normalizeSocialDeal({ ...newer, liveEditedFields: ['title'] }).title, newer.title);
  assert.match(buildSlackMessage(newer, 1, undefined, [keeper, bowl]), /Ablaufzeit.*22:00/);
  assert.match(buildSlackMessage(newer, 1, undefined, [keeper, bowl]), /Titel prüfen.*Eat & Drink Buffet/);
  assert.match(buildSlackMessage(newer, 1, undefined, [keeper, bowl]), new RegExp(keeper.id));
  assert.doesNotMatch(buildSlackMessage(bowl, 1, undefined, [keeper]), /Mögliche Wiederholung/);
});

test('direct 1+1 object and exclusions are distinct from a buffet venue or incidental item', () => {
  assert.equal(explicitBogoProduct('Zum Buffet gibt es 1+1 auf Getränke.'), 'Getränk');
  assert.equal(bogoTitleMismatch('1+1 Getränk bei Test', 'Zum Buffet gibt es 1+1 auf Getränke.'), '');
  assert.equal(explicitBogoProduct('1+1 Getränke. Buffet ausgenommen.'), '');
  const uncertain = 'Im Lokal gibt es ein Buffet und Getränke. Heute 1+1!';
  assert.equal(explicitBogoProduct(uncertain), '');
  assert.match(buildSlackMessage({ ...newer, metaGraphCaption: uncertain }, 1, undefined, []), /nicht eindeutig zugeordnet/);
  assert.equal(explicitBogoProduct('1+1 Pizza. 1+1 Burger.'), '');
  assert.equal(explicitBogoProduct('1+1 Pizza. 1+1 Popcorn.'), '');
  assert.equal(bogoTitleMismatch('1+1 Getränk und Buffet', newer.metaGraphCaption), '');
  assert.equal(explicitBogoProduct('1+1 Pizza und Burger.'), '');
  assert.equal(bogoTitleMismatch('1+1 Burger bei Test', '1+1 Pizza mit App.'), 'Pizza');
  assert.equal(correctedBogoTitle({ title: '1+1 Burger nur mit App', brand: 'Test' }, '1+1 Pizza mit App.'), '');
  assert.equal(bogoTitleMismatch(keeper.title, keeper.metaGraphCaption), '');
});

test('cached maintenance repairs only the unlocked title, keeps the approval, photo and original receipt, and replays idempotently', () => {
  const rows = [newer, keeper, bowl], original = structuredClone(rows);
  const result = maintainDeals(rows, { now, policy });
  assert.deepEqual(result.report.corrected, [{ id: newer.id, fields: ['title'], method: 'explicit-source-bogo-product' }]);
  assert.deepEqual(result.deals, [{ ...newer, title: correct }, keeper, bowl]);
  assert.ok(readApprovedExpiryEvidence(result.deals[0], { now }));
  assert.ok(copyReviewReasons(newer).includes('title'));
  assert.ok(!copyReviewReasons(newer, new Set(['title'])).includes('title'));
  assert.deepEqual(maintainDeals(result.deals, { now, policy, state: result.state }).report.corrected, []);
  assert.deepEqual(rows, original);
  for (const patch of [{liveEditedFields:['title']}, {slackEditedFields:['title']}, {liveEditedFields:[]}, {forceKeep:true},
    {isBusiness:true}, {metaGraphIsRepost:true}, {metaGraphOcrText:'nur Getränke'}, {approvedExpiryEvidence:null}]) {
    const row = { ...newer, ...patch };
    assert.deepEqual(maintainDeals([row], { now, policy }).deals, [row]);
  }
  assert.deepEqual(maintainDeals([newer], { now, policy, sourceEvidence:new Map([[newer.id,{blockingReason:'withdrawn'}]]) }).deals,[newer]);
});

test('completed copy still undergoes product checks at actual approval', async () => {
  const options = { now, existingDeals: [], requireMap: false, approvalCachedReviewOnly: true,
    inspectDealUrlHealth: async url => ({ ok:true, status:200, finalUrl:url }) };
  const input = { ...newer, enrichmentPending:false, enrichmentFields:[], description:newer.metaGraphCaption };
  const bad = await validateApprovalCandidates([input], options);
  assert.equal(bad.allowedDeals.length,0);
  assert.match(bad.results[0].decision.reasons.join(' '), /1\+1-Titel widerspricht/);
  const checked = await validateApprovalCandidates([{ ...input, title:correct }], options);
  assert.doesNotMatch(checked.results[0].decision.reasons.join(' '), /1\+1-Titel widerspricht/);
  assert.match(checked.results[0].decision.reasons.join(' '), /Ablaufzeit.*22:00/);
  assert.doesNotMatch(buildSlackMessage(keeper, 1, undefined, []), /Gespeicherte Ablaufzeit/);
  const approved = await validateApprovalCandidates([keeper], options);
  assert.equal(approved.allowedDeals[0]?.expires, '2026-12-08T21:00:00.000Z');
  assert.deepEqual(readApprovedExpiryEvidence(approved.allowedDeals[0], { now }).period, keeper.approvedExpiryEvidence.period);
});

test('separate originals with matching instructions get human review; the bowl and variants stay independent', () => {
  const options = { now };
  assert.equal(merchantInstructionCampaign(bowl), null);
  const expected = 'matching-original-campaign-instructions';
  assert.equal(classifyDealDuplicatePair(keeper,newer,options).reason,expected);
  const live = assessLiveDealDuplicates([newer,keeper,bowl],options);
  assert.deepEqual(live.removals,[]);
  assert.ok(live.reviewPairs.some(row=>row.campaignReason===expected));
  assert.equal(canMergeApprovedDealRecords(keeper,newer,options),false);
  assert.equal(classifyDealDuplicatePair(newer,bowl,options).status,'distinct');
  const keys = loadLiveDealDuplicateKeys([keeper]);
  assert.equal(filterAlreadyQueuedDeals([newer,bowl],keys).removed,0);
  const identical = { ...keeper, id:newer.id, url:newer.url, metaGraphMediaId:newer.metaGraphMediaId,
    evidence:{...keeper.evidence,mediaId:newer.metaGraphMediaId} };
  assert.equal(filterAlreadyQueuedDeals([identical],keys).removed,1);
  for(const patch of [{validFrom:'2026-12-07'}, {couponCode:'NEW'}, {eligibility:'Studenten'}, {membershipRequired:true}, {title:'Nur für Studierende'}, {address:'Andere Gasse 3'},
    {metaGraphCaption:keeper.metaGraphCaption + ' Nur mit App.'}, {metaGraphOcrText:'Nur für Neukunden'},
    {metaGraphCaption:keeper.metaGraphCaption.replace('Babenbergerstraße 5, 1010 Wien','Andere Gasse 3, 1040 Wien')}]) {
    assert.equal(filterAlreadyQueuedDeals([{...identical,...patch}],keys).removed,0,JSON.stringify(patch));
  }
});
