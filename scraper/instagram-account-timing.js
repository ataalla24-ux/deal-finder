import {createHash} from 'node:crypto';
import {inferInstagramAccountRole} from './instagram-entity-resolution.js';
import {isSocialRepost} from './social-food-signals.js';

const minute = 60000, day = 1440 * minute;
const vienna = new Intl.DateTimeFormat('en-GB', {
  timeZone:'Europe/Vienna', year:'numeric', month:'2-digit', day:'2-digit',
  hour:'2-digit', minute:'2-digit', hourCycle:'h23',
});
function clock(ms) {
  const x = Object.fromEntries(vienna.formatToParts(ms).map(p=>[p.type,p.value]));
  const date = x.year+'-'+x.month+'-'+x.day;
  return {date, weekday:new Date(date).getUTCDay(), minute:+x.hour*60 + +x.minute};
}
function instant(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:?\d\d)$/.test(value)) return NaN;
  const date = value.slice(0,10);
  return Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0,10) === date
    ? Date.parse(value) : NaN;
}
function postedAt(item,name) {
  if (typeof item?.id !== 'string' || !/^\d+$/.test(item.id) || typeof item.username !== 'string'
      || (item.caption != null && typeof item.caption !== 'string')
      || item.username.toLowerCase() !== name || isSocialRepost(item)) return NaN;
  return instant(item.timestamp);
}
const median = values => values.slice().sort((a,b)=>a-b)[Math.floor(values.length/2)];
const weekend = weekday => weekday === 6 || weekday === 0;

// Graph snapshots already contain the previous posts. Historical publication
// times are a scheduling hint only. One vote per local calendar day prevents
// a burst of same-day posts from creating a pattern on its own.
function pattern(snapshot,name,today,now,last) {
  const observed = instant(snapshot?.updatedAt);
  if (!(observed <= +now && clock(observed).date === today.date)
      || !Array.isArray(snapshot.rows) || snapshot.report?.cacheHit || snapshot.report?.incomplete
      || snapshot.checkpoint?.resumeAfter || !Number.isInteger(snapshot.report?.pages)
      || snapshot.report.pages < 1 || snapshot.report.pages > 3) return null;
  const days = new Map(), ids = new Set();
  for (const item of snapshot.rows.slice(0,75)) {
    const ms = postedAt(item,name);
    if (!(ms <= observed && ms >= +now - 90*day) || ids.has(item.id)) continue;
    ids.add(item.id);
    const local = clock(ms);
    if (local.date === today.date || weekend(local.weekday) !== weekend(today.weekday)) continue;
    if (!days.has(local.date)) days.set(local.date,{weekday:local.weekday, times:[]});
    days.get(local.date).times.push(local.minute);
  }
  const exact = [...days.values()].filter(x=>x.weekday === today.weekday);
  // Only pool similar days when the exact weekday is undersampled. Never
  // substitute a pooled estimate for conflicting exact-weekday history.
  const weekly = exact.length >= 3;
  const sample = weekly ? exact : [...days.values()];
  if (!weekly && sample.length < 6) return null;
  // Some creators post both lunch and dinner content. Let both periods
  // qualify independently, still giving each date only one vote per window.
  const minimum = Math.max(3,Math.ceil(sample.length/2));
  const candidates = [];
  for (const t of sample.flatMap(d=>d.times)) {
    const votes = sample.map(d=>d.times.filter(x=>x >= t && x <= t+90))
      .filter(times=>times.length).map(median);
    if (votes.length >= minimum) candidates.push({target:median(votes)+5, votes:votes.length});
  }
  // Prefer a peak that has just elapsed to a later one. Do not postpone
  // reading an account already due for its midday window until dinner.
  const prior = clock(last).minute;
  const windows = candidates.filter(c=>c.target>prior);
  const recent = windows.filter(c=>c.target<=today.minute);
  // Keep later same-day reads in both cohorts even after the peak.
  // Otherwise the old schedule could hide posts arriving after its check.
  const comparable = recent.length ? recent : windows.length ? windows : candidates;
  const best = comparable.sort((a,b)=>b.votes-a.votes
    || Math.abs(a.target-today.minute)-Math.abs(b.target-today.minute))[0];
  return best && {target:best.target, weekly};
}

