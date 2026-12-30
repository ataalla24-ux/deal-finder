import { districtOrder } from './vienna-district-rotation.js';
import { createHash } from 'node:crypto';
import { load } from 'cheerio';
import { merchantCoverageWebsite, merchantCoverageProfile, merchantProfileEvidence, sameResearchProof } from './vienna-merchant-discovery.js';
import { merchantPageDueAt } from './merchant-offer-discovery.js';
import { moderationReasonForDeal } from './deal-moderation-utils.js';

const day = 86400000;
const viennaDay = new Intl.DateTimeFormat('sv-SE', { timeZone:'Europe/Vienna' });
const nameKey = s => String(s || '').normalize('NFKC').toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g,' ').trim();
const words=s=>nameKey(s).normalize('NFKD').replace(/\p{M}/gu,'').replace(/ß/g,'ss').replace(/[^\p{L}\d]+/gu,' ').trim();
const placeKey=s=>words(s).replace(/\b(restaurants?|cafe|kaffeehaus|bistro|bar|pizzeria|ristorante|eissalon|eis|gasthaus|wien|vienna|imbiss|backerei|konditorei|the|pub|gastwirtschaft|gmbh|gesmbh|kg|og|wiener)\b/g,'').replace(/\s+/g,'');
const host = url => new URL(url).hostname.replace(/^www\./,'');
const pathKey = url => host(url) + new URL(url).pathname.replace(/\/$/,'');
const fresh = (date,now,days=45) => Date.parse(date) <= +now && Date.parse(date) >= +now - days * day;
const districtCode = postcode => /^1(?:0[1-9]|1\d|2[0-3])0$/.test(postcode) ? Number(postcode.slice(1,3)) : 0;
const directoryId = row => /^(?:node|way|relation)\/[1-9]\d*$/.test(row.id)
  && row.sourceUrl === 'https://www.openstreetmap.org/' + row.id;
export function locationKey(row) {
  return createHash('sha256').update(JSON.stringify([row.id,row.name,row.kind,row.address,row.postcode])).digest('hex').slice(0,20);
}

// A new OSM object is an opportunity to investigate, never proof of a launch.
export function markDirectoryChanges(previous, next) {
  const prior = new Map((previous?.merchants || []).map(row=>[row.id,row]));
  if (!prior.size) return next;
  for (const row of next.merchants) {
    const old = prior.get(row.id);
    if (!old || nameKey(old.name) !== nameKey(row.name)) {
      row.firstObservedAt = next.generatedAt;
      row.directoryChange = old ? 'name-changed' : 'new-entry';
    } else if (old.firstObservedAt && old.directoryChange) {
      row.firstObservedAt = old.firstObservedAt;
      row.directoryChange = old.directoryChange;
    }
  }
  return next;
}

const excluded = /(^|\.)(?:westfield\.[a-z.]+|4sq\.com|business\.site|instagr\.am|foursquare\.com|linktr\.ee|goo\.gl|resmio\.com|booking\.com|eatbu\.com|quandoo\.at|tripadvisor\.[a-z.]+|uber(?:eats)?\.com|falstaff\.[a-z.]+|eventlocations\.com|falter\.at|tupalo\.com|speisekarte\.[a-z.]+|yelp\.[a-z.]+|t\.me|bit\.ly)$/i;
export function researchUrl(raw) {
  const url=merchantCoverageWebsite(raw);
  if (!url || excluded.test(host(url)) || /(?:\.pdf|\.xml|\.zip|\.png|\.jpg|\.mp4)$/i.test(url)) return '';
  return url;
}

function schedulingFlags(row, now) {
  const opening = Date.parse(row.openingDate);
  const localDay = Date.parse(viennaDay.format(now));
  if (/^\d{4}-\d\d-\d\d$/.test(row.openingDate) && Number.isFinite(opening)
    && new Date(opening).toISOString().slice(0,10) === row.openingDate
    && opening >= localDay-14*day && opening <= localDay+14*day) return 'opening-date';
  if (['new-entry','name-changed'].includes(row.directoryChange) && fresh(row.firstObservedAt,now,14)) return row.directoryChange;
  return '';
}

