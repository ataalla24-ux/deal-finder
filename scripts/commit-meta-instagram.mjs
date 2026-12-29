import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {isWorkflowPreflightSource} from './workflow-preflight-source.mjs';
import {rejectedInstagramMainUpdate,instagramRemoteSourceChanged,isolatedInstagramInputs} from './discovery-work-publish.mjs';
import {mediaState,workerSummary} from '../scraper/instagram-media-worker.js';
import {buildInstagramGraphEvidencePayload, loadInstagramGraphEvidenceReferences} from '../scraper/instagram-graph-evidence.js';

const registry = 'docs/instagram-merchant-registry.json';
const evidence = 'docs/instagram-graph-post-evidence.json';
const pending = 'docs/deals-pending-meta-instagram.json';
const scan = 'docs/meta-instagram-scan-state.json';
const report = 'docs/meta-instagram-report.json';
const workerReport = 'source-state/instagram-media-report.json';
const stateFile = 'docs/meta-instagram-state.json';
const worker = process.env.INSTAGRAM_MEDIA_WORKER==='1';
const metadata = [report, 'docs/meta-instagram-auth-health.json', 'docs/meta-instagram-alert-state.json',
  'docs/meta-instagram-state.json', registry];
const policies = ['docs/deal-moderation.json', 'docs/instagram-watchlist.json'];
const exclusive = new Set([...metadata.filter(file => file !== registry), scan, pending, workerReport, ...policies]);
const manifest = 'source-state/discovery-work/meta-instagram/manifest.json';
const root = process.cwd();
const env = process.env;

function git(cwd, ...args) {
  const r = spawnSync('git', args, {cwd, encoding:'utf8', timeout:60000, maxBuffer:32*1024*1024});
  if (r.error || r.status !== 0) throw Error('Meta Instagram Git check failed: ' + args[0]);
  return r.stdout;
}

function read(root, file, max = 100*1024*1024) {
  const name = path.join(root, file);
  const stat = fs.lstatSync(name);
  if (!stat.isFile() || stat.size > max || !fs.lstatSync(path.dirname(name)).isDirectory()) {
    throw Error('Invalid Instagram file: ' + file);
  }
  return fs.readFileSync(name);
}

function parse(bytes) {
  try { return JSON.parse(bytes); }
  catch { throw Error('Invalid Instagram JSON'); }
}

function inputs(argv) {
  const saved = env.INTAKE_PERSISTED === 'true';
  const verified = env.CANDIDATES_VERIFIED === 'true';
  const files = [...(worker ? [report,stateFile] : metadata), ...(saved && !worker ? [scan] : []), ...(verified ? [pending, evidence] : [])];
  if (![env.INTAKE_PERSISTED,env.CANDIDATES_VERIFIED].every(v => ['false','true'].includes(v))
    || (verified && !saved) || argv[0] !== '--message' || argv[2] !== '--files'
    || !/^Meta Instagram deals \d{4}-\d\d-\d\dT\d\d:\d\dZ$/.test(argv[1])
    || argv.length !== 3+files.length || files.some((file,i)=>argv[i+3] !== file)
    || (env.GIT_GENERATED_REMOTE || 'origin') !== 'origin' || (env.GIT_GENERATED_BRANCH || 'main') !== 'main'
    || (env.GITHUB_REF_NAME || 'main') !== 'main'
    || ['GIT_DIR','GIT_WORK_TREE','GIT_COMMON_DIR','GIT_INDEX_FILE','GIT_OBJECT_DIRECTORY'].some(name => env[name]))
    throw Error('Unexpected Instagram publication scope');
  const changed = git(root,'diff','--no-renames','--name-only','-z','HEAD','--')
    + git(root,'ls-files','--others','--exclude-standard','-z');
  if (changed.split('\0').some(file => file && !(file === 'node_modules' && fs.lstatSync(file).isSymbolicLink())
    && (isWorkflowPreflightSource(file)
    || policies.includes(file) || file === 'docs/deals.json')))
    throw Error('Instagram publication source changed locally');
  const data = new Map();
  for (const file of files) {
    const bytes = read(root,file), value = parse(bytes);
    if (!value || typeof value !== 'object' || Array.isArray(value)
      || (file === pending && !Array.isArray(value.deals)) || (file === evidence && !Array.isArray(value.posts)))
      throw Error('Invalid Instagram output: ' + file);
    if (verified && file === report && (value.discoveryWork?.publicationFailed || value.intakePublicationGuard?.applied))
      throw Error('Unconfirmed Instagram publication');
    data.set(file,bytes);
  }
  const receipt = saved ? parse(read(root,'.discovery-work-local/meta-instagram.json',1024)) : null;
  if(worker) {
    const state=parse(data.get(stateFile));
    const prior=parse(git(root,'show','HEAD:'+stateFile));
    if(prior.version!==4 || state.version!==4) throw Error('Invalid Instagram media state');
    // The local report was verified by the ordinary Graph report validator.
    // Never replace live scan health, schedules, cursor data or source ages.
    data.delete(report);
    data.set(stateFile,Buffer.from(JSON.stringify(mediaState(prior,state),null,2)+'\n'));
    if(verified) {
      const previous=fs.existsSync(path.join(root,workerReport))?parse(read(root,workerReport)):null;
      const summary=workerSummary(parse(read(root,report)),state,env.GITHUB_RUN_ID,previous);
      data.set(workerReport,Buffer.from(JSON.stringify(summary,null,2)+'\n'));
    }
  }
  if (saved && (!/^[a-f0-9]{40}$/.test(receipt?.head) || !Number.isSafeInteger(receipt.at)))
    throw Error('Invalid Instagram storage receipt');
  return {data, receipt, base:git(root,'rev-parse','HEAD').trim()};
}

