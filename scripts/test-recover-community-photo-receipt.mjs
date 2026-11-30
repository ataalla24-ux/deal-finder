import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {planCommunityPhotoRecovery, recoverCommunityPhotoReceipt} from './recover-community-photo-receipt.mjs';
import {photoDigest, generatedPhotoInputHash, generatedPhotoIdentityHash, generatedPhotoSubjectHash} from './deal-photo-contract.mjs';
import {dealImagePreviewBlock} from '../scraper/deal-image-pilot.js';
import {readCommunityPhotoQueueDeal, persistCommunityPhotoReceipt} from './community-private-state.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const now = new Date('2026-11-30T20:00:00Z');
const newMessageTs = '1796052766.367959';
const clone = value => structuredClone(value);
function fixture() {
  const previous = {id: 'community:recovery-fixture', submissionId: 'recovery-fixture', originSource: 'community-submission',
    title: 'Kostenloses Konzert', brand: 'Fixture Veranstalter', description: 'Eintritt frei, nur mit Anmeldung.',
    url: 'https://fixture.example/concert', category: 'events', imageApprovalRequired: true,
    submittedAt: '2026-11-30T11:00:00Z', distance: 'Wien', expiresOriginal: '12.12.2026',
    slackTs: '1796039404.134759', slackThreadTs: '1796039404.022439', approvedAt: '2026-11-30T12:00:00Z',
    approvalBlock: {reasons: ['old photo missing']}, communityDateReview: {user: 'PRIVATE_OLD_REVIEWER'},
    pipelineLifecycle: {stage: 'manually-approved', manualDecision: 'approved', manualDecisionUser: 'PRIVATE_OLD_REVIEWER',
      manualDecisionAt: '2026-11-30T12:00:00Z', slackSentAt: '2026-11-30T11:50:04Z'}};
  const catalog = JSON.parse(fs.readFileSync(path.join(root, 'docs/assets/deal-image-pilot/catalog.json')));
  const bytes = fs.readFileSync(path.join(root, 'docs/assets/deal-image-pilot', catalog.assets.gift.file));
  const sha256 = photoDigest(bytes), inputHash = generatedPhotoInputHash(previous);
  const model = 'gpt-image-offline-fixture', generationKey = photoDigest(JSON.stringify(['specific-deal-photo-v2', model, inputHash]));
  const file = `${photoDigest(previous.id).slice(0, 16)}-${sha256}.jpg`;
  const photoUrl = `https://freefinder.at/assets/approved-deal-photos/${file}`;
  const generated = {version: 1, sourceKind: 'generated-owned', generationKey, inputHash,
    identityHash: generatedPhotoIdentityHash(previous), photoUrl, sha256, assetKey: 'gift',
    visualSubject: 'Explicit offline fixture illustration', promptHash: 'a'.repeat(64), model, generatedAt: '2026-11-30T12:00:00Z'};
  const review = {version: 2, dealId: previous.id, file, sourceURL: photoUrl, photoUrl, rights: 'owned-original',
    rightsEvidence: 'Offline fixture, existing repository illustration bytes', reviewedBy: 'Offline fixture',
    matchesOffer: true, cropChecked: true, kind: 'editorial-illustration', showsActualProduct: false, showsIllustratedProduct: true,
    subjectHash: generatedPhotoSubjectHash(previous, generated), sha256, width: 1080, height: 400,
    crop: {left: 0, top: 0, width: 1080, height: 400}, reviewedAt: generated.generatedAt, generation: generated,
    renderedDisclosure: {version: 2, sourceKind: 'generated-owned', label: 'Symbolbild', imageSha256: sha256,
      bounds: {left: 428, top: 320, width: 224, height: 54}},
    generatedVisualReview: {version: 1, model: 'gpt-6.2-astra', checkedAt: generated.generatedAt,
      imageSha256: sha256, inputHash, matchesSubject: true, specificEnough: true, noContradictions: true,
      cropComplete: true, labelReadable: true, notMisleading: true}};
  const cache = {version: 1, entries: {[generationKey]: {generationKey, inputHash, dealHash: photoDigest(previous.id),
    model, status: 'ready', generatedDealImage: generated, photoUrl, sha256, readyAt: generated.generatedAt}}};
  const auth = {ok: true, user_id: 'UBOTFIXTURE', bot_id: 'BBOTFIXTURE'};
  const old = {ts: previous.slackTs, thread_ts: previous.slackThreadTs, user: auth.user_id, bot_id: auth.bot_id,
    text: 'Bildvorschau nach Bearbeitung erneuert. Bitte die neue Deal-Nachricht in diesem Thread prüfen und dort ✅ setzen.',
    blocks: [], attachments: []};
  const current = {ts: newMessageTs, thread_ts: previous.slackThreadTs, user: auth.user_id, bot_id: auth.bot_id,
    text: `*COMMUNITY-EINSENDUNG*\n*1. ${previous.title}*\n🏷️ Marke/Restaurant: ${previous.brand}\n📍 Ort: Wien\n🗓️ Gültigkeit laut Text: ${previous.expiresOriginal}\n🧭 Kategorie: events | Typ: gratis\n🔗 Direktlink: <${previous.url}>\n🆔 Deal-ID: ${previous.id}\n📝 ${previous.description}\nBitte Foto und Angebot prüfen und diese neue Nachricht mit ✅ freigeben.`,
    attachments: [{blocks: [{type: 'image', image_url: photoUrl, alt_text: 'Fixture Symbolbild'}]}],
    reactions: [{name: 'white_check_mark', count: 1, users: ['PRIVATE_CURRENT_REVIEWER']}]};
  return {previous, newMessageTs, auth, messages: [old, current], cache, review, bytes, now};
}

