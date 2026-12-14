// Local leads only. No requests and no ownership, location or offer decisions.
import { locationKey, researchUrl } from './vienna-location-research.js';
import { merchantCoverageProfile, merchantCoverageWebsite, instagramHandle, excludedMerchantPath } from './vienna-merchant-discovery.js';

const DAY = 86400000;
const normalized = value => String(value || '').normalize('NFKC').toLowerCase().replace(/[‘’]/g,"'").replace(/\s+/g,' ').trim();
const distinctive = value => normalized(value).normalize('NFKD').replace(/\p{M}/gu,'')
  .replace(/\b(cafe|bar|restaurant|kaffeehaus|bistro|gast(haus|wirtschaft)|wien(?:er)?|vienna|schnitzelimbiss|imbiss|pub|pizza|pizzeria|kebab|kebap|burger|sushi|backerei|konditorei|eis|eissalon|coffee|shop|lounge|bakery|food|kiosk|buffet|hotel|asia|china|grill|snack|stand|wurst(el)?stand|doner|markt|the|am|zum|zur)\b/g,'')
  .replace(/[^\p{L}]/gu,'').length >= 4;
const host = url => new URL(url).hostname.replace(/^www\./,'');
const validId = row => /^(?:node|way|relation)\/[1-9]\d*$/.test(row?.id) && row.sourceUrl === 'https://www.openstreetmap.org/' + row.id;
const recent = (stamp,now) => Date.parse(stamp) <= +now && Date.parse(stamp) >= +now - 45*DAY;
const directoryHost = /(^|\.)(eatbu\.com|speisekarte\.(de|at)|firmen\.wko\.at|yelp\.(com|at)|falstaff\.com|falter\.at|gastroportal\.at|gastronomieportal\.at|preisjaeger\.at|gutschein\.at|marktguru\.at|openstreetmap\.org|wikidata\.org)$/;
const blocked = /(^|\.)(westfield\.[a-z.]+|heylink\.me|foodbooking\.com|gohighlevel\.com|website-files\.com|dish\.co|flipsnack\.com|bigcontent\.io|opentable\.[a-z.]+|wien\.gv\.at|gv\.at|nip\.io|sslip\.io|localtest\.me|bit\.ly|goo\.gl|example\.com)$/;
function clue(raw, menu = false) {
  if (typeof raw !== 'string' || !/^https:\/\//i.test(raw) || /%40|(?:^|\/)\.{1,2}(?:\/|$)|%2e|[\\\s\p{Cc}]/iu.test(raw)) return;
  for (const platform of ['instagram','facebook','tiktok']) {
    const url = merchantCoverageProfile(raw,platform,'tracking');
    if (url) return {url, kind:platform==='instagram'?'instagram':'social'};
  }
  const url = merchantCoverageWebsite(raw,'tracking');
  if (!url || raw.includes('@') || blocked.test(host(url)) || excludedMerchantPath.test(decodeURIComponent(new URL(url).pathname))) return;
  if (directoryHost.test(host(url))) return {url,kind:'directory'};
  if (menu || /\.pdf$/i.test(url)) {
    if (!researchUrl(new URL('/',url).href) || /\.(?:png|jpe?g|xml|zip|mp4)$/i.test(url)) return;
    return {url,kind:'menu'};
  }
  if (researchUrl(url)) return {url,kind:'website'};
}

function profile(raw) {
  if (!/^@?[a-zA-Z0-9._]{1,30}$/.test(raw || '')) return clue(raw);
  const handle = instagramHandle(raw);
  if (handle) return clue('https://www.instagram.com/'+handle+'/');
}

function index(rows, key) {
  const result = new Map();
  for (const row of rows || []) {
    const field = key(row);
    if (!field) continue;
    if (!result.has(field)) result.set(field,[]);
    result.get(field).push(row);
  }
  return result;
}

// Build offline from the same Vienna OSM extract as vienna-place-index.
// Omit coordinates, operator names, contact details, private URLs and snippets.
export function buildVenueHints(directory, osm, observedAt) {
  const locations = {};
  for (const row of directory.merchants) {
    const tags = osm[row.id]?.tags;
    if (!tags || !validId(row)) continue;
    const links = new Map();
    const direct = ['website','contact:website','contact:url','url','contact:web','website:at','website:de'];
    const official = new Set();
    for (const field of direct) {
      const item = clue(tags[field]);
      if (!item) continue;
      if (item.kind==='website') official.add(host(item.url));
      if (item.url!==row.website || item.kind!=='website') links.set(item.url,item);
    }
    for (const field of ['contact:instagram','instagram']) {
      const item = profile(tags[field]);
      if (item?.kind==='instagram' && !row.instagramConflict && !row.instagram) links.set(item.url,item);
    }
    for (const field of ['website:menu','contact:website:menu','menu:website']) {
      const item = clue(tags[field],true);
      if (!item) continue;
      const name = normalized(row.name).replace(/[^a-z0-9]/g,'');
      if (item.kind==='menu' && !official.has(host(item.url))
          && !(name.length>=5 && host(item.url).split('.')[0].replace(/-/g,'')===name)) continue;
      links.set(item.url,item);
    }
    if (links.size) locations[row.id]={key:locationKey(row),links:[...links.values()].slice(0,8)};
  }
  return {schemaVersion:1,observedAt,attribution:'© OpenStreetMap contributors, ODbL 1.0',
    licenseUrl:'https://www.openstreetmap.org/copyright',source:'https://download.bbbike.org/osm/bbbike/Wien/',locations};
}

// Inputs are snapshots. Cache only indexes, never eligibility or freshness.
const indexes = new WeakMap();
function lookupIndexes(directory,registry,places) {
  const previous = indexes.get(directory);
  if (previous && previous.registry===registry && previous.places===places) return previous;
  const byId = rows => new Map((rows || []).map(r=>[r.id,r]));
  const result = {registry,places,byName:index(directory.merchants,r=>normalized(r.name)),
    branches:byId(registry?.branches),businesses:byId(registry?.businesses),sources:byId(registry?.sources),
    map:index(places?.locations,r=>normalized(r.name))};
  indexes.set(directory,result);
  return result;
}
const postcode = r => r.postcode || normalized(r.address).match(/\b1(?:0[1-9]|1\d|2[0-3])0\b/)?.[0] || '';
const street = r => normalized(r.address).replace(/ß/g,'ss').replace(/\b(?:wien|vienna|österreich|austria|1\d\d0)\b/g,'').replace(/[,\s.]/g,'');
function compatible(a,b,requireStreet) {
  if (postcode(a) && postcode(b) && postcode(a)!==postcode(b)) return false;
  const left=street(a),right=street(b);
  if (!left || !right) return !requireStreet;
  return left===right && (!requireStreet || /\d/.test(left));
}

export function lookupVenueHints(row,{hints,directory,registry,websites,places,now=new Date()}={}) {
  if (!validId(row) || row.conflict || row.reason || !normalized(row.name) || !recent(row.observedAt,now)) return [];
  const {byName,branches,businesses,sources,map}=lookupIndexes(directory || {},registry,places);
  const own = new Map(), related = new Map();
  function add(item,target=own) {
    if (!item || (item.kind==='instagram' && row.instagramConflict)) return;
    if (item.kind==='menu') {
      const root = new URL('/',item.url).href;
      if (researchUrl(root)) target.set(root,{url:root,kind:'website'});
    }
    target.set(item.url,item);
  }
  const saved = hints?.locations?.[row.id];
  if (saved?.key===locationKey(row) && recent(hints.observedAt,now) && Array.isArray(saved.links)) {
    for (const item of saved.links.slice(0,8)) {
      const safe = clue(item?.url,item?.kind==='menu');
      if (safe?.kind===item?.kind) add(safe);
    }
  }
  const name=normalized(row.name);
  const branch=branches.get(row.id);
  if (branch?.sourceUrl===row.sourceUrl && branch.kind===row.kind && recent(branch.directoryObservedAt,now)
      && normalized(businesses.get(branch.businessId)?.name)===name && compatible(row,branch,false)) {
    for (const id of branch.sourceIds || []) {
      const src=sources.get(id);
      if (!src?.branchIds?.includes(row.id) || !recent(src.lastSeenAt,now) || src.blockedByModeration
          || !src.provenance?.some(k=>['directory-tag','website-profile-link'].includes(k))) continue;
      const item=clue(src.url);
      if (item && (src.platform==='website' ? src.roles?.includes('homepage')
        : src.roles?.includes('profile') && merchantCoverageProfile(src.url,src.platform))) add(item);
    }
  }
  add(clue(row.website));
  if (row.instagram) {
    const tagged=profile(row.instagram);
    if (tagged?.kind==='instagram') add(tagged);
  }
  for (const field of ['facebook','tiktok']) if (merchantCoverageProfile(row[field],field)) add(clue(row[field]));
  if (distinctive(name)) {
    for (const other of byName.get(name) || []) {
      if (other.id===row.id || !validId(other) || other.kind!==row.kind || !recent(other.observedAt,now)
          || !compatible(row,other,false) || (row.brand && other.brand && normalized(row.brand)!==normalized(other.brand))) continue;
      const site=clue(other.website);
      if (site?.kind==='website') {
        // A different branch's deep link is specific to its own location.
        const target = compatible(row,other,true) ? site : clue(new URL('/',site.url).href);
        if (target && ![...related.values()].some(i=>i.kind==='website' && host(i.url)===host(target.url))) add(target,related);
      }
    }
    for (const place of map.get(name) || []) {
      if (!compatible(row,place,true) || !(place.confidence>=0.95)) continue;
      for (const link of [place.evidenceUrl,place.detailsEvidenceUrl,...(place.additionalEvidenceUrls || [])]) add(clue(link),related);
    }
  }
  const domains = new Set([...own.values(),...related.values()].filter(i=>i.kind==='website').map(i=>host(i.url)));
  if (domains.size<=1) for (const item of related.values()) add(item);
  for (const site of own.values()) {
    if (site.kind!=='website') continue;
    const receipt=websites?.[site.url], evidence=receipt?.coverageLinkEvidence;
    if (receipt?.status!=='ok' || evidence?.basis!=='same-merchant-host-response' || !recent(evidence.observedAt,now)
        || !researchUrl(evidence.pageUrl) || host(evidence.pageUrl)!==host(site.url)) continue;
    for (const platform of ['instagram','facebook','tiktok']) {
      const urls=evidence.socialLinks?.[platform];
      if (Array.isArray(urls) && urls.length===1 && merchantCoverageProfile(urls[0],platform)) add(clue(urls[0]));
    }
  }
  const items = [...own.values()];
  const profiles = items.filter(i=>i.kind==='instagram');
  return items.filter(i=>i.kind!=='instagram' || profiles.length===1).slice(0,8);
}
