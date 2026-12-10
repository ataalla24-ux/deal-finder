import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import worker from '../referrals-worker/src/index.js';
import { buildLiveFeaturedPick } from './set-live-featured-deal.mjs';
import { normalizeLiveDealEdit, applyLiveDealEditsToBundle } from './live-deal-edits-lib.mjs';
import { CHRISTMAS_CONCERT_ID, isApprovedChristmasConcert } from '../scraper/manual-weekly-event.js';

const now = new Date('2026-09-27T10:00:00Z');
const deal = { id:'test', title:'Gratis Kaffee', brand:'Test Cafe', url:'https://example.com/coffee', description:'Test', category:'kaffee', type:'gratis', expires:'2099-10-31', validUntil:'2099-10-31' };
for (const kind of ['daily','weekly']) {
  const pick = await buildLiveFeaturedPick([deal],deal.id,kind,now);
  assert.equal(pick.dealId,deal.id);
  assert.equal(pick.manualPick,true);
  assert.equal(pick.selectionReason,'slack-live-review');
}
await assert.rejects(buildLiveFeaturedPick([],deal.id,'daily',now));
await assert.rejects(buildLiveFeaturedPick([{...deal,expires:'2020-01-01',validUntil:'2020-01-01'}],deal.id,'daily',now));
await assert.rejects(buildLiveFeaturedPick([{...deal,title:'Museum',category:'kultur',brand:'Museum',description:'',type:'event'}],deal.id,'weekly',now));
const concertNow = new Date('2026-12-10T12:00:00Z');
const concertPhotoSha = '7559e418b9df9bd1d60f534df21acf371809ac9ea76f2b91a1e56f792e315748';
const concertPhotoUrl = `https://freefinder.at/assets/approved-deal-photos/5c151a080905acb5-${concertPhotoSha}.jpg`;
const concert = {
  id: CHRISTMAS_CONCERT_ID, brand: 'Jesus Zentrum', title: 'Kostenloses Weihnachtskonzert',
  description: 'Gültigkeit: am 12.12 um 17:00', category: 'events', type: 'event',
  url: 'https://jesuszentrum.at/event/weihnachtskonzert-vcc-jesus-zentrum',
  validOn: '2026-12-12', expires: '2026-12-12', expiryKind: 'single', dateConfidence: 'high',
  pipelineLifecycle: { manualDecision: 'approved', stage: 'published' },
  photoUrl: concertPhotoUrl, approvedDealImage: { status: 'locked', photoUrl: concertPhotoUrl, sha256: concertPhotoSha },
};
assert.equal(isApprovedChristmasConcert(concert, concertNow), true);
const concertPick = await buildLiveFeaturedPick([concert], concert.id, 'weekly', concertNow);
assert.equal(concertPick.manualEventPick, true);
assert.equal(concertPick.week, '2026-12-07');
assert.equal(concertPick.category, 'events');
assert.equal(concertPick.eligibility.reason, 'weekly_approved_manual_event');
assert.equal(isApprovedChristmasConcert(concert, new Date('2026-12-12T22:59:59Z')), true,
  'date-only concert remains eligible through 12 December in Vienna');
assert.equal(isApprovedChristmasConcert(concert, new Date('2026-12-12T23:00:00Z')), false);
await assert.rejects(buildLiveFeaturedPick([concert], concert.id, 'weekly', new Date('2026-12-12T23:00:00Z')));
for (const unsafe of [{ id: 'community:other' }, { url: 'https://example.org/fake' },
  { validOn: '2026-12-13' }, { validUntil: '2026-12-10' }, { category: 'essen' },
  { pipelineLifecycle: { stage: 'published' } }, { approvedDealImage: { status: 'pending', photoUrl: concertPhotoUrl, sha256: concertPhotoSha } },
  { approvedDealImage: { status: 'locked', photoUrl: concertPhotoUrl, sha256: '0'.repeat(64) } },
  { photoUrl: 'https://example.org/not-approved.jpg' }]) {
  await assert.rejects(buildLiveFeaturedPick([{ ...concert, ...unsafe }], unsafe.id || concert.id, 'weekly', concertNow));
}
const edited = normalizeLiveDealEdit({ dealId:deal.id, url:'https://example.com/new', clearFields:['expires','validUntil','description'] });
const result = applyLiveDealEditsToBundle({deals:[deal]}, {edits:[edited]});
assert.equal(result.bundle.deals[0].url,'https://example.com/new');
assert.equal(result.bundle.deals[0].expires,'');
assert.equal(result.bundle.deals[0].validUntil,'');
assert.equal(result.bundle.deals[0].description,'');

