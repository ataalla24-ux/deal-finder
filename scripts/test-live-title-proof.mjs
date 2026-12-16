import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { maintainFeedFile } from './automatic-deal-maintenance.mjs';
import { rememberSourceReview } from '../scraper/source-review-cache.js';
import { photoSubjectHash } from './deal-photo-contract.mjs';
import { captureApprovedExpiryEvidence } from './approved-expiry-evidence.mjs';
import { selectLiveDealSourceProof, selectLiveTitleProof } from './live-deal-source-consistency.mjs';

const now = new Date('2026-12-12T08:30:00Z');
const caption = 'Jeden Sonntag bis Ende Dezember eine Kinderspeise gratis bei Bestellung einer Hauptspeise.';
const approvedAt = '2026-12-08T20:55:14.000Z';

function fixture(patch = {}) {
  const deal = {
    id: 'meta-ig-17985483531004896', brand: 'Beispiel', url: 'https://www.instagram.com/p/DgfikGWMXMf/',
    approvedAt, pipelineLifecycle: { stage: 'published', manualDecision: 'approved', manualDecisionAt: approvedAt,
      publishedAt: '2026-12-08T20:56:00.000Z' },
    ownerUsername: 'beispiel.wien', merchantUsername: '', sourceAccountType: 'merchant',
    sourcePublishedAt: '2026-12-03T16:17:47.000Z', sourcePublishedAtSource: 'url.instagramShortcode',
    metaGraphCaption: caption, metaGraphOcrText: '', metaGraphAccepted: true, metaGraphIsRepost: false,
    metaGraphVerified: true, metaGraphVerifiedAt: '2026-12-08T16:25:19.331Z', metaGraphMediaId: '17985483531004896',
    evidence: { mediaId: '17985483531004896' }, liveEditedFields: ['photoUrl'],
    expiryKind: 'end', validUntil: '2026-12-31', dateConfidence: 'high', expires: '2026-12-31T23:59:59.999Z',
    validity: { status: 'ok', expiryDate: '2026-12-31', reasons: [] }, ...patch,
  };
  deal.approvedExpiryEvidence = captureApprovedExpiryEvidence(deal, { now, sourceText: deal.metaGraphCaption, verifiedAt: approvedAt });
  const latest = {
    url: deal.url, postKey: 'instagram:DgfikGWMXMf', caption: deal.metaGraphCaption, ocrText: '',
    mediaId: '17985483531004896', isRepost: false, ownerUsername: 'beispiel.wien', sourceAccountType: 'merchant',
    sourceTypes: ['hashtag', 'account'], sourceNames: ['#wien', '@beispiel.wien'], mediaProductType: 'FEED',
    graphAccepted: false, graphRejection: 'post-too-old', blockingReason: 'post-too-old',
    sourcePublishedAt: '2026-12-03T16:18:05.000Z', sourcePublishedAtSource: 'instagram-graph-timestamp',
    verifiedAt: '2026-12-12T02:55:19.606Z',
  };
  return { deal, latest };
}

test('only title review may read an unchanged approval-bound original past the discovery cutoff', () => {
  const { deal, latest } = fixture();
  const snapshot = structuredClone({ deal, latest });
  const { proof } = selectLiveTitleProof(deal, latest, now);
  assert.equal(proof.ageOnly, true);
  assert.equal(proof.current, true);
  assert.equal(proof.verifiedAt, latest.verifiedAt);
  assert.equal(proof.text, caption);
  assert.equal(proof.sourceHash, deal.approvedExpiryEvidence.sourceHash);
  assert.equal(selectLiveDealSourceProof(deal, latest, now).reason, 'source-blocked-or-repost');
  assert.deepEqual({ deal, latest }, snapshot);
});

