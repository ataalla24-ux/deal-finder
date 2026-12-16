import {createHash} from 'node:crypto';
import {merchantCoverageWebsite,canonicalOfferUrl,safeAttributedOfferUrl,excludedYieldTarget} from './vienna-merchant-discovery.js';
import {safeSitemapPromotion,safeSitemapUrl,sitemapForRobots,parseYieldSitemapDocument} from './vienna-yield-sitemap.js';

const day=86400000;
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const owner=m=>digest([m.id,m.name,m.sourceUrl,m.website,m.address,m.postcode]);
const seal=data=>({...data,checksum:digest(data)});
const same=(data,m,now)=>{
  if(!data || typeof data!=='object' || data.owner!==owner(m) || data.home!==m.website
    || !(Date.parse(data.at)<=+now && Date.parse(data.at)>+now-7*day)) return false;
  const {checksum,...proof}=data;
  return checksum===digest(proof);
};
export const isMap=(u,home)=>!!u && !!home && safeSitemapUrl(u,home)===u;
export function mapDeclaration(robots,m,now) {
  if(!m || m.researchSource || !m.id || robots.status!==200) return;
  const url=sitemapForRobots(robots.body,m.website);
  if(isMap(url,m.website)) return seal({home:m.website,url,at:now.toISOString(),owner:owner(m)});
}
export function mapRefused(row,now) {
  return Boolean(row?.dailyHostUntil && !(Date.parse(row.dailyHostUntil)<=+now)
    || [401,403,429].includes(row?.httpStatus) && (!(Date.parse(row.checkedAt)+14*day<=+now)
    || !(Date.parse(row.retryAt)<=+now)));
}

export function readMapPage(task,page,now) {
  const {url,merchant:m,sitemap}=task;
  if(page.url!==url || !isMap(url,m.website) || page.status!==200
    || /(?:^|[:,\s])(?:none|nofollow)(?=$|[,\s])/i.test(page.headers['x-robots-tag']||'')) throw Error('Sitemap deferred');
  const doc=parseYieldSitemapDocument(page,m.website);
  if(doc.kind==='index' && sitemap.root!==url) throw Error('Nested sitemap deferred');
  const at=now.toISOString();
  const proof=seal({owner:owner(m),home:m.website,root:sitemap.root,url,at,
    children:doc.kind==='index'?doc.children.filter(child=>child!==url).slice(0,3):[],
    urls:doc.kind==='urlset'?doc.hints.slice(0,10).map(h=>h.url):[]});
  return {status:'ok',checkedAt:at,lastSuccessfulAt:at,proof};
}

// An XML file is never a merchant page, never a successful HTML scan and
// never a source of deal text. Its tasks share the same reservation and host.
export function sitemapPlan({site,m,now,maps,admit,targets=true}) {
  const result={tasks:[],links:new Map()};
  const home=m.website, source=site?.mapSource;
  if(!source || m.researchSource || !m.id || !same(source,m,now)
    || site.status!=='ok' || site.checkedAt!==site.lastSuccessfulAt || site.policyVersion!==2
    || site.retryAt || site.blocked || site.recoveryProof || site.centrePage || site.failureKind
    || site.coverageLinkEvidence?.basis!=='same-merchant-host-response' || site.coverageLinkEvidence?.pageUrl!==home
    || !(Date.parse(site.checkedAt)<=+now && Date.parse(source.at)<=Date.parse(site.checkedAt))
    || !isMap(source.url,home) || !admit(home,false)) return result;
  const root=source.url;
  const known=new Set([home,...(Array.isArray(site.offerUrls)?site.offerUrls:[])].filter(u=>typeof u==='string').map(u=>u.replace(/\/$/,'')));
  function visit(url,parent) {
    if(!isMap(url,home) || !admit(url,true)) return;
    const row=maps[url],proof=row?.proof;
    if(row?.status==='deferred' && !(Date.parse(row.retryAt)<=+now)) return;
    if(row && (!(Date.parse(row.checkedAt)<=+now) || mapRefused(row,now))) return;
    if(!row || (row.status==='deferred' || Date.parse(row.checkedAt)<=+now-7*day)) {
      result.tasks.push({url,merchant:m,sitemap:{root},checkedAt:row?.checkedAt||''});
      return;
    }
    if(row.status!=='ok' || row.retryAt || row.failureKind || row.blocked || !same(proof,m,now)
      || proof.url!==url || proof.root!==root || proof.at!==row.checkedAt || row.lastSuccessfulAt!==proof.at
      || !Array.isArray(proof.urls) || proof.urls.length>10 || !Array.isArray(proof.children) || proof.children.length>3
      || (proof.children.length && (parent || proof.urls.length))) return;
    for(const child of new Set(proof.children)) if(child!==url) visit(child,url);
    if(!targets) return;
    for(const dest of proof.urls) {
      if(result.links.size>=10 || typeof dest!=='string' || !dest || known.has(dest.replace(/\/$/,''))
        || safeSitemapPromotion(dest,home)!==dest || canonicalOfferUrl(dest,home)!==dest || safeAttributedOfferUrl(dest,home)!==dest || excludedYieldTarget(dest)
        || !admit(dest,false)) continue;
      result.links.set(dest,{linkPath:{version:1,website:home,url:dest,sitemap:url},sitemapRoot:root,linkScore:75});
    }
  }
  visit(root);
  return result;
}

// A newer successful robots read on the same origin can withdraw an old
// parent, sitemap or target. Keep only denials for known URLs, no robots text.
// These veto reuse only. Every future request still checks robots afresh.
export function currentRobots(ledger,state,offers) {
  const policies={...ledger.robotsDenials},known=new Map();
  for(const rows of [state,offers,ledger.sitemaps||{}]) for(const u of Object.keys(rows)) {
    if(!merchantCoverageWebsite(u)) continue;
    const origin=new URL(u).origin;
    if(!known.has(origin)) known.set(origin,new Set());
    known.get(origin).add(u);
  }
  return {policies,observe(url,robots,allows) {
    const origin=new URL(url).origin;
    const denied=[];
    for(const u of known.get(origin)||[]) {
      const root=ledger.sitemaps?.[u]?.proof?.root;
      if((robots.status===200 && !allows(u))
        || (root && (robots.status!==200 || sitemapForRobots(robots.body,origin+'/')!==root))) denied.push(digest(u));
    }
    if(denied.length) policies[origin]=denied;
    else delete policies[origin];
  }};
}
export function robotsWithdrew(ledger,url) {
  if(!ledger.robotsDenials || !merchantCoverageWebsite(url)) return false;
  const deny=ledger.robotsDenials[new URL(url).origin];
  return !!deny && (!Array.isArray(deny) || deny.includes(digest(url)));
}