const env = { DEAL_REMOVE_LINK_SECRET:'test-secret', GITHUB_WORKFLOW_TOKEN:'test-token', REFERRAL_KV:{get:async()=>null,put:async()=>{}} };
const signed = data => {
  const payload=Buffer.from(JSON.stringify(data)).toString('base64url');
  return {payload,sig:createHmac('sha256',env.DEAL_REMOVE_LINK_SECRET).update(payload).digest('hex')};
};
const originalFetch=globalThis.fetch;
const dispatches=[];
globalThis.fetch=async(url,init)=>{
  if(String(url).includes('api.github.com')) {dispatches.push(JSON.parse(init.body));return new Response(null,{status:204});}
  return Response.json({deals:[deal, concert]});
};
try {
  const params=signed({dealId:deal.id,kind:'daily'});
  const url='https://example.com/api/deals/admin/feature-link';
  const preview=await worker.fetch(new Request(url+'?'+new URLSearchParams(params)),env,{});
  assert.equal(preview.status,200);
  assert.equal(dispatches.length,0,'GET must not change the featured deal');
  const post=await worker.fetch(new Request(url,{method:'POST',body:new URLSearchParams(params)}),env,{});
  assert.equal(post.status,200);
  assert.equal(dispatches.length,1);
  const concertParams=signed({dealId:concert.id,kind:'weekly'});
  const RealDate=globalThis.Date;
  try {
    globalThis.Date=class extends RealDate {
      constructor(...args) { super(...(args.length ? args : [concertNow.toISOString()])); }
      static now() { return concertNow.getTime(); }
    };
    const concertPreview=await worker.fetch(new Request(url+'?'+new URLSearchParams(concertParams)),env,{});
    assert.equal(concertPreview.status,200);
    assert.equal(dispatches.length,1,'concert GET must not dispatch');
    const concertPost=await worker.fetch(new Request(url,{method:'POST',body:new URLSearchParams(concertParams)}),env,{});
    assert.equal(concertPost.status,200);
    assert.deepEqual(JSON.parse(dispatches.at(-1).inputs.pick_payload),{dealId:concert.id,kind:'weekly'});
  } finally { globalThis.Date=RealDate; }
  const bad=await worker.fetch(new Request(url+'?'+new URLSearchParams({...params,sig:'bad'})),env,{});
  assert.equal(bad.status,401);
  const editParams=signed({dealId:deal.id});
  const editUrl='https://example.com/api/deals/admin/edit-link';
  const form=await worker.fetch(new Request(editUrl+'?'+new URLSearchParams(editParams)),env,{});
  const html=await form.text();
  if (process.env.REVIEW_FORM_PREVIEW_PATH) fs.writeFileSync(process.env.REVIEW_FORM_PREVIEW_PATH, html);
  assert.ok(html.includes(deal.title));
  assert.ok(!html.includes('name="expires"'));
  assert.ok(!html.includes('name="pubDate"'));
  const invalid=await worker.fetch(new Request(editUrl,{method:'POST',body:new URLSearchParams({...editParams,title:deal.title,brand:deal.brand,url:deal.url,validFrom:'2026-10-31',validUntil:'2026-09-01'})}),env,{});
  assert.equal(invalid.status,400);
  assert.equal(dispatches.length,2,'Invalid edits must not dispatch');
  const removedParams=signed({dealId:deal.id,dealUrl:deal.url,title:deal.title});
  const removePreview=await worker.fetch(new Request('https://example.com/api/deals/admin/remove-link?'+new URLSearchParams(removedParams)),env,{});
  assert.equal(removePreview.status,200);
  assert.equal(dispatches.length,2,'Link previews must not remove deals');
  const valid=await worker.fetch(new Request(editUrl,{method:'POST',body:new URLSearchParams({...editParams,title:deal.title,brand:deal.brand,url:deal.url,category:'kaffee',type:'gratis',validOn:'',validFrom:'',validUntil:'',expiryDisplayText:'',description:''})}),env,{});
  assert.equal(valid.status,200);
  const change=JSON.parse(dispatches.at(-1).inputs.edit_payload);
  assert.ok(change.clearFields.includes('expires'));
  assert.ok(change.clearFields.includes('description'));
} finally { globalThis.fetch=originalFetch; }
console.log('Live review admin checks passed');