export function readResearchInputs(read) {
  return {
    index:read('reviews/vienna-place-index.json',{}),
    brands:read('reviews/vienna-brand-websites.json',[]),
    moderation:read('docs/deal-moderation.json',{}),
    registry:read('docs/instagram-merchant-registry.json',{}),
    checks:read('source-state/vienna-search-checks.json',{version:1,entries:{}}),
    phones:read('reviews/vienna-search-phones.json',{}),
  };
}

// A read-only overlay. No mutations to map pins, OSM, approval or location proof.
export function researchLocations(directory, inputs, now) {
  const {index={},brands=[],moderation={},registry={}}=inputs;
  const eligible = Date.parse(index.observedAt) <= +now;
  const byName=new Map(), info=new Map();
  for (const b of brands) {
    const url=researchUrl(b.website);
    if (!url || !researchUrl(b.proof) || host(url)!==host(b.proof)) continue;
    for (const name of [b.name,...(b.aliases||[])]) {
      const key=nameKey(name);
      byName.set(key,byName.has(key) ? null : b);
    }
  }
  const blocked = new Set((registry.accounts||[]).filter(r=>r.blockedByModeration).map(r=>nameKey(r.username).replace(/^@/,'')));
  const decisions=new Map();
  const allowed = (url,merchant) => {
    const key=JSON.stringify([url,merchant?.name]);
    if (!decisions.has(key)) decisions.set(key,!moderationReasonForDeal({brand:merchant?.name,url},moderation));
    return decisions.get(key);
  };
  const merchants=directory.merchants.map(row=>{
    if (!directoryId(row)) return row;
    const valid = fresh(row.observedAt,now);
    const ref=eligible && index.locations?.[row.id];
    const hit=ref && ref.key===locationKey(row) ? ref : null;
    // The local OSM extract also included contact fields omitted by the old
    // parser. A later directory fetch is authoritative, even on deletion.
    const contact=hit?.contact;
    if (valid && contact?.observedAt===row.observedAt) {
      row={...row,website:row.website || researchUrl(contact.website),
        instagram:row.instagram || contact.instagram || '',
        instagramConflict:Boolean(row.instagramConflict || contact.instagramConflict)};
    }
    const postal=districtCode(row.postcode);
    const boundary=Number.isInteger(hit?.district) && hit.district>=1 && hit.district<=23 ? hit.district : 0;
    const conflict = Boolean(postal && boundary && postal!==boundary);
    const district=conflict ? 0 : postal || boundary;
    const data={district, conflict, priority:valid ? schedulingFlags({
      ...hit?.initialObservation, ...(hit?.openingDate ? { openingDate:hit.openingDate } : {}), ...row,
    },now) : '', source:'', reason:''};
    info.set(row.id,data);
    const result={...row,rotationDistrict:district,discoveryPriority:data.priority};
    for (const key of ['reviewedProfile','researchSource','researchLabel','researchReference']) delete result[key];
    if (row.website && !researchUrl(row.website)) result.website='';
    if (!valid) { data.reason='stale-directory'; return result; }
    if (hit?.addressConflict) {
      data.reason='address-conflict';
      result.website='';
      result.instagramConflict=true;
      return result;
    }
    const candidate=hit?.reviewed && hit.reviewed.name===row.name && researchUrl(hit.reviewed.website)
      && researchUrl(hit.reviewed.proof) && host(hit.reviewed.website)===host(hit.reviewed.proof)
      ? hit.reviewed : byName.get(nameKey(row.name));
    const brand=candidate?.kinds.includes(row.kind) && (!row.brand || byName.get(nameKey(row.brand))===candidate) ? candidate : null;
    const site=researchUrl(row.website);
    const official=brand && researchUrl(brand.website);
    const matched=!conflict && boundary && fresh(index.observedAt,now,120)
      && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(hit?.place?.id)
      && ['name','address'].includes(hit.place.match) && placeKey(row.name).length>=4
      && placeKey(row.name)===placeKey(hit.place.name) && researchUrl(hit.place.website);
    const sameBrand=row.brand && nameKey(row.name)===nameKey(row.brand) && researchUrl(row.brandWebsite);
    const saved=inputs.checks?.entries?.[locationKey(row)];
    const verified=(saved?.status==='verified' || (saved?.status==='deferred' &&
      saved.failureKind==='transient-source-error')) && saved.verified;
    const phone=inputs.phones?.locations?.[row.id];
    const fromSearch=verified && !conflict && fresh(verified.at,now) && fresh(saved.at,now)
      && Date.parse(verified.at)<=Date.parse(saved.at)
      && (verified.basis==='directory-address' || (verified.basis==='unique-phone'
        && phone?.digest && phone.digest===verified.digest && phone.key===locationKey(row)
        && fresh(inputs.phones.observedAt,now,120)))
      && researchUrl(verified.home) && researchUrl(verified.source)
      && new URL(verified.home).origin===new URL(verified.source).origin
      && allowed(verified.source,row) && researchUrl(verified.home);
    const options=[official,matched,sameBrand,fromSearch].filter(Boolean);
    const clash=new Set(options.map(host)).size>1;
    const url=site || ((!row.website || fromSearch) && !clash && options[0]);
    if (clash && !site) data.reason='conflicting-hosts';
    if (url && (!allowed(url,row) || (brand && !allowed(official,brand)))) {
      data.reason='moderated';
      result.instagramConflict=true;
      result.website='';
      return result;
    }
    if (!url) return result;
    data.website=url;
    if (site) data.source='directory';
    else {
      data.source=official ? 'official-brand' : matched ? 'place-match' : sameBrand ? 'directory-brand' : 'verified-search';
      result.website=url;
      result.researchSource=data.source;
      result.researchLabel=official ? brand.name : row.name;
      result.researchReference=official ? brand.proof : matched ? hit.place.id : sameBrand ? row.sourceUrl : verified.source;
    }
    if(data.source==='verified-search'){
      data.readAt=verified.at;
      const link=saved.linked;
      if(link && !row.instagramConflict && !blocked.has(link.username) && fresh(link.at,now)
        && Date.parse(link.at)<=Date.parse(saved.at) && merchantCoverageWebsite(link.source)
        && new URL(link.source).origin===new URL(url).origin && allowed(link.source,row)
        && merchantCoverageProfile('https://www.instagram.com/'+link.username+'/','instagram'))
        result.reviewedProfile={username:link.username,observedAt:link.at,website:link.source};
    }
    // A brand link is a discovery source, not a local branch account.
    if (brand?.instagram && !row.instagram && !row.instagramConflict && !clash
      && host(url)===host(official) && researchUrl(brand.instagramProof)
      && host(brand.instagramProof)===host(official) && fresh(brand.instagramObservedAt,now)
      && merchantCoverageProfile('https://www.instagram.com/'+brand.instagram+'/', 'instagram')
      && !blocked.has(brand.instagram)) {
      result.reviewedProfile={username:brand.instagram,observedAt:brand.instagramObservedAt,website:brand.instagramProof};
    }
    return result;
  });
  return {directory:{...directory,merchants},info,allowed,blocked};
}

