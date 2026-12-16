import test from 'node:test';
import assert from 'node:assert/strict';
import {photoDigest,photoSubjectHash,normalizeApprovedDealImage} from './deal-photo-contract.mjs';
import {applyLiveDealEditsToBundle,normalizeLiveDealEdit} from './live-deal-edits-lib.mjs';
import {dealImageSubjectHash} from '../scraper/deal-image-subject.js';
import {preparePublishedApprovedDeals} from '../scraper/slack-approve.js';
import {postSlackMessage,buildSlackMessage} from '../scraper/slack-notify.js';
import {parseDigestDealMessage} from '../scraper/slack-digest-utils.js';

const now = new Date();
const base = {id:'locked-photo-fixture',title:'Gratis Kaffee',description:'Eine Tasse Kaffee in Wien.',
  brand:'Café Fixture',category:'kaffee',url:'https://cafe.example/angebot',
  slackTs:'1234.56',pipelineLifecycle:{manualDecision:'approved'}};
const sha256 = 'a'.repeat(64);
const photoUrl = `https://freefinder.at/assets/approved-deal-photos/${photoDigest(base.id).slice(0,16)}-${sha256}.jpg`;
const approvedDealImage = {version:1,status:'locked',photoUrl,sha256,assetKey:'coffee',
  kind:'editorial-illustration',approvedAt:now.toISOString()};
const deal = {...base,photoUrl,approvedDealImage};
const edit = {dealId:base.id,photoUrl,approvedDealImage,photoSubjectHash:photoSubjectHash(deal)};

test('ordinary copy, dates and location enrichment retain the reviewed photo and its persistent lock', () => {
  assert.equal(photoSubjectHash(deal),dealImageSubjectHash(deal));
  assert.deepEqual(normalizeLiveDealEdit(edit).approvedDealImage,approvedDealImage);
  const updated = {...deal,title:'Kaffee gratis mit Gutschein',description:'Eine Tasse Kaffee mit Gutschein. Einmal pro Person.',
    validUntil:'2027-01-31',address:'Wollzeile 1, 1010 Wien'};
  const result = applyLiveDealEditsToBundle({deals:[updated]},{edits:[edit]}).bundle.deals[0];
  assert.equal(result.photoUrl,photoUrl);
  assert.deepEqual(result.approvedDealImage,approvedDealImage);
  const rebuilt = applyLiveDealEditsToBundle({deals:[base]},{edits:[edit]}).bundle.deals[0];
  assert.equal(rebuilt.photoUrl,photoUrl);
  assert.deepEqual(rebuilt.approvedDealImage,approvedDealImage);
  assert.equal(normalizeApprovedDealImage({...approvedDealImage,sha256:'b'.repeat(64)},base.id,photoUrl),null);
});

test('a changed product cannot silently reuse or select a different locked photo', () => {
  const changed = {...deal,title:'Gratis Döner',description:'Ein Döner im Fladenbrot.'};
  const result = applyLiveDealEditsToBundle({deals:[changed]},{edits:[edit]}).bundle.deals[0];
  assert.equal(result.photoUrl,'');
  assert.deepEqual(result.approvedDealImage,approvedDealImage,'publication validation must see the unresolved old lock');
});

test('both publication entry points hold an incomplete required image without losing the approval', async () => {
  const pending = {...base,imageApprovalRequired:true};
  const blockedDeals = [];
  const published = await preparePublishedApprovedDeals([pending],{now,enabled:true,blockedDeals});
  assert.deepEqual(published,[]);
  assert.deepEqual(blockedDeals,[pending]);
  assert.equal(blockedDeals[0].pipelineLifecycle.manualDecision,'approved');
});

test('Slack recovery cannot publish an image card when its queue commit is missing', async () => {
  const text = buildSlackMessage({...base,imageApprovalRequired:true},1);
  for (const message of [
    {text,ts:'1234.56'},
    {text:buildSlackMessage(base,1),ts:'1234.56',blocks:[{type:'image',image_url:photoUrl}]},
  ]) {
    const parsed = parseDigestDealMessage(message);
    assert.equal(parsed.imageApprovalRequired,true);
    assert.equal(parsed.pendingDealImage,undefined);
    const blockedDeals=[];
    assert.deepEqual(await preparePublishedApprovedDeals([parsed],{now,enabled:true,blockedDeals}),[]);
    assert.equal(blockedDeals.length,1);
  }
  assert.equal(parseDigestDealMessage({text:buildSlackMessage(base,1),ts:'1234.56'}).imageApprovalRequired,undefined);
});

