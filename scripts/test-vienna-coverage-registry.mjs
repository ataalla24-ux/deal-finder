import assert from 'node:assert/strict';
import test from 'node:test';
import { buildViennaCoverage } from '../scraper/vienna-coverage-registry.js';
import { buildMerchantDirectory, extractMerchantLinks } from '../scraper/vienna-merchant-discovery.js';
import { runDiscovery } from './discover-vienna-merchants.mjs';

const now = new Date('2026-12-03T19:00:00Z');
const seen = '2026-11-29T12:00:00.000Z';
const success = '2026-11-30T12:00:00.000Z';
const attempted = '2026-12-02T12:00:00.000Z';
const merchant = (id, fields = {}) => ({ id: `node/${id}`, name: `Merchant ${id}`, kind: 'cafe',
  observedAt: seen, ...fields });
const build = (merchants, evidence = {}) => buildViennaCoverage({ now, directory: { generatedAt: seen, merchants }, ...evidence });
const civic = (id, address) => ({ kind: 'vienna-address-register', sourceId: `ADRESSENOGD.${id}`,
  address, sourceUrl: 'https://data.wien.gv.at/daten/geo?service=WFS', observedAt: seen });

test('only exact locally documented Vienna postcodes fill gaps; disagreement stays unknown', () => {
  const branches = [merchant(1, { address: 'Probeweg 8 Wien' }), merchant(2, { address: 'Probeweg 8a Wien' }),
    merchant(3, { address: 'Testgasse 2 Wien' }), merchant(4, { address: 'Testgasse 2 1030 Wien', postcode: '1040' }),
    merchant(5, { postcode: '1220' }), merchant(6, { address: 'Beispielgasse 1, 1080 Wien' }),
    merchant(7, { name: 'Cafe A', address: 'Platzgasse 12' }), merchant(8, { name: 'Cafe B', address: 'Platzgasse 12' })];
  const addressEvidence = [civic(1, 'Probeweg 8, 1180 Wien'), civic(2, 'Probeweg 8, 1180 Wien'),
    civic(3, 'Testgasse 2, 1030 Wien'), civic(4, 'Testgasse 2, 1040 Wien'),
    { ...civic(5, 'Probeweg 8a, 1190 Wien'), sourceUrl: 'https://data.wien.gv.at.attacker.example/' },
    { kind: 'reviewed-merchant-address', venueName: 'Cafe A', address: 'Platzgasse 12, 1050 Wien',
      sourceId: 'approved-cafe-a', sourceUrl: 'https://cafe-a.example/filiale' }];
  const { registry, report } = build(branches, { addressEvidence });
  assert.deepEqual(registry.branches.map(row => row.postcode), ['1180', null, null, null, '1220', '1080', '1050', null]);
  assert.equal(registry.branches[0].districtEvidence.kind, 'vienna-address-register');
  assert.equal(registry.branches[5].districtEvidence.kind, 'directory-address-postcode');
  assert.deepEqual(registry.branches[3].districtEvidence.postcodes, ['1030', '1040']);
  assert.equal(report.totals.postcodeFilled, 3);
  assert.equal(report.totals.postcodeConflicts, 2);
  assert.equal(report.districts.length, 24);
  assert.equal(report.districts.find(row => row.postcode === null).branches, 4);
  assert.equal(report.districts.find(row => row.postcode === '1180').byCategory.coffee, 1);
  assert(report.gaps.unseededCategories.includes('shopping'));
  assert.deepEqual(build([...branches].reverse(), { addressEvidence: [...addressEvidence].reverse() }), { registry, report });
});

