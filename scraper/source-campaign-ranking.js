import {sourcePublicationYield} from '../scripts/source-publication-yield.mjs';
import {receiptSource,hasReceiptMapping} from './source-health-evidence.js';
import {exactCampaignKey} from './discovery-campaign.js';

const day=86400000;
const fresh=(value,now)=>Date.parse(value)<=now && Date.parse(value)>=now-36*3600000;

export function dormantSource(key,file,run,feedback,now) {
  if (!['telegram','twitter'].includes(key) || !Array.isArray(file?.deals) || file.deals.length
    || !(Date.parse(file.lastUpdated)<now-30*day) || Date.parse(run?.observedAt)>=now-30*day) return false;
  return !Array.isArray(feedback?.events) || !feedback.events.some(e=>
    [e?.source,e?.originSource].some(s=>String(s||'').trim().toLowerCase()===key) && Date.parse(e?.slackSentAt)>=now-30*day);
}

const pair=(id,ts)=>JSON.stringify([id,ts]);
function campaignIdentity(event, row) {
  // The local feed can refine identity only. It never proves publication.
  const key=row && exactCampaignKey(row);
  if (key) return key;
  // A feedback offer key may be just a URL, a message ID, or even a price
  // mistaken for a date. Only complete, dated, branch-specific keys qualify.
  const parts=String(event.offerKey||'').split('|');
  if (parts.length===6 && /^offer:.+/.test(parts[0]) && parts[1] && parts[2] && parts[5]
    && parts[3].split('+').every(s=>/^20\d\d-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0,10)===s)) {
    return event.offerKey;
  }
  return 'id:'+event.dealId;
}

export function sourceCampaignRanking({feedback,operations,baseline,feed,sources,now}) {
  const available=Array.isArray(feedback?.events) && fresh(feedback.updatedAt,now);
  const candidates=new Map(), deals=new Map();
  for (const row of Array.isArray(feed?.deals)?feed.deals:[]) {
    if (!row?.id || !row.slackTs) continue;
    const k=pair(row.id,row.slackTs);
    candidates.set(k,candidates.has(k)?null:row);
  }
  const events=available?feedback.events.filter(e=>typeof e?.dealId==='string' && e.dealId.trim()):[];
  const observations=sourcePublicationYield({events},{status:'not-probed'},operations?.sourceYield,
    new Date(now),Array.isArray(baseline?.samples)?baseline:null,(e,time)=>{
      if (deals.has(e.dealId)) return;
      deals.set(e.dealId,{time,source:receiptSource(e),key:campaignIdentity(e,candidates.get(pair(e.dealId,e.slackTs)))});
    });
  const complete=available && fresh(observations.lastPublicCheck,now);
  const rows=[...deals.values()].sort((a,b)=>a.time-b.time || a.source.localeCompare(b.source));
  const windows=[7,30].map(days=>{
    const counted=new Set(), bySource=new Map();
    const counts=k=>{
      const mapped=hasReceiptMapping(k);
      const zero=complete && mapped ? 0 : null;
      if(!bySource.has(k)) bySource.set(k,{sourceKey:k,mapped,publicCampaigns:zero,observedIds:zero,
        fallbackIds:0,secondaryIds:0});
      return bySource.get(k);
    };
    for(const s of sources) if(s.activity!=='dormant') counts(s.sourceKey);
    for(const row of rows) {
      const first=!counted.has(row.key);
      counted.add(row.key);
      if (row.time<now-days*day) continue;
      const r=counts(row.source);
      r.observedIds++;
      if(!first){r.secondaryIds++;continue;}
      r.publicCampaigns++;
      if (row.key.startsWith('id:')) r.fallbackIds++;
    }
    const ranking=[...bySource.values()].sort((a,b)=>b.publicCampaigns-a.publicCampaigns || Number(b.mapped)-Number(a.mapped) || a.fallbackIds-b.fallbackIds || a.sourceKey.localeCompare(b.sourceKey));
    const total=k=>ranking.reduce((sum,r)=>sum+(r[k]||0),0) || (complete?0:null);
    return {days,publicCampaigns:total('publicCampaigns'),fallbackIds:total('fallbackIds'),observedIds:total('observedIds'),ranking};
  });
  return {feedbackAvailable:available,lastPublicCheck:observations.lastPublicCheck,publicEvidenceFresh:complete,
    dormant:sources.filter(s=>s.activity==='dormant').map(s=>s.sourceKey),
    basis:'Rolling cohorts by first Slack delivery. A matching approval and subsequent public observation are mandatory. Earliest qualifying source receives campaign credit. Unresolved identities count separately by ID and can overstate campaigns. Stale evidence retains positive observations only. No ranking changes collection limits.',
    windows};
}
