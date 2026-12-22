import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {guardInstagramIntakePublication} from './guard-instagram-intake-publication.mjs';

const workflow=fs.readFileSync(new URL('../.github/workflows/meta-instagram-deals.yml',import.meta.url),'utf8');
const steps=workflow.split(/\n {6}- /).slice(1);
const commit=steps.find(s=>s.startsWith('name: Commit collector state'));
const gate=(step,values)=>Function('steps','inputs','always','cancelled',
  'return ('+step.match(/if: \$\{\{ (.+) \}\}/)[1]+')')(
    values,{},()=>true,()=>false);

test('saved-text validation skips external health and media setup and receives no provider keys',()=>{
  assert.match(workflow,/stored_text_only:\n +description:[^\n]+\n +type: boolean\n +default: false/);
  const evaluate=(step,inputs,values={})=>Function('steps','inputs','always','cancelled',
    'return ('+step.match(/if: \$\{\{ (.+) \}\}/)[1]+')')(values,inputs,()=>true,()=>false);
  for(const name of ['Refresh Instagram merchant registry','Prepare and calibrate isolated local media analysis',
    'Check Meta Instagram Graph token','Alert Slack about Meta Graph health','Inspect Instagram media OCR tools',
    'Install missing Instagram media OCR tools']) {
    const step=steps.find(s=>s.startsWith('name: '+name));
    assert.equal(evaluate(step,{stored_text_only:true,health_only:false},
      {meta_graph_health:{outputs:{ready:'true'}},media_tools:{outputs:{available:'false'}}}),false,name);
  }
  const collector=steps.find(s=>s.startsWith('name: Collect official Meta'));
  assert.equal(evaluate(collector,{stored_text_only:true,health_only:false},{meta_graph_health:{outputs:{}}}),true);
  assert.equal(evaluate(collector,{stored_text_only:false,health_only:false},{meta_graph_health:{outputs:{}}}),false);
  assert.equal(evaluate(collector,{stored_text_only:false,health_only:false},{meta_graph_health:{outputs:{ready:'true'}}}),true);
  for(const key of ['META_AD_LIBRARY_ACCESS_TOKEN','INSTAGRAM_ACCESS_TOKEN','OPENAI_API_KEY']) {
    const expression=collector.match(new RegExp('^ +'+key+': \\$\\{\\{ (.+) \\}\\}','m'))[1];
    const value=Function('inputs','secrets','return ('+expression+')');
    assert.equal(value({stored_text_only:true},{[key]:'TEST'}),'',key);
    assert.equal(value({stored_text_only:false},{[key]:'TEST'}),key==='OPENAI_API_KEY'?'':'TEST',key);
    assert.equal(value({validation_scan:true,stored_text_only:false},{[key]:'TEST'}),'TEST',key);
    assert.equal(value({validation_scan:true,stored_text_only:true},{[key]:'TEST'}),'',key);
  }
  assert.match(collector,/META_INSTAGRAM_BACKLOG_ONLY: \$\{\{ inputs\.stored_text_only && '1' \|\| '0' \}\}/);
});

test('a late final checkpoint failure requires the state guard before any progress commit',()=>{
  const guard=steps.find(s=>s.startsWith('name: Preserve provider holds'));
  assert.ok(steps.indexOf(guard)>steps.findIndex(s=>s.startsWith('name: Persist encrypted')));
  assert.ok(steps.indexOf(guard)<steps.indexOf(commit));
  assert.equal(gate(guard,{save_discovery:{outcome:'failure'}}),true);
  assert.equal(gate(guard,{save_discovery:{outcome:'success'}}),false);
  for(const outcome of ['failure','skipped','cancelled'])
    assert.equal(gate(commit,{save_discovery:{outcome:'failure'},guard_failed_intake:{outcome}}),false);
  assert.equal(gate(commit,{save_discovery:{outcome:'failure'},guard_failed_intake:{outcome:'success'}}),true);
  assert.equal(gate(commit,{save_discovery:{outcome:'success'},guard_failed_intake:{outcome:'skipped'}}),true);
  assert.match(guard,/node scripts\/guard-instagram-intake-publication\.mjs/);
  assert.doesNotMatch(guard,/continue-on-error|DISCOVERY_STATE_KEY|OPENAI_API_KEY/);
});

