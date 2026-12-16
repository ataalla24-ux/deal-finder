import { createHash } from 'node:crypto';
import { canonicalOfferUrl, safeAttributedOfferUrl, safePromotionIndex, sameResearchProof } from './vienna-merchant-discovery.js';

const digest = value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const ownerKey = m=>digest([m.id,m.sourceUrl,m.name,m.website,m.address,m.postcode]);
const key = u => u.replace(/\/$/,'');
const fresh = (at,now) => Date.parse(at)<=+now && Date.parse(at)>=+now-8*86400000;
function validHint(h,from) {
  if(!h || !Number.isInteger(h.score) || typeof h.url!=='string' || !h.url || key(h.url)===key(from)) return false;
  if(h.kind==='overview') return h.score===60 && safePromotionIndex(h.url,from) && safeAttributedOfferUrl(h.url,from)===h.url;
  if(h.kind==='benefit') return h.score>=90 && h.score<=100 && safeAttributedOfferUrl(h.url,from)===h.url;
  const rank={promotion:75,other:45,low:15};
  return safeAttributedOfferUrl(h.url,from)===h.url && Object.hasOwn(rank,h.kind) && h.score===rank[h.kind] && canonicalOfferUrl(h.url,from)===h.url;
}

// Only directory homes and their first-level pages can provide links. Never
// renew this observation on a cached response or manufacture a path.
export function linkReceipt(task, page, hints, now) {
  const owner=task.merchant||task.homepageMerchant;
  if(!owner || !Array.isArray(hints) || !hints.length || page.status!==200 || page.url!==task.url
    || task.route || task.centre || task.pinnedFood || task.linkPath?.via || !owner.website) return;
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
  if(!Object.hasOwn(path,'via')) return !canonicalOfferUrl(url,website);
  return Boolean(path.via && safeAttributedOfferUrl(path.via,website)===path.via
    && key(path.via)!==key(website) && key(path.via)!==key(url));
}

export function extendedLinks(site,m,now,lookup,admit) {
  const out=new Map(),home=m.website;
  if(!admit(home) || !Array.isArray(site?.offerUrls)) return out;
  const first=homeHints(site,m,now);
  const known=new Set([home,...site.offerUrls].filter(u=>typeof u==='string').map(key));
  for(const hint of first) {
    const url=hint.url;
    if(!admit(url)) continue;
    if(['benefit','overview'].includes(hint.kind) && !canonicalOfferUrl(url,home))
      out.set(url,{linkPath:{version:1,website:home,url},linkScore:hint.score});
    const parent=lookup(url);
    if(!parent || parent.linkPath?.via || !Array.isArray(parent.deals)
      || (canonicalOfferUrl(url,home) ? !!parent.linkPath : !validLinkPath(parent.linkPath,url,home))) continue;
    for(const child of targets(parent,url,m,now)) {
      if(!['benefit','promotion'].includes(child.kind) || known.has(key(child.url)) || !admit(child.url)) continue;
      const linkPath={version:1,website:home,via:url,url:child.url};
      if(!validLinkPath(linkPath,child.url,home)) continue;
      if((out.get(child.url)?.linkScore||0)<child.score) out.set(child.url,{linkPath,linkScore:child.score});
    }
  }
  return new Map([...out].sort((a,b)=>b[1].linkScore-a[1].linkScore || a[0].localeCompare(b[0])).slice(0,10));
}
