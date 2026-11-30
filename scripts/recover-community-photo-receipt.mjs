import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {photoDigest, generatedPhotoInputHash, generatedPhotoIdentityHash, validateGeneratedPhotoReceipt,
  inspectOriginalJPEG, approvedDealPhotoURL} from './deal-photo-contract.mjs';
import {readBoundPhotoSnapshot, validatePhotoPermission} from './original-deal-photo.mjs';
import {communityPhotoQueueFingerprint, readCommunityPhotoQueueDeal, persistCommunityPhotoReceipt} from './community-private-state.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const stamp = value => typeof value === 'string' && /^\d{10}\.\d{6}$/.test(value);
const text = value => typeof value === 'string' ? value.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replaceAll(':white_check_mark:', '✅').replace(/\s+/g, ' ').trim() : '';
const deny = (code, diagnostic) => {
  const error = new Error(`community-photo-recovery:${code}`);
  if (diagnostic) error.diagnostic = diagnostic;
  throw error;
};
const timestamp = value => new Date(Number(value) * 1000).toISOString();
const supersededText = 'Bildvorschau nach Bearbeitung erneuert. Bitte die neue Deal-Nachricht in diesem Thread prüfen und dort ✅ setzen.';
const messageBinding = message => ({ts: message.ts, thread_ts: message.thread_ts, user: message.user,
  bot_id: message.bot_id, client_msg_id: message.client_msg_id || '', edited: message.edited || null,
  text: message.text || '', blocks: message.blocks || [], attachments: message.attachments || []});
// Slack may reorder object keys and regenerate layout-only block_id values on
// reads. Keep array order and every content/identity field bound to the proof.
const canonicalProofValue = (value, slackLayout = false) => Array.isArray(value)
  ? value.map(child => canonicalProofValue(child, slackLayout))
  : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().filter(key => !slackLayout || key !== 'block_id')
      .map(key => [key, canonicalProofValue(value[key], slackLayout)])) : value;
const proofHash = (value, slackLayout = false) => photoDigest(JSON.stringify(canonicalProofValue(value, slackLayout)));

function verifySupersededNotice(message) {
  const blocks = message.blocks ?? [], attachments = message.attachments ?? [];
  const onlyKeys = (value, allowed) => value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).every(key => allowed.includes(key));
  const countImages = (value, depth = 0) => {
    if (!value || typeof value !== 'object' || depth > 16) return 0;
    return Number(value.type === 'image' || Object.hasOwn(value, 'image_url') || Object.hasOwn(value, 'imageURL'))
      + Object.values(value).reduce((sum, child) => sum + countImages(child, depth + 1), 0);
  };
  const knownTypes = new Set(['rich_text', 'section', 'image', 'context', 'header', 'actions', 'divider', 'video', 'input', 'file']);
  const diagnostic = {textMatches: text(message.text) === supersededText,
    blockTypes: Array.isArray(blocks) ? blocks.map(block => knownTypes.has(block?.type) ? block.type : 'unknown') : ['invalid'],
    attachmentCount: Array.isArray(attachments) ? attachments.length : -1,
    imageCount: countImages([blocks, attachments])};
  let valid = Array.isArray(blocks) && blocks.length <= 4 && Array.isArray(attachments) && attachments.length === 0;
  const rendered = [];
  // Slack can regenerate a rich_text block even when chat.update supplied
  // blocks:[]. Accept only its exact plain-text/✅ representation of our own
  // superseded notice, never another message, attachment or hidden accessory.
  for (const block of valid ? blocks : []) {
    if (!onlyKeys(block, ['type', 'block_id', 'elements']) || block.type !== 'rich_text'
      || !Array.isArray(block.elements) || !block.elements.length || block.elements.length > 4) {valid = false; break;}
    for (const section of block.elements) {
      if (!onlyKeys(section, ['type', 'elements']) || section.type !== 'rich_text_section'
        || !Array.isArray(section.elements) || !section.elements.length || section.elements.length > 20) {valid = false; break;}
      const fragments = [];
      for (const element of section.elements) {
        if (onlyKeys(element, ['type', 'text']) && element.type === 'text' && typeof element.text === 'string'
          && element.text.length <= 1000) fragments.push(element.text);
        else if (onlyKeys(element, ['type', 'name', 'unicode']) && element.type === 'emoji'
          && element.name === 'white_check_mark' && (element.unicode === undefined || element.unicode === '2705')) fragments.push('✅');
        else {valid = false; break;}
      }
      rendered.push(fragments.join(''));
    }
  }
  if (!diagnostic.textMatches || !valid || diagnostic.imageCount || (blocks.length && text(rendered.join('\n')) !== supersededText)) {
    deny('old-card-not-superseded', diagnostic);
  }
}