test('a required preview rejected by Slack is retained and never resent with a substitute or text-only payload', async () => {
  const originalFetch = globalThis.fetch;
  const originalFlag = process.env.FREEFINDER_DEAL_IMAGE_PILOT;
  process.env.FREEFINDER_DEAL_IMAGE_PILOT = '1';
  const pending = {...base,imageApprovalRequired:true,pendingDealImage:{version:2,key:'coffee',sha256,
    previewURL:`https://freefinder.at/assets/deal-image-pilot/coffee-${sha256}.jpg`,
    sourceKind:'owned-catalog',kind:'editorial-illustration',offerId:base.id,sourceURL:base.url,
    subjectHash:dealImageSubjectHash(base),preparedAt:now.toISOString()}};
  let calls = 0;
  try {
    globalThis.fetch = async (_url,options) => {
      calls++;
      const payload = JSON.parse(options.body);
      assert.equal(payload.blocks.filter(block => block.type === 'image').length,1);
      assert.equal(payload.blocks.find(block => block.type === 'image').image_url,pending.pendingDealImage.previewURL);
      return Response.json({ok:false,error:'invalid_blocks'});
    };
    assert.equal(await postSlackMessage('Fixture','1234.00',0,pending),null);
    assert.equal(calls,1);
    assert.ok(pending.pendingDealImage);
    assert.equal(await postSlackMessage('Fixture','1234.00',0,{...base,imageApprovalRequired:true}),null);
    assert.equal(calls,1,'an unprepared image must never create a Slack approval message');
  } finally {
    globalThis.fetch = originalFetch;
    if (originalFlag === undefined) delete process.env.FREEFINDER_DEAL_IMAGE_PILOT;
    else process.env.FREEFINDER_DEAL_IMAGE_PILOT = originalFlag;
  }
});