test('fresh original must be a direct identical account read, rejected on age alone', () => {
  const { deal, latest } = fixture();
  for (const change of [
    { sourceTypes: ['hashtag'] }, { sourceNames: ['#wien'] }, { sourceNames: ['@beispiel.wien', '@other'] },
    { postKey: 'instagram:other' }, { url: 'https://www.instagram.com/p/DgfikGWMXMF/' },
    { ownerUsername: 'other' }, { mediaId: '18136682497774774' }, { isRepost: true }, { isReshare: true },
    { mediaProductType: 'STORY' }, { sourceAccountType: 'scout' }, { graphRejection: 'offer-expired' },
    { graphAccepted: true }, { blockingReason: 'excluded-promotion-type' }, { caption: caption + ' Aktion beendet.' },
    { ocrText: 'mit Gutschein' }, { sourcePublishedAt: '2026-12-02T16:18:05Z' },
    { sourcePublishedAtSource: 'observed' }, { verifiedAt: '2026-12-11T08:30:00Z' },
    { verifiedAt: '2026-12-12T08:30:01Z' }, { verifiedAt: '' },
  ]) assert.equal(selectLiveTitleProof(deal, { ...latest, ...change }, now).proof, undefined, JSON.stringify(change));
});

test('missing owners, edited fields, changed approval receipts and unsafe periods stay closed', () => {
  const { deal, latest } = fixture();
  for (const change of [
    { ownerUsername: '', merchantUsername: '' }, { merchantUsername: 'another' }, { isBusiness: true },
    { postVerification: { ownerUsername: 'another' } }, { evidence: { originalPost: { isRepost: true } } },
    { postVerification: { finalUrl: 'https://www.instagram.com/p/DgfikGWMXMZ/' } },
    { liveEditedFields: ['title'] }, { slackEditedFields: ['title'] }, { liveForceKeep: true },
    { metaGraphAccepted: false }, { metaGraphIsRepost: true }, { metaGraphVerified: false },
    { metaGraphCaption: 'Changed' }, { metaGraphOcrText: 'Another condition' }, { metaGraphBlockingReason: 'repost' },
    { brand: 'Other' }, { approvedAt: '2026-12-09T05:30:00Z' }, { approvedExpiryEvidence: undefined },
    { approvedExpiryEvidence: { ...deal.approvedExpiryEvidence, bindingHash: '0'.repeat(64) } },
    { validUntil: '2027-01-31' }, { expiryEstimated: true }, { dateConfidence: 'low' },
    { pipelineLifecycle: { ...deal.pipelineLifecycle, stage: 'pending' } },
  ]) assert.equal(selectLiveTitleProof({ ...deal, ...change }, latest, now).proof, undefined, JSON.stringify(change));
  for (const change of [
    { validUntil: '', expires: '' }, { validFrom: '2026-12-13', expiryKind: 'range' },
    { validUntil: '2026-12-11', expires: '2026-12-11T23:59:59.999Z', validity: { status: 'ok', expiryDate: '2026-12-11' } },
    { expires: '2026-12-12T07:00:00Z', validUntil: '2026-12-12', validity: { status: 'ok', expiryDate: '2026-12-12' } },
    { metaGraphCaption: caption + ' Ausverkauft.' },
  ]) {
    const stored = fixture(change);
    assert.ok(stored.deal.approvedExpiryEvidence);
    assert.equal(selectLiveTitleProof(stored.deal, stored.latest, now).proof, undefined, JSON.stringify(change));
  }
});

test('ordinary proofs keep their existing result', () => {
  const { deal, latest } = fixture({ merchantUsername: 'beispiel.wien' });
  const accepted = { ...latest, graphAccepted: true, graphRejection: '', blockingReason: '' };
  for (const row of [undefined, accepted]) {
    const normal = selectLiveDealSourceProof(deal, row, now);
    assert.ok(normal.proof);
    assert.deepEqual(selectLiveTitleProof(deal, row, now), normal);
  }
});

const longDraft = 'Gratis Kinderspeise bis 12 Jahre, wenn Begleitpersonen Speisen bestellen';
const compact = 'Gratis Kinderspeise bis 12, wenn die Begleitung mitbestellt';
const terms = 'Im Advent sind eure Kids unsere Gäste und essen gratis! Bis Ende Dezember gibt es sonntags von 12:00 bis 17:00 Uhr eine kostenlose Kinderspeise pro Kind bis 12 Jahre, wenn die Begleitpersonen ebenfalls Speisen bestellen. Adresse: Platz 7.';

