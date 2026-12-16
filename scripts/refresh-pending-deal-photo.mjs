import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {createDealImagePreviewCheck,prepareDealImagePreview,dealImagePreviewBlock} from '../scraper/deal-image-pilot.js';
import {advanceDealLifecycle} from '../scraper/deal-lifecycle.js';
import {isCommunitySubmission} from '../scraper/community-identity-utils.js';
import {generatedPhotoInputHash} from './deal-photo-contract.mjs';
import {requiresUnlabelledPhotoReview,isLabelledPendingDealImage} from '../scraper/deal-image-review-policy.js';

function refreshedDraft(deal) {
  const next = {...deal};
  for (const field of ['slackTs','pendingDealImage','approvedDealImage','approvedAt','approvalBlock','photoUrl','imageApprovalContextHash','generatedDealImage','imagePreparationState',
    'manualDecision','manualDecisionAt','manualDecisionUser','communityApprovalIssue','communityDateReview']) delete next[field];
  if (next.pipelineLifecycle) {
    next.pipelineLifecycle = {...next.pipelineLifecycle,stage:'slack-sent',manualDecision:'',manualDecisionAt:'',
      manualDecisionUser:'',publishedAt:''};
  }
  return next;
}

function messageIdentity(previousTs, subjectHash) {
  const digest = createHash('sha256').update(`${previousTs}:${subjectHash}`).digest('hex');
  return `${digest.slice(0,8)}-${digest.slice(8,12)}-5${digest.slice(13,16)}-a${digest.slice(17,20)}-${digest.slice(20,32)}`;
}

async function reconcileCommunityPhoto(deal, transition, {request, token, channel}) {
  const get = async (method, query = {}) => {
    const response = await request(`https://slack.com/api/${method}?${new URLSearchParams(query)}`, {method: 'GET', redirect: 'error',
      signal: AbortSignal.timeout(10000), headers: {Authorization: `Bearer ${token}`}});
    const body = await response.json();
    if (!response.ok || body?.ok !== true) throw Error('Community photo reconciliation unavailable; no repost');
    return body;
  };
  const identity = await get('auth.test');
  if (!identity.bot_id && !identity.user_id) throw Error('Community photo bot identity unavailable');
  let cursor = '';
  for (let page = 0; page < 4; page++) {
    const thread = await get('conversations.replies', {channel, ts: deal.slackThreadTs, limit: '100', include_all_metadata: 'true', ...(cursor ? {cursor} : {})});
    if (!Array.isArray(thread.messages)) throw Error('Community photo thread unavailable');
    const found = thread.messages.find(message => {
      const own = identity.user_id && message.user === identity.user_id || identity.bot_id && message.bot_id === identity.bot_id;
      const images = [...(message.blocks || []), ...(message.attachments || []).flatMap(item => item.blocks || [])];
      const meta = message.metadata;
      return own && !(identity.bot_id && message.bot_id && identity.bot_id !== message.bot_id)
        && message.client_msg_id === transition.clientMessageId && /^\d{10}\.\d{6}$/.test(message.ts || '')
        && message.text?.includes(`Deal-ID: ${deal.id}`)
        && images.some(block => block.type === 'image' && block.image_url === transition.stagedDeal.pendingDealImage.previewURL)
        && meta?.event_type === 'freefinder_community_photo'
        && meta.event_payload?.dealId === deal.id && meta.event_payload?.previousSlackTs === transition.previousSlackTs
        && meta.event_payload?.imageSha256 === transition.stagedDeal.pendingDealImage.sha256;
    });
    if (found) return found;
    cursor = thread.response_metadata?.next_cursor || '';
    if (!cursor && !thread.has_more) return null;
    if (!cursor) break;
  }
  throw Error('Community photo thread incomplete; no repost');
}

