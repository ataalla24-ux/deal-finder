// Read-only counters for the existing central dispatch. Never emit handles, URLs,
// free text, approval times or keys. None of these hints may authorize a deal.
import { isFoodDrinkFeedbackEvent } from '../scraper/social-food-audit-utils.js';
import { foodReviewPriority } from '../scraper/social-food-signals.js';
import { discoveryRejection } from '../scraper/deal-discovery-policy.js';

const hour=3600000, day=24*hour, rows=v=>Array.isArray(v)?v:[];
const n=v=>Number.isSafeInteger(v)&&v>=0?v:null;
function channel(e) {
  const name=[e.originSource,e.source].join(' ');
  for (const [k,re] of [['apify',/apify/i],['meta',/meta instagram|instagram graph/i],
    ['instagram',/instagram/i],['tiktok',/tiktok/i],['web',/vienna-merchant|lokal-website/i],
    ['firecrawl',/firecrawl/i],['chain',/power|official|ikea food/i],['delivery',/lieferando|foodora|wolt/i],
    ['community',/community|business/i]]) if(re.test(name)) return k;
  return 'other';
}
function stages(){return {slack:0,approved:0,recordedPublished:0,approvedBlocked:0,rejected:0,
  strongHints:0,approvedStrongHints:0,observedStrongInFeed:0,repeatCards:0};}
const ts=v=>typeof v==='string' && /T.*(?:Z|[+-]\d\d:?\d\d)$/.test(v) ? Date.parse(v):NaN;
const median=v=>v.length?Math.round(v.sort((a,b)=>a-b)[Math.floor((v.length-1)/2)]):null;
function signal(e) {
  const title=String(e.title||'');
  return !discoveryRejection({title}) && !/mindest|mindestens|gebühr|bis zu|ab\s*\d|versand|lieferkosten|registrier|mitglied|gewinn|happy.hour|vorteilsclub/iu.test(title)
    && (foodReviewPriority({title})>=4 || /\b(?:1\s*\+\s*1|gratis|kostenlos)\b/iu.test(title) && !/\b(?:kein\w*|nicht|repost)\b/iu.test(title));
}
export function gastroWindow({feedback,candidateIndex,feed,start,end,now=end}) {
  if(!Array.isArray(feedback?.events)||![start,end,now].every(Number.isFinite)||start>=end||end>now) return null;
  const receipts=new Map(), conflict=new Set(), byDeal=new Map(), bySource={}, byDistrict={};
  const sourceTimes=new Map(), feedRows=new Map();
  for(const d of rows(feed?.deals)) if(d?.id&&d.slackTs) feedRows.set(d.id,d.slackTs);
  for(const c of rows(candidateIndex?.candidates)){
    if(!c?.id||!c.url)continue;
    const k=JSON.stringify([c.id,c.url]);
    sourceTimes.set(k,sourceTimes.has(k)?null:c);
  }
  for(const e of feedback.events){
    if(!e?.dealId || !/^\d{10}\.\d{6}$/.test(e.slackTs)||e.slackThreadTs===e.slackTs) continue;
    const at=Math.floor(Number(e.slackTs)*1000);
    if(!(at<=now && Math.abs(ts(e.slackSentAt)-at)<=300000)) continue;
    if(receipts.has(e.slackTs))conflict.add(e.slackTs);
    receipts.set(e.slackTs,{e,at});
  }
  const total=stages(), delays=[], batches=[0,0,0,0,0];
  for(const {e,at} of [...receipts.values()].sort((a,b)=>a.at-b.at)){
    if(conflict.has(e.slackTs)||!isFoodDrinkFeedbackEvent(e)||at>=end)continue;
    let card=byDeal.get(e.dealId);
    if(!card){
      const c=sourceTimes.get(JSON.stringify([e.dealId,e.url]));
      const districts=[...new Set(String(c?.description||'').match(/\b1(?:0[1-9]|1\d|2[0-3])0(?=\s+Wien\b)/giu)||[])];
      const district=districts.length===1?districts[0]:'unknown';
      card={at,source:channel(e),district,approved:false,strong:signal(e),repeat:0};
      byDeal.set(e.dealId,card);
      if(at<start)continue;
      const from=ts(c?.sourcePublishedAt),first=ts(c?.discoveredAt);
      if(c?.sourcePublishedAtSource && !/guess|fallback|crawl|synthetic/i.test(c.sourcePublishedAtSource)
        && first>=from && first<=at && from>0){
        const h=(first-from)/hour;
        delays.push(h*60);
        batches[[1,3,6,12,Infinity].findIndex(x=>h<=x)]++;
      }
    } else card.repeat++;
    const decided=ts(e.decidedAt);
    if(['targeted-event','reaction-scan'].includes(e.decisionSource)&&decided>=at-1000&&decided<=now) {
      if(e.decision==='approved'){
        card.approved=true;
        card.published ||= e.publicationStatus==='published';
        card.blocked ||= e.publicationStatus==='validator-blocked';
        card.seen ||= feedRows.get(e.dealId)===e.slackTs;
        card.confirmedStrong ||= signal(e);
      } else if(e.decision==='rejected')card.rejected=true;
    }
  }
  for(const c of byDeal.values()){
    if(c.at<start)continue;
    for(const v of [total,bySource[c.source]??=stages(),byDistrict[c.district]??=stages()]){
      v.slack++;v.repeatCards+=c.repeat;
      if(c.strong)v.strongHints++;
      if(c.approved){
        v.approved++;
        if(c.blocked&&!c.published&&!c.seen)v.approvedBlocked++;
        if(c.published)v.recordedPublished++;
        if(c.confirmedStrong)v.approvedStrongHints++;
        if(c.confirmedStrong&&c.seen)v.observedStrongInFeed++;
      } else if(c.rejected)v.rejected++;
    }
  }
  return {from:new Date(start).toISOString(),untilExclusive:new Date(end).toISOString(),total,bySource,byDistrict,
    feedAvailable:Array.isArray(feed?.deals),detection:{timed:delays.length,medianMinutes:median(delays),hours1_3_6_12_more:batches},
    confirmedIncremental:null,independentMisses:null,falseAlarms:null,sourceCostUsd:null};
}

