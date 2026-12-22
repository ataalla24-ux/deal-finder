// Public: node check-instagram-media-cohort.mjs --repo <repo> --ref origin/main
// Private: run this file with its helper inside scripts/ in the isolated audit checkout.
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {parseArgs} from 'node:util';
import {BASE,BASE_FILE,BASE_TREE,PRIVATE_PATH,SOURCE,compareCohort,verifyBaseline} from './instagram-media-cohort.mjs';

const check=ok=>{if(!ok)throw Error('invalid-cohort-input');};
const sha=v=>/^[a-f0-9]{40}$/.test(v);
function git(root,...args){
  return execFileSync('git',['--no-replace-objects',...args],{cwd:root,timeout:30000,maxBuffer:16*1024*1024,
    env:{PATH:process.env.PATH,HOME:process.env.HOME,LC_ALL:'C',GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'},stdio:['ignore','pipe','ignore']});
}
const rev=(root,ref)=>git(root,'rev-parse','--verify','--end-of-options',ref).toString().trim();
const blobSha=bytes=>createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
const publicState=(root,commit)=>{
  const file='docs/meta-instagram-state.json';
  const id=rev(root,commit+':'+file);check(sha(id));
  const bytes=git(root,'cat-file','blob',id);
  check(blobSha(bytes)===id&&bytes.length<=16*1024*1024);
  return {state:JSON.parse(bytes.toString('utf8')),id};
};
function verifyPrivateTree(root,commit){
  check(rev(root,'HEAD')===commit);
  const files=git(root,'ls-tree','-r',commit,'--',PRIVATE_PATH+'/').toString().trim().split('\n');
  check(files.length>1&&files.length<=10002);
  const pattern=new RegExp('^100644 blob ([a-f0-9]{40})\\t('+PRIVATE_PATH+'/(?:manifest|[a-f0-9]{64})\\.json)$');
  const dir=path.join(root,PRIVATE_PATH);
  for(let folder=dir;folder!==root;folder=path.dirname(folder))check(fs.lstatSync(folder).isDirectory());
  check(fs.readdirSync(dir).length===files.length);
  for(const entry of files){
    const matched=pattern.exec(entry); check(matched);
    const file=path.join(root,matched[2]),stat=fs.lstatSync(file);
    check(stat.isFile()&&stat.size<=8*1024*1024&&blobSha(fs.readFileSync(file))===matched[1]);
  }
}
try {
  const {values:flags}=parseArgs({options:{repo:{type:'string'},ref:{type:'string'},'baseline-repo':{type:'string'},
    'as-of':{type:'string'},private:{type:'boolean'}}});
  const repo=path.resolve(flags.repo||'.'),baseRepo=path.resolve(flags['baseline-repo']||repo);
  const target=rev(repo,(flags.ref||'origin/main')+'^{commit}');
  check(sha(target)&&rev(baseRepo,BASE+'^{commit}')===BASE);
  if(repo===baseRepo)git(repo,'merge-base','--is-ancestor',BASE,target);
  const baseline=publicState(baseRepo,BASE),current=publicState(repo,target);
  check(baseline.id===BASE_FILE);
  verifyBaseline(baseline.state);
  const asOf=flags['as-of']?Date.parse(flags['as-of']):Date.now();
  let privateInputs;
  if(flags.private){
    check(rev(baseRepo,BASE+':'+PRIVATE_PATH)===BASE_TREE);
    verifyPrivateTree(baseRepo,BASE);verifyPrivateTree(repo,target);
    const {loadDiscoveryState,discoveryReceiptKey}=await import('../scraper/discovery-work-state.js');
    const {discoveryDeliveryReceipt}=await import('../scraper/discovery-work-handoff.js');
    privateInputs={basePrivate:loadDiscoveryState(SOURCE,{root:baseRepo}),currentPrivate:loadDiscoveryState(SOURCE,{root:repo}),
      tools:{discoveryReceiptKey,discoveryDeliveryReceipt}};
    check(privateInputs.basePrivate&&privateInputs.currentPrivate);
  }
  const measurement=compareCohort({baseline:baseline.state,current:current.state,asOf,...privateInputs});
  console.log(JSON.stringify({baseCommit:BASE,currentCommit:target,currentFile:current.id,...measurement},null,2));
}catch{
  // Fail without exposing provider text, paths, exception payloads, or a partial count.
  console.error('Instagram cohort proof unavailable. Check pinned local Git objects, snapshot dates and authenticated inputs.');
  process.exitCode=1;
}
