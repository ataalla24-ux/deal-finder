import assert from 'node:assert/strict';
import { locationFingerprint, liveMapCoverage } from './deal-map-enrichment.mjs';
const deals = Array.from({ length: 87 }, (_, index) => ({ id: 'offer-' + index, location: 'Wien' }));
const mapped = new Set(deals.slice(0, 53).map(row => row.id));
const rows = deals.map((deal, index) => ({
  id: deal.id, fingerprint: locationFingerprint(deal), locationCount: index < 53 ? 1 : 0,
  status: index < 53 ? 'mapped' : index < 77 ? 'online-only' : 'unresolved', needsReview: index >= 77,
}));
assert.deepEqual(liveMapCoverage(deals, mapped, { deals: rows }), { percent: 84, mapped: 53, eligible: 63, online: 24, unresolved: 10 });
assert.throws(() => liveMapCoverage(deals, mapped, { deals: rows.slice(1) }), /Stale/);
assert.throws(() => liveMapCoverage(deals, mapped, { deals: [...rows, rows[0]] }), /Duplicate/);
rows[0].fingerprint = 'obsolete';
assert.throws(() => liveMapCoverage(deals, mapped, { deals: rows }), /Stale/);
