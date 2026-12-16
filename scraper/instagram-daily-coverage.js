import { inferInstagramAccountRole, normalizeInstagramUsername } from './instagram-entity-resolution.js';
import { isViennaFoodGuide } from './instagram-food-bloggers.js';

const viennaDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna' });
export const coverageDay = date => viennaDay.format(date);
const scouts = new Set(['creator', 'discovery', 'platform']);
const roles = ['merchant', 'creator', 'discovery', 'platform', 'unknown'];
export const coverageUsername = value => {
  const name = typeof value === 'string' ? normalizeInstagramUsername(value) : '';
  return name && !/(?:^\.|\.\.|\.$)/.test(name) ? name : '';
};
const own = (map, name) => map && Object.hasOwn(map,name) ? map[name] : undefined;
const names = values => new Set((values || []).map(coverageUsername).filter(Boolean));
const bucket = () => ({total:0,checked:0,remaining:0,paused:0});
function emptySummary() {
  return {...bucket(),eligible:0,attempted:0,failedAttempts:0,skipped:0,
    pausedReasons:{'110':0,'100':0,'24':0,'media-collection-unavailable':0,other:0},
    scouts:bucket(),foodGuides:bucket(),roles:Object.fromEntries(roles.map(role=>[role,bucket()])),
    run:{attempted:0,successful:0,failed:0}};
}

// Only dated instants with explicit offsets can establish a Vienna calendar day.
// The collector writes ISO strings. Never interpret local wall time on the runner.
function instant(value) {
  if (typeof value !== 'string'
      || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:?\d\d)$/.test(value)) return NaN;
  const date = value.slice(0,10);
  if (!Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10)!==date) return NaN;
  return Date.parse(value);
}

// Avoid carrying arbitrary state fields, account names or an unbounded chain
// of old snapshots into a public report. Never synthesize a missing day.
function priorDay(previous,day) {
  const yesterday = new Date(Date.parse(day)-86400000).toISOString().slice(0,10);
  const old = previous?.day===day ? previous.previousDay : previous;
  if (old?.day!==yesterday) return null;
  const summary=emptySummary();
  // An older daily report did not distinguish the curated cohort. Leave it
  // absent instead of retroactively claiming any of yesterday's profiles.
  if (!Object.hasOwn(old.summary || {},'foodGuides')) delete summary.foodGuides;
  function copyTotals(out,input) {
    if (!input || typeof input!=='object' || Array.isArray(input)) return false;
    for (const [key,value] of Object.entries(out)) {
      if (typeof value==='object') {
        if (!copyTotals(value,input[key])) return false;
      } else {
        const n=input[key];
        if (!Number.isSafeInteger(n) || n<0) return false;
        out[key]=n;
      }
    }
    return true;
  }
  if (!copyTotals(summary,old.summary) || summary.total!==summary.checked+summary.paused+summary.remaining
      || summary.attempted+summary.skipped!==summary.total) return null;
  return {day:yesterday,summary};
}

// A checkpoint stores only previously admitted catalogue usernames and
// deadlines. It is not an entitlement to fetch an account. The planner still
// checks identity, user moderation, Graph limits, cooldown and daily receipt.
export function accountRecovery({accounts,details,failures,previous,now}) {
  const hour=3600000, paused=new Set(details.paused), done=new Set(details.checked);
  const retryAfter=Object.create(null), audit={within24h:0,within7d:0,later:0,unknown:0,
    directory:0,linkedWebsite:0,repeated:0,releasedWaiting:0,recovered:0};
  const known=new Set();
  for(const a of accounts) {
    const name=coverageUsername(a?.username);
    if(!name || known.has(name) || a.blockedByModeration) continue;
    known.add(name);
    if(paused.has(name)){
      const hold=own(failures,name);
      const due=Date.parse(hold?.cooldownUntil);
      if(!Number.isFinite(due) || due<=+now){ audit.unknown++; continue; }
      retryAfter[name]=new Date(due).toISOString();
      audit[due<=+now+24*hour?'within24h':due<=+now+168*hour?'within7d':'later']++;
      if(hold.count>1) audit.repeated++;
      if(a.origins?.includes('vienna-directory')) audit.directory++;
      if(a.merchants?.some(m=>/^https:\/\//.test(m?.website||''))) audit.linkedWebsite++;
    } else {
      const prior=Date.parse(own(previous?.retryAfter,name));
      if(prior>+now-72*hour && prior<=+now){
        if(done.has(name)) audit.recovered++;
        else {retryAfter[name]=new Date(prior).toISOString(); audit.releasedWaiting++;}
      }
    }
  }
  return {retryAfter,audit};
}

// Counts describe the current catalog. A source previously checked today stays
// checked even after a later failed rescan. Paused and remaining partition the
// unchecked accounts. The per-run counters still expose repeat attempts.
// Persist attemptedAt only with the scheduler state. Publish only day, summary
// and previousDay. The username lists in details are for local diagnostics.
export function dailyCoverage({accounts,performance={},failures={},now=new Date(),previous,attempts=[],successes=[],receipts}) {
  const day=viennaDay.format(now);
  const summary=emptySummary();
  const details={checked:[],paused:[],remaining:[]};
  const admitted=names(attempts), succeeded=names(successes);
  const catalog=new Map(), latest=new Map();
  for (const account of accounts) {
    const name=coverageUsername(account?.username);
    if (name && !catalog.has(name)) catalog.set(name,account);
  }
  function today(value) {
    const t=instant(value);
    return t<=+now && viennaDay.format(t)===day ? t : -Infinity;
  }
  for (const [name,account] of catalog) {
    const failure=own(failures,name);
    const success=succeeded.has(name);
    const attempted=success || admitted.has(name);
    const lastSuccess=today(own(performance,name)?.lastRunAt);
    const checked=success || Number.isFinite(lastSuccess);
    const lastAttempt=attempted ? +(receipts?.get(name) || now) : Math.max(lastSuccess,today(failure?.lastAt),
      previous?.day===day ? today(own(previous.attemptedAt,name)) : -Infinity);
    if (Number.isFinite(lastAttempt)) latest.set(name,new Date(lastAttempt).toISOString());
    if (attempted) {
      summary.run.attempted++;
      summary.run[success?'successful':'failed']++;
    }
    const paused=instant(failure?.cooldownUntil)>+now;
    const status=checked?'checked':paused?'paused':'remaining';
    if (status==='paused') {
      const code=String(failure.code);
      summary.pausedReasons[Object.hasOwn(summary.pausedReasons,code)?code:'other']++;
    }
    const role=inferInstagramAccountRole(account);
    const counts=[summary,summary.roles[role] || summary.roles.unknown];
    if (scouts.has(role)) counts.push(summary.scouts);
    if (isViennaFoodGuide(account)) counts.push(summary.foodGuides);
    for (const group of counts) {
      group.total++;
      group[status]++;
    }
    details[status].push(name);
  }
  summary.eligible=summary.checked+summary.remaining;
  summary.attempted=latest.size;
  summary.failedAttempts=summary.attempted-summary.checked;
  summary.skipped=summary.total-summary.attempted;
  for (const list of Object.values(details)) list.sort();
  return {day,summary,previousDay:priorDay(previous,day),attemptedAt:Object.fromEntries(latest),details};
}
