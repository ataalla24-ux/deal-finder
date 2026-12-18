import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const algorithm = 'aes-256-gcm';
const maxBytes = 4 * 1024 * 1024;
const video = /^https:\/\/www\.tiktok\.com\/@[\w.-]{2,40}\/video\/[1-9]\d{15,21}$/;
const object = value => value !== null && typeof value === 'object'
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const exact = (value, names) => object(value) && Object.keys(value).length === names.length
  && names.every(name => Object.hasOwn(value, name));
const invalid = () => { throw Error('invalid-tiktok-review'); };

function keyBytes(key) {
  if (typeof key !== 'string' || !/^[0-9a-f]{64}$/.test(key)) invalid();
  return Buffer.from(key, 'hex');
}

function context(at, paging) {
  if (typeof at !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(at)
      || new Date(at).toISOString() !== at.replace(/(\d\d:\d\d:\d\d)Z$/, '$1.000Z')) invalid();
  return Buffer.from(JSON.stringify(['freefinder-tiktok-api-review', 'ataalla24-ux/deal-finder',
    ...(paging ? [2, at, paging.batch, paging.count, paging.index] : [1, at])]));
}

function validate(payload, at) {
  if (!exact(payload, ['deals', 'queue']) || !Array.isArray(payload.deals) || payload.deals.length > 120
      || !Array.isArray(payload.queue) || payload.queue.length > 120) invalid();
  for (const deal of payload.deals) if (!object(deal) || !Object.keys(deal).length) invalid();
  for (const row of payload.queue) {
    if (!exact(row, ['url', 'observedAt']) || typeof row.url !== 'string' || !video.test(row.url)
        || !Number.isSafeInteger(row.observedAt) || row.observedAt < 0 || row.observedAt > Date.parse(at)) invalid();
  }
  return payload;
}

function decode(text, size) {
  if (typeof text !== 'string' || !text.length || text.length > 4 * Math.ceil(size / 3)) invalid();
  const bytes = Buffer.from(text, 'base64');
  if (!bytes.length || bytes.length > size || (size !== maxBytes && bytes.length !== size)
      || bytes.toString('base64') !== text) invalid();
  return bytes;
}

export function sealReview(payload, key, at) {
  return sealPage(payload, key, at);
}

function sealPage(payload, key, at, paging) {
  const secret = keyBytes(key);
  let clear;
  try {
    const aad = context(at, paging);
    clear = Buffer.from(JSON.stringify(validate(payload, at)));
    if (clear.length > maxBytes) invalid();
    // Reject rows that disappeared or became empty during JSON serialization.
    validate(JSON.parse(clear.toString('utf8')), at);
    const iv = randomBytes(12);
    const cipher = createCipheriv(algorithm, secret, iv, { authTagLength: 16 });
    cipher.setAAD(aad);
    const body = Buffer.concat([cipher.update(clear), cipher.final()]);
    return { version: 1, at, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'),
      body: body.toString('base64') };
  } catch { invalid(); }
  finally { secret.fill(0); clear?.fill(0); }
}

// The original bounded record remains readable, with its validation unchanged.
// Each page authenticates the exact batch, order, number of pages and time.
// A page can never be substituted for an older, single-page checkpoint.
export function sealReviewBatch(payload, key, at) {
  if (!exact(payload, ['deals','queue']) || !Array.isArray(payload.deals) || !Array.isArray(payload.queue)) invalid();
  const count = Math.ceil(Math.max(payload.deals.length, payload.queue.length) / 120);
  if (count <= 1) return sealReview(payload, key, at);
  const batch = randomBytes(16).toString('hex');
  const pages = Array.from({length:count}, (_, index) => sealPage({
    deals: payload.deals.slice(index * 120, (index + 1) * 120),
    queue: payload.queue.slice(index * 120, (index + 1) * 120),
  }, key, at, {batch, count, index}));
  return {version:2, at, batch, pages};
}

export function openReview(envelope, key, at) {
  if (envelope?.version !== 2) return openPage(envelope, key, at);
  if (!exact(envelope, ['version','at','batch','pages']) || envelope.at !== at
    || typeof envelope.batch !== 'string' || !/^[a-f0-9]{32}$/.test(envelope.batch)
    || !Array.isArray(envelope.pages) || envelope.pages.length < 2) invalid();
  const result = {deals:[], queue:[]};
  for (const [index, page] of envelope.pages.entries()) {
    if (!page) invalid();
    const payload = openPage(page, key, at, {batch: envelope.batch, count:envelope.pages.length, index});
    result.deals.push(...payload.deals);
    result.queue.push(...payload.queue);
  }
  return result;
}

function openPage(envelope, key, at, paging) {
  const secret = keyBytes(key);
  let clear;
  try {
    if (envelope === undefined) return { deals: [], queue: [] };
    if (!exact(envelope, ['version', 'at', 'iv', 'tag', 'body'])
        || envelope.version !== 1 || envelope.at !== at) invalid();
    const decipher = createDecipheriv(algorithm, secret, decode(envelope.iv, 12), { authTagLength: 16 });
    decipher.setAAD(context(at, paging));
    decipher.setAuthTag(decode(envelope.tag, 16));
    clear = decipher.update(decode(envelope.body, maxBytes));
    decipher.final();
    return validate(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(clear)), at);
  } catch { invalid(); }
  finally { secret.fill(0); clear?.fill(0); }
}
