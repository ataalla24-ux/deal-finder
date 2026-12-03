// Recover the newest missed slot only. The original workflow retains its own
// provider, source, login, credit and approval guards; no provider is called here.
export const SOURCE_RECOVERY_LANES = [
  { workflow: 'tiktok-deals.yml', hours: [5, 17], minute: 15, interval: 720, inputs: { text_only: 'true' } },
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
function timestamp(value) {
  if (typeof value !== 'string') return NaN;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return NaN;
  const iso = new Date(parsed).toISOString();
  return value === iso || value === iso.replace('.000Z', 'Z') ? parsed : NaN;
}
function sourceRuns(payload, now, excludeRunId = '', deniedRuns = {}) {
  if (!Array.isArray(payload?.workflow_runs)) throw new Error('Invalid source recovery run history');
  if (payload.workflow_runs.some(run => !run || typeof run.status !== 'string' || !run.status)) throw new Error('Invalid source recovery run status');
  const others = payload.workflow_runs.filter(run => {
    const id = String(run.id);
    if (id === excludeRunId || Object.hasOwn(deniedRuns, id)) return false;
    // A later job waiting for this same workflow concurrency group has not
    // started source work and must not prevent the head job from being admitted.
    return !(excludeRunId && ['queued', 'pending'].includes(run.status) && /^[1-9]\d{0,19}$/.test(id) && BigInt(id) > BigInt(excludeRunId));
  });
  const active = others.some(run => run.status !== 'completed');
  const scans = others.filter(run => !['TikTok browser candidate import', 'Apify 2 credential audit', 'Food provider credential audit'].includes(run.display_title)
    && ['schedule', 'workflow_dispatch', 'push'].includes(run.event));
  const times = scans.map(run => {
    const created = timestamp(run.created_at);
    const started = run.run_started_at == null && !(run.run_attempt > 1) ? created : timestamp(run.run_started_at);
    if (![created, started].every(at => Number.isFinite(at) && at <= +now) || started < created) throw new Error('Invalid source recovery run timestamp');
    return Math.max(created, started);
  });
  return { active, newest: Math.max(0, ...times) };
}
async function sourceDeniedRuns(env, workflow, now) {
  const rows = await env.REFERRAL_KV.get(PREFIX + 'denied:' + workflow, 'json');
  if (rows == null) return {};
  if (typeof rows !== 'object' || Array.isArray(rows) || Object.entries(rows).some(([id, at]) => !/^[1-9]\d{0,19}$/.test(id) || !Number.isFinite(timestamp(at)) || timestamp(at) > +now)) throw new Error('Invalid denied source receipts');
  return Object.fromEntries(Object.entries(rows).filter(([,at]) => +now - timestamp(at) < 31 * 86400_000).sort((a,b) => timestamp(b[1]) - timestamp(a[1])).slice(0,100));
}
function sourceClient(env, fetchImpl) {
  const token = env.GITHUB_WORKFLOW_TOKEN || env.GITHUB_TOKEN;
  if (!token || !env.REFERRAL_KV) throw new Error('Source recovery credentials/storage missing');
  const base = `https://api.github.com/repos/${encodeURIComponent(env.GITHUB_OWNER || 'ataalla24-ux')}/${encodeURIComponent(env.GITHUB_REPO || 'deal-finder')}`;
  const headers = { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json',
    'user-agent': 'freefinder-scheduled-source-recovery', 'x-github-api-version': '2022-11-28' };
  const read = async path => {
    const response = await fetchImpl(base + path, { headers, signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`Source recovery GitHub read failed (${response.status})`);
    return response.json();
  };
  return { base, headers, read };
}

// Every source workflow holds its existing branch-independent concurrency group
// while claiming and running. KV readback is not a distributed CAS or lease.
// A lost response consumes the admission; no provider step may then proceed.
export async function claimScheduledSourceRun(env, { workflow, runId } = {}, { fetchImpl = fetch, now = new Date() } = {}) {
  const lane = SOURCE_RECOVERY_LANES.find(row => row.workflow === workflow);
  if (!lane || typeof runId !== 'string' || !/^[1-9]\d{0,19}$/.test(runId) || !Number.isFinite(+now)) throw new Error('Invalid source run claim');
  const { read } = sourceClient(env, fetchImpl);
  const key = PREFIX + 'admission:' + workflow;
  const deniedRuns = await sourceDeniedRuns(env, workflow, now);
  const previous = await env.REFERRAL_KV.get(key, 'json');
  const deny = async reason => {
    // A rejected workflow never reaches a provider step. Preserve that proof so
    // its GitHub creation timestamp cannot continually postpone a real scan.
    const rows = Object.fromEntries([[runId, now.toISOString()], ...Object.entries(deniedRuns).filter(([id]) => id !== runId)].slice(0,100));
    await env.REFERRAL_KV.put(PREFIX + 'denied:' + workflow, JSON.stringify(rows));
    return { allowed: false, reason };
  };
  if (previous != null) {
    if (!/^[1-9]\d{0,19}$/.test(previous.runId || '') || !Number.isFinite(timestamp(previous.claimedAt)) || timestamp(previous.claimedAt) > +now) throw new Error('Invalid saved source admission');
    if (BigInt(runId) <= BigInt(previous.runId)) return { allowed: false, reason: 'run-already-consumed' };
    if (+now - timestamp(previous.claimedAt) < lane.interval * 60_000) return deny('source-cadence');
  }
  if (Object.hasOwn(deniedRuns, runId)) return { allowed: false, reason: 'run-already-withheld' };
  if (lane.enabled && (await read(`/actions/variables/${lane.enabled[0]}`)).value !== lane.enabled[1]) return deny('source-paused');
  if ((await read(`/actions/workflows/${workflow}`)).state !== 'active') return deny('workflow-disabled');
  // All branches matter: old diagnostic branches may predate the admission job.
  const payload = await read(`/actions/workflows/${workflow}/runs?per_page=100`);
  if (!payload?.workflow_runs?.some(run => String(run?.id) === runId && ['in_progress', 'queued', 'pending', 'waiting'].includes(run.status))) throw new Error('Requesting source run not observed');
  const history = sourceRuns(payload, now, runId, deniedRuns);
  if (history.active) return deny('another-source-run-active');
  if (+now - history.newest < lane.interval * 60_000) return deny('recent-source-attempt');
  const record = { runId, claimedAt: now.toISOString() };
  await env.REFERRAL_KV.put(key, JSON.stringify(record));
  const saved = await env.REFERRAL_KV.get(key, 'json');
  if (saved?.runId !== runId || saved?.claimedAt !== record.claimedAt) throw new Error('Source admission readback failed');
  return { allowed: true, reason: 'source-run-admitted', workflow, runId };
}
export function latestSourceSlot(lane, now) {
  const cutoff = +now - GRACE_MS;
  const day = new Date(cutoff); day.setUTCHours(0, 0, 0, 0);
  return Math.max(...[0, -1].flatMap(offset => lane.hours.map(hour => +day + offset * 86400_000 + (hour * 60 + lane.minute) * 60_000)).filter(at => at <= cutoff));
}

// Every dispatch path is serialized in the existing workflow concurrency group.
// KV intent/readback is conservative recovery bookkeeping, not distributed CAS.
export async function recoverScheduledSources(env, { fetchImpl = fetch, now = new Date(), maxChecks = 4 } = {}) {
  const ref = env.GITHUB_REF || 'main';
  const { base, headers, read } = sourceClient(env, fetchImpl);
  const cursor = await env.REFERRAL_KV.get(PREFIX + 'cursor', 'json');
  const start = Number.isInteger(cursor?.next) && cursor.next >= 0 && cursor.next < SOURCE_RECOVERY_LANES.length ? cursor.next : 0;
  const count = Math.min(4, Math.max(1, maxChecks));
  // Advance before network calls so a permanently failing source cannot starve
  // later sources. A full normal sweep takes at most four existing cron ticks.
  await env.REFERRAL_KV.put(PREFIX + 'cursor', JSON.stringify({ next: (start + count) % SOURCE_RECOVERY_LANES.length }));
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
      if (lane.enabled) {
        const setting = await read(`/actions/variables/${lane.enabled[0]}`);
        if (setting.value !== lane.enabled[1]) { results.push({ workflow, action: 'paused' }); continue; }
      }
      const metadata = await read(`/actions/workflows/${workflow}`);
      if (metadata.state !== 'active') { results.push({ workflow, action: 'disabled' }); continue; }
      const history = sourceRuns(await read(`/actions/workflows/${workflow}/runs?per_page=100`), now, '', await sourceDeniedRuns(env, workflow, now));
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
      await env.REFERRAL_KV.put(key, JSON.stringify({ ...intent, status: 'requested' }));
      results.push({ workflow, action: 'requested', slotAt: intent.slotAt });
    } catch (error) {
      results.push({ workflow, action: 'failed', error: String(error.message).slice(0, 180) });
    }
  }
  return results;
}
