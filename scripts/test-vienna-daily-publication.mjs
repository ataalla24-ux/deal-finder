import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('./commit-generated.mjs', import.meta.url));
const file = 'source-state/vienna-daily.json';
const feed = 'docs/deals.json';
const queue = 'docs/deals-pending-vienna-websites.json';
const mode = '--vienna-daily-only';
const args = [mode, '--message', 'Vienna daily offline checkpoint', '--files', file];
const author = 'Offline Vienna test';
const email = 'vienna-test@example.invalid';
function write(root, name, data) {
  const full = path.join(root,name);
  fs.mkdirSync(path.dirname(full),{recursive:true});
  fs.writeFileSync(full,typeof data === 'string' ? data : JSON.stringify(data)+'\n');
}

// Real Git index/tree/push and conflict behavior against a throwaway bare
// repository only. Never inherit remote, branch, credential or Actions outputs.
function fixture(t, additional={}) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'vienna-daily-publication-'));
  t.after(()=>fs.rmSync(root,{force:true,recursive:true}));
  const seed=path.join(root,'seed'), local=path.join(root,'worker'), remote=path.join(root,'remote.git');
  const output=path.join(root,'receipt');
  const env={PATH:process.env.PATH,HOME:root,GIT_AUTHOR_NAME:author,GIT_COMMITTER_NAME:author,
    GIT_AUTHOR_EMAIL:email,GIT_COMMITTER_EMAIL:email,GIT_ALLOW_PROTOCOL:'file',GIT_TERMINAL_PROMPT:'0',
    GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:os.devNull,GITHUB_OUTPUT:output,SENTRY_DISABLED:'1'};
  function git(cwd,...argv) {
    const result=spawnSync('git',argv,{cwd,env,encoding:'utf8',timeout:15000});
    assert.equal(result.status,0,result.stderr);
    return result.stdout.trim();
  }
  fs.mkdirSync(seed);
  write(seed,file,{version:1,started:false});
  write(seed,feed,{deals:[{id:'live'}]});
  write(seed,queue,{deals:[{id:'already-pending'}]});
  write(seed,'reviews/live-deal-integrity-policy.json',{version:1,enabled:true,expectedCheckIntervalMinutes:1});
  write(seed,'reviews/vienna-merchant-website-state.json',{});
  write(seed,'docs/deal-moderation.json',{hiddenDeals:[]});
  write(seed,'scraper/vienna-merchant-discovery.js','// baseline\n');
  for (const [name,data] of Object.entries(additional)) write(seed,name,data);
  git(seed,'init','--initial-branch=main');
  git(seed,'add','.');
  git(seed,'commit','-m','Initial Vienna state');
  git(root,'init','--bare',remote);
  git(seed,'remote','add','origin',remote);
  git(seed,'push','origin','main');
  git(root,'clone','--branch','main',remote,local);
  write(local,file,{version:1,stage:'reserved'});
  const head=()=>git(remote,'rev-parse','main');
  const read=name=>JSON.parse(git(remote,'show','main:'+name));
  const publish=(argv=args,extra={})=>{
    fs.writeFileSync(output,'');
    const result=spawnSync(process.execPath,[cli,...argv],{cwd:local,env:{...env,...extra},encoding:'utf8',timeout:30000});
    const receipt=fs.readFileSync(output,'utf8');
    return {...result,receipt};
  };
  const changeRemote=(name,data)=>{
    write(seed,name,data);
    git(seed,'add',name);
    git(seed,'commit','-m','Concurrent writer');
    git(seed,'push','origin','main');
  };
  return {local,remote,head,git,publish,read,changeRemote};
}

test('reservation and result publish only Vienna daily metadata with exact parent receipts, never a dirty overdue feed or pending rows',t=>{
  const f=fixture(t);
  f.changeRemote('docs/unrelated.json',{later:true});
  for(const stage of ['reserved','finished']) {
    const parent=f.head();
    write(f.local,file,{version:1,stage});
    write(f.local,feed,{deals:[{id:'unfinished'}]});
    write(f.local,queue,{deals:[]});
    const result=f.publish();
    assert.equal(result.status,0,result.stderr+result.stdout);
    assert.doesNotMatch(result.stdout,/Due integrity fallback:|Live integrity:|Map:/);
    assert.equal(result.receipt,'published_commit='+f.head()+'\npublished_parent='+parent+'\n');
    assert.equal(f.git(f.remote,'diff-tree','--name-only','--no-commit-id','-r','main'),file);
    assert.deepEqual(f.read(file),{version:1,stage});
    assert.deepEqual(f.read(feed),{deals:[{id:'live'}]});
    assert.deepEqual(f.read(queue),{deals:[{id:'already-pending'}]});
    assert.deepEqual(f.read('docs/unrelated.json'),{later:true});
    // Match the exact reserved blob without staging other local files.
    if(stage==='reserved') f.git(f.local,'commit','--only','-m','Local reservation base','--',file);
  }
});

