import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { isVorteilsclubDeal } from './deal-discovery-policy.js';
import { moderationReasonForDeal } from './deal-moderation-utils.js';
import { merchantCoverageWebsite } from './vienna-merchant-discovery.js';

const DAY = 86_400_000;
const PROFILE = /^https:\/\/www\.tiktok\.com\/@([a-z0-9._]{2,24})$/;
const POST = /^https:\/\/www\.tiktok\.com\/@([a-zA-Z0-9._]{2,24})\/video\/([1-9]\d{15,21})$/;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const list = (value, limit) => Array.isArray(value) && value.length <= limit ? value : [];
const excluded = /^(?:freefinder(?:at|wien)?|vorteilsclub(?:wien|derstadtwien)?)$/;

function readLocal(file, mib) {
  try {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > mib * 1024 * 1024) return null;
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch { return null; }
}

function timestamp(value) {
  if (typeof value !== 'string' || value.length !== 24) return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value ? ms : NaN;
}

function allowed(handle, row, moderation) {
  const key = handle.replace(/[._]/g, '');
  return /[a-z]/.test(key) && !excluded.test(key) && !handle.includes('..') && !handle.endsWith('.')
    && !isVorteilsclubDeal(row) && !moderationReasonForDeal(row, moderation)
    && !moderationReasonForDeal({ url: 'https://www.tiktok.com/@' + handle, brand: handle }, moderation);
}

// The decision date only ranks historical search seeds. It is not a post date.
function reviewedHandles(feedback, moderation, now) {
  const saved = timestamp(feedback?.updatedAt);
  if (feedback?.version !== 1 || !(saved <= now && saved >= now - 120 * DAY)) return [];
  const events = list(feedback.events, 20_000);
  const disallowed = new Set();
  for (const row of events) {
    if (row?.decision === 'approved' && row.publicationStatus === 'published') continue;
    for (const key of [row?.key, row?.postKey, row?.dealId, row?.url]) if (key) disallowed.add(key);
  }
  const handles = new Map();
  for (const row of events) {
    if (row?.decision !== 'approved' || row.publicationStatus !== 'published'
      || !['essen', 'kaffee'].includes(row.category) || typeof row.url !== 'string'
      || typeof row.dealId !== 'string' || !row.dealId || !Array.isArray(row.validationReasons) || row.validationReasons.length
      || [row.dealId, row.postKey, row.url].some(key => disallowed.has(key))) continue;
    const match = POST.exec(row.url);
    if (!match || match[0] !== row.url || row.postKey !== 'tiktok:video:' + match[2] || row.key !== row.postKey) continue;
    const handle = match[1].toLowerCase();
    const decided = timestamp(row.decidedAt);
    const updated = timestamp(row.updatedAt);
    if (typeof row.ownerUsername !== 'string' || row.ownerUsername.toLowerCase() !== handle
      || !(timestamp(row.slackSentAt) <= decided && decided <= updated && updated <= saved && decided >= now - 120 * DAY)
      || !allowed(handle, { ...row, id: row.dealId }, moderation)) continue;
    handles.set(handle, Math.max(handles.get(handle) || 0, decided));
  }
  return [...handles].sort(([a, x], [b, y]) => y - x || a.localeCompare(b, 'en')).map(([handle]) => handle).slice(0, 32);
}