// Public aggregate only. The detached media worker, collector and ingestion
// ledger measure different populations. Never add them together.
export function instagramProgress({processing,worker,meta,now}) {
  const valid = value=>ts(value)<=+now && ts(value)>0;
  const snapshot = (at,details)=>({asOf:new Date(ts(at)).toISOString(),stale:+now-ts(at)>3*hour,...details});
  const fields=(obj,keys)=>Object.fromEntries(keys.map(k=>[k,n(obj?.[k])]));
  let intake=null, media=null, repeatReads=null;
  const matches=rows(processing?.sources).filter(s=>s?.source==='meta-instagram');
  if(matches.length===1 && valid(processing?.generatedAt)){
    const row=matches[0], k=row.counts, work=row.metaWork;
    const groups=fields(work?.groups,['awaitingVienna','awaitingMedia','awaitingOriginal','awaitingAdCreative',
      'awaitingModelResponse','retryLater','candidateFollowUp','review']);
    const balanced=row.balanceStatus==='balanced' && k?.duplicateOpen===0 && k.invalidRecords===0;
    const covered=work?.version===1 && n(k?.openOperational)!==null && k.openOperational===work.total
      && Object.values(groups).every(v=>v!==null) && Object.values(groups).reduce((a,b)=>a+b,0)===work.total;
    if(valid(row.updatedAt) && ts(row.updatedAt)<=ts(processing.generatedAt))
      intake=snapshot(row.updatedAt,{balanced,...fields(k,['openOperational','openHistorical','openBlocked',
        'over24HoursOperational','awaitingDelivery','archivedOnce']),groups:balanced&&covered?groups:null});
  }
  if(valid(worker?.finishedAt) && ts(worker.generatedAt)<=ts(worker.finishedAt) && worker.version===1)
    media=snapshot(worker.finishedAt,{...fields(worker,['analyzed','withOcrText','modelCalls','unconfirmedRequests',
      'backlogPending','totalTokens','accepted']),missingOriginal:n(worker.coverageGaps?.['missing-original'])});
  const timing=meta?.sources?.instagramGraph?.accountTiming;
  if(valid(meta?.generatedAt) && timing?.version===1) {
    const keys=['profiles','scouts','exactWeekday','approaching','shifted','attempts','reads','nearTarget',
      'newerPosts','withinHour','lagMinutes'];
    repeatReads=snapshot(meta.generatedAt,{control:fields(timing.control,keys),timed:fields(timing.timed,keys)});
  }
  return {intake,media,repeatReads};
}

