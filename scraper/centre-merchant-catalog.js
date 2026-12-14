import sources from './centre-merchant-sources.json' with { type: 'json' };
import { loadDealModeration, moderationReasonForDeal } from './deal-moderation-utils.js';
import { merchantCoverageProfile, merchantCoverageWebsite } from './vienna-merchant-discovery.js';

// Only these reviewed merchant URLs are seeds. Directory IDs and store references
// document the research. Never follow them or infer redemption/coordinates.
const publicPage = value => Boolean(value && merchantCoverageWebsite(value) === value
  && !/(^|\.)westfield\./i.test(new URL(value).hostname));
const instagramUrl = handle => 'https://www.instagram.com/' + handle + '/';
const cleanHandle = handle => /^[a-z0-9._]{1,30}$/.test(handle || '')
  && merchantCoverageProfile(instagramUrl(handle), 'instagram') === instagramUrl(handle);

export function centreSources(moderation = loadDealModeration()) {
  return sources.filter(row => publicPage(row.website)
    && (!row.offerUrl || (publicPage(row.offerUrl) && new URL(row.website).origin === new URL(row.offerUrl).origin))
    && !moderationReasonForDeal({ brand: row.name, url: row.website }, moderation)
    && !(row.offerUrl && moderationReasonForDeal({ brand: row.name, url: row.offerUrl }, moderation)));
}

// An unambiguous header/footer link on the exact restaurant homepage can
// supply a missing profile. Never use embedded posts or renew links on 304.
function linkedProfile(row, page, now) {
  const proof = page?.coverageLinkEvidence;
  const profiles = proof?.socialLinks?.instagram;
  if (page?.status !== 'ok' || proof?.basis !== 'same-merchant-host-response'
    || proof.pageUrl !== row.website || !Array.isArray(profiles) || profiles.length !== 1
    || !(Date.parse(proof.observedAt) >= +now - 45 * 86400000
      && Date.parse(proof.observedAt) <= Date.parse(page.lastSuccessfulAt)
      && Date.parse(page.lastSuccessfulAt) <= +now)) return '';
  const profile = merchantCoverageProfile(profiles[0], 'instagram');
  return profile ? new URL(profile).pathname.split('/')[1] : '';
}

export function centreProfiles(kind, state = {}, now = new Date(), blocked = new Set()) {
  const profiles = new Map(), moderation = loadDealModeration();
  for (const row of centreSources(moderation)) {
    if (row.kind !== kind) continue;
    const linked = kind === 'food' && linkedProfile(row, state[row.website], now);
    if (linked && row.instagram && linked !== row.instagram) continue;
    const username = row.instagram || linked;
    if (!cleanHandle(username) || blocked.has(username)
      || (row.instagram && !publicPage(row.profileSource))) continue;
    const url = instagramUrl(username);
    if (moderationReasonForDeal({ brand: row.name, username, ownerUsername: username, url }, moderation)) continue;
    profiles.set(username, { username, url, name: row.name, website: row.website, centres: row.centres,
      products: row.instagram ? row.products : undefined });
  }
  return [...profiles.values()];
}

// One rotating retail target inside the existing search limit. Keep the
// remaining grocery/hashtag rotation continuous, including for small limits.
export function retailRotation(base, profiles, count, now, rotate) {
  const existing = new Set(base);
  const added = [...new Set(profiles.map(p => p.url))].filter(url => !existing.has(url));
  const size = Math.min(base.length, count);
  if (!added.length || size < 2) return rotate(base, size, now);
  return [...rotate(base, size - 1, now), ...rotate(added, 1, now)];
}

// Original-post verification can correct an owner inferred during discovery.
// The target name and merchant directory alone never prove local eligibility.
export function matchesRetailPost(deal, targets) {
  const expected = targets.get(deal.discoveryTarget);
  if (!expected) return true;
  const proof = deal.postVerification;
  const caption = [deal.postCaption, deal.metaGraphCaption, deal.metaGraphOcrText].filter(Boolean).join(' ');
  return ['verified-original-post', 'verified-meta-graph'].includes(proof?.status)
    && proof.ownerUsername === expected && deal.ownerUsername === expected
    && /\b(?:wien|vienna|1(?:0[1-9]|1\d|2[0-3])0)\b/i.test(caption)
    && !/(?:nicht|ausser|außer|ausgenommen)\s+(?:in\s+)?wien\b|wien\s+(?:ausgenommen|ausgeschlossen)|nur\s+online/i.test(caption);
}
