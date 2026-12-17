import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { compactApprovedPickupTitle } from '../scraper/pre-publication-title.js';
import { dealImagePreviewBlock, prepareDealImagePreview } from '../scraper/deal-image-pilot.js';
import { preparePublishedApprovedDeals, validateApprovalCandidates } from '../scraper/slack-approve.js';
import { applyLiveDealEditsToBundle, loadLiveDealEditStore } from './live-deal-edits-lib.mjs';
import { stampDealsFeedBundle } from './deals-feed-contract.mjs';
import { validateOriginalDealPhotos } from './validate-original-deal-photos.mjs';

const now = new Date('2026-12-17T18:42Z');
const caption = 'Nimm groß, zahl klein: jede Pizza in 33 cm zum Preis der 26er. Gilt nur bei Abholung — bitte vorbestellen. Von 7.Dezember bis 29. Jänner, Montag bis Donnerstag. Liechtensteinstraße 8, 1090 Wien #pizzawien';
const title = 'Pizza-Aktion – 33 cm zum Preis von 26 cm (Mo–Do) – nur bei Abholung';
const shortened = 'Pizza-Aktion – 33 cm zum Preis von 26 cm, Mo–Do nur Abholung';
const posted = '2026-12-15T17:22:20.000Z';
const username = 'da_luigi_wienn';
const mediaId = '17971980297233407';
const merchant = {
  id:'meta-ig-' + mediaId, url:'https://www.instagram.com/p/Dg-je5Wg8zB/',
  ownerUsername:username, merchantUsername:username, brand:'Daluigi',
  title, description:caption, caption, metaGraphCaption:caption, metaGraphVerified:true,
  metaGraphVerifiedAt:'2026-12-17T18:17:19.614Z', metaGraphAccepted:true, metaGraphMediaId:mediaId,
  evidence:{username,mediaId,sourceType:'account',sourceName:'@'+username},
  category:'essen', type:'rabatt', source:'Instagram', originSource:'Meta Instagram Business Discovery',
  sourcePublishedAt:posted, pubDate:posted, sourcePublishedAtSource:'instagram-graph-timestamp',
  pubDateSource:'instagram-graph-timestamp', location:'Liechtensteinstraße 8, 1090 Wien', city:'Wien',
  postalCode:'1090', distance:'Wien', viennaVerified:true, expiryKind:'end',
  expires:'2027-01-29', validUntil:'2027-01-29', promotionEvidence:'Pizza in 33 cm zum Preis der 26er',
  sourceAccountType:'merchant',
};
const staged = await prepareDealImagePreview(merchant, {root:process.cwd(), enabled:true,
  now:new Date('2026-12-17T16:47:24.375Z'),checkPreview:async()=>true,catalogVersion:2,selectionVersion:4});
const slackTs = '1797526058.100001';
const draft = { ...staged, slackTs, slackThreadTs:'1797526058.100000', imageApprovalRequired:true,
  pendingDealImage:{...staged.pendingDealImage,slackMessageTs:slackTs,sentAt:'2026-12-17T16:47:38.343Z'},
  pipelineLifecycle:{stage:'manually-approved',manualDecision:'approved',manualDecisionUser:'fixture',
    manualDecisionAt:'2026-12-17T18:28:33.000Z'} };
const compact = (d, existingIds=new Set()) => compactApprovedPickupTitle(d,{now,existingIds,preview:dealImagePreviewBlock});

test('Confirmed pickup size deal preserves every term and the delivered preview', () => {
  const d = compact(draft);
  assert.equal(d.pendingDealImage.key,'pizza-alternative');
  assert.equal(d.title, shortened);
  assert.equal(d.prePublicationTitleEdit.originalTitle,title);
  assert.deepEqual({...d, title:d.prePublicationTitleEdit.originalTitle, prePublicationTitleEdit:undefined},
    {...draft,prePublicationTitleEdit:undefined});
  assert.equal(compact(d),d);
});

test('Leave unproven, edited, expired, changed or previously published cards untouched', () => {
  for (const patch of [
    {editedInSlack:true},{slackEditedFields:['description']},{liveEditedFields:['title']},{submissionId:'example'},
    {metaGraphVerifiedAt:'2026-12-16T18:41:59Z'},{metaGraphVerifiedAt:'2026-12-17T18:42:01Z'},
    {metaGraphVerified:false},{metaGraphAccepted:false},{ownerUsername:'other'},{metaGraphMediaId:'42'},
    {metaGraphCaption:caption+' (neu)'},{title:title.replace('26','29')},{title:title.replace('Do','Fr')},
    {title:title.replace('Abholung','Lieferung')},{expires:'2026-12-10',validUntil:'2026-12-10'},
    {slackTs:'1797526058.100002'},{pendingDealImage:null},
    {pendingDealImage:{...draft.pendingDealImage,sha256:'0'.repeat(64)}},
    {pendingDealImage:{...draft.pendingDealImage,selectionVersion:10}},
    {pipelineLifecycle:{...draft.pipelineLifecycle,manualDecision:'rejected'}},
    {pipelineLifecycle:{...draft.pipelineLifecycle,manualDecisionAt:'2026-12-17T16:47:37Z'}},
  ]) {
    const d = {...draft,...patch};
    assert.equal(compact(d),d,JSON.stringify(patch));
  }
  assert.equal(compact(draft,new Set([draft.id])), draft);
});

test('Normal approval and feed keep the exact image and expiry without a second review', async t => {
  const root = mkdtempSync(join(tmpdir(),'approval-pickup-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  for (const name of ['deal-image-pilot/catalog-unlabelled.json','blog/photos/sources.json',
    'blog/photos/pizza-alternative.jpg','deal-image-pilot/'+basename(draft.pendingDealImage.previewURL)]) {
    const path = join('docs/assets',name);
    mkdirSync(join(root,dirname(path)),{recursive:true});
    copyFileSync(path,join(root,path));
  }
  const opts = { existingDeals:[], now, requireMap:false, approvalCachedReviewOnly:true,
    inspectDealUrlHealth:async url=>({status:200,checkedAt:now.toISOString(),finalUrl:url,
      contentHints:{title:draft.metaGraphCaption},dateHints:{}}) };
  const {results:[{decision,deal}]}=await validateApprovalCandidates([draft],opts);
  assert.equal(decision.allowed,true,JSON.stringify(decision.reasons));
  assert.equal(deal.title,shortened);
  const approved = {...deal,approvedAt:draft.pipelineLifecycle.manualDecisionAt,approvalBlock:undefined};
  const published=await preparePublishedApprovedDeals([approved],{root,enabled:true,now});
  assert.equal(published.length,1);
  const bundle = applyLiveDealEditsToBundle({deals:published},loadLiveDealEditStore(join(root,'docs/live-deal-edits.json'))).bundle;
  const stamped = stampDealsFeedBundle(bundle).deals;
  assert.equal(stamped[0].approvedDealImage.sha256,draft.pendingDealImage.sha256);
  assert.equal(stamped[0].validUntil,draft.validUntil);
  assert.equal(stamped[0].title,shortened);
  const result = await validateOriginalDealPhotos(stamped,{root});
  assert.equal(result.errors,0,JSON.stringify(result));
  const changed = {...approved,pendingDealImage:{...draft.pendingDealImage,sha256:'0'.repeat(64)}};
  assert.deepEqual(await preparePublishedApprovedDeals([changed],{root,enabled:true,now}),[]);
});
