import test from 'node:test';
import assert from 'node:assert/strict';

process.env.SENTRY_DISABLED = '1';
process.env.SLACK_BOT_TOKEN = 'offline-community-token';
process.env.SLACK_CHANNEL_ID = 'offline-community-channel';
process.env.FREEFINDER_DEAL_IMAGE_PILOT = '1';
const {prepareSlackImageDeals, postSlackMessage, pendingSlackPayload, buildPendingDealMessage, deliverySummary} = await import('../scraper/slack-notify.js');
const {preparePublishedApprovedDeals} = await import('../scraper/slack-approve.js');
const {dealImageAssetKey, dealImageSubjectHash} = await import('../scraper/deal-image-subject.js');
const {dealImagePreviewBlock} = await import('../scraper/deal-image-pilot.js');
const {extractDealsFromThreadMessages} = await import('../scraper/slack-digest-utils.js');

const now = new Date('2026-11-30T11:30:00Z');
const submission = {
  id: 'community:offline-concert', submissionId: 'offline-concert', originSource: 'community-submission',
  title: 'Kostenloses Weihnachtskonzert', brand: 'Fixture Veranstalter', category: 'kultur', type: 'gratis',
  description: 'Eingereichte Veranstaltungsinformation. Anbieter, Ort und Zeitraum manuell prüfen.',
  url: '', submittedAt: now.toISOString(),
};
const imageFields = ['pendingDealImage', 'approvedDealImage', 'generatedDealImage', 'imageApprovalContextHash',
  'imagePreparationState', 'photoUrl'];
const key = dealImageAssetKey(submission), sha256 = 'a'.repeat(64);
const staleImage = {
  pendingDealImage: {version: 2, key, sha256, sourceKind: 'owned-catalog', kind: 'editorial-illustration',
    previewURL: `https://freefinder.at/assets/deal-image-pilot/${key}-${sha256}.jpg`,
    offerId: submission.id, sourceURL: submission.url, subjectHash: dealImageSubjectHash(submission, key),
    preparedAt: now.toISOString()},
  approvedDealImage: {status: 'draft'}, generatedDealImage: {inputHash: 'stale'},
  imageApprovalContextHash: 'stale', photoUrl: 'https://example.invalid/unreviewed.jpg',
};

test('new Community intake reaches text review without an editor, image provider or preview request', async () => {
  for (const state of ['', 'budget-paused', 'review-held', 'waiting-generation', 'waiting-publication']) {
    const candidate = {...submission, ...staleImage, imageApprovalRequired: false, imagePreparationState: state};
    const original = structuredClone(candidate);
    const result = await prepareSlackImageDeals([candidate], {now,
      editCard: async () => assert.fail('text intake must not invoke an editor'),
      prepareImage: async () => assert.fail('text intake must not invoke image preparation'),
      checkPreview: async () => assert.fail('text intake must not request an image'),
    });
    assert.equal(result.deferred.length, 0, state);
    assert.equal(result.ready.length, 1, state);
    const ready = result.ready[0];
    assert.equal(ready.imageApprovalRequired, true, 'later app publication still requires a reviewed photo');
    for (const field of imageFields) assert.equal(Object.hasOwn(ready, field), false, field);
    for (const field of ['id', 'submissionId', 'originSource', 'title', 'description', 'submittedAt']) {
      assert.equal(ready[field], submission[field]);
    }
    assert.deepEqual(candidate, original, 'private intake input is not mutated');
  }
});

test('ordinary deals and incomplete Community identities retain the image preflight', async () => {
  const candidates = [
    {...submission, id: 'regular:concert'}, {...submission, submissionId: ''},
    {...submission, originSource: 'merchant'},
  ];
  let edited = 0, prepared = 0;
  const result = await prepareSlackImageDeals(candidates, {now,
    editCard: async deal => { edited++; return deal; },
    prepareImage: async deal => { prepared++; return {...deal, imageApprovalRequired: true, imagePreparationState: 'budget-paused'}; },
  });
  assert.equal(edited, candidates.length);
  assert.equal(prepared, candidates.length);
  assert.equal(result.ready.length, 0);
  assert.equal(result.deferred.length, candidates.length);
});

