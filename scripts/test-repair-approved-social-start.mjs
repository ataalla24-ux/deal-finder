import assert from 'node:assert/strict';
import { test } from 'node:test';
import { captureApprovedExpiryEvidence, readApprovedExpiryEvidence } from './approved-expiry-evidence.mjs';
import { repairApprovedSocialStart } from './repair-approved-social-start.mjs';
import { validateDealsForSlack } from '../scraper/deal-validity-agent.js';
import { normalizeDealExpiry } from '../scraper/expiry-utils.js';
import { mergeSupplementalSocialDeal, normalizeSocialDeal } from '../scraper/normalize-live-deals.js';
import { normalizeDeal, validateApprovalCandidates } from '../scraper/slack-approve.js';
import { normalizeDealRecord } from '../scraper/deal-normalization-utils.js';
import { parseScheduledOfferDays, scheduledOfferPeriod } from '../scraper/explicit-offer-period.js';

const caption = 'Nascheck eröffnet seine 5. Filiale, und diesmal mitten im 1. Bezirk! 🧇✨ 🗓️ Ab Freitag 11.12. ⏰ 12-22Uhr 📍 Rotenturmstraße 21, 1010 Wien 💸 Zum Opening bekommt ihr jede Waffel um nur 3 €, inkl. 1 Topping, 1 Sauce + Schlagobers oder Eis. Aber nur solange der Vorrat reicht, also seid schnell! 🏃‍♀️💨 👇 Schreibt in die Kommentare, mit wem ihr kommt! Wir freuen uns auf euch 🩷 #nascheck #wienfood #1010wien #neueröffnung bubblewaffel';
const now = new Date('2026-12-10T20:00:00Z');
const url = 'https://www.instagram.com/reel/DgqUWy8uXL2/';
const day = '2026-12-11';
const end = `${day}T23:59:59.999Z`;
const original = {
  id: 'meta-ig-18102211919690934', url, source: 'Instagram', approvedAt: '2026-12-08T19:16:41.413Z',
  pipelineLifecycle: { manualDecision: 'approved', manualDecisionAt: '2026-12-08T19:16:41.000Z' },
  brand: 'Nascheck', title: 'Nascheck-Eröffnung: Jede Waffel um 3 €', category: 'food',
  description: caption, address: 'Rotenturmstraße 21, 1010 Wien', photoUrl: 'https://freefinder.at/assets/nascheck.jpg',
  liveEditedAt: '2026-12-10T18:00:00Z', liveEditedFields: ['title', 'photoUrl'],
  metaGraphAccepted: true, metaGraphVerified: true, metaGraphIsRepost: false, metaGraphMediaId: '18102211919690934',
  metaGraphCaption: caption, sourcePublishedAt: '2026-12-07T20:45:17.000Z', sourcePublishedAtSource: 'url.instagramShortcode',
  validity: { status: 'warning', expiryDate: day, expirySource: 'url.contentHints.title', warnings: ['startet am 2026-12-11'] },
  validFrom: day, validOn: day, validUntil: day, expires: end, expiresOriginal: end, expiryDisplayText: end,
  expiryKind: 'single', expirySource: 'url.contentHints.title', expiresSource: 'text', expiresPrecision: 'day',
};
const verifiedAt = '2026-12-08T19:16:48.770Z';
original.approvedExpiryEvidence = captureApprovedExpiryEvidence(original, { sourceText: caption, sourceUrl: url, verifiedAt, now });
const latestEvidence = { url, mediaId: original.metaGraphMediaId, graphAccepted: true, caption };
const edits = [{ dealId: original.id, title: original.title, photoUrl: original.photoUrl }];
const replayAt = new Date('2026-12-12T10:00:00Z');

