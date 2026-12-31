import { isFoodDrinkSource } from './food-discovery-utils.js';
import { inferInstagramAccountRole } from './instagram-entity-resolution.js';
import { isDedicatedFoodHashtag } from './instagram-food-source-policy.js';
import { isRotatingHashtag } from './instagram-vienna-hashtags.js';
import { retryOrder } from './instagram-hashtag-recovery.js';
import { dailyCoverage } from './instagram-daily-coverage.js';
import { DAILY_GUIDE_GOAL, isViennaFoodGuide } from './instagram-food-bloggers.js';

const isFoodAccount = account => account.foodDiscoveryEligible === true || isFoodDrinkSource(account);

const HOUR = 3600000;
const time = (value) => Number.isFinite(Date.parse(value)) ? Date.parse(value) : 0;
const manual = (account, scout = false) => ({
  approved: Number((scout ? account.scoutManualApprovedDeals : account.manualApprovedDeals) || 0),
  rejected: Number((scout ? account.scoutManualRejectedDeals : account.manualRejectedDeals) || 0),
});

export function accountRescanHours(account, stats = {}, now = new Date()) {
  const scout = ['creator', 'discovery', 'platform'].includes(inferInstagramAccountRole(account));
  const feedback = manual(account, scout);
  const opening = time(account.nextOpeningAt);
  if (isFoodAccount(account) && opening >= +now - 24 * HOUR && opening <= +now + 7 * 24 * HOUR) return 1;
  if (feedback.rejected >= 3 && feedback.approved === 0) return 7 * 24;
  if (feedback.approved >= 3) return scout ? 6 : Number(stats.recentNewAccepted || 0) > 0.1 ? 2 : 4;
  if (feedback.approved > 0) return scout ? 12 : 6;
  if (Number(stats.recentNewAccepted || 0) > 0.1) return scout ? 6 : 4;
  if (Number(stats.runs || 0) >= 8 && !Number(stats.accepted || 0)) return 72;
  if (Number(stats.runs || 0) >= 3 && !Number(stats.newAccepted || 0)) return 24;
  return 12;
}

function quality(account, stats = {}) {
  const feedback = manual(account, ['creator', 'discovery', 'platform'].includes(inferInstagramAccountRole(account)));
  const sample = feedback.approved + feedback.rejected;
  const approval = (feedback.approved + 2) / (sample + 4);
  const yieldRate = (Number(stats.recentNewAccepted || 0) + 1) / (Number(stats.recentFetched || 0) + 25);
  const linked = account.discoveryEvidenceKind === 'directory-and-website-link' ? 8 : 0;
  const targeted = /kebab|kebap|d[o\u00f6]ner|doener|burger|falafel|coffee|kaffee|caf[e\u00e9]|bakery|bowl/i.test([
    account.username, account.name, ...(account.merchants || []).map((item) => `${item.merchant} ${item.cuisine || ''} ${item.kind || ''}`),
  ].join(' ')) ? 5 : 0;
  return approval * (sample / (sample + 5)) * 50 + Math.min(10, yieldRate * 100)
    + Math.min(15, Number(account.priority || 0) / 10) + linked + targeted;
}

function districtOf(account) {
  const district = account.merchants?.find(item => Number.isInteger(item.rotationDistrict)
    && item.rotationDistrict >= 1 && item.rotationDistrict <= 23)?.rotationDistrict;
  return account.postcode || account.merchants?.find((item) => item.postcode)?.postcode
    || (district ? String(1000 + district * 10) : 'unknown');
}

// Stable promotion only between equivalent eligible positions. A source
// outside the existing daily pool, class or window cannot enter via a hint.
function preferOriginals(rows, priority, name, group) {
  if (!priority?.size) return rows;
  const pools = new Map();
  rows.forEach((row,index)=>{
    const key=group(row);
    if (!key) return;
    if (!pools.has(key)) pools.set(key, { slots:[], waiting:[], others:[] });
    const pool=pools.get(key);
    pool.slots.push(index);
    (priority.has(name(row)) ? pool.waiting : pool.others).push(row);
  });
  const result=rows.slice();
  for (const {slots,waiting,others} of pools.values()) {
    if (!waiting.length) continue;
    const ordered=waiting.concat(others);
    slots.forEach((index,i)=>{result[index]=ordered[i];});
  }
  return result;
}

