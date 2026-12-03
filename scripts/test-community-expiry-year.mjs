import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { prepareCommunityApproval } from '../scraper/community-review-utils.js';
import { readCommunityCurrentOffer, currentCommunityOffer } from '../scraper/community-current-offer.js';
import { inspectDealUrlHealth, normalizeDealExpiry } from '../scraper/expiry-utils.js';
import { validateApprovalCandidates } from '../scraper/slack-approve.js';

const now = new Date('2026-12-03T17:00:00Z');
const url = 'https://stroeck.at/neuigkeiten/newsletter-abonnentinnen/';
const html = readFileSync(new URL('./fixtures/stroeck-newsletter-20261203.html', import.meta.url), 'utf8');
const deal = {
  id: 'community:fixture', submissionId: 'fixture', originSource: 'community-submission', source: 'Community Submission',
  brand: 'Ströck', title: 'Kleiner Kaffee um 1 € bei Newsletter-Anmeldung',
  description: 'Bei der ersten Anmeldung zum Ströck-Newsletter gibt es einen persönlichen Gutschein für ein kleines Kaffeegetränk um 1 €, zum Beispiel eine Melange, einen Verlängerten oder einen Espresso Macchiato. Anmeldung per E-Mail bestätigen und den Gutschein aus der Willkommensmail an der Kassa vorzeigen. Ströck nennt öffentlich keine Einlösefrist oder Liste teilnehmender Filialen.',
  url, distance: 'Wien · teilnehmende Ströck-Filialen', category: 'essen', type: 'rabatt',
  submittedAt: '2026-12-03T15:00:00Z',
  pipelineLifecycle: { manualDecision: 'approved', manualDecisionAt: now.toISOString(), manualDecisionUser: 'U_TEST' },
};
const health = { status: 200, finalUrl: url, checkedAt: now.toISOString(),
  dateHints: { publicationDate: '2026-11-09T12:18:00Z', publicationDateSource: 'articlePublished',
    targetDateSource: 'url', targetDateRaw: '9. November 2026', targetDateEvidence: 'broad-token',
    targetDateKind: 'end', validUntil: '2026-11-09' }, contentHints: {},
  communityCurrentOffer: readCommunityCurrentOffer(html, url, url) };
const validate = (input = deal, source = health, extra = {}) => validateApprovalCandidates([structuredClone(input)], {
  now, inspectDealUrlHealth: async () => source, ...extra,
});

test('current exact official signup offer needs no invented end or replacement publication date', async () => {
  assert.ok(health.communityCurrentOffer);
  const result = await validate();
  assert.equal(result.allowedDeals.length, 1, JSON.stringify(result.results[0].decision));
  const approved = result.allowedDeals[0];
  assert.equal(approved.communityApprovalIssue, '');
  assert.ok(approved.communityCurrentOfferReview);
  assert.equal(approved.sourcePublishedAt, '2026-11-09T12:18:00.000Z');
  assert.equal(approved.validUntil, undefined);
  assert.ok(!approved.expires);
  const normalized = await normalizeDealExpiry(structuredClone(approved), { now, allowUrlLookup: false });
  assert.ok(!normalized.validUntil && !normalized.validOn);
});

test('existing URL health request reads fresh source proof without a second request', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  try {
    globalThis.fetch = async () => { calls++; return new Response(html, { status: 200, headers: { 'content-type': 'text/html' } }); };
    const inspected = await inspectDealUrlHealth(url, { now });
    assert.deepEqual(inspected.communityCurrentOffer, health.communityCurrentOffer);
    assert.equal(calls, 1);
    assert.ok(currentCommunityOffer(deal, inspected, now));
  } finally { globalThis.fetch = original; }
});

