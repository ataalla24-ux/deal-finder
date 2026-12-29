// Fixed, read-only audit of cumulative pre-binding Vienna journals. No admission,
// merging, retries, or output of individual records. Use only the normal reader.
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {discoveryContentHash,loadDiscoveryState} from '../../scraper/discovery-work-state.js';

const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const hash=s=>createHash('sha256').update(s).digest('hex');
const valid=s=>typeof s==='string' && /^[a-f0-9]{64}$/.test(s);
const check=v=>{if(!v)throw Error('Invalid archive evidence');};
function unique(ids) {
  check(Array.isArray(ids) && ids.every(valid) && new Set(ids).size===ids.length);
  return new Set(ids);
}

// Later reservations can immediately reuse a completed host. Strip that exact
// new suffix before calculating the first recovery, not the current hold count.
export function plan(row,group,before,claim,after) {
  const r=claim.reservation, n=row.targets, next=after.reservation;
  check(row.slot===group.slot && row.reservedAt===group.reservedAt
    && ['previous','claim','next','targets'].every(k=>row[k]===group[k])
    && before.lastSlot<row.slot && row.slot===claim.lastSlot && claim.lastSlot<after.lastSlot
    && claim.reservedAt===row.reservedAt && claim.report.status==='reserved' && after.report.status==='reserved'
    && r.version===1 && r.slot===row.slot && String(r.owner)===row.owner && r.attempt===row.attempt
    && next.version===1 && next.slot===after.lastSlot && Number.isSafeInteger(n) && n>0);
  const old=unique(before.unconfirmed);
  check(unique(r.targets).size===n && unique(claim.unconfirmed).size>=n);
  const hosts=claim.unconfirmed.slice(-n);
  check(hosts.every(h=>!old.has(h)));
  const m=unique(next.targets).size;
  check(m>0 && unique(after.unconfirmed).size>=m);
  const retained=new Set(after.unconfirmed.slice(0,-m)), fresh=new Set(after.unconfirmed.slice(-m));
  const recovered=new Set(r.targets.filter((_,i)=>!retained.has(hosts[i])));
  const held=unique(group.reviewTargets);
  const remaining=hosts.filter((_,i)=>held.has(r.targets[i]));
  check(recovered.size===row.alreadyRecovered && after.lastRecovery.slot===row.slot
    && after.lastRecovery.recovered===recovered.size && after.lastRecovery.uncertain===n-recovered.size
    && hosts.filter(h=>fresh.has(h)).length===row.immediatelyReservedAgain
    && remaining.length===held.size && held.size===group.count && held.size===row.stillHeld
    && remaining.every(h=>retained.has(h)) && hash(JSON.stringify(remaining))===group.digest
    && held.size+row.laterReleased+recovered.size===n);
  return {r,hosts,held,recovered,claimHash:discoveryContentHash(claim),claim};
}

function receipts({r,hosts,claim,claimHash},journal) {
  check(journal?.version===1 && journal.slot===r.slot && journal.claim===claimHash
    && journal.completed && typeof journal.completed==='object' && !Array.isArray(journal.completed)
    && journal.binding===undefined && journal.neverStarted===undefined && journal.interruptedAt===undefined);
  const found=new Map();
  for(const [key,record] of Object.entries(journal.completed)) {
    const i=r.targets.indexOf(key), {url,lane,row}=record;
    check(i>=0 && ['offers','websites','sitemaps'].includes(lane) && typeof url==='string'
      && hash(JSON.stringify([url,lane]))===key && hash(new URL(url).hostname.replace(/^www\./,''))===hosts[i]
      && ['ok','deferred'].includes(row.status) && Date.parse(row.checkedAt)>=Date.parse(claim.reservedAt)
      && Date.parse(row.checkedAt)<=Date.now()
      && (row.status!=='deferred' || Date.parse(row.retryAt)>=Date.parse(row.checkedAt))
      && (!claim[lane]?.[url] || Date.parse(claim[lane][url].checkedAt)<Date.parse(row.checkedAt)));
    found.set(key,discoveryContentHash(record));
  }
  return found;
}

export function compare(p,prior,last) {
  const latest=receipts(p,last);
  check(latest.size===p.recovered.size && [...p.recovered].every(k=>latest.has(k)));
  const missing=new Set(), conflicts=new Set(), extraHeld=new Set();
  let examined=0;
  for(const earlier of prior) {
    for(const [k,digest] of receipts(p,earlier)) {
      examined++;
      if(!latest.has(k)) {
        missing.add(k);
        if(p.held.has(k))extraHeld.add(k);
      } else if(latest.get(k)!==digest)conflicts.add(k);
    }
  }
  return {earlierEntries:examined,missing:missing.size,conflicts:conflicts.size,extraHeld:extraHeld.size};
}

export function audit(root,verify=true) {
  const claims=read(new URL('./claims.json',import.meta.url));
  const {groups}=read(new URL('../vienna-hold-snapshot.json',import.meta.url));
  const ledger=sha=>read(join(root,sha,'source-state/vienna-daily.json'));
  const load=sha=>loadDiscoveryState('vienna-websites',{root:join(root,sha)})?.completion;
  const counts={groups:0,earlier:0,alreadyRecovered:0,stillHeld:0};
  check(new Set(claims.flatMap(c=>[c.latest,...c.earlier])).size===17);
  for(const row of claims) {
    const p=plan(row,groups.find(g=>g.slot===row.slot),ledger(row.previous),ledger(row.claim),ledger(row.next));
    counts.groups++;
    counts.earlier+=row.earlier.length;
    counts.alreadyRecovered+=p.recovered.size;
    counts.stillHeld+=p.held.size;
    if(verify) {
      const result=compare(p,row.earlier.map(load),load(row.latest));
      for(const [k,v] of Object.entries(result))counts[k]=(counts[k]??0)+v;
    }
  }
  check(counts.groups===8 && counts.earlier===9 && counts.alreadyRecovered===174 && counts.stillHeld===124);
  return {...counts,authenticated:verify};
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const result=audit(process.argv[2],process.argv[3]!=='--public-only');
    console.log(JSON.stringify(result));
    if(result.missing || result.conflicts)process.exitCode=1;
  } catch {
    // Historical records and parser exceptions may contain private material.
    console.error('Archivvergleich unvollständig. Keine Freigabe.');
    process.exitCode=1;
  }
}
