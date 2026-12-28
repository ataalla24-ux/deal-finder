import { locationKey, researchUrl } from './vienna-location-research.js';
import { canonicalOfferUrl, excludedMerchantPath } from './vienna-merchant-discovery.js';
import { siteHost } from './centre-merchant-pages.js';
import { venueUrl } from './vienna-search-plan.js';
import { hasDirectoryAddress } from './vienna-search-addresses.js';

const day=86400000;
const name=value=>typeof value==='string' ? value.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ') : '';
const uniquePath=url=>url.replace(/\/$/,'');
const list=(items,max)=>Array.isArray(items) && items.length<=max ? items : [];
function time(value) {
  if(typeof value!=='string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) return NaN;
  const n=Date.parse(value);
  const iso=value.includes('.') ? value : value.replace('Z','.000Z');
  return Number.isFinite(n) && new Date(n).toISOString()===iso ? n : NaN;
}
const fresh=(value,now,days=45)=>time(value)<=+now && time(value)>+now-days*day;

// Reject private and active endpoints before matching a public menu/benefit.
// Never strip tracking, credentials or encoded separators to create a target.
const privatePath=/(?:^|[\/._-])(?:wp-admin|wp-json|wp-login|reservier\w*|order\w*|bestell\w*|booking|buchung|shop|tickets?|buy|anmelden|abmelden|konto|einl[oö]e?sen|redeem|download|subscribe|unsubscribe|aktivieren|redirect|track(?:ing)?|signin|signout|signup|oauth2?|auth|sso|register|api|pay|basket)(?=$|[\/._-])/i;
const privateHost=/^(?:www\.)?(?:login|account|admin|shop|auth|private|api|checkout|tracking|orders?|payments?|sso)\./i;
const thirdParty=/(?:^|\.)(?:herold\.at|wko\.at|restaurantguru\.[a-z.]+|opentable\.[a-z.]+|firmenabc\.at|wien\.(?:gv\.at|info)|facebook\.[a-z.]+|youtube\.com|wordpress\.com|openstreetmap\.org|heylink\.me|foodbooking\.com|dish\.co|gutschein\.at|marktguru\.at|nip\.io|sslip\.io|localtest\.me|x\.com|twitter\.com|linkedin\.com|t\.co)$/i;
function publicPage(value) {
  if(!value || researchUrl(value)!==value || value.replace(/%C3%(?:84|96|9C|9F|A4|B6|BC)/ig,'').includes('%')) return false;
  const {hostname,pathname}=new URL(value);
  const path=decodeURIComponent(pathname);
  return !thirdParty.test(hostname) && !privateHost.test(hostname) && !hostname.startsWith('www.www.')
    && !/\/\/|[^/\p{L}\d_.~-]/u.test(path)
    && !/\.(?!html?$|php$|aspx?$)[a-z0-9]{1,10}(?:\/|$)/i.test(path)
    && !privatePath.test(path) && !excludedMerchantPath.test(path.replace(/\/business[-_]lunch(?=\/|$)/i,'/lunch'));
}

export function recoveryMenuUrl(value,website) {
  if(!publicPage(value) || !publicPage(website) || new URL(value).origin!==new URL(website).origin
    || uniquePath(value)===uniquePath(website)) return '';
  const path=decodeURIComponent(new URL(value).pathname);
  return /\/(?:(?:unsere[-_])?speise[-_]?karten?|our[-_]menu|(?:tages|mittags?|wochen|abend|fr[uü]e?hst[uü]e?cks)?[-_]?(?:men[uü]e?s?|karte)|food[-_]?menu|speisen)(?:\.html?|\.php)?\/?$/i.test(path) ? value : '';
}

// Directory snapshots are immutable for one plan. Index ownership once;
// observation dates and successful receipts are checked on every call.
const byDirectory=new WeakMap();
function owners(directory) {
  if(byDirectory.has(directory)) return byDirectory.get(directory);
  const ids=new Map(),hosts=new Map();
  for(const m of directory.merchants) {
    if(!m?.id) continue;
    ids.set(m.id,ids.has(m.id)?null:m);
    if(!m.website || !researchUrl(m.website)) continue;
    const host=siteHost(m.website),label=name(m.name);
    hosts.set(host,hosts.has(host)&&hosts.get(host)!==label?null:label);
  }
  const index={ids,hosts};
  byDirectory.set(directory,index);
  return index;
}

function verifiedHome(merchant,inputs,key,now) {
  const saved=inputs.checks?.entries?.[key], v=saved?.verified;
  if(saved?.status!=='verified' || !v || !fresh(saved.at,now) || !fresh(v.at,now) || time(v.at)>time(saved.at)
    || v.home!==saved.home || !publicPage(v.home) || !publicPage(v.source)
    || new URL(v.home).origin!==new URL(v.source).origin || !venueUrl(v.home,merchant.name)) return '';
  const phone=inputs.phones?.locations?.[merchant.id];
  if((v.basis==='directory-address' && hasDirectoryAddress(merchant,inputs.index))
    || (v.basis==='unique-phone' && phone?.key===key && /^sha256:[a-f0-9]{64}$/.test(phone.digest)
    && v.digest===phone.digest && fresh(inputs.phones.observedAt,now,120))) return v.home;
  return '';
}

function officialHome(merchant,inputs,ref,now) {
  const curated=Array.isArray(inputs.brands) ? inputs.brands : [];
  const brands=curated.filter(b=>[b?.name,...list(b?.aliases,50)].some(alias=>name(alias)===name(merchant.name)));
  if(ref?.reviewed && fresh(inputs.index?.observedAt,now) && ref.reviewed.name===merchant.name) brands.push(ref.reviewed);
  if(brands.length!==1) return '';
  const b=brands[0];
  if(!list(b.kinds,30).includes(merchant.kind) || !publicPage(b.website) || !publicPage(b.proof)
    || siteHost(b.website)!==siteHost(b.proof) || (merchant.brand && ![b.name,...list(b.aliases,50)].some(s=>name(s)===name(merchant.brand)))) return '';
  return b.website;
}

// Only an actual, title-verified, exact-target 200 may sustain a previously
// observed URL. The target state can never introduce a new link. A transient
// failure may retain that proof but must not advance its observation time.
function renewed(receipt,url,target,kind,key,now) {
  const proof=receipt?.recoveryProof;
  return proof?.identity===true && proof.httpStatus===200 && proof.from===url && proof.url===target
    && proof.kind===kind && proof.key===key && fresh(proof.at,now) && proof.at===receipt.lastSuccessfulAt
    && receipt.policyVersion===2 && !receipt.dailyCache && !receipt.centrePage && !receipt.blocked
    && receipt.coverageLinkEvidence?.basis==='same-merchant-host-response'
    && receipt.coverageLinkEvidence.pageUrl===target && receipt.coverageLinkEvidence.observedAt===proof.at
    && fresh(receipt.checkedAt,now) && time(proof.at)<=time(receipt.checkedAt)
    && ((receipt.status==='ok' && receipt.checkedAt===proof.at && !receipt.failureKind && !receipt.retryAt
        && !receipt.dailyHostUntil && (receipt.httpStatus===undefined || receipt.httpStatus===200))
      || (receipt.status==='deferred' && receipt.failureKind==='transient-source-error'
        && ([0,408,425].includes(receipt.httpStatus) || (Number.isInteger(receipt.httpStatus) && receipt.httpStatus>=500 && receipt.httpStatus<=599))));
}

// Propose source URLs only. The scheduler checks holds, ownership by other
// collectors, moderation and quotas. The worker must check robots, identity,
// exact response URL and content anew before accepting any page evidence.
export function recoveryTargets({url,merchant,row,now,inputs={},directory,state={}}={}) {
  if(!inputs || !Array.isArray(directory?.merchants) || !merchant || !name(merchant.name) || url!==merchant.website || !publicPage(url)
    || !/^(?:node|way|relation)\/[1-9]\d*$/.test(merchant.id) || merchant.sourceUrl!=='https://www.openstreetmap.org/'+merchant.id
    || !fresh(merchant.observedAt,now) || merchant.instagramConflict || merchant.addressConflict || row?.policyVersion!==2
    || !['ok','deferred'].includes(row.status) || !(time(row.checkedAt)<=+now)
    || row.blocked || row.centrePage || row.recoveryProof || row.failureKind==='access-paused'
    || [401,403,429].includes(row.httpStatus)) return [];
  const key=locationKey(merchant),host=siteHost(url),{ids,hosts}=owners(directory),current=ids.get(merchant.id);
  if(!current || current.instagramConflict || current.addressConflict || current.website!==url
    || current.sourceUrl!==merchant.sourceUrl || current.observedAt!==merchant.observedAt
    || locationKey(current)!==key || hosts.get(host)!==name(merchant.name)) return [];
  const record=inputs.index?.locations?.[merchant.id];
  const ref=record?.key===key ? record : null;
  if(inputs.checks?.entries?.[key]?.status==='conflict' || ref?.addressConflict
    || (ref?.district && /^1(?:0[1-9]|1\d|2[0-3])0$/.test(merchant.postcode)
    && ref.district!==Number(merchant.postcode.slice(1,3)))) return [];
  const links=row.coverageLinkEvidence;
  const page=links?.pageUrl;
  const observed=links?.basis==='same-merchant-host-response' && publicPage(page) && siteHost(page)===host
    && time(links.observedAt)<=time(row.lastSuccessfulAt) && time(row.lastSuccessfulAt)<=time(row.checkedAt);
  const failed=row.status==='deferred', results=[],seen=new Set([uniquePath(url)]);
  function add(target,kind,at) {
    if(!publicPage(target) || siteHost(target)!==host || seen.has(uniquePath(target)) || !(time(at)<=+now)
      || (!fresh(at,now) && !renewed(state?.[target],url,target,kind,key,now))) return;
    results.push({url:target,kind});
    seen.add(uniquePath(target));
  }
  if(failed && row.permanentWww===true && row.failureKind==='policy-deferred'
    && row.failureDetail==='redirect-www' && ['robots','page'].includes(row.failurePhase)) {
    const changed=new URL(url);
    changed.hostname=changed.hostname.startsWith('www.')?changed.hostname.slice(4):'www.'+changed.hostname;
    add(changed.href,'canonical',row.checkedAt);
  }
  if(failed && observed) add(page,'canonical',links.observedAt);
  if(failed && ([404,410].includes(row.httpStatus) || ['page-unavailable','source-unavailable'].includes(row.failureKind))) {
    const alternatives=new Set([verifiedHome(merchant,inputs,key,now),officialHome(merchant,inputs,ref,now)].filter(Boolean));
    if(alternatives.size===1) add([...alternatives][0],'replacement',merchant.observedAt);
  }
  if(observed) {
    if(failed) for(const target of list(links.offerUrls,10)) {
      if(publicPage(target) && canonicalOfferUrl(target,page)===target) add(target,'offer',links.observedAt);
    }
    for(const target of list(links.menuUrls,3)) {
      if(recoveryMenuUrl(target,page)) add(target,'menu',links.observedAt);
    }
  }
  const hints=inputs.hints, location=hints?.locations?.[merchant.id];
  if(hints?.schemaVersion===1 && location?.key===key && fresh(hints.observedAt,now)) {
    for(const item of list(location.links,8)) {
      if(item?.kind==='menu' && recoveryMenuUrl(item.url,url)) add(item.url,'menu',hints.observedAt);
    }
  }
  return results;
}