// An imported match cannot lend its name to a different website. Do not
// follow login, redirect or brand aliases to establish identity.
export function matchesMerchantPage(html, merchant) {
  const label=words(merchant.researchLabel || merchant.name);
  if (label.replace(/\s+/g,'').length<4) return false;
  const $=load(html);
  $('script,style,template,noscript,article,blockquote,[hidden],[inert],[aria-hidden=true]').remove();
  $('[style],[class],[id]').filter((_,el)=>
    /(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\D|$))/i.test($(el).attr('style')||'')
    || /(?:^|[\s_-])(?:hidden|d-none|partners?|sponsors?)(?:[\s_-]|$)/i.test([el.attribs.class,el.attribs.id].join(' '))
  ).remove();
  return [...$('title,h1,header img[alt],meta[property="og:site_name"],meta[property="og:title"]')].slice(0,24)
    .some(el=>{
      const title=el.name==='meta' ? $(el).attr('content') : el.name==='img' ? $(el).attr('alt') : $(el).text();
      return (' '+words(title)+' ').includes(' '+label+' ');
    });
}

export function siteRestrictions(websites,offers,power,now,checks={},daily=false) {
  const paused=new Set(), held=new Set(), reserved=new Set();
  for (const row of Object.values(checks.entries||{})) {
    if (!merchantCoverageWebsite(row?.url)) continue;
    if (Date.parse(row.retryAt)>+now || (daily && row.retryAt && !Number.isFinite(Date.parse(row.retryAt)))) paused.add(host(row.url));
    if (Date.parse(row.at)+day>+now) held.add(pathKey(row.url));
  }
  for (const [state,home] of [[websites,true],[offers,false]]) {
    for (const [url,row] of Object.entries(state)) {
      if (!merchantCoverageWebsite(url,'tracking')) continue;
      if ([401,403,429].includes(row.httpStatus) && (Date.parse(row.checkedAt)+14*day>+now || Date.parse(row.retryAt)>+now))
        paused.add(host(url));
      const needsPolicyRefresh=home && row.status==='ok' && row.policyVersion!==2;
      if (Date.parse(row.retryAt)>+now || (!(daily && row.status==='ok') && !needsPolicyRefresh && merchantPageDueAt(row,home,now)>+now)) held.add(pathKey(url));
      if (row.dailyHostUntil && !(Date.parse(row.dailyHostUntil)<=+now)) paused.add(host(url));
    }
  }
  for(const src of power.sources||[]){
    if(merchantCoverageWebsite(src.url,'tracking') && ['access-denied','rate-limited'].includes(src.cooldown?.reason)
      && (Date.parse(src.cooldown.nextRetryAt)>+now || (daily && !Number.isFinite(Date.parse(src.cooldown.nextRetryAt))))) paused.add(host(src.url));
    for (const raw of [src.url,...(src.pages||[]).map(r=>r.url)]) {
      if (merchantCoverageWebsite(raw,'tracking')) reserved.add(pathKey(raw));
    }
    for (const [url,row] of Object.entries(src.pageCooldowns||{})) {
      if ((Date.parse(row.nextRetryAt)>+now || (daily && !Number.isFinite(Date.parse(row.nextRetryAt))))
        && merchantCoverageWebsite(url,'tracking')) held.add(pathKey(url));
    }
  }
  return {
    paused:url=>paused.has(host(url)),
    available:url=>!paused.has(host(url)) && !held.has(pathKey(url)) && !reserved.has(pathKey(url)),
  };
}