function freshParent({base,receipt}, previous) {
  git(root,'fetch','--no-tags','origin','refs/heads/main:refs/remotes/origin/main');
  const head = git(root,'rev-parse','refs/remotes/origin/main').trim();
  if (head === previous) throw Error('Instagram main did not advance');
  git(root,'merge-base','--is-ancestor',previous || base,head);
  const changes = new Set(git(root,'diff','--no-renames','--name-only','-z',base,head,'--').split('\0').filter(Boolean));
  if ([...changes].some(file => exclusive.has(file)) || instagramRemoteSourceChanged(changes,root,base,head))
    throw Error('Instagram publication inputs changed on main');
  if (receipt) {
    git(root,'merge-base','--is-ancestor',base,receipt.head);
    git(root,'merge-base','--is-ancestor',receipt.head,head);
    const saved = parse(git(root,'show',receipt.head+':'+manifest));
    // Equivalent independently encrypted snapshots can have different IVs.
    const local = parse(read(root,manifest));
    if (saved?.source !== 'meta-instagram' || local?.source !== saved.source
      || !/^[a-f0-9]{64}$/.test(saved.digest) || saved.digest !== local.digest)
      throw Error('Instagram checkpoint does not match the saved receipt');
  }
  return {head,changes};
}

// Central also updates Graph evidence. Reapply only this scan's delta, preserving
// newer observations and withdrawals, with the collector's normal retention rules.
function graphDelta(stage,base,bytes) {
  const before = parse(git(root,'show',base+':'+evidence));
  const remote = parse(read(stage,evidence)), local = parse(bytes);
  for (const snapshot of [before,remote,local]) {
    if (snapshot?.source !== 'meta-instagram-graph-evidence' || !Number.isFinite(Date.parse(snapshot.generatedAt))
      || !Array.isArray(snapshot.posts) || snapshot.posts.some(post => !post?.postKey || !Number.isFinite(Date.parse(post.verifiedAt)))
      || new Set(snapshot.posts.map(post => post.postKey)).size !== snapshot.posts.length)
      throw Error('Invalid shared Instagram evidence');
  }
  const old = new Map(before.posts.map(post => [post.postKey,post]));
  const latest = new Map(remote.posts.map(post => [post.postKey,post]));
  const blocked = post => Boolean(post.blockingReason) || post.isRepost === true;
  const delta = local.posts.filter(post => {
    const original = old.get(post.postKey), current = latest.get(post.postKey);
    if (!current) return !original;
    const difference = Date.parse(post.verifiedAt) - Date.parse(current.verifiedAt);
    // A positive observation cannot clear an equally recent block in either direction.
    if (difference === 0) return blocked(post) && !blocked(current);
    return difference > 0 && JSON.stringify(original) !== JSON.stringify(post);
  });
  if (!delta.length) return null;
  const merged = buildInstagramGraphEvidencePayload(delta, {
    now:new Date(Math.max(Date.parse(remote.generatedAt),Date.parse(local.generatedAt))),
    previous:remote, references:loadInstagramGraphEvidenceReferences(path.join(stage,'docs'),parse(git(root,'show',base+':'+pending)).deals),
  });
  return Buffer.from(JSON.stringify(merged,null,2)+'\n');
}

