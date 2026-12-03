import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { buildViennaCoverage } from '../scraper/vienna-coverage-registry.js';
import { verifiedLocation } from './deal-map-enrichment.mjs';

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
if (args.length > 1 || (args.length && args[0] !== '--write')) throw new Error('Usage: node scripts/build-vienna-coverage.mjs [--write]');

const now = new Date();
const { registry, report } = buildViennaCoverage({
  now, addressEvidence: verifiedAddressInputs(now),
  directory: read('reviews/vienna-merchant-directory.json'),
  websiteState: read('reviews/vienna-merchant-website-state.json'),
  offerState: read('reviews/vienna-merchant-offer-state.json'),
  instagramRegistry: read('docs/instagram-merchant-registry.json'),
  instagramEvidence: read('docs/instagram-graph-post-evidence.json'),
  instagramScanState: read('docs/meta-instagram-scan-state.json'),
  tiktokEvidence: read('docs/tiktok-scanner-report.json'),
});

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
console.log(JSON.stringify(report, null, 2));
