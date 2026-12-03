import { reviewClockContext, reviewFingerprint } from './source-review-cache.js';

export const evidenceVersion = 'live-review-semantic-v1';
const OBSERVATION_TIMES = new Set(['checkedAt', 'lastCheckedAt', 'verifiedAt', 'metaGraphVerifiedAt',
  'queueValidationCheckedAt', 'validatorPassedAt', 'fetchedAt', 'lastFetchedAt']);
const PRESENTATION_FIELDS = new Set(['votes', 'hot', 'isNew', 'priority', 'order', 'qualityScore',
  'reviewTier', 'enrichmentNextReviewAt']);
const SHA = /^[a-f0-9]{64}$/;
const MAX_ALIASES = 256;
const MAX_AGE_MS = 72 * 3600000;
const normalized = value => String(value || '').normalize('NFC').replace(/\s+/gu, ' ').trim();

// This exact legacy projection is retained for verifying, not guessing, old keys.
export function legacyReviewEvidence(value) {
  if (Array.isArray(value)) return value.map(legacyReviewEvidence);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !OBSERVATION_TIMES.has(key))
    .map(([key, item]) => [key, legacyReviewEvidence(item)]));
}

function instagramPost(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !['instagram.com', 'www.instagram.com'].includes(url.hostname)
      || url.username || url.password || url.port) return '';
    return url.pathname.match(/^\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)\/?$/)?.[1] || '';
  } catch { return ''; }
}

