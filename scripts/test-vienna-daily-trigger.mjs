import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {allowedTrigger} from './vienna-daily-trigger.mjs';

const env={GITHUB_ACTIONS:'true',GITHUB_WORKFLOW:'Vienna Daily Websites',GITHUB_REF:'refs/heads/main',
  GITHUB_REPOSITORY:'ataalla24-ux/deal-finder',GITHUB_EVENT_NAME:'workflow_run'};
const event={action:'completed',workflow_run:{workflow_id:259203612,path:'.github/workflows/community-submissions.yml',
  head_repository:{full_name:env.GITHUB_REPOSITORY},head_branch:'main',event:'workflow_dispatch',
  status:'completed',conclusion:'success',name:'Community intake catch-up'}};

test('only the usual clock, manual run and trusted community completion may check a slot',()=>{
  for(const name of ['schedule','workflow_dispatch']) {
    assert.equal(allowedTrigger({...env,GITHUB_EVENT_NAME:name}),true);
    assert.equal(allowedTrigger(env,{...event,workflow_run:{...event.workflow_run,event:name}}),true);
  }
  for(const delta of [{workflow_id:2},{path:'.github/workflows/other.yml'},{head_repository:{}},
    {head_branch:'other'},{event:'pull_request'},{status:'in_progress'},{conclusion:'failure'},{conclusion:'cancelled'}])
    assert.equal(allowedTrigger(env,{...event,workflow_run:{...event.workflow_run,...delta}}),false);
  assert.equal(allowedTrigger(env,{...event,action:'requested'}),false);
  for(const delta of [{GITHUB_ACTIONS:'false'},{GITHUB_WORKFLOW:'Other'},{GITHUB_REF:'refs/heads/other'},
    {GITHUB_REPOSITORY:'fake/deal-finder'},{GITHUB_EVENT_NAME:'push'}])
    assert.equal(allowedTrigger({...env,...delta},event),false);
});

test('one-way clock has no provider secrets or follow-up dispatch and does not change ordinary discovery budgets',()=>{
  const workflow=f=>fs.readFileSync(new URL('../.github/workflows/'+f+'.yml',import.meta.url),'utf8');
  const daily=workflow('vienna-daily-websites'),central=workflow('daily-digest'),legacy=workflow('vienna-merchant-discovery');
  assert.match(daily,/workflow_id == 259203612/);
  assert.match(daily,/group: vienna-merchant-discovery/);
  assert.match(daily,/workflows: \['Community Deal Intake'\]/);
  assert.match(daily,/cron: '26 \* \* \* \*'/);
  assert.match(daily,/scripts\/vienna-daily-trigger.mjs/);
  const withoutStateKey=daily.replace(/^ +DISCOVERY_STATE_KEY: \$\{\{ secrets\.DISCOVERY_STATE_KEY \}\}$/gm,'');
  assert.doesNotMatch(withoutStateKey,/\bsecrets\b|SLACK_|OPENAI_|FIRECRAWL|gh workflow run|download-artifact|workflow_run\.head_sha|scraper\/slack-/i);
  assert.match(daily,/DISCOVERY_STATE_REQUIRED: '1'[^]*scripts\/discovery-work\.mjs preflight\s+node scripts\/vienna-daily\.mjs --run/);
  assert.doesNotMatch(central,/Vienna Daily Websites/);
  assert.match(central,/COMMUNITY_ONLY_DISPATCH != 'true'[^]*scripts\/vienna-daily.mjs --stage/);
  assert.match(legacy,/VIENNA_WEBSITE_BUDGET: '200'/);
});
