import { instagramHandle, merchantProfileEvidence, selectDiscoveryAccounts } from './vienna-merchant-discovery.js';
import { researchUrl } from './vienna-location-research.js';
import { siteHost } from './centre-merchant-pages.js';

const current = (value, now) => typeof value === 'string' && Date.parse(value) <= +now
  && Date.parse(value) >= +now - 45 * 86400000
  && new Date(value).toISOString() === value.replace(/(\d\d:\d\d:\d\d)Z$/, '$1.000Z');

function unique(map, key, value) {
  if (!map.has(key)) map.set(key, value);
  else if (map.get(key) !== value) map.set(key, null);
}

// A scheduling hint only. Recheck the directory against the existing discovery
// catalog. A failed homepage, its cached mentions and its old offers cannot
// establish a profile, a location, a fresh Graph read or a deal.
export function instagramRecovery({directory, state, discovery, now, allowed, blocked}) {
  const usernames = new Set(), websites = new Set();
  const result = () => ({usernames, websites, summary:{websites:websites.size, profiles:usernames.size}});
  if (!Array.isArray(directory?.merchants) || !state || !Array.isArray(discovery?.accounts)
    || !(now instanceof Date) || !Number.isFinite(+now) || typeof allowed !== 'function'
    || !(blocked instanceof Set)) return result();
  const accounts = selectDiscoveryAccounts(discovery, now, 5000);
  if (!accounts.length) return result();
  const proofs = merchantProfileEvidence(directory, state, now);
  const venues = new Map(), owners = new Map(), profiles = new Map(), sources = new Map();
  for (const venue of directory.merchants) {
    unique(venues, venue.sourceUrl, venue);
    const website = researchUrl(venue.website);
    if (!website) continue;
    const host = siteHost(website);
    const name = String(venue.name || '').trim().toLowerCase();
    unique(owners, host, name);
    const proof = proofs.get(venue.sourceUrl);
    if (proof) unique(profiles, host, proof.username);
  }
  for (const account of accounts) {
    for (const row of account.merchants) unique(sources, row?.sourceUrl, account.username);
  }
  for (const {username, merchants} of accounts) {
    if (blocked.has(username)) continue;
    for (const row of merchants) {
      if (!row?.sourceUrl) continue;
      const venue = venues.get(row.sourceUrl), proof = proofs.get(row.sourceUrl);
      const website = row.website, receipt = state[website];
      if (!venue || !website || receipt?.status !== 'deferred' || !current(receipt.checkedAt, now)
        || proof?.username !== username || sources.get(row.sourceUrl) !== username
        || venue.website !== website || proof.website !== website || researchUrl(website) !== website
        || row.sourceUrl !== 'https://www.openstreetmap.org/' + venue.id
        || venue.name !== row.merchant || venue.observedAt !== row.observedAt
        || Date.parse(row.observedAt) > Date.parse(discovery.generatedAt)
        || Date.parse(row.profileObservedAt) > Date.parse(discovery.generatedAt)
        || proof.observedAt !== row.profileObservedAt || proof.evidenceKind !== row.profileEvidenceKind) continue;
      // Old links can reveal a conflict, never supply positive proof.
      const prior = receipt.coverageLinkEvidence?.socialLinks?.instagram;
      if (prior != null && (!Array.isArray(prior) || prior.some(url => instagramHandle(url) !== username))) continue;
      const host = siteHost(website);
      if (!owners.get(host) || profiles.get(host) !== username
        || !allowed(website, venue) || !allowed('https://www.instagram.com/' + username + '/', venue)
        || (proof.pageUrl && !allowed(proof.pageUrl, venue))) continue;
      usernames.add(username);
      websites.add(website);
    }
  }
  return result();
}
