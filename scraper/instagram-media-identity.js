import { createHash } from 'node:crypto';

const DAY_MS = 86400000;
const HASH = /^[a-f0-9]{64}$/;
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Only include data that affects interpretation. In particular, never persist
// CDN links, binary media, credentials, or the dynamic remaining call budget.
export function mediaFileDigest({ item, context, files, config, tools, instructions, schema }) {
  const account = context?.account;
  const source = item?.permalink || item?.url;
  if (!item?.id || !Number.isFinite(Date.parse(item.timestamp)) || !source
    || !files.length || files.some(file => !file)) return null;
  try {
    const url = new URL(source);
    if (url.protocol !== 'https:' || !/(^|\.)instagram\.com$/i.test(url.hostname)
      || url.username || url.password) return null;
  } catch { return null; }
  const children = item.children?.data ?? item.children ?? [];
  if (!Array.isArray(children)) return null;
  const carousel = (item.media_type ?? item.mediaType) === 'CAROUSEL_ALBUM';
  if (carousel !== Boolean(children.length)) return null;
  // Extraction filters broken and duplicate URLs. Never certify a subset
  // as the entire carousel, even if the remaining assets have equal bytes.
  const layout = [];
  for (const medium of carousel ? children : [item]) {
    const kind = medium?.media_type ?? medium?.mediaType;
    if (kind === 'IMAGE') layout.push('image');
    else if (kind === 'VIDEO' || kind === 'REELS') {
      if (medium.thumbnail_url || medium.thumbnailUrl) layout.push('image');
      layout.push('video');
    } else return null;
  }
  if (layout.length !== files.length || layout.some((type, i) => type !== files[i][0])) return null;
  return digest([
    // Bump when sampling, preprocessing, or interpretation changes.
    'instagram-originals-v1', instructions, schema,
    item.id, item.timestamp, item.caption, item.username, item.permalink, item.url,
    item.media_type ?? item.mediaType,
    children.map(child => [child?.id, child?.media_type ?? child?.mediaType]),
    context?.sourceType, context?.sourceName, account?.username, account?.category,
    account?.accountType, account?.verifiedVienna, account?.foodFocused,
    config.mediaLlmEnabled, config.mediaLlmModel, config.mediaLlmMinOcrChars,
    config.mediaLlmMinConfidence, config.mediaOcrEnabled, config.mediaOcrMaxTextChars,
    config.mediaMaxAssetsPerPost, config.mediaMaxVideoFrames, config.mediaVisionEnabled,
    config.mediaVisionDetail, config.mediaVisionMaxImagesPerPost, config.mediaVisionMaxImageBytes,
    Boolean(tools.tesseract), Boolean(tools.ffmpeg), Boolean(tools.ffprobe), files,
  ]);
}

function clean(result) {
  return Boolean(result) && !result.retryableFailure && !result.aiError && !result.aiFailure && !result.mediaRetryAt
    && Array.isArray(result.errors) && !result.errors.length
    && Array.isArray(result.warnings) && !result.warnings.length;
}

function ocrDigest(digestKey, text, at) {
  return digest([digestKey, text, at]);
}

function intact(result) {
  const identity = result?.mediaIdentity;
  return clean(result) && HASH.test(identity?.digest) && typeof result.ocrText === 'string'
    && identity.ocr === ocrDigest(identity.digest, result.ocrText, result.ocrAnalyzedAt);
}

export function sameMediaIdentity(cached, prepared) {
  return intact(cached) && intact(prepared)
    && cached.mediaIdentity.digest === prepared.mediaIdentity.digest
    && cached.ocrText === prepared.ocrText;
}

// The encrypted work store reorders object properties canonically. Keep
// every field (also nested usage counters) bound without depending on order.
function decisionDigest(result,legacy=false) {
  const values=[result.mediaIdentity.ocr,result.analyzedAt,result.visionImageCount,result.ai];
  if (legacy) return digest(values);
  const canonical=JSON.stringify([...values,result.coverageReceipt],(_,v)=>
    v && typeof v==='object' && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v);
  return createHash('sha256').update(canonical).digest('hex');
}
function validDecisionDigest(result) {
  const value=result.mediaIdentity.decision;
  return value===decisionDigest(result) || (!Object.hasOwn(result,'coverageReceipt') && value===decisionDigest(result,true));
}

// A signed response can establish what was previously requested without
// qualifying as a reusable decision (for example a missing offer quote).
export function currentMediaResponse(result, now) {
  if (!intact(result) || !result.ai || result.aiPending || !validDecisionDigest(result)) return false;
  const ocrAt=Date.parse(result.ocrAnalyzedAt), aiAt=Date.parse(result.analyzedAt);
  return ocrAt>=+now-DAY_MS && ocrAt<=aiAt && aiAt<=+now;
}

export function sealMediaDecision(result) {
  if (!intact(result) || !result.ai || result.aiPending) return;
  result.mediaIdentity = { ...result.mediaIdentity, decision: decisionDigest(result) };
}

function reusableDecision(cached, config) {
  const ai = cached.ai;
  if (!ai || cached.aiPending || !config.mediaLlmEnabled || !config.mediaLlmModel
    || !validDecisionDigest(cached)
    || !Number.isInteger(cached.visionImageCount) || cached.visionImageCount < 0
    || cached.visionImageCount > (config.mediaVisionEnabled ? config.mediaVisionMaxImagesPerPost : 0)
    || (!cached.visionImageCount && cached.ocrText.length < config.mediaLlmMinOcrChars)
    || !Number.isFinite(ai.confidence) || ai.confidence < 0 || ai.confidence > 1
    || ![ai.offerText, ai.locationText, ai.validityText].every(value => typeof value === 'string')
    || !['none', 'giveaway', 'free-shipping-only', 'job', 'property',
      'personal-compensation', 'generic-content'].includes(ai.exclusion)) return false;
  return ai.isDeal === false || (ai.isDeal === true && ai.exclusion === 'none'
    && ai.confidence >= config.mediaLlmMinConfidence && Boolean(ai.offerText.trim()));
}

// These are local cache consistency checks, not publication authority. Current
// collection, expiry, location and moderation gates still apply on every use.
export function previousMediaAnalysis(fileDigest, cached, config, now) {
  if (!fileDigest || !intact(cached) || cached.mediaIdentity.digest !== fileDigest) return null;
  const ocrAt = Date.parse(cached.ocrAnalyzedAt);
  const aiAt = Date.parse(cached.analyzedAt);
  if (!(ocrAt >= +now - DAY_MS && ocrAt <= aiAt && aiAt <= +now)) return null;
  const reusedAi = reusableDecision(cached, config)
    ? { ai: cached.ai, analyzedAt: cached.analyzedAt, visionImageCount: cached.visionImageCount,
      ...(cached.coverageReceipt && {coverageReceipt:cached.coverageReceipt}) } : null;
  if (!cached.ocrText.trim() && !reusedAi) return null;
  return { ocrText: cached.ocrText, ocrAnalyzedAt: cached.ocrAnalyzedAt,
    ocrReused: Boolean(cached.ocrText.trim()), ...(reusedAi && { reusedAi }) };
}

export function mediaAnalysisIdentity(fileDigest, text, at) {
  return { digest: fileDigest, ocr: ocrDigest(fileDigest, text, at) };
}
