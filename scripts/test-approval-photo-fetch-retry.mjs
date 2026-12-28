import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import sharp from 'sharp';
import { prepareGeneratedPhoto } from './generated-deal-photo-contract.mjs';
import { photoDigest } from './deal-photo-contract.mjs';
import { writePreparedOriginalPhoto } from './original-deal-photo.mjs';
import { validatePreparedGeneratedImages } from '../scraper/generated-deal-images.js';

const publisher = path.join(import.meta.dirname, 'commit-generated.mjs');
const cache = 'reviews/generated-deal-images.json';
const files = ['docs/assets/approved-deal-photos/*.jpg', 'reviews/deal-photos/*.json',
  'reviews/generated-deal-image-staging/*.jpg', cache];
const now = new Date('2026-12-28T17:23:55Z');
const deal = {id:'fetch-test', title:'Gratis Kaffee', description:'Eine Tasse Kaffee gratis.',
  brand:'Test Cafe', category:'kaffee', url:'https://example.test/coffee'};
const generationKey = 'c'.repeat(64), model = 'gpt-image-2.6-sunburst';
const photo = await prepareGeneratedPhoto(deal, {generationKey, model, promptHash:'d'.repeat(64),
  generatedAt:now.toISOString(), visualSubject:'One cup of dark coffee'},
await sharp({create:{width:1200,height:800,channels:3,background:'#aa7744'}}).jpeg().toBuffer(), now);
photo.review.generatedVisualReview = {version:1,model:'gpt-6.2-astra',checkedAt:now.toISOString(),
  imageSha256:photo.review.sha256,inputHash:photo.generatedDealImage.inputHash,
  matchesSubject:true,specificEnough:true,noContradictions:true,cropComplete:true,labelReadable:true,notMisleading:true};
const receipt = 'reviews/deal-photos/' + photo.review.file + '.json';
const image = 'docs/assets/approved-deal-photos/' + photo.review.file;
const record = {version:1,entries:{[generationKey]:{generationKey,model,status:'ready',dealHash:photoDigest(deal.id),
  ...photo.generatedDealImage, generatedDealImage:photo.generatedDealImage, readyAt:now.toISOString()}}};
const env = {PATH:process.env.PATH,HOME:os.tmpdir(),GIT_ALLOW_PROTOCOL:'file',GIT_TERMINAL_PROMPT:'0',
  GIT_CONFIG_NOSYSTEM:'1', GIT_CONFIG_GLOBAL:os.devNull,GIT_AUTHOR_NAME:'Test',GIT_COMMITTER_NAME:'Test',
  GIT_AUTHOR_EMAIL:'photo@example.test',GIT_COMMITTER_EMAIL:'photo@example.test',SENTRY_DISABLED:'1'};

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'photo-fetch-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const local = path.join(root,'local'), remote = path.join(root,'remote.git');
  const git = (cwd,...args) => {
    const result = spawnSync('git',args,{cwd,env,encoding:'utf8'});
    assert.equal(result.status,0,result.stderr);
    return result.stdout.trim();
  };
  git(root,'init','--initial-branch=main',local);
  git(root,'init','--bare','--initial-branch=main',remote);
  fs.mkdirSync(path.join(local,'reviews'));
  fs.writeFileSync(path.join(local,cache),JSON.stringify({version:1,entries:{}}));
  git(local,'add','.');
  git(local,'commit','-m','Initial cache');
  git(local,'remote','add','origin',remote);
  git(local,'push','origin','main');
  const head = () => git(remote,'rev-parse','main');
  const initial = head();
  writePreparedOriginalPhoto(local,photo);
  fs.writeFileSync(path.join(local,cache),JSON.stringify(record));
  const guard = path.join(root,'guard.mjs'), calls = path.join(root,'calls');
  fs.writeFileSync(guard,`
import fs from 'node:fs';
globalThis.fetch=async()=>{fs.appendFileSync(process.env.CALLS,'NETWORK\\n');throw Error('Network forbidden');};
const later=globalThis.setTimeout;
// Only this test process can accelerate the actual 45 s deadline and 1 s backoff.
globalThis.setTimeout=(fn,ms,...a)=>later(fn,ms===45000?(process.env.FAULT==='lost'?1000:500):ms===1000?10:ms,...a);
`);
  fs.mkdirSync(path.join(root,'bin'));
  fs.writeFileSync(path.join(root,'bin/git'),`#!/bin/sh
export PATH="$ORIGINAL_PATH"
case "$1" in
  fetch|push) echo "$1" >> "$CALLS" ;;
  *) exec git "$@" ;;
esac
n=$(wc -l < "$CALLS" | tr -d ' ')
case "$FAULT:$1:$n" in
  forged:fetch:1) echo 'git fetch timed out' >&2; exit 128 ;;
  throttle:fetch:1) echo 'Retry-After: 120' >&2; exec sleep 3 ;;
  rejected:push:2|budget:push:3) printf '!\\t%s\\t[rejected] (fetch first)\\n' "$4"; exit 1 ;;
  rejected:fetch:3) exec sleep 3 ;;
  lost:push:2) git "$@" >/dev/null 2>&1 || exit 2; exec sleep 3 ;;
  once:fetch:1|budget:fetch:1|always:fetch:*) exec sleep 3 ;;
esac
exec git "$@"
`,{mode:0o755});
  const run = (fault, {retries=4, flag=true, patterns=files}={}) => {
    fs.writeFileSync(calls,'');
    const result = spawnSync(process.execPath,['--import',guard,publisher,...(flag?['--retry-photo-fetch']:[]),
      '--message','Prepare verified illustrations after Slack approval','--files',...patterns],
    {cwd:local,encoding:'utf8',timeout:15000,env:{...env,PATH:path.join(root,'bin')+path.delimiter+env.PATH,
      ORIGINAL_PATH:env.PATH,FAULT:fault,CALLS:calls,GIT_GENERATED_PUSH_RETRIES:String(retries)}});
    const requests = fs.readFileSync(calls,'utf8').trim().split('\n').filter(Boolean);
    assert.ok(!requests.includes('NETWORK'));
    return {status:result.status,output:result.stdout+result.stderr,requests};
  };
  return {root,local,remote,git,head,initial,run};
}