test('exact owned card plus immutable cached image reconstructs only an unapproved receipt', () => {
  const input = fixture(), before = clone(input.previous);
  const {next, proof} = planCommunityPhotoRecovery(input);
  assert.equal(next.slackTs, newMessageTs);
  assert.equal(next.pendingDealImage.slackMessageTs, newMessageTs);
  assert.equal(next.pendingDealImage.supersedesSlackMessageTs, before.slackTs);
  assert.equal(next.pipelineLifecycle.manualDecision, '');
  assert.equal(next.pipelineLifecycle.manualDecisionAt, '');
  assert.equal(next.pipelineLifecycle.manualDecisionUser, '');
  for (const key of ['approvedAt', 'approvedDealImage', 'approvalBlock', 'communityDateReview']) assert.equal(next[key], undefined);
  assert.ok(dealImagePreviewBlock(next, {enabled: true, now}));
  assert.deepEqual(input.previous, before);
  assert.equal(proof.newApprovalCreated, false);
  assert.doesNotMatch(JSON.stringify(proof), /PRIVATE_|Eintritt frei|Fixture Veranstalter|image_url|reactions/);
  assert.equal(planCommunityPhotoRecovery(input).proof.digest, proof.digest);
});

test('identity, ambiguity, edited card and reaction contradictions refuse instead of inventing approval', () => {
  const mutations = [
    f => {f.auth.user_id = 'OTHER';}, f => {f.messages[1].bot_id = 'OTHER';},
    f => {f.messages[0].user = 'OTHER';}, f => {f.messages[1].thread_ts = '1796039400.000001';},
    f => {f.messages[1].edited = {ts: newMessageTs};},
    f => {f.messages[1].reactions = [];}, f => {f.messages[1].reactions.push({name: 'x', count: 1});},
    f => {f.messages.push({...clone(f.messages[1]), ts: '1796052767.000001'});},
    f => {f.messages[0].text = 'Unrelated original text';}, f => {f.messages[0].blocks = [{type: 'image'}];},
    f => {f.messages[1].text = f.messages[1].text.replace(f.previous.title, 'A different concert');},
    f => {f.messages[1].text = f.messages[1].text.replace(f.previous.url, 'https://other.example/offer');},
    f => {f.previous.description = 'Different conditions';}, f => {f.previous.pipelineLifecycle.manualDecision = 'rejected';},
    f => {f.previous.slackFormEditTs = '1796052767.000001';}, f => {f.previous.slackEditedAt = '2026-11-30T16:00:00Z';},
    f => {f.messages[1].text = f.messages[1].text.replace('Ort: Wien', 'Ort: Graz');},
    f => {f.messages[1].text = f.messages[1].text.replace('12.12.2026', '13.12.2026');},
    f => {f.previous.pendingDealImage = {};}, f => {f.previous.pipelineLifecycle.publishedAt = now.toISOString();},
  ];
  for (const mutate of mutations) {const f = fixture(); mutate(f); assert.throws(() => planCommunityPhotoRecovery(f));}
});

