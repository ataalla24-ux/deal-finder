import { retryAfterAt } from './source-http-policy.js';

const OPEN = 'https://open.tiktokapis.com';
const BUSINESS = 'https://business-api.tiktok.com';
const PUBLIC = 'https://www.tiktok.com';
const routes = {
  token: [OPEN, 'POST', ['/v2/oauth/token/'], 1],
  display: [OPEN, 'POST', ['/v2/video/list/'], 3],
  commercial: [OPEN, 'POST', ['/v2/research/adlib/commercial_content/query/'], 4],
  ads: [OPEN, 'POST', ['/v2/research/adlib/ad/query/'], 4],
  discovery: [BUSINESS, 'GET', ['/open_api/v1.3/discovery/trending_list/', '/open_api/v1.3/discovery/video_list/'], 4],
  mentions: [BUSINESS, 'GET', ['/open_api/v1.3/business/mention/video/list/'], 3],
  embed: [PUBLIC, 'GET', ['/oembed'], 8],
};
export const groups = { display: 'display', token: 'library', commercial: 'library', ads: 'library',
  mentions: 'organic', discovery: 'discovery', embed: 'embed' };

export class TikTokApiError extends Error {
  constructor(reason) { super(reason); this.reason = reason; }
}
const fail = reason => { throw new TikTokApiError(reason); };
const object = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));

async function parseReply(response) {
  const max = 2 * 1024 * 1024;
  if (!response.body || Number(response.headers.get('content-length')) > max) fail('invalid-reply');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > max) fail('reply-too-large');
    chunks.push(chunk);
  }
  try {
    // TikTok also returns bare i64 IDs. Recover the exact digits on Node 22.
    return JSON.parse(Buffer.concat(chunks).toString('utf8'), (key, value, ctx) => {
      if (typeof value !== 'number' || Number.isSafeInteger(value) || !Number.isInteger(value)) return value;
      if (!/^\d{16,22}$/.test(ctx?.source || '')) throw Error();
      return ctx.source;
    });
  } catch { fail('invalid-reply'); }
}