test('new unidentified product reaches honest text review without generic imagery or publication permission',async t=>{
  const candidate={id:'product-photo-fixture',title:'Gratis Matcha',description:'Ein Matcha gratis.',category:'essen',
    brand:'Fixture',url:'https://merchant.example/matcha'};
  const {ready,deferred}=await prepareSlackImageDeals([candidate],{now,
    checkPreview:()=>assert.fail('an unmatched product must not fetch a generic scene')});
  assert.equal(ready.length,1);assert.equal(deferred.length,0);
  const deal=ready[0];assert.equal(deal.imagePreparationState,'product-image-missing');
  assert.equal(deal.imageApprovalRequired,true);assert.equal(deal.pendingDealImage,undefined);
  const text=buildPendingDealMessage(deal,1);assert.match(text,/Passendes Produktbild fehlt/);
  assert.doesNotMatch(text,/Genau dieses Foto erscheint/);
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(url,'https://slack.com/api/chat.postMessage');calls.push(JSON.parse(options.body));
    return Response.json({ok:true,ts:'1796038200.02'});
  });
  assert.equal(await postSlackMessage(text,'1796038100.01',0,deal),'1796038200.02');
  assert.equal(calls.length,1);assert.equal(calls[0].unfurl_media,false);assert.equal(calls[0].unfurl_links,false);
  assert.equal(calls[0].blocks?.some(block=>block.type==='image')||false,false);
  const approved={...deal,slackTs:'1796038200.02',approvedAt:now.toISOString(),
    pipelineLifecycle:{stage:'manually-approved',manualDecision:'approved'}};
  const blockedDeals=[];
  assert.deepEqual(await preparePublishedApprovedDeals([approved],{now,enabled:true,blockedDeals}),[]);
  assert.equal(blockedDeals.length,1);
});

test('product-missing text exception never covers transport failure, old review or stale photo state',async t=>{
  const base={id:'product-photo-fixture',title:'Gratis Matcha',category:'essen',url:'https://merchant.example/matcha',
    imageApprovalRequired:true,imagePreparationState:'product-image-missing'};
  t.mock.method(globalThis,'fetch',()=>assert.fail('no bypass for reviewed/stale/mismatched image context'));
  for(const delta of [{title:'Gratis Kaffee'},{imagePreparationState:'waiting-publication'},
    {slackTs:'1796038200.02'},{approvedAt:now.toISOString()},{rejectedAt:now.toISOString()},
    {pendingDealImage:{}},{approvedDealImage:{}},{photoUrl:'https://example.invalid/photo.jpg'},
    {pipelineLifecycle:{stage:'published'}},{pipelineLifecycle:{manualDecision:'rejected'}}]) {
    assert.equal(await postSlackMessage('fixture',null,0,{...base,...delta}),null);
  }
});

test('reviewed, edited, delivered or locked Community cards cannot borrow the intake exception', async () => {
  const changes = [
    {approvedAt: now.toISOString()}, {rejectedAt: now.toISOString()}, {editedInSlack: true},
    {slackFormEditTs: '1796038200.01'}, {slackEditedFields: ['title']}, {liveEditedAt: now.toISOString()},
    {manualDecision: 'rejected'}, {pipelineLifecycle: {manualDecision: 'approved'}},
    {pipelineLifecycle: {manualDecisionAt: now.toISOString()}}, {pipelineLifecycle: {manualDecisionUser: 'fixture-reviewer'}},
    {slackTs: '1796038200.01'}, {slackThreadTs: '1796038100.01'}, {slackSentAt: now.toISOString()},
    {pipelineLifecycle: {slackSentAt: now.toISOString()}}, {pipelineLifecycle: {stage: 'slack-sent'}},
    {pendingDealImage: {slackMessageTs: '1796038200.01'}}, {approvedDealImage: {status: 'locked'}},
  ];
  let prepared = 0;
  const result = await prepareSlackImageDeals(changes.map(change => ({...submission, ...change})), {now,
    prepareImage: async deal => { prepared++; return {...deal, imageApprovalRequired: true}; },
  });
  assert.equal(prepared, changes.length);
  assert.equal(result.ready.length, 0);
  assert.equal(result.deferred.length, changes.length);
});

