import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { assignSlot, validRecovery } from './vienna-quality-slot.mjs';

const repository = 'fixture/repo';
const scheduled = { GITHUB_REF:'refs/heads/main', GITHUB_REPOSITORY:repository, GITHUB_RUN_ID:'333', GITHUB_EVENT_NAME:'schedule' };
const manual = { ...scheduled, GITHUB_EVENT_NAME:'workflow_dispatch' };
const recover = { ...manual, QUALITY_RECOVER_DUE_ONLY:'true' };
const trusted = run_started_at => ({ workflow_id:259203612, head_branch:'main', head_repository:{full_name:repository},
  path:'.github/workflows/community-submissions.yml', event:'workflow_dispatch', conclusion:'success', run_started_at });
const workflow = file => fs.readFileSync(new URL('../.github/workflows/' + file + '.yml', import.meta.url), 'utf8');
const validation = workflow('validate-live-deals'), quality = workflow('server-deal-quality');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quality-recovery-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const put = (file, data) => fs.writeFileSync(path.join(root,file),JSON.stringify(data));
  for (const dir of ['docs','reviews','source-state']) fs.mkdirSync(path.join(root,dir));
  const check = (lane, when, env = scheduled) => assignSlot({lane,root,env,now:new Date(when)});
  const completion = (when, action = 'completed') => {
    put('event.json',{action,workflow_run:trusted(when)});
    return { ...scheduled, GITHUB_EVENT_NAME:'workflow_run', GITHUB_EVENT_PATH:path.join(root,'event.json') };
  };
  return { check, put, completion, receipt:path.join(root,'source-state/live-validation-slot.json') };
}

test('trusted recovery accepts only fresh successful main intake runs in the respective bounded windows', () => {
  const run = trusted('2026-12-28T09:08:55Z'), now = new Date('2026-12-28T09:10:00Z');
  for (const patch of [{workflow_id:1},{head_branch:'feature'},{path:'other.yml'},{conclusion:'cancelled'},
    {head_repository:{full_name:'fork/repo'}},{head_repository:null},{event:'pull_request'},{event:'workflow_run'},
    {run_started_at:'invalid'},{run_started_at:'2026-12-27T09:08:55Z'},{run_started_at:'2026-12-28T09:10:01Z'}]) {
    assert.equal(validRecovery({...run,...patch}, repository,'validation',now),false);
  }
  assert.equal(validRecovery(run,repository,'validation',now),true);
  assert.equal(validRecovery({...run,event:'schedule'},repository,'validation',now),true);
  assert.equal(validRecovery(run,repository,'quality',now),false);
  assert.equal(validRecovery(run,repository,'validation',new Date(+now+3*3600000)),false);
});

test('one validation admission across primary, late schedule, manual recovery and duplicate intake events', t => {
  for (const first of ['schedule','workflow_run','workflow_dispatch']) {
    const {check, completion, receipt} = fixture(t);
    const wake = completion('2026-12-28T09:08:55Z');
    const events = {schedule:scheduled, workflow_run:wake, workflow_dispatch:recover};
    const due = env => check('validation','2026-12-28T09:10:00Z',env);
    assert.deepEqual(due(events[first]), {run:true, slot:'2026-12-28T08:30Z', reason:'due'});
    const original = fs.readFileSync(receipt,'utf8');
    assert.equal(JSON.parse(original).event,first);
    for (const event of Object.values(events)) assert.equal(due(event).run,false);
    assert.equal(check('validation','2026-12-28T17:10:00Z').run,false);
    assert.equal(due({...manual,QUALITY_REVIEW_ONLY:'true'}).slot,'');
    assert.equal(due(manual).run,true);
    assert.equal(fs.readFileSync(receipt,'utf8'),original);
    assert.equal(check('validation','2026-12-29T08:29:59Z').run,false);
    assert.equal(check('validation','2026-12-29T08:30:00Z').run,true);
  }
});

