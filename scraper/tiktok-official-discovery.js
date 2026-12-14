// TikTok for Business Discovery, documentation 1825119032526849 and
// 1825119056527362. Trend windows measure popularity, not post age.
const trendingPath = '/open_api/v1.3/discovery/trending_list/';
const videosPath = '/open_api/v1.3/discovery/video_list/';
const batchSize = 10;
const maxTags = 3 * batchSize;
const decimal = value => typeof value === 'string' && /^[1-9]\d{0,21}$/.test(value);
const fold = text => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

function list(data, dateRange) {
  const filters = data?.filter_info;
  if (!Array.isArray(data?.list)) throw Error('invalid-discovery-list');
  if (filters && ((filters.country_code !== undefined && filters.country_code !== 'AT')
    || (filters.date_range !== undefined && filters.date_range !== dateRange)
    || (filters.discovery_type !== undefined && filters.discovery_type !== 'HASHTAG'))) {
    throw Error('unexpected-discovery-filters');
  }
  return data.list;
}

// Discovery ranks regional trends, it does not offer a keyword search. Keep
// Vienna in the tag itself. Use our terms only to prioritize local trends.
function chooseTags(rows, keywords) {
  const terms = new Set(keywords.filter(term => typeof term === 'string').map(fold));
  const selected = new Map();
  for (const row of rows) {
    if (!decimal(row?.hashtag_id) || typeof row.hashtag_name !== 'string' || row.hashtag_name.length > 150
      || !Array.isArray(row.top_country_list) || !row.top_country_list.includes('AT')) continue;
    const name = fold(row.hashtag_name);
    if (!/(?:wien|vienna)/.test(name)
      || /wienerneustadt|wienerwald|viennavirginia|viennava$|vorteilsclub|freefinder/.test(name)) continue;
    const priority = terms.has(name) ? 3
      : /gratis|kostenlos|aktion|deal|rabatt|gutschein|free|angebot|neueröffnung|happyhour/.test(name) ? 2
        : /food|essen|restaurant|kaffee|cafe|café|eintritt|event|bubbletea/.test(name) ? 1 : 0;
    if (!selected.has(row.hashtag_id)) selected.set(row.hashtag_id, { name, priority });
  }
  return [...selected].sort((a, b) => b[1].priority - a[1].priority).slice(0, maxTags);
}

function videoReference(video) {
  // Keep the ID as a string throughout. Only a matching canonical video URL
  // can add an author handle. Never send tracking parameters to downstream.
  const link = typeof video?.share_url === 'string' && video.share_url.length <= 2048
    ? /^https:\/\/(?:(?:www|m)\.)?tiktok\.com\/@([\w.-]{2,40})\/video\/([1-9]\d{15,21})\/?(?:[?#].*)?$/.exec(video.share_url)
    : null;
  const id = video?.video_id ?? link?.[2];
  if (!decimal(id) || id.length < 16 || (link && id !== link[2])) return null;
  return link ? { id, url: 'https://www.tiktok.com/@' + link[1] + '/video/' + id } : { id };
}

export async function collectDiscovery({ call, now, keywords, advertiserId, includeDaily = false }) {
  if (!decimal(advertiserId) || !Array.isArray(keywords) || !(now instanceof Date) || !Number.isFinite(+now)) {
    throw Error('invalid-discovery-input');
  }
  // The weekly scan takes precedence. A daily trend lookup is only useful
  // with room for its own video lookup under the same four-call ceiling.
  const videos = new Map();
  let remaining = 4;
  for (const dateRange of ['7DAY', '1DAY']) {
    if (dateRange === '1DAY' && (includeDaily !== true || remaining < 2)) break;
    const query = { advertiser_id: advertiserId, discovery_type: 'HASHTAG', country_code: 'AT', date_range: dateRange };
    const trends = await call({ path: trendingPath, method: 'GET', query: { ...query, category_name: 'ALL' } });
    const tags = chooseTags(list(trends, dateRange), keywords).slice(0, dateRange === '1DAY' ? batchSize : maxTags);
    remaining--;
    for (let i = 0; i < tags.length && remaining > 0; i += batchSize) {
      remaining--;
      const batch = new Map(tags.slice(i, i + batchSize));
      const data = await call({ path: videosPath, method: 'GET',
        query: { ...query, hashtag_ids: JSON.stringify([...batch.keys()]) } });
      for (const group of list(data, dateRange)) {
        const tag = batch.get(group?.hashtag_id);
        if (!tag || (group.hashtag_name !== undefined
          && (typeof group.hashtag_name !== 'string' || fold(group.hashtag_name) !== tag.name))) continue;
        batch.delete(group.hashtag_id);
        if (!Array.isArray(group.top_video_list)) throw Error('invalid-discovery-videos');
        for (const video of group.top_video_list.slice(0, 20)) {
          const ref = videoReference(video);
          if (ref && !videos.get(ref.id)?.url) videos.set(ref.id, ref);
        }
      }
    }
  }
  return [...videos.values()];
}
