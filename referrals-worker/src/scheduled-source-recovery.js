// Recover the newest missed slot only. The original workflow retains its own
// provider, source, login, credit and approval guards; no provider is called here.
export const SOURCE_RECOVERY_LANES = [
  { workflow: 'tiktok-deals.yml', hours: [5, 17], minute: 15, interval: 0, inputs: { text_only: 'true', scheduled_recovery: 'true' } },
  { workflow: 'apify-discovery.yml', hours: [5, 17], minute: 25, interval: 720, enabled: ['APIFY_2_DISCOVERY_ENABLED', 'true'], inputs: { mode: 'scan' } },
  { workflow: 'power-scraper.yml', hours: [5, 13], minute: 30, interval: 480 },
  { workflow: 'food-provider-discovery.yml', hours: [7, 11, 15, 19], minute: 45, interval: 240, enabled: ['FOOD_PROVIDER_DISCOVERY_ENABLED', 'true'], inputs: { mode: 'scan' } },
  { workflow: 'apify-instagram-daily.yml', hours: [0, 6, 12, 18], minute: 40, interval: 360 },
  { workflow: 'instagram-ai-agent.yml', hours: [1, 7, 13, 19], minute: 15, interval: 360 },
  { workflow: 'firecrawl-gastro-key1.yml', hours: [1], minute: 0, interval: 1440 },
  { workflow: 'vienna-merchant-discovery.yml', hours: [3], minute: 15, interval: 1440 },
  { workflow: 'firecrawl-food-key2.yml', hours: [2], minute: 0, interval: 1440 },
  { workflow: 'firecrawl-consumables-key3.yml', hours: [3], minute: 0, interval: 1440 },
  { workflow: 'firecrawl-instagram-key4.yml', hours: [7], minute: 0, interval: 1440 },
  { workflow: 'firecrawl-instagram-key5.yml', hours: [4], minute: 0, interval: 1440 },
  { workflow: 'firecrawl-daily-sync.yml', hours: [5], minute: 20, interval: 1440 },
];

const PREFIX = 'watchdog:scheduled-source:';
const GRACE_MS = 15 * 60_000;
// Deliberately exhaustive. A changed workflow shape needs review before its
// runs can qualify as proof of *no* provider work.
const KEY3 = 'firecrawl-consumables-key3.yml';
const SOURCE_JOBS = {
  'tiktok-deals.yml': ['scan-deals', 'import-browser-posts'],
  'apify-discovery.yml': ['discover'],
  'power-scraper.yml': ['scrape-power'],
  'food-provider-discovery.yml': ['discovery'],
  'apify-instagram-daily.yml': ['scrape-apify-instagram'],
  'instagram-ai-agent.yml': ['scan-instagram-ai'],
  'firecrawl-gastro-key1.yml': ['gastro'],
  'vienna-merchant-discovery.yml': ['discover'],
  'firecrawl-food-key2.yml': ['food'],
  [KEY3]: ['review-saved', 'consumables'],
  'firecrawl-instagram-key4.yml': ['gastro'],
  'firecrawl-instagram-key5.yml': ['instagram-gastro'],
  'firecrawl-daily-sync.yml': ['scrape-and-prepare'],
};
function timestamp(value) {
  if (typeof value !== 'string') return NaN;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return NaN;
  const iso = new Date(parsed).toISOString();
  return value === iso || value === iso.replace('.000Z', 'Z') ? parsed : NaN;
}
function canCheckAdmission(run, workflow, now, admission) {
  const updated = timestamp(run.updated_at);
  return Number.isSafeInteger(run.id) && run.id > 0 && run.run_attempt === 1
    && (!admission || BigInt(run.id) > BigInt(admission.runId))
    && run.status === 'completed' && ['success', 'failure'].includes(run.conclusion)
    && ['schedule', 'workflow_dispatch'].includes(run.event) && run.head_branch === 'main'
    && run.path === `.github/workflows/${workflow}` && /^[a-f0-9]{40}$/.test(run.head_sha)
    && updated >= timestamp(run.run_started_at) && updated <= +now;
}
// The manual Key 3 replay reads encrypted results without starting a
// provider search. Recognize it only from the complete GitHub job record.
// Names alone (including display_title) never exempt a Key 3 run.
const SAVED_REVIEW_STEPS = [
  [1, 'Set up job'], [2, 'Run actions/checkout@v4'], [3, 'Run actions/setup-node@v4'],
  [4, 'Run npm ci'], [5, 'Test offline recovery and encrypted storage'],
  [6, 'Recheck only previously saved raw results'], [11, 'Post Run actions/setup-node@v4'],
  [12, 'Post Run actions/checkout@v4'], [13, 'Complete job'],
];
function savedReviewOnly(run, jobs) {
  if (run.workflow_id !== 236403355 || run.display_title !== 'Firecrawl Key 3 - Consumables'
    || run.event !== 'workflow_dispatch' || run.conclusion !== 'success') return false;
  const review = jobs.find(job => job.name === 'review-saved');
  return review?.conclusion === 'success' && review.steps.length === SAVED_REVIEW_STEPS.length
    && SAVED_REVIEW_STEPS.every(([number, name], i) => {
      const step = review.steps[i];
      return step?.number === number && step.name === name && step.status === 'completed' && step.conclusion === 'success';
    }) && ['source-admission', 'consumables'].every(name =>
      jobs.some(job => job.name === name && job.conclusion === 'skipped' && job.steps.length === 0));
}

