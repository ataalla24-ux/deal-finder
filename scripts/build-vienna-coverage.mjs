import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { buildViennaCoverage } from '../scraper/vienna-coverage-registry.js';
import { verifiedLocation } from './deal-map-enrichment.mjs';
import { auditLocations, readResearchInputs } from '../scraper/vienna-location-research.js';

const root = new URL('../', import.meta.url);
const read = (file) => JSON.parse(readFileSync(new URL(file, root), 'utf8'));

function verifiedAddressInputs(now) {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna' }).format(now);
  const reviewed = read('reviews/map-location-catalog.json').locations.filter(location =>
    verifiedLocation(location, today) && /^official_/.test(location.source) && /^https:\/\//.test(location.evidenceUrl || ''));
  const city = Object.values(read('reviews/map-geocode-cache.json')).filter(item => {
    if (!item.result || !verifiedLocation({ ...item.result, confidence: 1 }, today)
      || !/^ADRESSENOGD\.\d+$/.test(item.result.featureId)) return false;
    try {
      const source = new URL(item.result.source);
      const filter = source.searchParams.get('cql_filter') || '';
      return source.origin === 'https://data.wien.gv.at' && source.pathname === '/daten/geo'
        && source.searchParams.get('typeName') === 'ogdwien:ADRESSENOGD'
        && /\bNAME_STR\s+ILIKE\b/i.test(filter) && /\bNAME_ONR\s+ILIKE\b/i.test(filter) && !/\bPLZ\b/i.test(filter);
    } catch { return false; }
  });
  return [
    ...reviewed.map(item => ({ kind: 'reviewed-merchant-address', venueName: item.name,
      address: item.address, sourceUrl: item.evidenceUrl, sourceId: item.id })),
    ...city.map(item => ({ kind: 'vienna-address-register', address: item.result.address,
      sourceUrl: item.result.source, sourceId: item.result.featureId, observedAt: item.checkedAt })),
  ];
}

const args = process.argv.slice(2);
if (args.length > 1 || (args.length && !['--write','--summary','--inventory'].includes(args[0]))) {
  throw new Error('Usage: node scripts/build-vienna-coverage.mjs [--write|--summary|--inventory]');
}

const now = new Date();
const inputs = {
  now, addressEvidence: verifiedAddressInputs(now),
  directory: read('reviews/vienna-merchant-directory.json'),
  websiteState: read('reviews/vienna-merchant-website-state.json'),
  offerState: read('reviews/vienna-merchant-offer-state.json'),
  instagramRegistry: read('docs/instagram-merchant-registry.json'),
  instagramEvidence: read('docs/instagram-graph-post-evidence.json'),
  instagramScanState: read('docs/meta-instagram-scan-state.json'),
  tiktokEvidence: read('docs/tiktok-scanner-report.json'),
};
const { registry, report } = buildViennaCoverage(inputs);
const audit = auditLocations({directory:inputs.directory, registry, websites:inputs.websiteState,
  offers:inputs.offerState, power:read('docs/power-scraper-report.json'),
  scans:inputs.instagramScanState, inputs:readResearchInputs(read), now});
report.locationResearch = audit.summary;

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
  console.log('## Wiener Gastronomie · '+new Intl.DateTimeFormat('de-AT',{timeZone:'Europe/Vienna'}).format(now));
  console.log(c.locations+' Standorte, davon '+c.withoutEligibleSource+' ohne geeignete Quelle und '+c.withoutRecentRead+' ohne erfolgreichen Abruf in den letzten 45 Tagen.');
  console.log(c.newEntries+' neue Einträge, '+c.changedNames+' Namensänderungen, '+c.possibleOpenings+' mögliche Neueröffnungen.');
  console.log('\n| Bezirk | Standorte | Website | Instagram | Ohne Quelle | Ohne aktuellen Abruf |');
  console.log('| --- | ---: | ---: | ---: | ---: | ---: |');
  for (const g of c.districts) console.log('| '+[g.district||'Ungeklärt',g.locations,g.website,g.instagram,
    g.withoutEligibleSource,g.withoutRecentRead].join(' | ')+' |');
} else console.log(JSON.stringify(args[0]==='--inventory' ? audit : report, null, 2));
