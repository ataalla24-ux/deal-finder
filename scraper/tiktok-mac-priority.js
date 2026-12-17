import { createHash } from 'node:crypto';

// A single optional read from the same private repository, after slot admission.
// Never send new URLs to the browser. Hints can only influence queries in the
// existing rotation and break ties between local offers actually seen on screen.
const indexFile = 'source-state/social-tavily-index.json';
const maxBytes = 128 * 1024;
const ageLimit = 48 * 3600000;
const validHandle = text => typeof text === 'string' && /^[a-z0-9._]{2,24}$/.test(text)
  && /[a-z]/.test(text) && !text.includes('..') && !text.endsWith('.')
  && !/freefinder|vorteilsclub/.test(text.replace(/[._]/g, ''));
const time = iso => typeof iso === 'string' && Number.isFinite(Date.parse(iso))
  && new Date(iso).toISOString() === iso ? Date.parse(iso) : NaN;
const creators = new Set(['derputtler','djmosaken','_lilxjojo_','foodiewien']);

function unpack(file) {
  if (file?.path !== indexFile || file.type !== 'file' || file.encoding !== 'base64'
    || !Number.isSafeInteger(file.size) || file.size < 2 || file.size > maxBytes
    || typeof file.content !== 'string' || file.content.length > maxBytes * 1.5) return;
  const encoded = file.content.replace(/\n/g, '');
  const raw = Buffer.from(encoded, 'base64');
  if (raw.length !== file.size || raw.toString('base64') !== encoded ||
    createHash('sha1').update('blob ' + raw.length + '\0').update(raw).digest('hex') !== file.sha) return;
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
}

export function readMacPriority(api, repo, now) {
  try {
    const index = unpack(api('repos/' + repo + '/contents/' + indexFile + '?ref=main'));
    const updated = time(index?.updatedAt);
    if (index?.version !== 1 || !(updated <= +now && +now - updated < ageLimit)) return;
    const { focusHandles, creatorHandles, pendingIndexedTikTokLinks: rows } = index;
    const names = new Set();
    const authors = new Set();
    const urls = new Set();
    const seen = time(index.linksUpdatedAt);
    if (!(seen <= updated && +now - seen < ageLimit)) return;
    if (Array.isArray(focusHandles) && focusHandles.length <= 64 && focusHandles.every(validHandle)
      && Array.isArray(creatorHandles) && creatorHandles.length <= creators.size
      && creatorHandles.every(n => creators.has(n) && focusHandles.includes(n))) {
      for (const n of creatorHandles) authors.add(n);
      for (const n of focusHandles) if (!creators.has(n) || authors.has(n)) names.add(n);
    }
    if (Array.isArray(rows) && rows.length <= 256) {
      // The first observation is an age limit on the hint only. A matching
      // preview must still be recent and the original post checked as usual.
      const ids = new Map();
      for (const row of rows) {
        const first = time(row?.firstSeenAt);
        if (!(first <= seen && +now-first < ageLimit) || !Array.isArray(row.sources)
          || row.sources.length !== 1 || row.sources[0] !== 'tavily' || typeof row.url !== 'string') continue;
        const m = /^https:\/\/www\.tiktok\.com\/@([a-z0-9._]{2,24})\/video\/([1-9]\d{15,21})$/.exec(row.url);
        if (!m || m[0] !== row.url || !validHandle(m[1])) continue;
        ids.set(m[2], ids.has(m[2]) ? null : row.url);
      }
      for (const url of ids.values()) if (url) urls.add(url);
    }
    if (names.size || urls.size) return { names, authors, urls };
  } catch {
    // Includes timeout, unavailable scope or invalid object. No second read.
  }
}

export function focusPreviewTerms(terms, priority, now) {
  if (!priority || terms.length !== 48) return terms;
  const local = new Intl.DateTimeFormat('sv-SE', {
    timeZone:'Europe/Vienna', year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', hourCycle:'h23',
  }).formatToParts(now);
  const fields = Object.fromEntries(local.map(({type, value}) => [type, value]));
  const turn = 2 * Math.floor(Date.UTC(+fields.year, +fields.month-1, +fields.day) / 86400000)
    + Number(+fields.hour >= 18);
  const result = [...terms];
  const bloggers = [...priority.authors];
  const merchants = [...priority.names].filter(n => !priority.authors.has(n));
  if (bloggers.length) result[7] = 'wien ' + bloggers[turn % bloggers.length] + ' gratis';
  if (merchants.length) result[11] = 'wien ' + merchants[turn % merchants.length] + ' aktion';
  return result;
}
