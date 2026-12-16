import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {generatedPhotoInputHash} from './deal-photo-contract.mjs';
import {dealImagePreviewBlock} from '../scraper/deal-image-pilot.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { activeCommunityRecord, communityId, communityExpiry } from '../referrals-worker/src/community-review-state.js';
import { privateCommunityRow } from './community-public-boundary.mjs';
export { privateCommunityRow };

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, '.community-internal');
const publicQueue = path.join(root, 'docs/deals-pending-all.json');
const privateQueue = path.join(dir, 'queue.json');
const privateIntake = path.join(dir, 'intake.json');
const snapshot = path.join(dir, 'before.json');

function read(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function write(file, value) {
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(temporary, file);
}

// Delivery marks its normalized card new, while approval derives the flag
// from its age. This display flag alone must not rewrite private KV records
// on alternating runs. Photo fingerprints stay strict over every field.
function reviewFingerprint({isNew, ...record}) {
  // Approval supplies {} for absent Vienna evidence. Delivery omits it.
  // Compare only these two empty representations alike. Never strip real
  // evidence, invalid values or the payload of a substantive update.
  const evidence = record.viennaEvidence;
  if (evidence && typeof evidence === 'object' && Object.getPrototypeOf(evidence) === Object.prototype
      && Object.keys(evidence).length === 0) delete record.viennaEvidence;
  return communityPhotoQueueFingerprint(record);
}

export function reviewDiff(before, after, now = Date.now()) {
  const current = new Map(after.filter(row => activeCommunityRecord(row, now + 90000)).map(row => [row.id, row]));
  const previous = new Map(before.map(row => [row.id, row]));
  return {
    upserts: [...current.values()].filter(row => !previous.has(row.id)
      || reviewFingerprint(row) !== reviewFingerprint(previous.get(row.id))),
    removes: [...previous.keys()].filter(id => !current.has(id)),
  };
}

async function request(scope, body, options = {}) {
  const config = options.apiBase ? {} : read(path.join(options.root || root, 'docs/push-config.json'));
  const base = options.apiBase || process.env.COMMUNITY_API_BASE || config.referralApiBase;
  const token = options.token || process.env.COMMUNITY_SYNC_TOKEN;
  if (!base || !token) throw new Error('Missing community service configuration');
  const target = new URL('/api/deals/submissions/admin/review-state', base);
  if (target.protocol !== 'https:') throw new Error('Community API requires HTTPS');
  target.searchParams.set('scope', scope);
  const response = await (options.request || fetch)(target, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined, redirect: 'error', signal: AbortSignal.timeout(25000),
  });
  if (!response.ok) {
    const error = new Error(`Private community state HTTP ${response.status}`);
    // The Worker also uses 422 for a failed KV operation partway through a
    // batch. Never replay arbitrary 4xx responses, holds, or lost responses.
    if ([422,429,503].includes(response.status) && scope === 'queue' && body) {
      const failure = await response.json().catch(() => null);
      if (failure?.ok === false && failure.error === 'Community review update failed') {
        const reason = ['daily-limit','rate-limit','invalid-batch','expiration','storage','unknown'].includes(failure.reason)
          ? failure.reason : '';
        if (reason) error.message += ' (' + reason + ')';
        if (response.status === 422 && !response.headers?.has('retry-after')
          && !['daily-limit','rate-limit','invalid-batch','expiration'].includes(reason)) {
          error.code = 'COMMUNITY_QUEUE_UPDATE_FAILED';
        }
      }
    }
    throw error;
  }
  const json = await response.json();
  if (!json.ok) throw new Error('Private community state refused');
  return json;
}

async function get(scope, options) {
  const { deals } = await request(scope, undefined, options);
  if (!Array.isArray(deals) || deals.some(row => !privateCommunityRow(row) || !/^community:/.test(row.id))) {
    throw new Error('Unexpected private community state');
  }
  return deals;
}

const photoSlackTs = value => typeof value === 'string' && /^\d{10}\.\d{6}$/.test(value);
const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().filter(key => value[key] !== undefined).map(key => [key, canonical(value[key])])) : value;
export const communityPhotoQueueFingerprint = row => createHash('sha256').update(JSON.stringify(canonical(row))).digest('hex');