test('only the exact Slack spelling of the superseded notice is normalized', () => {
  const f = fixture();
  f.messages[0].text = f.messages[0].text.replace('✅', ':white_check_mark:');
  assert.ok(planCommunityPhotoRecovery(f).next.pendingDealImage);
  f.messages[0].text = f.messages[0].text.replace(':white_check_mark:', ':x:');
  assert.throws(() => planCommunityPhotoRecovery(f), /old-card-not-superseded/);
});

function slackRichNotice() {
  const f = fixture();
  const [before, after] = f.messages[0].text.split('✅');
  f.messages[0].text = f.messages[0].text.replace('✅', ':white_check_mark:');
  f.messages[0].blocks = [{type: 'rich_text', block_id: 'slack-generated-block', elements: [
    {type: 'rich_text_section', elements: [{type: 'text', text: before},
      {type: 'emoji', name: 'white_check_mark', unicode: '2705'}, {type: 'text', text: after}]},
  ]}];
  return f;
}

test('Slack autogenerated rich_text must contain exactly the superseded notice', () => {
  const f = slackRichNotice();
  assert.ok(planCommunityPhotoRecovery(f).next.pendingDealImage);
  assert.equal(planCommunityPhotoRecovery(f).next.slackTs, newMessageTs);
});

const reverseObjectKeys = value => Array.isArray(value) ? value.map(reverseObjectKeys)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).reverse().map(([key, child]) => [key, reverseObjectKeys(child)])) : value;

test('proof binds semantic Slack content despite regenerated block IDs and nested JSON key order', () => {
  const f = slackRichNotice();
  f.messages[1].attachments[0].blocks[0].block_id = 'first-image-layout-id';
  const before = planCommunityPhotoRecovery(f).proof;
  f.messages[0].blocks[0].block_id = 'regenerated-notice-layout-id';
  f.messages[1].attachments[0].blocks[0].block_id = 'regenerated-image-layout-id';
  f.messages = reverseObjectKeys(f.messages);
  const after = planCommunityPhotoRecovery(f).proof;
  assert.equal(after.messageHash, before.messageHash);
  assert.equal(after.oldMessageHash, before.oldMessageHash);
  assert.equal(after.digest, before.digest);
});

test('semantic message proof still binds real text, links, images, owner and message identities', () => {
  for (const change of [
    f => {f.messages[1].attachments[0].blocks[0].alt_text += ' changed';},
    f => {f.messages[1].attachments[0].blocks.push({type: 'section', text: {type: 'mrkdwn', text: 'Changed card body'}});},
    f => {f.messages[1].attachments[0].blocks.push({type: 'actions', elements: [{type: 'button', action_id: 'stable-action', url: 'https://other.example/changed'}]});},
    f => {f.messages[1].client_msg_id = 'changed-message-identity';},
    f => {f.messages[1].user = 'OTHER_OWNER';},
    f => {f.messages[1].attachments[0].blocks[0].image_url = 'https://other.example/changed.jpg';},
  ]) {
    const f = slackRichNotice(), before = planCommunityPhotoRecovery(f).proof.digest;
    change(f);
    // Content rejected by a stricter identity/image guard cannot reach apply;
    // other visible changes must still produce a different expected proof.
    try {assert.notEqual(planCommunityPhotoRecovery(f).proof.digest, before);}
    catch (error) {if (error.code === 'ERR_ASSERTION') throw error; assert.ok(error instanceof Error);}
  }
});