test('common website requires matching identity; shared tenants and moderated links stay unassigned', () => {
  const site = 'https://mall.example/';
  const storefrontA = `${site}store-a`;
  const storefrontB = 'https://www.mall.example/store-b';
  const { registry, report } = build([
    merchant(1, { name: 'Gleicher Händler', website: storefrontA, postcode: '1010', instagram: 'blocked.cafe' }),
    merchant(2, { name: 'Gleicher Händler', website: storefrontA, postcode: '1020', instagram: 'directory.cafe' }),
    merchant(3, { name: 'Anderer Händler', website: storefrontB, postcode: '1030' }),
    merchant(4, { name: 'Gleicher Händler' }), merchant(5, { website: 'https://shop.example/?token=PRIVATE-VALUE' }),
  ], {
    websiteState: { [storefrontA]: { status: 'ok', checkedAt: success, lastSuccessfulAt: success,
      coverageLinkEvidence: { pageUrl: site, observedAt: success, handles: ['mall.affiliated'],
        offerUrls: [`${site}specials`], socialLinks: { facebook: ['https://www.facebook.com/mallaffiliated/'] } } } },
    instagramRegistry: { accounts: [{ username: 'blocked.cafe', blockedByModeration: true }] },
  });
  assert.equal(registry.businesses.length, 4);
  assert.equal(registry.sources.length, 3);
  const stores = registry.sources.filter(source => source.platform === 'website');
  assert(stores.every(source => source.ownership === 'shared-unresolved'));
  assert.deepEqual(stores.find(source => source.url === storefrontA).branchIds, ['node/1', 'node/2']);
  assert.deepEqual(stores.find(source => source.url === storefrontB).branchIds, ['node/3']);
  const direct = registry.sources.find(source => source.platform === 'instagram');
  assert.equal(direct.url, 'https://www.instagram.com/directory.cafe/');
  assert.equal(direct.ownership, 'discovery-lead');
  assert.deepEqual(direct.provenance, ['directory-tag']);
  assert.equal(report.platforms.instagram.linkedBranches, 1);
  assert.equal(report.platforms.facebook.linkedSources, 0);
  assert(!JSON.stringify(registry).includes('PRIVATE-VALUE'));
});

test('failed web check cannot refresh content; a partial Graph response is separate from completed and saved evidence', () => {
  const website = 'https://cafe.example/';
  const offer = `${website}angebote`;
  const { registry, report } = build([merchant(1, { website, instagram: 'direct.merchant', postcode: '1100' })], {
    websiteState: { [website]: { checkedAt: attempted, lastSuccessfulAt: success, status: 'deferred',
      coverageLinkEvidence: { pageUrl: website, observedAt: success, offerUrls: [offer, 'https://other.example/angebote'],
        handles: ['official.merchant', 'evidence.only'], socialLinks: { instagram: ['https://instagram.com/official.merchant/'],
          facebook: ['https://facebook.com/cafewien/'], tiktok: ['https://tiktok.com/@cafewien'] } } } },
    offerState: { [offer]: { checkedAt: seen, status: 'ok' } },
    instagramRegistry: { generatedAt: attempted, accounts: [{ username: 'direct.merchant', accountType: 'merchant', viennaVerified: true }] },
    instagramScanState: { sources: {
      'account:direct.merchant': { checkpoint: { lastAttemptAt: attempted, lastSuccessfulAt: success } },
      'account:official.merchant': { updatedAt: attempted, report: { pages: 1, incomplete: true }, checkpoint: { lastAttemptAt: attempted } },
    } },
    instagramEvidence: { generatedAt: attempted, posts: [{ ownerUsername: 'evidence.only', sourcePublishedAt: seen,
      sourcePublishedAtSource: 'instagram-graph-timestamp', verifiedAt: attempted, url: 'https://www.instagram.com/p/TEST1/' }] },
    tiktokEvidence: { originalInspections: { entries: [{ url: 'https://www.tiktok.com/@cafewien/video/7123456789012345678',
      attemptedAt: attempted, verifiedAt: attempted, publishedAt: seen }] } },
  });
  const byUrl = new Map(registry.sources.map(row => [row.url, row]));
  assert.equal(byUrl.get(website).lastAttemptAt, attempted);
  assert.equal(byUrl.get(website).lastSuccessfulAt, success);
  assert.equal(byUrl.get(website).latestStatus, 'deferred');
  assert.equal(byUrl.get(offer).lastSuccessfulAt, seen);
  assert(!byUrl.has('https://other.example/angebote'));
  assert.equal(byUrl.get('https://www.instagram.com/direct.merchant/').registryVerifiedMerchant, true);
  const partial = byUrl.get('https://www.instagram.com/official.merchant/');
  assert.equal(partial.accessBasis, 'partial-graph-profile-read');
  assert.equal(partial.lastPartialReadAt, attempted);
  assert.equal(partial.lastSuccessfulAt, null);
  assert.equal(partial.lastSeenAt, success);
  assert.deepEqual(partial.provenance, ['website-mention', 'website-profile-link']);
  const saved = byUrl.get('https://www.instagram.com/evidence.only/');
  assert.equal(saved.accessBasis, 'graph-original-in-saved-evidence');
  assert.equal(saved.lastOriginalPublishedAt, seen);
  assert.equal(saved.lastAttemptAt, null);
  assert.equal(saved.lastSuccessfulAt, null);
  assert.equal(saved.ownership, 'discovery-lead');
  assert.deepEqual(saved.provenance, ['website-mention']);
  assert.equal(report.platforms.instagram.mentionOnlySources, 1);
  assert.equal(byUrl.get('https://www.facebook.com/cafewien/').accessBasis, 'no-success-proven');
  assert.equal(byUrl.get('https://www.tiktok.com/@cafewien').accessBasis, 'public-original-only');
  assert.equal(report.platforms.tiktok.sourcesWithSuccessfulRead, 0);
  assert.equal(report.platforms.tiktok.sourcesWithPublicOriginal, 1);
  assert.equal(report.basis.directoryObservedAt, seen);
  assert.equal(report.generatedAt, now.toISOString());
});

