import assert from 'node:assert/strict';
import test from 'node:test';
import { buildConfig, normalizeGraphMediaItem, retainMetaOutbox } from '../scraper/meta-instagram-deals.js';
import { enrichInstagramGraphMedia } from '../scraper/instagram-media-evidence.js';
import { enrichDealWithInstagramGraphEvidence, graphPostEvidenceFromEntry } from '../scraper/instagram-graph-evidence.js';
import { buildSlackMessage, normalizeDeal } from '../scraper/slack-notify.js';
import { applySlackEdits, normalizeDeal as approvalInput, validateApprovalCandidates } from '../scraper/slack-approve.js';
import { validateDealsForSlack } from '../scraper/deal-validity-agent.js';
import { matchingGraphOfferDays, normalizeDealExpiry } from '../scraper/expiry-utils.js';
import { readApprovedExpiryEvidence } from './approved-expiry-evidence.mjs';
import { assessAutomaticExpiry } from './automatic-deal-maintenance.mjs';

const item = {
  caption: 'Achtung❗️ 1+1 Aktion: Zu jedem Döner 1 Döner GRATIS🔥 📍Rußbergstraße 9, 1210 Wien ⏰ 12.12 und 13.12 #fy #viral #wien #angebot #döner',
  timestamp: '2026-12-08T13:33:05.000Z', id: '18151900213560543',
  username: 'dahabdoener', permalink: 'https://www.instagram.com/reel/DgsHjRaI8oL/',
};
const context = { sourceType: 'account', sourceName: '@dahabdoener',
  account: { username: item.username, accountType: 'merchant' } };
const discovery = new Date('2026-12-08T16:25:19Z');
const config = buildConfig({}, discovery);
const expected = {
  validFrom: '2026-12-12', validUntil: '2026-12-13', expiryKind: 'range',
  expires: '2026-12-13T22:59:59.999Z',
  expiresOriginal: '12.12.2026 bis 13.12.2026', expiryDisplayText: '12.12.2026 bis 13.12.2026',
};
const last = new Date(expected.expires);
const expired = new Date(+last + 1);
const options = (now, health = {}) => ({ now, preflight: true, existingDeals: [],
  requireMap: false, approvalCachedReviewOnly: true,
  inspectDealUrlHealth: async url => ({ ok: true, status: 200, finalUrl: url, ...health }) });

function assertPeriod(deal) {
  for (const [field, value] of Object.entries(expected)) assert.equal(deal[field], value, field);
  assert.ok(!deal.validOn);
}

function original(raw = item, now = discovery) {
  const result = normalizeGraphMediaItem(raw, context, config, now);
  assert.equal(result.rejection, '');
  const post = graphPostEvidenceFromEntry({ item: raw, context }, result, now);
  const graph = enrichDealWithInstagramGraphEvidence(result.deal, new Map([[post.postKey, post]]), { now });
  assert.equal(graph.blocked, false);
  return { deal: graph.deal, post };
}

test('original caption survives Graph, Slack, approval, normalization and automatic expiry', async () => {
  const { deal, post } = original();
  assertPeriod(deal);
  const validation = await validateDealsForSlack([normalizeDeal(deal, 'Instagram')], options(discovery));
  assert.equal(validation.allowedDeals.length, 1, validation.results[0].decision.reasons.join(', '));
  const [queued] = validation.allowedDeals;
  assert.equal(queued.validity.expiryDate, expected.validUntil);
  const message = buildSlackMessage(queued, 1, undefined, []);
  assert.match(message, /Startet am: 12\.12\.2026/);
  assert.match(message, /Gültig bis: 13\.12\.2026/);
  const approvedAt = '2026-12-08T17:39:26.943Z';
  const input = approvalInput({ ...queued, approvedAt,
    pipelineLifecycle: { ...queued.pipelineLifecycle, manualDecision: 'approved', manualDecisionAt: approvedAt } });
  const approval = await validateApprovalCandidates([input], options(new Date(approvedAt)));
  assert.equal(approval.allowedDeals.length, 1, approval.results[0].decision.reasons.join(', '));
  const [approved] = approval.allowedDeals;
  assertPeriod(approved);
  const receipt = readApprovedExpiryEvidence(approved, { now: last });
  assert.equal(receipt.sourceText, item.caption);
  assertPeriod(receipt.period);
  const replay = structuredClone(approved);
  await normalizeDealExpiry(replay, { now: last });
  assert.deepEqual(replay, approved);
  const assess = now => assessAutomaticExpiry(approved, { now, latestEvidence: post, scheduledExpiryOnly: true });
  assert.equal(assess(last).eligible, false);
  assert.equal(assess(expired).reason, 'confirmed-original-consecutive-days');
  assert.equal(assess(expired).eligible, true);
});

