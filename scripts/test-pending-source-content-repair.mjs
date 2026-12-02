import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { pendingSourceRowHash, repairPendingSourceContent } from './repair-pending-source-content.mjs';
import { refreshPendingDealPhoto } from './refresh-pending-deal-photo.mjs';
import { dealImagePreviewBlock } from '../scraper/deal-image-pilot.js';
import { dealImageSubjectHash } from '../scraper/deal-image-subject.js';

const source = JSON.parse(fs.readFileSync(new URL('./fixtures/pending-hitomi-source-repair.json', import.meta.url)));
const now = new Date('2026-12-02T21:00:00Z');
const document = () => ({ deals: [{ id: 'keep-other', title: 'Unrelated' }, structuredClone(source)] });
const payload = (row = source, mode = 'merchant') => ({ mode, dealId: row.id,
  expectedHash: pendingSourceRowHash(row), expectedSlackTs: row.slackTs, expectedSourceUrl: row.url });

test('real Hitomi repair changes only the proven merchant and leaves old image approval invalid', async () => {
  const doc = document(), before = structuredClone(doc);
  assert.ok(dealImagePreviewBlock(source, { enabled: true, now }));
  const result = await repairPendingSourceContent(doc, payload(), { now });
  assert.deepEqual(result.changedFields, ['brand']);
  assert.deepEqual(doc.deals[0], before.deals[0]);
  assert.deepEqual(doc.deals[1], { ...before.deals[1], brand: 'Hitomi Naschmarkt' });
  assert.equal(dealImagePreviewBlock(doc.deals[1], { enabled: true, now }), null);
  await assert.rejects(repairPendingSourceContent(doc, payload(), { now }), /changed/);
});

test('stale, ambiguous, published, rejected or unproven rows cannot be repaired', async () => {
  for (const change of [
    row => { row.description += ' changed'; },
    row => { row.slackTs = '1796249999.000001'; },
    row => { row.url += '?changed=1'; },
  ]) {
    const doc = document(); change(doc.deals[1]); const before = structuredClone(doc);
    await assert.rejects(repairPendingSourceContent(doc, payload(), { now }), /changed/);
    assert.deepEqual(doc, before);
  }
  for (const change of [
    row => { row.pipelineLifecycle.manualDecision = 'rejected'; },
    row => { row.pipelineLifecycle.stage = 'manually-rejected'; },
    row => { row.rejectedAt = now.toISOString(); },
    row => { row.pipelineLifecycle.publishedAt = now.toISOString(); },
    row => { row.pipelineLifecycle.stage = 'published'; },
    row => { row.publishedAt = now.toISOString(); },
    row => { row.approvedDealImage = { status: 'locked' }; },
    row => { delete row.pendingDealImage; },
    row => { row.metaGraphCaption = 'Foodblog besucht Hitomi Naschmarkt'; },
    row => { row.url = 'https://www.instagram.com/reel/DIFFERENT/'; row.pendingDealImage.sourceURL = row.url; },
    row => { row.pendingDealImage.sourceURL = 'https://www.instagram.com/reel/DIFFERENT/'; },
    row => { row.pendingDealImage.offerId = 'different'; },
  ]) {
    const doc = document(); change(doc.deals[1]); const before = structuredClone(doc);
    await assert.rejects(repairPendingSourceContent(doc, payload(doc.deals[1]), { now }));
    assert.deepEqual(doc, before);
  }
  await assert.rejects(repairPendingSourceContent(document(), payload(), { now, liveDeals: [source] }), /protected/);
  const duplicated = document(); duplicated.deals.push(structuredClone(source));
  await assert.rejects(repairPendingSourceContent(duplicated, payload(), { now }), /exactly one/);
  await assert.rejects(repairPendingSourceContent(document(), { ...payload(), mode: 'arbitrary' }, { now }), /Unsupported/);
});

test('corrected merchant refresh keeps the exact image bytes but requires its new card own check', async () => {
  const doc = document();
  await repairPendingSourceContent(doc, payload(), { now });
  const row = doc.deals[1];
  const calls = [];
  const result = await refreshPendingDealPhoto(row, { now, enabled: true, token: 'test-only', channel: 'C_TEST',
    prepareImage: async draft => ({ ...draft, pendingDealImage: { ...source.pendingDealImage,
      subjectHash: dealImageSubjectHash(draft, source.pendingDealImage.key), sourceURL: draft.url,
      slackMessageTs: undefined, sentAt: undefined, preparedAt: now.toISOString() } }),
    request: async (target, init) => {
      const url = new URL(target); assert.equal(url.hostname, 'slack.com');
      assert.match(url.pathname, /\/chat\.(update|postMessage)$/);
      calls.push({ path: url.pathname, payload: JSON.parse(init.body) });
      return Response.json({ ok: true, ts: '1796245200.123456' });
    } });
  assert.equal(result.status, 'refreshed');
  assert.equal(result.deal.brand, 'Hitomi Naschmarkt');
  assert.equal(result.deal.pendingDealImage.sha256, source.pendingDealImage.sha256);
  assert.equal(result.deal.pendingDealImage.previewURL, source.pendingDealImage.previewURL);
  assert.notEqual(result.deal.slackTs, source.slackTs);
  assert.equal(result.deal.pendingDealImage.supersedesSlackMessageTs, source.slackTs);
  assert.equal(result.deal.pipelineLifecycle.manualDecision, '');
  assert.equal(result.deal.approvedAt, undefined);
  assert.equal(result.deal.approvedDealImage, undefined);
  assert.equal(calls.length, 2);
  assert.ok(calls[1].payload.text.includes('Hitomi Naschmarkt'));
  assert.ok(dealImagePreviewBlock(result.deal, { enabled: true, now }));
});

test('reviewed source callback cannot manufacture human or photo authority', async () => {
  const row = { ...structuredClone(source), id: 'g2-qbviee', pendingDealImage: { ...source.pendingDealImage, offerId: 'g2-qbviee' } };
  const doc = { deals: [row] };
  const before = structuredClone(doc);
  await assert.rejects(repairPendingSourceContent(doc, payload(row, 'mcflurry'), { now,
    prepareMcflurry: async input => ({ ...input, url: 'https://www.instagram.com/p/NEW/', approvedAt: now.toISOString() }) }), /protected field/);
  assert.deepEqual(doc, before);
});

test('manual repair workflow keeps AI off and ordinary edits unchanged', () => {
  const workflow = fs.readFileSync(new URL('../.github/workflows/pending-deal-edit.yml', import.meta.url), 'utf8');
  assert.match(workflow, /source_repair:[\s\S]*?type: boolean\s+default: false/);
  assert.match(workflow, /group: deal-state-writer/);
  assert.match(workflow, /node scripts\/repair-pending-source-content\.mjs[\s\S]*?else\s+node scripts\/apply-pending-deal-edit\.mjs/);
  assert.match(workflow, /OPENAI_API_KEY: \$\{\{ github.event.inputs.source_repair != 'true' && secrets.OPENAI_API_KEY \|\| '' \}\}/);
  assert.match(workflow, /FREEFINDER_GENERATED_DEAL_PHOTOS: '0'/);
  assert.match(workflow, /Confirm saved draft in Slack\s+if: inputs.source_repair != true/);
});