export function districtRotation(directory, now, counts) {
  const sites=new Map();
  for(const row of directory.merchants) {
    if(!row.website) continue;
    if(!sites.has(row.website)) sites.set(row.website,{district:row.rotationDistrict||0,priority:false});
    const site=sites.get(row.website);
    if(site.district!==(row.rotationDistrict||0)) site.district=0;
    site.priority ||= Boolean(row.discoveryPriority);
  }
  const date=Math.floor(Date.parse(viennaDay.format(now))/day);
  const details=task=>sites.get(task.merchant?.website || task.url);
  const district=task=>details(task)?.district||0;
  function rank(ranked){
    const buckets=new Map();
    for(const task of ranked){
      const key=district(task);
      if(!buckets.has(key)) buckets.set(key,[]);
      buckets.get(key).push(task);
    }
    if(![...buckets.keys()].some(Boolean)) return ranked;
    // One new/renamed/opening venue may lead each district. The remaining
    // order is still oldest due. Existing productive/centre reservations stand.
    for(const group of buckets.values()){
      const at=group.findIndex(task=>details(task)?.priority);
      if(at>0)group.unshift(...group.splice(at,1));
    }
    if(counts?.some(Boolean))
      return districtOrder([...buckets.values()].flat(),district,counts,date).map(r=>r.row);
    const order=[...buckets.keys()].sort((a,b)=>(a+date)%24-(b+date)%24);
    const result=[];
    for (let i=0; result.length<ranked.length;i++) {
      for (const key of order) if (buckets.get(key)[i]) result.push(buckets.get(key)[i]);
    }
    return result;
  }
  function report(tasks){
    const counts=Array(24).fill(0);
    for(const task of tasks) counts[district(task)]++;
    return {selectedByDistrict:Object.fromEntries(counts.map((n,i)=>[i || 'sharedOrUnknown',n])),
      districtsSelected:counts.slice(1).filter(Boolean).length,
      newOrOpeningSelected:tasks.filter(task=>details(task)?.priority).length};
  }
  return {rank,report};
}

