import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {isWorkflowPreflightSource} from './workflow-preflight-source.mjs';
import {discoveryCandidateHash,discoveryDeliveryReceipt} from '../scraper/discovery-work-handoff.js';
import {loadDiscoveryState,saveDiscoveryState,discoveryStateFiles,canonicalDiscoveryJSON,discoveryReceiptKey,listDiscoverySources} from '../scraper/discovery-work-state.js';

const ROOT=fileURLToPath(new URL('../',import.meta.url));
const busy=new Set();
const json=canonicalDiscoveryJSON;
const terminal=r=>['slack-delivered','review-delivered'].includes(r?.stage);
export function discoverySourceChanged(names,root) {
  return names.split('\0').some(file=>{
    if(!file||!isWorkflowPreflightSource(file))return false;
    if(root&&file==='node_modules'&&fs.lstatSync(path.join(root,file)).isSymbolicLink())return false;
    return true;
  });
}
function withoutAcks(p) {
  if(!p) return null;
  const {receipts,...rest}=p;
  return rest;
}
function addAcks(payload,receipts) {
  if(!payload) throw Error('missing-discovery-payload');
  const merged={};
  for(const [key,row] of [...Object.entries(payload.receipts||{}),...Object.entries(receipts||{})]) {
    if(!row || discoveryReceiptKey(row.key,row.version)!==key) throw Error('invalid-discovery-receipt');
    if(terminal(row)&&!discoveryDeliveryReceipt(key,row)) throw Error('invalid-discovery-delivery-receipt');
    if(merged[key]?.candidateHash && row.candidateHash && merged[key].candidateHash!==row.candidateHash)
      throw Error('conflicting-discovery-receipt');
    if(!merged[key] || (!terminal(merged[key]) && terminal(row))) merged[key]=row;
  }
  const retain=r=>{
    const receipt=merged[discoveryReceiptKey(r.key,r.version)];
    if(!terminal(receipt)) return true;
    const hash=r.deal?discoveryCandidateHash(r.deal):r.parkedCandidateHash;
    if(receipt.candidateHash!==hash) throw Error('conflicting-discovery-candidate');
    return false;
  };
  const result={...payload,receipts:merged,outbox:(payload.outbox||[]).filter(retain)};
  // An old version can have been quarantined while Central delivered it.
  // Unresolved raw observations remain open unless the exact card is known.
  if(payload.queue) result.queue=payload.queue.filter(r=>!(r.parkedCandidateHash||(r.reason==='version-changed'&&r.deal))||retain(r));
  return result;
}
export function mergeDiscoveryPublication(base,remote,local) {
  if(base&&!remote) throw Error('missing-remote-discovery-checkpoint');
  if(json(remote)===json(base)) return addAcks(local,remote?.receipts);
  if(json(local)===json(base)) return addAcks(remote,local?.receipts);
  // Only the producer owns working state. Central can acknowledge a delivered
  // exact version; it cannot overwrite a concurrently advanced collector.
  const compare=(a,b)=>{
    const aReceipts={...(a?.receipts||{}),...(b?.receipts||{})};
    return json(withoutAcks(a?addAcks(a,aReceipts):null))===json(withoutAcks(b?addAcks(b,aReceipts):null));
  };
  if(compare(remote,base)) return addAcks(local,remote?.receipts);
  if(compare(local,base)) return addAcks(remote,local?.receipts);
  throw Error('concurrent-discovery-producer-change');
}
export function publishDiscoveryCheckpoint(source,options={}) {
  if(typeof source!=='string'||!/^[a-z][a-z0-9-]{0,63}$/.test(source)) throw Error('invalid-discovery-source');
  const root=options.root||ROOT,now=(options.clock||Date.now)();
  if(process.env.DISCOVERY_STATE_DURABLE!=='1' && !options.allowPublish) return {published:false,reason:'local-only'};
  if(busy.has(source)) throw Error('discovery-publication-reentered');
  const stateDir=path.join(root,'.discovery-work-local');
  fs.mkdirSync(stateDir,{recursive:true,mode:0o700});
  if(!fs.lstatSync(stateDir).isDirectory()) throw Error('invalid-discovery-receipt-directory');
  const receiptPath=path.join(stateDir,source+'.json');
  let receipt=null;
  try{
    const stat=fs.lstatSync(receiptPath);
    if(!stat.isFile()||stat.size>1024) throw Error('invalid-discovery-local-receipt');
    receipt=JSON.parse(fs.readFileSync(receiptPath,'utf8'));
    if(!/^[a-f0-9]{40}$/.test(receipt?.head)|| !Number.isSafeInteger(receipt.at)) throw Error('invalid-discovery-local-receipt');
  }catch(e){if(e.code!=='ENOENT') throw e;}
  if(!options.force && receipt?.at<=now && receipt.at>now-60000) return {published:false,reason:'checkpoint-interval'};
  busy.add(source);
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'discovery-publish-'));
  const git=(args,extra={})=>{
    const r=spawnSync('git',args,{cwd:root,encoding:'utf8',timeout:45000,maxBuffer:160*1024*1024,
      ...extra,env:{...process.env,GIT_CONFIG_COUNT:'2',GIT_CONFIG_KEY_0:'gc.auto',GIT_CONFIG_VALUE_0:'0',GIT_CONFIG_KEY_1:'maintenance.auto',GIT_CONFIG_VALUE_1:'false',...extra.env}});
    if(r.error || r.status!==0) throw Error('discovery-git-operation-failed');return r.stdout;
  };
  try {
    const local=loadDiscoveryState(source,{root,key:options.key});
    if(!local) return {published:false,reason:'no-state'};
    const changedFiles=['diff','--no-renames','--name-only','-z','HEAD'];
    if(discoverySourceChanged(git([...changedFiles,'--']))
      ||discoverySourceChanged(git(['ls-files','--others','--exclude-standard','-z']),root)) throw Error('uncommitted-discovery-source');
    const base=receipt?.head||git(['rev-parse','HEAD']).trim();
    git(['fetch','--no-tags','origin','refs/heads/main:refs/remotes/origin/main']);
    const remote=git(['rev-parse','origin/main']).trim();
    if(discoverySourceChanged(git([...changedFiles,remote,'--']))) throw Error('changed-discovery-source');
    function stateAt(ref,label) {
      const prefix='source-state/discovery-work/'+source+'/';
      const entries=git(['ls-tree','-r',ref,'--',prefix]).trim().split('\n').filter(Boolean);
      if(!entries.length)return null;
      const files=entries.map(line=>{
        const parts=/^100644 blob ([a-f0-9]{40})\t(.*)$/.exec(line);
        if(!parts||!new RegExp('^'+prefix+'(?:manifest|[a-f0-9]{64})\\.json$').test(parts[2]))throw Error('invalid-discovery-state-path');
        return {hash:parts[1],file:parts[2]};
      });
      if(!files.some(r=>r.file===prefix+'manifest.json')) throw Error('missing-discovery-manifest');
      const dir=path.join(tmp,label);fs.mkdirSync(path.join(dir,prefix),{recursive:true});
      const batch=git(['cat-file','--batch'],{input:files.map(r=>r.hash+'\n').join(''),encoding:'buffer'});
      let offset=0;
      for(const {hash,file} of files) {
        const end=batch.indexOf(10,offset),header=batch.toString('ascii',offset,end).split(' ');
        const length=Number(header[2]);
        if(end<offset||header[0]!==hash||header[1]!=='blob'||!Number.isSafeInteger(length)||length<1||length>8*1024*1024
          || batch[end+1+length]!==10) throw Error('invalid-discovery-state-blob');
        fs.writeFileSync(path.join(dir,file),batch.subarray(end+1,end+1+length),{mode:0o600});
        offset=end+2+length;
      }
      if(offset!==batch.length) throw Error('invalid-discovery-state-blob');
      return loadDiscoveryState(source,{root:dir,key:options.key});
    }
    const prior=stateAt(base,'base');
    const latest=base===remote?prior:stateAt(remote,'remote');
    const merged=mergeDiscoveryPublication(prior,latest,local);
    saveDiscoveryState(source,merged,{root,key:options.key,now});
    const active=discoveryStateFiles(source,{root,key:options.key});
    const remember=head=>{
      const tempReceipt=receiptPath+'.'+process.pid+'.tmp';
      fs.writeFileSync(tempReceipt,JSON.stringify({head,at:now}),{mode:0o600,flag:'wx'});
      fs.renameSync(tempReceipt,receiptPath);
      return {published:true,head,source,files:active.length};
    };
    // Same authenticated data can have a different IV on the remote. Do not
    // churn its ciphertext or initiate an unrelated write from Central.
    if(json(merged)===json(latest)) return remember(remote);
    const index=path.join(tmp,'index');const env={GIT_INDEX_FILE:index};
    git(['read-tree',remote],{env});
    const previousFiles=git(['ls-tree','-r','--name-only',remote,'--','source-state/discovery-work/'+source+'/']).trim().split('\n').filter(Boolean);
    const stale=previousFiles.filter(f=>!active.includes(f));
    if(stale.length)git(['update-index','--force-remove','--stdin'],{env,input:stale.join('\n')+'\n'});
    const hashes=git(['hash-object','--no-filters','-w','--stdin-paths'],{input:active.join('\n')+'\n'}).trim().split('\n');
    if(hashes.length!==active.length||hashes.some(h=>!/^[a-f0-9]{40}$/.test(h))) throw Error('invalid-discovery-state-blob');
    git(['update-index','--index-info'],{env,input:active.map((file,i)=>'100644 '+hashes[i]+'\t'+file+'\n').join('')});
    const tree=git(['write-tree'],{env}).trim();
    let head=remote;
    if(tree!==git(['rev-parse',remote+'^{tree}']).trim()) {
      head=git(['-c','user.name=FreeFinder Discovery','-c','user.email=discovery@users.noreply.github.com',
        'commit-tree',tree,'-p',remote,'-m','Checkpoint discovery '+source+' [skip ci]']).trim();
      // One non-force attempt. A concurrent push is a retryable checkpoint,
      // never authority to overwrite or discard a newer source.
      git(['push','origin',head+':refs/heads/main']);
    }
    return remember(head);
  }finally{busy.delete(source);fs.rmSync(tmp,{recursive:true,force:true});}
}
export function publishDiscoverySources(sources,options={},publish=publishDiscoveryCheckpoint) {
  const results=[];
  let failures=0;
  for(const source of new Set(sources)) {
    try {results.push(publish(source,options));}
    catch {
      // Separate source states share no transaction. A single conflicting
      // producer must not suppress the other independent checkpoints.
      failures++;
      results.push({published:false,reason:'discovery-checkpoint-failed'});
    }
  }
  return {results,failures};
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const sources=process.argv.slice(2).filter(s=>s!=='--force');
  const result=publishDiscoverySources(sources.length?sources:listDiscoverySources(),{force:process.argv.includes('--force')});
  console.log(JSON.stringify(result));
  if(result.failures)process.exitCode=1;
}
