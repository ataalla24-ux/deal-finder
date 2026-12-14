import fs from 'node:fs';
import path from 'node:path';
import { offerKey, offerLinks, historicalKey } from './centre-offers.js';

export const centres = ['donauzentrum', 'scs'];
const day = 86400000;
const maxEntries = 240;
const isCount = n => Number.isInteger(n) && n >= 0 && n <= maxEntries;
const member = (key, centre) => key.startsWith(centre + '-');
const forCentre = (urls, centre) => urls.filter(url => member(offerKey(url), centre));

// Only accept a bounded local export. Never fetch a URL supplied by an import.
// Review files contain public listing references only, never raw personal data.
export function readWestfieldInput(root, name, fallback) {
  const file=path.join(root,'reviews',name);
  try {
    const stat=fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 256000) throw Error('Invalid listing file');
    return JSON.parse(fs.readFileSync(file,'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('Westfield listing input unreadable, coverage unknown.');
    return fallback;
  }
}

function snapshot(source, centre, app, now) {
  if (!source || typeof source !== 'object' || typeof source.observedAt!=='string') return null;
  const time=Date.parse(source.observedAt);
  if (!Number.isFinite(time) || ![new Date(time).toISOString(),new Date(time).toISOString().replace('.000Z','Z')].includes(source.observedAt)
      || time>+now || +now-time>=day || !Array.isArray(source.links) || source.links.length>maxEntries
      || !source.links.every(url=>member(offerKey(url),centre))) return null;
  if (!app && source.ids!==undefined) return null;
  const ids=app ? (source.ids ?? []) : [];
  if (!Array.isArray(ids) || ids.length>maxEntries || !ids.every(id=>typeof id==='string' && /^[1-9]\d{2,9}$/.test(id))) return null;
  const links=offerLinks(source.links);
  const keys=new Set([...links.map(offerKey),...ids.map(id=>centre+'-'+id)]);
  const total=isCount(source.total) ? source.total : null;
  if (keys.size>maxEntries || total!==null && keys.size>total) return null;
  return {time,links,keys,total,complete:source.complete===true && total===keys.size};
}

// A partner's public URL is a discovery hint, never a source receipt or
// permission to post. An app-only numeric ID is counted but never expanded.
export function compareWestfieldLists(input, now=new Date()) {
  const result={};
  for (const centre of centres) {
    const row=input?.version===1 ? input.centres?.[centre] : null;
    const web=snapshot(row?.web,centre,false,now);
    const app=snapshot(row?.app,centre,true,now);
    const comparable=web?.complete && app?.complete && Math.abs(web.time-app.time)<=3600000;
    result[centre]={
      web,app,appOnly:comparable ? [...app.keys].filter(key=>!web.keys.has(key)).length : null,
      // Only public web listings may enter the public crawl queue. Never
      // persist an app URL, even if it happens to look like a public link.
      links:web?.links || [],
    };
  }
  return result;
}

// Indexed links may be historical, outside the programme or already removed.
// Only an actual listing, existing source or partner hint enters discovery.
export function westfieldPlan(root, now=new Date()) {
  const refs=readWestfieldInput(root,'westfield-reference-links.json',[]);
  const publicInput=readWestfieldInput(root,'westfield-feed.json',null);
  const comparison=compareWestfieldLists(publicInput,now);
  const links=offerLinks(centres.flatMap(c=>comparison[c].links));
  const knownLinks=offerLinks([...(Array.isArray(refs) ? refs.slice(0,maxEntries) : []),...links]);
  return {comparison,links,knownLinks};
}

// Keep coverage of a published list separate from detail verification. A
// missing link, a provider pause or a failed request never proves expiry.
export function measureWestfield({report, comparison, previous={}, live=[], knownLinks=[], observations=new Map()}) {
  const totals={};
  const prior=previous.centreReport || {};
  const oldDeals=[...live,...(previous.deals || [])];
  const known=offerLinks([...knownLinks,...(report.links || []),...oldDeals.map(d=>d.url)]);
  const inventory={};
  for (const centre of centres) {
    const {web,app,appOnly,links}=comparison[centre];
    const covered=web?.complete===true;
    const previousInventory=prior.publicInventory?.[centre];
    const tracked=new Set(oldDeals.map(historicalKey).filter(key=>member(key,centre)));
    if (Array.isArray(previousInventory)) for (const key of previousInventory.slice(0,maxEntries)) {
      if (typeof key==='string' && /^(?:scs|donauzentrum)-[1-9]\d{2,9}$/.test(key) && member(key,centre)) tracked.add(key);
    }
    if (covered) inventory[centre]=[...web.keys];
    else if (Array.isArray(previousInventory)) inventory[centre]=previousInventory.filter(k=>typeof k==='string'
      && /^(?:scs|donauzentrum)-[1-9]\d{2,9}$/.test(k) && member(k,centre)).slice(0,maxEntries);
    const pages=report.pages.filter(row=>member(offerKey(row.url),centre));
    const directory=report.directories?.[centre];
    const verified=pages.filter(row=>['verified','live-verified'].includes(row.status)).length;
    const unreachable=pages.filter(row=>['budget','unavailable'].includes(row.status)).length;
    const expired=pages.filter(row=>row.status==='expired').length;
    let changed=0;
    for (const page of pages) {
      const current=observations.get(offerKey(page.url));
      if (!current) continue;
      const before=oldDeals.find(d=>d.url===current.url && d.evidence?.type==='official-centre-offer'
        && d.evidence.sourceUrl===d.url && d.evidence.branchUrl===current.evidence.branchUrl
        && /^[0-9a-f]{64}$/.test(d.evidence.contentHash));
      if (before && before.evidence.contentHash!==current.evidence.contentHash) {
        changed++;
        page.termsChanged=true;
      }
    }
    totals[centre]={
      known:forCentre(offerLinks([...known,...links]),centre).length,
      roster:directory?.checkedAt===report.checkedAt ? directory.entries.length : 0,
      listed:web?.keys.size??null,expected:web?.total??null,covered,
      webObservedAt:web ? new Date(web.time).toISOString() : null,
      appObservedAt:app?.complete ? new Date(app.time).toISOString() : null,
      checked:pages.length-unreachable,verified,held:pages.length-verified-unreachable-expired,
      changed,expired,unreachable,missing:covered ? [...tracked].filter(k=>!web.keys.has(k)).length : null,
      appListed:app?.complete ? app.keys.size : null,appOnly,
    };
  }
  report.publicInventory=inventory;
  report.westfield={version:1,checkedAt:report.checkedAt,centres:totals};
  return report.westfield;
}
