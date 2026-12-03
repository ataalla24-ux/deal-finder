import test from 'node:test';
import assert from 'node:assert/strict';
import { validateDealsForSlack } from '../scraper/deal-validity-agent.js';
import { prepareCommunityApproval } from '../scraper/community-review-utils.js';

const now = new Date('2026-12-03T17:41:30Z');
// Public offer wording; no private submission or real review identity is copied.
const input = {
  id: 'community:reviewed-punsch-fixture', submissionId: 'reviewed-punsch-fixture',
  originSource: 'community-submission', source: 'Community Submission', brand: 'Lidl Oesterreich',
  title: 'Weihnachtsbim: alkoholfreier Punsch & Ringfahrt um 1,99 EUR',
  description: 'Vom 5. bis 13. Dezember 2026: 0,25 l alkoholfreier Punsch. Die Ringfahrt ist beim Kauf dabei, solange Plaetze frei sind.',
  distance: 'Karlsplatz/Resselpark, 1040 Wien', category: 'essen', type: 'rabatt',
  url: 'https://www.lidl.at/c/weihnachtsbim/s10106348',
  submittedAt: '2026-12-03T15:53:23Z', expires: '2026-12-13', expiresOriginal: '5. bis 13. Dezember 2026',
  pipelineLifecycle: { manualDecision: 'approved', manualDecisionUser: 'FIXTURE_REVIEWER', manualDecisionAt: now.toISOString() },
};
const validate = (deal = input, options = {}, health = {}) => validateDealsForSlack([
  prepareCommunityApproval(structuredClone(deal), options.now || now),
], { now, communityApproval: true, ...options,
  inspectDealUrlHealth: async url => ({ ok: true, status: 200, finalUrl: url, dateHints: {}, contentHints: {}, ...health }),
});

test('a human-reviewed Punsch price bundle is concrete without generic promotional words', async () => {
  for (const price of ['1,99 EUR', '1.99 Euro', '\u20ac 1,99', '1,99 \u20ac']) {
    const result = await validate({ ...input, title: input.title.replace('1,99 EUR', price) });
    assert.equal(result.allowedDeals.length, 1, JSON.stringify(result.results[0].decision));
    assert.equal(result.results[0].decision.expiryDate, '2026-12-13');
    assert.equal(result.allowedDeals[0].validFrom, '2026-12-05');
  }
});

test('explicit month-name range preserves both days and never clamps or overrides a conflicting date', () => {
  const prepared = prepareCommunityApproval(input, now);
  assert.equal(prepared.validFrom, '2026-12-05');
  assert.equal(prepared.validUntil, '2026-12-13');
  assert.equal(prepared.expiryKind, 'range');
  assert.equal(prepared.communityDateReview.literal, input.expiresOriginal);
  assert.equal(prepared.communityDateReview.yearAnchoredToSubmission, false);
  for (const patch of [
    {expiresOriginal: '5. bis 33. Dezember 2026'}, {expiresOriginal: '13. bis 5. Dezember 2026'},
    {expiresOriginal: '5. bis 13. Unbekannt 2026'}, {expires: '2026-12-14'},
    {validFrom: '2026-12-06'}, {validOn: '2026-12-05'},
  ]) assert.ok(prepareCommunityApproval({...input, ...patch}, now).communityApprovalIssue);
  assert.deepEqual(prepareCommunityApproval({...input, pipelineLifecycle: {}}, now), {...input, pipelineLifecycle: {}});
});

test('the extension does not alter collector or unreviewed intake classification', async () => {
  for (const patch of [
    { pipelineLifecycle: {} },
    { pipelineLifecycle: { ...input.pipelineLifecycle, manualDecisionUser: '' } },
    { originSource: 'collector' }, { submissionId: '' },
  ]) {
    const result = await validate({ ...input, ...patch });
    assert.match(result.results[0].decision.reasons.join(' '), /kein konkretes Angebot/);
  }
  const result = await validate(input, { communityApproval: false });
  assert.match(result.results[0].decision.reasons.join(' '), /kein konkretes Angebot/);
});

test('a reviewed product name alone or unrelated amount is still not an offer', async () => {
  for (const title of [
    'Punsch & Ringfahrt', 'Punsch um 19,99 EUR', 'Punsch und Kleidung um 99,99 EUR',
    'Punschverkauf. Parkschein um 1,99 EUR', 'Versand um 1,99 EUR',
  ]) {
    const result = await validate({ ...input, title, description: '' });
    assert.match(result.results[0].decision.reasons.join(' '), /kein konkretes Angebot/);
  }
});

test('the recognized offer still fails dead-link and actual-expiry checks', async () => {
  const dead = await validate(input, {}, { status: 404, invalid: true, reason: 'HTTP 404' });
  assert.equal(dead.allowedDeals.length, 0);
  assert.match(dead.results[0].decision.reasons.join(' '), /URL ungültig/);
  const expired = await validate(input, { now: new Date('2026-12-14T12:00:00Z') });
  assert.equal(expired.allowedDeals.length, 0);
  assert.match(expired.results[0].decision.reasons.join(' '), /abgelaufen/);
});