function quotedCaption(part, caption) {
  const text = normalized(part);
  const complete = text.match(/^(.*)["”]\.?$/u);
  if (complete) return { valid: normalized(complete[1]) === caption, complete: true };
  // Only a prefix of the same captured caption is accepted. A changed price,
  // date or appended primary text cannot be normalized into the old caption.
  return { valid: text.length >= 24 && caption.startsWith(text), complete: false };
}

function canonicalInstagramPage(input, original) {
  const target = input?.targetEvidence;
  const source = instagramPost(input?.url || original?.url);
  if (!source || instagramPost(original?.url) !== source || instagramPost(target?.finalUrl) !== source
    || target?.status !== 'ok' || target?.httpStatus !== 200 || original?.metaGraphVerified !== true
    || !/^\d{5,30}$/.test(String(original?.metaGraphMediaId || ''))
    || original?.id !== `meta-ig-${original.metaGraphMediaId}`
    || original?.evidence?.mediaId && String(original.evidence.mediaId) !== String(original.metaGraphMediaId)) return null;
  const caption = normalized(original.metaGraphCaption);
  if (caption.length < 24 || caption.length > 10000) return null;
  const page = target.page || {};
  const description = normalized(page.description).match(/^[\d.,]+\s*[kmb]?\s+likes?,\s*[\d.,]+\s*[kmb]?\s+comments?\s+-\s+([A-Za-z0-9._]{1,30})\s+on\s+([^:]{6,80}):\s*["“](.*)$/iu);
  const title = normalized(page.title).match(/^(.{1,100}?)\s+on Instagram:\s*["“](.*)$/u);
  if (!description || !title) return null;
  const descriptionCaption = quotedCaption(description[3], caption);
  const titleCaption = quotedCaption(title[2], caption);
  if (!descriptionCaption.valid || !titleCaption.valid) return null;
  if (original.ownerUsername && normalized(original.ownerUsername).toLowerCase() !== description[1].toLowerCase()) return null;
  const snippet = normalized(page.textSnippet);
  const index = snippet.indexOf(caption);
  const uniqueCaption = index >= 0 && snippet.indexOf(caption, index + caption.length) < 0;
  const suffix = uniqueCaption ? snippet.slice(index + caption.length).trim() : '';
  const prefix = uniqueCaption ? snippet.slice(0, index).trim() : '';
  const author = description[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const knownUiPrefix = new RegExp(`^Instagram Log In Sign Up Never miss a post from ${author} `
    + `Sign up for Instagram to stay in the loop\\. Sign up Log in ${author}`
    + `(?: and [A-Za-z0-9._]{1,30})?(?: • Follow)?(?: Original audio)? ${author} \\d+\\s*(?:s|m|h|d|w)$`, 'u').test(prefix);
  const commentBoundary = /^[A-Za-z0-9._]{1,30}\s+\d+\s*(?:s|m|h|d|w)\b/u.test(suffix)
    && /\b(?:Like Reply|like Reply)\b/u.test(suffix);
  const engagementBoundary = /^(?:[\d.,]+\s+){1,2}\d+\s+(?:minutes?|hours?|days?|weeks?|months?)\s+ago\b/u.test(suffix)
    && /Log in to like or comment\./u.test(suffix);
  const uiBoundary = !suffix || commentBoundary || engagementBoundary
    || /^Log in to like or comment\./u.test(suffix);
  // Never discard an unexplained body or an extra sentence after the primary
  // caption. Empty bodies require a complete, independently quoted caption.
  if (snippet ? !(knownUiPrefix && uniqueCaption && uiBoundary) : !descriptionCaption.complete) return null;
  return { ...page,
    title: `${title[1]} on Instagram: "${caption}"`,
    description: `${description[1]} on ${description[2]}: "${caption}"`,
    // Keep author/collaborator identity and every primary-caption byte while
    // excluding the social UI's age, comments and their moving truncation tail.
    textSnippet: snippet ? `${prefix.replace(/\s+\d+\s*(?:s|m|h|d|w)$/u, '')} ${caption}` : '',
  };
}

// Frozen projection for verifying pre-footer cache keys and failed attempts.
export function canonicalReviewEvidenceBeforeInstagramFooter({ input, original, peers = [] }) {
  const evidence = legacyReviewEvidence({ input, original, peers });
  evidence.evidenceVersion = evidenceVersion;
  for (const key of PRESENTATION_FIELDS) {
    if (evidence.original) delete evidence.original[key];
    if (evidence.input) delete evidence.input[key];
  }
  if (evidence.original?.validity) delete evidence.original.validity.sourceAgeDays;
  const page = canonicalInstagramPage(evidence.input, evidence.original);
  if (page) evidence.input.targetEvidence.page = page;
  return evidence;
}

const INSTAGRAM_FOOTER_START = 'Meta About Blog Jobs Help API Privacy ';
const INSTAGRAM_FOOTER_TAIL = 'Terms Locations Popular Instagram Lite Meta AI Muse Threads '
  + 'Contact Uploading & Non-Users Meta Verified English Afrikaans العربية Čeština Dansk Deutsch Ελληνικά '
  + 'English English (UK) Español (España) Español فارسی Suomi Français עברית Bahasa Indonesia Italiano '
  + '日本語 한국어 Bahasa Melayu Norsk Nederlands Polski Português (Brasil)';

function withoutKnownInstagramFooter(input, original) {
  const target = input?.targetEvidence, page = target?.page;
  const source = instagramPost(input?.url);
  if (!source || instagramPost(original?.url) !== source || instagramPost(target?.finalUrl) !== source
    || !/\/\/(?:www\.)?instagram\.com\/(?:p|reel)\//u.test(input.url)
    || target?.status !== 'ok' || target?.httpStatus !== 200 || typeof page?.textSnippet !== 'string') return null;
  // A contradictory known identity is never repaired by a presentation rule.
  if (original.metaGraphMediaId && (original.metaGraphVerified !== true
    || original.id !== `meta-ig-${original.metaGraphMediaId}`
    || original.evidence?.mediaId && String(original.evidence.mediaId) !== String(original.metaGraphMediaId))) return null;
  const snippet = page.textSnippet;
  const author = snippet.match(/^Instagram Log In Sign Up Never miss a post from ([A-Za-z0-9._]{1,30}) Sign up for Instagram to stay in the loop\. Sign up Log in /u)?.[1];
  if (!author || original.ownerUsername && original.ownerUsername !== author) return null;
  const boundary = `Log in to like or comment. More posts from ${author} See more posts `;
  const boundaryAt = snippet.indexOf(boundary);
  if (boundaryAt < 0 || snippet.indexOf(boundary, boundaryAt + boundary.length) >= 0) return null;
  const footerAt = boundaryAt + boundary.length;
  if (!snippet.startsWith(INSTAGRAM_FOOTER_START, footerAt)) return null;
  let tail = snippet.slice(footerAt + INSTAGRAM_FOOTER_START.length);
  if (tail.startsWith('Consumer Health Privacy ')) tail = tail.slice('Consumer Health Privacy '.length);
  // The text window may end midway through this exact platform chain. Unknown
  // footer words fail closed; this is not a generic "everything after Meta" cut.
  if (!tail.startsWith('Terms ') || !INSTAGRAM_FOOTER_TAIL.startsWith(tail)) return null;
  const completeTitle = page.title?.match(/^.{1,100}? on Instagram: ["“](.{24,})["”]\.?$/u)?.[1];
  const captions = [original.metaGraphCaption, original.caption, original.postCaption, completeTitle]
    .filter(value => typeof value === 'string' && normalized(value).length >= 24);
  const footerMarker = /Log in to like or comment\.|More posts from |Meta About Blog Jobs Help API Privacy/u;
  // A footer-shaped passage inside the primary caption is still primary text.
  if (!captions.length || captions.some(caption => footerMarker.test(caption))
    || footerMarker.test(page.title || '') || footerMarker.test(page.description || '')
    || !captions.some(caption => normalized(snippet.slice(0, boundaryAt)).includes(normalized(caption)))) return null;
  // Preserve every byte of the caption, comments, author/location labels and
  // engagement before the recognized footer. No other source field changes.
  return snippet.slice(0, footerAt);
}

export function canonicalReviewEvidence(value) {
  const evidence = canonicalReviewEvidenceBeforeInstagramFooter(value);
  const snippet = withoutKnownInstagramFooter(evidence.input, evidence.original);
  if (snippet !== null) evidence.input.targetEvidence.page.textSnippet = snippet;
  return evidence;
}

function offerClockFields(value) {
  if (!value || typeof value !== 'object') return {};
  const names = ['title', 'description', 'caption', 'metaGraphCaption', 'metaGraphOcrText', 'sourceText',
    'terms', 'conditions', 'expires', 'validFrom', 'validOn', 'validUntil', 'expiresOriginal',
    'expiryDisplayText', 'sourcePublishedAt', 'pubDate', 'sourcePublicationDate', 'reportedPostDate'];
  const result = Object.fromEntries(names.filter(key => value[key] !== undefined).map(key => [key, value[key]]));
  if (value.approvedExpiryEvidence) result.approvedExpiryEvidence = {
    sourceText: value.approvedExpiryEvidence.sourceText,
    sourcePublishedAt: value.approvedExpiryEvidence.sourcePublishedAt,
    period: value.approvedExpiryEvidence.period,
  };
  if (value.validity) result.validity = {
    sourcePublicationDate: value.validity.sourceDate,
    expires: value.validity.expiryDate,
  };
  if (value.flight) result.travel = {
    outbound: value.flight.outbound?.departureDate,
    inbound: value.flight.inbound?.departureDate,
  };
  // A recorded review horizon requests revalidation when crossed. It does not
  // become a deal expiry or authorize a removal.
  if (value.redemption?.reviewUntil) result.reviewUntil = value.redemption.reviewUntil;
  return result;
}

// Approval/photo/internal publication bytes remain in the identity above. Only
// actual offer/source dates and wording determine whether time invalidates it.
export function reviewClockEvidence(evidence) {
  return {
    offer: offerClockFields(evidence?.original),
    input: { ...offerClockFields(evidence?.input),
      sourcePublishedAt: evidence?.input?.publishedAt,
      targetEvidence: evidence?.input?.targetEvidence },
    peers: (evidence?.peers || []).map(offerClockFields),
  };
}

function evidenceIdentity(evidence, at) {
  return {
    semanticEvidenceHash: reviewFingerprint(evidence),
    semanticClockHash: reviewFingerprint(reviewClockContext(reviewClockEvidence(evidence), at, { liveFeedReview: true })),
  };
}

function verifiedAliasTime({ legacyKey, policyKey, at, record, kind }) {
  if (!['cache', 'retry'].includes(kind) || !SHA.test(legacyKey || '') || !SHA.test(policyKey || '')) throw new Error('Invalid review evidence alias identity');
  const time = new Date(at);
  if (!Number.isFinite(+time)) throw new Error('Invalid review evidence alias time');
  if (kind === 'cache' && (!record?.result || typeof record.result !== 'object' || Array.isArray(record.result)
    || record?.reviewedAt !== time.toISOString()
    || record?.resultHash !== reviewFingerprint(record?.result))) throw new Error('Unverified completed review record');
  if (kind === 'retry' && (!Number.isInteger(record?.attempts) || record.attempts < 1 || record.attempts > 3
    || !Number.isFinite(Date.parse(record.firstFailedAt)) || !Number.isFinite(Date.parse(record.nextRetryAt))
    || Date.parse(record.firstFailedAt) > +time || Date.parse(record.nextRetryAt) <= +time
    || Date.parse(record.nextRetryAt) > Date.parse(record.firstFailedAt) + MAX_AGE_MS
    || (record.lastFailedAt || record.firstFailedAt) !== time.toISOString())) throw new Error('Unverified retry record time');
  return time;
}

export function createEvidenceAlias({ legacyKey, legacyEvidence, policyKey, at, record, kind }) {
  const time = verifiedAliasTime({ legacyKey, policyKey, at, record, kind });
  const legacy = legacyReviewEvidence(legacyEvidence);
  const expected = reviewFingerprint({ policyKey, evidence: legacy,
    clock: reviewClockContext(legacy, time, { liveFeedReview: true }) });
  if (expected !== legacyKey) throw new Error('Legacy review fingerprint mismatch');
  const canonical = canonicalReviewEvidence(legacy);
  return { version: 1, evidenceVersion, kind, legacyKey, policyKey,
    recordHash: reviewFingerprint(record), at: time.toISOString(), ...evidenceIdentity(canonical, time) };
}

// Used only with an actual saved input snapshot and its unchanged result/hold.
// The old opaque key must prove every prior source byte, policy and date clock;
// an alias is never permission to manufacture a completed judgment or retry.
export function createInstagramFooterEvidenceAlias({ legacyKey, legacyEvidence, policyKey, at, record, kind }) {
  const time = verifiedAliasTime({ legacyKey, policyKey, at, record, kind });
  const previous = canonicalReviewEvidenceBeforeInstagramFooter(legacyEvidence);
  const canonical = canonicalReviewEvidence(legacyEvidence);
  if (reviewFingerprint(previous) === reviewFingerprint(canonical)) throw new Error('No verified Instagram footer change');
  const expected = reviewFingerprint({ policyKey, evidence: previous,
    clock: reviewClockContext(reviewClockEvidence(previous), time, { liveFeedReview: true }) });
  if (expected !== legacyKey) throw new Error('Pre-footer review fingerprint mismatch');
  return { version: 1, evidenceVersion, kind, legacyKey, policyKey,
    recordHash: reviewFingerprint(record), at: time.toISOString(), ...evidenceIdentity(canonical, time) };
}

export function resolveEvidenceAliases(aliases, { kind, evidence, policyKey, now = new Date(), records = {} }) {
  if (!Array.isArray(aliases) || aliases.length > MAX_ALIASES || !Number.isFinite(+now)) return [];
  const identity = evidenceIdentity(evidence, now);
  const keys = new Set();
  for (const alias of aliases) {
    const age = +now - Date.parse(alias?.at);
    if (alias?.version !== 1 || alias.evidenceVersion !== evidenceVersion || alias.kind !== kind
      || alias.policyKey !== policyKey || !SHA.test(alias.legacyKey || '') || !SHA.test(alias.recordHash || '')
      || !Number.isFinite(age) || age < 0 || age >= MAX_AGE_MS
      || alias.semanticEvidenceHash !== identity.semanticEvidenceHash
      || kind === 'cache' && alias.semanticClockHash !== identity.semanticClockHash
      || !records[alias.legacyKey] || reviewFingerprint(records[alias.legacyKey]) !== alias.recordHash) continue;
    keys.add(alias.legacyKey);
  }
  return [...keys].sort();
}

export function sanitizeEvidenceAliases(value, kind) {
  if (!Array.isArray(value) || !['cache', 'retry'].includes(kind)) return [];
  return value.filter(alias => alias?.version === 1 && alias.evidenceVersion === evidenceVersion
    && alias.kind === kind && ['legacyKey', 'policyKey', 'recordHash', 'semanticEvidenceHash', 'semanticClockHash']
      .every(key => SHA.test(alias[key] || ''))
    && typeof alias.at === 'string' && Number.isFinite(Date.parse(alias.at))
    && new Date(alias.at).toISOString() === alias.at)
    .slice(-MAX_ALIASES).map(alias => Object.fromEntries(['version', 'evidenceVersion', 'kind', 'legacyKey',
      'policyKey', 'recordHash', 'at', 'semanticEvidenceHash', 'semanticClockHash'].map(key => [key, alias[key]])));
}