async function provenNoSourceWork(run, workflow, read) {
  const expected = SOURCE_JOBS[workflow];
  if (!expected) return false;
  const payload = await read(`/actions/runs/${run.id}/attempts/1/jobs?per_page=10`);
  const jobs = payload?.jobs;
  if (!Array.isArray(jobs) || payload.total_count !== jobs.length || jobs.length !== expected.length + 1
    || !jobs.every(job => Number.isSafeInteger(job?.id) && job.id > 0 && job.run_id === run.id
      && job.run_attempt === 1 && job.status === 'completed' && job.head_sha === run.head_sha
      && job.head_branch === run.head_branch && Array.isArray(job.steps))
    || new Set(jobs.map(job => job.id)).size !== jobs.length) return false;
  const gate = jobs.find(job => job.name === 'source-admission');
  if (workflow === KEY3 && gate?.conclusion === 'skipped') return savedReviewOnly(run, jobs);
  if (!gate || gate.conclusion !== run.conclusion) return false;
  const audit = ['apify-discovery.yml', 'food-provider-discovery.yml'].includes(workflow);
  const expectedSteps = ['Set up job', ...(audit ? [`Run echo 'allowed=true' >> "$GITHUB_OUTPUT"`] : []),
    'Run actions/checkout@v4', 'Run actions/setup-node@v4', 'Run node scripts/claim-scheduled-source.mjs',
    'Post Run actions/setup-node@v4', 'Post Run actions/checkout@v4', 'Complete job'];
  return gate.steps.length === expectedSteps.length
    && gate.steps.every((step, i) => step?.name === expectedSteps[i] && step.status === 'completed')
    && (!audit || gate.steps[1].conclusion === 'skipped')
    && gate.steps[audit ? 4 : 3].conclusion === run.conclusion
    && expected.every(name => jobs.some(job => job.name === name && job.conclusion === 'skipped' && job.steps.length === 0));
}
async function sourceRuns(payload, now, { lane, read, admission, slot = Infinity, excludeRunId = '', deniedRuns }) {
  if (!Array.isArray(payload?.workflow_runs)) throw new Error('Invalid source recovery run history');
  if (payload.workflow_runs.some(run => !run || typeof run.status !== 'string' || !run.status)) throw new Error('Invalid source recovery run status');
  const others = payload.workflow_runs.filter(run => {
    const id = String(run.id);
    if (id === excludeRunId || (Object.hasOwn(deniedRuns, id) && !(run.run_attempt > 1))) return false;
    // A later job waiting for this same workflow concurrency group has not
    // started source work and must not prevent the head job from being admitted.
    return !(excludeRunId && ['queued', 'pending'].includes(run.status) && /^[1-9]\d{0,19}$/.test(id) && BigInt(id) > BigInt(excludeRunId));
  });
  const active = others.some(run => run.status !== 'completed');
  const scans = lane.workflow === KEY3 ? others : others.filter(run => !['TikTok browser candidate import', 'Apify 2 credential audit', 'Food provider credential audit'].includes(run.display_title)
    && ['schedule', 'workflow_dispatch', 'push'].includes(run.event));
  const times = scans.map(run => {
    const created = timestamp(run.created_at);
    const started = run.run_started_at == null && !(run.run_attempt > 1) ? created : timestamp(run.run_started_at);
    if (![created, started].every(at => Number.isFinite(at) && at <= +now) || started < created) throw new Error('Invalid source recovery run timestamp');
    return { run, at: Math.max(created, started) };
  });
  // A missing denial receipt can otherwise restart a 12/24h clock. Only
  // inspect attempts that would actually block this slot. A real, active,
  // ambiguous or rerun attempt retains the full original protection.
  const newest = Math.max(0, ...times.map(row => row.at));
  const blocks = at => at >= slot || +now - at < lane.interval * 60_000;
  const recent = times.filter(row => blocks(row.at));
  if (active || !recent.length || recent.length > 2
    || recent.some(({ run }) => !canCheckAdmission(run, lane.workflow, now, admission))) return { active, newest };
  for (const { run } of recent) {
    if (!await provenNoSourceWork(run, lane.workflow, read)) return { active, newest };
  }
  return { active, newest: Math.max(0, ...times.filter(row => !blocks(row.at)).map(row => row.at)) };
}
async function sourceAdmission(env, workflow, now) {
  const previous = await env.REFERRAL_KV.get(PREFIX + 'admission:' + workflow, 'json');
  if (previous != null && (!/^[1-9]\d{0,19}$/.test(previous.runId || '') || !Number.isFinite(timestamp(previous.claimedAt))
    || timestamp(previous.claimedAt) > +now)) throw new Error('Invalid saved source admission');
  return previous;
}
async function sourceDeniedRuns(env, workflow, now) {
  const rows = await env.REFERRAL_KV.get(PREFIX + 'denied:' + workflow, 'json');
  if (rows == null) return {};
  if (typeof rows !== 'object' || Array.isArray(rows) || Object.entries(rows).some(([id, at]) => !/^[1-9]\d{0,19}$/.test(id) || !Number.isFinite(timestamp(at)) || timestamp(at) > +now)) throw new Error('Invalid denied source receipts');
  return Object.fromEntries(Object.entries(rows).filter(([,at]) => +now - timestamp(at) < 31 * 86400_000).sort((a,b) => timestamp(b[1]) - timestamp(a[1])).slice(0,100));
}
function sourceClient(env, fetchImpl, deadline = Infinity) {
  const token = env.GITHUB_WORKFLOW_TOKEN || env.GITHUB_TOKEN;
  if (!token || !env.REFERRAL_KV) throw new Error('Source recovery credentials/storage missing');
  const base = `https://api.github.com/repos/${encodeURIComponent(env.GITHUB_OWNER || 'ataalla24-ux')}/${encodeURIComponent(env.GITHUB_REPO || 'deal-finder')}`;
  const headers = { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json',
    'user-agent': 'freefinder-scheduled-source-recovery', 'x-github-api-version': '2022-11-28' };
  const read = async path => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('Source admission deadline');
    const response = await fetchImpl(base + path, { headers, signal: AbortSignal.timeout(Math.min(10000, remaining)) });
    if (!response.ok) throw new Error(`Source recovery GitHub read failed (${response.status})`);
    return response.json();
  };
  return { base, headers, read };
}