test('only direct merchant profile links are captured from directory tags and public link markup', () => {
  const directory = buildMerchantDirectory({ elements: [{ type: 'node', id: 1, tags: { name: 'Cafe Wien', amenity: 'cafe',
    'contact:facebook': 'https://m.facebook.com/CafeWien/?utm_source=public', 'contact:tiktok': 'https://tiktok.com/@Cafe.Wien' } }] }, now);
  assert.equal(directory.merchants[0].facebook, 'https://www.facebook.com/cafewien/');
  assert.equal(directory.merchants[0].tiktok, 'https://www.tiktok.com/@cafe.wien');
  const links = extractMerchantLinks(`<footer>
    <a href="https://facebook.com/CafeWien/?ref=footer">Official</a>
    <a href="https://facebook.com/groups/private">Group</a>
    <a href="https://facebook.com/profile.php?id=1">Unproven person</a>
    <a href="https://facebook.com.evil.example/CafeWien">Bad host</a>
    <a href="https://www.tiktok.com/@cafe.wien">Official</a>
    <a href="https://tiktok.com/@cafe.wien/video/7123456789">Video</a>
    <a href="https://instagram.com/cafewien/">Official</a>
  </footer><article><a href="https://facebook.com/unrelated.page">Read a story</a>
    <a href="https://instagram.com/cafe.scout/">Article source</a></article>`, 'https://cafe.example/');
  assert.deepEqual(links.handles, ['cafewien', 'cafe.scout'], 'existing discovery still sees generic Instagram mentions');
  assert.deepEqual(links.socialLinks, { instagram: ['https://www.instagram.com/cafewien/'],
    facebook: ['https://www.facebook.com/cafewien/'], tiktok: ['https://www.tiktok.com/@cafe.wien'] });
});

test('invalid saved calendar clocks cannot become valid access receipts or current link observations', () => {
  const website = 'https://cafe.example/';
  const { registry, report } = build([merchant(1, { website })], { websiteState: { [website]: {
    status: 'ok', checkedAt: '2026-02-31T12:00:00Z', handles: ['calendar.rollover'],
  } } });
  assert.equal(registry.sources.length, 1);
  assert.equal(registry.sources[0].lastAttemptAt, null);
  assert.equal(registry.sources[0].lastSuccessfulAt, null);
  assert.equal(registry.sources[0].latestStatus, 'unknown');
  assert.equal(report.platforms.website.sourcesWithSuccessfulRead, 0);
});