function districtDiverse(accounts) {
  const buckets = new Map();
  for (const account of accounts) {
    const postcode = districtOf(account);
    if (!buckets.has(postcode)) buckets.set(postcode, []);
    buckets.get(postcode).push(account);
  }
  const result = [];
  while ([...buckets.values()].some((items) => items.length)) {
    for (const items of buckets.values()) if (items.length) result.push(items.shift());
  }
  return result;
}

// Donau Zentrum brands with a matching website link in the Vienna directory.
// The list changes ordering only. Never introduce an account, trust a location,
// or assume an Austrian chain offer applies to a particular branch.
const centreProfiles = new Map([
  ['aidacafe', 'aida.at'], ['akakiko_official', 'akakiko.at'],
  ['baeckereidermann', 'dermann.at'], ['bombayexpress_at', 'bombayexpress.at'],
  ['burgerista_official', 'burgerista.com'], ['dunkin_at', 'dunkin.at'],
  ['geier.diebaeckerei', 'geier.at'], ['honu.tikibowls', 'honu.at'],
  ['kennys.austria', 'kennys.at'], ['kfc_austria', 'kfc.co.at'],
  ['leberkas.pepi', 'leberkaspepi.at'], ['mcdonalds_austria', 'mcdonalds.at'],
  ['oefferl.bio', 'oefferl.bio'], ['shodaimatcha_vienna', 'shodai.at'],
  ['starbucks_at', 'starbucks.at'], ['stroeckbrot', 'stroeck.at'],
  ['trzesniewski.wien', 'trzesniewski.at'], ['vapiano_austria', 'vapiano.at'],
  ['zushimarket', 'zushi-market.at'],
]);

function merchantFocus(account, now) {
  if (account.blockedByModeration || inferInstagramAccountRole(account) !== 'merchant'
      || (manual(account).rejected >= 3 && !manual(account).approved)) return '';
  const opening = time(account.nextOpeningAt);
  if (opening === time(account.openingSourceAt) && opening >= +now - 24 * HOUR && opening <= +now + 7 * 24 * HOUR) return 'food-opening';
  if (account.centreMerchant && account.foodDiscoveryEligible === true) return 'food-branch';
  // Directory changes are scheduling hints, never a launch date, city proof
  // or a reason to bypass the normal account rescan interval.
  if (account.foodDiscoveryEligible && account.origins?.includes('vienna-directory')
    && account.merchants?.some(venue => ['new-entry','name-changed','opening-date'].includes(venue.discoveryPriority)
      && time(venue.observedAt) <= +now && time(venue.observedAt) >= +now - 14 * 24 * HOUR
      && /^https:\/\/www\.openstreetmap\.org\/(?:node|way|relation)\/\d+$/.test(venue.sourceUrl))) return 'food-branch';
  if (account.discoveryEvidenceKind !== 'directory-and-website-link') return '';
  for (const venue of account.merchants || []) {
    const observed = time(venue.observedAt);
    if (observed > +now || observed < +now - 45 * 24 * HOUR
      || !/^https:\/\/www\.openstreetmap\.org\/(?:node|way|relation)\/\d+$/.test(venue.sourceUrl)) continue;
    try {
      const website = new URL(venue.website);
      if (website.protocol !== 'https:' || website.username || website.password || website.port) continue;
      if (centreProfiles.get(account.username) === website.hostname.replace(/^www\./, '')
        || (venue.postcode === '1220' && /(?:donau[ -]?zentrum|wagramer stra(?:ß|ss)e\s+(?:79|94)\b)/i.test(venue.address))) return 'food-branch';
    } catch { /* Missing website proof confers no priority. */ }
  }
  return '';
}

const viennaHour = new Intl.DateTimeFormat('en-GB', {timeZone:'Europe/Vienna', hour:'2-digit', hourCycle:'h23'});

// In the last 18 slots only seven had room for > 75 profile heads.
// Use productive early slots; recompute any late backlog from receipts.
export function dailyAccountTarget(accounts, config, state, now) {
  const cap = Math.min(config.maxAccountsPerRun, accounts.length);
  if (!config.dailyCoverage || !config.coverageMode || !config.foodSourcesOnly) return cap;
  const { summary } = dailyCoverage({ accounts, performance:state.accountPerformance, now });
  const slots = Math.max(1, Math.ceil((23 - Number(viennaHour.format(now))) * 0.6));
  return Math.min(cap, Math.max(64, Math.ceil(accounts.length / 7), Math.ceil(summary.remaining / slots)));
}

