const TERMINAL_AGENT_STATUSES = new Set(['completed', 'failed', 'cancelled', 'canceled']);
const activeAgentJobs = new Set();
let signalHandlersInstalled = false;

function cleanText(value, maxLength = 500) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

function positiveNumber(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function positiveInteger(value, fallback) {
  return Math.floor(positiveNumber(value, fallback));
}

export function selectRotatingFirecrawlTargets(targets = [], count = targets.length, date = new Date()) {
  if (!Array.isArray(targets) || targets.length === 0) return [];
  const selectedCount = Math.min(targets.length, positiveInteger(count, targets.length));
  const timestamp = date instanceof Date ? date.getTime() : Date.parse(date);
  const dayNumber = Math.floor((Number.isFinite(timestamp) ? timestamp : Date.now()) / (24 * 60 * 60 * 1000));
  const start = (dayNumber * selectedCount) % targets.length;
  return Array.from({ length: selectedCount }, (_, index) => targets[(start + index) % targets.length]);
}

export function isFirecrawlRateOrCreditError(message) {
  const signal = cleanText(message).toLowerCase();
  return signal.includes('insufficient credit')
    || signal.includes('not enough credit')
    || signal.includes('credit limit')
    || signal.includes('quota exceeded')
    || signal.includes('rate limit');
}

function createAgentError(message, details = {}) {
  const error = new Error(cleanText(message) || 'Firecrawl Agent fehlgeschlagen');
  Object.assign(error, details);
  return error;
}

function observedCredits(result) {
  const value = result?.creditsUsed ?? result?.credits_used;
  if (!['string','number'].includes(typeof value) || !String(value).trim()) return null;
  return Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null;
}

// A running job reports only a lower bound. Keep that amount separate from
// whether a final charge is known. Public diagnostics never include a job ID.
export function accountAgentUsage(stat, result) {
  const previous = stat.creditsUsed ?? 0;
  if (stat.creditsFinal !== undefined && !result?.jobId) return 0;
  stat.creditsUsed = observedCredits(result);
  stat.creditsFinal = result?.creditsFinal ?? (stat.creditsUsed !== null);
  if (typeof result?.cancelled === 'boolean') stat.agentCancellationConfirmed = result.cancelled;
  return (stat.creditsUsed ?? 0) - previous;
}

async function within(operation, ms, error) {
  if (ms <= 0) throw error;
  let timer;
  try {
    return await Promise.race([
      new Promise((_, reject) => { timer = setTimeout(() => reject(error), ms); }),
      Promise.resolve().then(operation),
    ]);
  } finally { clearTimeout(timer); }
}

function cancelOnce(job) {
  job.cancel ??= within(() => job.client.cancelAgent(job.jobId), job.cancelTimeoutMs,
    new Error('Firecrawl cancel timed out')).then(value => value === true, () => false);
  return job.cancel;
}

// Reconcile only an authenticated ID from this collector's private store.
// An unknown result blocks the next agent start until cancellation succeeds.
export async function resolvePreviousAgent(client, jobId) {
  if (!/^[a-zA-Z0-9_-]{1,200}$/.test(jobId)) throw Error('Invalid Firecrawl job receipt');
  let status;
  try {
    status = await within(() => client.getAgentStatus(jobId), 4500, Error('Firecrawl reconciliation timed out'));
  } catch { /* try cancellation */ }
  if (TERMINAL_AGENT_STATUSES.has(cleanText(status?.status).toLowerCase())) return status;
  if (!await cancelOnce({ client, jobId, cancelTimeoutMs: 4500 })) {
    throw createAgentError('Firecrawl Agent – vorheriger Auftrag noch ungeklärt', {
      code: 'firecrawl-agent-unresolved', jobId, cancelled: false, creditsFinal: false,
    });
  }
}

function installSignalHandlers() {
  if (signalHandlersInstalled || typeof process === 'undefined' || typeof process.once !== 'function') return;
  signalHandlersInstalled = true;
  for (const [signal, exitCode] of [['SIGTERM', 143], ['SIGINT', 130]]) {
    process.once(signal, async () => {
      const forceExit = setTimeout(() => process.exit(exitCode), 5000);
      try {
        await Promise.allSettled([...activeAgentJobs].map(cancelOnce));
      } finally {
        clearTimeout(forceExit);
        process.exit(exitCode);
      }
    });
  }
}

export async function runBoundedFirecrawlAgent(client, payload, options = {}) {
  if (!client?.startAgent || !client?.getAgentStatus) {
    throw new TypeError('Firecrawl client must support startAgent() and getAgentStatus()');
  }

  const timeoutSeconds = positiveNumber(options.timeoutSeconds, 300);
  const pollIntervalSeconds = positiveNumber(options.pollIntervalSeconds, 2);
  const maxCredits = positiveInteger(options.maxCredits ?? payload?.maxCredits, 0);
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const sleep = typeof options.sleep === 'function'
    ? options.sleep
    : (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
  const request = {
    ...payload,
    ...(maxCredits > 0 ? { maxCredits } : {}),
  };

  const started = await client.startAgent(request);
  const jobId = cleanText(started?.id, 200);
  if (started?.success === false || !jobId) {
    throw createAgentError(started?.error || 'Firecrawl Agent konnte nicht gestartet werden', {
      code: 'firecrawl-agent-start-failed',
      status: 'failed',
    });
  }

  installSignalHandlers();
  const activeJob = { client, jobId, cancelTimeoutMs: positiveNumber(options.cancelTimeoutMs, 4500) };
  activeAgentJobs.add(activeJob);
  const deadline = now() + timeoutSeconds * 1000;
  const timeout = () => createAgentError(`Firecrawl Agent nach ${timeoutSeconds}s abgebrochen`, {
    code: 'firecrawl-agent-timeout',
  });
  let statusName = 'processing';
  let lastCredits = null;
  let resolved = false;
  let completion;
  try {
    options.onJob?.(jobId, { target: options.jobTarget });
    while (true) {
      const status = await within(() => client.getAgentStatus(jobId), deadline - now(), timeout());
      statusName = cleanText(status?.status, 40).toLowerCase() || 'unknown';
      resolved = TERMINAL_AGENT_STATUSES.has(statusName);
      const credits = observedCredits(status);
      lastCredits = credits ?? lastCredits;
      if (statusName === 'completed' && status?.success !== false) {
        completion = status;
        return { ...status, id: jobId, creditsUsed: lastCredits, creditsFinal: credits !== null };
      }
      if (TERMINAL_AGENT_STATUSES.has(statusName) || status?.success === false) {
        throw createAgentError(status?.error || `Firecrawl Agent status: ${statusName}`, {
          code: 'firecrawl-agent-failed', jobId, status: statusName,
          creditsUsed: lastCredits, creditsFinal: credits !== null && TERMINAL_AGENT_STATUSES.has(statusName),
        });
      }
      const remaining = deadline - now();
      if (remaining <= 0) throw timeout();
      await sleep(Math.min(pollIntervalSeconds * 1000, remaining));
    }
  } catch (error) {
    if (TERMINAL_AGENT_STATUSES.has(statusName)) throw error;
    const cancelled = await cancelOnce(activeJob);
    resolved = cancelled;
    if (error?.checkpointFailed) throw Object.assign(error, { jobId, cancelled });
    throw createAgentError(error?.message, {
      code: error?.code || 'firecrawl-agent-poll-failed', cause: error,
      jobId, status: statusName, cancelled, creditsUsed: lastCredits, creditsFinal: false,
    });
  } finally {
    activeAgentJobs.delete(activeJob);
    // The durable owner records all successful rows before forgetting the ID.
    // Failed, partial and cancelled results must never be treated as offers.
    if (resolved) options.onJob?.(null, { finished: jobId, completion });
  }
}
