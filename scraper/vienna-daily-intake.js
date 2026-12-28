import { cityPages, currentCityCards } from './vienna-official-categories.js';
import { isMap, mapRefused, sitemapPlan, robotsWithdrew } from './vienna-yield-map-state.js';
import { addMenuLinks, extendedLinks } from './vienna-yield-links.js';
import { createHash } from 'node:crypto';
import { canonicalHomepageUrl, currentMerchantCandidates, isMerchantWebsiteReview, merchantOfferBrandMatches, merchantPageObservation,
  selectMerchantOfferPages } from './merchant-offer-discovery.js';
import { moderationReasonForDeal } from './deal-moderation-utils.js';
import { merchantCoverageWebsite, sameResearchProof, excludedYieldTarget } from './vienna-merchant-discovery.js';
import { researchLocations, readResearchInputs, researchUrl, siteRestrictions } from './vienna-location-research.js';
import { mergeDaily } from './vienna-daily-plan.js';
import { recoveryRoutes, verifiedRoute } from './vienna-recovery.js';

const day = 86400000;
const calendar=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Vienna'});
const weekday=new Intl.DateTimeFormat('de-AT',{timeZone:'Europe/Vienna',weekday:'long'});
function currentDay(deal,now) {
  const text=deal.evidence?.weekdaySourceText;
  if (deal.validOn && (typeof deal.validOn!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(deal.validOn)
    || !Number.isFinite(Date.parse(deal.validOn))
    || new Date(deal.validOn).toISOString().slice(0,10)!==deal.validOn
    || deal.validOn<calendar.format(now))) return false;
  if (text===undefined) return true;
  return typeof text==='string' && text.startsWith(weekday.format(now)+' ')
    && (!deal.validOn || deal.validOn===calendar.format(now))
    && evidenceTime(deal)>0 && calendar.format(evidenceTime(deal))===calendar.format(now);
}
function key(raw) {
  const clean = merchantCoverageWebsite(raw,'tracking');
  if (!clean) return '';
  const url = new URL(clean);
  return url.hostname.replace(/^www\./,'') + url.pathname.replace(/\/$/,'');
}
const fresh = (at,now,days) => Date.parse(at)<=+now && Date.parse(at)>=+now-days*day;
const evidenceTime = deal => Date.parse(deal?.evidence?.checkedAt) || 0;
const same = (a,b) => a.id===b.id && a.url===b.url && a.brand===b.brand && a.title===b.title && a.evidence?.contentHash===b.evidence?.contentHash
  && a.validFrom===b.validFrom && a.validUntil===b.validUntil && a.validOn===b.validOn
  && a.evidence?.weekdaySourceText===b.evidence?.weekdaySourceText
  && JSON.stringify(a.evidence?.linkPath)===JSON.stringify(b.evidence?.linkPath)
  && a.evidence?.recoveredHomepage===b.evidence?.recoveredHomepage
  && a.evidence?.benefitKind===b.evidence?.benefitKind
  && (!a.evidence?.weekdaySourceText || calendar.format(evidenceTime(a))===calendar.format(evidenceTime(b)));

function pages(data, now) {
  const result = new Map();
  for (const kind of ['websites','offers']) {
    for (const [url,row] of Object.entries(data[kind] || {})) {
      const path=key(url), at=Date.parse(row?.checkedAt);
      if (!path || !(at<=+now)) continue;
      const previous=result.get(path);
      if (!previous || previous.at<at) result.set(path,{kind,url,row,at});
      else if (previous.at===at) previous.ambiguous=true;
    }
  }
  return result;
}

function positive(page,now) {
  const {row,url,kind}=page;
  const list=kind==='websites' ? row.homepageDeals : row.deals;
  if (page.ambiguous || researchUrl(url)!==url || row.status!=='ok' || !fresh(row.checkedAt,now,8)
    || row.retryAt || row.failureKind || row.blocked || row.centrePage || row.retailDeals
    || (row.httpStatus && row.httpStatus!==200) || row.lastSuccessfulAt!==row.checkedAt
    || !Array.isArray(list) || !list.length || list.some(d=>!d?.evidence)
    || (row.offerUrls && !Array.isArray(row.offerUrls))
    || !row.offerHash || merchantPageObservation(row).offerHash!==row.offerHash) return [];
  return kind==='websites' ? currentMerchantCandidates({},now,{[url]:row})
    : currentMerchantCandidates({[url]:row},now);
}