test('actual commit command excludes failed intake cursors and unverified candidates',()=>{
  const body=commit.split('run: |\n')[1].split('\n').map(line=>line.replace(/^ {10}/,'')).join('\n');
  function args(persisted,verified) {
    return execFileSync('bash',['-c','node() { printf "%s\\n" "$@"; };\n'+body],
      {encoding:'utf8',env:{...process.env,INTAKE_PERSISTED:String(persisted),CANDIDATES_VERIFIED:String(verified)}}).split('\n');
  }
  const failed=args(false,false),saved=args(true,true);
  assert.equal(failed.includes('docs/meta-instagram-scan-state.json'),false);
  assert.equal(failed.includes('docs/deals-pending-meta-instagram.json'),false);
  assert.equal(failed.includes('docs/instagram-graph-post-evidence.json'),false);
  assert.ok(failed.includes('docs/meta-instagram-state.json'));
  assert.ok(saved.includes('docs/meta-instagram-scan-state.json'));
  assert.ok(saved.includes('docs/deals-pending-meta-instagram.json'));
});

function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'instagram-publication-guard-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',['-c','gc.auto=0','-c','maintenance.auto=false',...args],{cwd:root,stdio:'pipe'});
  git('init','-q');fs.mkdirSync(path.join(root,'docs'));
  const previous={version:4,seenIds:{old:'2026-12-19T10:00:00Z'},acceptedSeenIds:{old:'2026-12-19T10:00:00Z'},
    mediaBacklog:[{item:{id:'1'},mediaQueuedAt:'2026-12-19T10:00:00Z'}],mediaEvidence:{},mediaLlmUsage:[]};
  const file=path.join(root,'docs/meta-instagram-state.json');
  fs.writeFileSync(file,JSON.stringify(previous));
  git('add','.');git('-c','user.name=Test','-c','user.email=test@example.test','commit','-qm','Baseline');
  return {root,file,previous};
}

test('the real final-step guard reads the immutable baseline and keeps actual model usage',t=>{
  const {root,file,previous}=fixture(t);
  const usage=[{at:'2026-12-20T10:00:00Z',calls:2}];
  fs.writeFileSync(file,JSON.stringify({...previous,seenIds:{...previous.seenIds,new:'2026-12-20T10:00:00Z'},
    acceptedSeenIds:{new:'2026-12-20T10:00:00Z'},mediaBacklog:[],mediaLlmUsage:usage}));
  const reportFile=path.join(root,'docs/meta-instagram-report.json');
  fs.writeFileSync(reportFile,JSON.stringify({status:'ok',discoveryWork:{open:1},totalDeals:2}));
  assert.deepEqual(guardInstagramIntakePublication({root,now:new Date('2026-12-20T10:01:00Z')}),
    {preserved:true,intakeProgressPublished:false});
  const result=JSON.parse(fs.readFileSync(file,'utf8'));
  assert.deepEqual(result.seenIds,previous.seenIds);
  assert.deepEqual(result.acceptedSeenIds,previous.acceptedSeenIds);
  assert.deepEqual(result.mediaBacklog,previous.mediaBacklog);
  assert.deepEqual(result.mediaLlmUsage,usage);
  const report=JSON.parse(fs.readFileSync(reportFile,'utf8'));
  assert.equal(report.status,'degraded');
  assert.equal(report.discoveryWork.publicationFailed,true);
  assert.equal(report.intakePublicationGuard.progressPublished,false);
  assert.equal(report.totalDeals,2,'diagnostic candidates must not be reclassified as deliveries');
});

test('malformed state and a symlink fail without replacing the evidence',t=>{
  const {root,file}=fixture(t);
  fs.writeFileSync(file,'[]');
  assert.throws(()=>guardInstagramIntakePublication({root}),/invalid-instagram-publication-state/);
  assert.equal(fs.readFileSync(file,'utf8'),'[]');
  const outside=path.join(root,'outside.json');fs.renameSync(file,outside);fs.symlinkSync(outside,file);
  assert.throws(()=>guardInstagramIntakePublication({root}),/invalid-instagram-publication-state/);
  assert.equal(fs.readFileSync(outside,'utf8'),'[]');
});