function websiteHandles(registry, websites, moderation, now) {
  const saved = timestamp(registry?.generatedAt);
  if (registry?.schemaVersion !== 1 || !(saved <= now && saved >= now - 45 * DAY) || !record(websites)) return [];
  const indexed = rows => new Map(list(rows, 20_000)
    .filter(row => record(row) && typeof row.id === 'string' && row.id).map(row => [row.id, row]));
  const branches = indexed(registry.branches);
  const businesses = indexed(registry.businesses);
  const sources = indexed(registry.sources);
  const fresh = time => timestamp(time) <= saved && timestamp(time) >= now - 45 * DAY;

  // Require the literal TikTok profile on a successful merchant page from this
  // same Vienna branch. Directory tags or an Instagram name alone cannot qualify.
  function matches(site, branchId, profile) {
    if (site?.platform !== 'website' || !list(site.roles, 10).includes('homepage')
      || !list(site.branchIds, 500).includes(branchId) || site.accessBasis !== 'successful-website-response'
      || !site.url || merchantCoverageWebsite(site.url) !== site.url) return false;
    const state = websites[site.url];
    const proof = state?.coverageLinkEvidence;
    if (proof?.basis !== 'same-merchant-host-response' || proof.observedAt !== profile.lastSeenAt
      || !(timestamp(state.lastSuccessfulAt) >= timestamp(proof.observedAt) && timestamp(state.lastSuccessfulAt) <= saved)
      || !list(proof.socialLinks?.tiktok, 10).includes(profile.url)) return false;
    const page = merchantCoverageWebsite(proof.pageUrl);
    const host = url => new URL(url).hostname.replace(/^www\./, '');
    return !!page && host(page) === host(site.url);
  }

  const handles = new Set();
  for (const profile of sources.values()) {
    if (profile.platform !== 'tiktok' || !list(profile.roles, 10).includes('profile')
      || !list(profile.provenance, 10).includes('website-profile-link') || !fresh(profile.lastSeenAt)
      || typeof profile.url !== 'string') continue;
    const match = PROFILE.exec(profile.url);
    if (!match || match[0] !== profile.url) continue;
    const handle = match[1];
    for (const id of list(profile.branchIds, 500)) {
      const branch = branches.get(id);
      const business = businesses.get(branch?.businessId);
      if (!branch || !business || typeof business.name !== 'string' || !business.name || !list(business.branchIds, 500).includes(id)
        || !['food', 'coffee', 'bakery'].includes(branch.category) || !fresh(branch.directoryObservedAt)
        || !/^(?:node|way|relation)\/[1-9]\d{0,14}$/.test(id) || branch.sourceUrl !== 'https://www.openstreetmap.org/' + id
        || [branch.postcode, branch.sourcePostcode].some(code => code && !/^1(?:0[1-9]|1\d|2[0-3])0$/.test(code))
        || (branch.address && (typeof branch.address !== 'string' || /[:@<>\p{Cc}]/u.test(branch.address)))) continue;
      const ids = list(branch.sourceIds, 100);
      if (ids.includes(profile.id) && ids.some(key => matches(sources.get(key), id, profile))
        && allowed(handle, { brand: business.name, url: profile.url, ownerUsername: handle }, moderation)) {
        handles.add(handle);
        break;
      }
    }
  }
  return [...handles].sort();
}

// Optional query terms only. No links, captions, account credentials or offer
// evidence are returned. The regular original-post checks remain mandatory.
export function readViennaTikTokFocusHandles(docsDir, { now = new Date() } = {}) {
  if (!Number.isFinite(+now)) return [];
  const moderation = readLocal(path.join(docsDir, 'deal-moderation.json'), 4);
  if (!record(moderation) || ['hiddenDeals', 'blockedIds', 'blockedUrls', 'blockedProviders', 'blockedText']
    .some(field => !Array.isArray(moderation[field]))) return [];
  const reviews = file => readLocal(path.resolve(docsDir, '..', 'reviews', file), 16);
  // A malformed optional feed must not interrupt either the other feed or
  // the regular scanner. Do not retain a partly checked list.
  const optional = collect => {
    try { return collect(); } catch { return []; }
  };
  const approved = optional(() => reviewedHandles(readLocal(path.join(docsDir, 'deal-review-feedback.json'), 16), moderation, +now));
  const websites = optional(() => websiteHandles(reviews('vienna-coverage-registry.json'),
    reviews('vienna-merchant-website-state.json'), moderation, +now));
  return [...new Set([...approved, ...websites])].slice(0, 64);
}

// Search terms only. These public TikTok accounts were reviewed independently
// of their Instagram names. Never infer ownership or a deal from a match.
export function reviewedTikTokCreators(docsDir) {
  const moderation = readLocal(path.join(docsDir, 'deal-moderation.json'), 4);
  if (!record(moderation) || ['hiddenDeals', 'blockedIds', 'blockedUrls', 'blockedProviders', 'blockedText']
    .some(field => !Array.isArray(moderation[field]))) return [];
  const handles = [
    'derputtler',   // derputtler.com and the creator's TikTok directory entry
    'djmosaken',    // AMA Grillclub 2025 campaign account
    '_lilxjojo_',   // creator's channel, youtube.com/watch?v=G-rvXhrs5ZQ
    'foodiewien',   // crevideo.com/tiktok/foodiewien
  ];
  try {
    return handles.filter(handle => allowed(handle, {url:'https://www.tiktok.com/@'+handle, brand:handle}, moderation));
  } catch { return []; }
}