async function replay(deal, { existing = deal, health = {}, at = replayAt } = {}) {
  const result = await validateApprovalCandidates([structuredClone(deal)], {
    existingDeals: [structuredClone(existing)], now: at, preflight: true, requireMap: false,
    approvalCachedReviewOnly: true, inspectDealUrlHealth: async () => ({ status: 200, finalUrl: deal.url, ...health }),
  });
  return result.results[0];
}

test('a pending Meta row cannot fill the intentionally absent end during live normalization', async () => {
  const corrected = repairApprovedSocialStart(original, { now, latestEvidence, edits });
  const supplemental = { ...original, distance: original.address };
  const merged = mergeSupplementalSocialDeal(corrected, supplemental, { now: replayAt });
  assert.equal(merged.distance, original.address);
  assert.equal(merged.validUntil, undefined);
  assert.equal(merged.expires, '');
  assert.equal(merged.expiresPrecision, '');
  const result = await normalizeDealExpiry(merged, { now: replayAt, allowUrlLookup: false });
  assert.deepEqual(readApprovedExpiryEvidence(result, { now: replayAt }), corrected.approvedExpiryEvidence);
  for (const invalid of [{ ...corrected, approvedExpiryEvidence: undefined }, { ...corrected, brand: 'Andere Marke' }]) {
    const unbound = mergeSupplementalSocialDeal(invalid, supplemental, { now: replayAt });
    assert.equal(unbound.validUntil, day);
    assert.equal(unbound.expires, end);
  }
});

test('approval replay keeps the verified start and stock condition, while respecting new source dates and holds', async () => {
  const corrected = repairApprovedSocialStart(original, { now, latestEvidence, edits });
  const { deal, decision } = await replay(corrected);
  assert.equal(decision.allowed, true, decision.reasons.join(', '));
  assert.deepEqual(readApprovedExpiryEvidence(deal, { now: replayAt }), corrected.approvedExpiryEvidence);
  assert.equal(deal.validity.expirySource, 'approved-original-start');
  assert.ok(decision.checkedAt);
  assert.equal(deal.validity.checkedAt, decision.checkedAt);
  const changed = await replay(corrected, { health: { dateHints: { validUntil: '2026-12-13', targetDateKind: 'end',
    targetDateEvidence: 'explicit-phrase', targetDateRaw: 'Gültig bis 13.12.2026' } } });
  assert.equal(changed.deal.validUntil, '2026-12-13');
  assert.equal(readApprovedExpiryEvidence(changed.deal, { now: replayAt }), null);
  const blocked = await replay(corrected, { health: { status: 404, invalid: true } });
  assert.equal(blocked.decision.allowed, false);
  const other = await replay(corrected, { existing: original });
  assert.equal(readApprovedExpiryEvidence(other.deal, { now: replayAt }), null);
});

function scheduledWaffles(when, offer = original) {
  const text = 'Gratis Waffeln in Wien ' + when + '. Rotenturmstraße 21, 1010 Wien.';
  const period = scheduledOfferPeriod(parseScheduledOfferDays(text, { referenceDate: offer.sourcePublishedAt }));
  const scheduled = { ...offer, title: 'Gratis Waffeln bei Nascheck', description: text, metaGraphCaption: text, caption: text,
    ...period, validity: { status: 'valid', expiryDate: period.validUntil, expirySource: period.expirySource } };
  if (!period.validFrom) delete scheduled.validFrom;
  delete scheduled.validOn;
  scheduled.approvedExpiryEvidence = captureApprovedExpiryEvidence(scheduled, {
    sourceText: text, verifiedAt: offer.approvedAt, now: new Date(offer.approvedAt) });
  assert.ok(scheduled.approvedExpiryEvidence);
  return scheduled;
}