test('ordinary web capture keeps historical read evidence across a blocked retry without extra requests', async () => {
  const website = 'https://cafe.example/';
  const directoryPath = 'reviews/vienna-merchant-directory.json';
  const statePath = 'reviews/vienna-merchant-website-state.json';
  const files = { [directoryPath]: { generatedAt: success, merchants: [merchant(1, { observedAt: success, website })] } };
  const requests = [];
  const options = { now: new Date(success), curatedPages: [], wait: async () => {}, log: () => {},
    read: (path, fallback) => files[path] || fallback, save: (path, value) => { files[path] = value; },
    fetchImpl: async () => { throw new Error('No directory network'); },
    fetchPage: async (url) => {
      requests.push(url);
      if (url.endsWith('robots.txt')) return { status: 404, headers: {} };
      return { status: 200, url, headers: { 'content-type': 'text/html' },
        body: '<footer><a href="https://facebook.com/cafewien">Facebook</a></footer>' };
    },
  };
  await runDiscovery(options);
  const later = new Date('2026-12-02T13:00:00Z');
  const prior = files[statePath][website];
  // This fixture represents a due retry without aging the directory's own clock.
  prior.checkedAt = '2026-11-01T12:00:00.000Z';
  await runDiscovery({ ...options, now: later, fetchPage: async (url) => {
    requests.push(url);
    return { status: 403, headers: { 'retry-after': '2678400' } };
  } });
  const after = files[statePath][website];
  assert.deepEqual(requests, [`${website}robots.txt`, website, `${website}robots.txt`]);
  assert.equal(after.status, 'deferred');
  assert.equal(after.checkedAt, later.toISOString());
  assert.equal(after.lastSuccessfulAt, success);
  assert.equal(after.coverageLinkEvidence.observedAt, success);
  assert.deepEqual(after.coverageLinkEvidence.socialLinks, { facebook: ['https://www.facebook.com/cafewien/'] });
  assert.equal(after.retryAt, '2027-01-02T13:00:00.000Z');
});

test('ordinary web capture cannot commit secret-bearing redirects or unsafe old nested metadata', async () => {
  const website = 'https://cafe.example/';
  const statePath = 'reviews/vienna-merchant-website-state.json';
  const redirect = 'https://cafe.example/account/callback?token=MOCK-CREDENTIAL';
  const requests = [];
  const staleEvidence = { observedAt: success, basis: 'MOCK-CREDENTIAL', handles: ['old.cafe', 'https://user:MOCK-CREDENTIAL@instagram.com/private/'],
    offerUrls: [`${website}angebote`, `${website}angebote?token=MOCK-CREDENTIAL`, `${website}%2572eset/MOCK-CREDENTIAL`, `${website}angebot%3Btoken/MOCK-CREDENTIAL`, `${website}%zz/MOCK-CREDENTIAL`],
    socialLinks: { facebook: ['https://facebook.com/old.cafe/', 'https://facebook.com/other.cafe/?session=MOCK-CREDENTIAL'],
      accessToken: ['MOCK-CREDENTIAL'] } };
  const captures = [];
  for (const pageUrl of [website, redirect]) {
    requests.length = 0;
    const state = { status: 'ok', policyVersion: 2, checkedAt: '2026-11-01T12:00:00.000Z',
      lastSuccessfulAt: success, coverageLinkEvidence: { ...staleEvidence, pageUrl } };
    const files = { 'reviews/vienna-merchant-directory.json': { generatedAt: attempted, merchants: [merchant(1, { website })] },
      [statePath]: { [website]: state } };
    await runDiscovery({ now, curatedPages: [], wait: async () => {}, log: () => {},
      read: (path, fallback) => files[path] || fallback, save: (path, value) => { files[path] = value; },
      fetchImpl: async () => { throw new Error('No directory network'); },
      fetchPage: async (url) => {
        requests.push(url);
        if (url.endsWith('robots.txt')) return { status: 404, headers: {} };
        return { status: 200, url: redirect, headers: { 'content-type': 'text/html' },
          body: '<footer><a href="https://instagram.com/fresh.cafe/">Instagram</a><a href="/angebote">Offers</a></footer>' };
      },
    });
    const after = files[statePath][website];
    assert.deepEqual(requests, [`${website}robots.txt`, website]);
    assert.deepEqual(after.handles, ['fresh.cafe'], 'legacy discovery still processes the response');
    assert.deepEqual(after.offerUrls, [`${website}angebote`]);
    assert.equal(after.status, 'ok');
    assert(!JSON.stringify(after).includes('MOCK-CREDENTIAL'));
    captures.push(after);
  }
  assert.equal(captures[0].lastSuccessfulAt, success);
  assert.deepEqual(captures[0].coverageLinkEvidence, { pageUrl: website, observedAt: success,
    handles: ['old.cafe'], offerUrls: [`${website}angebote`], socialLinks: { facebook: ['https://www.facebook.com/old.cafe/'] },
    basis: 'same-merchant-host-response' });
  assert.equal(captures[1].lastSuccessfulAt, null);
  assert.equal(captures[1].coverageLinkEvidence, undefined);
});

