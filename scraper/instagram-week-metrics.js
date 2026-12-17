import { createHash } from 'node:crypto';

export const day = 86400000;
const sha = id => createHash('sha256').update(id).digest('hex');
const iso = n => new Date(n).toISOString();
const counter = v => Number.isSafeInteger(v) && v >= 0;
const idPattern = /^\d{10,24}$/;
const deal = /^meta-ig-(\d{10,24})$/;
const digest = /^[a-f0-9]{64}$/;
export function instant(s) {
  const match = typeof s === 'string' && /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.exec(s);
  if (!match || !Number.isFinite(Date.parse(s)) || new Date(match[1]).toISOString().slice(0,10) !== match[1]) return NaN;
  return Date.parse(s);
}
function post(url) {
  const m = typeof url === 'string' && /^https:\/\/(?:www\.)?instagram\.com\/(?:reel|p|tv)\/([a-zA-Z0-9_-]{5,32})\/?$/.exec(url);
  return m && 'instagram:'+m[1];
}
const origins = new Set(['Meta Instagram Business Discovery','Meta Instagram Hashtag API']);
const kinds = { analyzedIds:'uniqueAnalyzed', aiCallIds:'uniqueAi', contentReusedIds:'uniqueAiReused',
  ocrReusedIds:'uniqueOcrReused', expiredIds:'uniqueExpired' };
const fields=['analyzed','aiCalls','ocrReused','withOcrText','aiAccepted','backlogExpired','ocrSlotsRecovered',
  'contentReused','extraOcr','offerPromotions','backlogInvalid','aiRetryBudgetDeferred','runtimeDeferred','retryableFailures'];
const sizeField={analyzedIds:'analyzed',aiCallIds:'aiCalls',contentReusedIds:'contentReused',ocrReusedIds:'ocrReused',expiredIds:'backlogExpired'};
const auditFields=['retryDeferred','expiredUnattempted'];
const textFields=['calls','reviewed','reused','potential','irrelevant','unsure'];
const textField = k => 'text' + k[0].toUpperCase() + k.slice(1);
const modelFields=['totalModelCalls','inputTokens','outputTokens',...textFields.map(textField)];
function bucket() {
  return {runs:0,degraded:0,audited:0, accounts:new Set(), totals:{}, samples:{}, ids:
    Object.fromEntries(Object.keys(kinds).map(key=>[key,new Set()])), candidates:[]};
}
function add(b,k,v) {
  if (!counter(v)) return;
  b.totals[k]=(b.totals[k]||0)+v;
  b.samples[k]=(b.samples[k]||0)+1;
}
function snapshot(s) {
  const rows=s?.mediaBacklog;
  if (!Array.isArray(rows) || !Number.isFinite(instant(s.updatedAt))) return null;
  const ids=new Set(), attempted=new Set(), unattempted=new Set();
  for (const row of rows) {
    const id=row?.item?.id;
    if (typeof id!=='string' || !idPattern.test(id)) continue;
    ids.add(id);
    if (row.mediaLastAttemptAt==='') unattempted.add(id);
    else attempted.add(id);
  }
  for (const id of attempted) unattempted.delete(id);
  return {at:iso(instant(s.updatedAt)),entries:rows.length,unique:ids.size,unattempted:unattempted.size};
}

