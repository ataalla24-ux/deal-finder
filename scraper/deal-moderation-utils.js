import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import { canonicalSocialPostKey } from './deal-evidence-utils.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.join(__dirname, '..');
const DEFAULT_MODERATION_PATH = path.join(ROOT, 'docs', 'deal-moderation.json');

function cleanText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function normalizeLoose(value) {
  return cleanText(value)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function normalizeId(value) {
  return cleanText(value).toLowerCase();
}

function normalizeUrl(value) {
  const text = cleanText(value);
  if (!text) return '';
  const socialPostKey = canonicalSocialPostKey(text);
  if (socialPostKey) return socialPostKey;
  try {
    const parsed = new URL(text);
    parsed.hash = '';
    parsed.hostname = parsed.hostname.toLowerCase().replace(/^www\./, '');
    parsed.pathname = parsed.pathname.replace(/\/+$/, '');

    // Flight offer identity lives in the query string. Dropping it turns one
    // manually removed itinerary into a provider-wide block for every route.
    if (/\/trip\/flights\/select$/i.test(parsed.pathname)) {
      const paramsByLowerKey = new Map(
        [...parsed.searchParams.entries()].map(([key, paramValue]) => [key.toLowerCase(), paramValue]),
      );
      const identityParams = new URLSearchParams();
      for (const key of ['originiata', 'destinationiata', 'dateout', 'datein']) {
        const paramValue = cleanText(paramsByLowerKey.get(key));
        if (paramValue) identityParams.set(key, paramValue.toLowerCase());
      }
      parsed.search = identityParams.toString();
    } else {
      parsed.search = '';
    }
    return parsed.toString().replace(/\/+$/, '').toLowerCase();
  } catch {
    return text.replace(/[#?].*$/, '').replace(/\/+$/, '').toLowerCase();
  }
}

function normalizeModerationList(value) {
  return Array.isArray(value) ? value : [];
}

function splitModerationTargets(value) {
  const values = Array.isArray(value) ? value : [value];
  return [...new Set(values
    .flatMap((item) => String(item || '').split(/[\n,]+/))
    .map(cleanText)
    .filter(Boolean))];
}

function entryValue(entry, key) {
  if (typeof entry === 'string') return key === 'value' ? entry : '';
  if (!entry || typeof entry !== 'object') return '';
  return cleanText(entry[key] || entry.value || '');
}

function entryReason(entry, fallback = 'moderiert') {
  if (!entry || typeof entry !== 'object') return fallback;
  return cleanText(entry.reason || entry.note || entry.notes || fallback);
}

function loadDealModeration(filePath = DEFAULT_MODERATION_PATH) {
  if (!fs.existsSync(filePath)) {
    return {
      updatedAt: '',
      blockedIds: [],
      blockedUrls: [],
      blockedProviders: [],
      blockedText: [],
      hiddenDeals: [],
    };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function dealSignal(deal = {}) {
  return normalizeLoose([
    deal.id,
    deal.submissionId,
    deal.slackTs,
    deal.brand,
    deal.title,
    deal.description,
    deal.category,
    deal.type,
    deal.source,
    deal.originSource,
    deal.url,
    deal.expires,
    deal.expiresOriginal,
    deal.expiryDisplayText,
    deal.location,
    deal.distance,
  ].filter(Boolean).join(' '));
}

function dealIds(deal = {}) {
  return [
    deal.id,
    deal.submissionId,
    deal.slackTs,
  ].map(normalizeId).filter(Boolean);
}

// Query stripping is deliberately conservative for every other URL. The
// collector emits exactly this public permalink. Do not repair ambiguous
// forms, decode extra parameters or coerce a large numeric ID to Number.
function libraryId(value) {
  if (typeof value !== 'string') return '';
  const match = /^https:\/\/www\.facebook\.com\/ads\/library\/\?id=([1-9]\d{0,23})$/.exec(value);
  return match && match[0] === value ? match[1] : '';
}

function confirmedLibraryId(deal) {
  const id = libraryId(deal.url);
  if (!id || deal.originSource !== 'Meta Ad Library API' || deal.id !== 'meta-ad-' + id
      || deal.evidence?.metaAdId !== id || deal.evidence.activeAdStatus !== 'ACTIVE'
      || !Number.isFinite(Date.parse(deal.evidence.activeAdCheckedAt))
      || !Array.isArray(deal.evidence.platforms)
      || !deal.evidence.platforms.some(value => /^(?:instagram|facebook)$/i.test(value))) return '';
  if ([deal.metaAdId, deal.adId, deal.evidence.adId].some(value => value != null && value !== id)
      || [deal.postUrl, deal.post_url, deal.sourceUrl].some(value => value && libraryId(value) !== id)) return '';
  // The validity check still enforces the active-status timestamp. Moderation
  // neither refreshes that timestamp nor decides whether the offer is current.
  return id;
}

function separateLibraryRemoval(entry, adId, signal) {
  if (!adId || entry?.originSource !== 'Meta Ad Library API' || entry.reason !== 'aus Slack Live-Review entfernt'
      || entry.provider || entry.text || !Number.isFinite(Date.parse(entry.removedAt))) return false;
  // Unknown scope or any extra campaign or moderation instructions stay held.
  if (Object.keys(entry).some(k => !['id','url','provider','text','originSource','reason','removedAt','removedBy'].includes(k))) return false;
  const removed = libraryId(entry.url);
  return Boolean(removed && removed !== adId && entry.id === 'meta-ad-' + removed
    && !new RegExp('(?:^|\\D)' + removed + '(?:\\D|$)').test(signal));
}

function libraryBlock(url) {
  return /^(?:https?:\/\/)?(?:(?:[\w.-]+|\*)\.)?facebook\.com(?:\/ads(?:\/library|\/archive\/render_ad)?)?(?:\/\*?)?$/i.test(url);
}

function moderationReasonForDeal(deal = {}, moderation = loadDealModeration()) {
  const ids = new Set(dealIds(deal));
  const url = normalizeUrl(deal.url || '');
  const signal = dealSignal(deal);
  const library = deal.originSource === 'Meta Ad Library API' || /^meta-ad-/i.test(deal.id || '')
    || /^https?:\/\/(?:[\w.-]+\.)?facebook\.com\/ads\/(?:library|archive\/render_ad)(?:\/|$)/i.test(url);
  const adId = library ? confirmedLibraryId(deal) : '';
  if (adId) ids.add('meta-ad:' + adId);

  for (const entry of normalizeModerationList(moderation.hiddenDeals)) {
    const id = normalizeId(entryValue(entry, 'id'));
    if (id && ids.has(id)) return entryReason(entry, `Deal-ID ${id} ausgeblendet`);

    const submissionId = normalizeId(entryValue(entry, 'submissionId'));
    if (submissionId && ids.has(submissionId)) return entryReason(entry, `Submission ${submissionId} ausgeblendet`);

    const slackTs = normalizeId(entryValue(entry, 'slackTs'));
    if (slackTs && ids.has(slackTs)) return entryReason(entry, `Slack-Deal ${slackTs} ausgeblendet`);

    const entryUrl = normalizeUrl(entryValue(entry, 'url'));
    if (entryUrl && ((url && entryUrl === url) || (library && libraryBlock(entryUrl)))
        && !separateLibraryRemoval(entry, adId, signal)) return entryReason(entry, 'URL ausgeblendet');

    const provider = normalizeLoose(entryValue(entry, 'provider'));
    if (provider && signal.includes(provider)) return entryReason(entry, `Provider ${provider} ausgeblendet`);

    const text = normalizeLoose(entryValue(entry, 'text'));
    if (text && signal.includes(text)) return entryReason(entry, `Textsignal ${text} ausgeblendet`);
  }

  for (const entry of normalizeModerationList(moderation.blockedIds)) {
    const id = normalizeId(entryValue(entry, 'value'));
    if (id && ids.has(id)) return entryReason(entry, `Deal-ID ${id} blockiert`);
  }

  for (const entry of normalizeModerationList(moderation.blockedUrls)) {
    const blockedUrl = normalizeUrl(entryValue(entry, 'value'));
    if (blockedUrl && ((url && blockedUrl === url) || (library && libraryBlock(blockedUrl))))
      return entryReason(entry, 'URL blockiert');
  }

  for (const entry of normalizeModerationList(moderation.blockedProviders)) {
    const provider = normalizeLoose(entryValue(entry, 'value'));
    if (provider && signal.includes(provider)) return entryReason(entry, `Provider ${provider} blockiert`);
  }

  for (const entry of normalizeModerationList(moderation.blockedText)) {
    const text = normalizeLoose(entryValue(entry, 'value'));
    if (text && signal.includes(text)) return entryReason(entry, `Textsignal ${text} blockiert`);
  }

  return '';
}

function filterModeratedDeals(deals = [], moderation = loadDealModeration()) {
  const kept = [];
  const removed = [];
  for (const deal of Array.isArray(deals) ? deals : []) {
    const reason = moderationReasonForDeal(deal, moderation);
    if (reason) {
      removed.push({
        id: cleanText(deal?.id || ''),
        title: cleanText(deal?.title || deal?.brand || ''),
        brand: cleanText(deal?.brand || ''),
        url: cleanText(deal?.url || ''),
        reason,
      });
    } else {
      kept.push(deal);
    }
  }
  return { deals: kept, removed };
}

function moderationCounts(removed = []) {
  const counts = {};
  for (const item of removed) {
    const reason = cleanText(item.reason || 'moderiert');
    counts[reason] = (counts[reason] || 0) + 1;
  }
  return Object.fromEntries(Object.entries(counts).sort((a, b) => b[1] - a[1]));
}

export {
  DEFAULT_MODERATION_PATH,
  cleanText,
  filterModeratedDeals,
  loadDealModeration,
  moderationCounts,
  moderationReasonForDeal,
  normalizeUrl,
  splitModerationTargets,
};