test('direct Community intake delivery is a text-only payload even with stale photo fields', async t => {
  const input = {...submission, ...staleImage, imageApprovalRequired: true, imagePreparationState: 'budget-paused'};
  assert.ok(dealImagePreviewBlock(input, {enabled: true, now}), 'fixture has a matching preview that the intake must suppress');
  const original = structuredClone(input);
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://slack.com/api/chat.postMessage');
    calls.push(JSON.parse(options.body));
    return Response.json({ok: true, ts: '1796038200.01'});
  });
  const text = '*COMMUNITY-EINSENDUNG*\nKostenloses Weihnachtskonzert\nDeal-ID: community:offline-concert';
  assert.equal(await postSlackMessage(text, '1796038100.01', 0, input), '1796038200.01');
  assert.equal(calls.length, 1);
  const payload = calls[0];
  assert.equal(payload.thread_ts, '1796038100.01');
  assert.equal(payload.unfurl_links, false);
  assert.equal(payload.unfurl_media, false);
  assert.equal(payload.attachments[0].blocks.some(block => block.type === 'image'), false);
  assert.equal(JSON.stringify(payload).includes('unreviewed.jpg'), false);
  assert.equal(JSON.stringify(payload).includes(staleImage.pendingDealImage.previewURL), false);
  assert.deepEqual(input, original);
  const directPayload = pendingSlackPayload(text, null, input);
  assert.equal(directPayload.attachments[0].blocks.some(block => block.type === 'image'), false);
});

test('direct image guard still blocks ordinary, reviewed and delivered cards without a photo', async t => {
  t.mock.method(globalThis, 'fetch', async () => assert.fail('blocked image cards must not be posted'));
  for (const change of [
    {id: 'ordinary'}, {originSource: 'merchant'}, {submissionId: ''}, {approvedAt: now.toISOString()},
    {pipelineLifecycle: {manualDecision: 'approved'}}, {slackTs: '1796038200.01'},
    {pendingDealImage: {slackMessageTs: '1796038200.01'}},
  ]) {
    assert.equal(await postSlackMessage('Fixture', null, 0, {...submission, ...change, imageApprovalRequired: true}), null);
  }
});

test('a checkmark on the text intake card cannot publish it in the app without an approved photo', async () => {
  const {ready} = await prepareSlackImageDeals([submission], {now,
    prepareImage: async () => assert.fail('no image call for intake'),
  });
  const approved = {...ready[0], slackTs: '1796038200.01', slackThreadTs: '1796038100.01', approvedAt: now.toISOString(),
    pipelineLifecycle: {stage: 'manually-approved', manualDecision: 'approved',
      manualDecisionAt: now.toISOString(), manualDecisionUser: 'fixture-reviewer'}};
  const blockedDeals = [];
  assert.deepEqual(await preparePublishedApprovedDeals([approved], {now, enabled: true, blockedDeals}), []);
  assert.equal(blockedDeals.length, 1);
  assert.equal(blockedDeals[0].id, submission.id);
  assert.equal(blockedDeals[0].imageApprovalRequired, true);
});

test('the actual intake message announces a separate photo review while photo cards keep their wording', async () => {
  const {ready} = await prepareSlackImageDeals([submission], {now,
    prepareImage: async () => assert.fail('no image call for intake'),
  });
  const text = buildPendingDealMessage(ready[0], 1);
  assert.match(text, /Foto folgt vor der Veröffentlichung zur separaten Freigabe/);
  assert.doesNotMatch(text, /Genau dieses Foto erscheint in der App/);
  const deliveredPhotoCard = {...ready[0], slackTs: '1796038200.01', pendingDealImage: staleImage.pendingDealImage};
  assert.match(buildPendingDealMessage(deliveredPhotoCard, 1), /Genau dieses Foto erscheint in der App/);
  assert.match(buildPendingDealMessage({...ready[0], id: 'regular-concert'}, 1), /Genau dieses Foto erscheint in der App/);
});

