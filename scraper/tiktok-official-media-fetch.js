// A direct media URL is a short-lived capability. Accept it only from an
// authorized TikTok response, and never expose the URL or transport errors.
import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIPv4 } from 'node:net';

const maxSize = 24 * 1024 * 1024;
const maxDuration = 20_000;
const day = 86_400_000;
const domains = ['tiktokcdn.com','tiktokcdn-us.com','tiktokcdn-eu.com','tiktokcdn.eu',
  'tiktokv.com','byteoversea.com','ibytedtos.com'];

export function isTikTokMediaUrl(value) {
  if (typeof value !== 'string' || value.length > 8192 || /[^\x21-\x7e]|[#\\]/.test(value)
      || !/^https:\/\/[a-z\d.-]+\//i.test(value)) return false;
  try {
    const {hostname,pathname} = new URL(value);
    return pathname !== '/' && hostname.length <= 253 &&
      hostname.split('.').every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) &&
      domains.some(domain => hostname.endsWith('.'+domain));
  } catch { return false; }
}

// Only pin global IPv4 addresses. Reject mixed public/private responses too.
// Passing a literal address to https.request cannot trigger a second DNS lookup.
const excluded = new BlockList();
for (const [base,bits] of [
  ['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],
  ['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.88.99.0',24],['192.168.0.0',16],
  ['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',4],['240.0.0.0',4],
  ['168.63.129.16',32],
]) excluded.addSubnet(base,bits);

function holdUntil(retry, received) {
  if (!Number.isFinite(received) || received + day > 8.64e15) return 'review';
  let until = received + day;
  if (retry !== undefined) {
    const value = typeof retry === 'string' ? retry.trim() : '';
    if (/^\d+$/.test(value)) {
      const ms = received + Number(value)*1000;
      if (!Number.isSafeInteger(ms) || ms > 8.64e15) return 'review';
      until = Math.max(until,ms);
    } else {
      const ms = Date.parse(value);
      if (!Number.isFinite(ms) || new Date(ms).toUTCString() !== value) return 'review';
      until = Math.max(until,ms);
    }
  }
  return new Date(until).toISOString();
}

// Require a complete MP4 container before handing it to the isolated decoder.
// This excludes e.g. challenge HTML, images with an ftyp header and playlists.
function mp4(bytes) {
  let pos = 0, movie = false, media = false;
  for (let n = 0; pos < bytes.length && n < 4096; n++) {
    if (pos+8 > bytes.length) return false;
    const size = bytes.readUInt32BE(pos) || bytes.length-pos;
    const type = bytes.toString('latin1',pos+4,pos+8);
    if (size < 8 || size > bytes.length-pos) return false;
    if (!n) {
      if (type !== 'ftyp' || size < 16 || size > 4096 || size%4 !== 0 ||
          !/^(?:isom|iso[2-9]|mp4[12]|avc[13]|dash|M4V )$/.test(bytes.toString('latin1',8,12))) return false;
    }
    if (type === 'moov' && size >= 16) movie = true;
    if (type === 'mdat' && size > 8) media = true;
    pos += size;
  }
  return pos === bytes.length && movie && media;
}

async function consume(response, limit, now) {
  const {headers, statusCode:httpStatus} = response;
  const redirect = httpStatus >= 300 && httpStatus < 400;
  const denied = [401,403,407,451].includes(httpStatus) || 'cf-mitigated' in headers ||
    'www-authenticate' in headers || (redirect && /login|captcha|challenge|verify/i.test(headers.location || ''));
  // Duplicate Retry-After headers are ambiguous even when Node coalesces them.
  const retry = (response.headersDistinct?.['retry-after']?.length > 1) ? '' : headers['retry-after'];
  if (httpStatus === 429 || retry !== undefined || denied) {
    return { status:denied ? 'access-denied' : 'rate-limited', httpStatus, holdUntil:holdUntil(retry,+now()) };
  }
  if (httpStatus !== 200) return {status:redirect ? 'redirect' : 'http-error',httpStatus};
  const mime = headers['content-type']?.split(';')[0].trim().toLowerCase();
  const length = headers['content-length'];
  if (!['video/mp4','application/mp4','application/octet-stream','binary/octet-stream'].includes(mime)
      || (headers['content-encoding'] && headers['content-encoding'] !== 'identity')
      || 'content-range' in headers || (length !== undefined && !/^\d+$/.test(length))) return {status:'invalid-media'};
  if (Number(length) > limit) return {status:'too-large'};
  let size = 0;
  const chunks = [];
  for await (const chunk of response) {
    size += chunk.length;
    if (size > limit) return {status:'too-large'};
    chunks.push(chunk);
  }
  if (!response.complete || (length !== undefined && Number(length) !== size)) return {status:'invalid-media'};
  const bytes = Buffer.concat(chunks,size);
  return mp4(bytes) ? {status:'ok',bytes} : {status:'invalid-media'};
}

export async function fetchTikTokMedia(value, {
  lookupImpl = lookup, requestImpl = request, clock = () => new Date(),
  timeoutMs = maxDuration, maxBytes = maxSize,
} = {}) {
  if (!isTikTokMediaUrl(value)) return {status:'invalid-url'};
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > maxDuration ||
      !Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > maxSize) return {status:'invalid-limit'};
  const {hostname,pathname,search} = new URL(value);
  let req, res, timer, closed = false;
  const timeout = new Promise(resolve => {
    timer = setTimeout(()=>resolve({status:'timeout'}),timeoutMs);
  });
  async function run() {
    const ips = await lookupImpl(hostname,{family:4,all:true});
    if (closed || !ips.length || ips.some(r=>r.family !== 4 || !isIPv4(r.address) || excluded.check(r.address)))
      return {status:'unsafe-address'};
    // TLS still authenticates the original host. No cookies, auth, proxy,
    // agent reuse, Range requests, redirect following or retry.
    res = await new Promise((resolve,reject) => {
      req = requestImpl({
        hostname:ips[0].address, family:4, port:443, servername:hostname,
        agent:false, rejectUnauthorized:true, minVersion:'TLSv1.2',
        method:'GET', path:pathname+search, maxHeaderSize:16*1024,
        headers:{Host:hostname,Accept:'video/mp4, application/octet-stream',
          'Accept-Encoding':'identity','User-Agent':'FreeFinder/1.0 (+https://freefinder.at)'},
      },resolve);
      req.once('error',reject);
      req.end();
    });
    return consume(res,maxBytes,clock);
  }
  try { return await Promise.race([timeout,run()]); }
  catch { return {status:'transport-error'}; }
  finally {
    closed = true;
    clearTimeout(timer);
    res?.destroy();
    req?.destroy();
  }
}