test('coverage registry rejects sensitive paths and cannot advance link dates past the access receipt', () => {
  const safe = 'https://cafe.example/';
  const { registry } = build([
    merchant(1, { website: safe }), merchant(2, { website: 'https://cafe.example/%72eset/secret' }),
    merchant(3, { website: 'https://private.example/callback/secret' }),
    merchant(4, { website: 'https://cafe.local./angebote' }), merchant(5, { website: 'https://cafe.example/%zz' }),
  ], { websiteState: { [safe]: { checkedAt: attempted, lastSuccessfulAt: success, status: 'deferred',
    coverageLinkEvidence: { pageUrl: safe, observedAt: attempted, handles: ['too.recent'], offerUrls: [`${safe}angebote`] } } } });
  assert.deepEqual(registry.sources.map(row => row.url), [safe]);
  assert.equal(registry.sources[0].lastSuccessfulAt, success);
});

test('exact conditional revalidation advances access time but only keeps sanitized content evidence', async () => {
  const website = 'https://cafe.example/';
  const statePath = 'reviews/vienna-merchant-website-state.json';
  const files = { 'reviews/vienna-merchant-directory.json': { generatedAt: attempted, merchants: [merchant(1, { website })] },
    [statePath]: { [website]: { status: 'ok', policyVersion: 2, checkedAt: '2026-11-01T12:00:00.000Z',
      lastSuccessfulAt: success, offerHash: 'prior-empty-page-hash', validatorUrl: website, etag: 'etag', handles: ['old.cafe'],
      socialLinks: { facebook: ['https://facebook.com/old.cafe/?session=MOCK-CREDENTIAL'] },
    } } };
  await runDiscovery({ now, curatedPages: [], wait: async () => {}, log: () => {},
    read: (path, fallback) => files[path] || fallback, save: (path, value) => { files[path] = value; },
    fetchImpl: async () => { throw new Error('No directory network'); },
    fetchPage: async (url, _hops, _origin, _allowedPath, validators) => {
      if (url.endsWith('robots.txt')) return { status: 404, headers: {} };
      assert.deepEqual(validators, { 'if-none-match': 'etag' });
      return { status: 304, url, headers: {} };
    },
  });
  const after = files[statePath][website];
  assert.equal(after.lastSuccessfulAt, now.toISOString());
  assert.equal(after.coverageLinkEvidence.observedAt, success);
  assert.deepEqual(after.coverageLinkEvidence.handles, ['old.cafe']);
  assert(!JSON.stringify(after).includes('MOCK-CREDENTIAL'));
});
