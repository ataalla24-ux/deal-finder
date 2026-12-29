// Provenance only. No imports from this file into the admission path.
// The ordered snapshot fingerprints identify historical batches. They cannot
// prove a page response or that a task was never started.
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {siteHost} from '../scraper/centre-merchant-pages.js';
import {reservationGroups} from '../scraper/vienna-reservation-status.js';
import {listHeldHosts} from './vienna-held-hosts.mjs';

const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const digest=value=>createHash('sha256').update(value).digest('hex');
const snapshot=read(new URL('./vienna-hold-snapshot.json',import.meta.url));
const hasTargets=g=>g.targets>0;
const reference='https://github.com/ataalla24-ux/deal-finder/commit/';

export function historicalHolds(ledger, groups=snapshot.groups, verify) {
  const {held}=reservationGroups(ledger);
  if(held.size!==ledger.unconfirmed.length)throw Error('Repeated Vienna host');
  const history=new Map();
  let start=0, prior=-1;
  for(const g of groups) {
    if(!Number.isSafeInteger(g.slot)||g.slot<=prior||Math.floor(Date.parse(g.reservedAt)/3600000)!==g.slot
       || ![g.claim,g.previous,g.next].every(c=>/^[a-f0-9]{40}$/.test(c))
       || !Number.isSafeInteger(g.count)||g.count<1||!Number.isSafeInteger(g.targets)||g.targets<0
       || g.targets && g.targets<g.count || g.reviewTargets!==undefined && (!g.targets
         || !Array.isArray(g.reviewTargets) || g.reviewTargets.length!==g.count
         || new Set(g.reviewTargets).size!==g.count || g.reviewTargets.some(t=>!/^[a-f0-9]{64}$/.test(t))))
      throw Error('Invalid Vienna audit batch');
    const ids=ledger.unconfirmed.slice(start,start+g.count);
    start+=g.count;
    prior=g.slot;
    // A row disappeared, moved, or was re-reserved. Never guess its new offset.
    if(ids.length!==g.count||digest(JSON.stringify(ids))!==g.digest) {
      if(verify)throw Error('Vienna audit base changed');
      break;
    }
    if(verify) {
      const current=verify(g.claim), previous=verify(g.previous), after=verify(g.next);
      const old=new Set(previous.unconfirmed), newer=new Set(after.unconfirmed);
      const claim=current.reservation, all=current.unconfirmed;
      const owner=new Set(hasTargets(g)?all.slice(-g.targets):all);
      if(current.report?.status!=='reserved'||current.lastSlot!==g.slot||current.reservedAt!==g.reservedAt
        || previous.lastSlot>=g.slot||after.lastSlot<=g.slot|| (claim?.targets?.length??0)!==g.targets
        || (claim && (claim.slot!==g.slot||claim.version!==1||new Set(claim.targets).size!==g.targets))
        || (claim?.hosts && JSON.stringify(claim.hosts)!==JSON.stringify(all.slice(-g.targets)))
        || g.reviewTargets?.some((key,i)=>claim?.targets[all.slice(-g.targets).indexOf(ids[i])]!==key)
        || ids.some(id=>old.has(id)||!owner.has(id)||!newer.has(id)))throw Error('Inconsistent Vienna audit evidence '+g.slot);
    }
    for(const id of ids)history.set(id,g);
  }
  return history;
}