export function officialClient({ fetchImpl = fetch, clock = () => new Date(), holds, requests }) {
  const stopped = new Set();
  function hold(kind, reason, retry) {
    const group = groups[kind];
    const received = clock();
    // A malformed explicit instruction stays pending for manual review.
    const parsed = retry !== null ? retryAfterAt(retry, received) : '';
    const text = retry?.trim();
    const invalid = retry !== null && !(/^\d+$/.test(text)
      ? Number.isSafeInteger(Number(text)) && +received + Number(text) * 1000 <= 8640000000000000
      : Number.isFinite(Date.parse(text)) && new Date(text).toUTCString() === text);
    const until = Math.max(+received + 86400000, Date.parse(parsed) || 0);
    const extend = key => {
      if (invalid || (holds[key] && !Number.isFinite(Date.parse(holds[key])))) holds[key] = 'review';
      else if (!holds[key] || Date.parse(holds[key]) < until) holds[key] = new Date(until).toISOString();
    };
    extend(group);
    if (reason === 'rate-limited') {
      // No more calls on this API host, including other credential types.
      for (const [other, route] of Object.entries(routes)) {
        if (route[0] !== routes[kind][0]) continue;
        extend(groups[other]);
      }
    }
    fail(reason);
  }
  const paused = kind => {
    const key = groups[kind], at = holds[key];
    return stopped.has(key) || (at !== undefined && !(Date.parse(at) <= +clock()));
  };
  const publicCount = () => (requests.embed || 0) + (requests.robots || 0) + (requests.original || 0);
  function bind(kind, token) {
    if (!Object.hasOwn(routes, kind)) fail('invalid-route');
    const [host, verb, paths, limit] = routes[kind];
    return async function call({ path, method, query = {}, body }) {
      if (paused(kind)) fail('paused');
      if (!paths.includes(path) || method !== verb || (method === 'GET' && body !== undefined)) fail('invalid-route');
      if ((kind === 'embed' ? publicCount() : requests[kind] || 0) >= limit) fail('request-budget');
      const url = new URL(path, host);
      for (const [k,v] of Object.entries(query)) {
        if (!/^[a-z_]{1,48}$/.test(k) || /token|secret|password/.test(k)
            || typeof v !== 'string' || v.length > 2000) fail('invalid-query');
        url.searchParams.set(k, v);
      }
      const headers = { Accept: 'application/json' };
      let payload;
      if (kind === 'token') {
        headers['Content-Type'] = 'application/x-www-form-urlencoded';
        payload = new URLSearchParams(body).toString();
      } else if (kind !== 'embed') {
        if (typeof token !== 'string' || !token.trim() || /[\s\x00-\x1f]/.test(token)) fail('invalid-token');
        if (host === BUSINESS) headers['Access-Token'] = token;
        else headers.Authorization = 'Bearer ' + token;
        if (verb === 'POST') {
          headers['Content-Type'] = 'application/json';
          payload = JSON.stringify(body);
        }
      }
      requests[kind] = (requests[kind] || 0) + 1;
      try {
        const response = await fetchImpl(url, { method, headers, body: payload, redirect: 'manual',
          credentials: 'omit', signal: AbortSignal.timeout(12000) });
        const retry = response.headers.get('retry-after');
        if (response.status === 429 || retry !== null) hold(kind, 'rate-limited', retry);
        if ([401,403].includes(response.status)) hold(kind, 'access-denied', null);
        if (kind === 'embed' && [404,410].includes(response.status)) return null;
        if (!response.ok || response.status !== 200 || response.redirected) {
          // A library error halts the shared group. Preserve only a numeric
          // status and a fixed stage, never response bodies or search IDs.
          const error = new TikTokApiError('http-error');
          if (groups[kind] === 'library' && Number.isInteger(response.status)
              && response.status >= 100 && response.status <= 599) {
            error.library = { httpStatus: response.status, request: requests[kind],
              stage: kind === 'token' ? 'authorization' : body?.search_id ? 'continuation' : 'query' };
            // Still stop the entire API group. Only an ordinary Ads 500 can
            // leave a previously completed Commercial Content batch usable.
            if (kind === 'ads' && response.status === 500 && !response.redirected
                && (!response.url || response.url === url.href)
                && !['location','cf-mitigated','www-authenticate','proxy-authenticate'].some(k => response.headers.has(k))) {
              error.library.isolated = true;
            }
          }
          throw error;
        }
        const result = await parseReply(response);
        if (!object(result)) fail('invalid-reply');
        if (kind === 'embed') return result;
        const code = host === BUSINESS ? result.code : typeof result.error === 'string' ? result.error : result.error?.code;
        if (['rate_limit_exceeded', 'rate_limited', 'too_many_requests', '40100', '40102', '40103', '429'].includes(String(code))) {
          hold(kind, 'rate-limited', null);
        }
        if (kind === 'token') {
          if (result.error || typeof result.access_token !== 'string' || !result.access_token.trim()) fail('token-failed');
          return result.access_token;
        }
        if (host === BUSINESS ? code !== 0 : code !== 'ok') fail('api-error');
        if (!object(result.data)) fail('invalid-reply');
        return result.data;
      } catch (error) {
        stopped.add(groups[kind]);
        if (error instanceof TikTokApiError) throw error;
        fail('transport-error');
      }
    };
  }
  // The HTML reader shares the public host's stop state and the eight
  // request ceiling with oEmbed, including the robots policy request.
  const stopPublic = () => hold('embed','access-denied',null);
  async function publicDocument(target, userAgent, waitForPolicyRetry) {
    if (paused('embed')) fail('paused');
    const robots = target === PUBLIC + '/robots.txt';
    if (!robots && (typeof target !== 'string' || !/^https:\/\/www\.tiktok\.com\/@[\w.-]{2,40}\/video\/[1-9]\d{15,21}$/.test(target)))
      fail('invalid-route');
    if (publicCount() >= routes.embed[3] || (robots && requests.robots)) fail('request-budget');
    const kind = robots ? 'robots' : 'original';
    const mime = robots ? 'text/plain' : 'text/html';
    const max = robots ? 512*1024 : 2*1024*1024;
    const read = () => {
      if (paused('embed')) fail('paused');
      if (publicCount() >= routes.embed[3]) fail('request-budget');
      requests[kind] = (requests[kind] || 0) + 1;
      return fetchImpl(new URL(target), { method:'GET', redirect:'manual', credentials:'omit',
        headers:{Accept:mime,'User-Agent':userAgent}, signal:AbortSignal.timeout(12000) });
    };
    try {
      let response = await read();
      // One delayed retry of the policy GET on a temporary outage only.
      // It replaces one possible original, never increases the shared ceiling.
      if (robots && response.status === 503 && typeof waitForPolicyRetry === 'function'
          && !response.redirected && (!response.url || response.url === target)
          && !['retry-after','location','cf-mitigated','www-authenticate'].some(k=>response.headers.has(k))
          && !requests.embed && !requests.original && requests.robots === 1) {
        await response.body?.cancel();
        await waitForPolicyRetry(30000);
        response = await read();
      }
      const retry = response.headers.get('retry-after');
      if (response.status === 429 || retry !== null) hold('embed','rate-limited',retry);
      if ([401,403].includes(response.status)) stopPublic();
      if (response.status >= 300 && response.status < 400 &&
        /login|captcha|challenge|verify/i.test(response.headers.get('location') || '')) stopPublic();
      if ([404,410].includes(response.status)) return null;
      if (response.status !== 200 || response.redirected || (response.url && response.url !== target)) {
        const error = new TikTokApiError('http-error');
        // Only fixed classifications, never URLs, query strings, headers or bodies.
        if (Number.isInteger(response.status) && response.status >= 100 && response.status <= 599) {
          error.document = { kind, status:response.status };
          if (response.status >= 300 && response.status < 400) {
            const location = response.headers.get('location');
            error.document.redirect = 'other';
            try {
              if (location) {
                const next = new URL(location,target);
                if (next.origin === PUBLIC) {
                  error.document.redirect = next.pathname === new URL(target).pathname ? 'same-path' : 'same-site';
                } else if (next.protocol === 'https:' && next.hostname.endsWith('.tiktok.com')) {
                  error.document.redirect = 'tiktok-subdomain';
                }
              }
            } catch {}
          }
        }
        throw error;
      }
      if (!response.body || response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== mime) fail('invalid-reply');
      if (Number(response.headers.get('content-length')) > max) fail('reply-too-large');
      let length = 0;
      const chunks = [];
      for await (const chunk of response.body) {
        length += chunk.byteLength;
        if (length > max) fail('reply-too-large');
        chunks.push(chunk);
      }
      if (!length) fail('invalid-reply');
      return new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));
    } catch (e) {
      stopped.add('embed');
      if (e instanceof TikTokApiError) throw e;
      fail('transport-error');
    }
  }
  return {bind,paused,publicDocument,stopPublic};
}
