import assert from 'node:assert/strict';
import { test } from 'node:test';
import { captureApprovedExpiryEvidence, readApprovedExpiryEvidence } from './approved-expiry-evidence.mjs';
import { repairApprovedSocialStart } from './repair-approved-social-start.mjs';
import { validateDealsForSlack } from '../scraper/deal-validity-agent.js';
import { normalizeDealExpiry } from '../scraper/expiry-utils.js';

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