export async function readCommunityPhotoQueueDeal(id, options = {}) {
  const matches = (await get('queue', options)).filter(row => row.id === id);
  if (matches.length !== 1) throw Error('Community photo queue identity unavailable');
  return matches[0];
}
function assertCommunityPhotoIdentity(previous, next) {
  if (!previous || !next || previous.pipelineLifecycle?.publishedAt || previous.approvedDealImage?.status === 'locked' || !privateCommunityRow(previous) || previous.id !== `community:${previous.submissionId}`
    || next.id !== previous.id || next.submissionId !== previous.submissionId || next.originSource !== 'community-submission'
    || !photoSlackTs(previous.slackTs) || next.slackThreadTs !== previous.slackThreadTs || !photoSlackTs(previous.slackThreadTs)) {
    throw Error('Invalid Community photo receipt identity');
  }
  if (generatedPhotoInputHash(previous) !== generatedPhotoInputHash(next)) throw Error('Community photo offer copy changed');
}
function checkpointLocalPhoto(row, options) {
  if (options.persistLocal === false) return;
  const localDir = path.join(options.root || root, '.community-internal');
  // Only update hydrated state. Never invent or replace another submission.
  for (const [name, isSnapshot] of [['queue.json', false], ['before.json', true]]) {
    const file = path.join(localDir, name);
    if (!fs.existsSync(file)) continue;
    const data = read(file), rows = isSnapshot ? data : data.deals;
    if (!Array.isArray(rows)) throw Error('Invalid local Community photo checkpoint state');
    const index = rows.findIndex(item => item.id === row.id);
    if (index < 0) continue;
    rows[index] = row;
    write(file, isSnapshot ? rows : {...data, deals: rows});
  }
}
async function savePhotoQueueRow(previous, replacement, options = {}) {
  const expected = communityPhotoQueueFingerprint(previous);
  if (options.expectedFingerprint && options.expectedFingerprint !== expected) throw Error('Community photo expected fingerprint conflicts with prior row');
  const latest = await readCommunityPhotoQueueDeal(previous.id, options);
  if (communityPhotoQueueFingerprint(latest) !== expected) throw Error('Community photo queue changed; retry from current state');
  const result = await request('queue', {upserts: [replacement], removes: []}, options);
  if (result.updated !== 1) throw Error('Community photo receipt write was not confirmed');
  const replacementHash = communityPhotoQueueFingerprint(replacement);
  const knownOldHashes = new Set([expected]);
  if (previous.communityPhotoRefresh?.status === 'prepared'
    && previous.communityPhotoRefresh.previousSlackTs === previous.slackTs
    && !replacement.communityPhotoRefresh
    && replacement.pendingDealImage?.supersedesSlackMessageTs === previous.slackTs) {
    const {communityPhotoRefresh, ...beforePreparation} = previous;
    knownOldHashes.add(communityPhotoQueueFingerprint(beforePreparation));
  }
  const wait = options.waitForPhotoReadback || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  for (const delay of [0, 1000, 4000, 12000]) {
    if (delay) await wait(delay);
    const confirmed = await readCommunityPhotoQueueDeal(previous.id, options);
    const hash = communityPhotoQueueFingerprint(confirmed);
    if (hash === replacementHash) {
      checkpointLocalPhoto(confirmed, options);
      return confirmed;
    }
    // The prepared intent and final receipt are two successive writes. A KV
    // read may still see the exact pre-preparation row. Never accept it as
    // success or repeat a write/send; unrelated changes still fail closed.
    if (!knownOldHashes.has(hash)) break;
  }
  throw Error('Community photo receipt readback changed or is not visible yet');
}

export async function prepareCommunityPhotoReceipt(previous, staged, clientMessageId, options = {}) {
  assertCommunityPhotoIdentity(previous, {...staged, slackThreadTs: previous.slackThreadTs});
  if (!dealImagePreviewBlock(staged, {enabled: true, now: options.now || new Date()})
    || !/^[a-f0-9-]{36}$/.test(clientMessageId)) throw Error('Community photo preparation is not bound to a valid preview');
  const {communityPhotoRefresh, ...draft} = staged;
  const row = {...previous, communityPhotoRefresh: {version: 1, status: 'prepared', previousSlackTs: previous.slackTs,
    clientMessageId, preparedAt: (options.now || new Date()).toISOString(), stagedDeal: draft}};
  return savePhotoQueueRow(previous, row, options);
}

