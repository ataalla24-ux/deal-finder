import {profile,digest,timeliness} from './profile.mjs';
import {viennaDay} from '../../scraper/editorial-priority.js';
import {privateCommunityRow} from '../community-public-boundary.mjs';
import {reviewArticleLinks} from '../website-deal-articles.mjs';

const day=86400000;
function monday(at) {
  const local=new Date(viennaDay(new Date(at)));
  local.setUTCDate(local.getUTCDate()-(local.getUTCDay()+6)%7);
  return local.toISOString().slice(0,10);
}
const unique = (rows,key) => new Set(rows.map(r=>r[key])).size;
const hashPattern=/^[a-f0-9]{64}$/;
// User-controlled labels or newly introduced collectors stay aggregated
// until the operational name has been reviewed.
const collectors = new Set([
  'Flights Vienna','Gutscheine.at','MediaMarkt','Meta Ad Library API','Meta Instagram Business Discovery',
  'power-official-food','Meta Instagram Hashtag API','vienna-merchant-website','member-benefits-scraper',
  'Firecrawl Gastro #2','instagram-ai-agent','community-submission','Firecrawl Gastro #4 Search',
  'Firecrawl Gastro #4','OMV official public promotion','Apify 2 Vienna Food Discovery',
  'Slack Digest','Firecrawl Basic #1','Foodsharing','jö Bonus Club','Freikirchen Wien'
]);
function label(d) {
  const name=d.originSource||d.source;
  return collectors.has(name) ? name : 'other';
}

// Reuse the already downloaded public response. A Git commit, Slack approval,
// elapsed minute or ID alone cannot establish that the terms were visible.
export function campaignReport(live, pending, probe, prior, now=new Date()) {
  const asOf=+now, start=monday(asOf);
  const old=prior?.schema===1 && prior.ledger && typeof prior.ledger==='object'
    && !Array.isArray(prior.ledger) ? prior : null;
  const seen=new Map();
  for (const [key,record] of Object.entries(old?.ledger||{})) {
    if (!hashPattern.test(key) || !Array.isArray(record) || record.length!==5) continue;
    const [first,last,kind,timing,version]=record;
    if (Number.isSafeInteger(first) && Number.isSafeInteger(last) && first<=last && last<=asOf && last>=asOf-400*day
      && ['pair','free','discount','other','review'].includes(kind)
      && ['baseline','unknown','in-window','expired','late-observation'].includes(timing)
      && hashPattern.test(version)) seen.set(key,record);
  }
  const confirmed=probe?.status==='ok' && probe?.rowDigest===digest(live) && live.length>0;
  const validBaseline = seen.size>0 && typeof old?.baselineAt==='string' && Date.parse(old.baselineAt)<=asOf
    && new Date(old.baselineAt).toISOString()===old.baselineAt && seen.size===Object.keys(old.ledger).length;
  // A truncated or invalid ledger cannot prove that a new key is a first sighting.
  const baseline = validBaseline ? old.baselineAt : null;
  if (!baseline) seen.clear();
  const eligible = row => row && typeof row.id==='string' && !row.isBusinessAdvertisement && !row.isBusiness &&
    row.source!=='Business-Anzeige' && !row.hidden && !row.rejectedAt && row.pipelineLifecycle?.stage!=='manually-rejected' && row.pipelineLifecycle?.manualDecision!=='rejected';
  const analyze = row => ({...profile(row,now),row});
  const grouped=live.filter(eligible).map(analyze);
  const candidates=pending.filter(d=>eligible(d) && !privateCommunityRow(d) && !d.submissionId && !d.communityPhotoRefresh).map(analyze);
  const conflicts = new Set();
  const byVariant=new Map(), byCampaign=new Map();
  for(const item of grouped) {
    if (!byVariant.has(item.variant)) byVariant.set(item.variant,new Set());
    byVariant.get(item.variant).add(item.version);
    if (!byCampaign.has(item.campaign)) byCampaign.set(item.campaign,[]);
    byCampaign.get(item.campaign).push(item);
  }
  for(const item of grouped) if(byVariant.get(item.variant).size>1) conflicts.add(item.campaign);

  const observed = {campaigns:byCampaign.size, variants:byVariant.size, versions:unique(grouped,'version'),
    proofs:unique(grouped,'proof'), conflicts:conflicts.size, expired:0, noEnd:0, changed:0,
    districts:{}, sources:{}, kinds:{pair:0,free:0,discount:0,other:0,review:0}};
  const sources=new Map(),districts=new Map();
  for(const [key,items] of byCampaign) {
    const current=items.filter(x=>!x.period.expired && (!x.period.start || x.period.start<=viennaDay(now)));
    if (!current.length) { if(items.every(x=>x.period.expired)) observed.expired++; continue; }
    const kind = conflicts.has(key)||unique(current,'kind')!==1 ? 'review' : current[0].kind;
    observed.kinds[kind]++;
    if (!current.some(x=>x.period.end)) observed.noEnd++;
    const target=['pair','free','discount'].includes(kind);
    for(const entry of current) {
      const source=label(entry.row);
      if(!sources.has(source)) sources.set(source,[]);
      sources.get(source).push(entry);
      if (target && entry.scope && entry.evidence.branch===true) {
        if (!districts.has(entry.scope)) districts.set(entry.scope,new Set());
        districts.get(entry.scope).add(key);
      }
    }
    if (!confirmed) continue;
    const stamp=digest([...new Set(current.map(x=>x.version))].sort());
    const previous=seen.get(key);
    if (previous && previous[4]!==stamp) observed.changed++;
    const published=current.map(x=>Date.parse(x.row.pipelineLifecycle?.publishedAt || x.row.publishedAt));
    const knownStart=baseline && published.every(at=>at>Date.parse(baseline) && at<=asOf);
    const timings=current.map(x=>timeliness(x.row,asOf));
    const timing=!knownStart ? 'baseline' : timings.includes('in-window')?'in-window':timings.every(v=>v===timings[0])?timings[0]:'unknown';
    // Earliest verified observation wins. Repeats and later renewals cannot
    // manufacture a first sighting, even when the previous item expired.
    seen.set(key,previous?[previous[0],asOf,previous[2],previous[3],stamp]:[asOf,asOf,kind,timing,stamp]);
  }
  observed.districts=Object.fromEntries([...districts].map(([key,set])=>[key,set.size]));
  observed.sources=Object.fromEntries([...sources].sort().map(([name,items])=>[name,{
    campaigns:unique(items,'campaign'),versions:unique(items,'version'),proofs:unique(items,'proof'),
    noBlockProof:items.filter(i=>!i.evidence.original).length,
  }]));
  const weeks={};
  for (const [first,,kind,timing] of seen.values()) {
    if (!['pair','free','discount'].includes(kind) || timing==='baseline') continue;
    const week=monday(first);
    const counts=weeks[week]??={firstObserved:0,inWindow:0,unresolved:0};
    counts.firstObserved++;
    if (timing==='in-window') counts.inWindow++;
    else counts.unresolved++;
  }
  const versions=new Set(grouped.map(x=>x.version));
  const exact=candidates.filter(x=>versions.has(x.version)).length;
  return {schema:1,baselineAt:baseline || (confirmed && seen.size ? now.toISOString():null),week:start,
    baselineReset:Boolean(prior?.baselineAt && !validBaseline),
    status:confirmed?'http-matched':probe?.status==='ok'?'different-version':'not-confirmed',
    observed, weeks, pending:{versions:unique(candidates,'version'),exactLiveMatches:exact,
      changedOrDifferent:candidates.filter(x=>byCampaign.has(x.campaign)&&!versions.has(x.version)).length},
    guidesToReview:reviewArticleLinks(live).map(row=>row.slug),
    ledger:Object.fromEntries([...seen].sort((a,b)=>b[1][1]-a[1][1]||a[0].localeCompare(b[0])).slice(0,5000))};
}

