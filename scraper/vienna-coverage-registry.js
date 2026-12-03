import { createHash } from 'node:crypto';
import { instagramHandle, merchantCoverageProfile, merchantCoverageWebsite, merchantWebsite } from './vienna-merchant-discovery.js';

const platforms = ['website', 'instagram', 'facebook', 'tiktok'];
const districtCodes = Array.from({ length: 23 }, (_, index) => String(1010 + index * 10));
const viennaPostcode = /^1(?:0[1-9]|1\d|2[0-3])0$/;
const postalAddress = /[,\s]+(\d{4})\s+(?:Wien|Vienna)(?:[,\s]+(?:Österreich|Austria))?$/i;
const shopKinds = new Map([
  ['restaurant', 'food'], ['fast_food', 'food'], ['food_court', 'food'], ['deli', 'food'],
  ['cafe', 'coffee'], ['bakery', 'bakery'], ['confectionery', 'bakery'], ['ice_cream', 'bakery'],
  ['bar', 'drinks'], ['pub', 'drinks'], ['supermarket', 'supermarket'], ['retail', 'shopping'],
  ['museum', 'culture'], ['theatre', 'culture'], ['family', 'family'], ['sports_centre', 'sports'],
  ['events', 'events'], ['services', 'services'],
]);
const text = (value, limit) => typeof value === 'string'
  ? value.normalize('NFC').replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, limit) : '';
const key = (value) => text(value, 300).toLowerCase();
const hash = (value) => createHash('sha256').update(value).digest('hex').slice(0, 20);
const list = (value) => Array.isArray(value) ? value : [];

function evidenceClock(value, now) {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:?\d{2})$/.exec(value);
  if (!match) return null;
  const localClock = `${match[1]}.${(match[2] || '').padEnd(3, '0')}Z`;
  const localTime = Date.parse(localClock);
  if (!Number.isFinite(localTime) || new Date(localTime).toISOString() !== localClock) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && timestamp <= +now ? new Date(timestamp).toISOString() : null;
}

const latest = (left, right) => left > right || !right ? left : right;

function publicWebsite(value, addressReference = false) {
  return merchantCoverageWebsite(value, addressReference ? 'vienna-address-register' : 'tracking');
}

const siteHost = (url) => new URL(url).hostname.replace(/^www\./, '');