// Only re-order already selected, as yet unattempted merchants. Lift at most
// one per ten ordinary positions, leaving the first three and every reserved
// position in place. No extra admissions, changed identities or retry slots.
function preferWebsiteAlternatives(selected, usernames, attemptedAt, now) {
  if (!usernames?.size) return selected;
  const slots = [];
  selected.forEach((row, index) => {
    if (['first-check','food-rotation'].includes(row.selectionLane)
        && !Object.hasOwn(attemptedAt, row.username) && !isViennaFoodGuide(row)
        && inferInstagramAccountRole(row) === 'merchant' && !row.graphRotationReplacement
        && !merchantFocus(row, now)) slots.push(index);
  });
  for (let block = 0; block + 10 <= slots.length; block += 10) {
    const target = slots[block + 3];
    if (usernames.has(selected[target].username)) continue;
    for (let next = block + 4; next < slots.length; next++) {
      const source = slots[next], candidate = selected[source];
      if (candidate.selectionLane !== selected[target].selectionLane || !usernames.has(candidate.username)
          || !candidate.origins?.includes('vienna-directory')
          || (manual(candidate).rejected >= 3 && !manual(candidate).approved)) continue;
      // Keep all other merchants in their original relative order in this
      // lane, so a truncated provider window cannot push one to the tail.
      let destination = source;
      for (let before = next - 1; before >= block + 3; before--) {
        const index = slots[before];
        if (selected[index].selectionLane !== candidate.selectionLane) continue;
        selected[destination] = selected[index];
        destination = index;
      }
      selected[target] = candidate;
      break;
    }
  }
  return selected;
}

export function selectCoverageAccounts(accounts, config, state = {}, now = new Date()) {
  if (config.dailyCoverage && config.coverageMode && config.foodSourcesOnly) {
    const { summary, details, attemptedAt } = dailyCoverage({ accounts, performance:state.accountPerformance,
      failures:state.sourceFailures?.accounts, previous:state.dailyCoverage, now });
    const remaining = new Set(details.remaining);
    const paused = new Set(details.paused);
    const fresh = [], retry = [], repeat = [];
    for (const account of accounts) {
      const {username} = account;
      if (account.blockedByModeration || !isFoodAccount(account) || paused.has(username)
        || time(state.sourceFailures?.accounts?.[username]?.cooldownUntil) > +now) continue;
      const stats = state.accountPerformance?.[username] || {};
      const hours = accountRescanHours(account, stats, now);
      const pending = remaining.has(username);
      // Shorten the old 12/24/72h rotation only for the first read of a
      // Vienna day. Keep manual rejection holds and the cross-midnight gap.
      const gap = pending && hours <= 72 ? Math.min(hours, config.accountRescanHours || 6) : hours;
      const last = time(stats.lastRunAt);
      if (last && +now - last < gap * HOUR) continue;
      if (pending) {
        const attempted = time(Object.hasOwn(attemptedAt, username) && attemptedAt[username]);
        if (attempted && +now - attempted < HOUR) continue;
        (attempted ? retry : fresh).push(account);
      } else {
        const scout = ['creator','discovery','platform'].includes(inferInstagramAccountRole(account));
        if (hours === 1 || manual(account, scout).approved > 0 || Number(stats.recentNewAccepted || 0) > 0.1) repeat.push(account);
      }
    }
    const limit = config.maxAccountsPerRun;
    const missing = Math.max(0, DAILY_GUIDE_GOAL - summary.foodGuides.checked);
    // Order existing slots only. Include alternates for failed reads and leave
    // a regular lane even if the shared provider allowance ends mid-batch.
    const priority = [];
    if (missing > 0) {
      const desired = missing + Math.min(30, Math.max(0, Number(config.maxAccountBackfill || 0)));
      for (const group of [fresh,retry]) {
        const guides = group.filter(isViennaFoodGuide);
        const slots = Math.min(desired,limit) - priority.length;
        if (guides.length && slots > 0) priority.push(...rankCoverageAccounts(guides,
          { ...config, maxAccountsPerRun:slots }, state, now, true));
      }
    }
    // Give recently released accounts at most one tenth of the ordinary
    // first-check lane. Reorder only inside the eligible pool, never skip
    // a guide, a manual cooldown or a failed-attempt gap to make room.
    const admitted = new Set(priority.map(row => row.username));
    const regular = [];
    for (const group of [fresh, retry, repeat]) {
      const slots = limit - regular.length;
      if (slots <= 0) break;
      const pool = group.filter(row => !admitted.has(row.username));
      if (!pool.length) continue;
      const ranked = rankCoverageAccounts(pool, { ...config, maxAccountsPerRun:slots }, state, now, group !== repeat);
      if (group === fresh && ranked.length) {
        const released = pool.map(a => [a,time(state.accountRetryAfter?.[a.username])])
          .filter(([a,t]) => t > +now - 72*HOUR && t <= +now && !attemptedAt[a.username]
            && time(state.accountPerformance?.[a.username]?.lastRunAt)<t)
          .sort((a,b)=>a[1]-b[1] || a[0].username.localeCompare(b[0].username))
          .slice(0, Math.floor(ranked.length/10)).map(([a])=>a);
        const first = new Set(released.map(a=>a.username));
        regular.push(...[...released,...ranked.filter(a=>!first.has(a.username))].slice(0,ranked.length));
      } else regular.push(...ranked);
    }
    if (!priority.length) return preferWebsiteAlternatives(regular, config.websiteAlternatives, attemptedAt, now);
    const result = [];
    for (const account of priority) {
      if (result.length >= limit) break;
      if (result.length % 8 === 7) {
        let index = regular.findIndex(row => remaining.has(row.username) && inferInstagramAccountRole(row) === 'merchant');
        if (index < 0) index = regular.findIndex(row => remaining.has(row.username) && !isViennaFoodGuide(row));
        if (index >= 0) result.push(regular.splice(index,1)[0]);
      }
      if (result.length < limit) result.push({ ...account, selectionLane:'vienna-food-guide' });
    }
    return preferWebsiteAlternatives([...result, ...regular].slice(0, limit), config.websiteAlternatives, attemptedAt, now);
  }
  return rankCoverageAccounts(accounts, config, state, now, false);
}