// Run only after publication. Count host-level leads in the already opened
// private queue, not responses. Even an exact URL and same-hour observation
// say nothing about later requests, Retry-After or an authenticated finish.
export function historicalObservationCounts(ledger,rows,now,groups=snapshot.groups) {
  const history=historicalHolds(ledger,groups), {assigned}=reservationGroups(ledger);
  const targets=new Map(), indexes=new Map();
  for(const [host,group] of history) {
    const index=indexes.get(group)??0;
    indexes.set(group,index+1);
    if(group.reviewTargets)targets.set(host,group.reviewTargets[index]);
  }
  const lanes={homepage:'websites',city:'websites',offer:'offers',sitemap:'sitemaps'};
  const sameSlot=new Set(), exact=new Set(), later=new Set(), legacy=new Set();
  for(const row of rows) {
    const item=row?.item;
    if(typeof item?.url!=='string'||row.key!=='page:'+item.url)continue;
    let host;
    try {host=digest(siteHost(item.url));} catch {continue;}
    const batch=history.get(host);
    if(!batch||assigned.has(host))continue;
    const time=Date.parse(item.observedAt||item.checkedAt);
    if(!(time>=Date.parse(batch.reservedAt)&&time<=+now))continue;
    if(Math.floor(time/3600000)!==batch.slot){later.add(host);continue;}
    sameSlot.add(host);
    if(!hasTargets(batch)) legacy.add(host);
    if(Object.hasOwn(lanes,item.kind) && targets.get(host)===digest(JSON.stringify([item.url,lanes[item.kind]])))exact.add(host);
  }
  return {unassignedWithHistory:[...history.keys()].filter(h=>!assigned.has(h)).length,
    sameHourHostHints:sameSlot.size,sameHourTaskHints:exact.size,
    sameHourLegacyHints:legacy.size,laterHostHints:later.size};
}

export function reviewHolds(ledger, directory, events, live, history=historicalHolds(ledger)) {
  const {rows,counts}=listHeldHosts(ledger,directory.merchants);
  const known=new Map(), slots=new Map();
  const hostOf=url=>{try{return siteHost(url);}catch{return '';}};
  for(const m of [...ledger.heldReservations||[],...(ledger.report?.status==='reserved'&&ledger.reservation?[ledger.reservation]:[])]) {
    const ids=m.hosts??ledger.unconfirmed.slice(ledger.unconfirmed.length-m.targets.length);
    m.targets.forEach((key,i)=>{if(!Object.hasOwn(m.resolved||{},key))slots.set(ids[i],m.slot);});
  }
  for(const e of events) {
    const host=hostOf(e.url);
    if(!host||!e.dealId)continue;
    if(!known.has(host))known.set(host,new Set());
    known.get(host).add(e.dealId);
  }
  const visible=new Set(live.map(d=>hostOf(d.url)));
  const found=rows.map(({host,bound})=>{
    const id=digest(host),g=history.get(id),slot=slots.get(id)??g?.slot;
    const type=bound?'assigned':!g?'unknown':hasTargets(g)?'historical-targets':'legacy';
    const action=({assigned:'Privaten Abschluss gegen aktive Zuordnung prüfen',
      'historical-targets':'Zeitfenster rekonstruieren, authentifizierten Beleg mit Ziel vergleichen',
      legacy:'Keine Zielbindung im Altstand. Originalnachweis für Ausführung und Wartefrist erforderlich',
      unknown:'Historie und Zuordnung neu prüfen'})[type];
    return {host,slot,type,priorDeals:known.get(host)?.size||0,live:visible.has(host),action,
      evidence:g?.slot===slot&&g?reference+g.claim:''};
  }).sort((a,b)=>Number(b.live)-Number(a.live)||b.priorDeals-a.priorDeals||a.host.localeCompare(b.host));
  return {counts:{...counts,withHistory:found.filter(x=>x.evidence).length,
    legacy:found.filter(r=>r.type==='legacy').length, historicalTargets:found.filter(r=>r.type==='historical-targets').length,
    withPriorFeedback:found.filter(r=>r.priorDeals).length, withLiveDeal:found.filter(r=>r.live).length},rows:found};
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const ledger=read('source-state/vienna-daily.json');
  const folder=process.argv.indexOf('--verify-history');
  const history=historicalHolds(ledger,snapshot.groups,folder<0?undefined:
    commit=>read(process.argv[folder+1]+'/data-'+commit+'.json'));
  const {counts,rows}=reviewHolds(ledger,read('reviews/vienna-merchant-directory.json'),
    read('docs/deal-review-feedback.json').events,read('docs/deals.json').deals,history);
  if(process.argv.includes('--csv')) {
    const csv=[['Host','Zeitfenster','Belegart','Frühere IDs im Feedback','Im Feed','Prüfschritt bei bestehender Sperre','Reservierungsstand'],
      ...rows.map(r=>[r.host,r.slot,r.type,r.priorDeals,Number(r.live),r.action,r.evidence])];
    process.stdout.write('\uFEFF'+csv.map(r=>r.join(';')).join('\r\n')+'\r\n');
  } else console.log(JSON.stringify(counts));
}
