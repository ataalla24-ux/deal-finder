import { createHash } from 'node:crypto';

// Local evidence only. The feedback store is an output of the normal human
// review path. A match here must never confer approval or create a queue item.
const source='vienna-merchant-website';
const candidateId=id=>typeof id==='string' && /^merchant-web-[a-f0-9]{20}$/.test(id);
const digest=value=>createHash('sha256').update(value).digest('hex');
const hash=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const day=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Vienna'});
const weekday=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Vienna',weekday:'short'});
function millis(s) {
  if(typeof s!=='string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(s)) return NaN;
  const time=Date.parse(s);
  const iso=s.includes('.')?s:s.slice(0,-1)+'.000Z';
  return Number.isFinite(time) && new Date(time).toISOString()===iso ? time : NaN;
}
function host(url) {
  try {
    const u=new URL(url);
    if(typeof url==='string' && /^https?:$/.test(u.protocol) && !u.username && !u.password && !u.port)
      return u.hostname.replace(/^www\./,'');
  } catch {}
  return '';
}

// Preserve the first extraction timestamp, even when a later daily read
// reuses the same evidence. Only these three fields enter the private ledger.
export function yieldCandidate(deal) {
  const e=deal?.evidence;
  if (!candidateId(deal?.id) || deal.originSource!==source || deal.reviewRequired!==true
    || e?.candidateLane!=='merchant-website-review' || !hash(e.contentHash)
    || !host(deal.url) || e.sourceUrl!==deal.url || host(e.directoryLead?.website)!==host(deal.url)
    || !Number.isFinite(millis(e.checkedAt)) || e.checkedAt!==deal.discoveredAt) return null;
  return {id:deal.id,urlHash:digest(deal.url),at:e.checkedAt};
}

function fromLocal(read,file) {
  try { return read(file,null); } catch { return null; }
}

function delivery(event,now) {
  if(!candidateId(event?.dealId) || event.originSource!==source || !host(event.url)
    || typeof event.slackTs!=='string' || !/^\d{10}\.\d{6}$/.test(event.slackTs)
    || event.key!=='slack:'+event.slackTs) return;
  // The writer stores whole seconds, while the message ID carries fractions.
  const sent=Number(event.slackTs.replace('.','').slice(0,13)), recorded=millis(event.slackSentAt);
  if(!(Math.abs(sent-recorded)<=60000 && sent<=now && recorded<=now)) return;
  const decided=millis(event.decidedAt);
  const approved=event.decision==='approved' && ['targeted-event','reaction-scan'].includes(event.decisionSource)
    && decided>=Math.floor(sent/1000)*1000 && decided<=now;
  return {id:event.dealId,urlHash:digest(event.url),domain:host(event.url),sent,
    approvedAt:approved?Math.max(sent,decided):Infinity,
    published:approved && event.publicationStatus==='published'};
}

function match(row,event) {
  const lifecycle=row?.pipelineLifecycle;
  const proof=yieldCandidate(row);
  return proof && proof.id===event.dealId && proof.urlHash===digest(event.url)
    && lifecycle?.discoveredAt===proof.at && lifecycle.slackSentAt===event.slackSentAt;
}

export function viennaYieldOutcomes(read,now) {
  const feedback=fromLocal(read,'docs/deal-review-feedback.json');
  const current=fromLocal(read,'docs/deals.json');
  const queue=fromLocal(read,'docs/deals-pending-all.json');
  const events=feedback?.version===1 && Array.isArray(feedback.events)?feedback.events:null;
  const available=!!events && Array.isArray(current?.deals) && Number.isFinite(+now);
  const cards=data=>new Map((Array.isArray(data?.deals)?data.deals:[])
    .filter(r=>candidateId(r?.id) && r.originSource===source).map(r=>[r.slackTs,r]));
  const feed=cards(current), pending=cards(queue);
  const receipts=new Map(), byId=new Map(), rewards=new Map();
  for(const event of events||[]) {
    const item=delivery(event,+now);
    if(!item) continue;
    const active=feed.get(event.slackTs);
    const card=active || pending.get(event.slackTs);
    if(card && (card.id!==item.id || card.url!==event.url)) continue;
    const verified=match(card,event) && millis(card.discoveredAt)<=item.sent;
    item.discovered=verified?millis(card.discoveredAt):null;
    const life=active?.pipelineLifecycle;
    item.live=!!(verified && active && item.published && life.stage==='published'
      && life.manualDecision==='approved' && life.publishedAt===event.decidedAt
      && millis(life.publishedAt)>=millis(life.manualDecisionAt)
      && millis(life.manualDecisionAt)>=millis(event.slackSentAt));
    // A Slack message can identify just one candidate. Do not select one
    // of two contradictory receipts based on file order.
    const previous=receipts.get(event.key);
    if(previous===undefined) receipts.set(event.key,item);
    else if(previous && Object.keys(item).some(k=>previous[k]!==item[k])) receipts.set(event.key,null);
  }
  for(const item of receipts.values()) {
    if(!item) continue;
    if(!byId.has(item.id)) byId.set(item.id,[]);
    byId.get(item.id).push(item);
  }

  for(const items of byId.values()) {
    // At most one reward per ID. A repost, validation hold or stale approval
    // must not teach the scheduler to favour a source.
    const first=items.reduce((a,b)=>a.sent<=b.sent?a:b);
    if(first.sent<+now-90*86400000 || !items.some(e=>e.published && e.urlHash===first.urlHash)) continue;
    const reward=rewards.get(first.domain)||{hits:0,weekdays:new Set()};
    reward.hits++;
    // Use observed discovery, never the weekday of a Slack message or click.
    if(first.discovered!==null && weekday.format(first.discovered)===weekday.format(now))
      reward.weekdays.add(day.format(first.discovered));
    rewards.set(first.domain,reward);
  }

  const valid=record=>candidateId(record?.id) && hash(record.urlHash) && millis(record.at)<=+now;
  const forRecord=record=>(byId.get(record.id)||[]).filter(e=>e.urlHash===record.urlHash);
  return {
    bonus(url) {
      const reward=available && rewards.get(host(url));
      if(!reward) return 0;
      // Weekday evidence needs at least two separate Vienna calendar dates.
      return Math.min(6,reward.hits*2)+(reward.weekdays.size>=2?4:0);
    },
    knownBefore(record) {
      return !!(valid(record) && forRecord(record).some(e=>(e.discovered??e.sent)<millis(record.at)));
    },
    count(records,untilIso) {
      // Live means still in the checked-out feed among publications by cutoff,
      // not a reconstruction of an older feed or proof of a user's app state.
      const until=untilIso===undefined?+now:Math.min(+now,millis(untilIso));
      const result={delivered:0,approved:0,published:0,live:0,
        available:available && Number.isFinite(until) && Array.isArray(records)};
      if(!result.available) return result;
      const earliest=new Map();
      for(const row of records) if(valid(row) && millis(row.at)<=until
        && (!earliest.has(row.id)||millis(row.at)<millis(earliest.get(row.id).at))) earliest.set(row.id,row);
      for(const row of earliest.values()) {
        const sent=forRecord(row).filter(e=>(e.discovered??e.sent)>=millis(row.at) && e.sent<=until);
        if(!sent.length) continue;
        result.delivered++;
        const approved=sent.filter(e=>e.approvedAt<=until);
        if(approved.length) result.approved++;
        if(approved.some(e=>e.published)) result.published++;
        if(approved.some(e=>e.live)) result.live++;
      }
      return result;
    },
  };
}