export function formatCampaignReport(report) {
  const c=report.observed, q=report.pending, w=report.weeks[report.week];
  return '\n## Aktionen in Wien · Vergleichsmessung\n\n' +
    (report.baselineReset ? '- Frühere Messreihe unvollständig. Neue Ausgangsmessung erforderlich.\n' : '') +
    '- Lokaler Bestand mit '+c.campaigns+' Kampagnen, '+c.variants+' Varianten, '+c.versions+' Versionen und '+c.conflicts+' Widersprüchen.\n' +
    '- Hinweise auf '+c.kinds.pair+' Paare, '+c.kinds.free+' Gratisaktionen und '+c.kinds.discount+' starke Rabatte. Bedingungen und Einlösung separat prüfen.\n' +
    '- '+q.exactLiveMatches+' offene Karten mit identischer Live-Version, '+q.changedOrDifferent+' mit abweichenden Angaben derselben Kampagne. Keine automatische Zusammenlegung.\n' +
    (report.status==='http-matched'
      ? '- Öffentlicher Feed vollständig abgeglichen. Woche ab '+report.week+' mit '+(w?.firstObserved||0)+' neuen Zielaktionen seit Messbeginn, davon '+(w?.inWindow||0)+' mit rechnerischer Restzeit. Der Erstbestand zählt separat.\n'
      : '- Öffentlicher Feed nicht versionsgleich bestätigt. Die Wochenzählung wurde nicht fortgeschrieben.\n') +
    '- Ratgeber mit geänderter Angebotsfassung zur Prüfung – '+(report.guidesToReview.join(', ')||'keine')+'.\n';
}