// Stable across runs, midnight, DST changes and changes to other accounts.
function cohort(name) {
  return createHash('sha256').update('vienna-repeat-v1:'+name).digest()[0] < 128 ? 'control' : 'timed';
}

function totals() {
  return {profiles:0, scouts:0, exactWeekday:0, approaching:0, shifted:0,
    attempts:0, reads:0, nearTarget:0, newerPosts:0, withinHour:0, lagMinutes:0};
}

// Restrict the experiment to ALREADY admitted same-day repeats. No first
// check, recovery slot, opening or protected source may be traded for it.
// With a reserve queue even skipping one row could admit a different account.
export function planAccountTiming(initial,reserve,config,state,now) {
  if (!config.dailyCoverage || !config.coverageMode || !config.foodSourcesOnly || !config.scanStore?.get)
    return {accounts:initial, report:()=>undefined};
  const today = clock(+now);
  const measured = new Map(), shifted = new Set();
  const stats = {version:1, day:today.date, reserveProtected:!!reserve.length, control:totals(), timed:totals()};
  for (const account of reserve.length ? [] : initial) {
    const name = account.username;
    const hours = account.rescanHours;
    const last = instant(state.accountPerformance?.[name]?.lastRunAt);
    const due = last + hours*60*minute;
    if (!(hours >= 2 && hours <= 12 && due <= +now && clock(last).date === today.date)
        || !['proven-food','food-scout','food-rotation'].includes(account.selectionLane)
        || account.blockedByModeration || account.graphRotationReplacement
        || config.originalPriority?.accounts?.has(name) || state.sourceFailures?.accounts?.[name]
        || state.accountRetryAfter?.[name] || instant(state.dailyCoverage?.attemptedAt?.[name]) > last
        || Math.abs(instant(account.nextOpeningAt)-now) <= 7*day) continue;
    const snapshot = config.scanStore.get('account:'+name);
    const prediction = pattern(snapshot,name,today,now,last);
    if (!prediction) continue;
    const {target,weekly} = prediction;
    const group = cohort(name), counts = stats[group];
    counts.profiles++;
    if (['creator','discovery','platform'].includes(inferInstagramAccountRole(account))) counts.scouts++;
    if (weekly) counts.exactWeekday++;
    // Anchor the entire window to the original due time. A later invocation
    // must not roll the wait forward, even if a different snapshot is saved.
    const delta = target - today.minute;
    const maxShift = Math.min(120,30*hours); // at most half a regular interval
    if (target >= 7*60 && target <= 20*60 && delta > 0 && (+now-due)/minute+delta <= maxShift) {
      counts.approaching++;
      if (group === 'timed') {shifted.add(name); counts.shifted++;}
    }
    measured.set(name,{last,target});
  }

  return {
    accounts:shifted.size ? initial.filter(a=>!shifted.has(a.username)) : initial,
    report(selected,coverage,receipts,raw) {
      const result = structuredClone(stats);
      const read = new Map();
      for (const item of selected) {
        const name = item.username, plan = measured.get(name);
        if (!plan) continue;
        const counts = result[cohort(name)];
        counts.attempts++;
        const at = +receipts.get(name);
        if (!(at >= +now && at <= +now + 65*minute)
            || !coverage.some(x=>x.source === '@'+name && x.pages > 0 && !x.cacheHit)) continue;
        counts.reads++;
        const local = clock(at), since = local.minute-plan.target;
        if (local.date === today.date && since >= 0 && since <= 60) counts.nearTarget++;
        read.set(name,{at,counts,last:plan.last});
      }
      // Only count owned posts newer than this profile's previous real
      // receipt. This measures read lag, not Slack delivery or deal quality.
      const ids = new Set();
      for (const {context,item} of raw) {
        const name = context?.account?.username, seen = read.get(name);
        if (!seen || context.sourceType !== 'account' || context.sourceName !== '@'+name) continue;
        const ms = postedAt(item,name);
        if (!(ms > seen.last && ms <= seen.at) || ids.has(item.id)) continue;
        ids.add(item.id);
        seen.counts.newerPosts++;
        if (seen.at-ms <= 60*minute) seen.counts.withinHour++;
        seen.counts.lagMinutes += Math.round((seen.at-ms)/minute);
      }
      return result;
    },
  };
}