// Keep comparable historical "any reference" counts separate from current
// discovery sources and receipts. One row per branch, independent of chains.
export function auditLocations({directory,registry,websites,offers,power,scans,inputs,now}) {
  const research=researchLocations(directory,inputs,now);
  const proofs=merchantProfileEvidence(research.directory,websites,now,research.allowed);
  const refs = new Map(registry.sources.map(row=>[row.id,row]));
  const before = new Map(registry.branches.map(b=>[b.id,b]));
  const rules=siteRestrictions(websites,offers,power,now,inputs.checks);
  const rows=[];
  for(const merchant of research.directory.merchants) {
    const meta=research.info.get(merchant.id), baseline=before.get(merchant.id);
    if(!meta || !baseline) throw Error('Vienna inventory identity missing');
    const previous=baseline.sourceIds.some(id=>['website','instagram'].includes(refs.get(id)?.platform));
    const website=meta.website || '';
    const site=websites[website];
    const successful=site && Object.hasOwn(site,'lastSuccessfulAt') ? site.lastSuccessfulAt : site?.checkedAt;
    const lastPage=site?.coverageLinkEvidence?.pageUrl;
    const websiteRead=Boolean((meta.readAt && !rules.paused(website) && !(Date.parse(site?.checkedAt)>Date.parse(meta.readAt)))
      || (website && site?.status==='ok' && fresh(successful,now)
      && fresh(site.checkedAt,now) && Date.parse(successful)<=Date.parse(site.checkedAt)
      && (!lastPage || (researchUrl(lastPage) && host(website)===host(lastPage)))
      && (!['place-match','verified-search'].includes(meta.source) || sameResearchProof(merchant,site)) && !rules.paused(website)));
    const proof=proofs.get(merchant.sourceUrl);
    const profile=proof && !research.blocked.has(proof.username) ? proof.username : '';
    const checkpoint=profile && scans.sources?.['account:'+profile]?.checkpoint;
    const profileRead=Boolean(checkpoint && fresh(checkpoint.lastSuccessfulAt,now)
      && !(Date.parse(checkpoint.lastAttemptAt)>Date.parse(checkpoint.lastSuccessfulAt)));
    rows.push({id:merchant.id, district:meta.district, previous, website, websiteSource:meta.source,
      websiteRead, profile, profileRead, profileSource:profile ? proof.evidenceKind : '',
      priority:meta.priority, reason:meta.reason, conflict:meta.conflict});
  }
  function summarize(group) {
    const count=f=>group.filter(f).length;
    return {locations:group.length, previouslyWithoutReference:count(r=>!r.previous),
      newlyReferenced:count(r=>!r.previous && (r.website||r.profile)),
      withoutReference:count(r=>!r.previous && !r.website && !r.profile),
      website:count(r=>r.website), instagram:count(r=>r.profile),
      linkedProfiles:count(r=>r.profile && r.profileSource==='directory-and-website-link'),
      directoryProfiles:count(r=>r.profile && r.profileSource==='directory-tag'),
      pendingPlaceMatches:count(r=>r.websiteSource==='place-match' && !r.websiteRead),
      both:count(r=>r.profile && r.website), withoutEligibleSource:count(r=>!r.website&&!r.profile),
      websiteRead:count(r=>r.websiteRead), instagramRead:count(r=>r.profileRead),
      withoutRecentRead:count(r=>!r.websiteRead&&!r.profileRead),
      newEntries:count(r=>r.priority==='new-entry'), changedNames:count(r=>r.priority==='name-changed'),
      possibleOpenings:count(r=>r.priority==='opening-date')};
  }
  const summary={...summarize(rows),checkedAt:now.toISOString(),freshnessDays:45,
    indexedAt:inputs.index?.observedAt||null,
    districtConflicts:rows.filter(r=>r.conflict).length,
    uniqueWebsites:new Set(rows.map(r=>r.website).filter(Boolean)).size,
    uniqueInstagram:new Set(rows.map(r=>r.profile).filter(Boolean)).size,
    districts:Array.from({length:24},(_,i)=>({district:i||null,...summarize(rows.filter(r=>r.district===i))})),
    note:'Directory locations only. References include historic mentions. Eligible profiles require direct evidence. Reads do not verify a promotion, branch participation or new opening.'};
  return {summary,rows};
}