test('Slack-only recovery retains the new intake photo requirement and the existing photo marker', async () => {
  const {ready} = await prepareSlackImageDeals([submission], {now,
    prepareImage: async () => assert.fail('no image call for intake'),
  });
  const card = ready[0];
  const payload = pendingSlackPayload(buildPendingDealMessage(card, 1), null, card);
  const recovered = extractDealsFromThreadMessages([{...payload, ts: '1796038200.01', thread_ts: '1796038100.01'}], {pendingQueue: []});
  assert.equal(recovered.length, 1);
  assert.equal(recovered[0].id, submission.id);
  assert.equal(recovered[0].imageApprovalRequired, true, 'no private queue is needed to restore the photo gate');
  const approved = {...recovered[0], approvedAt: now.toISOString(), pipelineLifecycle: {
    stage: 'manually-approved', manualDecision: 'approved', manualDecisionAt: now.toISOString(), manualDecisionUser: 'fixture-reviewer'}};
  const blockedDeals = [];
  assert.deepEqual(await preparePublishedApprovedDeals([approved], {now, enabled: true, blockedDeals}), []);
  assert.equal(blockedDeals.length, 1);

  const ordinary = {...submission, id: 'ordinary-concert', originSource: 'merchant', imageApprovalRequired: true};
  const recover = deal => extractDealsFromThreadMessages([
    {text: buildPendingDealMessage(deal, 1), ts: '1796038200.02'},
  ], {pendingQueue: []})[0];
  assert.equal(recover(ordinary).imageApprovalRequired, true, 'the existing photo marker is unchanged');
  assert.equal(recover({...ordinary, imageApprovalRequired: false}).imageApprovalRequired, undefined);
});

test('one-check text cards retain the original timestamp and mandatory photo gate after a lost queue write', async t => {
  const flag = 'FREEFINDER_AUTOMATIC_DEAL_PHOTOS';
  const previous = process.env[flag];
  process.env[flag] = '1';
  t.after(() => { if (previous === undefined) delete process.env[flag]; else process.env[flag] = previous; });
  const notice = 'Ein Häkchen genügt. FreeFinder ergänzt nach der Freigabe automatisch ein geprüftes Symbolbild.';
  const intake = await prepareSlackImageDeals([{...submission,...staleImage}], {now,
    editCard: async () => assert.fail('intake must not wait for editing'),
    prepareImage: async () => assert.fail('intake must not wait for a model'),
    checkPreview: async () => assert.fail('intake must not wait for a preview'),
  });
  const product = await prepareSlackImageDeals([{id:'automatic-matcha', title:'Gratis Matcha', category:'essen',
    brand:'Fixture', description:'Ein Matcha gratis.', url:'https://merchant.example/matcha'}], {now,
    checkPreview: async () => assert.fail('unmatched product cannot use an unrelated photo'),
  });
  const thread = '1796038100.01';
  const cards = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url,'https://slack.com/api/chat.postMessage');
    const ts = '1796038200.0' + (cards.length + 1);
    cards.push({...JSON.parse(options.body),ts});
    return Response.json({ok:true,ts});
  });
  for (const result of [intake, product]) {
    assert.equal(result.deferred.length,0);
    assert.equal(result.ready.length,1);
    const [deal] = result.ready;
    const text = buildPendingDealMessage(deal,1);
    assert.equal(text.split(notice).length,2);
    assert.doesNotMatch(text,/separat|eigene Freigabe|Genau dieses Foto/);
    assert.equal(deal.imageApprovalRequired,true);
    assert.equal(await postSlackMessage(text,thread,0,deal),cards.at(-1).ts);
    assert.equal(cards.at(-1).unfurl_links,false);
    assert.equal(cards.at(-1).unfurl_media,false);
    assert.doesNotMatch(JSON.stringify(cards.at(-1)),/unreviewed\.jpg|image_url/);
  }
  assert.equal(cards.length,2);
  assert.match(cards[1].text,/Produkt und Variante/);
  assert.match(deliverySummary('Community-Einsendungen',2,2),/pro Deal einmal/);
  const attached = {...intake.ready[0],slackTs:cards[0].ts,pendingDealImage:staleImage.pendingDealImage};
  assert.match(buildPendingDealMessage(attached,1),/Genau dieses Foto erscheint/);
  assert.ok(!buildPendingDealMessage(attached,1).includes(notice));

  // The parser must also retain the contract if the flag changes later or
  // Slack replaces the emoji with their text aliases.
  delete process.env[flag];
  for (const [index, card] of cards.entries()) {
    const [row] = extractDealsFromThreadMessages([{...card,text:card.text.replace('📷',':camera:')}],{pendingQueue:[]});
    assert.equal(row.slackTs,card.ts);
    assert.equal(row.slackThreadTs,thread);
    assert.equal(row.imageApprovalRequired,true);
    assert.equal(row.imagePreparationState,index ? 'product-image-missing' : undefined);
    assert.equal(row.pendingDealImage,undefined);
    assert.equal(row.approvedDealImage,undefined);
    assert.equal(row.photoUrl,undefined);
  }
  const [unrelated] = extractDealsFromThreadMessages([{...cards[1],
    text:cards[1].text.replace('📷 Passendes Produktbild fehlt.', '📝 Passendes Produktbild fehlt.'),
  }],{pendingQueue:[]});
  assert.equal(unrelated.imagePreparationState,undefined);
});

