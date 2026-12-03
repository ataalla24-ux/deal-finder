import { runDealRemovalRecovery } from './deal-removal-recovery.js';
import { recoverScheduledSources } from './scheduled-source-recovery.js';

// Independent of GitHub's best-effort cron; never bypasses the collector's
// shared quota, source validation, manual approval or an explicit pause.
function verifiedRunTime(value, now) {
  if (typeof value !== 'string') return 0;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || parsed > +now) return 0;
  const iso = new Date(parsed).toISOString();
  return value === iso || value === iso.replace('.000Z', 'Z') ? parsed : 0;
}

function fullApprovalRun(run) {
  return run.event === 'schedule' || run.event === 'workflow_dispatch'
    && run.display_title === 'Slack approval full scan';
}

export async function runDiscoveryWatchdog(env, { fetchImpl = fetch, now = new Date() } = {}) {
  if (env.META_DISCOVERY_WATCHDOG_ENABLED !== '1') return { status: 'disabled' };
  const token = env.GITHUB_WORKFLOW_TOKEN || env.GITHUB_TOKEN;
  if (!token || !env.REFERRAL_KV) throw new Error('Discovery watchdog credentials/storage missing');
  const owner = encodeURIComponent(env.GITHUB_OWNER || 'ataalla24-ux');
  const repo = encodeURIComponent(env.GITHUB_REPO || 'deal-finder');
  const ref = env.GITHUB_REF || 'main';
  const base = `https://api.github.com/repos/${owner}/${repo}`;
  const headers = { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json',
    'user-agent': 'freefinder-discovery-watchdog', 'x-github-api-version': '2022-11-28' };
  const read = async (path) => {
    const response = await fetchImpl(`${base}${path}`, { headers, signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`Watchdog GitHub read failed (${response.status})`);
    return response.json();
  };
  let discoveryEnabled = false, discoveryError = '';
  try { discoveryEnabled = (await read('/actions/variables/ENABLE_META_INSTAGRAM_DISCOVERY')).value === '1'; }
  catch (error) { discoveryError = String(error.message).slice(0, 200); }
  const results = [];
  const lanes = [
    { workflow: 'meta-instagram-deals.yml', intervalMinutes: 60, discovery: true },
    { workflow: 'daily-digest.yml', intervalMinutes: 30, discovery: true },
    { workflow: 'community-submissions.yml', intervalMinutes: 15, successfulFull: true,
      inputs: { watchdog_recovery: 'true' } },
    { workflow: 'approve-deals.yml', intervalMinutes: 15, successfulFull: true,
      inputs: { cached_review_only: 'true' } },
  ];
  for (const { workflow, intervalMinutes, discovery, successfulFull, inputs } of lanes) {
    if (discovery && (discoveryError || !discoveryEnabled)) {
      results.push({ workflow, action: discoveryError ? 'failed' : 'paused',
        ...(discoveryError ? { error: discoveryError } : {}) });
      continue;
    }
    try {
      const key = `watchdog:discovery:${workflow}`;
      const previous = await env.REFERRAL_KV.get(key, 'json') || {};
      const cooldown = successfulFull ? verifiedRunTime(previous.requestedAt, now) : Date.parse(previous.requestedAt || '');
      if (Number.isFinite(cooldown) && +now - cooldown < intervalMinutes * 60000) {
        results.push({ workflow, action: 'cooldown' }); continue;
      }
      const metadata = await read(`/actions/workflows/${workflow}`);
      if (metadata.state !== 'active') { results.push({ workflow, action: 'disabled' }); continue; }
      const payload = await read(`/actions/workflows/${workflow}/runs?branch=${encodeURIComponent(ref)}&per_page=${successfulFull ? 100 : 20}`);
      if (!Array.isArray(payload.workflow_runs)) throw new Error('Watchdog received invalid run history');
      const runs = payload.workflow_runs.filter(run => run && (!successfulFull || workflow !== 'approve-deals.yml' || fullApprovalRun(run)));
      if (runs.some((run) => run.status !== 'completed')) {
        results.push({ workflow, action: 'already-running' }); continue;
      }
      // The private intake follow-up checks no ordinary pending source lanes.
      // It still occupies the shared writer while active, but cannot postpone
      // the existing thirty-minute full dispatch fallback after completion.
      const freshnessRuns = workflow === 'daily-digest.yml'
        ? runs.filter(run => run.display_title !== 'Central community intake catch-up') : runs;
      // Targeted approvals and failed attempts cannot postpone a missed full
      // scan. Only a successful completion proves the new lanes were checked.
      const newest = Math.max(0, ...freshnessRuns.map((run) => successfulFull
        ? run.status === 'completed' && run.conclusion === 'success' ? verifiedRunTime(run.updated_at, now) : 0
        : Date.parse(run.created_at) || 0));
      if (+now - newest < intervalMinutes * 60000) {
        results.push({ workflow, action: 'recent' }); continue;
      }
      // Record intent first: a lost success response must not cause immediate
      // duplicate dispatch. A later interval can retry the ambiguous outcome.
      await env.REFERRAL_KV.put(key, JSON.stringify({ requestedAt: now.toISOString(), status: 'requesting' }));
      const response = await fetchImpl(`${base}/actions/workflows/${workflow}/dispatches`, {
        method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ ref, ...(inputs ? { inputs } : {}) }), signal: AbortSignal.timeout(10000),
      });
      if (response.status !== 204) throw new Error(`Watchdog GitHub dispatch failed (${response.status})`);
      await env.REFERRAL_KV.put(key, JSON.stringify({ requestedAt: now.toISOString(), status: 'requested' }));
      results.push({ workflow, action: 'requested' });
    } catch (error) {
      results.push({ workflow, action: 'failed', error: String(error.message).slice(0, 200) });
    }
  }
  // Exact saved owner removals survive failed GitHub jobs and publication delays.
  // Recovery is independent of discovery freshness and never invents a target.
  try {
    results.push({ workflow: 'deal-moderation.yml', ...(await runDealRemovalRecovery(env, { fetchImpl, now })) });
  } catch (error) {
    results.push({ workflow: 'deal-moderation.yml', action: 'failed', error: String(error.message).slice(0, 200) });
  }
  try {
    const removal = results.find(row => row.workflow === 'deal-moderation.yml');
    results.push(...await recoverScheduledSources(env, { fetchImpl, now,
      maxChecks: removal?.scanned > 0 ? 1 : 4 }));
  } catch (error) {
    results.push({ workflow: 'scheduled-sources', action: 'failed', error: String(error.message).slice(0, 200) });
  }
  // A paused discovery lane is explicit per workflow; independent intake and
  // approval recovery can still be healthy. Failures make the combined report degraded.
  const report = { checkedAt: now.toISOString(), status: results.some((row) => row.action === 'failed') ? 'degraded' : 'ok', results };
  await env.REFERRAL_KV.put('watchdog:discovery:health', JSON.stringify(report));
  return report;
}
