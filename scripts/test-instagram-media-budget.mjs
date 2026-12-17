import assert from 'node:assert/strict';
import { assessInstagramMediaBudget } from '../scraper/instagram-media-budget.js';

const HOUR = 3600000;
const now = new Date('2026-10-16T00:30:00Z');
const config = { mediaLlmMaxCallsPerDay: 48, mediaLlmMaxCallsPerRun: 12, mediaLlmPacingHours: 2 };
const row = (hoursAgo, calls) => ({ at: new Date(+now - hoursAgo * HOUR).toISOString(), calls });
const check = (usage, overrides = {}) => assessInstagramMediaBudget(usage, { ...config, ...overrides }, now);
assert.equal(check([]).report.allowedThisRun, 4);
assert.equal(check([], { mediaLlmMaxCallsPerDay: 96 }).report.allowedThisRun, 8);
assert.equal(check([], { mediaLlmMaxCallsPerDay: 144 }).report.allowedThisRun, 12);
assert.equal(check([], { mediaLlmMaxCallsPerRun: 2 }).report.allowedThisRun, 2, 'bounded live validation keeps its smaller ceiling');
assert.equal(check([], { mediaLlmMaxCallsPerDay: 0 }).report.limitReason, 'disabled');
assert.equal(check([], { mediaLlmMaxCallsPerRun: 0 }).report.nextAvailableAt, null);
assert.equal(check([row(0.5, 4)]).report.allowedThisRun, 0, 'midnight cannot reset the pacing window');
assert.equal(check([row(0.5, 4)]).report.limitReason, 'pacing-window');
assert.equal(check([row(0.5, 4)]).report.nextAvailableAt, new Date(+now + 1.5 * HOUR).toISOString());
assert.equal(check([row(2, 4)]).report.allowedThisRun, 4, 'exactly expired windows release capacity');
assert.equal(check([row(3, 47)]).report.allowedThisRun, 1);
assert.equal(check([row(3, 48)]).report.limitReason, 'daily-limit');
assert.equal(check([row(3, 48)]).report.nextAvailableAt, new Date(+now + 21 * HOUR).toISOString());
assert.equal(check([row(3, 44), row(0.5, 4)]).report.nextAvailableAt, new Date(+now + 21 * HOUR).toISOString());
assert.equal(check([row(24, 48), null, {}, row(1, -2), row(1, 1.5)]).report.allowedThisRun, 4);
assert.equal(check([row(-1, 4)]).report.allowedThisRun, 0, 'clock rollback never creates free calls');
assert.equal(check([row(1.5, 3), row(1, 4)]).report.nextAvailableAt, new Date(+now + HOUR).toISOString(), 'release enough calls, not just the first row');

for (const daily of [48, 96, 144]) {
  let usage = [];
  let total = 0;
  for (let hour = 0; hour < 72; hour += 1) {
    const at = new Date(+now + hour * HOUR);
    const budget = assessInstagramMediaBudget(JSON.parse(JSON.stringify(usage)), { ...config, mediaLlmMaxCallsPerDay: daily }, at);
    const calls = budget.report.allowedThisRun;
    usage = [...budget.retainedUsage, ...(calls ? [{ at: at.toISOString(), calls }] : [])];
    total += calls;
    assert(usage.reduce((sum, row) => sum + row.calls, 0) <= daily, 'restarted collectors respect the rolling daily ceiling');
    assert(usage.filter((row) => Date.parse(row.at) > +at - 2 * HOUR).reduce((sum, row) => sum + row.calls, 0) <= Math.ceil(daily / 12));
  }
  assert.equal(total, daily * 3, 'pacing can use the full approved budget across three days');
}
console.log('Instagram AI budget: rolling daily ceiling, two-hour pacing, restart/midnight/boundary/clock-skew and 72-hour capacity tests passed');

// Only an explicit boolean can select all-eligible mode. Legacy capacity
// remains the default for other callers, including bounded validation scans.
for (const flag of [false, null, undefined, 'true', '1', 1, {}]) {
  assert.deepEqual(check([row(1, 4)], { mediaProcessAll: flag }), check([row(1, 4)]));
}
const allEligible = { mediaProcessAll: true };
const observed = [row(-1, 2), null, {}, row(0, -1), row(24, 700), row(3, 1100), row(0.5, 245)];
const full = check(observed, allEligible);
assert.deepEqual(full, {
  retainedUsage: [row(3, 1100), row(0.5, 245), row(-1, 2)],
  report: {
    mode: 'all-eligible', usedBeforeRun: 1347, allowedThisRun: null,
    maxPer24Hours: null, dailyRemaining: null,
    pacingHours: null, maxPerPacingWindow: null,
    usedInPacingWindow: null, pacingRemaining: null,
    nextAvailableAt: null, limitReason: null,
  },
});
assert.deepEqual(check(observed, { ...allEligible, mediaLlmMaxCallsPerDay: 0,
  mediaLlmMaxCallsPerRun: 0, mediaLlmPacingHours: 24 }), full);
assert.deepEqual(check(undefined, allEligible).retainedUsage, []);
assert.equal(check(undefined, allEligible).report.usedBeforeRun, 0);
const restarted = JSON.parse(JSON.stringify([...full.retainedUsage, row(0, 1366)]));
assert.equal(check(restarted, allEligible).report.usedBeforeRun, 2713);
assert.equal(check(restarted).report.usedBeforeRun, 2713);
assert.equal(check(restarted).report.allowedThisRun, 0);
assert.equal(check(restarted).report.limitReason, 'daily-limit');
assert.equal(assessInstagramMediaBudget(restarted, allEligible, new Date(+now + 25 * HOUR)).report.usedBeforeRun, 0);
console.log('Instagram all-eligible mode keeps usage history across restarts and restores bounded accounting on opt-out');