const skatingUrl='https://www.drei.at/de/dreiplus/ersparnisse/eislaufplatz-schoenbrunn/';
const skating={id:'skating',category:'technik',brand:'Eislaufplatz Schönbrunn',url:skatingUrl,
  title:'Drei: 50 % auf zwei Eislauftickets in Schönbrunn',description:'Drei Plus Eislaufplatz Schönbrunn. 50 % auf 2 Tickets.',
  evidence:{type:'official-carrier-benefit',sourceUrl:skatingUrl}};
const icedTea={id:'iced-tea',category:'supermarkt',brand:'MEGA Supermarkt',originSource:'Meta Instagram Business Discovery',
  url:'https://www.instagram.com/p/fixture_123/',title:'Didi Eistee, 1 Liter für 0,99 € statt 1,79 €',
  description:'Didi Eistee zum Mega-Preis! 1 Liter um 0,99 €.',metaGraphCaption:'Didi Eistee zum Mega-Preis! 1 Liter um 0,99 €.'};
const railway={id:'railway',category:'reisen',brand:'Technisches Museum Wien',
  url:'https://www.technischesmuseum.at/event/winterexpress?eventNo=fixture&no=1',
  title:'Winterexpress im Museum gratis für Kinder unter 4 Jahren',
  description:'Im Museum fährt der Winterexpress. Die Fahrt kostet ab vier Jahren 2 €.'};

const monthlyCard=(brand,url,date)=>({id:'admission-'+date,brand,url,originSource:'vienna-official-culture',
  category:'kultur',type:'gratis',title:brand+' – Eintritt frei am '+date,description:'Am '+date+' ist der Eintritt frei.',
  evidence:{sourceUrl:url,extractionMethod:'vienna-official-monthly-admission',recurrence:{heading:brand}}});
const armyMuseum=monthlyCard('Heeresgeschichtliches Museum',
  'https://www.hgm.at/besuch/heeresgeschichtliches-museum/oeffnungszeiten-und-preise','03.01.2027');
const kunsthalle=monthlyCard('Kunsthalle Wien','https://kunsthallewien.at/besuch/eintrittspreise','31.01.2027');