// Every source workflow holds its existing branch-independent concurrency group
// while claiming and running. KV readback is not a distributed CAS or lease.
// A lost response consumes the admission; no provider step may then proceed.
export async function claimScheduledSourceRun(env, { workflow, runId } = {}, { fetchImpl = fetch, now = new Date(), onPhase = () => {} } = {}) {
  const lane = SOURCE_RECOVERY_LANES.find(row => row.workflow === workflow);
  if (!lane || typeof runId !== 'string' || !/^[1-9]\d{0,19}$/.test(runId) || !Number.isFinite(+now)) throw new Error('Invalid source run claim');
  // Keep the entire sequence within the caller's timeout, with room for
  // storage and readback. A timed-out POST is never retried.
  const deadline = Date.now() + 25000;
  const { read } = sourceClient(env, fetchImpl, deadline);
  const key = PREFIX + 'admission:' + workflow;
  onPhase('storage-read');
  const deniedRuns = await sourceDeniedRuns(env, workflow, now);
  const previous = await sourceAdmission(env, workflow, now);
  const deny = async reason => {
    // A rejected workflow never reaches a provider step. Preserve that proof so
    // its GitHub creation timestamp cannot continually postpone a real scan.
    const rows = Object.fromEntries([[runId, now.toISOString()], ...Object.entries(deniedRuns).filter(([id]) => id !== runId)].slice(0,100));
    try {
      await env.REFERRAL_KV.put(PREFIX + 'denied:' + workflow, JSON.stringify(rows));
    } catch {
      // This negative receipt is only a cache. The completed GitHub jobs
      // must independently prove a skip before the next admission.
      return { allowed: false, reason, receiptStored: false };
    }
    return { allowed: false, reason };
  };
  if (previous && BigInt(runId) <= BigInt(previous.runId)) return { allowed: false, reason: 'run-already-consumed' };
  if (Object.hasOwn(deniedRuns, runId)) return { allowed: false, reason: 'run-already-withheld' };
  if (previous && +now - timestamp(previous.claimedAt) < lane.interval * 60_000) return deny('source-cadence');
  onPhase('github-check');
  if (lane.enabled && (await read(`/actions/variables/${lane.enabled[0]}`)).value !== lane.enabled[1]) return deny('source-paused');
  if ((await read(`/actions/workflows/${workflow}`)).state !== 'active') return deny('workflow-disabled');
  // All branches matter: old diagnostic branches may predate the admission job.
  const payload = await read(`/actions/workflows/${workflow}/runs?per_page=100`);
  const current = payload?.workflow_runs?.find(run => String(run?.id) === runId && ['in_progress', 'queued', 'pending', 'waiting'].includes(run.status));
  if (!current) throw new Error('Requesting source run not observed');
  if (current.run_attempt > 1) return { allowed: false, reason: 'run-already-attempted' };
  // TikTok has no rolling interval. The cron and watchdog still share one
  // automatic scan per UTC slot. Only a distinct manual main run can go again.
  const manualTikTok = workflow === 'tiktok-deals.yml' && current.event === 'workflow_dispatch'
    && current.head_branch === 'main' && current.path === '.github/workflows/tiktok-deals.yml'
    && current.run_attempt === 1 && current.display_title === 'TikTok manual deal scan';
  const slot = lane.interval === 0 && !manualTikTok ? latestSourceSlot(lane, now, 0) : Infinity;
  if (previous && timestamp(previous.claimedAt) >= slot) return deny('source-cadence');
  const history = await sourceRuns(payload, now, { lane, read, admission: previous, slot, excludeRunId: runId, deniedRuns });
  if (history.active) return deny('another-source-run-active');
  if (history.newest >= slot || +now - history.newest < lane.interval * 60_000) return deny('recent-source-attempt');
  if (Date.now() >= deadline) throw new Error('Source admission deadline');
  const record = { runId, claimedAt: now.toISOString() };
  onPhase('claim-write');
  await env.REFERRAL_KV.put(key, JSON.stringify(record));
  onPhase('claim-readback');
  const saved = await env.REFERRAL_KV.get(key, 'json');
  if (saved?.runId !== runId || saved?.claimedAt !== record.claimedAt) throw new Error('Source admission readback failed');
  return { allowed: true, reason: 'source-run-admitted', workflow, runId };
}
export function latestSourceSlot(lane, now, graceMs = GRACE_MS) {
  const cutoff = +now - graceMs;
  const day = new Date(cutoff); day.setUTCHours(0, 0, 0, 0);
  return Math.max(...[0, -1].flatMap(offset => lane.hours.map(hour => +day + offset * 86400_000 + (hour * 60 + lane.minute) * 60_000)).filter(at => at <= cutoff));
}