export async function persistCommunityPhotoReceipt(previous, next, options = {}) {
  assertCommunityPhotoIdentity(previous, next);
  if (!photoSlackTs(next.slackTs) || next.slackTs === previous.slackTs
    || next.pendingDealImage?.slackMessageTs !== next.slackTs
    || next.pendingDealImage?.supersedesSlackMessageTs !== previous.slackTs
    || next.approvedAt || next.approvedDealImage || next.manualDecision || next.manualDecisionAt || next.manualDecisionUser
    || next.communityDateReview || next.communityApprovalIssue || next.pipelineLifecycle?.manualDecision || next.pipelineLifecycle?.publishedAt
    || !dealImagePreviewBlock(next, {enabled: true, now: options.now || new Date()})) {
    throw Error('Community photo receipt requires a new unapproved message and its exact image');
  }
  // Copy stays authoritative in the latest private row. This checkpoint only
  // changes photo delivery state; publishing remains behind the feed commit.
  const row = {...previous};
  for (const key of ['communityPhotoRefresh', 'approvedAt', 'approvedDealImage', 'approvalBlock', 'photoUrl', 'imageApprovalContextHash',
    'pendingDealImage', 'generatedDealImage', 'imagePreparationState', 'manualDecision', 'manualDecisionAt', 'manualDecisionUser',
    'communityApprovalIssue', 'communityDateReview']) delete row[key];
  for (const key of ['slackTs', 'pendingDealImage', 'generatedDealImage', 'imagePreparationState']) {
    if (next[key] !== undefined) row[key] = next[key];
  }
  row.slackFormEditTs = Number(previous.slackFormEditTs || 0) > Number(next.slackTs) ? previous.slackFormEditTs : next.slackTs;
  row.imageApprovalRequired = true;
  row.pipelineLifecycle = {...previous.pipelineLifecycle, ...next.pipelineLifecycle, stage: 'slack-sent',
    manualDecision: '', manualDecisionAt: '', manualDecisionUser: '', publishedAt: ''};
  return savePhotoQueueRow(previous, row, options);
}

async function retryQueueBatch(batch, before, options) {
  const ids = [...batch.upserts.map(row => row.id), ...batch.removes];
  if (new Set(ids).size !== ids.length || ids.some(id => !communityId(id) || id !== `community:${communityId(id)}`)) {
    throw Error('Invalid private queue batch; recovery stopped');
  }
  await (options.wait || (ms => new Promise(resolve => setTimeout(resolve, ms))))(2500);
  const current = await get('queue', options);
  for (const id of ids) {
    const original = before.filter(row => row.id === id);
    const visible = current.filter(row => row.id === id);
    const intended = batch.upserts.find(row => row.id === id);
    if (original.length !== 1 || visible.length > 1) throw Error('Private queue identity changed; recovery stopped');
    if (!intended && !visible.length) continue;
    // Do not resurrect missing rows, overwrite edits, or extend retention.
    const hash = visible.length && communityPhotoQueueFingerprint(visible[0]);
    if (!hash || (hash !== communityPhotoQueueFingerprint(original[0])
        && (!intended || hash !== communityPhotoQueueFingerprint(intended)))
        || (intended && (communityExpiry(original[0]) !== communityExpiry(intended)
          || !activeCommunityRecord(intended, Date.now() + 90000)))) {
      throw Error('Private queue changed or expired; recovery stopped');
    }
  }
  // Seeing the intended row alone does not confirm its cleanup receipts.
  // The Worker skips unchanged KV rows and completes any missing receipts.
  const removes = batch.removes.filter(id => current.some(row => row.id === id));
  if (!batch.upserts.length && !removes.length) return {updated: 0};
  return request('queue', {...batch, removes}, options);
}

async function save(scope, changes, options = {}) {
  let canRecover = scope === 'queue' && Array.isArray(options.approvalSnapshot);
  for (const name of ['upserts', 'removes']) {
    for (let i = 0; i < changes[name].length; i += 6) {
      const batch = changes[name].slice(i, i + 6);
      const body = { upserts: [], removes: [], [name]: batch };
      let result;
      try {
        result = await request(scope, body, options);
      } catch (error) {
        if (!canRecover || error.code !== 'COMMUNITY_QUEUE_UPDATE_FAILED') throw error;
        canRecover = false; // One reconciliation for this entire approval run.
        options.report?.({event: 'reconcile', operation: name, count: batch.length});
        result = await retryQueueBatch(body, options.approvalSnapshot, options);
      }
      if (name === 'upserts' && result.updated !== batch.length) throw new Error('Private community write was incomplete');
    }
  }
}