test('irrelevant gift, city and art scenes yield new text reviews with mandatory image checks',async t=>{
  const {previewSelectionVersion,dealImageAssetKeyForSelection}=await import('../scraper/deal-image-subject.js');
  const {catalogKey}=await import('../scraper/automatic-photo-approval.js');
  const calls=[];
  t.mock.method(globalThis,'fetch',async()=>{calls.push('network');throw Error('offline');});
  for(const [d,prior] of [[skating,'gift'],[{...skating,category:'freizeit'},'city'],
    [{...skating,title:'Drei: 50 % Rabatt (Eislaufplatz Schönbrunn)'},'gift'],[icedTea,'gift'],[railway,'museum'],
    [armyMuseum,'museum'],[kunsthalle,'gift']]) {
    assert.equal(previewSelectionVersion(d),12);
    assert.equal(catalogKey(d),'');
    assert.equal(dealImageAssetKeyForSelection(d,{catalogVersion:2,selectionVersion:4}),prior);
    const {ready,deferred}=await prepareSlackImageDeals([d],{now,checkPreview:async()=>{calls.push('stock');return true;}});
    assert.equal(ready.length,1);
    assert.deepEqual(deferred,[]);
    const [card]=ready;
    assert.equal(card.imageApprovalRequired,true);
    assert.equal(card.imagePreparationState,'product-image-missing');
    assert.equal(card.pendingDealImage,undefined);
    const text=buildPendingDealMessage(card,1);
    assert.match(text,/Passendes Produktbild fehlt/);
    assert.doesNotMatch(text,/Genau dieses Foto erscheint/);
    const payload=pendingSlackPayload(text,'1796038100.01',card);
    assert.equal(payload.unfurl_media,false);
    assert.doesNotMatch(JSON.stringify(payload),/image_url/);
    const blockedDeals=[];
    const signed={...card,slackTs:'1796038200.02',pipelineLifecycle:{stage:'manually-approved',manualDecision:'approved'}};
    assert.deepEqual(await preparePublishedApprovedDeals([signed],{now,enabled:true,blockedDeals}),[]);
    assert.equal(blockedDeals.length,1);
    for (const patch of [{slackTs:'1796038200.02'},{pipelineLifecycle:{manualDecision:'approved'}},
      {rejectedAt:now.toISOString()},{imagePreparationState:'waiting-publication'},{imageApprovalContextHash:'stale'}]) {
      assert.equal(await postSlackMessage(text,null,0,{...card,...patch}),null);
    }
  }
  assert.deepEqual(calls,[]);
});

test('stock veto preserves delivered receipts, distinct products and unrelated activities',async()=>{
  const {previewSelectionVersion}=await import('../scraper/deal-image-subject.js');
  const {prepareDealImagePreview}=await import('../scraper/deal-image-pilot.js');
  for (const d of [skating,icedTea,railway,armyMuseum,kunsthalle]) {
    const old=await prepareDealImagePreview(d,{now,enabled:true,selectionVersion:4,checkPreview:async()=>true});
    const sent={...old,slackTs:'1796038200.02',pendingDealImage:{...old.pendingDealImage,slackMessageTs:'1796038200.02'}};
    const snapshot=structuredClone(sent);
    assert.equal(previewSelectionVersion(sent),4);
    assert.ok(dealImagePreviewBlock(sent,{enabled:true,now}));
    assert.deepEqual(await prepareDealImagePreview(sent,{now,enabled:true}),snapshot);
    assert.equal(previewSelectionVersion({...d,approvedDealImage:{status:'locked'}}),4);
    assert.equal(previewSelectionVersion({...d,imagePreparationState:'waiting-publication'}),4);
  }
  for (const d of [{...skating,evidence:{}},{...skating,description:'Eislaufplatz Schönbrunn'},
    {...skating,title:'Geschenkbox zum Eislaufen'},{...skating,url:skatingUrl+'extra'},
    {...icedTea,metaGraphCaption:'Limonade'},{...icedTea,title:'Ein Geschenk zum Didi Eistee'},
    {...icedTea,description:'Didi Eistee'},{...icedTea,description:'Didi Eistee 0,1 Liter'},
    {...icedTea,url:'https://www.instagram.com.example/p/fixture/'},
    {...armyMuseum,originSource:'manual'},{...armyMuseum,description:'Führung im Museum'},
    {...armyMuseum,url:kunsthalle.url},{...armyMuseum,type:'rabatt'},
    {...kunsthalle,brand:'Wien Museum'},{...kunsthalle,evidence:{...kunsthalle.evidence,sourceUrl:armyMuseum.url}},
    {...kunsthalle,url:kunsthalle.url+'-other',evidence:{...kunsthalle.evidence,sourceUrl:kunsthalle.url+'-other'}},
    {...railway,url:'https://www.technischesmuseum.at/event/winterexpress-show'},
    {...railway,title:'Gemälde im Museum'},{...railway,description:'Winterexpress im Museum'}]) {
    assert.notEqual(previewSelectionVersion(d),12);
  }
});
