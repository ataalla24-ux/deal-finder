import test from 'node:test';
import assert from 'node:assert/strict';
import {communityApprovalVersion,communityApprovalVersionMatches,prepareSingleCommunityCard} from '../scraper/community-single-approval.js';
import {redactPublishedCommunityDraft} from './community-public-boundary.mjs';

const str = {id:'community:str',submissionId:'str',originSource:'community-submission',brand:'Ströck',
  title:'Kleiner Kaffee um 1 €',description:'Erstanmeldung. Gutschein per Mail.',distance:'Wien',url:'https://stroeck.at/neuigkeiten/newsletter-abonnentinnen/'};
const lidl = {id:'community:lidl',submissionId:'lidl',originSource:'community-submission',brand:'Lidl',
  title:'Punsch plus Fahrt um 1,99 €',description:'0,25 l alkoholfrei plus Ringfahrt.',validUntil:'2026-12-13',validFrom:'2026-12-05',url:'https://www.lidl.at/c/weihnachtsbim/s10106348'};
const sha256 = 'a'.repeat(64);
const prepareImage = async row => ({...row,pendingDealImage:{sha256}});
const hasPreview = row => Boolean(row.pendingDealImage?.sha256);

test('preflight sends no approval card for an unverified Lidl offer or unverified photo', async () => {
  let n = 0;
  const blocked = await prepareSingleCommunityCard(lidl,{validate:async()=>({allowedDeals:[],results:[{decision:{reasons:['source cannot confirm amount']}}]}),
    prepareImage:async()=>++n,hasPreview});
  assert.equal(blocked.reason,'source cannot confirm amount');
  assert.equal(n,0);
  assert.equal((await prepareSingleCommunityCard(lidl,{validate:async()=>({allowedDeals:[lidl]}),prepareImage:async row=>row,hasPreview})).reason,'photo-preview-pending');
});

test('same Ströck review version survives retry metadata and conversion to identical locked bytes', async () => {
  const {deal} = await prepareSingleCommunityCard(str,{validate:async()=>({allowedDeals:[str]}),prepareImage,hasPreview});
  assert.ok(communityApprovalVersionMatches(deal));
  const {pendingDealImage,...copied} = deal;
  assert.ok(communityApprovalVersionMatches({...copied,approvedDealImage:{sha256},approvalBlock:{checkedAt:'later'}}));
  assert.equal(communityApprovalVersionMatches({...deal,title:'Gratis Kaffee'}),false);
  assert.equal(communityApprovalVersionMatches({...deal,distance:'andere Filiale'}),false);
  assert.equal(communityApprovalVersionMatches({...deal,validOn:'2026-12-04'}),false);
  assert.equal(communityApprovalVersionMatches({...deal,pendingDealImage:{sha256:'b'.repeat(64)}}),false);
  assert.equal(communityApprovalVersionMatches({...deal,redemption:{details:'Mindestkauf'}}),false);
  assert.equal(communityApprovalVersionMatches({...deal,communitySingleApproval:{version:''}}),false);
  assert.equal(redactPublishedCommunityDraft(deal).communitySingleApproval,undefined);
  assert.equal(communityApprovalVersion({...deal,id:'non-community',submissionId:'',originSource:''}),'');
});

test('actual Slack card contains owned image and one human approval locks the same bytes', async () => {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const {createHash} = await import('node:crypto');
  process.env.FREEFINDER_DEAL_IMAGE_PILOT = '1';
  process.env.FREEFINDER_GENERATED_DEAL_PHOTOS = '0';
  const {prepareDealImagePreview,dealImagePreviewBlock,markDealImagePreviewSent} = await import('../scraper/deal-image-pilot.js');
  const {pendingSlackPayload,buildPendingDealMessage} = await import('../scraper/slack-notify.js');
  const {preparePublishedApprovedDeals} = await import('../scraper/slack-approve.js');
  const {validateOriginalDealPhotos} = await import('./validate-original-deal-photos.mjs');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'ff-approval-card-'));
  const now = new Date();
  try {
    await fs.mkdir(path.join(dir,'docs/assets'),{recursive:true});
    for (const sub of ['deal-image-pilot','blog']) await fs.symlink(path.resolve('docs/assets',sub),path.join(dir,'docs/assets',sub));
    const input = {...str,category:'essen',type:'rabatt',submittedAt:now.toISOString(),description:'Kleiner Kaffee um 1 € bei der ersten Newsletter-Anmeldung.',validUntil:'2026-12-31',expires:'2026-12-31'};
    const {deal,reason} = await prepareSingleCommunityCard(input,{now,validate:async()=>({allowedDeals:[input]}),
      prepareImage:row=>prepareDealImagePreview(row,{now,root:dir,enabled:true,
        checkPreview:asset=>createHash('sha256').update(asset.bytes).digest('hex') === asset.sha256}),
      hasPreview:row=>Boolean(dealImagePreviewBlock(row,{now,enabled:true}))});
    assert.ok(deal,reason);
    const card = pendingSlackPayload(buildPendingDealMessage(deal,1),'1796313326.296929',deal);
    assert.match(card.text,/Freigabebereit/);
    const image = card.attachments[0].blocks.find(block=>block.type==='image');
    assert.equal(image.image_url,deal.pendingDealImage.previewURL);
    const slackTs = '1796313326.443749';
    markDealImagePreviewSent(deal,slackTs,now);
    assert.deepEqual(await preparePublishedApprovedDeals([{...deal,slackTs}],{root:dir,now,enabled:true}),[]);
    const approved = {...deal,slackTs,approvedAt:now.toISOString(),pipelineLifecycle:{manualDecision:'approved'}};
    const published = await preparePublishedApprovedDeals([approved],{root:dir,now,enabled:true});
    assert.equal(published.length,1);
    assert.ok(communityApprovalVersionMatches(published[0],deal.communitySingleApproval.version));
    assert.equal((await validateOriginalDealPhotos(published,{root:dir})).errors,0);
    assert.equal(published[0].communitySingleApproval,undefined);
  } finally {await fs.rm(dir,{recursive:true,force:true});}
});
