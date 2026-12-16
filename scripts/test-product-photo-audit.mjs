import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { auditProductPhotos } from './product-photo-audit.mjs';
import { ALL_DEAL_IMAGE_ASSETS } from '../scraper/deal-image-subject.js';
import { prepareDealImagePreview } from '../scraper/deal-image-pilot.js';
import { MISSING_PRODUCT_PHOTO } from '../scraper/approval-restored-source-retry.js';

const now=new Date('2026-12-16T19:00:00Z');
const card={
  id:'unsafe-id', title:'40 % auf ausgewählte Produkte', description:'unsafe-note', category:'essen',
  url:'https://example.test/unsafe-offer', slackTs:'123.4', slackThreadTs:'123.2',
  imagePreparationState:'product-image-missing',imageApprovalRequired:true,
  pipelineLifecycle:{manualDecision:'approved',slackSentAt:'2026-12-14T16:00:00Z',manualDecisionUser:'unsafe-user'},
  approvalBlock:{checkedAt:'2026-12-16T16:00:00Z',reasons:[MISSING_PRODUCT_PHOTO],
    noticeTs:'123.6',notifiedSignature:JSON.stringify([2,MISSING_PRODUCT_PHOTO])},
};
const run=(pending,live=[])=>auditProductPhotos({pending,live,now});

