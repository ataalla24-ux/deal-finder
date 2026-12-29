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
// GitHub counts historical workflows too. Keep one GET for the discovery
// flag and four for run histories, so at most four list pages fit. Construct
// the next path locally and never follow a Link header with the token.
async function workflowInventory(read) {
  const workflows = [], ids = new Set(), paths = new Set();
  const invalid = () => { throw Error('Incomplete watchdog workflow metadata'); };
  let total;
  for (let page = 1; page <= 4; page++) {
    const data = await read('/actions/workflows?per_page=100' + (page === 1 ? '' : '&page=' + page));
    if (page === 1) total = data?.total_count;
    if (!Number.isInteger(total) || total < 1 || total > 400 || data?.total_count !== total
      || !Array.isArray(data.workflows) || data.workflows.length !== Math.min(100, total - workflows.length))
      invalid();
    for (const row of data.workflows) {
      if (!row || typeof row.path !== 'string' || !row.path.trim()
        || typeof row.state !== 'string' || !row.state.trim()) invalid();
      // A repeated boundary record or a changed total can hide a disabled
      // workflow. Reject the entire multi-page read before admitting any job.
      if (total > 100) {
        if (!Number.isSafeInteger(row.id) || row.id <= 0 || ids.has(row.id) || paths.has(row.path)) invalid();
        ids.add(row.id);
        paths.add(row.path);
      }
      workflows.push(row);
    }
    if (workflows.length === total) return workflows;
  }
  invalid();
}
function successfulRunStart(run, now) {
  if (run.status !== 'completed' || run.conclusion !== 'success') return 0;
  const created = verifiedRunTime(run.created_at, now), completed = verifiedRunTime(run.updated_at, now);
  // Match source admission: an explicit start is authoritative; only an initial
  // attempt without that field may use creation time. Completion proves success
  // but must not add job duration to the configured fifteen-minute cadence.
  const started = run.run_started_at == null && !(run.run_attempt > 1)
    ? created : verifiedRunTime(run.run_started_at, now);
  if (!created || !started || !completed || started < created || completed < started)
    throw Error('Invalid successful workflow timestamps');
  return started;
}
function staleQueuedCandidate(run, runs, now) {
  const created = verifiedRunTime(run.created_at, now), updated = verifiedRunTime(run.updated_at, now);
  const started = run.run_started_at == null ? created : verifiedRunTime(run.run_started_at, now);
  if (run.status !== 'queued' || run.conclusion != null || run.run_attempt !== 1
    || !/^[1-9]\d{0,19}$/.test(String(run.id || '')) || !created || !updated
    || updated < created || started !== created || +now - updated < 24 * 3600000) return false;
  // An old queue label alone is insufficient. A newer successful run of the
  // same workflow must have actually started after the untouched queue record.
  return runs.some(other => /^[1-9]\d{0,19}$/.test(String(other.id || ''))
    && BigInt(other.id) > BigInt(run.id) && successfulRunStart(other, now) > updated);
}