function harness(t, patch = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-live-title-'));
  const previous = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'offline-fixture';
  t.after(() => {
    if (previous === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previous;
    fs.rmSync(cwd, { force: true, recursive: true });
  });
  const put = (file, data) => {
    fs.mkdirSync(path.join(cwd, path.dirname(file)), { recursive: true });
    fs.writeFileSync(path.join(cwd, file + '.json'), JSON.stringify(data));
  };
  const { deal, latest } = fixture({
    title: 'Eine kostenlose Kinderspeise pro Kind bis 12 Jahre, wenn die Begleitpersonen ebenfalls Speisen',
    description: 'Details werden ergänzt. ' + terms, metaGraphCaption: terms, enrichmentPending: true,
    enrichmentFields: ['description'], enrichmentNextReviewAt: '2026-12-10T00:00:00.000Z', ...patch,
  });
  const policy = { enabled: true, version: 1, maxAiCandidatesPerRun: 1 };
  const feed = () => put('docs/deals', { deals: [deal] });
  const source = row => put('docs/instagram-graph-post-evidence', { posts: [row] });
  const draft = (title, when = now) => {
    const cache = { version: 1, entries: {} };
    rememberSourceReview(cache, 'sample', { dealID: deal.id, decision: 'flag', reason: 'ok',
      confidence: 0.99, proposedPatch: { title, description: 'Ungeprüfte Nebenänderung' } }, when);
    cache.entries.sample.execution = { executionProfile: 'live-deal-review' };
    put('docs/source-review-cache', cache);
  };
  feed(); source(latest); draft(longDraft); put('reviews/automatic-maintenance-policy', policy);
  const calls = [];
  const run = ({ at = now, approve = true, editor = {}, allowAi = true } = {}) => maintainFeedFile({
    cwd, now: at, allowAi, apply: true, request: async (_url, init) => {
      const body = JSON.parse(init.body);
      const review = body.response_format.json_schema.schema.required.includes('supported');
      calls.push({ review, payload: JSON.parse(body.messages[1].content), tokens: body.max_completion_tokens });
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content:
        JSON.stringify(review ? { supported: approve } : editor) } }] });
    },
  });
  return { put, source, draft, feed, calls, run, latest, deal, policy };
}

test('compact an overlong verified draft without truncation and verify only its title', async t => {
  const { run, calls, deal, feed, source, latest, put } = harness(t);
  const expected = { ...deal, title: compact };
  assert.deepEqual((await run()).deals, [expected]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].review, true);
  assert.equal(calls[0].tokens, 8192);
  assert.deepEqual(calls[0].payload.patch, { title: compact });
  assert.deepEqual(calls[0].payload.evidence, [terms]);
  assert.ok(terms.includes(calls[0].payload.quote));
  assert.ok(calls[0].payload.quote.includes('ebenfalls Speisen bestellen'));
  assert.equal(compact.length, 59);
  feed();
  assert.deepEqual((await run({ allowAi: false })).deals, [expected]);
  feed();
  source({ ...latest, blockingReason: 'offer-expired' });
  assert.deepEqual((await run()).deals, [deal]);
  source(latest);
  put('docs/live-deal-edits', { edits: [{ dealId: deal.id, title: deal.title }] });
  assert.deepEqual((await run()).deals, [deal]);
  assert.equal(calls.length, 1);
});

test('veto does not spend pending description retries, retries respect unchanged evidence and the cap', async t => {
  const { deal, latest, run, source, calls, draft } = harness(t);
  for (const hour of [0, 1, 25, 26, 50, 75]) {
    const at = new Date(+now + hour * 3600000);
    source({ ...latest, verifiedAt: at.toISOString() });
    draft(longDraft, at);
    const result = await run({ at, approve: false });
    assert.deepEqual(result.deals, [deal]);
    assert.equal(result.state.enrichmentRetries?.length || 0, 0);
    if (hour >= 50) assert.equal(result.report.enrichment[0].reason, 'retry-limit-needs-review');
  }
  assert.equal(calls.length, 3);
  assert.ok(calls.every(call => call.review));
});

