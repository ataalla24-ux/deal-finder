// Selection only. The caller has already checked source, age, moderation,
// retry deadlines and assets, and scored each eligible post exactly once.
const DAY = 86_400_000;
const idOf = entry => String(entry.item.id).trim();
const untried = entry => !entry.mediaLastAttemptAt && !entry.mediaRetry;

function expiring(age, maxAgeDays) {
  const horizon = maxAgeDays * DAY;
  // Last day of the usual seven-day window. For very short configurations
  // reserve at most the last quarter so a brand-new post is never urgent.
  return age >= 0 && age <= horizon && horizon - age <= Math.min(DAY, horizon / 4);
}

export function planMediaSelection({ ranked, now, maxPosts, reusableOcr, maxAgeDays = 7 }) {
  const limit = Number.isSafeInteger(maxPosts) && maxPosts > 0 ? maxPosts : 0;
  const explorationSlots = Math.floor(limit / 10);
  const prioritySlots = limit - explorationSlots;
  if (!limit) return { planned: [], standbyOrder: [], prioritySlots, oldest: [] };
  const seen = new Set();
  const rows = [];
  for (const entry of ranked) {
    const id = idOf(entry);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const reusable = Boolean(reusableOcr?.has(id));
    const age = +now - Date.parse(entry.item.timestamp);
    const waitingSince = Date.parse(entry.mediaLastAttemptAt || entry.mediaQueuedAt);
    rows.push({ entry, reusable, age, urgent: !reusable && untried(entry) && expiring(age, maxAgeDays),
      since: Number.isFinite(waitingSince) ? waitingSince : +now });
  }

  // With 48 places the first 40 ranks are unconditional. Up to four places
  // rescue never-attempted posts approaching the age cutoff. Count any such
  // posts already at the top and return unused places to normal ranking.
  // Four high-ranked posts with 23 hours left must not exclude every
  // first read expiring within two hours. Still keep the initial 40 ranks
  // and the independent oldest-waiting share when the configured cap is 48.
  const imminent = rows.filter(row => row.urgent && maxAgeDays * DAY - row.age <= DAY / 12)
    .sort((a,b) => b.age-a.age).slice(0,explorationSlots);
  const alreadyUrgent = rows.slice(0, prioritySlots).filter(row => row.urgent);
  const reserved = new Set([...imminent,...alreadyUrgent].slice(0,explorationSlots));
  const needed = explorationSlots - reserved.size;
  if (needed > 0) for (const row of rows.slice(prioritySlots)
    .filter(row => row.urgent && !reserved.has(row)).sort((a,b) => b.age-a.age).slice(0,needed)) reserved.add(row);
  const picked = reserved;
  for (const row of rows) {
    if (picked.size >= prioritySlots) break;
    picked.add(row);
  }
  // Keep the relative rank of the chosen posts, then the original independent
  // oldest-waiting exploration share. Stable ties follow the input ranking.
  const planned = rows.filter(row => picked.has(row)).map(row => row.entry);
  const oldest = rows.filter(row => !picked.has(row))
    .sort((a, b) => a.since - b.since).map(row => row.entry);
  const exploration = new Set(oldest.slice(0, explorationSlots));
  planned.push(...exploration);
  const standbyOrder = rows.filter(row => !picked.has(row) && !exploration.has(row.entry) && !row.reusable)
    .map(row => row.entry);
  return { planned, standbyOrder, prioritySlots, oldest };
}

// Only the existing idle-time OCR loop uses this order. It retains all
// deadline, asset, cache and provider checks, including the zero-work case.
export function orderExtraOcr(standby, now, maxAgeDays = 7) {
  const fresh = [], due = [], rest = [];
  for (const entry of standby) {
    const item = entry.item;
    const age = +now - Date.parse(item.timestamp);
    // Some official video rows carry only a thumbnail. Its one available
    // image can use a due OCR slot, never manufacture a video or drop assets.
    const single = !item.children?.data?.length && !item.children?.length;
    const thumbnailOnly = ['VIDEO','REELS'].includes(item.media_type) && (item.thumbnail_url||item.thumbnailUrl)
      && !item.media_url && !item.mediaUrl;
    if (single && untried(entry) && thumbnailOnly && expiring(age,maxAgeDays)) {
      due.push({entry,age});
      continue;
    }
    if (untried(entry) && item.media_type === 'IMAGE' && item.media_url && single) {
      if (expiring(age, maxAgeDays)) {
        due.push({ entry, age });
        continue;
      }
      if (age >= 0 && age <= Math.min(3, maxAgeDays) * DAY) {
        fresh.push(entry);
        continue;
      }
    }
    rest.push(entry);
  }
  due.sort((a, b) => b.age - a.age);
  const ordered = [];
  let i = 0, j = 0;
  while (i < fresh.length || j < due.length) {
    for (let k = 0; k < 3 && i < fresh.length; k++) ordered.push(fresh[i++]);
    if (j < due.length) ordered.push(due[j++].entry);
  }
  return ordered.concat(rest);
}

