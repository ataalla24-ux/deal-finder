import { buildViennaCoverage } from '../scraper/vienna-coverage-registry.js';
import { verifiedLocation } from './deal-map-enrichment.mjs';
import { dailyPath, mergeDaily } from '../scraper/vienna-daily-plan.js';

function verifiedAddressInputs(read,now) {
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

// Producer and checkpoint verifier must derive identical bytes. The latter
// supplies a reader of regular JSON blobs from one immutable commit.
export function coverageSnapshot(read, now) {
  const inputs = {
    now, addressEvidence: verifiedAddressInputs(read,now),
    directory: read('reviews/vienna-merchant-directory.json'),
    websiteState: read('reviews/vienna-merchant-website-state.json'),
    offerState: read('reviews/vienna-merchant-offer-state.json'),
    instagramRegistry: read('docs/instagram-merchant-registry.json'),
    instagramEvidence: read('docs/instagram-graph-post-evidence.json'),
    instagramScanState: read('docs/meta-instagram-scan-state.json'),
    tiktokEvidence: read('docs/tiktok-scanner-report.json'),
  };
  const scan=read(dailyPath);
  mergeDaily(scan,inputs.websiteState,inputs.offerState,now);
  const { registry, report } = buildViennaCoverage(inputs);
  return {inputs,scan,registry,report};
}