// Narrow the expensive moderation pass to all possible owners of the relevant
// paths. The first pass is only an index. It can never authorize a candidate.
function owners(read,inputs,now,targets,daily,legacy,power,proof) {
  const raw=read('reviews/vienna-merchant-directory.json',{merchants:[]});
  const all=researchLocations(raw,{...inputs,moderation:{}},now);
  for(const m of all.directory.merchants) {
    const host=key(m.website).split('/')[0];
    if(host) proof.hosts.set(host,1+(proof.hosts.get(host)||0));
  }
  const ids=new Set(all.directory.merchants.filter(m=>targets.has(key(m.website))).map(m=>m.id));
  const checked=researchLocations({merchants:raw.merchants.filter(m=>ids.has(m.id))},inputs,now);
  const byPath=new Map();
  for(const merchant of checked.directory.merchants) {
    const meta=checked.info.get(merchant.id);
    if (!meta?.website || meta.reason || meta.conflict) continue;
    const path=key(meta.website);
    if(!byPath.has(path)) byPath.set(path,[]);
    byPath.get(path).push(merchant);
  }
  const proofs=Object.entries(daily.websites||{}).filter(([url,row])=>row?.recoveryProof && targets.has(key(url)));
  if(!proofs.length) return byPath;
  // Rebuild any alternate association from the current directory and source
  // evidence. A URL written to a receipt alone cannot establish ownership.
  for(const [url] of proofs) byPath.delete(key(url));
  const state={...legacy.websites},offerState={...legacy.offers};
  const confirmed=mergeDaily(daily,state,offerState,now);
  const rules=siteRestrictions(state,offerState,power,now,inputs.checks,true);
  const current=researchLocations(raw,inputs,now);
  const routes=recoveryRoutes({directory:current.directory,state,offerState,now,
    inputs:{...inputs,hints:read('reviews/vienna-search-hints.json',{})},allowed:current.allowed});
  const indexed=new Map(current.directory.merchants.map(m=>[m.website,m]));
  for(const [url,row] of proofs) {
    const from=row.recoveryProof.from;
    const route=routes.get(from)?.find(t=>t.url===url);
    const merchant=indexed.get(from);
    if(!route || !merchant || state[url]!==row || !verifiedRoute(route,row,merchant,now)
      || !confirmed(from) || !confirmed(url) || !rules.available(from) || !rules.available(url)
      || (state[from]?.status!=='ok' && Date.parse(state[from]?.checkedAt)>=Date.parse(row.checkedAt))) continue;
    byPath.set(key(url),[{...merchant,website:url}]);
    if(route.kind==='menu' && row.offerHash && Array.isArray(row.offerUrls) && Array.isArray(row.homepageDeals)
      && merchantPageObservation(row).offerHash===row.offerHash && proof.menuReceipt(url)===row)
      proof.menus.set(url,row);
  }
  return byPath;
}

function binding(deal,page,home,byPath,now,proof) {
  const {evidence:e,url}=deal, lead=e.directoryLead;
  const site=home?.row, website=lead?.website;
  const homepage=page.kind==='websites';
  if(Boolean(site?.recoveryProof)!==(e.recoveredHomepage===true)) return false;
  if (!website || home?.url!==website || home.kind!=='websites' || home.ambiguous
    || site.status!=='ok' || site.policyVersion!==2 || site.centrePage || site.retryAt
    || site.lastSuccessfulAt!==site.checkedAt || !fresh(site.checkedAt,now,45)
    || !canonicalHomepageUrl(site.coverageLinkEvidence?.pageUrl,website)
    || site.coverageLinkEvidence?.basis!=='same-merchant-host-response'
    || !fresh(site.coverageLinkEvidence.observedAt,now,45)
    || Date.parse(site.coverageLinkEvidence.observedAt)>home.at
    || homepage!==(e.discoveryPageKind==='homepage') || homepage!==(website===url)
    || !fresh(lead.observedAt,now,45) || Date.parse(lead.observedAt)>evidenceTime(deal)) return false;
  const rows=byPath.get(key(website))||[];
  if(new Set(rows.map(m=>m.name.trim().toLowerCase())).size!==1) return false;
  const merchant=rows.find(m=>m.sourceUrl===lead.sourceUrl && m.name===lead.name && m.website===website
    && (m.address||'')===(lead.address||'') && Date.parse(m.observedAt)>=Date.parse(lead.observedAt));
  if(!merchant || !merchantOfferBrandMatches(merchant,deal)) return false;
  for (const row of [site,page.row]) {
    if (merchant.researchSource ? !sameResearchProof(merchant,row)
      : row.researchLabel || row.researchReference || row.researchWebsite) return false;
  }
  if (homepage) return !e.linkPath;
  if(excludedYieldTarget(url)) return false;
  if (page.row.linkPath || e.linkPath) {
    const menu=proof.menus.get(e.linkPath?.via);
    if(!e.linkPath || (e.linkPath.sitemap && page.row.mapIdentity!==true) || (e.linkPath.through && byPath.has(key(e.linkPath.through))) || byPath.has(key(url)) || (e.linkPath.via && !menu && byPath.has(key(e.linkPath.via)))
      || JSON.stringify(e.linkPath)!==JSON.stringify(page.row.linkPath)
      || site.recoveryProof || !site.offerHash || merchantPageObservation(site).offerHash!==site.offerHash) return false;
    const available=(u,xml=false)=>proof.available(u,merchant,xml);
    const singleHost=proof.hosts.get(key(website).split('/')[0])===1;
    const extras=extendedLinks(site,merchant,now,proof.parent,available,singleHost);
    if(menu) addMenuLinks(extras,site,merchant,menu,now,available);
    if(e.linkPath.sitemap && !extras.has(url) && singleHost) {
      const maps=sitemapPlan({site,m:merchant,now,maps:proof.maps,admit:available});
      if(maps.links.has(url)) extras.set(url,maps.links.get(url));
    }
    const expected=extras.get(url);
    if(!expected || JSON.stringify(expected.linkPath)!==JSON.stringify(e.linkPath)) return false;
    return selectMerchantOfferPages({merchants:[merchant]},{[website]:site},{},now,0,proof.power,[],
      {daily:true,extensions:()=>extras,allowPage:u=>u===url}).some(t=>t.linkPath);
  }
  // Reuse the normal offer link and chain rules, without queue competition.
  if (!Array.isArray(site.offerUrls) || !Array.isArray(site.coverageLinkEvidence.offerUrls)) return false;
  const source={...site,offerUrls:site.offerUrls.filter(u=>site.coverageLinkEvidence.offerUrls.includes(u))};
  return selectMerchantOfferPages({merchants:[merchant]},{[website]:source},{},now,5,{},[],
    {allowPage:u=>u===url}).length===1;
}