export async function refreshPendingDealPhoto(deal,{
  root=process.cwd(),now=new Date(),enabled=true,request=fetch,
  token=process.env.SLACK_BOT_TOKEN,channel=process.env.SLACK_CHANNEL_ID,prepareImage=prepareDealImagePreview,privateState,beforeSlackWrite,readThread,
}={}) {
  const result = {deal,status:'unchanged'};
  // A background catalogue update must never erase the checked text card.
  // The approval reader will re-read the human reaction and check the asset.
  // Edited offers, private transitions and actual photo replacements keep
  // their existing review path.
  if (deal?.imageApprovalRequired && deal.imagePreparationState==='product-image-missing'
    && !deal.pendingDealImage && !deal.photoUrl && !deal.generatedDealImage && !deal.approvedDealImage
    && !deal.communityPhotoRefresh && !isCommunitySubmission(deal)
    && !deal.slackFormEditTs && !deal.editedInSlack && !deal.slackEditedAt && !deal.lastSlackEditTs
    && !deal.liveEditedAt && !deal.slackEditedFields?.length && !deal.liveEditedFields?.length
    && deal.pipelineLifecycle?.manualDecision==='approved' && deal.pipelineLifecycle?.manualDecisionUser
    && deal.approvalBlock?.reasons?.length===1
    && deal.approvalBlock.reasons[0]==='Bildfreigabe ausstehend: Ein passendes Produktfoto fehlt.') return result;
  if (!enabled || !deal?.imageApprovalRequired || !deal.slackTs
    || deal.approvedDealImage?.status === 'locked' || deal.pipelineLifecycle?.publishedAt
    || !requiresUnlabelledPhotoReview(deal) && !deal.communityPhotoRefresh
      && dealImagePreviewBlock({...deal,imageApprovalContextHash:undefined},{enabled:true,now}) && deal.pendingDealImage.slackMessageTs === deal.slackTs) return result;
  const unavailable = reason => ({deal,status:'unavailable',reason});
  if (!token || !channel || !deal.slackThreadTs) return unavailable('slack-context-unavailable');
  const checkpoint = isCommunitySubmission(deal) && (privateState || process.env.COMMUNITY_QUEUE_PATH)
    ? {root, now, ...privateState} : null;
  const persistence = checkpoint ? await import('./community-private-state.mjs') : null;
  let saved = checkpoint ? await persistence.readCommunityPhotoQueueDeal(deal.id, checkpoint) : deal;
  if (checkpoint && (saved.slackTs !== deal.slackTs || saved.slackThreadTs !== deal.slackThreadTs
    || Number(saved.slackFormEditTs || 0) > Number(deal.slackFormEditTs || 0)
    || generatedPhotoInputHash(saved) !== generatedPhotoInputHash(deal))) {
    throw Error('Community photo review input changed; reload before sending');
  }
  const existingTransition = checkpoint && saved.communityPhotoRefresh;
  if (existingTransition && (existingTransition.version !== 1 || existingTransition.status !== 'prepared'
    || existingTransition.previousSlackTs !== deal.slackTs
    || generatedPhotoInputHash(existingTransition.stagedDeal) !== generatedPhotoInputHash(deal))) {
    throw Error('Community prepared photo no longer matches the current review');
  }
  const staged = existingTransition?.stagedDeal || await prepareImage(refreshedDraft(deal),{root,now,enabled:true,
    checkPreview:createDealImagePreviewCheck({request})});
  const image = dealImagePreviewBlock(staged,{enabled:true,now});
  if (process.env.FREEFINDER_GENERATED_DEAL_PHOTOS === '0' && isLabelledPendingDealImage(staged.pendingDealImage)) {
    return unavailable('unlabelled-preview-unavailable');
  }
  if (!image) {
    if (staged.imagePreparationState) return {deal:{...deal,imagePreparationState:staged.imagePreparationState},
      status:'deferred',reason:staged.imagePreparationState};
    return unavailable('preview-unavailable');
  }
  const {buildPendingDealMessage,pendingSlackPayload} = await import('../scraper/slack-notify.js');
  const text = `${buildPendingDealMessage(staged,deal.order || 1)}\nBitte Foto und Angebot prüfen und diese neue Nachricht mit ✅ freigeben.`.toWellFormed();
  const {channel:_channel,...card} = pendingSlackPayload(text,deal.slackThreadTs,staged);
  const blocks = card.attachments?.[0]?.blocks || card.blocks || (card.blocks = (text.match(/[\s\S]{1,2900}/gu) || [])
    .map(part => ({type:'section',text:{type:'mrkdwn',text:part}})));
  if (!blocks.some(block => block.type === 'image')) blocks.push(image);
  const slack = async (method,payload) => {
    beforeSlackWrite?.();
    try {
      const response = await request(`https://slack.com/api/${method}`,{method:'POST',redirect:'error',
        signal:AbortSignal.timeout(10_000),headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},
        body:JSON.stringify({channel,...payload})});
      const data = await response.json();
      return response.ok && data.ok ? data : null;
    } catch {return null;}
  };
  // Existing reactions never approve a replacement. Community preparation is
  // stored separately before posting, then reconciled on any ambiguous retry.
  const clientMessageId = existingTransition?.clientMessageId || messageIdentity(deal.slackTs,staged.pendingDealImage.subjectHash
    || staged.pendingDealImage.generatedDealImage?.inputHash || staged.pendingDealImage.sha256);
  if (checkpoint && !existingTransition) saved = await persistence.prepareCommunityPhotoReceipt(saved, staged, clientMessageId, checkpoint);
  const supersede = () => slack('chat.update',{ts:deal.slackTs,blocks:[],attachments:[],
    text:'Bildvorschau nach Bearbeitung erneuert. Bitte die neue Deal-Nachricht in diesem Thread prüfen und dort ✅ setzen.',
    unfurl_links:false,unfurl_media:false});
  // Ordinary queue behavior is unchanged. For private receipts the new card is
  // first checkpointed, so even a failed old-card update cannot orphan it.
  let reconciled=existingTransition ? await reconcileCommunityPhoto(deal,existingTransition,{request,token,channel}) : null;
  if (!checkpoint && [8,9,10].includes(staged.pendingDealImage.selectionVersion)) {
    // Relink an already delivered preview after the writer rejected the
    // local commit. The ordinary reader already loaded this thread.
    const marker='ff_photo_'+clientMessageId+'_'+staged.pendingDealImage.sha256;
    const block=blocks.find(b=>b.type==='image' && b.image_url===image.image_url);
    if (!block) return unavailable('photo-block-missing');
    block.block_id=marker;
    if (readThread) {
      const {messages,botUserId}=readThread;
      const original=messages.find(m=>m.ts===deal.slackTs);
      if (!botUserId || !original || original.user!==botUserId) return unavailable('photo-thread-unconfirmed');
      const replies=messages.filter(m=>m.thread_ts===deal.slackThreadTs && m.user===botUserId
        && Number(m.ts)>Number(deal.slackTs) && Array.isArray(m.blocks)
        && m.blocks.some(b=>b.block_id===marker && b.type==='image' && b.image_url===image.image_url));
      if (replies.length>1 || replies.some(m=>m.edited || !m.text?.includes('Bitte Foto und Angebot prüfen')))
        return unavailable('photo-thread-ambiguous');
      reconciled=replies[0] || null;
      // An updated original without a verifiable replacement can indicate
      // incomplete history or a lost response. Never send a second copy.
      if (!reconciled && original.text?.startsWith('Bildvorschau nach Bearbeitung erneuert.'))
        return unavailable('photo-thread-ambiguous');
    }
  }
  if (!checkpoint && !reconciled && !await supersede()) return unavailable('slack-update-failed');
  const posted = reconciled || await slack('chat.postMessage',{...card,client_msg_id:clientMessageId,
    ...(checkpoint ? {metadata:{event_type:'freefinder_community_photo',event_payload:{dealId:deal.id,
      previousSlackTs:deal.slackTs,imageSha256:staged.pendingDealImage.sha256}}} : {}),
    unfurl_links:false,unfurl_media:false});
  if (!posted || typeof posted.ts !== 'string' || !/^\d+\.\d+$/.test(posted.ts)) {
    if (checkpoint) throw Error('Community photo send unconfirmed; prepared identity retained for reconciliation');
    return unavailable('slack-post-failed');
  }
  let next = advanceDealLifecycle({...staged,slackTs:posted.ts,
    // Prevent earlier edit commands from being replayed onto this new card.
    slackFormEditTs:posted.ts,
    pendingDealImage:{...staged.pendingDealImage,slackMessageTs:posted.ts,sentAt:now.toISOString(),
      supersedesSlackMessageTs:deal.slackTs},
  },'slack-sent',{at:now});
  if (checkpoint) {
    next = await persistence.persistCommunityPhotoReceipt(saved, next, checkpoint);
    // This is cosmetic once the exact new receipt is durable. A retry of the
    // old checkmark cannot find an approvable old card in the private queue.
    await supersede();
  }
  return {deal:next,status:'refreshed',previousSlackTs:deal.slackTs};
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = 'docs/deals-pending-all.json';
  const edit = JSON.parse(process.env.PENDING_DEAL_EDIT_PAYLOAD || '{}');
  const document = JSON.parse(fs.readFileSync(file,'utf8'));
  const index = document.deals.findIndex(deal => deal.id === edit.dealId);
  if (index < 0) throw Error('Edited draft is no longer pending');
  const refreshed = await refreshPendingDealPhoto(document.deals[index]);
  if (refreshed.status === 'unavailable') throw Error(`Edited photo preview is pending (${refreshed.reason})`);
  if (['refreshed','deferred'].includes(refreshed.status)) {
    document.deals[index] = refreshed.deal;
    fs.writeFileSync(file,JSON.stringify(document,null,2)+'\n');
  }
  console.log(`Edited photo preview ${refreshed.status}`);
}