function rankCoverageAccounts(accounts, config, state, now, dailyFirst) {
  const limit = Math.max(0, Math.min(accounts.length, Number(config.maxAccountsPerRun || 0)));
  const performance = state.accountPerformance || {};
  const stats = (account) => performance[account.username] || {};
  const last = (account) => time(stats(account).lastRunAt);
  const due = dailyFirst ? accounts : accounts.filter((account) => !last(account) || +now - last(account) >= accountRescanHours(account, stats(account), now) * HOUR);
  const first = (account) => !last(account);
  const food = due.filter(isFoodAccount);
  const foodReservation = Math.ceil(limit * Math.max(0, Math.min(1, Number(config.foodAccountShare ?? 0.9))));
  const foodTarget = Math.min(food.length, foodReservation);
  const otherLimit = Math.max(0, Math.min(limit - foodReservation, config.maxNonFoodAccounts ?? limit));
  const isScout = (account) => ['creator', 'discovery', 'platform'].includes(inferInstagramAccountRole(account));
  const compareQuality = (a, b) => quality(b, stats(b)) - quality(a, stats(a)) || last(a) - last(b) || a.username.localeCompare(b.username);
  const oldest = (a, b) => last(a) - last(b) || compareQuality(a, b);
  const cold = districtDiverse(food.filter((account) => first(account) && !isScout(account)).sort(compareQuality));
  const promote = rows => preferOriginals(rows,
    config.dailyCoverage && config.coverageMode && config.foodSourcesOnly && config.originalPriority?.accounts,
    a=>a.username, a=>{
      const feedback=manual(a,isScout(a));
      if (a.graphRotationReplacement || a.blockedByModeration || first(a) || merchantFocus(a,now)
          || state.accountRetryAfter?.[a.username] || (feedback.rejected>=3 && !feedback.approved)) return '';
      return [districtOf(a),inferInstagramAccountRole(a),isViennaFoodGuide(a)].join('/');
    });
  const proven = promote(food.filter((account) => !first(account) && !isScout(account)
    && (manual(account).approved > 0 || Number(stats(account).recentNewAccepted || 0) > 0.1)).sort(compareQuality));
  const scouts = promote(food.filter(isScout).sort(oldest));
  const coldSlots = Math.min(cold.length, Math.ceil(foodTarget * 0.10));
  const provenSlots = Math.min(proven.length, Math.floor(foodTarget * 0.70));
  const scoutSlots = Math.min(scouts.length, dailyFirst ? Math.ceil(foodTarget * 0.2) : Math.floor(foodTarget * 0.10));
  const lanes = [cold.slice(0, coldSlots), proven.slice(0, provenSlots), scouts.slice(0, scoutSlots)];
  // Use up to 5% of the existing food slots, only after the eligibility and
  // cooldown filters. The original reservations and first three picks stand.
  const spare = Math.max(0, foodTarget - coldSlots - provenSlots - scoutSlots);
  const focus = food.map(account => ({ account, lane: merchantFocus(account, now) })).filter(row => row.lane)
    .sort((a, b) => Number(b.lane === 'food-opening') - Number(a.lane === 'food-opening') || oldest(a.account, b.account))
    .slice(0, Math.min(spare, Math.floor(foodTarget / 20)));
  const selected = [];
  const seen = new Set();
  const add = (account, lane) => {
    if (!account || seen.has(account.username) || selected.length >= limit) return;
    seen.add(account.username);
    const hours = accountRescanHours(account, stats(account), now);
    selected.push({ ...account, selectionLane: lane,
      rescanHours: dailyFirst && hours <= 72 ? Math.min(hours, config.accountRescanHours || 6) : hours });
  };
  // Interleave the reservations: a small remaining quota must not spend every
  // admitted call on incumbents before it reaches a new merchant or a scout.
  while (focus.length || lanes.some((items) => items.length)) {
    for (const index of dailyFirst ? [2,0,1] : [0,1,2]) add(lanes[index].shift(), ['first-check', 'proven-food', 'food-scout'][index]);
    const row = focus.shift();
    if (row) add(row.account, first(row.account) ? 'first-check' : row.lane);
  }
  for (const account of promote(districtDiverse(food.filter((item) => !seen.has(item.username)).sort(oldest)))) {
    if (selected.length >= foodTarget) break;
    add(account, first(account) ? 'first-check' : 'food-rotation');
  }
  // Leave unavailable food slots unused instead of spending them on unrelated
  // sources. Source cooldowns and shared API limits remain authoritative.
  let otherCount = 0;
  for (const account of due.filter((item) => !seen.has(item.username)).sort(oldest)) {
    if (isFoodAccount(account)) add(account, 'food-rotation');
    else if (otherCount < otherLimit) { add(account, 'other-rotation'); otherCount += 1; }
  }
  return selected;
}

