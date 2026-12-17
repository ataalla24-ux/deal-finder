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
  const alreadyUrgent = rows.slice(0, prioritySlots).filter(row => row.urgent);
  const needed = explorationSlots - alreadyUrgent.length;
  const urgent = needed > 0 ? rows.slice(prioritySlots)
    .filter(row => row.urgent).sort((a, b) => b.age - a.age).slice(0, needed) : [];
  const picked = new Set([...alreadyUrgent, ...urgent]);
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
    if (untried(entry) && item.media_type === 'IMAGE' && item.media_url && !item.children?.data?.length) {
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
