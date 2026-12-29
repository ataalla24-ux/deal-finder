// Execute the composite action's Bash and Node snippets, without apt, root or network access.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const actionPath = path.resolve('.github/actions/coupon-tools');
const yaml = fs.readFileSync(path.join(actionPath,'action.yml'),'utf8');
const runs = yaml.split('      run: |\n').slice(1).map(block => block.split(/\n    - /)[0].replace(/^        /gm,''));
assert.equal(runs.length,3);
const bash = (program,options) => execFileSync('/bin/bash',['-eu','-o','pipefail','-c',program],
  {encoding:'utf8',timeout:10_000,...options});
function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(tmpdir(),'coupon-install-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}

function install(t, mode, missing = 'ffmpeg poppler-utils tesseract-ocr tesseract-ocr-deu tesseract-ocr-eng') {
  const dir = sandbox(t);
  const methods = `
    # Nothing can execute sudo, apt or timeout. The clock advances only in mocks.
    sudo() { exit 91; }
    apt-get() { exit 92; }
    mktemp() {
      [[ "$1" == /tmp/freefinder-coupon.XXXXXXXX.list ]] || exit 93
      printf '%s\\n' "$PWD/temp.list"
    }
    coupon_ubuntu_suite() {
      case "$MODE" in
        portable) return 1 ;;
        invalid) echo 'jammy main [trusted=yes]' ;;
        *) echo resolute ;;
      esac
    }
    timeout() {
      [[ "$3" == sudo && "$4" == apt-get ]] || exit 94
      printf '%s\\n' "$*" >> calls
      if [[ "$*" == *"Dir::Etc::sourcelist=$PWD/temp.list"* ]]; then
        [[ -s temp.list ]] || exit 95
        cat temp.list > checked
        if [[ "$*" == *" update "* ]]; then
          SECONDS=$((SECONDS+50))
          if [[ "$MODE" == archiveBad ]]; then return 100; fi
        fi
      elif [[ "$*" == *" update "* ]]; then
        SECONDS=$((SECONDS+50))
        if [[ "$MODE" == stale ]]; then return 100; fi
      elif [[ "$*" == *" --download-only "* ]]; then
        case "$MODE" in
          healthy) SECONDS=$((SECONDS+8)) ;;
          late) SECONDS=$((SECONDS+230)); return 124 ;;
          *) SECONDS=$((SECONDS+75)); return 124 ;;
        esac
      fi
      if [[ "$*" == *" install "* && "$MODE" == broken ]]; then return 100; fi
      return 0
    }
  `;
  const program = runs[1].replace('source "$GITHUB_ACTION_PATH/install.sh"',line=>line+'\n'+methods);
  const output = bash(program,{cwd:dir,env:{PATH:'/usr/bin:/bin',MODE:mode,
    GITHUB_ACTION_PATH:actionPath,MISSING_COUPON_PACKAGES:missing}});
  const read = name => fs.existsSync(path.join(dir,name)) ? fs.readFileSync(path.join(dir,name),'utf8') : '';
  const calls = read('calls').trim().split('\n').filter(Boolean);
  for (const call of calls) {
    assert.match(call,/sudo apt-get .*AllowWeakRepositories=false .*AllowInsecureRepositories=false .*AllowDowngradeToInsecureRepositories=false .*AllowUnauthenticated=false/);
    assert.doesNotMatch(call,/allow-unauthenticated|--force-yes|--allow-insecure|trusted=yes/);
  }
  assert.ok(!fs.existsSync(path.join(dir,'temp.list')), 'temporary source must be removed');
  return {calls,source:read('checked'),output};
}

test('healthy mirror uses a download-only phase and the regular local apt cache', t => {
  const {calls,source} = install(t,'healthy','tesseract-ocr-deu');
  assert.equal(calls.length,3);
  assert.match(calls[0],/60s sudo apt-get .*update -qq$/);
  assert.match(calls[1],/75s sudo apt-get .*--download-only install -y --no-install-recommends tesseract-ocr-deu$/);
  assert.match(calls[2],/22[0-7]s sudo apt-get .*install -y --no-install-recommends tesseract-ocr-deu$/);
  assert.doesNotMatch(calls[2],/--download-only|Dir::Etc/);
  assert.equal(source,'');
});

test('stalled Azure mirror leaves time for an official signed archive and bounded installation', t => {
  for (const mode of ['stalled','stale']) {
    const {calls,source} = install(t,mode);
    assert.equal(calls.length,4);
    assert.equal(source,['resolute','resolute-updates','resolute-security'].map(suite =>
      'deb [signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] https://archive.ubuntu.com/ubuntu '+suite+' main universe\n').join(''));
    for (const call of calls.slice(2)) {
      assert.match(call,/Dir::Etc::sourcelist=.*temp.list .*Dir::Etc::sourceparts=- .*List-Cleanup=false .*Error-Mode=any .*Languages=none/);
    }
    assert.match(calls[2],/50s sudo apt-get .*update -qq$/);
    assert.match(calls[3],/1(?:0[5-9]|10)s sudo apt-get .*install -y --no-install-recommends ffmpeg poppler-utils tesseract-ocr tesseract-ocr-deu tesseract-ocr-eng$/);
  }
});

test('bad mirror metadata never selects the new source, late or failed setups defer to the runtime probe', t => {
  const bad = install(t,'archiveBad');
  assert.equal(bad.calls.length,4);
  assert.doesNotMatch(bad.calls[3],/Dir::Etc/);
  assert.match(bad.output,/archive index unavailable/);
  const late = install(t,'late');
  assert.equal(late.calls.length,2);
  assert.match(late.output,/setup incomplete/);
  assert.match(install(t,'broken').output,/setup incomplete/);
});

test('no guessed suites, injected options, or apt invocations for an empty inventory', t => {
  for (const mode of ['portable','invalid']) {
    const {calls,source} = install(t,mode);
    assert.equal(calls.length,2);
    assert.match(calls[1],/240s sudo apt-get .*install -y/);
    assert.equal(source,'');
  }
  for (const packages of ['','ffmpeg --allow-unauthenticated','not-a-coupon-package'])
    assert.equal(install(t,'healthy',packages).calls.length,0);
});

function inventory(t) {
  const dir = sandbox(t);
  for (const sub of ['scripts','docs','bin']) fs.mkdirSync(path.join(dir,sub));
  for (const file of ['coupon-tools-preflight.mjs','community-public-boundary.mjs'])
    fs.copyFileSync(path.join('scripts',file),path.join(dir,'scripts',file));
  fs.symlinkSync(process.execPath,path.join(dir,'bin/node'));
  const env = {PATH:path.join(dir,'bin'),GITHUB_OUTPUT:path.join(dir,'out'),
    GITHUB_ENV:path.join(dir,'capability'),GITHUB_STEP_SUMMARY:path.join(dir,'summary')};
  function request(rows,target='',force=false,live=[]) {
    for (const [file,deals] of [['deals-pending-all',rows],['deals',live]])
      fs.writeFileSync(path.join(dir,'docs',file+'.json'),JSON.stringify({deals}));
    fs.writeFileSync(env.GITHUB_OUTPUT,'');
    bash(runs[0],{cwd:dir,env:{...env,TARGET_SLACK_MESSAGE_TS:target,FORCE_COUPON_TOOLS:String(force)}});
    const result = fs.readFileSync(env.GITHUB_OUTPUT,'utf8');
    assert.match(result,/packages=ffmpeg poppler-utils tesseract-ocr tesseract-ocr-deu tesseract-ocr-eng/);
    return result.includes('needed=true');
  }
  function probe() {
    bash(runs[2].replace("${{ steps.need.outputs.requested }}",'false'),{cwd:dir,env});
    return fs.readFileSync(env.GITHUB_ENV,'utf8');
  }
  return {request,probe};
}
const row = {id:'public',slackTs:'1800000001.123456'};
const coupon = {id:'media',slackTs:'1800000002.123456',evidence:{media:{}}};

test('only an unambiguous single public non-media approval can avoid unrelated installation', t => {
  const {request,probe} = inventory(t);
  const queue = [row,coupon];
  assert.equal(request(queue,row.slackTs),false);
  assert.equal(request(queue,coupon.slackTs),true);
  assert.equal(request(queue),true);
  assert.equal(request(queue,row.slackTs,true),true);
  assert.equal(request([row],row.slackTs,false,[coupon]),false);
  assert.equal(request([], '',true),true);
  assert.equal(request([], ''),false);
  assert.match(probe(),/COUPON_TOOLS_AVAILABLE=0[\s\S]*COUPON_TOOLS_STAGE=packages/);
});

test('private, missing, malformed, duplicated or contradictory messages retain the full media scan', t => {
  const {request} = inventory(t);
  for (const target of ['1800000099.000000','$(exit 1)','invalid'])
    assert.equal(request([row,coupon],target),true);
  assert.equal(request([row,row,coupon],row.slackTs),true);
  assert.equal(request([{...row,id:'community:123'},coupon],row.slackTs),true);
  assert.equal(request([row,coupon],row.slackTs,false,[{...coupon,id:row.id}]),true);
  assert.equal(request([row,coupon],row.slackTs,false,[{...coupon,slackTs:row.slackTs}]),true);
});

test('approval passes the exact writer timestamp through an environment variable, never shell interpolation',()=>{
  const workflow = fs.readFileSync('.github/workflows/approve-deals.yml','utf8');
  assert.match(workflow,/uses: \.\/\.github\/actions\/coupon-tools\s+with:\s+target_ts: \$\{\{ github.event.inputs.message_ts \}\}/);
  assert.match(workflow,/APPROVE_SLACK_MESSAGE_TS: \$\{\{ github.event.inputs.message_ts \}\}/);
  assert.match(yaml,/TARGET_SLACK_MESSAGE_TS: \$\{\{ inputs.target_ts \}\}/);
  assert.doesNotMatch(runs.join('\n'),/\$\{\{\s*inputs\.target_ts/);
});