// The watchdog already persists its ordered results after each tick. Reuse
// the last complete sweep fragment for rotation only, never for admission.
// If health is stale or malformed, use the independent legacy cursor.
function nextSourceIndex(report, now) {
  const age = +now - timestamp(report?.checkedAt);
  if (!(age > 0 && age <= 20 * 60_000) || !Array.isArray(report.results)) return null;
  const rows = report.results.slice(report.results.findLastIndex(row => row?.workflow === 'deal-moderation.yml') + 1);
  if (rows.length === report.results.length || ![1, 4].includes(rows.length)) return null;
  const size = SOURCE_RECOVERY_LANES.length;
  const first = SOURCE_RECOVERY_LANES.findIndex(lane => lane.workflow === rows[0]?.workflow);
  if (first < 0 || !rows.every((row, i) => row?.workflow === SOURCE_RECOVERY_LANES[(first + i) % size].workflow
    && typeof row.action === 'string' && row.action)) return null;
  return (first + rows.length) % size;
}

// Every dispatch path is serialized in the existing workflow concurrency group.
// KV intent/readback is conservative recovery bookkeeping, not distributed CAS.
export async function recoverScheduledSources(env, { fetchImpl = fetch, now = new Date(), maxChecks = 4 } = {}) {
  const ref = env.GITHUB_REF || 'main';
  const { base, headers, read: githubRead } = sourceClient(env, fetchImpl);
  // Admission evidence shares the original ten GETs per tick. The cursor
  // rotates across all thirteen lanes, including when reads are exhausted.
  const count = Math.min(4, Math.max(1, maxChecks));
  let remaining = Math.min(10, count * 2 + 3);
  const read = path => {
    if (remaining <= 0) throw new Error('Source recovery read limit');
    remaining--;
    return githubRead(path);
  };
  let start = nextSourceIndex(await env.REFERRAL_KV.get('watchdog:discovery:health', 'json'), now);
  if (start === null) {
    const cursor = await env.REFERRAL_KV.get(PREFIX + 'cursor', 'json');
    start = Number.isInteger(cursor?.next) && cursor.next >= 0 && cursor.next < SOURCE_RECOVERY_LANES.length ? cursor.next : 0;
    await env.REFERRAL_KV.put(PREFIX + 'cursor', JSON.stringify({ next: (start + count) % SOURCE_RECOVERY_LANES.length }));
  }
  const results = []; let dispatched = 0;
  for (let offset = 0; offset < count; offset++) {
    const lane = SOURCE_RECOVERY_LANES[(start + offset) % SOURCE_RECOVERY_LANES.length];
    const { workflow } = lane;
    try {
      const slot = latestSourceSlot(lane, now);
      const key = PREFIX + workflow;
      const previous = await env.REFERRAL_KV.get(key, 'json');
      if (previous != null && (!Number.isFinite(timestamp(previous.requestedAt)) || !Number.isFinite(timestamp(previous.slotAt))
        || timestamp(previous.requestedAt) > +now || timestamp(previous.slotAt) > +now)) {
        throw new Error('Invalid saved source recovery intent');
      }
      if (previous && (timestamp(previous.slotAt) >= slot || +now - timestamp(previous.requestedAt) < lane.interval * 60_000)) {
        results.push({ workflow, action: 'cooldown' }); continue;
      }
      // A dispatch can precede the durable claim by seconds or minutes.
      // An early retry here would burn an entire slot on a known denial.
      const admission = await sourceAdmission(env, workflow, now);
      if (admission && ((lane.interval === 0 && timestamp(admission.claimedAt) >= slot)
        || +now - timestamp(admission.claimedAt) < lane.interval * 60_000)) {
        results.push({ workflow, action: 'recent' }); continue;
      }
      if (lane.enabled) {
        const setting = await read(`/actions/variables/${lane.enabled[0]}`);
        if (setting.value !== lane.enabled[1]) { results.push({ workflow, action: 'paused' }); continue; }
      }
      const metadata = await read(`/actions/workflows/${workflow}`);
      if (metadata.state !== 'active') { results.push({ workflow, action: 'disabled' }); continue; }
      const history = await sourceRuns(await read(`/actions/workflows/${workflow}/runs?per_page=100`), now,
        { lane, read, admission, slot, deniedRuns: await sourceDeniedRuns(env, workflow, now) });
      if (history.active) {
        results.push({ workflow, action: 'already-running' }); continue;
      }
      // Any real attempt consumes the slot, including failed attempts. Do not
      // blindly repeat ambiguous/paid provider work after a failed workflow.
      const newest = history.newest;
      if (newest >= slot || +now - newest < lane.interval * 60_000) {
        results.push({ workflow, action: 'recent' }); continue;
      }
      if (dispatched >= 2) { results.push({ workflow, action: 'dispatch-limit' }); continue; }
      const intent = { requestedAt: now.toISOString(), slotAt: new Date(slot).toISOString(), status: 'requesting' };
      await env.REFERRAL_KV.put(key, JSON.stringify(intent));
      const saved = await env.REFERRAL_KV.get(key, 'json');
      if (saved?.requestedAt !== intent.requestedAt || saved?.slotAt !== intent.slotAt) throw new Error('Source recovery intent readback failed');
      // Count ambiguous network acceptance against the per-tick allowance too.
      dispatched++;
      const response = await fetchImpl(`${base}/actions/workflows/${workflow}/dispatches`, {
        method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ ref, ...(lane.inputs ? { inputs: lane.inputs } : {}) }), signal: AbortSignal.timeout(10000),
      });
      if (response.status !== 204) throw new Error(`Source recovery dispatch failed (${response.status})`);
      // The confirmed intent already protects this slot. Record the outcome in
      // the watchdog report without a second same-key write after dispatch.
      results.push({ workflow, action: 'requested', slotAt: intent.slotAt });
    } catch (error) {
      results.push({ workflow, action: 'failed', error: String(error.message).slice(0, 180) });
    }
  }
  return results;
}