test('overlong text is never blindly clipped and an editor cannot widen a title-only proof', async t => {
  const { deal, draft, calls, run } = harness(t);
  draft('Gratis Kinderspeise mit einer sehr langen Aufzählung aller Bedingungen bei einem Gutschein');
  const result = await run({ editor: {
    title: 'Gratis Kinderspeise bis 12 nur mit Gutschein und', quote: terms,
    description: 'Im Dezember essen Kinder kostenlos.', conditionsQuote: terms,
    dateQuote: 'Gültig bis 31.12.2026',
  } });
  assert.deepEqual(result.deals, [deal]);
  assert.deepEqual(calls.map(c => c.payload.requestedFields), [['title']]);
});

test('existing candidate limit and photo binding also cover the fallback editor', async t => {
  const { policy, run, calls, deal, put } = harness(t, { photoUrl: 'https://example.org/locked.jpg' });
  put('reviews/automatic-maintenance-policy', { ...policy, maxAiCandidatesPerRun: 0 });
  await run();
  assert.equal(calls.length, 0);
  put('reviews/automatic-maintenance-policy', policy);
  put('docs/live-deal-edits', { edits: [{ dealId: deal.id, photoUrl: deal.photoUrl, photoSubjectHash: photoSubjectHash(deal) }] });
  const result = await run({ editor: { title: longDraft, quote: terms.slice(0, terms.indexOf(' Adresse')) } });
  assert.deepEqual(result.deals, [deal]);
  assert.deepEqual(calls.map(c => c.review), [false]);
});

test('a later verified offer can supersede an earlier draft and survives replay of the original feed', async t => {
  const { deal, source, latest, run, feed, draft, calls } = harness(t, {
    merchantUsername: 'beispiel.wien', title: 'Gratis Kaffee mit', description: 'Nur mit Gutschein.',
    enrichmentPending: false, enrichmentFields: [], metaGraphCaption: 'Gratis Kaffee mit Gutschein.',
  });
  for (const [i, title] of ['Gratis Kaffee mit Gutschein', 'Gratis Espresso mit Gutschein'].entries()) {
    const at = new Date(+now + i * 25 * 3600000);
    feed();
    source({ ...latest, caption: title + '.', graphAccepted: true, graphRejection: '', blockingReason: '', verifiedAt: at.toISOString() });
    draft(title, at);
    assert.deepEqual((await run({ at })).deals, [{ ...deal, title }]);
    feed();
    assert.deepEqual((await run({ at, allowAi: false })).deals, [{ ...deal, title }]);
  }
  assert.deepEqual(calls.map(c => c.review), [true, true]);
});

test('a newly detected fragment cannot use an unbound or stale source to open paid work', async t => {
  const { latest, source, run, calls, deal } = harness(t, {
    title: 'Gratis Kaffee mit', description: 'Nur mit Gutschein.',
    enrichmentPending: false, enrichmentFields: [], metaGraphCaption: 'Gratis Kaffee mit Gutschein.',
  });
  source({ ...latest, graphAccepted: true, graphRejection: '', blockingReason: '', ownerUsername: 'wrong' });
  const result = await run();
  assert.deepEqual(result.deals, [deal]);
  assert.equal(result.report.enrichment[0].reason, 'source-unavailable');
  assert.deepEqual(calls, []);
});

const tastingSource = 'Wiener Milchreis! Tasting Special: 4 Mini Bowls für 8,90 Schüleraktion: 3,50€ für 1 Mini Bowl #wien';
function structuredHarness(t, text = tastingSource) {
  const h = harness(t, {
    title: text.slice(0, 60), metaGraphCaption: text, caption: text, description: 'Die Details stehen beim Anbieter in Wien.',
    sourceAccountType: 'creator', evidence: {mediaId:'17985483531004896',username:'beispiel.wien'},
    enrichmentPending: false, enrichmentFields: [],
  });
  const latest = {...h.latest, graphAccepted:true, graphRejection:'', blockingReason:'', sourceAccountType:'creator'};
  h.source(latest);
  h.put('reviews/automatic-maintenance-policy', {...h.policy, automaticLocalCopy:true});
  assert.equal(selectLiveTitleProof(h.deal,latest,now).proof,undefined);
  return {...h,latest};
}

