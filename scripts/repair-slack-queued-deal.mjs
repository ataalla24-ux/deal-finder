import {createHash} from 'node:crypto';
import {ticketDrinkTitle} from '../scraper/meta-ad-review.js';
import {hasFreshActiveAdEvidence} from '../scraper/meta-ad-library-coverage.js';
import {moderationReasonForDeal} from '../scraper/deal-moderation-utils.js';
import {publicationTitleIssue} from '../scraper/offer-title-utils.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { validateDealsForSlack } from '../scraper/deal-validity-agent.js';
import { canonicalDealUrl, canonicalSocialPostKey } from '../scraper/deal-evidence-utils.js';
import { normalizeDealRecord } from '../scraper/deal-normalization-utils.js';
import { buildConfig as buildMetaConfig, normalizeGraphMediaItem } from '../scraper/meta-instagram-deals.js';
import { buildSlackMessage, pendingEditBlocks } from '../scraper/slack-notify.js';
import { isMarktguruFoodCampaign } from '../scraper/category-utils.js';
import { reviewDealMap } from './deal-map-review.mjs';
import { buildDealFromPost } from '../scraper/tiktok-deals-scanner.js';

const __filename = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(__filename), '..');
const DEFAULT_QUEUE_PATH = path.join(ROOT, 'docs', 'deals-pending-all.json');
const DEFAULT_SOURCE_PATH = path.join(ROOT, 'docs', 'deals-pending-tiktok.json');