function offerMarkers(message, previous) {
  const body = message.text;
  if (typeof body !== 'string' || body.length > 20000) deny('card-text');
  const lines = body.split(/\r?\n/).map(line => text(line));
  const value = label => {
    const matches = lines.filter(line => line.includes(label));
    if (matches.length !== 1) deny('card-field-ambiguous');
    return matches[0].slice(matches[0].indexOf(label) + label.length).trim();
  };
  if (value('Deal-ID:') !== previous.id || value('Marke/Restaurant:') !== text(previous.brand)
    || !lines.some(line => /^\*\d+\. /.test(line) && line.replace(/^\*\d+\. /, '').replace(/\*$/, '') === text(previous.title))) deny('card-identity');
  const url = value('Direktlink:').replace(/^<([^>|]+)(?:\|[^>]*)?>$/, '$1');
  if (url !== previous.url) deny('card-source');
  if (value('Kategorie:').split('|')[0].trim() !== previous.category) deny('card-category');
  if (value('Ort:') !== text(previous.address || previous.distance)) deny('card-location');
  if (previous.expiresOriginal && value('Gültigkeit laut Text:') !== text(previous.expiresOriginal)) deny('card-period');
  if (!text(previous.description) || !lines.some(line => /^(?:📝|:memo:)\s*/u.test(line)
    && line.replace(/^(?:📝|:memo:)\s*/u, '') === text(previous.description))) deny('card-copy');
}

