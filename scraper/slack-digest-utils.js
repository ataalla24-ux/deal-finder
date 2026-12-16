import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { normalizeCategoryForScraper } from './category-utils.js';
import { isGenericJunkDeal, normalizeDealRecord } from './deal-normalization-utils.js';
import { matchingTimedOfferPeriod } from './explicit-offer-period.js';
import { stripSlackEmojiCodes } from './offer-title-utils.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.join(__dirname, '..');
const DOCS_DIR = path.join(ROOT, 'docs');
const PENDING_ALL_PATH = path.join(DOCS_DIR, 'deals-pending-all.json');
export const AUTOMATIC_PHOTO_NOTICE = 'Ein Häkchen genügt. FreeFinder ergänzt nach der Freigabe automatisch ein geprüftes Symbolbild.';
export const MISSING_PRODUCT_PHOTO_NOTICE = 'Passendes Produktbild fehlt.';

function cleanText(value) {
  if (!value) return '';
  return String(value)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function getDigestSignalText(parts = []) {
  return parts
    .filter(Boolean)
    .map((part) => cleanText(part).toLowerCase())
    .join(' ');
}

function inferDigestType({ title = '', brand = '', description = '', category = '', type = '', distance = '', url = '', expires = '' }) {
  const signal = getDigestSignalText([title, brand, description, category, type, distance, url, expires]);

  if (/(gewinnspiel|giveaway|verlose?n|verlosung|zu gewinnen|gewinnchance|quiz|teilnehmen\s+und\s+gewinnen)/i.test(signal)) {
    return 'gewinnspiel';
  }

  if (/(1\s*[+:xX]\s*1|1plus1|buy\s*one\s*get\s*one|bogo|zwei\s+zum\s+preis\s+von\s+einem)/i.test(signal)) {
    return 'bogo';
  }

  const hasGratis = /(gratis|kostenlos|free\b|umsonst|geschenkt|kostenfreie?r?|for free)/i.test(signal);
  const hasRabatt = /(rabatt|discount|-%|\d+\s?%|vergünstigt|reduziert|gutschein|coupon|bonus|aktionspreis|spart|sparen)/i.test(signal);
  const hasTestabo = /(testabo|probeabo|gratis\s+testen|kostenlos\s+testen|probemonat|kostenloser?\s+monat)/i.test(signal);

  if (hasTestabo) return 'testabo';
  if (hasRabatt && !hasGratis) return 'rabatt';
  if (hasGratis) return 'gratis';

  const normalized = cleanText(type).toLowerCase();
  if (normalized) return normalized;
  return 'rabatt';
}

function flattenSlackNode(node, parts) {
  if (!node) return;
  if (Array.isArray(node)) {
    for (const item of node) flattenSlackNode(item, parts);
    return;
  }
  if (typeof node === 'string') {
    const text = String(node).trim();
    if (text) parts.push(text);
    return;
  }
  if (typeof node !== 'object') return;

  if (node.type === 'text' || node.type === 'plain_text' || node.type === 'mrkdwn') {
    // Block Kit contains the original multiline fields and Slack links; the
    // top-level accessibility fallback may have flattened them into one line.
    const text = String(node.text || '').trim();
    if (text) parts.push(text);
  } else if (node.type === 'link') {
    const url = cleanText(node.url);
    const text = cleanText(node.text);
    if (url) parts.push(text ? `<${url}|${text}>` : `<${url}>`);
  } else if (node.type === 'emoji') {
    const name = cleanText(node.name);
    if (name) parts.push(`:${name}:`);
  }

  if (Array.isArray(node.elements)) {
    flattenSlackNode(node.elements, parts);
    parts.push('\n');
  }
  if (Array.isArray(node.fields)) {
    flattenSlackNode(node.fields, parts);
    parts.push('\n');
  }
  if (Array.isArray(node.blocks)) {
    flattenSlackNode(node.blocks, parts);
    parts.push('\n');
  }
  if (node.text && typeof node.text === 'object') {
    flattenSlackNode(node.text, parts);
    parts.push('\n');
  }
}

function extractSlackMessageText(message) {
  const direct = String(message?.text || '');
  if (direct.includes('Deal-ID:') && direct.includes('\n')) return direct;

  const parts = [];
  flattenSlackNode(message?.blocks || [], parts);
  flattenSlackNode(message?.attachments || [], parts);
  const blockText = parts.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return blockText.includes('Deal-ID:') ? blockText : direct || blockText;
}

function parseSlackLink(raw) {
  const text = String(raw || '').trim().replace(/&amp;/g, '&');
  const match = text.match(/^<([^|>]+)(?:\|[^>]+)?>$/);
  if (match) return match[1].trim();
  return text.startsWith('http') ? text : '';
}

function toIsoDate(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString();
}

function parseDisplayDate(value) {
  const text = cleanText(value);
  if (!text || text === 'k.A.') return '';

  const dmy = text.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  if (dmy) {
    const yyyy = Number(dmy[3]);
    const mm = Number(dmy[2]);
    const dd = Number(dmy[1]);
    const date = new Date(Date.UTC(yyyy, mm - 1, dd, 12, 0, 0));
    if (
      date.getUTCFullYear() !== yyyy
      || date.getUTCMonth() !== mm - 1
      || date.getUTCDate() !== dd
    ) {
      return '';
    }
    return date.toISOString();
  }

  // Parse Slack's Austrian display format before JavaScript's locale-dependent
  // parser, which otherwise reads 11.09.2026 as November 9.
  return toIsoDate(text);
}

function normalizeDigestLine(line) {
  return String(line || '')
    .replace(/^_+|_+$/g, '')
    .replace(/^(?::[a-z0-9_+-]+:\s*)+/i, '')
    .replace(/^[^\w<]*\s*/, '')
    .trim();
}

function parseDigestDealMessage(message, fallbackIndex = 0) {
  const text = extractSlackMessageText(message);
  if (!text.includes('Deal-ID:')) return null;
  // Draft-save receipts reference the same Deal-ID but are not new offer cards.
  if (/^Entwurf gespeichert:/i.test(text.trimStart())) return null;
  // The live catalogue is administration, never another offer submission.
  if (/^FreeFinder Live-Liste\b/i.test(text.trimStart())) return null;

  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  if (lines.length === 0) return null;

  const titleLine = lines.find(line => /^\*?\d+\.\s+/.test(line)) || lines[0];
  const titleMatch = titleLine.match(/^\*?(\d+)\.\s+(.+?)\*?$/);
  const order = titleMatch ? Number(titleMatch[1]) : fallbackIndex + 1;
  const title = cleanText(titleMatch ? titleMatch[2] : lines[0].replace(/^\*/, '').replace(/\*$/, ''));

  let brand = '';
  let distance = 'Wien';
  let pubDate = '';
  let validFrom = '';
  let validUntil = '';
  let periodLiteral = '';
  let expires = '';
  let category = 'wien';
  let type = 'rabatt';
  let url = '';
  let id = '';
  let originSource = '';
  let description = '';
  let missingFields = [];

  for (const line of lines.slice(1)) {
    // Keep Slack's <url|label> markup intact until the Direktlink is parsed.
    const rawLine = String(line || '').trim();
    const cleanedLine = cleanText(rawLine);
    const descriptionMatch = cleanedLine.match(/^(?:📝|:memo:)\s*(.+)$/iu);
    if (descriptionMatch) {
      description = cleanText(descriptionMatch[1]);
      continue;
    }

    const plain = normalizeDigestLine(rawLine);
    if (plain.startsWith('Marke/Restaurant:')) {
      brand = cleanText(plain.slice('Marke/Restaurant:'.length));
    } else if (plain.startsWith('Ort:')) {
      distance = cleanText(plain.slice('Ort:'.length)) || 'Wien';
    } else if (plain.startsWith('Angebotsdatum:') || plain.startsWith('Quellendatum:')) {
      const label = plain.startsWith('Angebotsdatum:') ? 'Angebotsdatum:' : 'Quellendatum:';
      pubDate = parseDisplayDate(plain.slice(label.length));
    } else if (plain.startsWith('Deal-Datum:')) {
      pubDate = parseDisplayDate(plain.slice('Deal-Datum:'.length));
    } else if (plain.startsWith('Deal-Zeitraum:')) {
      const period = cleanText(plain.slice('Deal-Zeitraum:'.length));
      const [, untilPart = ''] = period.split(/\bbis\b/i);
      const rawExpiry = cleanText(untilPart || period);
      validUntil = parseDisplayDate(rawExpiry);
      expires = validUntil || rawExpiry;
    } else if (plain.startsWith('Startet am:') || plain.startsWith('Start:')) {
      const label = plain.startsWith('Startet am:') ? 'Startet am:' : 'Start:';
      validFrom = parseDisplayDate(plain.slice(label.length));
    } else if (plain.startsWith('Gültigkeit laut Text:')) {
      periodLiteral = cleanText(plain.slice('Gültigkeit laut Text:'.length));
    } else if (plain.startsWith('Gültig bis:')) {
      const rawExpiry = cleanText(plain.slice('Gültig bis:'.length));
      validUntil = parseDisplayDate(rawExpiry);
      expires = validUntil || rawExpiry;
    } else if (plain.startsWith('Kategorie:')) {
      const detail = cleanText(plain.slice('Kategorie:'.length));
      const detailParts = detail.split('|').map((part) => cleanText(part));
      for (const part of detailParts) {
        if (part.toLowerCase().startsWith('typ:')) {
          type = cleanText(part.slice(4)).toLowerCase() || type;
        } else if (part) {
          category = part.toLowerCase();
        }
      }
    } else if (plain.startsWith('Ursprung intern:') || plain.startsWith('Quelle intern:')) {
      const label = plain.startsWith('Ursprung intern:') ? 'Ursprung intern:' : 'Quelle intern:';
      originSource = cleanText(plain.slice(label.length));
    } else if (plain.startsWith('Direktlink:')) {
      url = parseSlackLink(plain.slice('Direktlink:'.length).trim());
    } else if (plain.startsWith('Deal-ID:')) {
      id = cleanText(plain.slice('Deal-ID:'.length));
    } else if (plain.startsWith('FEHLT:')) {
      missingFields = plain
        .slice('FEHLT:'.length)
        .split(',')
        .map((item) => cleanText(item))
        .filter(Boolean);
    } else if (plain.startsWith('Beschreibung:')) {
      description = cleanText(plain.slice('Beschreibung:'.length));
    } else if (plain.startsWith('Mit ') && plain.includes('freigeben')) {
      continue;
    } else if (plain.startsWith('memo:')) {
      description = cleanText(plain.slice('memo:'.length));
    }
  }

  if (!id) return null;

  type = inferDigestType({
    title,
    brand,
    description,
    category,
    type,
    distance,
    url,
    expires,
  });

  const normalizedCategory = normalizeCategoryForScraper(category, [
    title,
    brand,
    description,
    distance,
    url,
    type,
  ]);

  const postalCode = distance.match(/\b(1(?:0[1-9]|1\d|2[0-3])0)\b/)?.[1] || '';
  const period = matchingTimedOfferPeriod(periodLiteral, validFrom, validUntil);
  const normalized = normalizeDealRecord({
    id,
    title: title || `${brand || 'Deal'} Deal`,
    brand,
    description,
    url,
    category: normalizedCategory,
    type,
    distance,
    source: 'Slack Digest',
    originSource,
    expires,
    validFrom,
    validUntil,
    ...(period ? {
      expires: period.expires, validFrom: period.validFrom, validUntil: period.validUntil, validOn: period.validOn,
      expiryKind: period.kind, expiresOriginal: periodLiteral, expiryDisplayText: periodLiteral,
    } : {}),
    postalCode,
    pubDate: pubDate || new Date(parseFloat(message.ts || '0') * 1000).toISOString(),
    pubDateSource: pubDate ? 'slack.digest-validated-source-date' : 'slack.message-timestamp',
    sourcePublishedAt: pubDate,
    sourcePublishedAtSource: pubDate ? 'slack.digest-validated-source-date' : '',
    qualityScore: 0,
    votes: 1,
    priority: 3,
    hot: false,
    isNew: true,
    slackTs: cleanText(message.ts),
    slackThreadTs: cleanText(message.thread_ts || message.ts),
    approvedAt: '',
    missingFields,
    order,
  });

  normalized.originSource = cleanText(normalized.originSource || originSource);

  // A Slack delivery can succeed before its queue commit. Its image contract
  // must survive fallback reconstruction; missing preparation stays held.
  // Only restore the missing-product state from our notice directly after
  // the Deal-ID. An arbitrary mention inside the offer copy is not a marker.
  const idLine = lines.findIndex(line => normalizeDigestLine(line) === `Deal-ID: ${id}`);
  const notice = idLine < 0 ? '' : (lines[idLine + 1] || '').match(/^(?:📷\uFE0F?|:camera:)\s+(.+)$/u)?.[1];
  const automaticProduct = notice?.startsWith(`${MISSING_PRODUCT_PHOTO_NOTICE} ${AUTOMATIC_PHOTO_NOTICE}`);
  if (automaticProduct) normalized.imagePreparationState = 'product-image-missing';
  if (text.includes(AUTOMATIC_PHOTO_NOTICE)
    || /(?:Bildfreigabe: Genau dieses Foto erscheint in der App\.|Foto folgt vor der Veröffentlichung zur separaten Freigabe\.)/u.test(text)
    || [...(message.blocks || []),...(message.attachments || []).flatMap(attachment => attachment.blocks || [])].some(block => block.type === 'image'
      && /^https:\/\/freefinder\.at\/assets\/(?:deal-image-pilot|approved-deal-photos)\/[a-z0-9-]+\.jpg$/.test(block.image_url || ''))) {
    normalized.imageApprovalRequired = true;
  }

  if (isGenericJunkDeal(normalized)) return null;
  return normalized;
}

function readPendingQueue() {
  if (!fs.existsSync(PENDING_ALL_PATH)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(PENDING_ALL_PATH, 'utf-8'));
    return Array.isArray(parsed.deals) ? parsed.deals : [];
  } catch {
    return [];
  }
}