test('one silent local deadline recovers the same verified bytes and receipt without regeneration', async t => {
  const f=fixture(t);
  const result=f.run('once');
  assert.equal(result.status,0,result.output);
  assert.deepEqual(result.requests,['fetch','fetch','push']);
  assert.match(result.output,/Retrying the read once/);
  assert.equal(f.git(f.remote,'rev-parse','main^'),f.initial);
  assert.deepEqual(f.git(f.remote,'diff','--name-only','main^','main').split('\n').sort(),[image,receipt,cache].sort());
  const verify=path.join(f.root,'verify');
  f.git(f.root,'clone',f.remote,verify);
  await validatePreparedGeneratedImages({root:verify});
  for (const file of [image,receipt,cache])
    assert.deepEqual(fs.readFileSync(path.join(verify,file)),fs.readFileSync(path.join(f.local,file)));
});

test('eligibility is narrow and retry consumes the same bounded attempt budget', t => {
  const f=fixture(t);
  for (const [mode,opts,requests] of [
    ['once',{flag:false},['fetch']], ['once',{retries:0},['fetch']],
    ['forged',{},['fetch']], ['throttle',{},['fetch']], ['always',{},['fetch','fetch']],
    ['budget',{retries:1},['fetch','fetch','push']], ['rejected',{},['fetch','push','fetch']],
    ['once',{patterns:[...files,'docs/deals.json']},[]], ['once',{patterns:[cache]},[]],
  ]) {
    const result=f.run(mode,opts);
    assert.equal(result.status,1,result.output);
    assert.deepEqual(result.requests,requests,mode+' '+result.output);
    assert.equal(f.head(),f.initial);
  }
  fs.writeFileSync(path.join(f.local,image),'invalid');
  assert.deepEqual(f.run('once').requests,[],'invalid local image must stop before any remote attempt');
});

test('a concurrent cache edit still blocks publication after a recovered fetch', t => {
  const f=fixture(t), other=path.join(f.root,'other');
  f.git(f.root,'clone',f.remote,other);
  fs.appendFileSync(path.join(other,cache),'\n');
  f.git(other,'commit','-am','Concurrent update');
  f.git(other,'push','origin','main');
  const current=f.head(), result=f.run('once');
  assert.equal(result.status,1,result.output);
  assert.deepEqual(result.requests,['fetch','fetch']);
  assert.ok(result.output.includes(cache));
  assert.equal(f.head(),current);
});

test('a timed-out push may already be live and is never resent', t => {
  const f=fixture(t), result=f.run('lost');
  assert.equal(result.status,1,result.output);
  assert.match(result.output,/git push timed out/);
  assert.deepEqual(result.requests,['fetch','push']);
  assert.equal(f.git(f.remote,'rev-parse','main^'),f.initial);
});

test('the CI photo publisher opts in once after the single checked generation step', () => {
  const yml=fs.readFileSync(new URL('../.github/workflows/approve-deals.yml',import.meta.url),'utf8');
  assert.equal(yml.split('--retry-photo-fetch').length,2);
  const job=yml.split('\n  prepare-illustrations:\n')[1].split('\n  catch-up-conflict:')[0];
  assert.match(job,/workflow-preflight-source\.mjs verify[\s\S]*test-approval-photo-fetch-retry\.mjs[\s\S]*automatic-photo-jobs\.mjs --produce/);
  assert.equal(job.split('automatic-photo-jobs.mjs --produce').length,2);
  const publish=job.split('automatic-photo-jobs.mjs --produce')[1];
  assert.match(publish,/node scripts\/commit-generated\.mjs --retry-photo-fetch --message/);
  assert.doesNotMatch(publish,/OPENAI_API_KEY|secrets\.|--retries|--skip-conflicts|--replace-conflicts|actions\/upload-artifact/);
});