test('the last Vienna millisecond still passes Graph intake, outbox and Slack, midnight does not', async () => {
  const { deal } = original();
  for (const now of [last, expired]) {
    const media = await enrichInstagramGraphMedia([{ item, context }], { ...config, mediaOcrEnabled: false }, now);
    assert.equal(media.entries.length, 1);
    const result = normalizeGraphMediaItem(media.entries[0].item, context, config, now);
    const evidence = graphPostEvidenceFromEntry(media.entries[0], result, now);
    assert.equal(result.rejection, now === last ? '' : 'offer-expired');
    assert.equal(evidence.blockingReason, result.rejection);
    assert.equal(retainMetaOutbox([], [deal], now).length, now === last ? 1 : 0);
    const validation = await validateDealsForSlack([normalizeDeal(deal, 'Instagram')], options(now));
    assert.equal(validation.allowedDeals.length, now === last ? 1 : 0);
    if (now === expired) assert.match(validation.results[0].decision.reasons.join(' '), /abgelaufen/);
  }
  assert.equal(retainMetaOutbox([], [deal], last, new Set([deal.id])).length, 0);
});

test('single-day language preceding a pair cannot truncate it on revalidation', async () => {
  const caption = item.caption.replace('⏰', 'Gültig am');
  const { deal } = original({ ...item, caption });
  const approval = await validateApprovalCandidates([normalizeDeal(deal, 'Instagram')],
    options(last, { contentHints: { title: caption } }));
  assert.equal(approval.allowedDeals.length, 1, approval.results[0].decision.reasons.join(', '));
  assertPeriod(approval.allowedDeals[0]);
  assert.equal(approval.allowedDeals[0].validity.expiryDate, expected.validUntil);
});

test('conflicting source dates block approval, deliberate Slack edits remain authoritative', async () => {
  const { deal } = original();
  const conflict = await validateApprovalCandidates([deal], options(discovery, {
    dateHints: { targetDateEvidence: 'structured-data', validUntil: '2026-12-12' },
  }));
  assert.equal(conflict.allowedDeals.length, 0);
  assert.match(conflict.results[0].decision.reasons.join(' '), /widersprüchlich/);
  const queue = await validateDealsForSlack([normalizeDeal(deal, 'Instagram')], options(discovery));
  const [retitled] = applySlackEdits(queue.allowedDeals, [{ ts: '123', text: 'edit 1 Titel: Zu jedem Döner ein zweiter gratis' }]).deals;
  assert.equal(matchingGraphOfferDays(retitled).expires, expected.expires);
  const [edited] = applySlackEdits([retitled], [{ ts: '124', text: 'edit 1 Ablauf: 2026-12-12' }]).deals;
  assert.equal(matchingGraphOfferDays(edited), null);
  const validation = await validateApprovalCandidates([approvalInput(edited)], options(last));
  assert.equal(validation.allowedDeals.length, 0);
  assert.match(validation.results[0].decision.reasons.join(' '), /abgelaufen/);
});

test('no widening from unrelated media, a date gap, reposts or stale posts', () => {
  for (const override of [
    { caption: item.caption.replace('13.12', '14.12') }, { is_repost: true },
    { _mediaEvidence: { ocrText: 'Gültig nur bis 12.12.2026' } },
    { caption: item.caption.replace(' und 13.12', ''), _mediaEvidence: { ocrText: 'und 13.12' } },
  ]) {
    const outcome = normalizeGraphMediaItem({ ...item, ...override }, context, config, last);
    assert.equal(outcome.rejection, 'offer-expired');
  }
  const stale = normalizeGraphMediaItem({ ...item, timestamp: '2026-12-03T13:00:00.000Z' }, context, config, last);
  assert.equal(stale.rejection, 'post-too-old');
});