// Pure verification only: never generate a photo, parse a new offer or create
// an approval. The later approval job must reread the actual current reaction.
export function planCommunityPhotoRecovery({previous, newMessageTs, auth, messages, cache, review, bytes, now = new Date()}) {
  if (!previous || previous.id !== `community:${previous.submissionId}` || previous.originSource !== 'community-submission'
    || !/^[0-9a-z][0-9a-z-]{0,79}$/i.test(previous.submissionId || '') || !previous.imageApprovalRequired
    || previous.pendingDealImage || previous.approvedDealImage || previous.pipelineLifecycle?.publishedAt
    || previous.pipelineLifecycle?.manualDecision === 'rejected' || previous.rejectedAt) deny('queue-not-orphan');
  if (!stamp(previous.slackTs) || !stamp(previous.slackThreadTs) || !stamp(newMessageTs)
    || Number(newMessageTs) <= Number(previous.slackTs) || Number(newMessageTs) * 1000 > +now) deny('timestamps');
  if (Number(previous.slackFormEditTs || 0) > Number(newMessageTs)
    || ['slackEditedAt', 'liveEditedAt'].some(key => Date.parse(previous[key] || '') > Number(newMessageTs) * 1000)) deny('queue-edited-after-card');
  if (!auth?.ok || !auth.user_id || !auth.bot_id || !Array.isArray(messages)) deny('bot-auth');
  const one = ts => {
    const found = messages.filter(message => message.ts === ts);
    if (found.length !== 1) deny('message-missing-or-ambiguous');
    const row = found[0];
    if (row.user !== auth.user_id || row.bot_id !== auth.bot_id || row.thread_ts !== previous.slackThreadTs) deny('message-owner-or-thread');
    return row;
  };
  const old = one(previous.slackTs), current = one(newMessageTs);
  verifySupersededNotice(old);
  // Slack reactions do not expose their creation time. Reject all edited
  // replacement cards rather than guess whether their image changed after ✅.
  if (current.edited || current.subtype && current.subtype !== 'bot_message') deny('replacement-edited');
  if (!current.reactions?.some(reaction => reaction.name === 'white_check_mark' && reaction.count > 0)
    || current.reactions.some(reaction => ['x', 'negative_squared_cross_mark', 'no_entry'].includes(reaction.name) && reaction.count > 0)) deny('current-reaction-unconfirmed');
  const matching = messages.filter(message => typeof message.text === 'string'
    && message.text.split(/\r?\n/).some(line => text(line).match(/Deal-ID:\s*(\S+)/)?.[1] === previous.id));
  if (matching.length !== 1 || matching[0].ts !== current.ts) deny('competing-card');
  offerMarkers(current, previous);
  const blocks = [...(current.blocks || []), ...(current.attachments || []).flatMap(attachment => attachment.blocks || [])];
  const images = blocks.filter(block => block.type === 'image');
  if (images.length !== 1 || !approvedDealPhotoURL(images[0].image_url, previous.id)) deny('image-card');
  const imageURL = images[0].image_url;
  if (cache?.version !== 1 || !cache.entries || Array.isArray(cache.entries)) deny('image-cache');
  const entries = Object.entries(cache.entries).filter(([, row]) => row?.photoUrl === imageURL);
  if (entries.length !== 1) deny('image-cache-ambiguous');
  const [generationKey, row] = entries[0];
  const generated = validateGeneratedPhotoReceipt(previous, review);
  validatePhotoPermission(review);
  const sha256 = photoDigest(bytes), size = inspectOriginalJPEG(bytes);
  if (row.status !== 'ready' || row.generationKey !== generationKey || row.dealHash !== photoDigest(previous.id)
    || row.inputHash !== generatedPhotoInputHash(previous) || row.model !== generated.model
    || generationKey !== generated.generationKey
    || generationKey !== photoDigest(JSON.stringify(['specific-deal-photo-v2', generated.model, generated.inputHash]))
    || generated.identityHash !== generatedPhotoIdentityHash(previous)
    || JSON.stringify(row.generatedDealImage) !== JSON.stringify(review.generation)
    || row.sha256 !== sha256 || generated.sha256 !== sha256 || review.sha256 !== sha256
    || review.photoUrl !== imageURL || generated.photoUrl !== imageURL || review.dealId !== previous.id
    || size.width !== review.width || size.height !== review.height
    || !Number.isFinite(Date.parse(row.readyAt)) || Date.parse(row.readyAt) > Number(newMessageTs) * 1000) deny('image-binding');
  const {pendingDealImage, approvedDealImage, approvedAt, approvalBlock, photoUrl, imageApprovalContextHash,
    generatedDealImage, imagePreparationState, communityDateReview, ...base} = previous;
  const next = {...base, slackTs: newMessageTs, slackFormEditTs: newMessageTs,
    imageApprovalRequired: true, imagePreparationState: 'ready',
    pipelineLifecycle: {...previous.pipelineLifecycle, stage: 'slack-sent', slackSentAt: timestamp(newMessageTs),
      manualDecision: '', manualDecisionAt: '', manualDecisionUser: '', publishedAt: ''},
    pendingDealImage: {version: 3, sourceKind: 'generated-owned', generationKey, generatedDealImage: generated,
      draftContextHash: generated.inputHash, visualSubject: generated.visualSubject, key: generated.assetKey,
      sha256, previewURL: imageURL, kind: 'editorial-illustration', offerId: previous.id, sourceURL: previous.url,
      preparedAt: row.readyAt, slackMessageTs: newMessageTs, sentAt: timestamp(newMessageTs), supersedesSlackMessageTs: previous.slackTs},
  };
  // These legacy aliases must never carry an earlier text-card approval.
  for (const key of ['manualDecision', 'manualDecisionAt', 'manualDecisionUser', 'communityApprovalIssue']) delete next[key];
  const proof = {version: 2, dealId: previous.id, previousMessageTs: previous.slackTs, messageTs: newMessageTs,
    threadTs: previous.slackThreadTs, queueFingerprint: communityPhotoQueueFingerprint(previous),
    messageHash: proofHash(messageBinding(current), true), oldMessageHash: proofHash(messageBinding(old), true),
    photoSha256: sha256, generationKey, generatedInputHash: generated.inputHash,
    photoReviewHash: proofHash(review), botIdentityHash: proofHash([auth.user_id, auth.bot_id]),
    currentCheckmarkPresent: true, newApprovalCreated: false};
  return {next, proof: {...proof, digest: proofHash(proof)}};
}

async function slackRead(method, query, {token, request}) {
  const target = new URL(`https://slack.com/api/${method}`);
  for (const [key, value] of Object.entries(query)) target.searchParams.set(key, value);
  const response = await request(target.href, {method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: {authorization: `Bearer ${token}`}});
  if (!response.ok) deny('slack-http');
  const result = await response.json();
  if (!result?.ok) deny('slack-read-refused');
  return result;
}

