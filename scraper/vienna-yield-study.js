import { merchantBenefitKind } from './vienna-merchant-discovery.js';
import { createHash } from 'node:crypto';
import { yieldCandidate } from './vienna-yield-outcomes.js';
import { researchUrl } from './vienna-location-research.js';
import { siteHost } from './centre-merchant-pages.js';

// Fixed Vienna calendar dates. Run inside the existing daily task, no extra
// cron, API reads, Slack delivery or pending-file mutation. Observe late
// decisions separately from the fixed seven-day discovery window.
const calendar=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Vienna'});
const start='2026-12-17', end='2026-12-23', freeze='2026-12-31';
const day=ms=>calendar.format(ms);
const digest=s=>createHash('sha256').update(s).digest('hex').slice(0,24);
const path=u=>siteHost(u)+new URL(u).pathname.replace(/\/$/,'');
const reasons=new Set(['source','context','inactive','date','expired','location','benefit','product','conditions','duplicate','policy']);
const key=id=>typeof id==='string' && /^merchant-web-[a-f0-9]{20}$/.test(id);
function typeOf(url,row,offer) {
  if(row.recoveryProof?.kind==='menu') return 'menu';
  if(!offer) return 'home';
  if(row.linkPath?.sitemap) return 'sitemap';
  if(row.linkPath?.through) return 'third';
  if(row.linkPath?.via) return 'detail';
  if(row.linkPath) return 'attributed';
  return merchantBenefitKind(url)||'offer';
}
function report(bucket,counts,when) {
  const {pages,slots,rejected,records}=bucket;
  const rows=Object.values(pages);
  const sites=list=>new Set(list.map(r=>r[0])).size;
  const hits=list=>list.filter(r=>r[2]);
  const children=rows.filter(r=>r[1]!=='home');
  const details=children.filter(r=>r[1]==='detail' || r[1]==='third');
  const byType={};
  for(const [,type,hit] of rows) {
    const group=byType[type]??={urls:0,urlsHit:0};
    group.urls++;
    if(hit) group.urlsHit++;
  }
  const domains=sites(rows),domainsHit=sites(hits(rows));
  return {byType,domains,domainsHit,percent:domains?Math.round(10000*domainsHit/domains)/100:null,
    urls:rows.length,urlsHit:hits(rows).length,childDomains:sites(children),
    children:children.length,childrenHit:hits(children).length,details:details.length,detailsHit:hits(details).length,
    attributed:children.filter(r=>r[1]==='attributed').length,
    hints:Object.keys(records).length,firstSeen:counts.length,completedSlots:slots.length,
    rejected:{...rejected},asOf:when};
}

function update({out,ledger,legacyHomes,legacyOffers,now,outcomes,homepageMerchants}) {
  const today=day(now);
  if(today<'2026-12-16' || today>=freeze) return;
  const current=now.toISOString();
  const study=structuredClone(ledger.yieldStudy || {version:1,start,end,initiatedAt:current,known:[],days:{}});
  if(study.version!==1 || study.start!==start || study.end!==end) throw Error('Study version');
  const known=new Set(study.known);
  const owners=new Map();
  for(const [url,m] of homepageMerchants) {
    if(!researchUrl(url)) continue;
    const k=path(url),name=m?.name?.trim().toLowerCase();
    owners.set(k,name && (!owners.has(k)||owners.get(k)===name)?name:null);
  }
  const bucket=date=>study.days[date]??={records:{},pages:{},rejected:{},slots:[]};
  if(today>=start && today<=end) {
    const slots=bucket(today).slots;
    if(!slots.includes(out.lastSlot)) slots.push(out.lastSlot);
  }
  // Also catch a legacy scan completing between the last slot and midnight.
  const yesterday=day(+now-86400000);
  const seen=new Set();
  for(const [data,offer] of [[legacyHomes,false],[legacyOffers,true],[ledger.websites,false],[ledger.offers,true],
    [out.websites,false],[out.offers,true]]) {
    for(const [url,r] of Object.entries(data)) {
      const ms=Date.parse(r?.checkedAt);
      if(r?.status!=='ok' || !(ms<=+now) || !researchUrl(url)) continue;
      const date=day(ms);
      const deals=r.homepageDeals||r.deals||[];
      if(date<start) {
        if(!ledger.yieldStudy || today<=start) for(const d of deals) if(key(d.id)) known.add(d.id);
        continue;
      }
      if(date>end || date<yesterday || (!offer && !owners.get(path(url)) && !r.recoveryProof)) continue;
      if(seen.has(url+'|'+ms)) continue;
      seen.add(url+'|'+ms);
      const currentDay=bucket(date), id=digest(url);
      const kind=typeOf(url,r,offer);
      const previous=currentDay.pages[id];
      const candidates=deals.filter(d=>key(d.id));
      currentDay.pages[id]=[digest(siteHost(url)),kind,Number(Boolean(candidates.length||previous?.[2]))];
      for(const d of candidates) {
        const record=yieldCandidate(d);
        if(!currentDay.records[d.id]?.at || (record && record.at<currentDay.records[d.id].at))
          currentDay.records[d.id]={...(record||{id:d.id}),type:kind};
      }
      // Only count classified rejections from a new extraction once per
      // receipt. Cached unchanged negatives cannot inflate the totals.
      if(r.rejected && (!r.dailyCache || r.dailyCache.at===r.checkedAt)) {
        const stamp=digest(url+'|'+ms);
        currentDay.counted??={};
        if(!currentDay.counted[stamp]) {
          currentDay.counted[stamp]=1;
          for(const [reason,n] of Object.entries(r.rejected)) if(reasons.has(reason)&&Number.isInteger(n)&&n>0&&n<=999)
            currentDay.rejected[reason]=(currentDay.rejected[reason]||0)+n;
        }
      }
    }
  }
  study.known=[...known].sort();
  const all=new Map(), first=[],byType={};
  const days={};
  for(const date of Object.keys(study.days).sort()) {
    const entry=study.days[date], fresh=[];
    for(const r of Object.values(entry.records)) {
      if(!all.has(r.id) && !known.has(r.id) && r.at && day(Date.parse(r.at))===date
        && !outcomes.knownBefore(r)) fresh.push(r);
      if(!all.has(r.id)) all.set(r.id,r);
    }
    first.push(...fresh);
    for(const record of fresh) (byType[record.type||'unknown']??=[]).push(record);
    if(entry.pages) entry.summary=report(entry,fresh,current);
    // Keep only aggregate page counts after the midnight reconciliation.
    if(date<yesterday) { delete entry.pages; delete entry.counted; }
    entry.summary.firstSeen=fresh.length;
    entry.summary.results=outcomes.count(fresh);
    days[date]=entry.summary;
  }
  study.updatedAt=current;
  const bySource={};
  for(const [type,records] of Object.entries(byType))
    bySource[type]={firstSeen:records.length,results:outcomes.count(records)};
  study.summary={start,end,days,bySource,distinctHints:all.size,firstSeen:first.length,results:outcomes.count(first),
    windowClosed:today>end};
  out.yieldStudy=study;
  out.report.yield={day:days[today]||null,daysRecorded:Object.keys(days).length,firstSeen:first.length,
    results:study.summary.results,windowClosed:today>end,start,end};
}
export function measureYield(options) {
  // A metrics failure must not discard a real read or its Retry-After.
  try { update(options); }
  catch { options.out.report.yield={status:'measurement-unavailable',start,end}; }
}
