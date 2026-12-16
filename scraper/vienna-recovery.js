import { siteHost } from './centre-merchant-pages.js';
import { locationKey, researchUrl } from './vienna-location-research.js';
import { recoveryTargets } from './vienna-recovery-targets.js';

const key=url=>siteHost(url)+new URL(url).pathname.replace(/\/$/,'');
const age=45*86400000;

// A proposed address is neither a successful read nor a directory edit.
// Compute the same association again from current inputs before Slack intake.
export function recoveryRoutes({directory,state,offerState,inputs,now,allowed}) {
  const sources=new Map(),claimed=new Map(),routes=new Map();
  const offerPaths=new Set(Object.keys(offerState).filter(u=>researchUrl(u)).map(key));
  for (const owner of directory.merchants||[]) {
    const url=researchUrl(owner.website);
    if (!url) continue;
    const k=key(url);
    sources.set(k,sources.has(k)?null:owner);
  }
  for(const [k,owner] of sources) {
    if(!owner || owner.researchSource || owner.instagramConflict || !owner.id || !owner.name) continue;
    const from=owner.website, row=state[from];
    if(!row || !['ok','deferred'].includes(row.status) || row.centrePage || row.recoveryProof
      || !(Date.parse(owner.observedAt)>=+now-age && Date.parse(owner.observedAt)<=+now)
      || !allowed(from,owner)) continue;
    const candidates=recoveryTargets({url:from,merchant:owner,row,now,inputs,directory,state});
    for(const {url,kind} of candidates) {
      if(!['canonical','replacement','menu','offer'].includes(kind) || !url || url===from
        || researchUrl(url)!==url || siteHost(from)!==siteHost(url) || !allowed(url,owner)) continue;
      const path=key(url);
      if ((path!==k && sources.has(path)) || offerPaths.has(path)
        || state[url]?.centrePage || (state[url]?.recoveryProof && state[url].recoveryProof.from!==from)) continue;
      if(!routes.has(from)) routes.set(from,[]);
      routes.get(from).push({from,url,kind,key:locationKey(owner)});
      claimed.set(path,claimed.has(path) && claimed.get(path)!==from?null:from);
    }
  }
  for(const [from,choices] of routes) {
    const unique=choices.filter(t=>claimed.get(key(t.url))===from);
    if(unique.length) routes.set(from,unique);
    else routes.delete(from);
  }
  return routes;
}

// Only the exact page with a fresh, directly observed merchant identity is
// eligible. No redirect, cached response or original-page evidence is copied.
export function verifiedRoute(route,row,owner,now) {
  const proof=row?.recoveryProof;
  return !!proof && row.status==='ok' && row.policyVersion===2 && !row.retryAt && !row.dailyHostUntil
    && !row.blocked && !row.failureKind && !row.centrePage && !row.dailyCache
    && proof.identity===true && proof.httpStatus===200 && proof.at===row.checkedAt
    && row.checkedAt===row.lastSuccessfulAt && row.coverageLinkEvidence?.pageUrl===route.url
    && row.coverageLinkEvidence.basis==='same-merchant-host-response' && row.coverageLinkEvidence.observedAt===proof.at
    && Date.parse(proof.at)<=+now && Date.parse(proof.at)>=+now-age
    && route.key===locationKey(owner) && proof.key===route.key && proof.kind===route.kind
    && proof.url===route.url && proof.from===owner.website && route.from===owner.website;
}