function isMissingParsedValue(value) {
  if (value === null || value === undefined || value === '') return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object') return Object.keys(value).length === 0;
  return false;
}

function mergeDealsById(primaryDeals, fallbackDeals) {
  const byId = new Map();
  for (const deal of fallbackDeals || []) {
    if (deal?.id) byId.set(deal.id, deal);
  }
  return (primaryDeals || []).map((deal) => {
    const fallback = byId.get(deal.id) || {};
    const merged = { ...fallback, ...deal };
    for (const [field, value] of Object.entries(fallback)) {
      if (isMissingParsedValue(deal[field])) merged[field] = value;
    }

    // Slack cards are previews, not the source of truth for full conditions.
    // Restore only a demonstrable prefix truncation, never a different edit.
    for (const field of ['title', 'description']) {
      const comparable = (value) => stripSlackEmojiCodes(cleanText(value))
        .replace(/\p{Extended_Pictographic}|\p{Emoji_Modifier}|\uFE0F/gu, ' ')
        .replace(/\s+/g, ' ').replace(/(?:\.\.\.|…)$/, '').trim();
      const preview = comparable(deal[field]);
      const fullText = comparable(fallback[field]);
      if (preview.length >= 24 && fullText.length > preview.length && fullText.startsWith(preview)) {
        merged[field] = fallback[field];
      }
    }

    const parsedDistance = cleanText(deal.distance);
    const fallbackDistance = cleanText(fallback.distance);
    if ((!parsedDistance || /^wien$/i.test(parsedDistance)) && fallbackDistance) {
      merged.distance = fallbackDistance;
    }

    if (deal.pubDateSource === 'slack.message-timestamp' && fallback.pubDate) {
      merged.pubDate = fallback.pubDate;
      merged.pubDateSource = fallback.pubDateSource || '';
      merged.sourcePublishedAt = fallback.sourcePublishedAt || fallback.pubDate;
      merged.sourcePublishedAtSource = fallback.sourcePublishedAtSource || fallback.pubDateSource || '';
    }

    merged.slackTs = deal.slackTs || fallback.slackTs || '';
    merged.slackThreadTs = deal.slackThreadTs || fallback.slackThreadTs || '';
    return normalizeDealRecord(merged);
  });
}

function extractDealsFromThreadMessages(messages, options = {}) {
  const pendingQueue = Array.isArray(options.pendingQueue) ? options.pendingQueue : readPendingQueue();
  const parsed = (messages || [])
    .map((msg, index) => parseDigestDealMessage(msg, index))
    .filter(Boolean)
    .sort((a, b) => a.order - b.order);
  return mergeDealsById(parsed, pendingQueue);
}

export {
  cleanText,
  extractDealsFromThreadMessages,
  extractSlackMessageText,
  parseDigestDealMessage,
};