test('superseded rich_text rejects hidden images, extra content and unsupported representations with safe diagnostics', () => {
  const mutations = [
    f => {f.messages[0].blocks.push({type: 'image', image_url: 'https://private.example/PRIVATE_IMAGE'});},
    f => {f.messages[0].blocks[0].accessory = {type: 'image', image_url: 'https://private.example/PRIVATE_IMAGE'};},
    f => {f.messages[0].blocks[0].elements[0].elements.push({type: 'text', text: 'PRIVATE_EXTRA_TEXT'});},
    f => {f.messages[0].blocks[0].elements[0].elements[1].name = 'x';},
    f => {f.messages[0].blocks[0].elements[0].elements[1].unicode = '274c';},
    f => {f.messages[0].blocks.push({type: 'section', text: {type: 'mrkdwn', text: 'PRIVATE_OTHER_TEXT'}});},
    f => {f.messages[0].attachments = [{text: 'PRIVATE_ATTACHMENT'}];},
    f => {f.messages[0].blocks[0].elements[0].elements[0].url = 'https://private.example/PRIVATE_HIDDEN';},
    f => {f.messages[0].blocks[0].elements[0].elements[0].type = 'PRIVATE_UNKNOWN_TYPE';},
  ];
  for (const mutate of mutations) {
    const f = slackRichNotice(); mutate(f);
    assert.throws(() => planCommunityPhotoRecovery(f), error => {
      assert.match(error.message, /old-card-not-superseded/);
      assert.equal(error.diagnostic.textMatches, true);
      assert.ok(Array.isArray(error.diagnostic.blockTypes));
      assert.equal(typeof error.diagnostic.attachmentCount, 'number');
      assert.equal(typeof error.diagnostic.imageCount, 'number');
      assert.doesNotMatch(JSON.stringify(error.diagnostic), /PRIVATE_|private\.example|Bildvorschau|UBOT|BBOT/);
      return true;
    });
  }
});

test('exact image URL, bytes, source identity and complete generated receipt remain required', () => {
  const mutations = [
    f => {f.messages[1].attachments[0].blocks[0].image_url = 'https://other.example/image.jpg';},
    f => {f.messages[1].attachments[0].blocks.push(clone(f.messages[1].attachments[0].blocks[0]));},
    f => {f.bytes = Buffer.from(f.bytes); f.bytes[f.bytes.length - 1] ^= 1;},
    f => {f.review.generatedVisualReview.matchesSubject = false;}, f => {f.review.revoked = true;},
    f => {f.review.renderedDisclosure.label = 'Photo';}, f => {f.review.generation.identityHash = 'b'.repeat(64);},
    f => {Object.values(f.cache.entries)[0].status = 'held';}, f => {Object.values(f.cache.entries)[0].dealHash = 'b'.repeat(64);},
    f => {Object.values(f.cache.entries)[0].readyAt = '2027-01-01T00:00:00Z';},
    f => {f.cache.entries['b'.repeat(64)] = clone(Object.values(f.cache.entries)[0]);},
  ];
  for (const mutate of mutations) {const f = fixture(); mutate(f); assert.throws(() => planCommunityPhotoRecovery(f));}
});