// Run the ordinary feed, map, photo and publication checks at the fresh main
// commit. The scratch repository borrows existing objects, including the shallow
// boundary. Its own detached checkout receives the generated commit locally.
// Only the outer non-force push can publish, against that exact checked parent.
function prepare({data,base},{head,changes},message) {
  const stage = fs.mkdtempSync(path.join(os.tmpdir(),'meta-instagram-publish-'));
  try {
    git(stage,'init','--initial-branch=main');
    const gitPath = file => git(root,'rev-parse','--path-format=absolute','--git-path',file).trim();
    fs.writeFileSync(path.join(stage,'.git/objects/info/alternates'),gitPath('objects')+'\n');
    const shallow = gitPath('shallow');
    if (fs.existsSync(shallow)) fs.copyFileSync(shallow,path.join(stage,'.git/shallow'));
    git(stage,'remote','add','origin','.');
    git(stage,'update-ref','refs/heads/main',head);
    git(stage,'checkout','--detach',head);
    // Keep reviewed cards and photo decisions on the new parent. In this
    // disposable worktree only, remove changed inputs so no new module
    // or manifest can be loaded by the generated-file publisher.
    const isolated=isolatedInstagramInputs(changes);
    for (const file of isolated) fs.unlinkSync(path.join(stage,file));
    fs.symlinkSync(fs.realpathSync(path.join(root,'node_modules')),path.join(stage,'node_modules'),'dir');
    for (const [file,bytes] of data) {
      // The registry is derived, never overwrite a newer Central rebuild.
      if (file === registry && changes.has(file)) continue;
      const next = file === evidence && changes.has(file) ? graphDelta(stage,base,bytes) : bytes;
      if (!next) continue;
      const target = path.join(stage,file);
      if (!fs.lstatSync(path.dirname(target)).isDirectory() || !fs.lstatSync(target).isFile())
        throw Error('Invalid generated Instagram destination');
      fs.writeFileSync(target,next);
    }
    const result = spawnSync(process.execPath,['scripts/commit-generated.mjs','--message',message,'--files',...data.keys()],{
      cwd:stage,encoding:'utf8',timeout:120000,
      env:{...env,GIT_ALLOW_PROTOCOL:'file',GITHUB_OUTPUT:path.join(stage,'.git/generated-receipt'),
        META_INSTAGRAM_COLLECTOR_STAGE_PARENT:isolated.length ? head : ''},
    });
    if (result.error || result.status !== 0) {
      if (result.stderr) process.stderr.write(result.stderr);
      throw Error('Instagram generated publication failed');
    }
    const commit = git(stage,'rev-parse','refs/heads/main').trim();
    if (commit === head) return null;
    if (isolated.length) {
      const files=git(stage,'diff','--name-only','--no-renames','-z',head,commit,'--').split('\0').filter(Boolean);
      if (!files.length || files.some(file=>!data.has(file))) throw Error('Unexpected non-Meta staged change');
      console.log('Concurrent display or photo review update. Optional feed audit deferred. Publishing only Meta Instagram outputs.');
    }
    if (git(stage,'show','-s','--format=%P',commit).trim() !== head
      || fs.readFileSync(path.join(stage,'.git/generated-receipt'),'utf8') !==
        'published_commit='+commit+'\npublished_parent='+head+'\n')
      throw Error('Unexpected Instagram generated commit');
    git(root,'fetch','--no-tags','--no-write-fetch-head',stage,'refs/heads/main');
    return commit;
  } finally { fs.rmSync(stage,{recursive:true,force:true}); }
}

function publish(argv) {
  const snapshot = inputs(argv);
  let previous;
  for (let attempt=0;attempt<3;attempt++) {
    const parent = freshParent(snapshot,previous);
    const commit = prepare(snapshot,parent,argv[1]);
    if (!commit) return console.log('No new Instagram collector changes');
    const push = spawnSync('git',['push','--porcelain','origin',commit+':refs/heads/main'],
      {cwd:root,encoding:'utf8',timeout:60000});
    if (push.status === 0 && !push.error) {
      if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT,'published_commit='+commit+'\npublished_parent='+parent.head+'\n');
      return console.log('Published Instagram results on verified parent',parent.head,commit);
    }
    // Never replay an ambiguous transport failure, or retry a stale snapshot.
    if (!rejectedInstagramMainUpdate(push))
      throw Error('Instagram push failed without a confirmed main race');
    previous = parent.head;
  }
  throw Error('Instagram main advanced during each checked publication');
}

try { publish(process.argv.slice(2)); }
catch (error) {
  console.error('Instagram publication failed:',error.message);
  process.exitCode = 1;
}