test('the first tasting price stays separate and requires the normal independent decision', async t => {
  const h=structuredHarness(t);
  const title='Milchreis-Tasting: 4 Mini-Bowls für 8,90';
  const result=await h.run();
  assert.equal(h.calls.length,1);
  assert.equal(h.calls[0].review,true);
  assert.deepEqual(h.calls[0].payload.patch,{title});
  assert.equal(h.calls[0].payload.quote,'Tasting Special: 4 Mini Bowls für 8,90');
  assert.deepEqual(h.calls[0].payload.evidence,[tastingSource]);
  assert.deepEqual(result.deals,[{...h.deal,title}]);
  assert.equal(result.state.corrections.at(-1).structuredTitle,true);
  h.feed();
  assert.equal((await h.run({allowAi:false})).deals[0].title,title);
  for(const change of [{metaGraphIsRepost:true},{validity:{status:'invalid'}},
    {pipelineLifecycle:{stage:'published',manualDecision:'rejected'}}]) {
    const changed={...h.deal,...change};
    h.put('docs/deals',{deals:[changed]});
    assert.equal((await h.run({allowAi:false})).deals[0].title,changed.title);
  }
  h.feed();
  h.put('reviews/automatic-maintenance-policy',{...h.policy,automaticLocalCopy:false});
  assert.deepEqual((await h.run({allowAi:false})).deals,[h.deal]);
  h.put('reviews/automatic-maintenance-policy',{...h.policy,automaticLocalCopy:true});
  for(const change of [{url:h.deal.url+'?new'}, {ownerUsername:'changed'}, {graphAccepted:false},
    {verifiedAt:new Date(+now-86400001).toISOString()}, {mediaId:'1111111111111111'}, {isRepost:true}]) {
    h.source({...h.latest,...change});h.feed();
    assert.deepEqual((await h.run({allowAi:false})).deals,[h.deal]);
  }
  assert.equal(h.calls.length,1);
});

test('rejecting an automatic draft respects the existing retry interval and deadline',async t=>{
  const h=structuredHarness(t);
  const first=await h.run({approve:false});
  assert.deepEqual(first.deals,[h.deal]);
  assert.equal(first.report.enrichment[0].reason,'no-safe-patch');
  const retry=await h.run({at:new Date(+now+60000)});
  assert.equal(retry.report.enrichment[0].reason,'model-cooldown');
  assert.deepEqual(retry.deals,[h.deal]);
  assert.equal(h.calls.length,1);
});

test('an original headline followed by an address loses no purchase restrictions',async t=>{
  const h=structuredHarness(t,'Zwei belegte Semmeln ab 6,90€ 📍Währinger Straße 10, 1090 Wien #wien');
  const expected='Zwei belegte Semmeln ab 6,90 €';
  assert.equal((await h.run()).deals[0].title,expected);
  assert.deepEqual(h.calls.map(c=>c.review),[true]);
  h.feed();h.put('docs/live-deal-edits',{edits:[{dealId:h.deal.id,title:h.deal.title}]});
  assert.deepEqual((await h.run()).deals,[h.deal]);
  assert.equal(h.calls.length,1);
});

test('only fresh matching evidence may skip drafting, never verification or provider admission',async t=>{
  for (const change of [{ownerUsername:'other'}, {ocrText:'nur für Mitglieder'},
    {verifiedAt:new Date(+now-86400001).toISOString()},{isRepost:true},{caption:tastingSource+' #other'}]) {
    const h=structuredHarness(t);
    h.source({...h.latest,...change});
    assert.deepEqual((await h.run()).deals,[h.deal]);
    assert.ok(!h.calls.some(c=>c.review));
  }
  const h=structuredHarness(t);
  h.put('reviews/automatic-maintenance-policy',{...h.policy,automaticLocalCopy:true,maxAiCandidatesPerRun:0});
  assert.deepEqual((await h.run()).deals,[h.deal]);
  assert.deepEqual(h.calls,[]);
});