export async function recoverCommunityPhotoReceipt({root = ROOT, dealId, newMessageTs, channel, token,
  apply = false, expectedProof = '', request = fetch, now = new Date(),
  persist = persistCommunityPhotoReceipt, readCurrent = readCommunityPhotoQueueDeal} = {}) {
  if (!/^community:[0-9a-z][0-9a-z-]{0,79}$/i.test(dealId || '') || !stamp(newMessageTs)
    || !/^[CG][A-Z0-9]+$/.test(channel || '') || !token) deny('configuration');
  const queuePath = path.join(root, '.community-internal/queue.json');
  const queue = JSON.parse(fs.readFileSync(queuePath, 'utf8'));
  const found = queue?.deals?.filter(row => row?.id === dealId);
  if (!Array.isArray(found) || found.length !== 1) deny('private-queue-identity');
  const previous = found[0];
  const auth = await slackRead('auth.test', {}, {token, request});
  const messages = [];
  let cursor = '';
  for (let page = 0; page < 5; page++) {
    const result = await slackRead('conversations.replies', {channel, ts: previous.slackThreadTs, limit: '100', ...(cursor ? {cursor} : {})}, {token, request});
    if (!Array.isArray(result.messages)) deny('slack-thread');
    messages.push(...result.messages);
    const next = result.response_metadata?.next_cursor || '';
    if (!result.has_more && !next) {cursor = ''; break;}
    if (!next || next === cursor) deny('slack-thread-incomplete');
    cursor = next;
  }
  if (cursor) deny('slack-thread-incomplete');
  const message = messages.find(row => row.ts === newMessageTs);
  const images = [...(message?.blocks || []), ...(message?.attachments || []).flatMap(row => row.blocks || [])].filter(row => row.type === 'image');
  const imageURL = images.length === 1 && approvedDealPhotoURL(images[0].image_url, dealId);
  if (!imageURL) deny('image-card');
  const bound = readBoundPhotoSnapshot({...previous, photoUrl: imageURL}, {root});
  const cache = JSON.parse(fs.readFileSync(path.join(root, 'reviews/generated-deal-images.json'), 'utf8'));
  const plan = planCommunityPhotoRecovery({previous, newMessageTs, auth, messages, cache, review: bound.review, bytes: bound.bytes, now});
  if (expectedProof && (!/^[a-f0-9]{64}$/.test(expectedProof) || expectedProof !== plan.proof.digest)) {
    // The caller supplies only the expected digest, not its prior components.
    // Emit current hashes for comparison with that saved proof, never content.
    deny('proof-changed', {expectedDigest: /^[a-f0-9]{64}$/.test(expectedProof) ? expectedProof : 'invalid',
      actualDigest: plan.proof.digest, componentHashes: Object.fromEntries([
        'queueFingerprint', 'messageHash', 'oldMessageHash', 'photoSha256', 'generationKey',
        'generatedInputHash', 'photoReviewHash', 'botIdentityHash',
      ].map(key => [key, plan.proof[key]]))});
  }
  const latest = await readCurrent(dealId, {root, request});
  if (communityPhotoQueueFingerprint(latest) !== plan.proof.queueFingerprint) deny('queue-changed');
  // Also reject local mutation after hydration/verification. The remote helper
  // repeats its complete-row read immediately before the single targeted write.
  const local = JSON.parse(fs.readFileSync(queuePath, 'utf8')).deals.filter(row => row.id === dealId);
  if (local.length !== 1 || communityPhotoQueueFingerprint(local[0]) !== plan.proof.queueFingerprint) deny('local-queue-changed');
  if (apply) await persist(previous, plan.next, {root, request, expectedFingerprint: plan.proof.queueFingerprint});
  return {...plan.proof, mode: apply ? 'apply' : 'dry-run', applied: Boolean(apply)};
}

async function main() {
  const applyFlag = process.env.RECOVERY_APPLY || 'false';
  if (!['true', 'false'].includes(applyFlag)) deny('apply-flag');
  const proofPath = process.env.RECOVERY_PROOF_PATH;
  const resolved = proofPath ? path.resolve(ROOT, proofPath) : '';
  if (resolved && !resolved.startsWith(path.join(ROOT, 'output') + path.sep)) deny('proof-output-path');
  const proof = await recoverCommunityPhotoReceipt({dealId: process.env.RECOVERY_DEAL_ID,
    newMessageTs: process.env.RECOVERY_MESSAGE_TS, channel: process.env.SLACK_CHANNEL_ID,
    token: process.env.SLACK_BOT_TOKEN, apply: applyFlag === 'true', expectedProof: process.env.RECOVERY_EXPECTED_PROOF || ''});
  const serialized = JSON.stringify(proof, null, 2) + '\n';
  if (resolved) {
    fs.mkdirSync(path.dirname(resolved), {recursive: true, mode: 0o700});
    fs.writeFileSync(resolved, serialized, {mode: 0o600});
  }
  console.log(serialized.trim());
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(error => {
  // Avoid raw API responses, paths, captions, secrets or reviewer identifiers.
  console.error(error?.message?.startsWith('community-photo-recovery:') ? error.message : 'community-photo-recovery:verification-or-persistence-failed');
  if (error?.diagnostic) console.error(JSON.stringify({diagnostic: error.diagnostic}));
  process.exitCode = 1;
});