// A run can stop after any request. Interleave deadlines and old work within
// EACH packet, rather than adding an oldest-first tail to a whole-day plan.
// The score ordering is already stable. Source round-robin within each
// lane prevents a large restaurant feed from monopolising its neighbours.
// A provider's advisory URL timestamp influences only the order of local
// processing. Never use it to establish the age or validity of an offer,
// initiate another fetch, or declare an original expired or examined.
function originalDeadline(entry, now) {
  const {item}=entry;
  const parts=item.media_type==='CAROUSEL_ALBUM' ? item.children?.data : [item];
  if (!Array.isArray(parts) || !parts.length || entry.mediaRetry) return Infinity;
  let earliest=Infinity;
  for (const part of parts) {
    if (!part?.media_url || !['IMAGE','VIDEO','REELS'].includes(part.media_type)) continue;
    let url;
    try {url=new URL(part.media_url);} catch {continue;}
    if (url.protocol!=='https:' || url.username || url.password || part.thumbnail_url===part.media_url
        || !/(^|\.)(fbcdn\.net|cdninstagram\.com|instagram\.com)$/.test(url.hostname)) continue;
    const raw=url.searchParams.get('oe');
    const hint=/^[0-9a-f]{8}$/i.test(raw) ? parseInt(raw,16)*1000 : NaN;
    if (hint>+now && hint<=+now+DAY) earliest=Math.min(earliest,hint);
    else if (untried(entry) && Date.parse(entry.mediaQueuedAt)<=+now
        && Date.parse(entry.mediaQueuedAt)>=+now-3600000) earliest=Math.min(earliest,+now+DAY);
  }
  return earliest;
}

export function fairMediaPackets(ranked, now, maxAgeDays = 7, verify = new Set(), preferOriginals = false) {
  const claimed = new Set();
  const elapsed = entry => +now - Date.parse(entry.item.timestamp);
  const due = ranked.filter(e => expiring(elapsed(e), maxAgeDays)).sort((a,b) => elapsed(b)-elapsed(a));
  const since = e => Date.parse(e.mediaQueuedAt) || Date.parse(e.item.timestamp) || +now;
  const oldest = [...ranked].sort((a,b) => since(a)-since(b));
  const lane = rows => {
    const groups = new Map();
    for (const row of rows) {
      const key = row.item.username || row.context?.account?.username || row.context?.sourceName || '';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    const queue = [...groups.values()].map(list=>({ list, cursor:0 }));
    let head = 0;
    return () => {
      while (head < queue.length) {
        const group = queue[head++];
        while (group.cursor < group.list.length && claimed.has(group.list[group.cursor])) group.cursor++;
        if (group.cursor >= group.list.length) continue;
        const entry = group.list[group.cursor++];
        if (group.cursor < group.list.length) queue.push(group);
        claimed.add(entry);
        return entry;
      }
    };
  };
  const top = lane(ranked), age = lane(oldest), urgent = lane(due), first = lane(oldest.filter(untried));
  // Verify a fresh copy while an earlier decision is still usable. Give
  // these checks two ordinary ranking positions, never the slots reserved
  // for first reads, expiring posts, or the oldest waiting merchants.
  const signed = lane(ranked.filter(entry=>verify.has(entry)));
  // A URL may disappear long before the post leaves its review window.
  // Use idle verification slots only. Keep the existing merchant rotation,
  // oldest, urgent and first-read reservations. Move whole entries only.
  const originals = preferOriginals ? lane(ranked.map(entry=>[entry,originalDeadline(entry,now)])
    .filter(([,at])=>Number.isFinite(at)).sort((a,b)=>a[1]-b[1]).map(([entry])=>entry)) : null;
  const timely = () => signed() || originals?.();
  const order = [top, age, timely, urgent, top, age, timely, first];
  const result = [];
  for (let i = 0; i < ranked.length; i++) {
    const entry = order[i % order.length]() || top();
    if (entry) result.push(entry);
  }
  return result;
}

// Only already-prepared tasks compete for the next serial model packet.
// Alternate the best explicit OCR benefit with the original fair queue.
// Every second selection advances that queue even under continuous demand.
export function takeReadyReviews(tasks, prioritize, report) {
  if (!prioritize) return tasks.splice(0,16);
  const group=[];
  while (tasks.length && group.length<16) {
    let best=0;
    if (group.length%2===0) {
      for (let i=1;i<tasks.length;i++) {
        if (tasks[i].rank>=6 && tasks[i].rank>tasks[best].rank) best=i;
      }
    }
    if (best) report.offerPromotions++;
    group.push(tasks.splice(best,1)[0]);
  }
  return group;
}