export function gastroOperations({processing,worker,feedback,feed,candidateIndex,validity,sourceHealth,meta,state,web,now=new Date()}={}){
  const at=+now, flags=[], pool=state?.mediaBacklog, budget=meta?.mediaClassificationBudget;
  const media=meta?.sources?.instagramGraph?.mediaEvidence;
  const allEligible=budget?.mode==='all-eligible';
  const age=Array.isArray(pool)?pool.filter(r=>ts(r?.mediaQueuedAt)<=at-24*hour).length:null;
  const health=rows(sourceHealth?.sources).filter(r=>r?.lastRun);
  const metrics={measured:health.length,failed:0,partial:0,stale:0,zeroDelivery:0};
  for(const s of health){
    if(['error','failed','failure'].includes(s.lastRun.outcome))metrics.failed++;
    if(s.lastRun.outcome==='partial')metrics.partial++;
    if(s.lastRun.evidenceFreshness==='stale')metrics.stale++;
    if(s.sevenDayDeliveryCohort?.confirmedSlack===0&&s.fresh7dCount>=20)metrics.zeroDelivery++;
  }
  const daily=gastroWindow({feedback,feed,candidateIndex,start:at-day,end:at});
  const fortnight=gastroWindow({feedback,feed,candidateIndex,start:at-14*day,end:at});
  const b=validity?.summary, website=web?.report, results=website?.yield?.day;
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Vienna'}).format(now);
  const ended=Array.isArray(feed?.deals)?feed.deals.filter(d=>/^\d{4}-\d\d-\d\d$/.test(d?.validUntil)
    && d.validUntil<today && !/unknown|review|estimate/i.test((d.expiryKind||'')+' '+(d.expirySource||''))).length:null;
  const fresh=ts(meta?.generatedAt)<=at&&ts(meta?.generatedAt)>at-3*hour;
  if(!daily||!Array.isArray(pool)||!health.length||!media||!website)flags.push('partial-inputs');
  if(metrics.failed||metrics.stale)flags.push('source-health');
  if(metrics.zeroDelivery)flags.push('traffic-without-slack');
  if(fortnight?.total.approvedBlocked)flags.push('approved-held');
  if(ended)flags.push('review-feed-expiry');
  if(b?.total>=30&&b.blocked/b.total>=0.95)flags.push('high-filter-rate');
  if(web?.unconfirmed?.length)flags.push('unconfirmed-website-reservations');
  if(age>0)flags.push('aged-media');
  if(pool?.length&&!fresh)flags.push('check-media-run');
  if(pool?.length&&fresh&&media?.eligible>0&&media.analyzed===0&&!media.cached)flags.push('no-media-progress');
  if(allEligible&&fresh&&budget.limitReason==='instagram-provider-limit-invalid')flags.push('instagram-provider-limit-invalid');
  if(!allEligible&&fresh&&budget?.allowedThisRun>budget?.callsThisRun&&media?.aiRetryBudgetDeferred>0)
    flags.push('review-unused-vision-capacity');
  return {version:1,daily,fortnight,flags,instagram:instagramProgress({processing,worker,meta,now}),sourceChecks:metrics,elapsedEndDates:ended,
    media:{open:n(pool?.length),over24h:age,fresh,postsFetched:n(meta?.freshPostsFetched),analyzed:n(media?.analyzed),
      ocr:n(media?.withOcrText),cached:n(media?.cached),aiCalls:n(allEligible?media?.aiCalls:budget?.callsThisRun),
      aiAllowed:n(budget?.allowedThisRun),
      ...(allEligible && {mode:'all-eligible',totalModelCalls:n(media?.totalModelCalls),
        textCalls:n(media?.textScreen?.calls),textReviewed:n(media?.textScreen?.reviewed),textReused:n(media?.textScreen?.reused)})},
    websites:{currentDay:website?.day===today,checked:n(website?.checked),readable:n(website?.readable),
      successfulReads:n(website?.totals?.successful),uniquePages:n(results?.urls),subpages:n(results?.children),
      unconfirmed:n(web?.unconfirmed?.length)},
    basis:'Rolling Slack cohorts by first deal ID. Strong title hints are not verified savings. Decisions reflect the snapshot. District requires a single postcode in matching copy. Feed presence requires the same Slack receipt. Flags trigger inspection only. Unmeasured fields are null.'};
}