function onDisk(t) {
  const f = fixture(), directory = fs.mkdtempSync(path.join(os.tmpdir(), 'community-photo-recovery-'));
  t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
  const write = (name, value) => {
    const file = path.join(directory, name); fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, Buffer.isBuffer(value) ? value : JSON.stringify(value), {mode: 0o600});
  };
  write('.community-internal/queue.json', {deals: [f.previous, {id: 'untouched-public-fixture', title: 'Unchanged'}]});
  write('.community-internal/before.json', [f.previous]);
  write(`docs/assets/approved-deal-photos/${f.review.file}`, f.bytes);
  write(`reviews/deal-photos/${f.review.file}.json`, f.review);
  write('reviews/generated-deal-images.json', f.cache);
  write('docs/push-config.json', {referralApiBase: 'https://private.example'});
  let remote = clone(f.previous);
  const calls = [];
  const request = async (url, options = {}) => {
    const target = new URL(url); calls.push({url: target.href, method: options.method || 'GET', body: options.body});
    if (target.hostname === 'slack.com' && target.pathname === '/api/auth.test') return Response.json(f.auth);
    if (target.hostname === 'slack.com' && target.pathname === '/api/conversations.replies') return Response.json({ok: true, messages: f.messages});
    if (target.hostname === 'private.example' && target.pathname === '/api/deals/submissions/admin/review-state') {
      if (options.method === 'POST') {
        const body = JSON.parse(options.body); assert.equal(body.upserts.length, 1); assert.deepEqual(body.removes, []);
        remote = body.upserts[0]; return Response.json({ok: true, updated: 1});
      }
      return Response.json({ok: true, deals: [remote]});
    }
    assert.fail(`Forbidden network: ${target.hostname}${target.pathname}`);
  };
  const privateOptions = options => ({...options, apiBase: 'https://private.example', token: 'offline-private-token', now});
  const options = {root: directory, dealId: f.previous.id, newMessageTs, channel: 'CFIXTURE', token: 'offline-slack', request, now,
    readCurrent: (id, opts) => readCommunityPhotoQueueDeal(id, privateOptions(opts)),
    persist: (previous, next, opts) => persistCommunityPhotoReceipt(previous, next, privateOptions(opts))};
  return {...f, directory, write, calls, request, options, remote: () => remote, setRemote: value => {remote = value;}};
}

test('dry-run is read-only; apply uses only the existing single-row private checkpoint', async t => {
  const f = onDisk(t), original = fs.readFileSync(path.join(f.directory, '.community-internal/queue.json'), 'utf8');
  const proof = await recoverCommunityPhotoReceipt(f.options);
  assert.equal(proof.mode, 'dry-run'); assert.equal(proof.applied, false);
  assert.ok(f.calls.every(call => call.method === 'GET'));
  assert.equal(fs.readFileSync(path.join(f.directory, '.community-internal/queue.json'), 'utf8'), original);
  // A later Slack read may regenerate layout IDs and serialize nested keys in
  // a different order. The exact previously checked content still applies.
  f.messages[1].attachments[0].blocks[0].block_id = 'new-slack-layout-id';
  f.messages.splice(0, f.messages.length, ...reverseObjectKeys(f.messages));
  const applied = await recoverCommunityPhotoReceipt({...f.options, apply: true, expectedProof: proof.digest});
  assert.equal(applied.applied, true);
  assert.equal(applied.digest, proof.digest);
  assert.equal(f.calls.filter(call => call.method === 'POST').length, 1);
  assert.ok(f.calls.filter(call => call.url.startsWith('https://slack.com')).every(call => call.method === 'GET'));
  assert.equal(f.remote().slackTs, newMessageTs);
  assert.equal(f.remote().pipelineLifecycle.manualDecision, '');
  assert.equal(f.remote().pipelineLifecycle.manualDecisionUser, '');
  const stored = JSON.parse(fs.readFileSync(path.join(f.directory, '.community-internal/queue.json')));
  assert.deepEqual(stored.deals[1], {id: 'untouched-public-fixture', title: 'Unchanged'});
  assert.equal(fs.statSync(path.join(f.directory, '.community-internal/queue.json')).mode & 0o777, 0o600);
});

test('changed semantic content refuses apply with hash-only proof diagnostics', async t => {
  const f = onDisk(t), before = await recoverCommunityPhotoReceipt(f.options);
  f.messages[1].attachments[0].blocks[0].alt_text += ' PRIVATE_CHANGED_TEXT';
  await assert.rejects(recoverCommunityPhotoReceipt({...f.options, apply: true, expectedProof: before.digest}), error => {
    assert.match(error.message, /proof-changed/);
    const diagnostic = error.diagnostic;
    assert.equal(diagnostic.expectedDigest, before.digest);
    assert.match(diagnostic.actualDigest, /^[a-f0-9]{64}$/);
    assert.notEqual(diagnostic.actualDigest, before.digest);
    assert.equal(diagnostic.componentHashes.queueFingerprint, before.queueFingerprint);
    assert.notEqual(diagnostic.componentHashes.messageHash, before.messageHash);
    assert.equal(diagnostic.componentHashes.oldMessageHash, before.oldMessageHash);
    assert.ok(Object.values(diagnostic.componentHashes).every(value => /^[a-f0-9]{64}$/.test(value)));
    assert.doesNotMatch(JSON.stringify(diagnostic), /PRIVATE_|UBOT|BBOT|Eintritt|https?:|community:/);
    return true;
  });
  assert.ok(f.calls.every(call => call.method === 'GET'));
  assert.equal(f.remote().slackTs, f.previous.slackTs);
});