// Read-only overlay for the ordinary Slack review queue. Never publish from
// here. A newer refusal or empty read also supersedes an older positive page.
export function dailyIntake({pending,daily,now,read,awaitingDelivery=()=>false}) {
  // Never replay an official card from an older pending snapshot.
  pending=pending.filter(d=>d.evidence?.extractionMethod!=='vienna-official-card'
    && !String(d.id).startsWith('vienna-official-') && !String(d.originSource).startsWith('vienna-official-'));
  if (daily?.version!==1) return pending.filter(d=>!d.evidence?.linkPath);
  const changed=pages(daily,now);
  const mapHolds=new Set(Object.entries(daily.sitemaps||{}).filter(([,row])=>mapRefused(row,now)).map(([u])=>key(u).split('/')[0]));
  if (!changed.size && !mapHolds.size && !daily.unconfirmed?.length && !daily.robotsDenials) return pending.filter(d=>!d.evidence?.linkPath);
  const legacy={websites:read('reviews/vienna-merchant-website-state.json',{}),
    offers:read('reviews/vienna-merchant-offer-state.json',{})};
  const previous=pages(legacy,now);
  for(const [k,page] of changed) if (previous.get(k)?.at>=page.at) changed.delete(k);
  if(!changed.size && !mapHolds.size && !daily.unconfirmed?.length && !daily.robotsDenials) return pending.filter(d=>!d.evidence?.linkPath);
  const inputs=readResearchInputs(read);
  const power=read('docs/power-scraper-report.json',{});
  const blocked=[legacy,daily].map(state=>siteRestrictions(state.websites||{},state.offers||{},power,now,inputs.checks));
  const uncertain=new Set(daily.unconfirmed||[]);
  const paused=url=>Boolean(key(url)) && (robotsWithdrew(daily,url) || mapHolds.has(key(url).split('/')[0]) || blocked.some(r=>r.paused(url))
    || uncertain.has(createHash('sha256').update(key(url).split('/')[0]).digest('hex')));
  const barriers=[legacy,daily].map(s=>siteRestrictions(s.websites||{},s.offers||{},power,now,inputs.checks,true));
  const proof={power,hosts:new Map(),maps:daily.sitemaps||{},menus:new Map(),
    menuReceipt:u=>{
      const p=changed.get(key(u));
      if(p?.kind==='websites' && !p.ambiguous && p.url===u) return p.row;
    },
    available:(u,m,xml)=>(xml?isMap(u,m.website):researchUrl(u)===u && !excludedYieldTarget(u)) && !paused(u) && barriers.every(r=>r.available(u))
      && !moderationReasonForDeal({brand:m.name,url:u},inputs.moderation),
    parent:u=>{
      const p=changed.get(key(u));
      if(p?.kind!=='offers' || p.url!==u || p.ambiguous || !p.row.offerHash || !Array.isArray(p.row.deals)
        || merchantPageObservation(p.row).offerHash!==p.row.offerHash) return;
      return p.row;
    }};
  const stale=new Map(),output=new Map(),recheck=[];
  for (const deal of pending) {
    // Extended items must be reconstructed from current daily evidence even
    // when an older copy already exists in the ordinary pending file.
    if(deal.evidence?.linkPath) continue;
    const lead=deal.evidence?.directoryLead;
    const ordinary=deal.originSource==='vienna-merchant-website' && !deal.evidence?.merchantLeadSource
      && lead?.sourceUrl!==lead?.website;
    if (ordinary && (paused(deal.url) || paused(lead?.website))) continue;
    const page=changed.get(key(deal.url)), home=changed.get(key(lead?.website));
    if(ordinary && home && home.row.status!=='ok' && home.at>=evidenceTime(deal)) continue;
    // A changed homepage can remove the only evidence for an offer link
    // even if the offer page itself was not visited in this batch.
    if (ordinary && !page && home && home.at>=evidenceTime(deal) && deal.url!==lead.website) {
      const prior=previous.get(key(deal.url));
      if(prior?.kind==='offers') recheck.push({deal,page:prior});
      continue;
    }
    const target=ordinary && page && page.at>=evidenceTime(deal) ? stale : output;
    if (!target.has(deal.id) || evidenceTime(target.get(deal.id))<evidenceTime(deal)) target.set(deal.id,deal);
  }
  const candidates=[],targets=new Set();
  function consider(deal,page) {
    const e=deal.evidence, website=e.directoryLead?.website;
    if (!website || !key(website) || paused(website) || page.url!==deal.url || evidenceTime(deal)>page.at
      || !/^merchant-web-[0-9a-f]{20}$/.test(deal.id) || !/^[a-f0-9]{64}$/.test(e.contentHash)
      || deal.reviewRequired!==true || deal.approvedAt || deal.slackTs || e.merchantLeadSource
      || (deal.validUntil && !Number.isFinite(Date.parse(deal.validUntil)))
      || !currentDay(deal,now) || !isMerchantWebsiteReview(deal,now) || !Array.isArray(inputs.moderation?.blockedUrls)
      || moderationReasonForDeal(deal,inputs.moderation)) return;
    if (key(page.url)==='akakiko.at/angebot' && page.url!=='https://akakiko.at/angebot') return;
    targets.add(key(website));
    if(e.linkPath) {
      targets.add(key(deal.url));
      if(e.linkPath.via) targets.add(key(e.linkPath.via));
      if(e.linkPath.through) targets.add(key(e.linkPath.through));
    }
    candidates.push({deal,page});
  }
  for(const {deal,page} of recheck) {
    if (positive(page,now).some(d=>same(deal,d) && evidenceTime(d)===evidenceTime(deal))) consider(deal,page);
  }
  for(const page of changed.values()) {
    if (paused(page.url)) continue;
    for(const deal of positive(page,now)) consider(deal,page);
  }
  if(Array.isArray(inputs.moderation?.blockedUrls) && Array.isArray(inputs.moderation?.hiddenDeals)) {
    for(const source of cityPages) {
      const page=changed.get(key(source.url));
      if(page?.kind!=='websites' || page.url!==source.url || page.ambiguous || !proof.available(source.url,source)) continue;
      for(const d of currentCityCards(source,page.row,now)) {
        if(!moderationReasonForDeal(d,inputs.moderation)) output.set(d.id,d);
      }
    }
  }
  if (!targets.size) return [...output.values()];
  const byPath=owners(read,inputs,now,targets,daily,legacy,power,proof);
  for(const {deal,page} of candidates) {
    const path=key(deal.evidence.directoryLead.website);
    if(!binding(deal,page,changed.get(path)||previous.get(path),byPath,now,proof)) continue;
    const old=stale.get(deal.id), current=output.get(deal.id);
    if (current && (current.url!==deal.url || evidenceTime(current)>=evidenceTime(deal))) continue;
    const before=previous.get(key(deal.url))?.row;
    const unchanged=(before?.homepageDeals||before?.deals||[]).some(prior=>same(deal,prior));
    if (!old && unchanged && changed.has(key(deal.url)) && !awaitingDelivery(deal)) continue;
    if (old && !same(old,deal) && evidenceTime(old)>evidenceTime(deal)) continue;
    if (old && same(old,deal)) {
      if(currentDay(old,now) && isMerchantWebsiteReview(old,now) && old.reviewRequired===true && !old.approvedAt && !old.slackTs
        && !moderationReasonForDeal(old,inputs.moderation)
        && binding(old,page,changed.get(path)||previous.get(path),byPath,now,proof)) output.set(old.id,old);
    } else output.set(deal.id,deal);
  }
  return [...output.values()];
}
