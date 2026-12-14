// https://business-api.tiktok.com/portal/docs/get-top-1000-mentioned-posts/v1.3
// biz.brand.insights returns public posts explicitly mentioning the authorized
// account in their caption. There is no keyword or city filter on this route.
const path = '/open_api/v1.3/business/mention/video/list/';
const fields = JSON.stringify(['item_id', 'video_link', 'creator_handle_name', 'caption', 'create_time']);
const pageSize = 100;
const pages = 3;
const days = 7;

function mention(row, start, end) {
  const id = row?.item_id;
  if (typeof id !== 'string' || !/^[1-9]\d{15,21}$/.test(id)
    || (row.media_type !== undefined && row.media_type !== 'VIDEO')
    || (row.is_private !== undefined && row.is_private !== false)
    || (row.visibility !== undefined && row.visibility !== 'PUBLIC')
    || typeof row.caption !== 'string' || !row.caption.trim() || !row.caption.isWellFormed()) return;
  const createTime = typeof row.create_time === 'string' && /^\d{10}$/.test(row.create_time)
    ? Number(row.create_time) : row.create_time;
  if (!Number.isSafeInteger(createTime) || createTime * 1000 < start || createTime * 1000 > end) return;

  // The documented video_link may contain an empty handle (@/video/…).
  // Only bind a creator supplied for this post, never the mentioned account.
  const link = typeof row.video_link === 'string' && row.video_link.length <= 2048
    ? /^https:\/\/www\.tiktok\.com\/@([\w.-]{2,40})?\/video\/([1-9]\d{15,21})\/?(?:[?#].*)?$/.exec(row.video_link)
    : null;
  if (!link || link[2] !== id) return;
  const creator = row.creator_handle_name;
  if (creator != null && typeof creator !== 'string') return;
  const handle = creator?.replace(/^@/, '') || link[1];
  if (handle && (!/^[\w.-]{2,40}$/.test(handle) || handle.includes('..') || handle.endsWith('.')
    || (link[1] && link[1].toLowerCase() !== handle.toLowerCase()))) return;
  const url = handle ? 'https://www.tiktok.com/@' + handle + '/video/' + id : undefined;
  return { id, ...(url && { url }), caption: row.caption.trim(), createTime };
}

export async function collectBusiness({ kind, call, now, businessId }) {
  // The separate Display API covers the account's own public videos.
  if (kind !== 'mentions') throw Error('unsupported-business-kind');
  if (typeof call !== 'function' || !(now instanceof Date) || !Number.isFinite(+now)
    || typeof businessId !== 'string' || !/^[\w.-]{1,256}$/.test(businessId)) {
    throw Error('invalid-business-input');
  }
  const end = +now, start = end - days * 86_400_000;
  const hits = new Map();
  let cursor = 0;
  for (let page = 0; page < pages; page++) {
    const data = await call({ path, method: 'GET', query: {
      business_id: businessId, fields, sort_field: 'CREATE_TIME', sort_type: 'DESC',
      number_of_days: String(days), max_count: String(pageSize), ...(cursor && { cursor: String(cursor) }),
    } });
    if (!Array.isArray(data?.videos) || typeof data.has_more !== 'boolean') throw Error('invalid-mentions-page');
    for (const row of data.videos.slice(0, pageSize)) {
      const hit = mention(row, start, end);
      if (hit && !hits.get(hit.id)?.url) hits.set(hit.id, hit);
    }
    if (!data.has_more || page + 1 === pages) break;
    if (!Number.isSafeInteger(data.cursor) || data.cursor <= cursor || data.cursor >= 1000) {
      throw Error('invalid-mentions-cursor');
    }
    cursor = data.cursor;
  }
  return [...hits.values()];
}
