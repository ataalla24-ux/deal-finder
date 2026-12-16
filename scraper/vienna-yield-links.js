import { safeSitemapPromotion } from './vienna-yield-sitemap.js';
import { isMap } from './vienna-yield-map-state.js';
import { createHash } from 'node:crypto';
import { canonicalOfferUrl, safeAttributedOfferUrl, safePromotionIndex, sameResearchProof, excludedYieldTarget } from './vienna-merchant-discovery.js';

const digest = value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const ownerKey = m=>digest([m.id,m.sourceUrl,m.name,m.website,m.address,m.postcode]);
const key = u => u.replace(/\/$/,'');
const fresh = (at,now) => Date.parse(at)<=+now && Date.parse(at)>=+now-8*86400000;
function validHint(h,from) {
  if(!h || !Number.isInteger(h.score) || typeof h.url!=='string' || !h.url || excludedYieldTarget(h.url) || key(h.url)===key(from)) return false;
  if(h.kind==='overview') return h.score===60 && safePromotionIndex(h.url,from) && safeAttributedOfferUrl(h.url,from)===h.url;
  if(h.kind==='benefit') return h.score>=90 && h.score<=100 && safeAttributedOfferUrl(h.url,from)===h.url;
  const rank={promotion:75,other:45,low:15};
  return safeAttributedOfferUrl(h.url,from)===h.url && Object.hasOwn(rank,h.kind) && h.score===rank[h.kind] && canonicalOfferUrl(h.url,from)===h.url;
}

// A directory home and two verified intermediate pages can provide links. Never
// renew this observation on a cached response or manufacture a path.
export function linkReceipt(task, page, hints, now) {
  const owner=task.merchant||task.homepageMerchant;
  if(!owner || !Array.isArray(hints) || !hints.length || page.status!==200 || page.url!==task.url
    || task.route || task.centre || task.pinnedFood || (task.linkPath?.through || task.linkPath?.sitemap) || !owner.website) return;
  const targets=hints.slice(0,10).filter(h=>validHint(h,page.url) && key(h.url)!==key(owner.website))
    .map(({url,score,kind})=>({url,score,kind}));
  if(targets.length) {
    const receipt={from:page.url,website:owner.website,owner:ownerKey(owner),at:now.toISOString(),targets};
    return {...receipt,checksum:digest(receipt)};
  }
}
function targets(row,from,m,now) {
  const proof=row?.linkReceipt;
  if(!proof || typeof proof!=='object') return [];
  const {checksum,...receipt}=proof;
  if(proof.owner!==ownerKey(m) || checksum!==digest(receipt) || proof.website!==m.website || proof.from!==from || row.status!=='ok'
    || row.retryAt || row.blocked || row.failureKind || row.centrePage || row.recoveryProof
    || row.httpStatus && row.httpStatus!==200 || row.lastSuccessfulAt!==row.checkedAt
    || !fresh(proof.at,now) || Date.parse(proof.at)>Date.parse(row.checkedAt) || !fresh(row.checkedAt,now)
    || !Array.isArray(proof.targets) || proof.targets.length>10
    || (m.researchSource ? !sameResearchProof(m,row) : row.researchLabel || row.researchWebsite || row.researchReference)) return [];
  return proof.targets.filter(h=>validHint(h,from));
}
function homeHints(site,m,now) {
  const c=site?.coverageLinkEvidence;
  if(site?.policyVersion!==2 || c?.pageUrl!==m.website || c.basis!=='same-merchant-host-response'
    || !fresh(c.observedAt,now) || Date.parse(c.observedAt)>Date.parse(site.checkedAt)
    || !Array.isArray(site.offerUrls) || !Array.isArray(c.offerUrls)) return [];
  return targets(site,m.website,m,now).filter(h=>site.offerUrls.includes(h.url) && c.offerUrls.includes(h.url));
}
export function linkRank(site,merchant,url,now) {
  return homeHints(site,merchant,now).find(h=>h.url===url)?.score||0;
}
// Validate again both at extraction and when routing a review. The proof
// itself cannot authorize a Slack item. Intake replays the current graph.
export function validLinkPath(path,url,website) {
  if(!path || !url || !website || path.website!==website || path.url!==url || path.version!==1
    || safeAttributedOfferUrl(url,website)!==url || key(url)===key(website)) return false;
  if(excludedYieldTarget(url) || Object.keys(path).some(k=>!['url','version','website','via','through','sitemap'].includes(k))) return false;
  if(Object.hasOwn(path,'sitemap')) return isMap(path.sitemap,website) && !Object.hasOwn(path,'via')
    && !Object.hasOwn(path,'through') && safeSitemapPromotion(url,website)===url && canonicalOfferUrl(url,website)===url;
  if(!Object.hasOwn(path,'via')) return !Object.hasOwn(path,'through') && !canonicalOfferUrl(url,website);
  const mid=Object.hasOwn(path,'through')?[path.via,path.through]:[path.via];
  return mid.every(u=>u && safeAttributedOfferUrl(u,website)===u && !excludedYieldTarget(u))
    && new Set([website,url,...mid].map(key)).size===mid.length+2;
}

export function extendedLinks(site,m,now,lookup,admit) {
  const out=new Map(),home=m.website;
  if(!admit(home) || !Array.isArray(site?.offerUrls)) return out;
  const first=homeHints(site,m,now);
  const deeper=[];
  const known=new Set([home,...site.offerUrls].filter(u=>typeof u==='string').map(key));
  for(const hint of first) {
    const url=hint.url;
    if(!admit(url)) continue;
    if(['benefit','overview'].includes(hint.kind) && !canonicalOfferUrl(url,home))
      out.set(url,{linkPath:{version:1,website:home,url},linkScore:hint.score});
    const parent=lookup(url);
    if(!parent || parent.linkPath?.via || parent.linkPath?.sitemap || !Array.isArray(parent.deals)
      || (canonicalOfferUrl(url,home) ? !!parent.linkPath : !validLinkPath(parent.linkPath,url,home))) continue;
    for(const child of targets(parent,url,m,now)) {
      if(!['benefit','promotion','overview'].includes(child.kind) || known.has(key(child.url)) || !admit(child.url)) continue;
      const linkPath={version:1,website:home,via:url,url:child.url};
      if(!validLinkPath(linkPath,child.url,home)) continue;
      if((out.get(child.url)?.linkScore||0)<child.score) out.set(child.url,{linkPath,linkScore:child.score});
      const second=lookup(child.url);
      if(second && Array.isArray(second.deals) && JSON.stringify(second.linkPath)===JSON.stringify(linkPath))
        deeper.push({via:url,through:child.url,second});
    }
  }
  // A third hop must have an explicit benefit and cannot replace a shorter
  // route. Only a fresh, proof-bound read can add a new outgoing edge.
  for(const {via,through,second} of deeper) {
    for(const h of targets(second,through,m,now)) {
      if(h.kind!=='benefit' || known.has(key(h.url)) || out.has(h.url) || !admit(h.url)) continue;
      const linkPath={version:1,website:home,via,through,url:h.url};
      if(validLinkPath(linkPath,h.url,home)) out.set(h.url,{linkPath,linkScore:h.score});
    }
  }
  return new Map([...out].sort((a,b)=>b[1].linkScore-a[1].linkScore || a[0].localeCompare(b[0])));
}