test('changed, expired, hidden or redirected source cannot confirm an ongoing offer', () => {
  for (const body of [html.replace('€ 1,–', '€ 2,–'), html.replace('</article>', '<p>Aktion abgelaufen.</p></article>'),
    html.replace('</article>', '<span>Nur bis 30.11.2026</span></article>'), html.replace('<main>', '<main hidden>'),
    html.replace('<header>', '<header style="display: none">'), html.replace('<main>', '<main style="DISPLAY : NONE">'),
    html.replace('<main>', '<template><main>').replace('</main>', '</main></template>'),
    html.replace('https://stroeck.at/newsletter/', 'https://example.com/'),
    html.replace('rel="canonical"', 'rel="other"')]) assert.equal(readCommunityCurrentOffer(body, url, url), null);
  assert.equal(readCommunityCurrentOffer(html, url, url + '?archive=1'), null);
  assert.equal(readCommunityCurrentOffer(html, 'https://example.com/', 'https://example.com/'), null);
});

test('review, transport, date and copy guards remain mandatory', async () => {
  for (const patch of [{ pipelineLifecycle: undefined }, { originSource: 'crawler' }, { submissionId: 'different' },
    { title: 'Gratis Kaffee' }, { brand: 'Anderer Anbieter' }, { description: 'Kaffee ohne Anmeldung' },
    { expiresOriginal: 'bis 30.11.' }, { validUntil: '2026-11-30' }, { validFrom: '2026-12-01' },
    { expires: '2027-12-31' }, { url: 'https://example.com/' }]) {
    assert.equal(currentCommunityOffer({ ...deal, ...patch }, health, now), null, JSON.stringify(patch));
  }
  for (const patch of [{ status: 403 }, { invalid: true }, { transientError: true }, { blockedByProtection: true },
    { checkedAt: '2026-12-02T17:00:00Z' }, { finalUrl: 'https://example.com/' }, { communityCurrentOffer: undefined }]) {
    assert.equal((await validate(deal, { ...health, ...patch })).allowedDeals.length, 0, JSON.stringify(patch));
  }
  assert.equal((await validate({ ...deal, sourcePublishedAt: '2026-12-05T12:00:00Z', sourcePublishedAtSource: 'post.timestamp' },
    { ...health, dateHints: {} })).allowedDeals.length, 0);
  assert.match(prepareCommunityApproval(deal, now).communityApprovalIssue, /kein Ablaufdatum/);
  assert.doesNotMatch(prepareCommunityApproval(deal, now).communityApprovalIssue, /mit Jahr/);
});

test('recent unambiguous numeric dates infer their year across New Year without reviving old dates', async () => {
  const date = new Date('2026-12-29T12:00:00Z');
  const base = { ...deal, url: '', submittedAt: '2026-12-29T10:00:00Z',
    pipelineLifecycle: { ...deal.pipelineLifecycle, manualDecisionAt: date.toISOString() } };
  for (const [literal, start, end] of [['bis 05.01.', '', '2027-01-05'],
    ['30.12. bis 05.01.', '2026-12-30', '2027-01-05'], ['am 01.01. um 17:00', '', '2027-01-01']]) {
    const prepared = prepareCommunityApproval({ ...base, expiresOriginal: literal }, date);
    assert.equal(prepared.communityApprovalIssue, '', literal);
    assert.equal(prepared.validUntil || prepared.validOn, end);
    assert.equal(prepared.validFrom || '', start);
    const result = await validate({ ...base, expiresOriginal: literal }, {}, { now: date });
    assert.equal(result.allowedDeals.length, 1, JSON.stringify(result.results[0].decision));
    assert.equal(result.allowedDeals[0].validUntil || result.allowedDeals[0].validOn, end);
  }
  const old = await validate({ ...base, expiresOriginal: 'bis 05.01.2026' }, {}, { now: date });
  assert.equal(old.allowedDeals.length, 0, 'explicit past year is never rolled forward');
  for (const literal of ['bis 31.02.', 'bis 05.07.', '05.01. und 10.01.', '05.01. bis 30.12.']) {
    assert.ok(prepareCommunityApproval({ ...base, expiresOriginal: literal }, date).communityApprovalIssue, literal);
  }
  assert.ok(prepareCommunityApproval({ ...base, submittedAt: '2025-12-29', expiresOriginal: 'bis 05.01.' }, date).communityApprovalIssue);
});