test('Hitomi publication polish keeps the source-backed product and exact Slack-approved photo', async t => {
  const {normalizeSocialDeal} = await import('../scraper/normalize-live-deals.js');
  const {normalizeDealRecord} = await import('../scraper/deal-normalization-utils.js');
  const {stampDealsFeedBundle} = await import('./deals-feed-contract.mjs');
  const {applyLiveDealEditsToBundle,loadLiveDealEditStore} = await import('./live-deal-edits-lib.mjs');
  const {validateOriginalDealPhotos} = await import('./validate-original-deal-photos.mjs');
  const {readFileSync,mkdtempSync,mkdirSync,symlinkSync,rmSync} = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const {prepareApprovedDealImage} = await import('../scraper/deal-image-pilot.js');
  const root = mkdtempSync(path.join(os.tmpdir(),'ff-hitomi-polish-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  mkdirSync(path.join(root,'docs/assets'),{recursive:true});
  for (const sub of ['deal-image-pilot','blog']) symlinkSync(path.resolve('docs/assets',sub),path.join(root,'docs/assets',sub));
  const now = new Date('2026-12-03T17:39:30Z');
  const row = JSON.parse(readFileSync('scripts/fixtures/pending-hitomi-source-repair.json'));
  const slackTs = '1796244045.456019';
  const approved = {...row,brand:'Hitomi Naschmarkt',type:'bogo',slackTs,approvedAt:now.toISOString(),
    pendingDealImage:{...row.pendingDealImage,slackMessageTs:slackTs,
      subjectHash:'36479607c0c29948fd417dbce99fbd63f96ca01b84fde3be3854ec834459a972'},
    pipelineLifecycle:{...row.pipelineLifecycle,manualDecision:'approved'}};
  const fixed = await prepareApprovedDealImage(approved,{root,now,enabled:true});
  assert.equal(fixed.approvedDealImage?.sha256,approved.pendingDealImage.sha256);
  const polished = normalizeDealRecord(normalizeSocialDeal(fixed));
  assert.equal(polished.title,'1+1 Lachsmaki bei Hitomi Naschmarkt');
  const edits = loadLiveDealEditStore(path.join(root,'docs/live-deal-edits.json'));
  const replay = applyLiveDealEditsToBundle({deals:[polished]},edits,{now}).bundle.deals[0];
  const stamped = stampDealsFeedBundle({deals:[replay]},{nowIso:now.toISOString(),redemptionManifest:null}).deals[0];
  assert.equal(stamped.photoUrl,fixed.photoUrl);
  assert.equal((await validateOriginalDealPhotos([stamped],{root})).errors,0);
});

test('supplemental social evidence cannot detach an existing photo approval', async () => {
  const {mergeSupplementalSocialDeal} = await import('../scraper/normalize-live-deals.js');
  const {normalizeDealRecord} = await import('../scraper/deal-normalization-utils.js');
  const existing = {...base,id:'supplemental-lock-fixture',brand:'Franz-Josefs-Kai 27',category:'essen',
    url:'https://www.instagram.com/reel/FixtureLock/',
    title:'20 % Rabatt bei einem Dönerlokal',description:'20 % Rabatt auf den Besuch im Dönerlokal.'};
  const url = `https://freefinder.at/assets/approved-deal-photos/${photoDigest(existing.id).slice(0,16)}-${sha256}.jpg`;
  const lock = {...approvedDealImage,photoUrl:url,assetKey:'kebab',catalogVersion:2,selectionVersion:4};
  const locked = {...existing,photoUrl:url,approvedDealImage:lock};
  const supplemental = {...existing,brand:'Fixture Kebap'};
  const run = (input, evidence) => normalizeDealRecord(mergeSupplementalSocialDeal(input,evidence));
  assert.equal(run(existing,supplemental).brand,'Fixture Kebap','ordinary source enrichment still happens');
  const merged = run(locked,supplemental);
  assert.equal(merged.brand,locked.brand,'do not replace the identity bound to a reviewed photo');
  const replay = applyLiveDealEditsToBundle({deals:[merged]},{edits:[{
    dealId:locked.id,photoUrl:url,approvedDealImage:lock,photoSubjectHash:photoSubjectHash(locked),
  }]}).bundle.deals[0];
  assert.equal(replay.photoUrl,url);
  assert.deepEqual(replay.approvedDealImage,lock);
  const sameSubject = run({...locked,distance:'Wien'},{...existing,distance:'Franz-Josefs-Kai 27, 1010 Wien'});
  assert.equal(sameSubject.distance,'Franz-Josefs-Kai 27, 1010 Wien','safe location enrichment is still allowed');
  assert.equal(photoSubjectHash(sameSubject),photoSubjectHash(locked));
});

test('a centre tenant keeps its approved name through normalization, while a changed subject still fails', async () => {
  const {normalizeDealRecord} = await import('../scraper/deal-normalization-utils.js');
  for (const brand of ['Der Mann','Aida Café-Konditorei']) {
    const id = 'benefit-centre-photo-fixture';
    const photoUrl = 'https://freefinder.at/assets/approved-deal-photos/'+photoDigest(id).slice(0,16)+'-'+sha256+'.jpg';
    const candidate = {...base,id,brand,category:'essen',title:brand+' 10 % auf Kaffee und Kuchen',
      evidence:{type:'official-centre-offer',sourceUrl:base.url,contentHash:'c'.repeat(64)}};
    assert.notEqual(normalizeDealRecord(candidate).brand,brand);
    const lock = {...approvedDealImage,photoUrl,catalogVersion:2,selectionVersion:4};
    const locked = {...candidate,photoUrl,approvedDealImage:lock};
    const replay = row => applyLiveDealEditsToBundle({deals:[normalizeDealRecord(row)]},{edits:[{
      dealId:id,photoUrl,approvedDealImage:lock,photoSubjectHash:photoSubjectHash(locked),
    }]}).bundle.deals[0];
    assert.equal(replay(locked).brand,brand);
    assert.equal(replay(locked).photoUrl,photoUrl);
    assert.equal(replay({...locked,brand:'Other merchant'}).photoUrl,'');
    assert.equal(replay({...locked,title:'Schnitzel mit Rabatt'}).photoUrl,'');
    assert.equal(replay({...locked,evidence:{...locked.evidence,sourceUrl:'https://example.test/other'}}).photoUrl,'');
  }
});

test('corroborated compound product uses an owned preview only on a newly reviewed card', async t => {
  const {prepareDealImagePreview,prepareApprovedDealImage,dealImagePreviewBlock} = await import('../scraper/deal-image-pilot.js');
  const {dealImageAssetKeyForSelection,previewSelectionVersion,missingPhotoGuidance} = await import('../scraper/deal-image-subject.js');
  const {validateOriginalDealPhotos} = await import('./validate-original-deal-photos.mjs');
  const {mkdtempSync,mkdirSync,symlinkSync,rmSync} = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const root = mkdtempSync(path.join(os.tmpdir(),'ff-steak-preview-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  mkdirSync(path.join(root,'docs/assets'),{recursive:true});
  for (const sub of ['deal-image-pilot','blog']) symlinkSync(path.resolve('docs/assets',sub),path.join(root,'docs/assets',sub));
  const offer = {id:'fixture-steak',title:'STEAK- ODER HÜHNERDÖNER + AYRAN für 4,90 €!',
    description:'Zur Wahl stehen hausgemachter Hühnerdöner und saftiger Steakdöner.',
    metaGraphCaption:'Hausgemachter Hühnerdöner oder saftiger Steakdöner',category:'essen',brand:'Fixture',url:base.url};
  const key = d => dealImageAssetKeyForSelection(d,{catalogVersion:2,selectionVersion:6});
  assert.equal(dealImageAssetKeyForSelection(offer,{catalogVersion:2,selectionVersion:4}),'');
  assert.equal(previewSelectionVersion(offer),6);
  assert.equal(key(offer),'steak-kebab');
  for (const patch of [{description:'Nur Hühnerdöner'}, {metaGraphCaption:'Nur Hühnerdöner'},
    {title:'Steakdöner nicht dabei'}, {title:'20 % auf ausgewählte Produkte'}, {title:'Steakdöner vegan'},
    {title:'Steakdöner-Box'}, {title:'Steakdöner Teller'}, {category:'shopping'}]) assert.equal(key({...offer,...patch}),'');
  assert.match(missingPhotoGuidance({title:'30 % auf die Bestellung'}),/teilnehmendes Produkt/);
  assert.match(missingPhotoGuidance({title:'Garnelen-Box'}),/Box/);
  const staging = {root,now,enabled:true,checkPreview:async()=>true};
  const old = {...offer,slackTs:'1111.123',imagePreparationState:'product-image-missing'};
  assert.equal((await prepareDealImagePreview(old,staging)).pendingDealImage,undefined);
  const staged = await prepareDealImagePreview(offer,staging);
  assert.equal(staged.pendingDealImage.selectionVersion,6);
  assert.equal(staged.pendingDealImage.key,'steak-kebab');
  assert.ok(dealImagePreviewBlock(staged,staging));
  const card = {...staged,slackTs:'1111.345',pipelineLifecycle:{manualDecision:'approved'},
    pendingDealImage:{...staged.pendingDealImage,slackMessageTs:'1111.345'}};
  assert.equal((await prepareApprovedDealImage({...card,slackTs:old.slackTs},staging)).photoUrl,undefined);
  const lock=await prepareApprovedDealImage(card,staging);
  assert.equal(lock.approvedDealImage.selectionVersion,6);
  assert.equal(lock.approvedDealImage.sha256,card.pendingDealImage.sha256);
  assert.equal((await validateOriginalDealPhotos([lock],{root})).errors,0);
  assert.equal((await validateOriginalDealPhotos([{...lock,title:'Nur Hühnerdöner'}],{root})).errors,1);
});

test('specific dishes need the actual variant and cannot be inferred from a discount or an account', async () => {
  const {previewSelectionVersion,dealImageAssetKeyForSelection} = await import('../scraper/deal-image-subject.js');
  const select = d => dealImageAssetKeyForSelection(d,{catalogVersion:2,selectionVersion:previewSelectionVersion(d)});
  const box = {brand:'Imbiss',category:'essen',title:'Schnitzelbox mit Reis oder Pommes um 7,50 €',
    description:'Schnitzelbox. Wähle zwischen Reis und Pommes als Beilage. Ein eigener Gültigkeitszeitraum für das Angebot ist nicht angegeben.',
    metaGraphCaption:'Schnitzel Box, Peri Peri oder Classic, mit Reis oder Pommes.'};
  assert.equal(select(box),'schnitzel-box-fries');
  for(const patch of [{description:'Schnitzelbox nur mit Reis'}, {title:'Schnitzelbox ohne Pommes'},
    {title:'Vegane Schnitzelbox und Pommes'}, {title:'Schnitzelbox mit Pommes ausgenommen'},
    {metaGraphCaption:'Schnitzelbox mit Reis'}, {category:'shopping'}]) assert.equal(select({...box,...patch}),'');
  const ribs = {brand:'Gaststätte',category:'essen',title:'1+1 Spareribs gratis',description:'1+1 Spare Ribs im Lokal.'};
  assert.equal(select(ribs),'spare-ribs');
  for(const d of ['Beef Spareribs','Spareribs Burger','Spareribs ausverkauft','Spareribs Gewürz'])
    assert.equal(select({...ribs,description:d}),'');
  const club={brand:'Burger King',category:'essen',title:'Clubhouse King für 3 €',description:'Clubhouse King für 3 € in Wien.'};
  assert.equal(select(club),'clubhouse-beef');
  for (const patch of [{brand:'Anderer Laden'},{title:'Double Clubhouse King'},{description:'Clubhouse King Chicken'},
    {description:'Clubhouse King ist nicht dabei'}]) assert.equal(select({...club,...patch}),'');
  for (const [title,key] of [['Pizza Marinara','pizza-marinara'],['Pizza Salami','pizza-salami'],
    ['Schnitzel Bowl mit Pommes, Käse, Sauce, Essiggurke und Zwiebel','schnitzel-bowl-fries']])
    assert.equal(select({category:'essen',title,description:title}),key);
  for(const title of ['40 % auf ausgewählte Produkte','30 % auf die Bestellung','Bis zu 50 %'])
    assert.equal(select({title,category:'essen',brand:'Pizza & Burger',description:title}),'');
});

test('named food photos are immutable, separately approved and survive a real receipt replay', async t => {
  const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
  const {prepareDealImagePreview,prepareApprovedDealImage,dealImagePreviewBlock} = await import('../scraper/deal-image-pilot.js');
  const {validateOriginalDealPhotos} = await import('./validate-original-deal-photos.mjs');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'ff-dish-v7-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(root,'docs/assets'),{recursive:true});
  for (const dir of ['deal-image-pilot','blog']) fs.symlinkSync(path.resolve('docs/assets',dir),path.join(root,'docs/assets',dir),'dir');
  const opts={root,now,enabled:true,checkPreview:async()=>true};
  for (const [index,title] of ['Schnitzelbox mit Pommes','Spareribs 1+1','Clubhouse King für 3 €'].entries()) {
    const offer={id:'dish-'+index,title,description:title+' in Wien',brand:'Burger King',category:'essen',url:base.url};
    const staged=await prepareDealImagePreview(offer,opts);
    const image=staged.pendingDealImage;
    assert.equal(image.selectionVersion,7);
    assert.ok(dealImagePreviewBlock(staged,opts));
    assert.equal(dealImagePreviewBlock({...staged,pendingDealImage:{...image,selectionVersion:4}},opts),null);
    const d={...staged,slackTs:'122.34',pendingDealImage:{...image,slackMessageTs:'122.34'},pipelineLifecycle:{manualDecision:'approved'}};
    for (const patch of [{slackTs:'111.11'},{pipelineLifecycle:{}},{url:'https://other.invalid'},
      {title:'Anderes Angebot'},{description:'Völlig anderes Produkt'},{pendingDealImage:{...d.pendingDealImage,sha256:'f'.repeat(64)}}])
      assert.equal((await prepareApprovedDealImage({...d,...patch},opts)).photoUrl,undefined);
    const result=await prepareApprovedDealImage(d,opts);
    assert.equal(result.approvedDealImage.selectionVersion,7);
    const {normalizeDealRecord}=await import('../scraper/deal-normalization-utils.js');
    assert.equal((await validateOriginalDealPhotos([normalizeDealRecord(result)],{root})).errors,0);
    assert.equal(result.approvedDealImage.sha256,image.sha256);
    assert.equal((await validateOriginalDealPhotos([result],{root})).errors,0);
    assert.equal((await validateOriginalDealPhotos([{...result,title:'Neue Aktion'}],{root})).errors,1);
  }
});

test('a higher-scoring social caption cannot replace a valid reviewed title with an overlong one',async()=>{
  const {mergeSupplementalSocialDeal}=await import('../scraper/normalize-live-deals.js');
  const approved={...base,category:'essen',brand:'Munchos',url:'https://www.instagram.com/p/Dg44d9KCaLn/',
    approvalPublicationMode:'two-stage-v1',title:'Schnitzelbox mit Reis oder Pommes um 7,50 €',
    description:'Schnitzelbox mit Reis oder Pommes um 7,50 €',distance:'Wien'};
  const richer={...approved,title:'🛍️ Unsere Schnitzel Box um 7,50 €: Peri Peri oder Classic, mit Reis oder Pommes',
    description:'Unsere Schnitzel Box um 7,50 €: Peri Peri oder Classic, mit Reis oder Pommes. Die Varianten sind in Wien in der Reinprechtsdorfer Straße 74 erhältlich.',
    distance:'Reinprechtsdorfer Straße 74, 1050 Wien',sourcePublishedAt:now.toISOString(),pubDate:now.toISOString(),
    qualityScore:99,ownerUsername:'munchos',category:'essen'};
  assert.equal(mergeSupplementalSocialDeal({...approved,approvalPublicationMode:''},richer).title,richer.title);
  const merged=mergeSupplementalSocialDeal(approved,richer);
  assert.equal(merged.title,approved.title);
  assert.equal(merged.distance,richer.distance);
});