test('changed proof, concurrent queue update or incomplete Slack history cannot write', async t => {
  for (const scenario of ['proof', 'remote', 'local', 'pagination']) {
    const f = onDisk(t);
    const options = {...f.options, apply: true};
    if (scenario === 'proof') options.expectedProof = 'a'.repeat(64);
    if (scenario === 'remote') f.setRemote({...f.previous, distance: 'New human edit'});
    if (scenario === 'local') options.readCurrent = async () => {
      f.write('.community-internal/queue.json', {deals: [{...f.previous, title: 'New local edit'}]}); return f.previous;
    };
    if (scenario === 'pagination') options.request = async (url, init) => new URL(url).pathname.endsWith('/conversations.replies')
      ? Response.json({ok: true, messages: f.messages, has_more: true}) : f.request(url, init);
    await assert.rejects(recoverCommunityPhotoReceipt(options));
    assert.ok(f.calls.every(call => call.method === 'GET'));
  }
});

test('actual CLI defaults to dry-run and writes only a sanitized proof, with foreign model keys inert', t => {
  const f = onDisk(t);
  for (const folder of ['scripts', 'scraper', 'referrals-worker']) fs.cpSync(path.join(root, folder), path.join(f.directory, folder), {recursive: true});
  fs.copyFileSync(path.join(root, 'package.json'), path.join(f.directory, 'package.json'));
  const data = path.join(f.directory, 'offline-input.json');
  fs.writeFileSync(data, JSON.stringify({auth: f.auth, messages: f.messages, previous: f.previous}));
  const preload = path.join(f.directory, 'offline-network.mjs');
  fs.writeFileSync(preload, `import fs from 'node:fs'; const f=JSON.parse(fs.readFileSync(${JSON.stringify(data)}));
globalThis.fetch=async (url, options={})=>{
 if((options.method||'GET')!=='GET') throw Error('Read-only test forbids writes');
 const u=new URL(url);
 if(u.hostname==='slack.com'&&u.pathname==='/api/auth.test') return Response.json(f.auth);
 if(u.hostname==='slack.com'&&u.pathname==='/api/conversations.replies') return Response.json({ok:true,messages:f.messages});
 if(u.hostname==='private.example'&&u.pathname==='/api/deals/submissions/admin/review-state') return Response.json({ok:true,deals:[f.previous]});
 throw Error('Forbidden network');
};`);
  const result = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, 'scripts/recover-community-photo-receipt.mjs'], {
    cwd: f.directory, encoding: 'utf8', timeout: 5000,
    env: {...process.env, RECOVERY_APPLY: '', RECOVERY_EXPECTED_PROOF: '', RECOVERY_DEAL_ID: f.previous.id,
      RECOVERY_MESSAGE_TS: newMessageTs, RECOVERY_PROOF_PATH: 'output/recovery-proof.json', SLACK_CHANNEL_ID: 'CFIXTURE',
      SLACK_BOT_TOKEN: 'offline-slack', COMMUNITY_API_BASE: 'https://private.example', COMMUNITY_SYNC_TOKEN: 'offline-private',
      OPENAI_API_KEY: 'offline-foreign-model', SENTRY_DISABLED: '1', NODE_OPTIONS: ''}});
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const proof = JSON.parse(result.stdout);
  assert.equal(proof.applied, false); assert.equal(proof.mode, 'dry-run');
  assert.doesNotMatch(result.stdout + result.stderr, /PRIVATE_|Eintritt frei|offline-foreign|offline-slack/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.directory, 'output/recovery-proof.json'))), proof);
});