// Diagnose repeated checks without logging identifiers, values or arbitrary
// field names. These counts are never used to decide which changes to save.
function summarizeQueueChecks(before, changes) {
  const prior = new Map(before.map(row => [row.id, row]));
  let rechecked = 0, rotated = 0, other = 0;
  for (const row of changes.upserts) {
    const old = prior.get(row.id);
    if (!old?.approvalBlock || !row.approvalBlock) { other++; continue; }
    const probe = {...row, approvalBlock: {...row.approvalBlock,
      lastRetryAttemptAt: old.approvalBlock.lastRetryAttemptAt}};
    if (reviewFingerprint(old) === reviewFingerprint(probe)) { rotated++; continue; }
    probe.approvalBlock.checkedAt = old.approvalBlock.checkedAt;
    if (row.pipelineLifecycle && old.pipelineLifecycle) probe.pipelineLifecycle = {
      ...row.pipelineLifecycle, manualDecisionAt: old.pipelineLifecycle.manualDecisionAt,
    };
    if (reviewFingerprint(old) === reviewFingerprint(probe)) rechecked++;
    else other++;
  }
  return {rechecked, rotated, other};
}

export async function saveApprovalQueue(before, after, options = {}) {
  const changes = reviewDiff(before, after);
  const counts = {upserts: changes.upserts.length, removes: changes.removes.length};
  options.report?.({event: 'planned', ...counts});
  options.reportChecks?.(summarizeQueueChecks(before, changes));
  await save('queue', changes, {...options, approvalSnapshot: before});
  options.report?.({event: 'completed', ...counts});
}

async function main(action) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (action === 'verify') {
    const [queue, intake, receipts] = await Promise.all([get('queue'), get('intake'), request('receipts')]);
    if (!Array.isArray(receipts.timestamps)) throw new Error('Invalid retention response');
    console.log(`Authorized private read: ${queue.length} queue records, ${intake.length} intake records, ${receipts.timestamps.length} cleanup receipts due.`);
  } else if (action === 'load-intake') {
    write(privateIntake, { deals: await get('intake') });
  } else if (action === 'save-intake') {
    const before = await get('intake');
    const after = read(privateIntake).deals;
    await save('intake', reviewDiff(before, after));
  } else if (action === 'hydrate' || action === 'hydrate-approval') {
    // Only delivery consumes the separate intake. Approval uses its second
    // private read slot exclusively for reconciling a refused queue write.
    const [queue, intake] = await Promise.all([get('queue'), action === 'hydrate' ? get('intake') : null]);
    const initial = read(publicQueue);
    write(privateQueue, { ...initial, deals: [...initial.deals.filter(row => !privateCommunityRow(row)), ...queue] });
    if (intake) write(privateIntake, { deals: intake });
    write(snapshot, queue);
  } else if (['persist', 'stage-public', 'save-queue'].includes(action)) {
    const before = read(snapshot);
    const result = read(privateQueue);
    if (action === 'save-queue') await saveApprovalQueue(before, result.deals.filter(privateCommunityRow), {
      report: event => {
        if (event.event==='reconcile' && process.env.GITHUB_OUTPUT)
          fs.appendFileSync(process.env.GITHUB_OUTPUT,'private_reads_exhausted=true\n');
        console.log('Private review queue ' + JSON.stringify(event));
      },
      reportChecks: counts => console.log('Private review checks ' + JSON.stringify(counts)),
    });
    if (action === 'persist') await save('queue', reviewDiff(before, result.deals.filter(privateCommunityRow)));
    const deals = result.deals.filter(row => !privateCommunityRow(row));
    if (action !== 'save-queue' && JSON.stringify(read(publicQueue).deals) !== JSON.stringify(deals)) {
      write(publicQueue, { ...result, deals, totalDeals: deals.length });
    }
  } else if (action === 'prune-slack') {
    const { timestamps } = await request('receipts');
    const channel = process.env.SLACK_CHANNEL_ID;
    const token = process.env.SLACK_BOT_TOKEN;
    if (!Array.isArray(timestamps) || !/^[CG][A-Z0-9]+$/.test(channel || '') || !token) throw new Error('Missing Slack cleanup configuration');
    const removed = [];
    let failed = 0;
    for (const ts of timestamps) {
      if (!/^\d{10}\.\d{6}$/.test(ts)) throw new Error('Invalid Slack cleanup timestamp');
      try {
        const response = await fetch('https://slack.com/api/chat.delete', {
          method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ channel, ts }), redirect: 'error', signal: AbortSignal.timeout(10000),
        });
        const payload = await response.json();
        if (response.ok && (payload.ok || payload.error === 'message_not_found')) removed.push(ts);
        else { failed++; if (response.status === 429) break; }
      } catch { failed++; }
    }
    for (let i = 0; i < removed.length; i += 15) {
      await request('receipts', { timestamps: removed.slice(i, i + 15) });
    }
    console.log(`Slack community cleanup: ${removed.length} confirmed absent; ${timestamps.length - removed.length} pending.`);
    if (failed) throw new Error('Community Slack cleanup incomplete; retry next run');
  } else throw new Error('Unknown private state action');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv[2]).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