function streetKey(address, postcode = '') {
  let street = text(address, 250).replace(postalAddress, '').replace(/[,\s]+(?:Wien|Vienna)$/i, '');
  if (viennaPostcode.test(postcode) && street.endsWith(` ${postcode}`)) street = street.slice(0, -5);
  // Keep the entire house number and letter, including sub-addresses. Never
  // use a district, street name alone, area/city proximity or a nearby pin.
  return /^[\p{L}][\p{L}\p{N}\s.'’/()\-]+?\s+\d{1,4}[a-z]?(?:[/-]\d{1,4}[a-z]?)*$/iu.test(street)
    ? key(street) : '';
}

function buildAddressIndex(evidence, now) {
  const index = new Map();
  for (const row of list(evidence)) {
    const postcode = text(row.address, 250).match(postalAddress)?.[1];
    const street = streetKey(row.address, postcode);
    const sourceUrl = publicWebsite(row.sourceUrl, row.kind === 'vienna-address-register');
    const sourceId = text(row.sourceId, 120);
    const venue = key(row.venueName);
    if (!street || !viennaPostcode.test(postcode) || !sourceUrl || !sourceId) continue;
    if (row.kind === 'vienna-address-register') {
      if (new URL(sourceUrl).hostname !== 'data.wien.gv.at' || !/^ADRESSENOGD\.\d+$/.test(sourceId)) continue;
    } else if (row.kind !== 'reviewed-merchant-address' || !venue) continue;
    const item = { kind: row.kind, postcode, sourceUrl, sourceId, observedAt: evidenceClock(row.observedAt, now) };
    if (!index.has(street)) index.set(street, []);
    index.get(street).push({ venue, item });
  }
  return index;
}

function districtIdentity(row, address, name, addressIndex, sourceUrl) {
  const sourcePostcode = text(row.postcode, 15);
  const embedded = address.match(postalAddress)?.[1] || '';
  const street = streetKey(address, sourcePostcode || embedded);
  const civic = (addressIndex.get(street) || []).filter(entry => !entry.venue || entry.venue === key(name)).map(entry => entry.item);
  const explicit = [sourcePostcode, embedded].filter(Boolean);
  const choices = new Set([...explicit, ...civic.map(entry => entry.postcode)]);
  if (choices.size > 1 || explicit.some(code => !viennaPostcode.test(code))) {
    return { postcode: null, sourcePostcode, districtEvidence: { kind: 'conflict', postcodes: [...choices].sort() } };
  }
  const postcode = choices.values().next().value || null;
  if (explicit.length) {
    return { postcode, sourcePostcode, districtEvidence: { kind: sourcePostcode ? 'directory-postcode' : 'directory-address-postcode', sourceUrl } };
  }
  const proof = civic.sort((a, b) => a.kind.localeCompare(b.kind) || a.sourceId.localeCompare(b.sourceId))[0];
  return { postcode, sourcePostcode, districtEvidence: proof || { kind: 'unknown' } };
}

function websiteAccess(state, now, sourceUrl) {
  const lastAttemptAt = evidenceClock(state?.checkedAt, now);
  const successful = state && Object.hasOwn(state, 'lastSuccessfulAt') ? state.lastSuccessfulAt
    : state?.status === 'ok' ? state.checkedAt : null;
  const savedPage = state?.coverageLinkEvidence && merchantCoverageWebsite(state.coverageLinkEvidence.pageUrl);
  const safeHistory = !state?.coverageLinkEvidence || savedPage && siteHost(savedPage) === siteHost(sourceUrl);
  return {
    lastAttemptAt, lastSuccessfulAt: safeHistory ? evidenceClock(successful, now) : null,
    latestStatus: lastAttemptAt && ['ok', 'deferred'].includes(state?.status) ? state.status : 'unknown',
  };
}

function mergeWebsiteAccess(source, access) {
  if (!source.lastAttemptAt || access.lastAttemptAt > source.lastAttemptAt) source.latestStatus = access.latestStatus;
  source.lastAttemptAt = latest(source.lastAttemptAt, access.lastAttemptAt);
  source.lastSuccessfulAt = latest(source.lastSuccessfulAt, access.lastSuccessfulAt);
}

function graphOriginals(evidence, now) {
  const originals = new Map();
  for (const post of list(evidence?.posts)) {
    const profile = instagramHandle(post.ownerUsername);
    const publishedAt = evidenceClock(post.sourcePublishedAt, now);
    if (!profile || !publishedAt || post.isRepost || post.sourcePublishedAtSource !== 'instagram-graph-timestamp'
      || !/^https:\/\/(?:www\.)?instagram\.com\/(?:p|reels?)\/[\w-]{4,32}\/?$/i.test(post.url || '')) continue;
    if (!originals.has(profile) || publishedAt > originals.get(profile)) originals.set(profile, publishedAt);
  }
  return originals;
}

function tiktokOriginals(evidence, now) {
  const originals = new Map();
  let publicOriginals = 0;
  for (const row of list(evidence?.originalInspections?.entries)) {
    const handle = /^https:\/\/www\.tiktok\.com\/@([\w.]{2,24})\/video\/\d{12,24}$/.exec(row.url || '')?.[1];
    const successfulAt = evidenceClock(row.verifiedAt, now);
    const attemptedAt = evidenceClock(row.attemptedAt, now);
    if (!handle || !successfulAt || successfulAt !== attemptedAt || !evidenceClock(row.publishedAt, now)) continue;
    const url = merchantCoverageProfile(`https://www.tiktok.com/@${handle}`, 'tiktok');
    if (!url) continue;
    publicOriginals++;
    originals.set(url, latest(originals.get(url), successfulAt));
  }
  return { originals, publicOriginals };
}

export function buildViennaCoverage({ directory, websiteState = {}, offerState = {}, instagramRegistry = {},
  instagramEvidence = {}, instagramScanState = {}, tiktokEvidence = {}, addressEvidence = [], now = new Date() } = {}) {
  const generatedAt = now.toISOString();
  if (!Array.isArray(directory?.merchants) || !directory.merchants.length) throw new Error('Empty Vienna merchant directory');
  const addressIndex = buildAddressIndex(addressEvidence, now);
  const graphPosts = graphOriginals(instagramEvidence, now);
  const tiktokPosts = tiktokOriginals(tiktokEvidence, now);
  const instagramAccounts = new Map(list(instagramRegistry.accounts).map(account => [instagramHandle(account.username), account]));
  const websiteHostBusinesses = new Map();
  const businesses = new Map();
  const sources = new Map();
  const branches = new Map();
  const directoryRows = [...directory.merchants].sort((a, b) => String(a?.id).localeCompare(String(b?.id)));

  for (const row of directoryRows) {
    const id = text(row?.id, 40);
    const name = text(row?.name, 150);
    if (!/^(?:node|way|relation)\/[1-9]\d{0,14}$/.test(id) || !name || branches.has(id)) throw new Error('Invalid or duplicate Vienna directory branch');
    const website = publicWebsite(row.website);
    // A name alone is ambiguous. A shared shopping centre site alone is too.
    const businessId = `business-${hash(JSON.stringify([key(name), website || id]))}`;
    const sourceUrl = `https://www.openstreetmap.org/${id}`;
    const address = text(row.address, 250);
    const identity = districtIdentity(row, address, name, addressIndex, sourceUrl);
    const kind = text(row.kind, 45).toLowerCase();
    const branch = { id, businessId, kind, category: shopKinds.get(kind) || 'other', address, ...identity,
      district: identity.postcode ? Number(identity.postcode.slice(1, 3)) : null,
      directoryObservedAt: evidenceClock(row.observedAt, now), sourceUrl, sourceIds: [] };
    branches.set(id, branch);
    if (!businesses.has(businessId)) businesses.set(businessId, { id: businessId, name, branchIds: [] });
    businesses.get(businessId).branchIds.push(id);
    if (website) {
      const host = siteHost(website);
      if (!websiteHostBusinesses.has(host)) websiteHostBusinesses.set(host, new Set());
      websiteHostBusinesses.get(host).add(businessId);
    }
  }

  function addSource(branch, platform, url, role, provenance, observedAt) {
    if (!url) return;
    const id = `${platform}-${hash(url)}`;
    if (!sources.has(id)) sources.set(id, {
      id, platform, url, roles: new Set(), branchIds: new Set(), provenance: new Set(), lastSeenAt: null,
      lastAttemptAt: null, lastSuccessfulAt: null, lastOriginalPublishedAt: null, latestStatus: 'unknown',
    });
    const source = sources.get(id);
    source.roles.add(role);
    source.branchIds.add(branch.id);
    source.provenance.add(provenance);
    source.lastSeenAt = latest(source.lastSeenAt, evidenceClock(observedAt, now));
    if (!branch.sourceIds.includes(id)) branch.sourceIds.push(id);
    return source;
  }

  function addInstagram(branch, value, provenance, observedAt) {
    const plain = typeof value === 'string' && /^@?[a-z0-9._]{1,30}$/i.test(value) ? value.replace(/^@/, '') : '';
    const url = merchantCoverageProfile(plain ? `https://www.instagram.com/${plain}/` : value, 'instagram');
    const handle = url && instagramHandle(url);
    const account = instagramAccounts.get(handle);
    if (!handle || account?.blockedByModeration === true) return;
    const source = addSource(branch, 'instagram', url, 'profile', provenance, observedAt);
    const scan = instagramScanState.sources?.[`account:${handle}`];
    const checkpoint = scan?.checkpoint;
    source.lastAttemptAt = evidenceClock(checkpoint?.lastAttemptAt, now);
    source.lastSuccessfulAt = evidenceClock(checkpoint?.lastSuccessfulAt, now);
    source.lastOriginalPublishedAt = graphPosts.get(handle) || null;
    if (scan?.report?.incomplete === true && Number(scan.report.pages) > 0
      && source.lastAttemptAt && source.lastAttemptAt === evidenceClock(scan.updatedAt, now)) {
      source.lastPartialReadAt = source.lastAttemptAt;
    }
    if (account?.accountType === 'merchant' && account.viennaVerified === true) source.registryVerifiedMerchant = true;
  }

  function addSocialLinks(branch, row, provenance, observedAt) {
    for (const platform of ['facebook', 'tiktok']) {
      const links = Array.isArray(row[platform]) ? row[platform].slice(0, 10) : [row[platform]];
      for (const link of links) {
        const url = merchantCoverageProfile(link, platform);
        if (!url) continue;
        const source = addSource(branch, platform, url, 'profile', provenance, observedAt);
        if (platform === 'tiktok') source.lastPublicOriginalReadAt = tiktokPosts.originals.get(url) || null;
      }
    }
  }

  for (const row of directoryRows) {
    const branch = branches.get(text(row.id, 40));
    const website = publicWebsite(row.website);
    addInstagram(branch, row.instagram, 'directory-tag', row.observedAt);
    addSocialLinks(branch, row, 'directory-tag', row.observedAt);
    if (!website) continue;
    const state = websiteState[merchantWebsite(row.website)] || websiteState[website];
    const source = addSource(branch, 'website', website, 'homepage', 'directory-tag', row.observedAt);
    const access = websiteAccess(state, now, website);
    mergeWebsiteAccess(source, access);
    if (websiteHostBusinesses.get(siteHost(website)).size !== 1) continue;
    const links = state?.coverageLinkEvidence || (state?.status === 'ok' && access.lastSuccessfulAt ? {
      pageUrl: website, observedAt: access.lastSuccessfulAt, handles: state.handles,
      socialLinks: state.socialLinks, offerUrls: state.offerUrls,
    } : null);
    const observedAt = evidenceClock(links?.observedAt, now);
    if (!access.lastSuccessfulAt || !observedAt || observedAt > access.lastSuccessfulAt) continue;
    const pageUrl = merchantCoverageWebsite(links.pageUrl);
    if (!pageUrl || siteHost(pageUrl) !== siteHost(website)) continue;
    for (const handle of list(links.handles).slice(0, 15)) addInstagram(branch, handle, 'website-mention', observedAt);
    for (const profile of list(links.socialLinks?.instagram).slice(0, 10)) {
      addInstagram(branch, profile, 'website-profile-link', observedAt);
    }
    addSocialLinks(branch, links.socialLinks || {}, 'website-profile-link', observedAt);
    for (const value of list(links.offerUrls).slice(0, 10)) {
      const offer = publicWebsite(value);
      if (!offer || new URL(offer).origin !== new URL(pageUrl).origin) continue;
      const page = addSource(branch, 'website', offer, 'offer-page', 'website-link', observedAt);
      mergeWebsiteAccess(page, websiteAccess(offerState[value] || offerState[offer], now, offer));
    }
  }

  const sourceRows = [...sources.values()].map(source => {
    const branchIds = [...source.branchIds].sort();
    const sharedWebsite = source.platform === 'website' && websiteHostBusinesses.get(siteHost(source.url))?.size > 1;
    const ambiguous = sharedWebsite || new Set(branchIds.map(id => branches.get(id).businessId)).size > 1;
    const accessBasis = source.platform === 'website' && source.lastSuccessfulAt ? 'successful-website-response'
      : source.platform === 'instagram' && source.lastSuccessfulAt ? 'completed-graph-profile-read'
        : source.platform === 'instagram' && source.lastPartialReadAt ? 'partial-graph-profile-read'
          : source.platform === 'instagram' && source.lastOriginalPublishedAt ? 'graph-original-in-saved-evidence'
            : source.platform === 'tiktok' && source.lastPublicOriginalReadAt ? 'public-original-only' : 'no-success-proven';
    return { ...source, branchIds, roles: [...source.roles].sort(), provenance: [...source.provenance].sort(),
      ownership: ambiguous ? 'shared-unresolved' : source.platform === 'website' ? 'linked-business' : 'discovery-lead', accessBasis };
  }).sort((a, b) => a.id.localeCompare(b.id));
  const branchRows = [...branches.values()].map(branch => ({ ...branch, sourceIds: branch.sourceIds.sort() }));
  const businessRows = [...businesses.values()].sort((a, b) => a.id.localeCompare(b.id));
  const registry = { schemaVersion: 1, generatedAt, attribution: '© OpenStreetMap contributors, ODbL 1.0',
    licenseUrl: 'https://www.openstreetmap.org/copyright', businesses: businessRows, branches: branchRows, sources: sourceRows };
  const watermarks = {
    directoryObservedAt: evidenceClock(directory.generatedAt, now),
    instagramRegistryGeneratedAt: evidenceClock(instagramRegistry.generatedAt, now),
    instagramOriginalEvidenceGeneratedAt: evidenceClock(instagramEvidence.generatedAt, now),
    instagramScanStateUpdatedAt: evidenceClock(instagramScanState.updatedAt, now),
    tiktokReportFinishedAt: evidenceClock(tiktokEvidence.finishedAt, now),
  };
  return { registry, report: summarizeCoverage(registry, watermarks, tiktokPosts.publicOriginals) };
}

function summarizeCoverage(registry, watermarks, tiktokOriginalCount) {
  const sourceById = new Map(registry.sources.map(source => [source.id, source]));
  const emptyCounts = () => Object.fromEntries(platforms.map(platform => [platform, 0]));
  const districts = [...districtCodes, null].map(postcode => ({ district: postcode ? Number(postcode.slice(1, 3)) : null,
    postcode, branches: 0, byCategory: {}, linkedBranches: emptyCounts() }));
  const districtByPostcode = new Map(districts.map(group => [group.postcode, group]));
  const categories = new Map([...new Set(shopKinds.values()), 'other'].map(category => [category, {
    category, branches: 0, knownDistrictBranches: 0, unknownDistrictBranches: 0,
  }]));
  const platformCoverage = Object.fromEntries(platforms.map(platform => [platform, {
    linkedSources: 0, linkedBranches: 0, sourcesWithAttempt: 0, sourcesWithSuccessfulRead: 0,
    sourcesWithPartialRead: 0, sourcesWithSavedOriginalEvidence: 0, sourcesWithPublicOriginal: 0,
    sourcesWithDirectoryTag: 0, sourcesWithWebsiteProfileLink: 0, mentionOnlySources: 0,
  }]));
  for (const source of registry.sources) {
    const counts = platformCoverage[source.platform];
    counts.linkedSources++;
    counts.sourcesWithAttempt += Number(Boolean(source.lastAttemptAt));
    counts.sourcesWithSuccessfulRead += Number(Boolean(source.lastSuccessfulAt));
    counts.sourcesWithPartialRead += Number(Boolean(source.lastPartialReadAt));
    counts.sourcesWithSavedOriginalEvidence += Number(Boolean(source.lastOriginalPublishedAt));
    counts.sourcesWithPublicOriginal += Number(Boolean(source.lastPublicOriginalReadAt));
    counts.sourcesWithDirectoryTag += Number(source.provenance.includes('directory-tag'));
    counts.sourcesWithWebsiteProfileLink += Number(source.provenance.includes('website-profile-link'));
    counts.mentionOnlySources += Number(source.provenance.length === 1 && source.provenance[0] === 'website-mention');
  }
  for (const branch of registry.branches) {
    const district = districtByPostcode.get(branch.postcode);
    const category = categories.get(branch.category);
    district.branches++;
    district.byCategory[branch.category] = (district.byCategory[branch.category] || 0) + 1;
    category.branches++;
    category[branch.postcode ? 'knownDistrictBranches' : 'unknownDistrictBranches']++;
    for (const platform of new Set(branch.sourceIds.map(id => sourceById.get(id).platform))) {
      district.linkedBranches[platform]++;
      platformCoverage[platform].linkedBranches++;
    }
  }
  const directoryBranches = registry.branches.length;
  const unknownDistrictBranches = districtByPostcode.get(null).branches;
  const postcodeFilled = registry.branches.filter(branch => branch.postcode && !branch.sourcePostcode).length;
  const postcodeConflicts = registry.branches.filter(branch => branch.districtEvidence.kind === 'conflict').length;
  const categoryRows = [...categories.values()].sort((a, b) => a.category.localeCompare(b.category));
  const unseededCategories = categoryRows.filter(item => item.category !== 'other' && !item.branches).map(item => item.category);
  return {
    schemaVersion: 1, generatedAt: registry.generatedAt,
    basis: { ...watermarks, inputSources: 'saved-local-evidence',
      meaning: 'Directory rows and linked sources, not verified offers, completeness or permission to collect.' },
    totals: { directoryBranches, businesses: registry.businesses.length, sources: registry.sources.length,
      knownDistrictBranches: directoryBranches - unknownDistrictBranches, unknownDistrictBranches, postcodeFilled, postcodeConflicts },
    districts, categories: categoryRows, platforms: platformCoverage,
    gaps: { withoutWebsite: directoryBranches - platformCoverage.website.linkedBranches,
      withoutInstagram: directoryBranches - platformCoverage.instagram.linkedBranches,
      withoutFacebook: directoryBranches - platformCoverage.facebook.linkedBranches,
      withoutTikTok: directoryBranches - platformCoverage.tiktok.linkedBranches,
      unknownDistrictBranches, postcodeConflicts, unseededCategories },
    tiktokPublicOriginalsInSavedEvidence: tiktokOriginalCount,
  };
}