function cleanText(value = '') {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function ensureDeals(payload) {
  if (Array.isArray(payload)) return payload;
  return Array.isArray(payload?.deals) ? payload.deals : [];
}

function exactDealKey(value) {
  const url = typeof value === 'string' ? value : value?.url;
  return canonicalSocialPostKey(url) || canonicalDealUrl(url);
}

function hasHumanSlackEdit(deal) {
  return deal?.editedInSlack === true || (Array.isArray(deal?.slackEditedFields) && deal.slackEditedFields.length > 0);
}

function normalizedDay(value = '') {
  return cleanText(value).match(/\b20\d{2}-\d{2}-\d{2}\b/)?.[0] || cleanText(value);
}

function presentationFingerprint(deal = {}) {
  return JSON.stringify({
    brand: cleanText(deal.brand),
    title: cleanText(deal.title),
    description: cleanText(deal.description),
    type: cleanText(deal.type),
    category: cleanText(deal.category),
    distance: cleanText(deal.distance),
    validFrom: normalizedDay(deal.validFrom),
    validUntil: normalizedDay(deal.validUntil || deal.expires),
  });
}

function presentationQualityScore(deal = {}) {
  const brand = cleanText(deal.brand);
  const title = cleanText(deal.title);
  const description = cleanText(deal.description);
  let score = Number(deal.qualityScore || 0) / 10;
  if (brand && !/^@/.test(brand) && !/^(?:tiktok|instagram|wien|vienna)$/i.test(brand)) score += 8;
  if (title && !/\bangebot\s*$/i.test(title)) score += 10;
  if (/\b(?:gratis|kostenlos|free|1\s*\+\s*1|rabatt|happy hour)\b/i.test(title)) score += 6;
  if (description.length >= 80) score += 2;
  if (normalizedDay(deal.validFrom)) score += 3;
  if (normalizedDay(deal.validUntil || deal.expires)) score += 4;
  return score;
}

function selectBestSource(deals) {
  return [...deals].sort((left, right) => (
    presentationQualityScore(right) - presentationQualityScore(left)
    || Date.parse(right.pubDate || right.sourcePublishedAt || '') - Date.parse(left.pubDate || left.sourcePublishedAt || '')
  ))[0] || null;
}

function decodeHtml(value = '') {
  return String(value || '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function htmlAttribute(tag, name) {
  const escapedName = String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = String(tag).match(new RegExp(`\\b${escapedName}\\s*=\\s*(["'])([\\s\\S]*?)\\1`, 'i'));
  return decodeHtml(match?.[2] || '');
}

function htmlMetaContent(html, keys) {
  for (const tag of String(html || '').match(/<meta\b[^>]*>/gi) || []) {
    const key = cleanText(htmlAttribute(tag, 'property') || htmlAttribute(tag, 'name')).toLowerCase();
    if (!keys.includes(key)) continue;
    const content = cleanText(htmlAttribute(tag, 'content'));
    if (content) return content;
  }
  return '';
}

function queuedAtDate(deal, fallbackNow) {
  const seconds = Number(cleanText(deal?.slackTs).split('.')[0]);
  if (Number.isFinite(seconds) && seconds > 0) {
    const date = new Date(seconds * 1000);
    if (!Number.isNaN(date.getTime())) return date;
  }
  return fallbackNow;
}

export async function rebuildTikTokQueuedSource(target, options = {}) {
  const url = cleanText(target?.url);
  const match = url.match(/^https?:\/\/(?:www\.)?tiktok\.com\/@([^/]+)\/video\/\d+/i);
  if (!match) return null;
  const fetchImpl = options.fetchImpl || fetch;
  let title = cleanText(target.title);
  let description = cleanText(target.description);
  try {
    const response = await fetchImpl(url, {
      headers: {
        'user-agent': 'Mozilla/5.0 (compatible; FreeFinderSlackRepair/1.0; +https://freefinder.at)',
        'accept-language': 'de-AT,de;q=0.9,en;q=0.8',
      },
    });
    if (response.ok) {
      const html = await response.text();
      title = htmlMetaContent(html, ['og:title', 'twitter:title']) || title;
      description = htmlMetaContent(html, ['og:description', 'description', 'twitter:description']) || description;
    }
  } catch {}

  const sourcePublishedAt = cleanText(target.sourcePublishedAt || target.pubDate);
  if (!sourcePublishedAt || !description) return null;
  const actualNow = options.now instanceof Date ? options.now : new Date();
  const reconstructionNow = queuedAtDate(target, actualNow);
  const rebuilt = buildDealFromPost(url, {
    accountHandle: match[1],
    title,
    description,
    bodyText: [description, target.distance, target.city, target.postalCode, 'Wien'].filter(Boolean).join(' '),
    timeDateTime: sourcePublishedAt,
    jsonLdUploadDate: '',
    jsonLdDatePublished: '',
    createTimes: [],
  }, { now: reconstructionNow });
  return rebuilt.deal || null;
}

export function rebuildInstagramQueuedSource(target, options = {}) {
  const url = cleanText(target?.url);
  if (!/^https?:\/\/(?:www\.)?instagram\.com\/(?:p|reel|tv)\//i.test(url)) return null;
  const sourcePublishedAt = cleanText(target.sourcePublishedAt || target.pubDate);
  if (!sourcePublishedAt) return null;

  const now = options.now instanceof Date ? options.now : new Date();
  const location = typeof target.location === 'object'
    ? cleanText([target.location.name, target.location.address, target.location.city, target.location.postalCode].filter(Boolean).join(' '))
    : cleanText(target.location);
  const validityText = cleanText(
    target.expiryDisplayText
      || (target.validFrom && target.validUntil ? `${target.validFrom} bis ${target.validUntil}` : '')
      || target.validUntil
      || target.expiresOriginal
      || target.expires,
  );
  const caption = [
    target.description,
    target.title,
    location || target.distance,
    validityText ? `Gültigkeit: ${validityText}` : '',
  ].map(cleanText).filter(Boolean).join(' ');
  const result = normalizeGraphMediaItem({
    id: cleanText(target.evidence?.mediaId || target.id),
    caption,
    permalink: url,
    timestamp: sourcePublishedAt,
    username: cleanText(target.ownerUsername || target.evidence?.username),
    name: cleanText(target.brand),
    _mediaEvidence: target.evidence?.mediaEvidence || {},
  }, {
    sourceType: cleanText(target.evidence?.sourceType) || 'hashtag',
    sourceName: cleanText(target.evidence?.sourceName) || '#wien',
  }, buildMetaConfig({}, now), now);
  return result.deal || null;
}

function preserveQueueMetadata(current, replacement) {
  const protectedFields = [
    'slackTs',
    'slackThreadTs',
    'slackPostFormatVersion',
    'order',
    'submissionId',
  ];
  const next = { ...current, ...replacement };
  for (const field of protectedFields) {
    if (current[field] !== undefined) next[field] = current[field];
  }
  return next;
}

function assertSlackResult(result, operation, allowedErrors = []) {
  if (result?.ok || allowedErrors.includes(cleanText(result?.error))) return;
  throw new Error(`Slack ${operation} failed: ${cleanText(result?.error || 'unknown_error')}`);
}

// A queue revalidation can already have corrected its category while Slack
// still displays the initial card. Read that exact card and preserve buttons,
// attachments, decision and receipt time when repairing the two labels.
async function repairFoodReceiptLabels(options, target, replacement, queuePayload, targetIndex) {
  if (target.id !== replacement.id || target.evidence?.contentHash !== replacement.evidence?.contentHash
      || replacement.category !== 'essen') throw new Error('Cashback source identity or conditions changed');
  const feedback = options.feedbackPayload;
  const receipts = feedback?.events?.filter(event => event.dealId === target.id && event.url === target.url
    && event.slackTs === target.slackTs);
  if (receipts?.length !== 1) throw new Error('Exact cashback delivery receipt missing or ambiguous');
  const [receipt] = receipts;
  const payload = { channel: options.channel, timestamp: target.slackTs };
  const read = await options.slackApi('reactions.get', payload);
  assertSlackResult(read, 'read cashback deal card');
  const old = read.message;
  if (!old?.bot_id || old.ts !== target.slackTs || old.thread_ts !== target.slackThreadTs
      || !old.text?.includes(target.id) || !old.text.includes(target.url) || !Array.isArray(old.blocks))
    throw new Error('Could not verify original cashback card');
  const repaired = { ...target, category: 'essen' };
  const mapNote = reviewDealMap(repaired).text;
  if (mapNote.includes('[online-only]')) throw new Error('Cashback store participation is unresolved');
  const fix = text => text.replace(/Kategorie: beauty \| Typ: rabatt/g, 'Kategorie: essen | Typ: rabatt')
    .replace(/INTERN Karte: \[online-only\][^\n]*?Nur Hinweis, keine Freigabe-\/Entfernungsregel\./g, mapNote);
  const text = fix(old.text);
  if (!text.includes('Kategorie: essen | Typ: rabatt') || text.includes('INTERN Karte: [online-only]'))
    throw new Error('Unrecognised cashback card format');
  const blocks = structuredClone(old.blocks);
  for (const block of blocks) {
    const fields = [block.text, ...(block.type === 'context' ? block.elements : [])];
    for (const field of fields) if (field?.type === 'mrkdwn' && typeof field.text === 'string') field.text = fix(field.text);
  }
  const slackChanged = text !== old.text || JSON.stringify(blocks) !== JSON.stringify(old.blocks);
  if (slackChanged) assertSlackResult(await options.slackApi('chat.update', {
    channel: options.channel, ts: target.slackTs, text, blocks,
  }), 'correct original cashback card');
  const changed = target.category !== repaired.category;
  if (changed) queuePayload.deals[targetIndex] = repaired;
  const feedbackPayload = receipt.category === 'essen' ? undefined : {
    ...feedback, events: feedback.events.map(row => row === receipt ? { ...row, category: 'essen' } : row),
  };
  return { action: 'update', changed, slackChanged, deal: repaired, queuePayload, feedbackPayload };
}

// An existing text-only card is updated in its own thread. Never substitute
// a similarly named post, a bot-generated summary, or a later owner's decision.
const reviewedCopies = new Map([
  ['meta-ad-2497581451048780',{digest:'5028ff24400fa966ba6421139edf376e878780538a69be34b47e1c8d3aff96fb',
    url:'https://www.facebook.com/ads/library/?id=2497581451048780',oldBrand:'Stroke.Minigolf.',
    anchor:"Kaffee oder Tee im Dome gibt's gratis daz",address:'Ruthnergasse 170, 1210 Wien'}],
  ['meta-ig-18159765517547717',{digest:'7403cb85cc5b1efb31fe98485e8735f7b7264b026754f57ffeed7cd500945fed',
    url:'https://www.instagram.com/reel/DhDQem7RwWS/',oldBrand:'foodora',
    anchor:'Bei direkter telefonischer Bestellung gibt’s eine Pepsi GRATIS dazu!',address:'Lassallestraße 11, 1020 Wien'}],
]);

async function refreshOriginalMetaCard(options,target,queuePayload) {
  const spec=reviewedCopies.get(target.id), now=options.now||new Date();
  const matches=ensureDeals(options.sourceDeals).filter(row=>row.id===target.id&&row.url===spec.url);
  const receipts=options.feedbackPayload?.events?.filter(row=>row.dealId===target.id&&row.slackTs===target.slackTs);
  const source=matches[0], receipt=receipts?.[0];
  if (options.expectedDealId!==target.id||target.url!==spec.url||options.url!==target.url
    || matches.length!==1||receipts?.length!==1||receipt.decision||receipt.publicationStatus!=='pending'
    || receipt.url!==target.url||receipt.title!==target.title||receipt.brand!==target.brand
    || target.brand!==spec.oldBrand||!target.title.endsWith(spec.anchor)||!target.slackTs||!target.slackThreadTs
    || receipt.slackThreadTs!==target.slackThreadTs || target.pipelineLifecycle?.stage!=='slack-sent'
    || target.pipelineLifecycle.manualDecision||target.approvedAt||target.publishedAt||target.pendingDealImage
    || target.photoUrl||target.approvedDealImage||target.imagePreparationState!=='product-image-missing'
    || target.imageApprovalRequired!==true || target.photoSubjectHash||target.submissionId||target.isBusinessAdvertisement
    || target.lastSlackEditTs||target.liveEditedAt||target.liveEditedFields?.length||target.forceKeep
    || source.description!==target.description||source.sourcePublishedAt!==target.sourcePublishedAt
    || source.originSource!==target.originSource||createHash('sha256').update(source.description).digest('hex')!==spec.digest
    || moderationReasonForDeal(target)||moderationReasonForDeal(source))
    throw Error('Expected unchanged pending text card, receipt and original');
  let title,brand=target.brand;
  if (target.id.startsWith('meta-ad-')) {
    if(!hasFreshActiveAdEvidence(source,now)||!hasFreshActiveAdEvidence(target,now))
      throw Error('Fresh active ad evidence required');
    title=ticketDrinkTitle(source.description);
  } else {
    if(target.metaGraphVerified!==true||target.metaGraphAccepted!==true||target.metaGraphBlockingReason
      || target.metaGraphIsRepost||source.caption!==target.metaGraphCaption||source.caption!==source.description
      || source.evidence?.mediaId!==target.metaGraphMediaId||target.id!=='meta-ig-'+target.metaGraphMediaId
      || !(Date.parse(target.metaGraphVerifiedAt)<=+now&&Date.parse(target.metaGraphVerifiedAt)>+now-24*3600000))
      throw Error('Verified original Reel required');
    const original=normalizeGraphMediaItem({id:target.metaGraphMediaId,caption:source.caption,
      timestamp:source.sourcePublishedAt,permalink:target.url},{sourceType:'hashtag',sourceName:'#viennafood'},
      buildMetaConfig({},now),now).deal;
    if(original?.brand!=='Only Pizza'||original.title!=='Pepsi gratis bei direkter telefonischer Bestellung')
      throw Error('Original merchant and phone condition required');
    ({title,brand}=original);
  }
  if(!title||publicationTitleIssue({...target,title,brand}))throw Error('Incomplete replacement');
  const next={...target,brand,title,logoUrl:'',location:spec.address,distance:spec.address};
  const verified=await (options.validate||validateDealsForSlack)([next],{now});
  const valid=verified.allowedDeals?.[0];
  if(verified.allowedDeals?.length!==1||['id','title','brand','url','description'].some(k=>valid[k]!==next[k])
     ||moderationReasonForDeal(next))throw Error('Current source validation required');
  const read=await options.slackApi('reactions.get',{channel:options.channel,timestamp:target.slackTs});
  assertSlackResult(read,'verify existing review');
  const m=read.message;
  if(!m?.bot_id||m.ts!==target.slackTs||m.thread_ts!==target.slackThreadTs||m.edited||m.reactions?.length
    ||m.attachments?.length||m.files?.length
    ||!m.text?.includes(target.url)||!m.text.includes(target.id)||!m.text.includes(spec.anchor)
    ||!m.text.includes('Marke/Restaurant: '+spec.oldBrand)) throw Error('Review changed or already acted on');
  const text=buildSlackMessage(next,target.order);
  if(!text.includes(title)||!text.includes(target.id)||!text.includes(spec.address))throw Error('Incomplete Slack card');
  // Keep the original signed edit control. This job does not need its key.
  const original=m.blocks||[], actions=original.filter(b=>b.type==='actions');
  if (actions.length>1 || actions.some(b=>b.elements?.length!==1
    || b.elements[0].type!=='button'||b.elements[0].action_id!=='freefinder_edit_pending')
    || original.some(b=>!['section','actions','context','rich_text'].includes(b.type)
      || b.accessory || b.type==='section'&&b.text?.type!=='mrkdwn'
      || b.type==='context'&&b.elements?.some(item=>item.type!=='mrkdwn')))
    throw Error('Review changed or already acted on');
  const blocks=(pendingEditBlocks(text,next)||[{type:'section',text:{type:'mrkdwn',text}}])
    .filter(b=>b.type!=='actions').concat(actions);
  const update=await options.slackApi('chat.update',{channel:options.channel,ts:m.ts,text,blocks,unfurl_links:false,unfurl_media:false});
  assertSlackResult(update,'correct current pending review');
  if(update.ts!==m.ts)throw Error('Updated receipt does not match');
  const feedbackPayload={...options.feedbackPayload,events:options.feedbackPayload.events.map(row=>
    row===receipt?{...row,title,brand}:row)};
  return {action:'update',changed:true,slackChanged:true,deal:next,feedbackPayload,
    queuePayload:{...queuePayload,deals:queuePayload.deals.map(d=>d===target?next:d)}};
}

export async function repairQueuedSlackDeal(options = {}) {
  const action = cleanText(options.action).toLowerCase();
  const targetUrl = cleanText(options.url);
  const channel = cleanText(options.channel);
  const queuePayload = options.queuePayload && typeof options.queuePayload === 'object'
    ? structuredClone(options.queuePayload)
    : { deals: [] };
  const queueDeals = ensureDeals(queuePayload);
  const targetKey = exactDealKey(targetUrl);
  const expectedDealId = cleanText(options.expectedDealId);
  if (!['update', 'block', 'delete'].includes(action)) throw new Error('Action must be update, block or delete');
  if (!targetKey) throw new Error('A valid exact deal URL is required');
  if (!channel) throw new Error('Slack channel is required');
  if (typeof options.slackApi !== 'function') throw new Error('Slack API client is required');

  const targetIndex = queueDeals.findIndex((deal) => exactDealKey(deal) === targetKey && cleanText(deal.slackTs)
    && (!expectedDealId || cleanText(deal.id) === expectedDealId));
  if (targetIndex < 0) throw new Error(`Queued Slack deal not found for ${targetUrl}`);
  const target = queueDeals[targetIndex];

  if (action === 'delete') {
    if (expectedDealId) {
      if (hasHumanSlackEdit(target) || target.approvedAt || target.pipelineLifecycle?.manualDecision || target.pipelineLifecycle?.publishedAt) {
        throw new Error('Exact replacement will not delete a human-edited or decided deal');
      }
      const reactions = await options.slackApi('reactions.get', { channel, timestamp: cleanText(target.slackTs) });
      assertSlackResult(reactions, 'check exact replacement reactions', ['message_not_found']);
      if (reactions.ok && !reactions.message) throw new Error('Exact replacement could not verify message reactions');
      if (reactions.message?.reactions?.length) throw new Error('Exact replacement will not delete a deal with reactions');
    }
    assertSlackResult(await options.slackApi('chat.delete', {
      channel,
      ts: cleanText(target.slackTs),
    }), 'delete deal message', ['message_not_found']);

    const remainingDeals = queueDeals.filter((_, index) => index !== targetIndex);
    const threadTs = cleanText(target.slackThreadTs);
    const threadStillUsed = threadTs && remainingDeals.some((deal) => cleanText(deal.slackThreadTs) === threadTs);
    if (threadTs && threadTs !== cleanText(target.slackTs) && !threadStillUsed) {
      assertSlackResult(
        await options.slackApi('chat.delete', { channel, ts: threadTs }),
        'delete empty digest',
        ['message_not_found', 'cant_delete_message'],
      );
    }

    return {
      changed: true,
      action,
      deal: target,
      queuePayload: {
        ...queuePayload,
        deals: remainingDeals,
        totalDeals: remainingDeals.length,
        updatedAt: (options.now instanceof Date ? options.now : new Date()).toISOString(),
      },
    };
  }

  if (hasHumanSlackEdit(target)) {
    throw new Error('Queued deal has human Slack edits and will not be overwritten');
  }
  if (action === 'block') {
    const validation = await (options.validate || validateDealsForSlack)([normalizeDealRecord(target)], {
      now: options.now instanceof Date ? options.now : new Date(),
    });
    const blocked = validation.blockedDeals?.[0];
    if (validation.allowedDeals?.length || blocked?.validity?.status !== 'blocked' || !blocked.validity.reasons?.length) {
      throw new Error('A currently allowed deal cannot be marked blocked');
    }
    // Keep the original facts, queue entry, IDs and manual decision untouched.
    // Only annotate the exact bot message with the current validator result.
    const repaired = { ...target, validity: blocked.validity };
    assertSlackResult(await options.slackApi('chat.update', {
      channel, ts: cleanText(target.slackTs), text: buildSlackMessage(repaired, Number(target.order || targetIndex + 1)),
    }), 'mark blocked deal message');
    const deals = [...queueDeals]; deals[targetIndex] = repaired;
    return { changed: true, action, deal: repaired, queuePayload: {
      ...queuePayload, deals, totalDeals: deals.length,
      updatedAt: (options.now instanceof Date ? options.now : new Date()).toISOString(),
    } };
  }
  if(reviewedCopies.has(target.id))return refreshOriginalMetaCard(options,target,queuePayload);
  const sourceDeals = ensureDeals(options.sourceDeals)
    .filter((deal) => exactDealKey(deal) === targetKey)
    .map((deal) => normalizeDealRecord(deal));
  const onlySlackRoundTripSources = sourceDeals.length > 0
    && sourceDeals.every((deal) => /^slack digest$/i.test(cleanText(deal.source)));
  if (sourceDeals.length === 0 || onlySlackRoundTripSources) {
    const rebuiltInstagram = rebuildInstagramQueuedSource(target, {
      now: options.now instanceof Date ? options.now : new Date(),
    });
    if (rebuiltInstagram) {
      const normalizedRebuild = normalizeDealRecord(rebuiltInstagram);
      if (onlySlackRoundTripSources) sourceDeals.splice(0, sourceDeals.length, normalizedRebuild);
      else sourceDeals.push(normalizedRebuild);
    }
  }
  if (sourceDeals.length === 0) {
    const rebuildSource = options.rebuildSource || rebuildTikTokQueuedSource;
    const rebuilt = await rebuildSource(target, {
      now: options.now instanceof Date ? options.now : new Date(),
      fetchImpl: options.fetchImpl,
    });
    if (rebuilt) sourceDeals.push(normalizeDealRecord(rebuilt));
  }
  if (sourceDeals.length === 0) throw new Error(`No current or reconstructable source deal found for ${targetUrl}`);
  const validate = options.validate || validateDealsForSlack;
  const validation = await validate(sourceDeals, {
    now: options.now instanceof Date ? options.now : new Date(),
  });
  const replacement = selectBestSource(validation.allowedDeals || []);
  if (!replacement) {
    const reasons = (validation.blockedDeals || [])
      .flatMap((deal) => deal?.validity?.reasons || [])
      .map(cleanText)
      .filter(Boolean);
    throw new Error(`Current source deal failed validation${reasons.length ? `: ${reasons.join('; ')}` : ''}`);
  }

  if (expectedDealId === target.id && isMarktguruFoodCampaign(replacement) && isMarktguruFoodCampaign(target))
    return repairFoodReceiptLabels(options, target, replacement, queuePayload, targetIndex);
  const repaired = preserveQueueMetadata(target, replacement);
  if (presentationFingerprint(repaired) === presentationFingerprint(target)) {
    return { changed: false, action, deal: target, queuePayload };
  }
  const message = buildSlackMessage(repaired, Number(target.order || targetIndex + 1));
  assertSlackResult(await options.slackApi('chat.update', {
    channel,
    ts: cleanText(target.slackTs),
    text: message,
  }), 'update deal message');

  const repairedDeals = [...queueDeals];
  repairedDeals[targetIndex] = repaired;
  return {
    changed: true,
    action,
    deal: repaired,
    queuePayload: {
      ...queuePayload,
      deals: repairedDeals,
      totalDeals: repairedDeals.length,
      updatedAt: (options.now instanceof Date ? options.now : new Date()).toISOString(),
    },
  };
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function writeJsonAtomic(filePath, payload) {
  const tempPath = `${filePath}.tmp-${process.pid}`;
  fs.writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`);
  fs.renameSync(tempPath, filePath);
}

function resolveDocsJsonPath(value, fallback, expectedPattern) {
  const resolved = path.resolve(ROOT, value || fallback);
  if (fallback === DEFAULT_QUEUE_PATH && resolved === path.join(ROOT, '.community-internal', 'queue.json')) return resolved;
  const docsRoot = `${path.join(ROOT, 'docs')}${path.sep}`;
  if (!resolved.startsWith(docsRoot) || !expectedPattern.test(path.basename(resolved))) {
    throw new Error(`Path must be an allowed docs JSON file: ${resolved}`);
  }
  return resolved;
}

async function callSlackApi(token, method, payload, attempt = 0) {
  const readOnly = method === 'reactions.get';
  const url = new URL(`https://slack.com/api/${method}`);
  if (readOnly) url.search = new URLSearchParams(payload).toString();
  const response = await fetch(url, {
    method: readOnly ? 'GET' : 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    ...(readOnly ? {} : { body: JSON.stringify(payload) }),
  });
  const data = await response.json();
  if ((response.status === 429 || data.error === 'ratelimited') && attempt < 5) {
    const waitMs = Math.max(1000, Number(response.headers.get('retry-after') || data.retry_after || 2) * 1000);
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    return callSlackApi(token, method, payload, attempt + 1);
  }
  return data;
}

async function main() {
  const action = cleanText(process.env.SLACK_QUEUE_REPAIR_ACTION).toLowerCase();
  const url = cleanText(process.env.SLACK_QUEUE_REPAIR_URL);
  const token = cleanText(process.env.SLACK_BOT_TOKEN);
  const channel = cleanText(process.env.SLACK_CHANNEL_ID);
  const queuePath = resolveDocsJsonPath(
    process.env.SLACK_QUEUE_REPAIR_QUEUE_PATH,
    DEFAULT_QUEUE_PATH,
    /^deals-pending-all\.json$/,
  );
  const sourcePath = resolveDocsJsonPath(
    process.env.SLACK_QUEUE_REPAIR_SOURCE_PATH,
    DEFAULT_SOURCE_PATH,
    /^deals-pending-[a-z0-9_.-]+\.json$/i,
  );
  if (!token) throw new Error('SLACK_BOT_TOKEN is required');
  if (!fs.existsSync(queuePath)) throw new Error(`Queue file not found: ${queuePath}`);
  if (action === 'update' && !fs.existsSync(sourcePath)) throw new Error(`Source file not found: ${sourcePath}`);

  const result = await repairQueuedSlackDeal({
    action,
    url,
    expectedDealId: process.env.SLACK_QUEUE_REPAIR_DEAL_ID,
    channel,
    queuePayload: readJson(queuePath),
    feedbackPayload: action === 'update' && process.env.SLACK_QUEUE_REPAIR_DEAL_ID
      ? readJson(path.join(ROOT, 'docs', 'deal-review-feedback.json')) : undefined,
    sourceDeals: action === 'update' ? readJson(sourcePath) : [],
    slackApi: (method, payload) => callSlackApi(token, method, payload),
  });
  if (result.feedbackPayload) writeJsonAtomic(path.join(ROOT, 'docs', 'deal-review-feedback.json'), result.feedbackPayload);
  if (result.changed) writeJsonAtomic(queuePath, result.queuePayload);
  console.log(JSON.stringify({
    action: result.action,
    changed: result.changed,
    ...(result.slackChanged !== undefined ? {slackChanged:result.slackChanged, receiptChanged:Boolean(result.feedbackPayload)} : {}),
    id: cleanText(result.deal?.id),
    title: cleanText(result.deal?.title),
    url: cleanText(result.deal?.url),
  }, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().catch((error) => {
    console.error(`Slack queue repair failed: ${error.message}`);
    process.exit(1);
  });
}
