// https://developers.tiktok.com/docs/en/tiktok-api-v2-video-list
// https://developers.tiktok.com/docs/en/tiktok-api-v2-video-object
// Only public videos belonging to the account that granted video.list.
const PAGE_SIZE = 20;
const MAX_PAGES = 3;
const WEEK = 7 * 86_400_000;
const share = /^https:\/\/(?:(?:www|m)\.)?tiktok\.com\/@([\w.-]{2,40})\/video\/([1-9]\d{15,21})\/?(?:[?#].*)?$/;

function publicVideo(video, start, end) {
  if (typeof video?.id !== 'string' || typeof video.share_url !== 'string' || video.share_url.length > 2048
    || typeof video.video_description !== 'string' || video.video_description.length > 1800
    || !video.video_description.trim() || !video.video_description.isWellFormed()) return;
  const match = share.exec(video.share_url);
  if (!match || match[2] !== video.id || match[1].includes('..') || match[1].endsWith('.')) return;
  const createTime = video.create_time;
  if (!Number.isSafeInteger(createTime) || createTime * 1000 < start || createTime * 1000 > end) return;
  // Only strip tracking and normalize the host. Never infer author, caption
  // or publication time from the title, an embed, or the video ID.
  return { id: video.id, url: 'https://www.tiktok.com/@' + match[1] + '/video/' + match[2],
    caption: video.video_description.trim(), createTime };
}

export async function collectDisplay({ call, now = new Date() }) {
  if (typeof call !== 'function' || !(now instanceof Date) || !Number.isFinite(+now)) {
    throw new TypeError('invalid-display-input');
  }
  const end = +now, start = end - WEEK;
  const hits = new Map();
  let cursor;
  for (let page = 0; page < MAX_PAGES; page++) {
    const data = await call({ path: '/v2/video/list/', method: 'POST',
      query: { fields: 'id,share_url,video_description,create_time' },
      body: { max_count: PAGE_SIZE, ...(cursor !== undefined && { cursor }) } });
    if (!Array.isArray(data?.videos)) throw Error('invalid-display-videos');
    for (const video of data.videos.slice(0, PAGE_SIZE)) {
      const hit = publicVideo(video, start, end);
      if (hit && !hits.has(hit.id)) hits.set(hit.id, hit);
    }
    // The cursor is UTC milliseconds and points to strictly older videos.
    if (data.has_more !== true || page + 1 === MAX_PAGES) break;
    if (!Number.isSafeInteger(data.cursor) || data.cursor <= 0) throw Error('invalid-display-cursor');
    if (data.cursor <= start || data.cursor >= (cursor ?? end + 1)) break;
    cursor = data.cursor;
  }
  return [...hits.values()];
}