// One candidate can contribute at most one result to each stage. The last
// retained Slack receipt is evidence, not a reconstruction of reaction history.
function outcomes(feedback,feed,end,asOf) {
  const available=feedback?.version===1 && Array.isArray(feedback.events)
    && instant(feedback.updatedAt)<=asOf;
  const feedAvailable=Array.isArray(feed?.deals) && instant(feed.lastUpdated)<=asOf;
  const events=new Map(), byTs=new Map(), active=new Map();
  if (available) for (const e of feedback.events) {
    if (!e?.slackTs) continue;
    const ts=e.slackTs;
    byTs.set(ts,(byTs.get(ts)||0)+1);
    if (!deal.test(e.dealId) || !origins.has(e.originSource) || e.source!=='Instagram') continue;
    if (!events.has(e.dealId)) events.set(e.dealId,[]);
    events.get(e.dealId).push(e);
  }
  if (feedAvailable) for (const row of feed.deals) {
    if (row?.id) active.set(row.id,active.has(row.id)?null:row);
  }
  function count(rows) {
    const result={new:rows.length,delivered:0,approved:0,published:0,live:0,pending:0};
    for (const row of rows) {
      const flags=new Set();
      for (const e of events.get(row.id)||[]) {
        const ts=e.slackTs, sent=instant(e.slackSentAt), decided=instant(e.decidedAt);
        if (typeof ts!=='string' || !/^\d{10}\.\d{6}$/.test(ts) || byTs.get(ts)!==1
          || e.key!==row.key || e.postKey!==row.key || post(e.url)!==row.key) continue;
        const actual=Number(ts.replace('.','').slice(0,13));
        if (!(sent>=row.at && sent<end && sent<=asOf && actual>=row.at && actual<end && actual<=asOf
          && Math.abs(actual-sent)<=60000 && Math.max(sent,actual)<=instant(feedback.updatedAt))) continue;
        flags.add('delivered');
        if (e.publicationStatus==='pending' && e.decision==='' && !e.decidedAt) flags.add('pending');
        if (!(e.decision==='approved' && ['reaction-scan','targeted-event'].includes(e.decisionSource)
          && decided>=Math.max(sent,Math.floor(actual/1000)*1000) && decided<end && decided<=instant(feedback.updatedAt))) continue;
        flags.add('approved');
        if (e.publicationStatus!=='published') continue;
        flags.add('published');
        const live=active.get(row.id), life=live?.pipelineLifecycle;
        if (live && post(live.url)===row.key && live.slackTs===ts && live.originSource===e.originSource
          && life?.stage==='published' && life.manualDecision==='approved'
          && instant(life.slackSentAt)===sent && instant(life.manualDecisionAt)>=sent
          && instant(life.manualDecisionAt)<=decided && instant(life.publishedAt)===decided
          && decided<=instant(feed.lastUpdated)) flags.add('live');
      }
      if (flags.has('approved')) flags.delete('pending');
      for (const k of flags) result[k]++;
    }
    if (!available) for (const k of ['delivered','approved','published','pending']) result[k]=null;
    if (!feedAvailable) result.live=null;
    return result;
  }
  return {available,feedAvailable,count};
}