test('photo holds report the lower bound from real recovery rules and do not leak input fields',async()=>{
  const ready={...card,id:'ready',approvalBlock:{...card.approvalBlock,checkedAt:'2026-12-16T12:00:00Z'}};
  const held={...card,id:'bound',approvalBlock:{...card.approvalBlock,reasons:['Bildfreigabe ausstehend: unsafe detail']}};
  const hidden=[{...card,id:'community:sensitive'},{...card,id:'public-looking',originSource:'community-submission'},
    {...card,id:'merchant',isBusiness:true},{...card,id:'submitted',submissionId:'1234'}];
  const pending=[card,ready,held,...hidden];
  const copy=structuredClone(pending);
  const r=await run(pending);
  assert.deepEqual(pending,copy);
  assert.equal(r.holds.length,3);
  assert.equal(r.holds[0].task,'confirm-discounted-item');
  assert.equal(r.holds[0].cardHours,51);
  assert.equal(r.holds[0].hoursSinceCheck,3);
  assert.equal(r.holds[0].retryNotBefore,'2026-12-16T22:00:00.000Z');
  assert.equal(r.holds[1].retry,'eligible-for-rotation');
  assert.equal(r.holds[1].retryNotBefore,null);
  assert.equal(r.holds[2].task,'check-photo-binding');
  assert.equal(r.holds[2].retry,'ordinary-review-or-manual-check');
  assert.doesNotMatch(JSON.stringify(r),/unsafe|sensitive|example\.test|123\.|ausgewählte|community:/);
});
test('broad discounts, other blockers and expired offers do not become product recommendations',async()=>{
  const pending=['30 % auf die Bestellung','bis zu 50 %','50 % mit Lieferando+'].map((title,i)=>({...card,id:'offer'+i,title}));
  const product={...card,id:'old',title:'1 kg Meeräsche',validUntil:'2026-12-15'};
  const r=await run([...pending,product,{...product,id:'elsewhere',approvalBlock:{reasons:['nicht eindeutig in Wien']}},
    {...product,id:'rejected',pipelineLifecycle:{manualDecision:'rejected'}},{...product,id:'live'}],[{id:'live'}]);
  assert.deepEqual(r.holds.map(x=>x.task),['check-order-conditions','check-assortment','check-membership-terms','check-expiry']);
  assert.equal(r.queue.blockedElsewhereWithMissingImage,1);
  assert.equal(r.demand.length,0);
});
test('backlog prioritizes approved demand, counts each deal once and leaves unknown titles for review',async()=>{
  const melon={...card,title:'1 kg Meeräsche im Angebot'};
  const drink={...card,id:'juice',title:'Orangensaft 1+1',pipelineLifecycle:{},approvalBlock:undefined};
  const r=await run([melon,melon,drink,{...drink,id:'juice2'},{...card,id:'b',title:'Rabatt'}]);
  assert.deepEqual(r.demand.map(x=>[x.motif,x.distinctOffers,x.approvedHolds]),
    [['grey-mullet',1,1],['orange-juice',2,0]]);
  assert.equal(r.queue.missingBeforeDecision,2);
  assert.equal(r.holds.at(-1).task,'identify-product-or-variant');
});
test('unseen products can be prioritized without suggesting invented motifs or exposing free text',async()=>{
  const r=await run([{...card,title:'Unknown item 1'},{...card,id:'other',title:' UNKNOWN  item 1 '},
    {...card,id:'third',title:'Unknown item 2'}]);
  assert.deepEqual(r.needsIdentification.map(x=>x.positions),[[1,2],[3]]);
  assert.equal(r.demand.length,0);
  assert.doesNotMatch(JSON.stringify(r),/unknown item/i);
});
test('verify unique catalog bytes and require both a matching preview and a sent receipt',async()=>{
  const raw={id:'preview',url:'https://example.test/pizza',category:'essen',title:'Pizza Margherita',imageApprovalRequired:true};
  const prepared=await prepareDealImagePreview(raw,{enabled:true,now,checkPreview:async()=>true});
  assert.ok(prepared.pendingDealImage);
  const sent={...prepared,slackTs:'555.1',pendingDealImage:{...prepared.pendingDealImage,
    slackMessageTs:'555.1',sentAt:now.toISOString()}};
  const broken={...sent,slackTs:'555.2'};
  const edited={...sent,title:'Pizza Salami'};
  const impossible={...sent,pendingDealImage:{...sent.pendingDealImage,sentAt:'2020-12-01T10:00:00Z'}};
  const r=await run([prepared,sent,broken,edited,impossible],[{id:'broken-live',photoUrl:'https://example.test/image.jpg'}]);
  assert.equal(r.queue.verifiedPreviewReceipts,1);
  assert.equal(r.queue.previewReceiptPercent,20);
  assert.deepEqual(r.queue.previewReceiptsToInspect,[3,4,5]);
  assert.equal(r.live.invalid,1);
  const {assets}=JSON.parse(fs.readFileSync('docs/assets/deal-image-pilot/catalog-unlabelled.json','utf8'));
  const unique=new Set(ALL_DEAL_IMAGE_ASSETS.map(({key})=>assets[key].sha256)).size;
  assert.equal(r.catalog.invalid,0);
  assert.equal(r.catalog.verifiedUniqueImages,unique);
  assert.equal(r.catalog.sharedFileAliases,ALL_DEAL_IMAGE_ASSETS.length-unique);
  assert.equal(r.catalog.toTarget,Math.max(0,300-unique));
});
test('unreadable inputs never become a misleading zero report',async()=>{
  await assert.rejects(run(undefined),/input-invalid/);
  await assert.rejects(run([{}]),/input-invalid/);
  await assert.rejects(auditProductPhotos({live:[],pending:[],now:new Date('bad')}),/clock-invalid/);
});
test('daily report only uses existing schedule and checkout, isolated from publication and Slack',()=>{
  const source=fs.readFileSync('.github/workflows/validate-live-deals.yml','utf8');
  assert.deepEqual(source.match(/- cron: .+/g),["- cron: '30 8 * * *' # 09:30 Vienna winter / 10:30 Vienna summer"]);
  const part=source.slice(source.indexOf('- name: Check product photo coverage'),source.indexOf('- name: Validate Live Deals'));
  assert.match(part,/github\.event_name == 'schedule' && github\.ref == 'refs\/heads\/main'/);
  assert.match(part,/node scripts\/product-photo-audit\.mjs > "\$RUNNER_TEMP\//);
  assert.match(part,/steps\.photo-audit\.outcome == 'success'/);
  assert.match(part,/actions\/upload-artifact@v4/);
  assert.doesNotMatch(part,/secrets\.|SLACK|npm ci|commit-generated|docs\/|curl /);
});
