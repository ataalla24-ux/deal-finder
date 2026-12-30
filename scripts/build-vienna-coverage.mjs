import { districtAccountReads } from '../scraper/vienna-district-accounts.js';
import { activeDealCounts } from '../scraper/vienna-district-deals.js';
import { districtReport, districtWebsites } from '../scraper/vienna-district-rotation.js';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { officialInventory } from '../scraper/vienna-official-categories.js';
import { coverageSnapshot } from './vienna-coverage-snapshot.mjs';
import { auditLocations, readResearchInputs, researchLocations } from '../scraper/vienna-location-research.js';
import { validPlan, paths, clockDay } from '../scraper/vienna-search-plan.js';

const root = new URL('../', import.meta.url);
const read = (file) => JSON.parse(readFileSync(new URL(file, root), 'utf8'));

const args = process.argv.slice(2);
if (args.length > 1 || (args.length && !['--write','--summary','--inventory'].includes(args[0]))) {
  throw new Error('Usage: node scripts/build-vienna-coverage.mjs [--write|--summary|--inventory]');
}

const now = new Date();
const {inputs,scan,registry,report}=coverageSnapshot(read,now);
if(scan.report?.status==='completed') {
  const {day,urls,paths,aliases,checked,readable,held,remaining,otherCollector,excluded,unconfirmedHosts}=scan.report;
  report.dailyWebsites={day,urls,paths,aliases,checked,readable,held,remaining,otherCollector,excluded,unconfirmedHosts};
}
const power=read('docs/power-scraper-report.json');
report.officialCategories=officialInventory(scan,power,now);
const research=readResearchInputs(read);
const audit = auditLocations({directory:inputs.directory, registry, websites:inputs.websiteState,
  offers:inputs.offerState, power,
  scans:inputs.instagramScanState, inputs:research, now});
report.locationResearch = audit.summary;
const plan=read(paths.plan);
const web=read(paths.web).entries;
const checks=read(paths.checks).entries;
const today=clockDay(now);
// Aggregate actual same-day reads only. Reservations, stale reports and
// globally active hashtags are not successful district observations.
const {directory}=researchLocations(inputs.directory,research,now);
const webEvidence=districtWebsites(directory,inputs.websiteState,now);
const optional=file=>{try {return read(file);} catch {return null;}};
const feed=optional('docs/deals.json'), map=optional('docs/deal-map-locations.json');
const counts=Array.isArray(feed?.deals) && Array.isArray(map?.locations) ? activeDealCounts(feed,map,now) : null;
const accounts=districtAccountReads(optional('docs/vienna-discovery-accounts.json'),inputs.instagramScanState,now);
report.dailyDistricts={day:today,...districtReport(webEvidence,counts,accounts)};
const inDay=entry=>entry && Number.isFinite(Date.parse(entry.at)) && Date.parse(entry.at)<=+now
  && clockDay(new Date(entry.at))===today;
const items=validPlan(plan,now)?plan.items:[];
const hits=items.map(v=>web[v.key]).filter(inDay);
const visits=items.map(v=>checks[v.key]).filter(inDay);
const daily=report.venueSearch={
  day:today,limit:50,localChecks:items.length,withLocalHints:items.filter(i=>i.hints.length).length,
  allocated:Object.fromEntries(['gap','change','rotation'].map(k=>[k,items.filter(i=>i.allocation===k).length])),
  searchAddresses:items.filter(i=>i.address==='directory').length,
  suggestedAddresses:items.filter(i=>i.address==='suggestion').length,
  webSearches: hits.filter(h=>h.status==='searched').length,
  failed: hits.filter(h=>h.status==='failed').length,
  directoryHints:hits.filter(h=>h.directories?.length).length,
  editorialHints:hits.filter(h=>h.status==='editorial-hint').length,
  pageChecks:visits.length,verified:visits.filter(h=>h.status==='verified').length,
  pending:visits.filter(h=>h.status==='pending').length,
  conflicts:visits.filter(h=>h.status==='conflict').length,
  deferred:visits.filter(h=>h.status==='deferred').length,
};

if (args[0] === '--write') {
  const files = [
    { path: 'reviews/vienna-coverage-registry.json', value: JSON.stringify(registry) },
    { path: 'docs/vienna-coverage-report.json', value: JSON.stringify(report, null, 2) },
  ].map(item => ({ ...item, target: new URL(item.path, root), temp: new URL(`${item.path}.${process.pid}.tmp`, root) }));
  try {
    for (const item of files) writeFileSync(item.temp, `${item.value}\n`, { flag: 'wx' });
    for (const item of files) renameSync(item.temp, item.target);
  } finally {
    for (const item of files) rmSync(item.temp, { force: true });
  }
}
if (args[0]==='--summary') {
  const c=audit.summary;
  const coverage=report.dailyDistricts;
  console.log(coverage.day+' · Erfolgreiche Abrufe in '+coverage.covered+' von 23 Bezirken (Website oder vollständiger Instagram-Abruf).');
  if(coverage.missing.length) console.log('Noch ohne bestätigten Abruf: '+coverage.missing.join(', ')+'.');
  console.log('\n| Bezirk | Lokale Deals laut Feed | Websites geprüft | Lesbar | Vollständige Profilabrufe |');
  console.log('| --- | ---: | ---: | ---: | ---: |');
  for(const r of coverage.rows) console.log('| '+[r.district,r.activeDeals??'–',r.websiteChecks,r.readableWebsites,r.completedAccounts].join(' | ')+' |');
  console.log('');
  if(report.dailyWebsites) {
    const r=report.dailyWebsites;
    console.log(r.day+' · '+r.checked+' von '+r.paths+' Seiten geprüft, '+r.readable+' lesbar, '+
      r.held+' zurückgestellt, '+r.otherCollector+' separat betreut, '+r.remaining+' offen.');
  }
  console.log('## Wiener Gastronomie · '+new Intl.DateTimeFormat('de-AT',{timeZone:'Europe/Vienna'}).format(now));
  console.log(c.locations+' Standorte, davon '+c.withoutEligibleSource+' ohne geeignete Quelle und '+c.withoutRecentRead+' ohne erfolgreichen Abruf in den letzten 45 Tagen.');
  console.log(c.newEntries+' neue Einträge, '+c.changedNames+' Namensänderungen, '+c.possibleOpenings+' mögliche Neueröffnungen.');
  console.log(daily.localChecks+' von maximal 50 Lokalen abgeglichen, '+daily.withLocalHints+' mit lokalen Hinweisen. '+
    daily.webSearches+' in erfolgreichen Websuchen, '+daily.failed+' in fehlgeschlagenen Suchen. '+
    daily.pageChecks+' Seitenprüfungen, '+daily.verified+' mit Beleg, '+daily.conflicts+' mit Konflikt, '+daily.deferred+' zurückgestellt.');
  console.log('\n| Bezirk | Standorte | Website | Instagram | Ohne Quelle | Ohne aktuellen Abruf |');
  console.log('| --- | ---: | ---: | ---: | ---: | ---: |');
  for (const g of c.districts) console.log('| '+[g.district||'Ungeklärt',g.locations,g.website,g.instagram,
    g.withoutEligibleSource,g.withoutRecentRead].join(' | ')+' |');
} else console.log(JSON.stringify(args[0]==='--inventory' ? audit : report, null, 2));
