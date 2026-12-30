// Historical positive controls. No model output, current classifier result,
// generated description or edited title is used as the offer input.
import {existsSync, readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {viennaInstant} from '../scraper/explicit-offer-period.js';
import {strongOfferGate} from '../scraper/instagram-strong-offer.js';

const local = new Intl.DateTimeFormat('sv-SE', {timeZone:'Europe/Vienna',dateStyle:'short'});
const read = (root, name) => {
  const path = join(root, name+'.json');
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
};
function key(url) {
  return /^https?:\/\/(?:www\.)?instagram\.com\/(?:p|reels?|tv)\/([\w-]+)(?=[/?#]|$)/i.exec(url)?.[1];
}
function controls(docs) {
  const events = read(docs, 'deal-review-feedback')?.events || [];
  const approved = new Map();
  for (const event of events) {
    const id = key(event.url);
    if (!id || event.decision !== 'approved' || event.publicationStatus !== 'published'
      || !['essen','kaffee'].includes(event.category) || !Number.isFinite(Date.parse(event.decidedAt))) continue;
    approved.set(id, event);
  }
  return approved;
}

// Demand a matching claim in the manually approved record and the original.
// In particular an inexpensive item alone is not a percentage discount.
const pair = /\b1\s*\+\s*1\b|\b2\s*(?:für|for)\s*1\b/iu;
const free = /\b(?:gratis|kostenlos|free)\b/iu;
const food = /(?:pizza|döner|kebab|kebap|burger|kaffee|café|coffee|drink|kuchen|essen|food|speisen|krapfen|kindergerichte?|kinderspeisen?|nudeln?|noodles?)/iu;
const opening = /(?:eröffn|eroeffn|\bopening\b(?!\s*(?:hours|times)))/iu;
function confirmedBenefit(caption, title) {
  if (!food.test(caption) || /(?:gewinnspiel|giveaway|verlosung|gratis (?:versand|lieferung))/iu.test(caption)) return;
  if (pair.test(caption) && pair.test(title)) return 'bogo';
  if (free.test(caption) && free.test(title)) return 'free';
  const discount = /(?<![\d.,])(\d{1,2})\s*%\s*(?:rabatt|sparen|discount|auf|off|kindergerichte)/giu;
  for (const [,value] of caption.matchAll(discount)) {
    if (+value < 30 || !new RegExp('\\b'+value+'\\s*%').test(title)) continue;
    const comparison = caption.match(/(\d+(?:[.,]\d{1,2})?)\s*€\s+statt\s+(\d+(?:[.,]\d{1,2})?)\s*€/iu);
    if (comparison) {
      const [price, old] = comparison.slice(1).map(s => Math.round(+s.replace(',','.')*100));
      if (!(price > 0 && old > price && price*100 <= old*(100-Number(value)))) continue;
    }
    return 'discount';
  }
}

// Pick a date actually named by the source. Never convert an undated
// promotion into an active deal by adding a fixed lifetime. A future
// announcement is tested on its advertised day, not its publication day.
function activeInstant(text, stamp, live) {
  const published = local.format(stamp);
  const dates = [];
  for (const m of text.matchAll(/(?<![\d.,])(\d{1,2})\.(\d{1,2})(?:\.(20\d\d))?(?!\d|\s*(?:€|eur|%))/giu)) {
    const year = m[3] || published.slice(0,4);
    const date = year+'-'+m[2].padStart(2,'0')+'-'+m[1].padStart(2,'0');
    if (!viennaInstant(date, '12:00')) continue;
    dates.push(date);
  }
  const weekdays = ['sonntag','montag','dienstag','mittwoch','donnerstag','freitag','samstag'];
  const weekly = weekdays.findIndex(name => text.toLowerCase().includes('jeden '+name));
  const hours = text.match(/\b([01]?\d|2[0-3]):([0-5]\d)\s*(PM)?\s*[-–]\s*([01]?\d|2[0-3]):([0-5]\d)\s*(PM)?/iu);
  let day = dates[0], time = '12:00';
  if (live?.validFrom && live.validUntil && live.validFrom <= live.validUntil) {
    day = live.validFrom > published ? live.validFrom : published;
  } else if (live?.validUntil && /\bthrough\s+[a-z]+\s+\d{1,2}/iu.test(text)) {
    day = published;
  } else if (weekly >= 0 && /\bbis ende\b/iu.test(text)) {
    const d = new Date(published+'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() + (weekly-d.getUTCDay()+7)%7);
    day = d.toISOString().slice(0,10);
  } else if (/montag bis freitag/iu.test(text) && hours) {
    const d = new Date(published+'T12:00:00Z');
    do { d.setUTCDate(d.getUTCDate()+1); } while ([0,6].includes(d.getUTCDay()));
    day = d.toISOString().slice(0,10);
  } else if (!day) {
    const month = new Intl.DateTimeFormat('de-AT', {timeZone:'Europe/Vienna',month:'long'}).format(stamp);
    if (!text.toLowerCase().includes('bis ende '+month.toLowerCase())) return;
    day = new Date(Date.UTC(+published.slice(0,4),+published.slice(5,7),0)).toISOString().slice(0,10);
  }
  if (!day || day < published || (live?.validUntil && day > live.validUntil)) return;
  if (hours) {
    const minutes = (hour, minute, pm) => (pm ? +hour%12+12 : +hour)*60 + +minute;
    const start = minutes(hours[1],hours[2],hours[3]), end = minutes(hours[4],hours[5],hours[6]);
    if (start >= end) return;
    const midpoint = Math.floor((start+end)/2);
    time = String(Math.floor(midpoint/60)).padStart(2,'0')+':'+String(midpoint%60).padStart(2,'0');
  }
  const at = Date.parse(viennaInstant(day,time));
  if (!Number.isFinite(at)) return;
  // Only a bounded multi-day offer can be evaluated after the chosen
  // wall time on publication day. A missing time is never backdated.
  if (at < stamp && !(live?.validUntil && day < live.validUntil)) return;
  return new Date(Math.max(at, stamp));
}

export function historicalOffers(docs, snapshots) {
  const approved = controls(docs);
  const live = new Map((read(docs,'deals')?.deals || []).filter(d => d.pipelineLifecycle?.manualDecision === 'approved'
    && d.pipelineLifecycle.stage === 'published').map(d => [key(d.url),d]));
  const sources = new Map();
  const directories = snapshots ? readdirSync(snapshots, {withFileTypes:true})
    .filter(x => x.isDirectory()).map(x => join(snapshots,x.name,'docs')).sort() : [];
  for (const dir of [...directories,docs]) {
    const report = read(dir, 'meta-instagram-report');
    for (const row of report?.candidateAudit || []) {
      const id = key(row.url);
      if (!id || !approved.has(id) || !row.viennaVerified || !row.text || row.text.length >= 1600
          || row.sourceType !== 'account' || !row.ownerUsername || row.sourceName !== '@'+row.ownerUsername) continue;
      const previous = sources.get(id);
      // Prefer the earliest available original. Repeated reports never
      // count as separate offers, nor do we pick the most favorable result.
      if (previous && previous.seenAt <= report.generatedAt) continue;
      sources.set(id, {caption:row.text, timestamp:row.pubDate, username:row.ownerUsername,
        role:row.ownerRole, permalink:row.url, id:row.id, seenAt:report.generatedAt});
    }
  }
  for (const [id,row] of live) {
    if (!approved.has(id) || sources.has(id) || !row.viennaVerified || !row.metaGraphVerified
        || !row.metaGraphCaption || !row.metaGraphMediaId || row.metaGraphBlockingReason) continue;
    sources.set(id, {caption:row.metaGraphCaption, timestamp:row.sourcePublishedAt, username:row.ownerUsername,
      role:row.sourceAccountType, permalink:row.url, id:row.metaGraphMediaId});
  }
  const cases = [];
  for (const [id, source] of sources) {
    const {role,seenAt,...item} = source;
    const stamp = Date.parse(item.timestamp);
    if (!Number.isFinite(stamp) || stamp > Date.parse(approved.get(id).decidedAt)) continue;
    const text = item.caption.normalize('NFKC').replace(/(?:https?:\/\/|[#@])\S+/giu,' ');
    const address = /\bhietzing\b/iu.test(text) && /\bhietzinger\s+hauptstra(?:ß|ss)e\s+\d+/iu.test(text);
    if (!address && !/\b(?:wien|vienna)\b/iu.test(text)) continue;
    const benefit = confirmedBenefit(text, approved.get(id).title || '');
    const now = activeInstant(text, stamp, live.get(id));
    if (!benefit || !now) continue;
    // Do not infer city trust or a deal from the account metadata.
    const context = {sourceType:'account', sourceName:'@'+item.username,
      account:{username:item.username, accountType:role}};
    cases.push({entry:{item,context}, now, benefit, opening:opening.test(text), olderThanWeek:+now-stamp>7*86400000});
  }
  return cases;
}

export function scoreHistory(cases) {
  const count = () => ({total:0, review:0, defer:0, reject:0});
  const result = {all:count(), opening:count(), olderThanWeek:count(), bogo:count(), free:count(), discount:count(),
    reasons:{}};
  for (const row of cases) {
    const {route,reason} = strongOfferGate(row.entry, {}, {now:row.now,config:{maxOrganicAgeWithExpiryDays:7}});
    for (const group of [result.all,result[row.benefit],row.opening && result.opening,row.olderThanWeek && result.olderThanWeek]) {
      if (group) { group.total++; group[route]++; }
    }
    result.reasons[reason] = (result.reasons[reason] || 0)+1;
  }
  return result;
}