export async function runDiscoveryWatchdog(env, { fetchImpl = fetch, now = new Date(), requestTimeoutMs = 20000, elapsedClock = () => Date.now() } = {}) {
  if (env.META_DISCOVERY_WATCHDOG_ENABLED !== '1') return { status: 'disabled' };
  if (!Number.isFinite(+now)) throw Error('Invalid watchdog clock');
  const startedClock = elapsedClock();
  const receiptNow = () => +now + Math.max(0, elapsedClock() - startedClock);
  const token = env.GITHUB_WORKFLOW_TOKEN || env.GITHUB_TOKEN;
  if (!token || !env.REFERRAL_KV) throw new Error('Discovery watchdog credentials/storage missing');
  const owner = encodeURIComponent(env.GITHUB_OWNER || 'ataalla24-ux');
  const repo = encodeURIComponent(env.GITHUB_REPO || 'deal-finder');
  const ref = env.GITHUB_REF || 'main';
  const base = `https://api.github.com/repos/${owner}/${repo}`;
  const headers = { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json',
    'user-agent': 'freefinder-discovery-watchdog', 'x-github-api-version': '2022-11-28' };
  const pauseKey = 'watchdog:discovery:github-pause';
  const savedPause = await env.REFERRAL_KV.get(pauseKey, 'json');
  const pauseTime = Date.parse(savedPause?.retryAt);
  const validSavedPause = typeof savedPause?.retryAt === 'string' && Number.isFinite(pauseTime)
    && [new Date(pauseTime).toISOString(), new Date(pauseTime).toISOString().replace('.000Z', 'Z')].includes(savedPause.retryAt);
  let providerPause = savedPause != null && (!validSavedPause || pauseTime > +now)
    ? { retryAt: validSavedPause ? savedPause.retryAt : null } : null;
  // A GitHub Retry-After also applies to the existing removal/source helpers.
  // No ambiguous POST is retried and no upstream pause is cleared here.
  const controlFetch = async (url, init) => {
    const github = new URL(url).origin === 'https://api.github.com';
    if (github && providerPause) throw Error('Watchdog GitHub provider pause');
    const response = await fetchImpl(url, init);
    if (!github) return response;
    const retryAfter = response.headers.get('retry-after');
    const exhausted = response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0';
    if (response.status === 429 || retryAfter !== null || exhausted) {
      const receivedAt = receiptNow();
      const retry = retryAfter === null ? 0 : /^\d+$/.test(retryAfter)
        ? receivedAt + Number(retryAfter) * 1000 : Date.parse(retryAfter);
      const resetHeader = response.headers.get('x-ratelimit-reset');
      const reset = !exhausted || resetHeader === null ? 0 : /^\d+$/.test(resetHeader) ? Number(resetHeader) * 1000 : NaN;
      const retryAt = Math.max(receivedAt + 15 * 60000, retry, reset);
      // Malformed or out-of-range provider instructions fail closed instead of
      // throwing before the pause can be saved and permitting more requests.
      providerPause = { retryAt: Number.isFinite(retryAt) && retryAt <= 8640000000000000
        ? new Date(retryAt).toISOString() : null, httpStatus: response.status };
      await env.REFERRAL_KV.put(pauseKey, JSON.stringify(providerPause));
      await response.body?.cancel();
      throw Error('Watchdog GitHub provider pause');
    }
    return response;
  };
  // Original primary-lane ceiling: one variable GET + four metadata/history
  // pairs (9 GETs), and at most one dispatch per lane (4 POSTs). List pages,
  // bounded timeout retries and no-job proofs share the same GET limit.
  let readRequests = 0, dispatchRequests = 0;
  const read = async (path, reserveReads = 0) => {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (readRequests >= 9 - reserveReads) throw Error('Watchdog read request limit');
      readRequests++;
      try {
        const timeout = Number.isFinite(requestTimeoutMs) ? Math.min(20000, Math.max(1, requestTimeoutMs)) : 20000;
        const response = await controlFetch(`${base}${path}`, { headers, signal: AbortSignal.timeout(timeout) });
        if (!response.ok) throw Error(`Watchdog GitHub read failed (${response.status})`);
        return await response.json();
      } catch (error) {
        if (attempt || providerPause || !['AbortError', 'TimeoutError'].includes(error?.name)) throw error;
      }
    }
  };
  let discoveryEnabled = false, discoveryError = '';
  try { discoveryEnabled = (await read('/actions/variables/ENABLE_META_INSTAGRAM_DISCOVERY')).value === '1'; }
  catch (error) { discoveryError = String(error.message).slice(0, 200); }
  let workflows, metadataError = '';
  try {
    workflows = await workflowInventory(read);
  } catch (error) { metadataError = String(error.message).slice(0, 200); }
  const results = [];
  // Give owner submissions and approvals the first existing request slots.
  // Unrelated discovery timeouts must not consume their recovery opportunity.
  const lanes = [
    { workflow: 'community-submissions.yml', intervalMinutes: 15, successfulFull: true,
      inputs: { watchdog_recovery: 'true' } },
    { workflow: 'approve-deals.yml', intervalMinutes: 15, successfulFull: true,
      inputs: { cached_review_only: 'true' } },
    { workflow: 'meta-instagram-deals.yml', intervalMinutes: 60, discovery: true },
    { workflow: 'daily-digest.yml', intervalMinutes: 30, discovery: true },
  ];
  for (const { workflow, intervalMinutes, discovery, successfulFull, inputs } of lanes) {
    if (discovery && (discoveryError || !discoveryEnabled)) {
      results.push({ workflow, action: discoveryError ? 'failed' : 'paused',
        ...(discoveryError ? { error: discoveryError } : {}) });
      continue;
    }
    try {
      const key = `watchdog:discovery:${workflow}`;
      const previous = await env.REFERRAL_KV.get(key, 'json');
      const cooldown = previous == null ? 0 : verifiedRunTime(previous.requestedAt, now);
      if (previous != null && !cooldown) throw Error('Invalid saved watchdog dispatch intent');
      if (cooldown && +now - cooldown < intervalMinutes * 60000) {
        results.push({ workflow, action: 'cooldown' }); continue;
      }
      if (metadataError) throw Error(metadataError);
      const matching = workflows.filter(row => row.path === `.github/workflows/${workflow}`);
      if (matching.length !== 1) throw Error('Ambiguous watchdog workflow metadata');
      if (matching[0].state !== 'active') { results.push({ workflow, action: 'disabled' }); continue; }
      const payload = await read(`/actions/workflows/${workflow}/runs?branch=${encodeURIComponent(ref)}&per_page=${successfulFull ? 100 : 20}`);
      if (!Array.isArray(payload.workflow_runs) || payload.workflow_runs.some(run => !run || typeof run.status !== 'string' || !run.status))
        throw Error('Watchdog received invalid run history');
      const allRuns = payload.workflow_runs;
      const runs = allRuns.filter(run => !successfulFull || workflow !== 'approve-deals.yml' || fullApprovalRun(run));
      const active = allRuns.filter(run => run.status !== 'completed');
      // A targeted approval is still a real active writer, even though its
      // completion cannot prove that the full approval queue was scanned.
      if (active.some(run => !successfulFull || !staleQueuedCandidate(run, allRuns, now))) {
        results.push({ workflow, action: 'already-running' }); continue;
      }
      const freshnessRuns = runs.filter(run => {
        // This exact dispatch label is emitted only by health_only, whose
        // workflow skips collection. Its completion cannot prove a deal scan.
        if (workflow === 'meta-instagram-deals.yml' && run.event === 'workflow_dispatch'
          && run.display_title === 'Meta Graph health audit') return false;
        return workflow !== 'daily-digest.yml'
          || !['Central community intake catch-up', 'Central community intake'].includes(run.display_title);
      });
      if (workflow === 'meta-instagram-deals.yml' && runs.length && !freshnessRuns.length
        && (!Number.isInteger(payload.total_count) || payload.total_count !== allRuns.length)) {
        // A page filled by diagnostics may hide a recent real scan. Do not
        // infer overdue provider work or add pagination requests to the budget.
        throw Error('Meta discovery history obscured by health audits');
      }
      const newest = Math.max(0, ...freshnessRuns.map(run => successfulFull
        ? successfulRunStart(run, now) : verifiedRunTime(run.created_at, now)));
      if (+now - newest < intervalMinutes * 60000) {
        results.push({ workflow, action: 'recent' }); continue;
      }
      const ignoredQueuedRunIds = [];
      for (const run of active) {
        // Even many old Community ghosts must leave one history read for the
        // following approval lane; otherwise defer without dispatching intake.
        const jobs = await read(`/actions/runs/${run.id}/jobs?filter=latest&per_page=1`, workflow === 'community-submissions.yml' ? 1 : 0);
        if (!Array.isArray(jobs?.jobs) || !Number.isInteger(jobs.total_count)) throw Error('Invalid queued workflow job proof');
        if (jobs.total_count !== 0 || jobs.jobs.length !== 0) break;
        ignoredQueuedRunIds.push(String(run.id));
      }
      if (ignoredQueuedRunIds.length !== active.length) {
        results.push({ workflow, action: 'already-running' }); continue;
      }
      if (dispatchRequests >= 4) throw Error('Watchdog dispatch request limit');
      // Record intent first: a lost response must not trigger an immediate
      // duplicate. Concurrent genuine jobs retain GitHub's existing writer lock;
      // the watchdog neither cancels runs nor grants provider/source admission.
      const requestedAt = new Date(receiptNow()).toISOString();
      await env.REFERRAL_KV.put(key, JSON.stringify({ requestedAt, status: 'requesting' }));
      const saved = await env.REFERRAL_KV.get(key, 'json');
      if (saved?.requestedAt !== requestedAt || saved.status !== 'requesting') throw Error('Watchdog dispatch intent readback failed');
      dispatchRequests++;
      const response = await controlFetch(`${base}/actions/workflows/${workflow}/dispatches`, {
        method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ ref, ...(inputs ? { inputs } : {}) }), signal: AbortSignal.timeout(20000),
      });
      if (response.status !== 204) throw Error(`Watchdog GitHub dispatch failed (${response.status})`);
      // The verified intent already owns the cooldown, even on a lost response.
      // Keep the 204 outcome in the shared report to conserve KV writes for claims.
      results.push({ workflow, action: 'requested', ...(ignoredQueuedRunIds.length ? { ignoredQueuedRunIds } : {}) });
    } catch (error) {
      results.push({ workflow, action: 'failed', error: String(error.message).slice(0, 200) });
    }
  }
  // Exact saved owner removals survive failed GitHub jobs and publication delays.
  // Recovery is independent of discovery freshness and never invents a target.
  try {
    results.push({ workflow: 'deal-moderation.yml', ...(await runDealRemovalRecovery(env, { fetchImpl: controlFetch, now })) });
  } catch (error) {
    results.push({ workflow: 'deal-moderation.yml', action: 'failed', error: String(error.message).slice(0, 200) });
  }
  try {
    const removal = results.find(row => row.workflow === 'deal-moderation.yml');
    results.push(...await recoverScheduledSources(env, { fetchImpl: controlFetch, now,
      maxChecks: removal?.scanned > 0 ? 1 : 4 }));
  } catch (error) {
    results.push({ workflow: 'scheduled-sources', action: 'failed', error: String(error.message).slice(0, 200) });
  }
  const report = { checkedAt: now.toISOString(), status: results.some(row => row.action === 'failed') ? 'degraded' : 'ok', results };
  await env.REFERRAL_KV.put('watchdog:discovery:health', JSON.stringify(report));
  return report;
}
