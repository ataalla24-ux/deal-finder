import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const yaml = fs.readFileSync(new URL('../.github/workflows/pending-deal-edit.yml',import.meta.url),'utf8');
const step = yaml.split('Advance verified draft baseline before photo refresh')[1].split('      - name: Refresh edited')[0];
const code = step.split("<<'JS'\n")[1].split('\n          JS')[0].replace(/^          /gm,'');
const file = 'docs/deals-pending-all.json';
test('every successful draft save advances the baseline before Slack writes',()=>{
  assert.doesNotMatch(step,/\bif:/);
  assert.match(step,/id: baseline[\s\S]*git fetch --no-tags origin main/);
  assert.match(yaml,/Save refreshed Slack draft\s+if: always\(\) && steps.baseline.outcome == 'success'/);
  assert.ok(yaml.indexOf('name: Save draft') < yaml.indexOf('id: baseline'));
  assert.doesNotMatch(code,/--hard/);
});

function local(t,mode) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'pending-save-'));
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  const cwd=fs.realpathSync(tmp);
  const env = {...process.env,GITHUB_ACTIONS:'true',GITHUB_WORKSPACE:cwd};
  for(const name of ['GIT_INDEX_FILE','GIT_DIR','GIT_WORK_TREE']) delete env[name];
  const git=(...args)=>execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.test',
    '-c','commit.gpgSign=false','-c','core.hooksPath=/dev/null',...args],{cwd,env,encoding:'utf8'}).trim();
  const write=(f,v)=>fs.writeFileSync(path.join(cwd,f),v);
  git('init','-q');
  fs.mkdirSync(path.join(cwd,'docs'));
  write(file,'old');write('code','stable');
  git('add','.');git('commit','-qm','initial');
  const original=git('rev-parse','HEAD');
  write(file,mode==='race'?'concurrent':'saved');
  if (mode==='code') write('code','changed');
  git('commit','-qam','saved by temporary index');
  const published=git('rev-parse','HEAD');
  git('update-ref','refs/remotes/origin/main',published);
  git('switch','--quiet','--detach',original);
  write(file,'saved');
  if(mode==='dirty') write('code','unrelated');
  write('scratch','must survive');
  if(mode==='user') delete env.GITHUB_ACTIONS;
  const result=spawnSync(process.execPath,['--input-type=module','-'],{input:code,cwd,env,encoding:'utf8'});
  assert.equal(fs.readFileSync(path.join(cwd,'scratch'),'utf8'),'must survive');
  assert.equal(fs.readFileSync(path.join(cwd,file),'utf8'),'saved');
  assert.equal(fs.readFileSync(path.join(cwd,'code'),'utf8'),mode==='dirty'?'unrelated':'stable');
  return {result,git,write,original,published};
}
test('an exact saved queue becomes HEAD, so the second save only contains the preview',t=>{
  const {result,git,write,published}=local(t,'normal');
  assert.equal(result.status,0,result.stderr);
  assert.equal(git('rev-parse','HEAD'),published);
  assert.equal(git('diff','--name-only','HEAD'),'');
  write(file,'refreshed');
  assert.equal(git('diff','--name-only','HEAD'),file);
  assert.equal(git('show','HEAD:'+file),'saved');
});
for (const mode of ['race','dirty','code','user']) test('stop without overwriting files or advancing HEAD on '+mode,t=>{
  const {result,git,original}=local(t,mode);
  assert.notEqual(result.status,0);
  assert.match(result.stderr,/Published draft differs|Unexpected edits|New upstream inputs|Disposable Actions checkout required/);
  assert.equal(git('rev-parse','HEAD'),original);
});