export function instagramWeek({start,asOf,reports,feedback,feed,before,after,historyLimited=false}) {
  if (!Number.isFinite(start) || !Number.isFinite(asOf)) throw Error('Invalid window');
  const end=start+7*day;
  const stats={unreadable:0,invalid:0,duplicate:0,missingCandidates:0,ambiguous:0,invalidAudit:0,historyLimited};
  const all=bucket(), days=Array.from({length:7},()=>bucket());
  const runs=new Set(), leads=new Map(), keys=new Map(), ambiguous=new Set();
  let first=Infinity,last=-Infinity,lastStart=-Infinity;
  // Iterate old to new, releasing the report and its private content each time.
  for (const r of reports) {
    if (!r) { stats.unreadable++; continue; }
    const at=instant(r.generatedAt), done=instant(r.finishedAt), prov=r.runProvenance;
    if (at<start || at>=end || at>asOf) continue;
    const graph=r.sources?.instagramGraph;
    if (!Number.isFinite(at) || r.source!=='meta-instagram' || !graph || !(at<=done && done<=asOf)
      || prov?.repository!=='ataalla24-ux/deal-finder' || typeof prov.runId!=='string' || !/^[1-9]\d*$/.test(prov.runId)
      || !/^[1-9][0-9]{0,5}$/.test(prov.runAttempt)) { stats.invalid++; continue; }
    const stamp=prov.runId+'/'+prov.runAttempt;
    if (runs.has(stamp)) { stats.duplicate++; continue; }
    runs.add(stamp);
    first=Math.min(first,at);last=Math.max(last,done);lastStart=Math.max(lastStart,at);
    const n=Math.floor((at-start)/day), pair=[all,days[n]];
    const media=graph.mediaEvidence, audit=media?.audit;
    const validKeys=new Set();
    for (const b of pair) {
      b.runs++;
      if (r.status!=='ok') b.degraded++;
      for (const x of Array.isArray(graph.coverage)?graph.coverage:[])
        if (x?.pages>0 && !x.cacheHit && typeof x.source==='string' && /^@[a-zA-Z0-9._]{1,30}$/.test(x.source)) b.accounts.add(x.source.toLowerCase());
      if (audit) b.audited++;
      for (const key of fields) add(b,key,media?.[key]);
      for (const key of auditFields) add(b,key,audit?.[key]);
      // Individual model decisions keep their ID-specific audit. Text batches
      // only prioritize posts and are already included in the token totals.
      const allEligible = r.mediaClassificationBudget?.mode === 'all-eligible';
      add(b,'totalModelCalls',allEligible ? media?.totalModelCalls : media?.aiCalls);
      for (const key of ['inputTokens','outputTokens']) add(b,key,media?.[key]);
      if (allEligible) for (const k of textFields) add(b,textField(k),media?.textScreen?.[k]);
    }
    for (const key of Object.keys(kinds)) {
      const list=audit?.[key];
      const expected=media?.[sizeField[key]];
      if (!Array.isArray(list) || (counter(expected) && list.length!==expected)
        || !list.every(id=>typeof id==='string' && digest.test(id))) {
        if (audit) stats.invalidAudit++;
        continue;
      }
      validKeys.add(key);
      for (const b of pair) {
        b.samples[key]=(b.samples[key]||0)+1;
        for (const id of list) b.ids[key].add(id);
      }
    }
    const winners=graph.newUniqueDealIds;
    if (!Array.isArray(winners) || winners.length!==graph.newUniqueAccepted || !Array.isArray(r.candidateAudit)) {
      stats.missingCandidates++;continue;
    }
    const ids=new Set(winners);
    const matched=new Set();
    for (const row of r.candidateAudit) {
      if (typeof row?.id!=='string' || !idPattern.test(row.id) || row.status!=='collector-accepted') continue;
      const id='meta-ig-'+row.id, key=post(row.url);
      if (!ids.has(id) || !key || !['account','hashtag'].includes(row.sourceType)) continue;
      matched.add(id);
      if (keys.has(key) && keys.get(key)!==id) { ambiguous.add(id); ambiguous.add(keys.get(key)); }
      if (leads.has(id) && leads.get(id).key!==key) ambiguous.add(id);
      keys.set(key,id);
      if (!leads.has(id)) {
        const hash=sha(row.id);
        const associated=new Set([...validKeys].filter(k=>all.ids[k].has(hash)));
        leads.set(id,{id,key,n,at,source:row.sourceType,associated});
      }
    }
    if (matched.size!==winners.length) stats.missingCandidates++;
  }
  stats.ambiguous=ambiguous.size;
  for (const row of leads.values()) if (!ambiguous.has(row.id)) {
    all.candidates.push(row);days[row.n].candidates.push(row);
  }
  const {available,feedAvailable,count}=outcomes(feedback,feed,end,asOf);
  function finish(b) {
    const media={};
    for (const k of [...fields,...auditFields,...modelFields]) media[k]=b.totals[k]??null;
    for (const [k,v] of Object.entries(kinds)) media[v]=b.samples[k]?b.ids[k].size:null;
    const byMedia={};
    for (const [k,v] of Object.entries(kinds)) if (k!=='expiredIds') {
      byMedia[v]=b.samples[k]?count(b.candidates.filter(x=>x.associated.has(k))):null;
    }
    const bySource={};
    for (const s of ['account','hashtag']) bySource[s]=count(b.candidates.filter(x=>x.source===s));
    return {runs:b.runs,degraded:b.degraded,auditRuns:b.audited,accountsWithGraphPages:b.runs?b.accounts.size:null,
      media,measuredRuns:b.samples,candidates:{...count(b.candidates),byMedia,bySource}};
  }
  const previous=snapshot(before);
  const current=snapshot(typeof after==='function'?after():after);
  stats.backlogMismatch=!!current && instant(current.at)!==lastStart;
  return {window:{start:iso(start),endExclusive:iso(end),asOf:iso(asOf),elapsed:asOf>=end},
    totals:finish(all),days:days.map((b,i)=>({start:iso(start+i*day),endExclusive:iso(start+(i+1)*day),
      elapsed:asOf>=start+(i+1)*day,...(b.runs?finish(b):{runs:0})})),
    backlog:{before:previous && instant(previous.at)<start?previous:null,after:stats.backlogMismatch?null:current},
    evidence:{...stats,observed:runs.size>0,feedbackAvailable:available,feedAvailable,
      feedbackAt:available?iso(instant(feedback.updatedAt)):null,feedAt:feedAvailable?iso(instant(feed.lastUpdated)):null,
      firstRunAt:runs.size?iso(first):null,
      lastFinishedAt:runs.size?iso(last):null,missingAuditRuns:all.runs-all.audited},
    limitations:[
      'Einzelprüfungen stehen unter aiCalls. totalModelCalls enthält auch Aufrufe zur Textvorsortierung. Die Tokenzahlen enthalten beide Stufen. Texthinweise sind keine geprüften Angebote.',
      'Sieben Zeiträume zu 24 Stunden ab Start. Zugeordnet wird der Beginn gespeicherter Meta-Läufe. Fehlende Läufe oder Daten sind keine Nullmessungen.',
      'Die Messung betrifft Instagram Graph. Neue Kandidaten benötigen eine neue ID und einen identischen angenommenen Beitrag. Mediengruppen berücksichtigen nur Protokolle bis zum ersten Fund, überlappen und belegen keine Ursache.',
      'Eindeutige Medienwerte gelten nur für Läufe mit ID-Protokoll. Summen zählen Arbeitsschritte. Verschobene und abgelaufene Einträge sind keine verpassten Deals.',
      'Konten mit Graph-Seiten sind keine bestätigte Profilvollständigkeit. Der Rückstand ist ein Bestand aus zwei privaten Momentaufnahmen.',
      'Slack zählt gespeicherte Zustellbelege. Freigaben erfordern eine menschliche Entscheidung im Zeitfenster. Live ist die heute noch passende veröffentlichte Teilmenge laut gespeichertem Feed.',
    ]};
}