test('rollout, wrong events, malformed receipts and conflicting modes cannot duplicate expensive work', t => {
  const {check, completion, put, receipt} = fixture(t);
  const due = env => check('validation','2026-12-28T09:20:00Z',env);
  assert.equal(due(completion('2026-12-28T09:08:55Z','requested')).run,false);
  assert.throws(() => due({...recover,QUALITY_REVIEW_ONLY:'true'}),/partial review/);
  assert.throws(() => check('quality','2026-12-28T12:10:00Z',{...recover,QUALITY_DEAL_ID:'example'}),/one deal/);
  assert.throws(() => due({...recover,GITHUB_REF:'refs/heads/feature'}),/requires main/);
  put('docs/live-deal-llm-review.json',{producerSummary:{generatedAt:'2026-12-28T09:00:00Z',status:'degraded'}});
  assert.equal(due(recover).reason,'already-reviewed');
  assert.equal(fs.existsSync(receipt),false);
  for (const record of [null, {}, {version:1,slot:'2099-12-28T08:30Z'}]) {
    put('source-state/live-validation-slot.json',record);
    assert.throws(() => due(recover),/Invalid live validation receipt/);
  }
});

test('Vienna recovery reuses the actual local slot across DST, no past backlog or grant replay', t => {
  const {check, put, completion} = fixture(t);
  for (const day of ['2026-12-28','2027-03-28','2027-10-31']) {
    for (const hour of ['12','20']) {
      const wake = completion(day+'T'+hour+':08:55Z');
      const due = env => check('quality',day+'T'+hour+':09:55Z',env);
      const slot = day+'T'+hour+':13';
      assert.deepEqual(due(wake),{run:true,slot,reason:'due'});
      put('reviews/server-operations-report.json',{lastScheduledQualitySlot:slot});
      for (const event of [scheduled,wake,recover]) assert.equal(due(event).run,false);
      for (const event of [manual,{...scheduled,GITHUB_EVENT_NAME:'push'}]) assert.deepEqual(due(event),
        {run:true,slot:'',reason:'on-change-or-manual'});
    }
  }
});

test('both writer paths are guarded before secrets, no changed cron, provider limits or publication gates', () => {
  for (const [source,hours] of [[quality,['12','20']], [validation,['09']]]) {
    assert.match(source,/workflow_run:\s+workflows: \['Community Deal Intake'\]\s+types: \[completed\]\s+branches: \[main\]/);
    for (const field of ["workflow_id == 259203612","head_repository.full_name == github.repository",
      "head_branch == 'main'", "path == '.github/workflows/community-submissions.yml'", "conclusion == 'success'",
      "event == 'schedule'", "event == 'workflow_dispatch'"]) assert.ok(source.includes('github.event.workflow_run.'+field));
    assert.deepEqual([...source.matchAll(/contains\(github\.event\.workflow_run\.run_started_at, 'T(\d\d):'\)/g)].map(m=>m[1]),hours);
    const job = source.split(source===quality?'\n  quality:\n':'\n  maintain-live-deals:\n')[1].split('\n  review-live-deals:\n')[0];
    assert.match(job,/group: deal-state-writer\s+cancel-in-progress: false\s+queue: max[\s\S]*ref: main[\s\S]*id: slot/);
    const steps = job.split('run: node scripts/vienna-quality-slot.mjs')[1].split('\n      - ').slice(1);
    assert.ok(steps.length > 10);
    for (const step of steps) assert.match(step,/if: [^\n]*steps\.(slot\.outputs\.run|photo-audit\.outcome)/,step.slice(0,100));
    assert.doesNotMatch(source,/gh workflow run|actions\/workflows\/.*dispatches|SLACK_BOT_TOKEN/);
  }
  assert.deepEqual(validation.match(/- cron: '[^']+'/g),["- cron: '30 8 * * *'"]);
  assert.deepEqual(quality.match(/- cron: '[^']+'/g),["- cron: '13 12,20 * * *'","- cron: '43 14,22 * * *'","- cron: '37 5,8,11,14,17,20,23 17-20 11 *'"]);
  assert.match(validation,/commit-generated\.mjs[^\n]*source-state\/live-validation-slot\.json/);
  assert.equal((validation.match(/needs\.maintain-live-deals\.outputs\.run == 'true'/g)||[]).length,2);
  assert.match(validation,/DEAL_REVIEW_CHUNK_SIZE: '8'\s+DEAL_REVIEW_MAX_BATCHES: '6'/);
  assert.match(validation,/report\.freshnessMet !== true \|\| report\.status !== 'complete'/);
  assert.match(workflow('pages-publication'),/!\(github\.event\.workflow_run\.conclusion == 'skipped' &&\s+\(github\.event\.workflow_run\.workflow_id == 409153225 \|\| github\.event\.workflow_run\.workflow_id == 258132813\)\)/);
});