test('unrelated approvals preserve both weekday schedules through repeated live record cleanup', async () => {
  for (const scheduled of [scheduledWaffles('am 8. und 12. Dezember 2026'),
    scheduledWaffles('bis Ende Dezember jeden Sonntag von 12 bis 17 Uhr')]) {
    let current = structuredClone(scheduled);
    for (let pass = 0; pass < 2; pass++) {
      current = normalizeDealRecord(normalizeDeal(current, { now: replayAt }));
      current = mergeSupplementalSocialDeal(current, original, { now: replayAt });
      current = normalizeDealRecord(normalizeSocialDeal(current));
      assert.equal(current.expiresOriginal, scheduled.expiresOriginal);
      assert.equal(current.expiryDisplayText, scheduled.expiryDisplayText);
      await normalizeDealExpiry(current, { now: replayAt, allowUrlLookup: false, forceUrlLookup: true });
      assert.equal(current.expiresPrecision, scheduled.expiresPrecision);
      assert.equal(current.dateConfidence, scheduled.dateConfidence);
      assert.deepEqual(readApprovedExpiryEvidence(current, { now: replayAt }), scheduled.approvedExpiryEvidence);
    }
    for (const patch of [{ approvedExpiryEvidence: undefined }, { metaGraphCaption: 'Andere Aktion' },
      { expires: end }, { expiryDisplayText: 'Sonntag abends' }]) {
      const invalid = normalizeDealRecord({ ...scheduled, ...patch });
      assert.equal(invalid.expiryDisplayText, '');
      assert.equal(readApprovedExpiryEvidence(invalid, { now: replayAt }), null);
    }
  }
});

test('replaying separate action days keeps the second day and its Vienna closing instant', async () => {
  const scheduled = scheduledWaffles('am 8. und 12. Dezember 2026');
  const { deal, decision } = await replay(scheduled);
  assert.equal(decision.allowed, true, decision.reasons.join(', '));
  assert.equal(deal.validUntil, '2026-12-12');
  assert.equal(deal.expires, scheduled.expires);
  assert.deepEqual(readApprovedExpiryEvidence(deal, { now: replayAt }), scheduled.approvedExpiryEvidence);
});

test('a weekly offer ends at the closing hour of the last matching weekday after replay', async () => {
  const scheduled = scheduledWaffles('bis Ende Dezember jeden Sonntag von 12 bis 17 Uhr');
  for (const health of [{}, { contentHints: { title: scheduled.metaGraphCaption } }]) {
    const { deal, decision } = await replay(scheduled, { health });
    assert.equal(decision.allowed, true, decision.reasons.join(', '));
    assert.equal(decision.expiryDate, '2026-12-27');
    assert.equal(deal.validity.expiryDate, decision.expiryDate);
    assert.equal(deal.expires, '2026-12-27T16:00:00.000Z');
    assert.deepEqual(readApprovedExpiryEvidence(deal, { now: replayAt }), scheduled.approvedExpiryEvidence);
  }
  const changed = await replay(scheduled, { health: { contentHints: { title: 'Gratis Waffeln bis Ende Dezember' } } });
  assert.equal(readApprovedExpiryEvidence(changed.deal, { now: replayAt }), null);
  // A younger post reaches closing time before the seven-day post age limit.
  const approvedAt = '2026-12-24T12:00:00.000Z';
  const younger = scheduledWaffles('bis Ende Dezember jeden Sonntag von 12 bis 17 Uhr', {
    ...original, approvedAt, url: 'https://www.instagram.com/reel/DhSk9fmAAAA/',
    sourcePublishedAt: '2026-12-23T12:00:00.000Z',
    pipelineLifecycle: { manualDecision: 'approved', manualDecisionAt: approvedAt } });
  const closed = await replay(younger, { at: new Date(younger.expires) });
  assert.equal(closed.decision.allowed, false);
  assert.match(closed.decision.reasons.join(', '), /Aktionszeitraum ist beendet/);
});

