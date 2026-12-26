import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'community-approval-test-'));
const previousFetch = globalThis.fetch;
const previousEnv = { ...process.env };
const write = (file, value) => fs.writeFileSync(path.join(temp, 'docs', file), JSON.stringify(value));
const read = file => JSON.parse(fs.readFileSync(path.join(temp, 'docs', file), 'utf8'));
try {
  for (const dir of ['scraper', 'sentry']) fs.cpSync(path.join(root, dir), path.join(temp, dir), { recursive: true });
  fs.cpSync(path.join(root, 'scripts'), path.join(temp, 'scripts'), { recursive: true });
  fs.copyFileSync(path.join(root, 'package.json'), path.join(temp, 'package.json'));
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(temp, 'node_modules'), 'dir');
  fs.mkdirSync(path.join(temp, 'docs'));
  fs.mkdirSync(path.join(temp, 'reviews'));
  // Approval imports the reviewed coupon catalogue even for non-coupon deals.
  for (const file of ['restaurant-coupon-documents.json','nordsee-coupon-cards-20261113.json'])
    fs.copyFileSync(path.join(root, 'reviews',file),path.join(temp, 'reviews',file));
  process.env.SENTRY_DISABLED = '1';
  process.env.SLACK_BOT_TOKEN = 'test-only';
  process.env.SLACK_CHANNEL_ID = 'C_TEST';
  process.env.APPROVE_SLACK_CHANNEL_ID = 'C_TEST';
  process.env.APPROVE_SLACK_MESSAGE_TS = '1791203010.645859';
  delete process.env.APPROVE_SLACK_REACTION;
  delete process.env.APPROVE_SLACK_REACTION_USER;
  const source = {
    id: 'community:integration', submissionId: 'integration', originSource: 'community-submission',
    title: '3 Döner zum Preis von 2', brand: 'Pizza Rando', source: 'Community Submission',
    description: 'Beim Kauf von 2 Dönern den dritten gratis.',
    url: 'https://www.tiktok.com/@pizzarando', address: 'Dresdnerstraße 115, 1200 Wien',
    distance: 'Dresdnerstraße 115, 1200 Wien', submittedAt: new Date().toISOString(),
    slackTs: '1791203010.645859', slackThreadTs: '1791203007.871219',
  };
  let reactions = [{ name: 'white_check_mark', users: ['U_REVIEWER'] }];
  let repliesAllowed = true;
  let message = { ts: source.slackTs, thread_ts: source.slackThreadTs, user: 'BOT', text: 'fixture' };
  const notices = [];
  globalThis.fetch = async (url, init = {}) => {
    const target = new URL(url);
    if (target.hostname !== 'slack.com') return new Response('Forbidden', { status: 403 });
    if (target.pathname.endsWith('/auth.test')) return Response.json({ ok: true, user_id: 'BOT' });
    if (target.pathname.endsWith('/conversations.history')) return Response.json({ ok: true, messages: [] });
    if (target.pathname.endsWith('/conversations.replies')) return Response.json(repliesAllowed
      ? { ok: true, messages: [message] } : { ok: false, error: 'missing_scope' });
    if (target.pathname.endsWith('/reactions.get')) return Response.json({ ok: true, message: { ...message, reactions } });
    if (/\/chat\.(?:postMessage|update)$/.test(target.pathname)) {
      notices.push(JSON.parse(init.body));
      return Response.json({ ok: true, ts: 'notice-ts' });
    }
    throw new Error(`Unexpected request: ${url}`);
  };
  const { main, validateApprovalCandidates } = await import(pathToFileURL(path.join(temp, 'scraper/slack-approve.js')));
  const { buildSlackMessage, buildPendingDealMessage, pendingSlackPayload } = await import(pathToFileURL(path.join(temp, 'scraper/slack-notify.js')));
  write('deals.json', { deals: [], totalDeals: 0 });
  write('deals-pending-all.json', { deals: [source] });
  const normalSlack=globalThis.fetch;
  let reactionFailure;
  globalThis.fetch=async (url,init)=>{
    if(new URL(url).pathname.endsWith('/reactions.get')) {
      assert.ok(init.signal instanceof AbortSignal);
      return reactionFailure();
    }
    return normalSlack(url,init);
  };
  process.env.APPROVE_SLACK_REACTION='white_check_mark';
  process.env.APPROVE_SLACK_REACTION_USER='U_REVIEWER';
  const {main:targetedEvent}=await import(`${pathToFileURL(path.join(temp,'scraper/slack-approve.js'))}?targetedEvent`);
  delete process.env.APPROVE_SLACK_REACTION;
  delete process.env.APPROVE_SLACK_REACTION_USER;
  reactionFailure=()=>new Response('<!DOCTYPE html>private gateway details',{status:502});
  await assert.rejects(targetedEvent(),{message:'Unreadable Slack GET response'});
  reactionFailure=()=>new Response('<!DOCTYPE html>',{status:429,headers:{'retry-after':'90'}});
  await assert.rejects(targetedEvent(),/Slack requested a pause/);
  globalThis.fetch=async ()=>Response.json({ok:false,error:'invalid_auth'});
  await assert.rejects(targetedEvent(),/Slack bot identity unavailable/);
  assert.deepEqual(read('deals-pending-all.json').deals,[source]);
  assert.equal(notices.length,0);
  assert.equal(read('deals.json').deals.length,0);
  globalThis.fetch=normalSlack;
  await main();
  assert.equal(read('deals.json').deals.length, 0);
  assert.equal(read('deals-pending-all.json').deals.length, 1, 'blocked deal stays editable');
  assert.ok(read('deals-pending-all.json').deals[0].approvalBlock);
  assert.equal(notices.length, 1);
  assert.match(notices[0].text, /Freigabe-Häkchen kann gesetzt bleiben/,
    'date corrections must not require a second approval reaction');
  assert.equal(fs.existsSync(path.join(temp, 'docs/deal-review-feedback.json')), false, 'no public community review feedback');
  await main();
  assert.equal(notices.length, 1, 'retries do not repeat identical notices');

  const nextMonth = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  const edited = read('deals-pending-all.json').deals[0];
  edited.expires = nextMonth;
  edited.validUntil = nextMonth;
  const literalDay = nextMonth.split('-').reverse().join('.');
  edited.expiresOriginal = `${literalDay}, 12:00 bis ${literalDay}, 15:00 Uhr`;
  edited.expirySource = 'slack.human-review';
  const coloredCard = pendingSlackPayload(buildPendingDealMessage(edited, 1), source.slackThreadTs, edited);
  message = { ...message, ...coloredCard, text: coloredCard.text.replace(/\n/g, ' ') };
  assert.equal(message.attachments[0].color, '#EAB308');
  write('deals-pending-all.json', { deals: [edited] });
  process.env.APPROVAL_REQUIRE_MAP = '1';
  process.env.APPROVAL_MAP_GEOCODE_REQUESTS = '0';
  await main();
  assert.equal(read('deals.json').deals.length, 0, 'a human approval without a map location stays pending');
  assert.match(read('deals-pending-all.json').deals[0].approvalBlock.reasons.join(' '), /Kartenstandort fehlt/);
  assert.match(notices.at(-1).text, /Freigabe-Häkchen kann gesetzt bleiben/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(temp, 'reviews/map-source-address-cache.json'))), {},
    'private submissions must not create public source cache entries');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(temp, 'reviews/approval-map-readiness.json'))).checks, {},
    'private submission IDs and location diagnostics must stay out of the public report');
  write('deal-map-locations.json', { locations: [{ id: 'reviewed-branch', name: source.brand,
    address: source.address, latitude: 48.232, longitude: 16.386, confidence: 1,
    source: 'official-fixture', dealIds: [source.id] }] });
  await main();
  assert.equal(read('deals.json').deals.length, 1, 'a corrected blocked approval can publish');
  assert.equal(read('deals-pending-all.json').deals.length, 0);
  assert.equal(read('deals.json').deals[0].approvalBlock, undefined);
  const livePeriod = read('deals.json').deals[0];
  assert.equal(livePeriod.expiryKind, 'single');
  assert.equal(livePeriod.validOn, nextMonth);
  assert.equal(livePeriod.validFrom, nextMonth);
  assert.equal(livePeriod.validUntil, nextMonth);
  assert.equal(livePeriod.expiresOriginal, edited.expiresOriginal);
  assert.equal(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Vienna', hour: '2-digit', minute: '2-digit' }).format(new Date(livePeriod.expires)), '15:00');
  assert.equal(fs.existsSync(path.join(temp, 'docs/deal-review-feedback.json')), false);
  assert.match(notices.at(-1).text, /Prüfung bestanden/, 'resolved failures must not leave a stale blocking notice');

  // A deleted/expired private queue entry must not be recovered from Slack.
  const recoverable = { ...source, expires: nextMonth, validUntil: nextMonth, expiresOriginal: nextMonth };
  write('deal-review-feedback.json', { events: [{ dealId: source.id, slackTs: source.slackTs,
    slackThreadTs: source.slackThreadTs, originSource: source.originSource }] });
  write('deals.json', { deals: [], totalDeals: 0 });
  write('deals-pending-community.json', { deals: [recoverable] });
  message.text = '*Community-Einreichung – noch nicht geprüft*\n' + buildSlackMessage(recoverable, 1);
  message.blocks = [{ type: 'section', text: { type: 'mrkdwn', text: message.text } }];
  message.text = message.text.replace(/\n/g, ' ');
  repliesAllowed = false;
  await main();
  assert.equal(read('deals.json').deals.length, 0, 'private queue entry is required');
  const published = read('deals.json');
  await main();
  assert.deepEqual(read('deals.json'), published, 'repeated approval must not duplicate or refresh the live deal');

  reactions = [{ name: 'x', users: ['U_REVIEWER'] }];
  write('deals.json', { deals: [], totalDeals: 0 });
  write('deals-pending-all.json', { deals: [recoverable] });
  await main();
  assert.equal(read('deals.json').deals.length, 0);
  assert.equal(read('deals-pending-all.json').deals.length, 0, 'manual rejection still removes the candidate');

  // An old hold gets a slot even with a newer thread and cannot publish on a
  // stale cached reaction. It may publish on a later scan with no new event.
  const currentTs = Math.floor(Date.now() / 1000);
  write('deals-pending-all.json', { deals: [edited, { ...recoverable, id: 'newer', slackTs: `${currentTs}.645859`,
    slackThreadTs: `${currentTs - 3}.871219` }] });
  message = { ts: source.slackTs, thread_ts: source.slackThreadTs, user: 'BOT', text: 'fixture',
    reactions: [{ name: 'white_check_mark', users: ['U_REVIEWER'] }] };
  repliesAllowed = true;
  delete process.env.APPROVE_SLACK_MESSAGE_TS;
  process.env.APPROVE_FULL_SCAN_MAX_THREADS = '1';
  process.env.APPROVE_FULL_SCAN_MAX_DEALS = '1';
  const { main: scheduled } = await import(`${pathToFileURL(path.join(temp, 'scraper/slack-approve.js'))}?scheduled`);
  assert.match(edited.approvalBlock.reasons.join(' '), /Community-Aktionszeitraum unklar/);
  const pendingBeforeFailure=read('deals-pending-all.json');
  for(const failure of [
    ()=>new Response('<!DOCTYPE html>unreadable'),
    ()=>new Response('<!DOCTYPE html>unreadable',{status:502}),
    ()=>{throw new DOMException('timeout','TimeoutError');},
  ]){
    let attempts=0;
    globalThis.fetch=async (url,init)=>{
      if(!new URL(url).pathname.endsWith('/reactions.get'))return normalSlack(url,init);
      attempts++;
      return failure();
    };
    await scheduled();
    assert.equal(attempts,1);
    assert.equal(read('deals.json').deals.length,0);
    assert.deepEqual(read('deals-pending-all.json').deals.map(d=>d.id).sort(),[source.id,'newer'].sort());
    write('deals-pending-all.json',pendingBeforeFailure);
  }
  globalThis.fetch=normalSlack;
  reactions = [];
  await scheduled();
  assert.equal(read('deals.json').deals.length, 0, 'withdrawn reaction cannot publish despite the stale thread snapshot');
  reactions = [{ name: 'white_check_mark', users: ['U_REVIEWER'] }];
  await scheduled();
  assert.equal(read('deals.json').deals[0].id, source.id, 'a regular scan publishes the held deal when evidence and the reaction are present');
  assert.deepEqual(read('deals-pending-all.json').deals.map(row => row.id), ['newer']);

  const official = { id: 'official-cafe', title: 'Mega Deal: Pizza um 4,90 Euro bei Abholung', brand: 'Cafe Fixture',
    source: 'Merchant fixture', url: 'https://cafemorgen.at/angebote/pizza', metaGraphCaption: 'Pizza um 4,90 Euro bei Abholung.',
    validUntil: nextMonth, pipelineLifecycle: { manualDecision: 'approved' } };
  fs.writeFileSync(path.join(temp, 'reviews/automatic-maintenance-policy.json'), JSON.stringify({ version: 1, enabled: true, maxAiCandidatesPerRun: 4 }));
  process.env.APPROVAL_MAP_GEOCODE_REQUESTS = '1';
  process.env.APPROVAL_MAP_SOURCE_REQUESTS = '2';
  process.env.APPROVAL_SOURCE_COPY_REVIEW = '1';
  const restaurant = { '@type': 'Restaurant', name: official.brand, url: official.url, mainEntityOfPage: official.url,
    address: { '@type': 'PostalAddress', streetAddress: 'Wollzeile 29', postalCode: '1010', addressLocality: 'Wien' } };
  let modelCalls = 0;
  const finished = await validateApprovalCandidates([official], {
    inspectDealUrlHealth: async url => ({ ok: true, status: 200, finalUrl: url, dateHints: {}, contentHints: {} }),
    approvalFetchPage: async url => url.endsWith('/robots.txt') ? { url, status: 404 } : { url, status: 200,
      headers: { 'content-type': 'text/html' }, body: `<main><h1>${official.title}</h1><p>Dieses Angebot gilt bei Cafe Fixture, Wollzeile 29, 1010 Wien.</p><script type="application/ld+json">${JSON.stringify(restaurant)}</script></main>` },
    approvalGeocode: async () => ({ latitude: 48.21, longitude: 16.371, address: 'Wollzeile 29, 1010 Wien', source: 'official-fixture' }),
    approvalModelRequest: async () => Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(++modelCalls === 1 ? {
      title: 'Pizza für 4,90 € bei Abholung', quote: official.metaGraphCaption,
      description: 'Bei Abholung kostet die Pizza 4,90 Euro.', conditionsQuote: official.metaGraphCaption, dateQuote: '',
    } : { supported: true }) } }] }),
  });
  assert.equal(modelCalls, 2);
  assert.equal(finished.allowedDeals[0]?.title, 'Pizza für 4,90 € bei Abholung', JSON.stringify(finished.results));
  assert.equal(finished.allowedDeals[0].description, 'Bei Abholung kostet die Pizza 4,90 Euro.');
  assert.equal(finished.allowedDeals[0].address, 'Wollzeile 29, 1010 Wien');
  assert.ok(read('deal-map-locations.json').locations.some(pin => pin.dealIds.includes(official.id)));

  const reviewNeeded = { ...official, id: 'copy-retry', title: 'Pizza für 4,90 € bei Abholung',
    description: 'Bei Abholung kostet die Pizza 4,90 Euro. #Pizza #Wien',
    address: 'Wollzeile 29, 1010 Wien', distance: 'Wollzeile 29, 1010 Wien' };
  const validationOptions = {
    inspectDealUrlHealth: async url => ({ ok: true, status: 200, finalUrl: url, dateHints: {}, contentHints: {} }),
    approvalFetchPage: async url => ({ url, status: 404 }),
    approvalGeocode: async () => ({ latitude: 48.21, longitude: 16.371, address: 'Wollzeile 29, 1010 Wien', source: 'official-fixture' }),
    now: new Date(),
  };
  const interrupted = await validateApprovalCandidates([reviewNeeded], { ...validationOptions,
    approvalModelRequest: async () => { throw new Error('fixture limit'); },
  });
  assert.equal(interrupted.allowedDeals.length, 1, 'a failed optional polish attempt must not hold a basic-valid checked offer');
  assert.deepEqual(interrupted.allowedDeals[0].enrichmentFields, ['description']);
  assert.equal(interrupted.allowedDeals[0].approvalCopyReview.deferred, true);
  assert.ok(read('deal-map-locations.json').locations.some(pin => pin.dealIds.includes(reviewNeeded.id)),
    'already verified location remains usable while optional copy is pending');
  const contradictory = await validateApprovalCandidates([{ ...reviewNeeded, id: 'wrong-price', title: 'Pizza für 19,90 € bei Abholung', approvalCopyReview: { waitingForSlot: true } }],
    { ...validationOptions, approvalCachedReviewOnly: true });
  assert.equal(contradictory.allowedDeals.length, 0, 'a known false price stays held even after an attempted review');
  assert.match(contradictory.results[0].decision.reasons.join(' '), /Grundprüfung/);
  assert.ok(!read('deal-map-locations.json').locations.some(pin => pin.dealIds.includes('wrong-price')));
  let retryCalls = 0;
  const completed = await validateApprovalCandidates([{ ...reviewNeeded, approvalCopyReview: interrupted.allowedDeals[0].approvalCopyReview }], { ...validationOptions,
    now: new Date(+validationOptions.now + 3600000),
    approvalModelRequest: async () => Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(++retryCalls === 1 ? {
      title: '', quote: '', description: 'Bei Abholung kostet die Pizza 4,90 Euro.',
      conditionsQuote: official.metaGraphCaption, dateQuote: '',
    } : { supported: true }) } }] }),
  });
  assert.equal(retryCalls, 2);
  assert.equal(completed.allowedDeals[0]?.description, 'Bei Abholung kostet die Pizza 4,90 Euro.', JSON.stringify(completed.results));
  assert.equal(completed.allowedDeals[0].approvalCopyReview.deferred, undefined);
  let batchCalls = 0;
  const batch = await validateApprovalCandidates([
    { ...reviewNeeded, id: 'batch-first' }, { ...reviewNeeded, id: 'batch-second' },
  ], { ...validationOptions,
    approvalModelRequest: async () => Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(++batchCalls === 1 ? {
      title: '', quote: '', description: 'Bei Abholung kostet die Pizza 4,90 Euro.',
      conditionsQuote: official.metaGraphCaption, dateQuote: '',
    } : { supported: true }) } }] }),
  });
  assert.equal(batchCalls, 2, 'bulk approvals stay within the existing one-candidate review limit');
  assert.deepEqual(batch.allowedDeals.map(deal => deal.id), ['batch-first', 'batch-second']);
  assert.deepEqual(batch.blockedDeals, []);
  assert.equal(batch.allowedDeals[1].approvalCopyReview.waitingForSlot, true);
  assert.deepEqual(batch.allowedDeals[1].enrichmentFields, ['description']);

  // Exercise the real validation, reaction lookup and publisher with a prepared
  // card. Every network response here is a fixture, never a production approval.
  process.env.FREEFINDER_DEAL_IMAGE_PILOT = '1';
  process.env.FREEFINDER_GENERATED_DEAL_PHOTOS = '0';
  process.env.APPROVAL_SOURCE_COPY_REVIEW = '0';
  process.env.APPROVAL_MAP_GEOCODE_REQUESTS = '0';
  process.env.APPROVAL_MAP_SOURCE_REQUESTS = '0';
  fs.mkdirSync(path.join(temp, 'docs/assets'), {recursive:true});
  for (const sub of ['deal-image-pilot','blog']) fs.symlinkSync(path.join(root,'docs/assets',sub),path.join(temp,'docs/assets',sub));
  const {prepareSingleCommunityCard} = await import(pathToFileURL(path.join(temp,'scraper/community-single-approval.js')));
  const {prepareDealImagePreview,dealImagePreviewBlock,markDealImagePreviewSent} = await import(pathToFileURL(path.join(temp,'scraper/deal-image-pilot.js')));
  const {createHash} = await import('node:crypto');
  const fixtureNow = new Date();
  const coffee = {...source,title:'Kleiner Kaffee um 1 Euro',brand:'Fixture Cafe',category:'kaffee',type:'rabatt',
    description:'Ein kleiner Kaffee um 1 Euro bei der ersten Newsletter-Anmeldung.',
    url:'https://fixture.example/coffee',slackTs:'',slackThreadTs:'',
    expires:nextMonth,validUntil:nextMonth,expiresOriginal:nextMonth};
  write('deals.json',{deals:[],totalDeals:0});
  write('deals-pending-all.json',{deals:[]});
  write('deal-review-feedback.json',{events:[]});
  write('deal-map-locations.json',{locations:[{id:'prepared-coffee-pin',name:coffee.brand,address:coffee.address,
    latitude:48.232,longitude:16.386,confidence:1,source:'official-fixture',dealIds:[coffee.id]}]});
  const preflight = await prepareSingleCommunityCard(coffee,{now:fixtureNow,
    validate:row=>validateApprovalCandidates([row],{now:fixtureNow,preflight:true,requireMap:true,
      inspectDealUrlHealth:async url=>({ok:true,status:200,finalUrl:url,dateHints:{},contentHints:{}})}),
    prepareImage:row=>prepareDealImagePreview(row,{now:fixtureNow,root:temp,enabled:true,
      checkPreview:asset=>createHash('sha256').update(asset.bytes).digest('hex')===asset.sha256}),
    hasPreview:row=>Boolean(dealImagePreviewBlock(row,{now:fixtureNow,enabled:true}))});
  assert.ok(preflight.deal,preflight.reason);
  const preparedCard=preflight.deal;
  assert.notEqual(preparedCard.pipelineLifecycle?.manualDecision,'approved');
  const shownPhoto=preparedCard.pendingDealImage.sha256;
  const preparedPayload=pendingSlackPayload(buildPendingDealMessage(preparedCard,1),source.slackThreadTs,preparedCard);
  markDealImagePreviewSent(preparedCard,source.slackTs,fixtureNow);
  preparedCard.slackTs=source.slackTs;
  preparedCard.slackThreadTs=source.slackThreadTs;
  message={...preparedPayload,ts:source.slackTs,thread_ts:source.slackThreadTs,user:'BOT'};
  const offlineSlackFetch=globalThis.fetch;
  globalThis.fetch=async(url,init)=>String(url)===coffee.url
    ? new Response(`<main><h1>${coffee.title}</h1><p>${coffee.description}</p></main>`,{status:200,headers:{'content-type':'text/html'}})
    : offlineSlackFetch(url,init);
  write('deals-pending-all.json',{deals:[preparedCard]});
  reactions=[];
  await main();
  assert.equal(read('deals.json').deals.length,0,'preflight is not approval');
  assert.equal(read('deals-pending-all.json').deals.length,1);
  const noticesBeforeApproval=notices.length;
  reactions=[{name:'white_check_mark',users:['U_REVIEWER']}];
  await main();
  assert.equal(read('deals.json').deals.length,1,
    `One fixture human check must publish the unchanged prepared card: ${JSON.stringify(read('deals-pending-all.json').deals.map(row=>row.approvalBlock))}`);
  const publishedCoffee=read('deals.json').deals[0];
  assert.equal(publishedCoffee.approvedDealImage.sha256,shownPhoto,'published photo is exactly the reviewed image');
  const photoBytes=fs.readFileSync(path.join(temp,'docs',new URL(publishedCoffee.photoUrl).pathname.slice(1)));
  assert.equal(createHash('sha256').update(photoBytes).digest('hex'),shownPhoto);
  assert.equal(notices.slice(noticesBeforeApproval).some(notice=>/Deal-ID:/.test(notice.text||'')),false,
    'publication cannot silently send a replacement approval card');
  assert.equal(read('deals-pending-all.json').deals.length,0,'no replacement card or second check is required');
  await main();
  assert.equal(read('deals.json').deals.length,1,'the same reaction is idempotent on retry');
  console.log('Isolated approval workflow: block, retain, notify, edit, approve, deduplicate, reject and scheduled retry passed');
} finally {
  globalThis.fetch = previousFetch;
  for (const key of Object.keys(process.env)) if (!(key in previousEnv)) delete process.env[key];
  Object.assign(process.env, previousEnv);
  fs.rmSync(temp, { recursive: true, force: true });
}
