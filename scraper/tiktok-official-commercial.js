// https://developers.tiktok.com/docs/en/commercial-content-api-query-ads
// https://developers.tiktok.com/docs/en/commercial-content-api-query-commercial-content
const MAX_CALLS = 4;
const DAY = 86_400_000;
const dateKey = ms => new Date(ms).toISOString().slice(0, 10).replaceAll('-', '');

function identifier(value) {
  // TikTok examples include opaque strings as well as i64s. A rounded
  // JavaScript number can point to an entirely different item.
  if (Number.isSafeInteger(value) || typeof value === 'bigint') return value > 0 ? String(value) : undefined;
  if (typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value) && !/^0+$/.test(value)) return value;
}

function publicLink(value, adId) {
  if (typeof value !== 'string' || value.length > 240) return;
  if (/^https:\/\/(?:(?:www|m)\.)?tiktok\.com\/@[a-zA-Z0-9._-]{2,40}\/(?:video|photo)\/[1-9]\d{15,21}\/?$/.test(value)) {
    return value;
  }
  const library = /^https:\/\/library\.tiktok\.com\/ads\/detail\/?\?ad_id=([1-9]\d{0,21})$/.exec(value);
  if (library && library[1] === adId) return value;
}

function text(value, limit) {
  if (typeof value === 'string' && value.trim() && value.length <= limit) return value.trim();
}

function readHit(row, ads, start, end) {
  const item = ads ? row?.ad : row;
  const id = identifier(item?.id);
  if (!id) return;
  const hit = { id };
  // Neither ad delivery dates nor a date alone establish a publication time.
  const timestamp = item.create_timestamp;
  if (!ads && ['number', 'string', 'bigint'].includes(typeof timestamp) && /^\d{10}$/.test(String(timestamp))) {
    const seconds = Number(timestamp);
    if (seconds * 1000 < start || seconds * 1000 >= end) return;
    hit.createTime = seconds;
  }
  const brands = Array.isArray(item.brand_names) ? item.brand_names : [];
  const advertiser = text(ads ? row.advertiser?.business_name : brands[0], 300);
  if (advertiser) hit.advertiser = advertiser;
  // Signed media URLs and covers are not shareable originals. The schemas
  // expose no caption field, so neither labels nor keywords become captions.
  const videos = Array.isArray(item.videos) ? item.videos : [item.video];
  for (const video of videos) {
    const url = publicLink(video?.url, ads ? id : undefined);
    if (url) { hit.url = url; break; }
  }
  return hit;
}

function adTerms(keywords) {
  const terms = new Map();
  for (const keyword of keywords) {
    const term = text(keyword, 50);
    if (term && !terms.has(term.toLowerCase())) terms.set(term.toLowerCase(), term);
    if (terms.size === MAX_CALLS) break;
  }
  return terms.size ? [...terms.values()] : ['Wien'];
}

export async function collectCommercial({ kind, call, now = new Date(), keywords = [], onMedia, focusHandles = [], focusStats = {} }) {
  if (!['ads', 'commercial'].includes(kind) || !(now instanceof Date) || !Number.isFinite(+now)
      || typeof call !== 'function' || !Array.isArray(keywords)) throw new TypeError('Invalid TikTok commercial query');
  const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const start = end - 7 * DAY;
  const range = { min: dateKey(start), max: dateKey(end - DAY) };
  const ads = kind === 'ads';
  const path = ads ? '/v2/research/adlib/ad/query/' : '/v2/research/adlib/commercial_content/query/';
  const fields = ads ? 'ad.id,ad.videos,advertiser.business_name' : 'id,create_timestamp,brand_names,videos';
  const mediaFields = ads ? fields + ',ad.first_shown_date,ad.last_shown_date,ad.status' : fields + ',creator';
  const filters = ads ? { country_code_list: ['AT'], ad_published_date_range: range }
    : { creator_country_code: 'AT', content_published_date_range: range };
  if (ads && onMedia) Object.assign(filters, { ad_type: 'VIDEO', ad_status: 'ACTIVE' });
  const max_count = ads ? 10 : 50;
  // Only Query Ads supports free text. For creator posts AT is a country
  // filter only; Vienna and offer eligibility still need original evidence.
  // Leave two slots available for pages of actual city matches. Short
  // compound searches previously used all four before following a cursor.
  const queue = (ads ? (onMedia ? ['Wien','Vienna'] : adTerms(keywords)) : [null]).map(term => ({
    body: { filters, max_count, ...(term ? { search_term: term, search_type: 'exact_phrase' } : {}) },
    cursors: new Set(),
  }));
  if (!ads && onMedia) {
    // Always retain a country-wide first page. Rotate local public business
    // names twice daily. The filters never become evidence of location.
    const names = [...new Set(focusHandles.filter(name => typeof name === 'string'
      && /^[a-z0-9._]{2,24}$/.test(name) && !name.includes('..') && !name.endsWith('.')))].slice(0,64);
    if (names.length) {
      const offset = (Math.floor(+now / (DAY/2)) * 20) % names.length;
      const rotated = [...names.slice(offset), ...names.slice(0,offset)].slice(0,20);
      for (let i=0; i<rotated.length; i+=10) {
        queue.push({ body: { filters: { ...filters, creator_usernames: rotated.slice(i,i+10) }, max_count },
          cursors: new Set() });
      }
    }
  }
  const results = new Map(), media = new Map();
  for (let count = 0; count < MAX_CALLS && queue.length; count++) {
    const { body, cursors } = queue.shift();
    const data = await call({ path, method: 'POST', query: { fields: onMedia ? mediaFields : fields }, body });
    const rows = ads ? data?.ads : data?.commercial_contents;
    if (body.filters.creator_usernames) {
      focusStats.calls = (focusStats.calls || 0) + 1;
      // The authenticated API can omit an empty result list. Only treat
      // an explicit terminal page as empty. A malformed optional page is
      // counted separately and cannot invalidate independent AT pages.
      if (rows == null && (data?.has_more === false || data?.has_more === 'false')) {
        focusStats.empty = (focusStats.empty || 0) + 1;
        continue;
      }
      if (!Array.isArray(rows)) {
        focusStats.invalid = (focusStats.invalid || 0) + 1;
        continue;
      }
      focusStats.rows = (focusStats.rows || 0) + Math.min(rows.length,max_count);
    }
    if (!Array.isArray(rows)) throw new Error('Invalid TikTok commercial response');
    for (const row of rows.slice(0, max_count)) {
      const hit = readHit(row, ads, start, end);
      if (onMedia && hit && !media.has(hit.id)) media.set(hit.id, {kind, hit, item:ads ? row.ad : row, searchTerm: ads ? body.search_term : undefined});
      if (hit && (!results.has(hit.id) || (hit.url && !results.get(hit.id).url))) results.set(hit.id, hit);
    }
    const cursor = data.search_id;
    if ((data.has_more === true || data.has_more === 'true') && typeof cursor === 'string'
        && cursor.trim() && cursor.length <= 4096 && !cursors.has(cursor)) {
      cursors.add(cursor);
      queue.push({ body: { ...body, search_id: cursor }, cursors });
    }
  }
  // The opt-in callback runs only after a successful lane. Direct CDN URLs
  // are temporary capabilities, never fields on normal API hits or reports.
  for (const entry of media.values()) onMedia(entry);
  return [...results.values()];
}