test('the original approved start survives a replay of the exact false end without other copy or photo changes', async () => {
  const corrected = repairApprovedSocialStart(original, { now, latestEvidence, edits });
  assert.notEqual(corrected, original);
  assert.equal(corrected.expiryKind, 'start');
  assert.equal(corrected.validFrom, day);
  assert.equal(corrected.validOn, undefined);
  assert.equal(corrected.validUntil, undefined);
  assert.equal(corrected.expires, '');
  assert.equal(corrected.validity.expiryDate, '');
  assert.equal(corrected.expiryDisplayText, 'Ab 11.12.2026 (solange der Vorrat reicht)');
  for (const field of ['title', 'description', 'address', 'photoUrl', 'approvedAt', 'pipelineLifecycle', 'liveEditedFields']) {
    assert.deepEqual(corrected[field], original[field], field);
  }
  const receipt = readApprovedExpiryEvidence(corrected, { now });
  assert.ok(receipt);
  assert.equal(receipt.verifiedAt, verifiedAt);
  assert.equal(receipt.sourceHash, original.approvedExpiryEvidence.sourceHash);
  assert.notEqual(receipt.bindingHash, original.approvedExpiryEvidence.bindingHash);
  for (const nextNow of [now, new Date('2026-12-12T10:00:00Z')]) {
    assert.equal(repairApprovedSocialStart(corrected, { now: nextNow, latestEvidence, edits }), corrected);
    assert.deepEqual(repairApprovedSocialStart(original, { now: nextNow, latestEvidence, edits }), corrected);
    assert.deepEqual(await normalizeDealExpiry(structuredClone(corrected), { now: nextNow, allowUrlLookup: false }), corrected);
  }
});

test('a different offer, manually chosen period, or newer contradictory source cannot use the legacy repair', () => {
  for (const deal of [{ ...original, validUntil: '2026-12-13' }, { ...original, url: 'https://www.instagram.com/reel/DgqUWy8uXL3/' },
    { ...original, liveEditedFields: ['validUntil'] }, { ...original, approvedExpiryEvidence: undefined },
    { ...original, metaGraphCaption: `${caption} Jetzt nur am Freitag.` }]) {
    assert.equal(repairApprovedSocialStart(deal, { now, latestEvidence, edits }), deal);
  }
  for (const more of [{ latestEvidence: { ...latestEvidence, graphAccepted: false } },
    { latestEvidence: { ...latestEvidence, caption: `${caption} Nur bis 11.12.` } },
    { edits: [{ dealId: original.id, clearFields: ['validity'] }] }, { edits: [{ dealId: original.id, restoreDeal: original }] }]) {
    assert.equal(repairApprovedSocialStart(original, { now, latestEvidence, edits, ...more }), original);
  }
});

test('social validation keeps a date-only start and gives independent ends precedence', async () => {
  const incoming = { ...original, approvedExpiryEvidence: undefined, validity: undefined, expires: '', expiresOriginal: '',
    expiryDisplayText: '', expiryKind: '', expirySource: '', expiresSource: '', validFrom: '', validOn: '', validUntil: '' };
  async function validate(deal, dateHints = {}) {
    const result = await validateDealsForSlack([deal], { now, requireVienna: false,
      inspectDealUrlHealth: async () => ({ status: 200, finalUrl: url, dateHints,
        contentHints: { title: `Instagram: ${caption}` } }) });
    return result.results[0].deal;
  }
  const start = await validate(incoming);
  assert.equal(start.validFrom, day);
  assert.equal(start.validOn, undefined);
  assert.equal(start.validUntil, undefined);
  assert.equal(start.expiryKind, 'start');
  assert.equal(start.expiresOriginal, `Ab ${day}`);
  assert.equal(start.expires, '');
  const independentEnd = await validate({ ...incoming, expiryKind: 'end', validUntil: '2026-12-13' });
  assert.equal(independentEnd.validUntil, '2026-12-13');
  const trustedEnd = await validate(incoming, { validUntil: '2026-12-13', targetDateKind: 'end',
    targetDateEvidence: 'explicit-phrase', targetDateRaw: 'Gültig bis 13.12.2026' });
  assert.equal(trustedEnd.validUntil, '2026-12-13');
});
