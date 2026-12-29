import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {prepareDealImagePreview, createDealImagePreviewCheck, dealImagePreviewBlock} from '../scraper/deal-image-pilot.js';
import {refreshPendingDealPhoto} from './refresh-pending-deal-photo.mjs';

const timestamp = value => typeof value === 'string' && /^\d{10}\.\d{6}$/.test(value);
const tombstone = 'Bildvorschau nach Bearbeitung erneuert. Bitte die neue Deal-Nachricht in diesem Thread prüfen und dort ✅ setzen.';
const plainText = value => String(value || '').replaceAll('&amp;', '&').replaceAll('&lt;', '<').replaceAll('&gt;', '>')
  .replaceAll(':white_check_mark:', '✅').replace(/\s+/g, ' ').trim();
const rejectedNames = new Set(['x', 'negative_squared_cross_mark', 'no_entry_sign', 'no_entry', 'thumbsdown', '-1']);
const images = message => [...(message.blocks || []), ...(message.attachments || []).flatMap(row => row.blocks || [])]
  .filter(row => row.type === 'image').map(row => row.image_url);
const hasId = (message, id) => new RegExp(`Deal-ID:\\s*${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=\\s|$)`).test(message.text || '');
const hash = value => createHash('sha256').update(value).digest('hex');
const messageId = (oldTs, subjectHash) => {
  const digest = hash(`${oldTs}:${subjectHash}`);
  return `${digest.slice(0,8)}-${digest.slice(8,12)}-5${digest.slice(13,16)}-a${digest.slice(17,20)}-${digest.slice(20,32)}`;
};

function isTombstone(message) {
  if (plainText(message.text) !== tombstone || images(message).length || (message.attachments || []).length) return false;
  const blocks = message.blocks || [];
  if (!blocks.length) return true;
  // Slack regenerates rich_text blocks for a plain-text chat.update. Accept
  // only our notice and its checkmark, never residual offer/actions content.
  const fragments = [];
  for (const block of blocks) {
    if (block.type !== 'rich_text' || !Array.isArray(block.elements)) return false;
    for (const section of block.elements) {
      if (section.type !== 'rich_text_section' || !Array.isArray(section.elements)) return false;
      for (const element of section.elements) {
        if (element.type === 'text' && typeof element.text === 'string') fragments.push(element.text);
        else if (element.type === 'emoji' && element.name === 'white_check_mark') fragments.push('✅');
        else return false;
      }
    }
  }
  return plainText(fragments.join('')) === tombstone;
}

export function foodPhotoTargets(input) {
  const targets = typeof input === 'string' ? JSON.parse(input) : input;
  if (!Array.isArray(targets) || targets.length < 1 || targets.length > 3) throw Error('Expected one to three exact photo targets');
  const seen = new Set();
  for (const row of targets) {
    if (!row || Object.keys(row).sort().join(',') !== 'dealId,expectedSlackTs,expectedThreadTs'
      || typeof row.dealId !== 'string' || !/^[\w.-]{1,200}$/.test(row.dealId)
      || seen.has(row.dealId) || !timestamp(row.expectedSlackTs) || !timestamp(row.expectedThreadTs)) throw Error('Invalid or duplicate photo target');
    seen.add(row.dealId);
  }
  return targets;
}

function assertPending(deal, live, target) {
  if (!deal || live.some(row => row.id === target.dealId) || deal.approvedDealImage?.status === 'locked'
    || deal.publishedAt || deal.rejectedAt || deal.pipelineLifecycle?.publishedAt || deal.pipelineLifecycle?.stage === 'published'
    || deal.pipelineLifecycle?.stage === 'manually-rejected' || deal.pipelineLifecycle?.manualDecision === 'rejected'
    || deal.manualDecision === 'rejected' || deal.imageApprovalRequired !== true
    || deal.slackThreadTs !== target.expectedThreadTs) throw Error('Target is not an unpublished, unrejected photo review');
  const replaced = deal.pendingDealImage?.supersedesSlackMessageTs === target.expectedSlackTs;
  if (deal.slackTs !== target.expectedSlackTs && !replaced) throw Error('Pending Slack identity changed; reload targets');
  if (deal.pendingDealImage?.slackMessageTs !== deal.slackTs) throw Error('Pending photo receipt does not match its Slack card');
  return replaced;
}

