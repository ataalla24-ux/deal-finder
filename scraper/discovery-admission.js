import {createHash} from 'node:crypto';
import {protectedDiscoveryRow} from './discovery-campaign.js';

const DAY=86400000;
const retryMs=6*3600000;
const calendar=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Vienna'});
const dated=/(?:\b20\d\d-[01]\d-[0-3]\d\b|\b(?:[12]?\d|3[01])[./]\s*(?:0?[1-9]|1[012]|j[aä]n(?:ner|uar)?|feb(?:ruar)?|m[aä]rz|apr(?:il)?|mai|jun[iy]?|jul[iy]?|aug(?:ust)?|sep(?:t(?:ember)?)?|okt(?:ober)?|nov(?:ember)?|dez(?:ember)?)\b|\b(?:heute|morgen|today|tomorrow)\b)/iu;
const benefit=/(?:\b(?:gratis\p{L}*|kostenlos\p{L}*|kostenfrei\p{L}*|free|freier? eintritt|eintritt frei|freiwillige spende\p{L}*|ohne eintritt|eintrittsfrei\p{L}*|geschenkt|willkommensgeschenk|freebie|goodie[ -]?bag|schnuppertraining|probetraining|testmonat|bogo)\b|\b[12]\s*(?:\+|f(?:ü|ue|u)r|for)\s*1\b|\b\d{1,2}\s*%|(?:€\s*\d|\d\s*(?:€|euro\b|eur\b)).{0,55}\b(?:statt|ersparnis|rabatt|gutschein|voucher|sparen|weniger)\b|\b(?:rabatt|gutschein|voucher|sparen|minus)\b.{0,55}(?:€\s*\d|\d\s*(?:€|euro\b|eur\b)))/iu;

export function maxAgeForCandidate(signal, type, category) {
  if (/\b(probetraining|free trial|testmonat|schnuppertraining)\b/i.test(signal)) return 120;
  if (category === 'reisen') return 75;
  if (/\b(eroeffnet|eröffnet|oeffnet|öffnet|eroeffnung|eröffnung|opening|heute|wochenende|goodie|gratis[-\s]?getraenk|gratis[-\s]?kaffee)\b/i.test(signal)) return 21;
  if (type === 'bogo') return 30;
  if (type === 'freebie') return 60;
  if (type === 'rabatt') return 45;
  return 35;
}

// An article's timestamp only limits discovery. It never substitutes for
// independently verified source freshness or the actual offer period.
export function newsExclusion({signal,type,category,pubDate}, now) {
  const ms=typeof pubDate==='string' ? Date.parse(pubDate) : NaN;
  if (!Number.isFinite(ms) || !Number.isFinite(+now) || ms>+now) return 'rssUndated';
  // JavaScript can silently roll over an impossible date (31 February).
  const iso=/^(\d{4}-\d{2}-\d{2})(?:T|$)/.exec(pubDate)?.[1];
  if (iso && (!Number.isFinite(Date.parse(iso)) || new Date(iso).toISOString().slice(0,10)!==iso)) return 'rssUndated';
  const day=calendar.format(ms);
  const age=(Date.parse(calendar.format(now))-Date.parse(day))/DAY;
  if (age>maxAgeForCandidate(signal,type,category)) return 'rssOld';
  if (!type || !benefit.test(signal)) return 'rssMissingBenefit';
  return '';
}

function classify(d,now) {
  if (protectedDiscoveryRow(d) || d.slackTs || d.approvedAt || d.approvalBlock || d.pipelineLifecycle?.manualDecision) return null;
  const source=d.originSource||d.source;
  if (source==='Google News RSS' && (d.source==='Vienna Promo Radar' || d.evidence==='google-news-rss')) {
    // Don't count badges inserted by the old formatter as a source benefit.
    const signal=[d.title,d.description].map(s=>String(s||'').replace(/^(?:GRATIS|1\+1|FREEBIE):\s*/i,'')).join(' ');
    return {reason:newsExclusion({signal,type:d.type,category:d.category,pubDate:d.pubDate},now)};
  }
  if (source==='Kirchen Verzeichnis' || source==='Freikirchen Wien') {
    // A feed's "gratis" default, creation time, URL and weekly schedule
    // are not evidence of a concrete event. Keep the directory file intact.
    const text=[d.title,d.description,d.offerText,d.evidence?.textSample,d.promotionEvidence].filter(s=>typeof s==='string').join(' ');
    const when=[text,d.validFrom,d.validUntil,d.validOn,d.expires,d.expiresOriginal,d.eventDate].join(' ');
    return {reason:dated.test(when) && benefit.test(text) ? '' : 'directoryOnly'};
  }
  return null;
}

function fingerprint(d) {
  return createHash('sha256').update('admission-1\0'+JSON.stringify(d)).digest('hex');
}

// Only negative decisions for these two source families may be reused. All
// checks still run for any changed record, on the next Vienna day and at the
// retry deadline. Each report replaces the cache, so lost state is a recheck.
export function screenDiscoveryRows(deals,now,previous={}) {
  const selected=[], counts={}, retry={}, keys=new Map();
  const day=calendar.format(now);
  const past=previous?.day===day && previous?.retry && typeof previous.retry==='object' ? previous.retry : {};
  for (const d of deals) {
    const kind=classify(d,now);
    if (!kind) {selected.push(d);continue;}
    let reason=kind.reason;
    if (!reason) {
      const key=fingerprint(d);
      const deadline=past[key];
      if (Number.isSafeInteger(deadline) && deadline>+now && deadline<= +now+retryMs) {
        retry[key]=deadline;
        reason='unchangedHeld';
      } else {
        keys.set(selected.length,key);
        selected.push(d);
      }
    }
    if (reason) counts[reason]=(counts[reason]||0)+1;
  }
  return {selected,report(results) {
    for (const [i,key] of keys) {
      const decision=results[i]?.decision;
      if (decision?.allowed!==false || !decision.reasons?.some(reason=>
        /kein verlässliches Quell-\/Post-Datum gefunden|kein konkretes Angebot erkennbar/i.test(reason))) continue;
      if (decision.warnings?.some(s=>/URL nicht eindeutig/i.test(s))) continue;
      retry[key]=+now+retryMs;
    }
    return {day,input:deals.length,selected:selected.length,skipped:deals.length-selected.length,counts,retry};
  }};
}