test('rejects override flags, other outputs, duplicate paths, path aliases, wildcards, and a redirected target',t=>{
  const f=fixture(t), before=f.head();
  for(const attempt of [[...args,feed],[...args,file],[...args,queue],...['./'+file,'source-state/*.json',feed,'source-state/vienna-search-plan.json']
    .map(name=>[...args.slice(0,-1),name]),...['--skip-conflicts','--replace-conflicts','--live-review-checkpoint-only',mode]
    .map(flag=>[...args,flag]),[...args,'--branch','main'],[...args,'--remote','origin'],[...args,'--retries','8']]) {
    const result=f.publish(attempt);
    assert.equal(result.status,1,attempt.join(' '));
    assert.match(result.stderr,/Vienna daily mode requires/);
    assert.equal(result.receipt,'');
  }
  for(const env of [{GIT_GENERATED_REMOTE:'elsewhere'},{GIT_GENERATED_BRANCH:'other'}]) {
    assert.equal(f.publish(args,env).status,1);
  }
  assert.equal(f.head(),before);
});

test('malformed state, deletion, links, or a credential trigger a refusal without a receipt',t=>{
  const f=fixture(t), before=f.head(), state=path.join(f.local,file);
  for(const value of ['{broken',{}, {version:2}, {version:1,sessionid:'123456'+':'+'z'.repeat(30)}]) {
    write(f.local,file,value);
    const result=f.publish();
    assert.equal(result.status,1);
    if(value.sessionid) assert.match(result.stderr,/Private data must not be published/);
    assert.equal(result.receipt,'');
  }
  fs.unlinkSync(state);
  assert.equal(f.publish().status,1);
  write(f.local,'target.json',{version:1});
  fs.symlinkSync('../target.json',state);
  assert.equal(f.publish().status,1);
  assert.equal(f.head(),before);
});

for (const name of [file,'reviews/vienna-merchant-website-state.json','docs/deal-moderation.json','scraper/vienna-merchant-discovery.js',
  'scraper/vienna-daily-media.js','scripts/vienna-daily-media-setup.sh']) {
  test('concurrent changes to '+name+' preserve the other writer and invalidate this reservation',t=>{
    const f=fixture(t);
    f.changeRemote(name,{version:1,from:'competing writer'});
    const before=f.head(), result=f.publish();
    assert.equal(result.status,1);
    assert.match(result.stderr,/Vienna daily input changed on remote/);
    assert.equal(result.receipt,'');
    assert.equal(f.head(),before);
    assert.equal(f.read(name).from,'competing writer');
  });
}

test('refuses local policy drift, retains normal feed fallback outside the new mode',t=>{
  const f=fixture(t), before=f.head();
  write(f.local,'docs/deal-moderation.json',{hiddenDeals:['new']});
  assert.match(f.publish().stderr,/Vienna daily input changed locally/);
  write(f.local,feed,{deals:[{id:'unfinished'}]});
  const ordinary=f.publish(args.slice(1));
  assert.equal(ordinary.status,1);
  assert.match(ordinary.stderr,/Due integrity fallback cannot include a dirty unselected feed/);
  assert.equal(ordinary.receipt,'');
  assert.equal(f.head(),before);
});

test('Vienna publication keeps newer registry stats and unrelated power timings only if the protected facts match', t => {
  const registry='docs/instagram-merchant-registry.json', power='docs/power-scraper-report.json';
  const reg={totalAccounts:2,totalBlockedAccounts:1,accounts:[
    {username:'denied', blockedByModeration:true}, {username:'cafe', blockedByModeration:false}]};
  const source={source:'cafe',url:'https://example.org/',pages:[{url:'https://example.org/info'}]};
  const f=fixture(t,{[registry]:reg,[power]:{sources:[source]}});
  const newer={...reg,accounts:[reg.accounts[0],{...reg.accounts[1],postedDeals:4}]};
  f.changeRemote(registry,newer);
  f.changeRemote(power,{durationMs:90,sources:[source]});
  const result=f.publish();
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(f.read(registry),newer);
  assert.equal(f.read(power).durationMs,90);
  assert.equal(f.read(file).stage,'reserved');
});
test('changed or malformed moderation and newly reserved pages or pauses always stop the daily writer', t=>{
  const registry='docs/instagram-merchant-registry.json', power='docs/power-scraper-report.json';
  const reg={totalAccounts:1,totalBlockedAccounts:0,accounts:[{username:'a',blockedByModeration:false}]};
  const source={source:'cafe',url:'https://example.org/'};
  const f=fixture(t,{[registry]:reg,[power]:{sources:[source]}});
  for(const changed of [{...reg,totalBlockedAccounts:1,accounts:[{username:'a',blockedByModeration:true}]},
      {...reg,accounts:[{username:'a'}]},'{bad']) {
    f.changeRemote(registry,changed);
    assert.match(f.publish().stderr,/Vienna daily input changed on remote: docs\/instagram/);
  }
  f.changeRemote(registry,reg);
  for(const change of [{pages:[{url:'https://example.org/offer'}]},{cooldown:{reason:'rate-limited'}},
    {pageCooldowns:{'https://example.org/':{nextRetryAt:'2027-01-02T00:00:00Z'}}},{finalUrl:'https://example.org/other'}]) {
    f.changeRemote(power,{sources:[{...source,...change}]});
    assert.match(f.publish().stderr,/Vienna daily input changed on remote: docs\/power/);
  }
  assert.equal(f.read(file).started,false);
});
