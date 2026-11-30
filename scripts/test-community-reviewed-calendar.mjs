import test from 'node:test';
import assert from 'node:assert/strict';
import {advanceDealLifecycle} from '../scraper/deal-lifecycle.js';
import {prepareCommunityApproval} from '../scraper/community-review-utils.js';
import {validateDealsForSlack} from '../scraper/deal-validity-agent.js';
import {normalizeDealExpiry, parseExpiryShape} from '../scraper/expiry-utils.js';
import {redactPublishedCommunityDraft} from './community-public-boundary.mjs';
import {normalizeDealRecord} from '../scraper/deal-normalization-utils.js';
import {normalizeSocialDeal} from '../scraper/normalize-live-deals.js';

const now = new Date('2026-11-30T16:00:00Z');
const source = {id: 'community:calendar-fixture', submissionId: 'calendar-fixture', originSource: 'community-submission',
  source: 'Community Submission', title: 'Kostenloses Weihnachtskonzert', brand: 'Fixture Veranstalter',
  description: 'Kostenloses Konzert in Wien.', distance: 'Wien', category: 'kultur', type: 'gratis',
  url: 'https://fixture.example/konzert', submittedAt: '2026-11-30T11:16:04Z', expiresOriginal: 'am 12.12 um 17:00'};
const approved = advanceDealLifecycle(source, 'manually-approved', {at: now, user: 'fixture-reviewer'});
const prepared = prepareCommunityApproval(approved, now);
const validate = (deal, at = now, health = {}) => validateDealsForSlack([deal], {now: at, communityApproval: true,
  inspectDealUrlHealth: async url => ({ok: true, status: 200, finalUrl: url, contentHints: {}, dateHints: {}, ...health})});

test('a human-reviewed yearless calendar day with a clock survives validation and normalization', async () => {
  assert.equal(parseExpiryShape(source.expiresOriginal, {now}).kind, 'recurring', 'the narrow fix does not change general date inference');
  assert.equal(prepared.validOn, '2026-12-12');
  const result = await validate(prepared);
  assert.equal(result.allowedDeals.length, 1);
  const deal = result.allowedDeals[0];
  assert.equal(deal.validOn, '2026-12-12');
  assert.equal(deal.expires, '2026-12-12');
  assert.equal(deal.expiryKind, 'single');
  assert.equal(deal.expiresSource, 'slack.community-human-review');
  assert.equal(result.results[0].decision.expiryDate, '2026-12-12');
  await normalizeDealExpiry(deal, {now, allowUrlLookup: false});
  assert.equal(deal.validOn, '2026-12-12');
  assert.equal(deal.expiryDisplayText, source.expiresOriginal);
  const replay = normalizeDealRecord(normalizeSocialDeal(deal));
  assert.equal(replay.validOn, '2026-12-12');
  assert.equal(replay.expires, '2026-12-12');
});

test('a reviewed two-day range with a clock retains both endpoints', async () => {
  const range = prepareCommunityApproval({...approved, expiresOriginal: '12.12 und 13.12 um 17:00'}, now);
  assert.equal(range.validFrom, '2026-12-12');
  assert.equal(range.validUntil, '2026-12-13');
  const result = await validate(range);
  assert.equal(result.allowedDeals.length, 1);
  assert.equal(result.allowedDeals[0].validFrom, '2026-12-12');
  assert.equal(result.allowedDeals[0].validUntil, '2026-12-13');
  assert.equal(result.allowedDeals[0].expires, '2026-12-13');
});

test('published redacted provenance preserves the reviewed date after 24 hours and still expires', async () => {
  const published = redactPublishedCommunityDraft({...prepared, approvedAt: now.toISOString(),
    pipelineLifecycle: {...prepared.pipelineLifecycle, stage: 'published', publishedAt: new Date(+now + 1000).toISOString()}});
  delete published.communityDateReview.user;
  assert.equal(published.pipelineLifecycle.manualDecisionUser, undefined);
  const later = await validate(published, new Date('2026-12-02T16:00:00Z'));
  assert.equal(later.allowedDeals[0].validOn, '2026-12-12');
  assert.equal(later.allowedDeals[0].communityDateReview.user, undefined, 'validation never creates a reviewer identifier');
  const expired = await validate(published, new Date('2026-12-13T16:00:00Z'));
  assert.equal(expired.allowedDeals.length, 0);
  assert.match(expired.results[0].decision.reasons.join(' '), /abgelaufen.*2026-12-12/);
  assert.equal(expired.results[0].deal.validOn, '2026-12-12');
});

test('genuine recurrence and end-only or unknown structures retain their existing handling', async () => {
  for (const patch of [
    {expiresOriginal: 'jeden Samstag am 12.12 um 17:00'},
    {expiryKind: 'recurring'}, {expiryKind: 'unknown'},
    {expiryKind: 'end', validOn: '', validUntil: '2026-12-12'},
  ]) {
    const deal = {...prepared, ...patch};
    deal.communityDateReview = {...prepared.communityDateReview, literal: deal.expiresOriginal};
    const result = await validate(deal);
    assert.equal(result.results[0].deal.expiryKind, 'recurring');
    assert.equal(result.results[0].decision.expiryDate, '');
  }
});

test('unreviewed or inconsistent calendar metadata cannot acquire the reviewed calendar preference', async () => {
  for (const patch of [
    {originSource: 'collector'}, {submissionId: ''}, {pipelineLifecycle: {manualDecision: ''}},
    {communityDateReview: {...prepared.communityDateReview, literal: 'am 13.12 um 17:00'}},
    {expiresSource: 'collector'}, {expirySource: 'collector'},
    {dateConfidence: 'low'}, {validOn: '2030-12-12', expires: '2030-12-12'},
    {validOn: '2026-12-13', expires: '2026-12-13'},
    {validOn: '2026-02-31', expires: '2026-02-31'},
  ]) {
    const result = await validate({...prepared, ...patch});
    assert.notEqual(result.results[0].deal.expiresSource, 'slack.community-human-review');
  }
});

test('a supplied dead source and contradictory source period still block a reviewed calendar offer', async () => {
  const dead = await validate(prepared, now, {status: 404, invalid: true, reason: 'HTTP 404'});
  assert.equal(dead.allowedDeals.length, 0);
  const conflict = await validate(prepared, now, {dateHints: {kind: 'single', validOn: '2026-12-13',
    targetDateRaw: 'am 13.12.2026', targetDateEvidence: 'structured-data'}});
  assert.equal(conflict.allowedDeals.length, 0);
  assert.match(conflict.results[0].decision.reasons.join(' '), /Aktionszeitraum widersprüchlich/);
});