function previewInput(deal) {
  const next = {...deal};
  for (const key of ['slackTs', 'pendingDealImage', 'approvedDealImage', 'approvedAt', 'approvalBlock', 'photoUrl',
    'imageApprovalContextHash', 'generatedDealImage', 'imagePreparationState', 'manualDecision', 'manualDecisionAt',
    'manualDecisionUser', 'communityApprovalIssue', 'communityDateReview']) delete next[key];
  if (next.pipelineLifecycle) next.pipelineLifecycle = {...next.pipelineLifecycle, stage:'slack-sent', manualDecision:'',
    manualDecisionAt:'', manualDecisionUser:'', publishedAt:''};
  return next;
}

function offerFacts(deal) {
  const copy = {...deal};
  for (const key of ['slackTs', 'slackFormEditTs', 'pendingDealImage', 'approvedDealImage', 'approvedAt', 'approvalBlock',
    'photoUrl', 'imageApprovalContextHash', 'generatedDealImage', 'imagePreparationState', 'manualDecision',
    'manualDecisionAt', 'manualDecisionUser', 'communityApprovalIssue', 'communityDateReview', 'pipelineLifecycle', 'discoveredAt']) delete copy[key];
  return JSON.stringify(copy);
}

// Only this wrapper may replace these explicitly selected pending photo cards.
// The old-card tombstone is a durable attempt marker: if a prior attempt is
// ambiguous and no exact replacement can be read back, a retry never posts blind.
export async function refreshPendingFoodPhotos({document, liveDeals, targets, apply = false, root = process.cwd(),
  now = new Date(), request = fetch, token = process.env.SLACK_BOT_TOKEN, channel = process.env.SLACK_CHANNEL_ID,
  prepareImage = prepareDealImagePreview, persist = async () => {}, allowChangedSubjectSamePhoto = false}) {
  targets = foodPhotoTargets(targets);
  if (!token || !channel || !Array.isArray(document?.deals) || !Array.isArray(liveDeals)) throw Error('Missing photo review context');
  for (const target of targets) {
    if (document.deals.filter(row => row.id === target.dealId).length !== 1) throw Error('Target queue identity is not unique');
    assertPending(document.deals.find(row => row.id === target.dealId), liveDeals, target);
  }
  const slack = async (method, query) => {
    const r = await request(`https://slack.com/api/${method}?${new URLSearchParams(query || {})}`, {method:'GET', redirect:'error',
      signal:AbortSignal.timeout(10000), headers:{Authorization:`Bearer ${token}`}});
    const body = await r.json();
    if (!r.ok || body?.ok !== true) throw Error('Slack readback unavailable; no photo mutation');
    return body;
  };
  const identity = await slack('auth.test');
  if (!identity.bot_id || !identity.user_id) throw Error('Authenticated Slack bot identity required');
  const own = message => message.user === identity.user_id && (!message.bot_id || message.bot_id === identity.bot_id);
  const thread = async target => {
    let cursor = ''; const messages = [];
    for (let n = 0; n < 4; n++) {
      const body = await slack('conversations.replies', {channel, ts:target.expectedThreadTs, limit:'100', include_all_metadata:'true', ...(cursor ? {cursor} : {})});
      if (!Array.isArray(body.messages)) throw Error('Slack thread incomplete; no photo mutation');
      messages.push(...body.messages);
      cursor = body.response_metadata?.next_cursor || '';
      if (!cursor && !body.has_more) return messages;
      if (!cursor) break;
    }
    throw Error('Slack thread pagination incomplete; no photo mutation');
  };
  const reject = message => {
    if (message?.reactions?.some(row => rejectedNames.has(row.name) && row.count > 0)) throw Error('Target has a rejection reaction; no photo mutation');
  };
  const results = [];
  for (const target of targets) {
    const index = document.deals.findIndex(row => row.id === target.dealId), deal = document.deals[index];
    const alreadyReplaced = assertPending(deal, liveDeals, target);
    const staged = await prepareImage(previewInput(deal), {root, now, enabled:true, checkPreview:createDealImagePreviewCheck({request})});
    const image = staged.pendingDealImage;
    if (!image || image.sourceKind !== 'owned-catalog' || !dealImagePreviewBlock(staged, {enabled:true, now})
      || !/^[a-f0-9]{64}$/.test(image.sha256 || '') || !image.previewURL?.endsWith(`-${image.sha256}.jpg`)) throw Error('New public catalogue photograph is not verified');
    const clientId = messageId(target.expectedSlackTs, image.subjectHash || image.sha256);
    const replacement = messages => {
      const candidates = messages.filter(message => message.client_msg_id === clientId);
      if (candidates.length > 1 || candidates.some(message => !own(message) || !timestamp(message.ts)
        || !hasId(message, deal.id) || images(message).length !== 1 || images(message)[0] !== image.previewURL)) throw Error('Replacement receipt is ambiguous or mismatched');
      if (candidates[0]) reject(candidates[0]);
      return candidates[0] || null;
    };
    const original = messages => {
      const found = messages.find(message => message.ts === target.expectedSlackTs);
      if (!found || !own(found)) throw Error('Original bot card is missing or belongs to another author');
      reject(found);
      const intact = hasId(found, deal.id) && images(found).length === 1 && images(found)[0] === deal.pendingDealImage.previewURL;
      const superseded = isTombstone(found);
      if (!intact && !superseded && !alreadyReplaced) throw Error('Original card content changed; no photo mutation');
      return {found, intact, superseded};
    };
    let messages = await thread(target);
    if (alreadyReplaced) {
      if (deal.pendingDealImage.sha256 !== image.sha256 || !dealImagePreviewBlock(deal, {enabled:true, now})) throw Error('Already replaced draft changed; no photo mutation');
      const found = replacement(messages);
      if (!found || found.ts !== deal.slackTs) throw Error('Saved replacement receipt cannot be confirmed');
      results.push({dealId:deal.id, status:'already-refreshed', slackTs:found.ts, assetKey:image.key, sha256:image.sha256});
      continue;
    }
    const prior = original(messages), existing = replacement(messages);
    const samePhotoNewSubject = image.subjectHash !== deal.pendingDealImage.subjectHash
      && ['key', 'sha256', 'previewURL', 'sourceKind', 'catalogVersion', 'selectionVersion'].every(key => image[key] === deal.pendingDealImage[key]);
    // An ordinary edit may have already sent a replacement for a new subject
    // using the same artwork. Only reconcile its exact receipt. A missing
    // readback never permits another Slack write or reusing an old approval.
    const receiptOnly = image.sha256 === deal.pendingDealImage.sha256 && !allowChangedSubjectSamePhoto;
    const matchesEdit = (old, found) => old.superseded && samePhotoNewSubject && deal.editedInSlack===true
      && deal.pipelineLifecycle?.stage==='slack-sent' && !deal.pipelineLifecycle.manualDecision
      && !deal.approvedAt && !deal.manualDecision && !deal.approvalBlock
      && found && !found.edited && found.thread_ts===target.expectedThreadTs
      && Number(target.expectedSlackTs)<Number(deal.slackFormEditTs)
      && Number(deal.slackFormEditTs)<Number(found.ts)
      && plainText(found.text).includes(plainText(deal.title))
      && plainText(found.text).includes('Bitte Foto und Angebot prüfen');
    if (image.sha256 === deal.pendingDealImage.sha256 && !(samePhotoNewSubject && allowChangedSubjectSamePhoto===true)
      && !(receiptOnly && matchesEdit(prior,existing))) throw Error('No better photo was selected; no repost');
    if (prior.superseded && !existing) throw Error('Previous delivery is ambiguous; no blind repost');
    if (!apply) {
      results.push({dealId:deal.id, status:existing ? 'reconcilable' : 'ready', oldSlackTs:deal.slackTs,
        assetKey:image.key, sha256:image.sha256, previewURL:image.previewURL});
      continue;
    }
    let updateConfirmed = false, refusal = '';
    const guardedRequest = async (url, init) => {
      if (!String(url).startsWith('https://slack.com/api/')) return request(url, init);
      const method = new URL(url).pathname.split('/').at(-1), body = JSON.parse(init.body || '{}');
      try {
        if (body.channel !== channel) throw Error('Wrong Slack channel');
        messages = await thread(target);
        const old = original(messages), found = replacement(messages);
        if (receiptOnly && (!matchesEdit(old,found) || found.ts!==existing.ts))
          throw Error('Changed edited receipt; no Slack writes');
        if (method === 'chat.update') {
          if (body.ts !== target.expectedSlackTs || body.text !== tombstone) throw Error('Unexpected original-card edit');
          if (found) return Response.json({ok:true});
          if (!old.intact) throw Error('Previous delivery is ambiguous; no blind repost');
          const r = await request(url, init), result = await r.json();
          updateConfirmed = r.ok && result.ok === true;
          return Response.json(result, {status:r.status});
        }
        if (method !== 'chat.postMessage' || body.client_msg_id !== clientId || body.thread_ts !== target.expectedThreadTs
          || !hasId(body, deal.id) || images(body).length !== 1 || images(body)[0] !== image.previewURL) throw Error('Unexpected replacement card');
        if (found) return Response.json({ok:true, ts:found.ts});
        if (!updateConfirmed || !old.superseded) throw Error('Previous delivery is ambiguous; no blind repost');
        try { await request(url, init); } catch {}
        // Even a positive send ACK is insufficient: bind the actual own-bot card.
        const confirmed = replacement(await thread(target));
        if (!confirmed) throw Error('Replacement delivery unconfirmed; retry may only reconcile');
        return Response.json({ok:true, ts:confirmed.ts});
      } catch (error) { refusal = error.message; throw error; }
    };
    const refreshed = await refreshPendingDealPhoto(deal, {root, now, enabled:true, request:guardedRequest, token, channel,
      prepareImage:async () => staged});
    if (refreshed.status !== 'refreshed') throw Error(refusal || `Photo replacement failed: ${refreshed.reason || refreshed.status}`);
    if (offerFacts(refreshed.deal) !== offerFacts(deal)) throw Error('Photo refresh unexpectedly changed offer facts');
    document.deals[index] = refreshed.deal;
    await persist(document);
    results.push({dealId:deal.id, status:'refreshed', oldSlackTs:deal.slackTs, slackTs:refreshed.deal.slackTs,
      assetKey:image.key, sha256:image.sha256, previewURL:image.previewURL});
  }
  return results;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.env.FREEFINDER_GENERATED_DEAL_PHOTOS !== '0' || process.env.OPENAI_API_KEY) throw Error('Photo-only mode requires generation disabled and an empty model key');
  const file = 'docs/deals-pending-all.json', bytes = fs.readFileSync(file), document = JSON.parse(bytes);
  let expected = hash(bytes);
  const persist = async value => {
    if (hash(fs.readFileSync(file)) !== expected) throw Error('Pending queue changed concurrently; receipt not overwritten');
    const next = `${JSON.stringify(value, null, 2)}\n`, tmp = `${file}.photo-${process.pid}.tmp`;
    fs.writeFileSync(tmp, next, {mode:0o600}); fs.renameSync(tmp, file); expected = hash(next);
  };
  const feed = JSON.parse(fs.readFileSync('docs/deals.json', 'utf8'));
  const results = await refreshPendingFoodPhotos({document, liveDeals:Array.isArray(feed) ? feed : feed.deals,
    targets:process.env.FOOD_PHOTO_TARGETS, apply:process.env.FOOD_PHOTO_APPLY === 'true', persist});
  const proof = process.env.FOOD_PHOTO_PROOF || 'output/pending-food-photo-refresh.json';
  fs.mkdirSync(path.dirname(proof), {recursive:true});
  fs.writeFileSync(proof, JSON.stringify({checkedAt:new Date().toISOString(), results}, null, 2));
  console.log(JSON.stringify(results));
}
