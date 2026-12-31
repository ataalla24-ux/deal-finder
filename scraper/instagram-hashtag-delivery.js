import { canonicalInstagramPostKey } from './deal-evidence-utils.js';
import { coverageDay } from './instagram-daily-coverage.js';
import { DAILY_VIENNA_START, DAILY_VIENNA_TAGS } from './instagram-daily-priorities.js';

// One confirmed card per Instagram post. The retained feedback is keyed by
// post, so this is a lower bound, never a count of API hits or caption tags.
function card(event, now) {
  const ts = event?.slackTs;
  if (typeof ts !== 'string' || !/^\d{10}\.\d{6}$/.test(ts) || ts === event.slackThreadTs) return;
  const time = Math.floor(Number(ts) * 1000);
  const close = value => Math.abs(Date.parse(value) - time) <= 300000;
  if (time > +now || !close(event.slackSentAt) || event.key !== event.postKey
      || typeof event.postKey !== 'string' || !event.postKey.startsWith('instagram:')
      || typeof event.url !== 'string' || canonicalInstagramPostKey(event.url) !== event.postKey) return;

  const receipt = event.graphHashtagReceipt;
  let collector, lane, tag;
  if (receipt) {
    if (!close(receipt.at) || !['standard', 'review'].includes(receipt.lane)
        || !['meta', 'combined'].includes(receipt.collector) || typeof receipt.tag !== 'string'
        || !/^[a-z0-9_äöüß]{1,80}$/.test(receipt.tag)) return;
    ({ collector, lane, tag } = receipt);
  } else {
    // Pre-rollout records contain the actual winning source on standard
    // cards only. Never guess from a later scan, a review or a caption.
    if (time >= DAILY_VIENNA_START || event.socialFoodReview) return;
    collector = event.originSource === 'Meta Instagram Hashtag API' ? 'meta'
      : event.originSource === 'Wien Deals Combined Graph' ? 'combined' : '';
    if (!collector) return;
    lane = 'standard';
    if (event.discoverySourceType === 'hashtag' && /^#[a-z0-9_äöüß]{1,80}$/i.test(event.discoverySourceName)) {
      tag = event.discoverySourceName.slice(1).toLowerCase();
    }
  }
  return { event, time, collector, lane, tag };
}

function counts() {
  return { delivered: 0, standard: 0, review: 0, meta: 0, combined: 0, firstOffers: 0,
    approved: 0, published: 0, food: 0, foodApproved: 0, foodPublished: 0 };
}
const row = () => ({ today: counts(), last30Days: counts(), sinceStart: counts(), history: counts() });
function add(count, { event, collector, lane }, first) {
  count.delivered++;
  count[collector]++;
  count[lane]++;
  if (first) count.firstOffers++;
  const approved = event.decision === 'approved';
  const published = event.publicationStatus === 'published';
  if (approved) count.approved++;
  if (published) count.published++;
  if (event.category === 'essen' || event.category === 'kaffee') {
    count.food++;
    if (approved) count.foodApproved++;
    if (published) count.foodPublished++;
  }
}

// Recompute from the existing dispatch snapshot. Re-runs and concurrent
// readers cannot increment the result. Output contains no post or Slack IDs.
export function hashtagDelivery(events, now) {
  if (!Array.isArray(events)) return { available: false };
  const day = coverageDay(now);
  const from = new Date(Date.parse(day) - 29 * 86400000).toISOString().slice(0, 10);
  const rows = new Map(DAILY_VIENNA_TAGS.map(tag => [tag, { tag, ...row() }]));
  const selected = row(), other = row(), unknown = row();
  const posts = new Set(), messages = new Set(), offers = new Set();
  const cards = events.map(e => card(e, now)).filter(Boolean)
    .sort((a, b) => a.time - b.time || a.event.slackTs.localeCompare(b.event.slackTs));
  for (const item of cards) {
    const { event, time, tag } = item;
    if (posts.has(event.postKey) || messages.has(event.slackTs)) continue;
    posts.add(event.postKey);
    messages.add(event.slackTs);
    const offer = event.offerKey || event.postKey;
    const first = !offers.has(offer);
    offers.add(offer);
    const sentDay = coverageDay(time);
    for (const bucket of rows.has(tag) ? [rows.get(tag), selected] : [tag ? other : unknown]) {
      add(bucket.history, item, first);
      if (sentDay === day) add(bucket.today, item, first);
      if (sentDay >= from) add(bucket.last30Days, item, first);
      if (time >= DAILY_VIENNA_START) add(bucket.sinceStart, item, first);
    }
  }
  return { available: true, day, from, since: new Date(DAILY_VIENNA_START).toISOString(),
    selected, other, unknown, rows: [...rows.values()] };
}