export function selectCoverageHashtags(hashtags, config, state = {}, now = new Date()) {
  const performance = state.hashtagPerformance || {};
  const feedback = new Map();
  for (const event of config.hashtagReviewFeedback || []) {
    if (event.discoverySourceType !== 'hashtag' || !['approved', 'rejected'].includes(event.decision)
      || time(event.decidedAt) < +now - 90 * 24 * HOUR || time(event.decidedAt) > +now) continue;
    const tag = String(event.discoverySourceName || '').replace(/^#/, '').toLowerCase();
    const counts = feedback.get(tag) || { approved: new Set(), rejected: new Set() };
    counts[event.decision].add(event.offerKey || event.key || event.postKey);
    feedback.set(tag, counts);
  }
  const score = (tag) => {
    const stats = performance[tag] || {};
    const sample = Number(stats.recentFetched || 0);
    const yieldRate = (Number(stats.recentNewAccepted || 0) + 1) / (sample + 25);
    const reviewed = feedback.get(tag);
    const yes = reviewed?.approved.size || 0, no = reviewed?.rejected.size || 0;
    const learned = ((yes + 2) / (yes + no + 4) - 0.5) * ((yes + no) / (yes + no + 5)) * 60;
    return learned + yieldRate * Math.min(1, sample / 25) * 100
      + (isDedicatedFoodHashtag(tag) || isFoodDrinkSource(tag) ? 8 : 0) + (/gratis|aktion|rabatt|gutschein|angebot|deal|happyhour|er[o\u00f6]ffnung/i.test(tag) ? 5 : 0);
  };
  const due = [...new Set(hashtags)].filter((tag) => {
    const stats = performance[tag] || {};
    if (config.tagProgress?.cooling.has(tag)) return false;
    if (config.tagProgress?.retry.has(tag)) {
      return !time(stats.lastRunAt) || +now - time(stats.lastRunAt) >= 3 * HOUR;
    }
    const productive = Number(stats.recentNewAccepted || 0) > 0.1;
    const lastNew = time(stats.lastNewAcceptedAt);
    const slow = Number(stats.runs || 0) >= 20 && !productive && !feedback.get(tag)?.approved.size
      && (lastNew ? +now - lastNew >= 28 * 24 * HOUR : !Number(stats.newAccepted || 0));
    const hours = slow ? 72 : productive ? 3 : Number(stats.recentFetched || 0) > 0 ? 12 : 24;
    return !time(stats.lastRunAt) || +now - time(stats.lastRunAt) >= hours * HOUR;
  });
  const recover = (a, b) => retryOrder(config.tagProgress?.retry, a, b);
  const ranked = due.sort((a, b) => recover(a, b) || score(b) - score(a) || a.localeCompare(b));
  const limit = Math.max(0, Number(config.maxHashtagsPerRun || 0));
  const broad = new Set(['wien', 'vienna']);
  const selected = [];
  const add = (tag) => {
    if (broad.has(tag) && selected.some((item) => broad.has(item))) return;
    selected.push(tag);
  };
  if (config.foodSourcesOnly) {
    if (!limit || !ranked.length) return selected;
    // Reserve the oldest due tag before filling the score-ranked slots so
    // discovery and broad-tag ceilings cannot exclude the reservation.
    // A fixed source without a fresh Vienna-day read comes before a repeat.
    // Keep the existing discovery ceiling and three-hour minimum interval.
    const daily = tag => !!config.tagProgress?.retry.get(tag)?.daily;
    const pending = ranked.filter(daily);
    const oldest = (pending.length ? pending : ranked).reduce((prior, tag) =>
      time(performance[tag]?.lastRunAt) < time(performance[prior]?.lastRunAt) ? tag : prior);
    add(oldest);
    const foods = ranked.filter(isDedicatedFoodHashtag);
    const discovery = ranked.filter((tag) => !isDedicatedFoodHashtag(tag));
    // Include time-limited searches inside the existing two discovery slots.
    // Keep the opening tag, the oldest-due reservation and the food quota.
    if (limit >= 8) {
      const priority = tag => tag === 'neueröffnungwien' ? 2 : Number(isRotatingHashtag(tag, now));
      discovery.sort((a, b) => recover(a, b) || priority(b) - priority(a));
    }
    // Keep the oldest reservation, retries, the opening tag and broad cap
    // intact. Never introduce a tag from another day of the rotation.
    const promote = tags => preferOriginals(tags,config.originalPriority?.tags,t=>t,tag=>
      tag===oldest || tag==='neueröffnungwien' || broad.has(tag) || config.tagProgress?.retry.has(tag)
        ? '' : isRotatingHashtag(tag, now) ? 'rotating' : 'regular');
    const preferred = promote(foods);
    const priority = [...preferred.slice(0, 6), ...promote(discovery), ...preferred.slice(6)]
      .sort((a, b) => Number(daily(b)) - Number(daily(a)));
    for (const tag of priority) {
      if (selected.length >= limit) break;
      if (!selected.includes(tag) && (isDedicatedFoodHashtag(tag)
        || selected.filter((item) => !isDedicatedFoodHashtag(item)).length < 2)) add(tag);
    }
    return priority.filter((tag) => selected.includes(tag)).sort(recover);
  }
  for (const tag of ranked) {
    if (selected.length >= Math.max(0, limit - 2)) break;
    add(tag);
  }
  const remaining = due.filter((tag) => !selected.includes(tag)).sort((a, b) => time(performance[a]?.lastRunAt) - time(performance[b]?.lastRunAt) || score(b) - score(a));
  for (const tag of remaining) {
    if (selected.length >= limit) break;
    add(tag);
  }
  return selected;
}

export function accountCoverageSummary(accounts, performance, now = new Date()) {
  const checked = accounts.filter((account) => time(performance?.[account.username]?.lastRunAt));
  const directory = accounts.filter((account) => account.origins?.includes('vienna-directory'));
  const recent = (account) => time(performance?.[account.username]?.lastRunAt) >= +now - 7 * 24 * HOUR;
  return {
    totalAccounts: accounts.length, checkedAccounts: checked.length,
    uncheckedAccounts: accounts.length - checked.length, checkedLast7Days: checked.filter(recent).length,
    directoryAccounts: directory.length, directoryCheckedLast7Days: directory.filter(recent).length,
    directoryUnchecked: directory.filter((account) => !time(performance?.[account.username]?.lastRunAt)).length,
  };
}
