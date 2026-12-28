const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function retryDelay(error, now, transportRetryAfter) {
  const message = String(error?.message || '');
  const status = Number(error?.statusCode || error?.status || error?.response?.status);
  if ([401, 402, 403].includes(status) || /insufficient credits|credit balance|out of credits|payment required/i.test(message)) return null;
  if (status !== 429 && !/rate limit|too many requests/i.test(message)) return null;

  const headers = error?.response?.headers || error?.headers;
  const retryAfter = headers?.get?.('retry-after') ?? headers?.['retry-after'] ?? headers?.['Retry-After'] ?? transportRetryAfter;
  if (retryAfter !== undefined && retryAfter !== null) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000 + 1000;
    const date = Date.parse(retryAfter);
    if (Number.isFinite(date)) return Math.max(0, date - now) + 1000;
  }
  const seconds = message.match(/retry after\s+(\d+(?:\.\d+)?)\s*s/i)?.[1];
  return seconds ? Number(seconds) * 1000 + 1000 : 61000;
}

// One queue per API client keeps searches below the observed 10 requests/minute
// limit. A single bounded retry handles limits shared with another running job.
export function createFirecrawlSearch(client, {
  intervalMs = 6500,
  maxRetryWaitMs = 65000,
  now = Date.now,
  sleep = delay,
  onRetry = (ms) => console.log(`Firecrawl Search: rate limited, retrying once in ${Math.ceil(ms / 1000)}s`),
} = {}) {
  // The installed SDK discards response headers when converting Axios
  // errors. Keep just Retry-After for the current serialized search.
  let retryAfter;
  const observe = response => {
    if (response?.status === 429 && /\/search(?:\?|$)/.test(response.config?.url || '')) {
      const headers = response.headers;
      retryAfter = headers?.get?.('retry-after') ?? headers?.['retry-after'] ?? headers?.['Retry-After'];
    }
  };
  client.http?.instance?.interceptors?.response?.use(
    response => { observe(response); return response; },
    error => { observe(error?.response); throw error; },
  );
  let nextRequestAt = 0;
  let pausedUntil = 0;
  let tail = Promise.resolve();
  return (query, params) => {
    const run = async () => {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        if (now() < pausedUntil) {
          throw Object.assign(new Error('Firecrawl Search rate limit – Warteschlange pausiert'), {
            statusCode: 429, retryAt: pausedUntil,
          });
        }
        const wait = Math.max(0, nextRequestAt - now());
        if (wait) await sleep(wait);
        nextRequestAt = now() + intervalMs;
        try {
          retryAfter = undefined;
          const response = await client.search(query, params);
          if (response?.success === false || response?.error) {
            throw Object.assign(new Error(String(response.error || 'Firecrawl Search fehlgeschlagen')), {
              statusCode: response.statusCode || response.status, headers: response.headers,
            });
          }
          return response;
        } catch (error) {
          const waitMs = retryDelay(error, now(), retryAfter);
          if (waitMs === null) throw error;
          // Even a final 429 applies to every queued request on this client.
          nextRequestAt = Math.max(nextRequestAt, now() + waitMs);
          if (waitMs > maxRetryWaitMs) pausedUntil = nextRequestAt;
          if (attempt > 0 || waitMs > maxRetryWaitMs) {
            throw Object.assign(new Error(error.message, { cause: error }), {
              statusCode: 429, retryAt: nextRequestAt,
            });
          }
          onRetry(waitMs);
        }
      }
    };
    const result = tail.then(run);
    tail = result.catch(() => {});
    return result;
  };
}
