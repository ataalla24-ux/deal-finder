import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isAstraEnrichmentActive } from '../scraper/ai-credit-budget.js';

const noon = '12:13', evening = '20:13';
const enrichmentSchedule = '37 5,8,11,14,17,20,23 17-20 11 *';
const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Vienna', year: 'numeric', month: '2-digit',
  day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

export function latestQualitySlot(now) {
  const p = Object.fromEntries(clock.formatToParts(now).map(part => [part.type, part.value]));
  const day = `${p.year}-${p.month}-${p.day}`;
  const time = `${p.hour}:${p.minute}`;
  if (time >= evening) return `${day}T${evening}`;
  if (time >= noon) return `${day}T${noon}`;
  const yesterday = new Date(Date.parse(day) - 86400000).toISOString().slice(0, 10);
  return `${yesterday}T${evening}`;
}

export function qualitySlotReceipt(previous, assigned, now) {
  const due = latestQualitySlot(now);
  return [previous, assigned].filter(value => typeof value === 'string'
    && /^\d{4}-\d{2}-\d{2}T(?:12:13|20:13)$/.test(value) && value <= due).sort().at(-1) || '';
}

export function viennaQualitySlot({now = new Date(), event = '', lastCompleted = '', schedule = '', creditPolicy} = {}) {
  if (event === 'schedule' && schedule === enrichmentSchedule) {
    const active = isAstraEnrichmentActive({ enabled: true, now: +now, policy: creditPolicy });
    return { run: active, slot: '', reason: active ? 'astra-enrichment' : 'grant-window-ended' };
  }
  if (event !== 'schedule') return {run:true,slot:'',reason:'on-change-or-manual'};
  const slot = latestQualitySlot(now);
  const complete = qualitySlotReceipt(lastCompleted, '', now) === slot;
  // A late or backup trigger picks only the newest due slot; never replay a backlog.
  return { run: !complete, slot, reason: complete ? 'already-completed' : 'due' };
}

// No separate API or dispatch. A completed main-branch intake can wake an
// already due slot. The upstream run supplies only its identity and clock,
// never its checkout, artifacts or inputs. Mirror the cheap job guard here.
export function validRecovery(run, repo, lane, now) {
  const started = new Date(run?.run_started_at);
  if (!repo || !Number.isFinite(+started) || +started > +now || +now - +started > 3 * 3600000
      || run.workflow_id !== 259203612 || run.head_repository?.full_name !== repo
      || run.path !== '.github/workflows/community-submissions.yml' || run.head_branch !== 'main'
      || run.conclusion !== 'success' || !['schedule','workflow_dispatch'].includes(run.event)) return false;
  // 09 UTC follows the 08:30 UTC validation. 12/20 UTC follow the Vienna
  // quality slots by at least 47 minutes, including both DST transitions.
  if (lane === 'validation') return started.getUTCHours() === 9 && validationSlot(started) === validationSlot(now);
  return lane === 'quality' && [12, 20].includes(started.getUTCHours())
    && latestQualitySlot(started) === latestQualitySlot(now);
}

function validationSlot(now) {
  const due = now.toISOString().slice(0, 10) + 'T08:30Z';
  return Date.parse(due) <= +now ? due : '';
}

function readReceipt(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

export function assignSlot({lane, env, root, now}) {
  const event = env.GITHUB_EVENT_NAME;
  const recovery = event === 'workflow_dispatch' && env.QUALITY_RECOVER_DUE_ONLY === 'true';
  if (event === 'workflow_run') {
    const payload = JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
    if (payload.action !== 'completed' || !validRecovery(payload.workflow_run, env.GITHUB_REPOSITORY, lane, now))
      return { run: false, slot: '', reason: 'outside-recovery-window' };
  }
  if (event !== 'workflow_run' && event !== 'schedule' && !recovery) {
    return viennaQualitySlot({event, now});
  }
  if (env.GITHUB_REF !== 'refs/heads/main') throw new Error('Scheduled recovery requires main');
  if (recovery && (env.QUALITY_REVIEW_ONLY === 'true' || env.QUALITY_DEAL_ID))
    throw new Error('Scheduled recovery cannot target one deal or a partial review');
  if (lane === 'quality') {
    const report = readReceipt(path.join(root, 'reviews/server-operations-report.json'));
    return viennaQualitySlot({event:'schedule', now, lastCompleted:report?.lastScheduledQualitySlot,
      schedule:event === 'schedule' ? env.QUALITY_EVENT_SCHEDULE : ''});
  }
  if (lane !== 'validation') throw new Error('Unknown quality lane');
  const slot = validationSlot(now);
  if (!slot) return { run: false, slot, reason: 'not-due' };
  const file = path.join(root, 'source-state/live-validation-slot.json');
  const prior = readReceipt(file);
  if (prior !== undefined && (!prior || prior.version !== 1 || typeof prior.slot !== 'string'
      || !/^\d{4}-\d{2}-\d{2}T08:30Z$/.test(prior.slot) || !Number.isFinite(Date.parse(prior.slot))
      || prior.slot > slot)) throw new Error('Invalid live validation receipt');
  // During rollout the previous workflow may already have produced today's
  // authenticated AI report. Do not start another six calls in that case.
  if (!prior) {
    const report = readReceipt(path.join(root, 'docs/live-deal-llm-review.json'));
    const producedAt = Date.parse(report?.producerSummary?.generatedAt);
    if (producedAt >= Date.parse(slot) && producedAt <= +now)
      return { run:false, slot, reason:'already-reviewed' };
  }
  if (prior?.slot === slot) return { run:false, slot, reason:'already-assigned' };
  // Persist only with the existing guarded maintenance commit while holding
  // deal-state-writer. The slow model stage starts afterwards. This receipt
  // records admission, never proof that every row passed the final audit.
  fs.writeFileSync(file, JSON.stringify({version:1, slot, runId:env.GITHUB_RUN_ID, event,
    assignedAt:now.toISOString()}, null, 2) + '\n');
  return { run:true, slot, reason:'due' };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = assignSlot({lane:process.argv[2] || 'quality', env:process.env, root:process.cwd(), now:new Date()});
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `run=${result.run}\nslot=${result.slot}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
    `Quality admission: ${result.reason} (${result.slot || 'no scheduled slot'}).\n`);
  console.log(JSON.stringify(result));
}
