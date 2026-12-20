// One pinned repair for the 52 responses captured by the failed 20 December
// intake. Hashes identify the cohort; source text stays in encrypted storage.
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {historicalGraphRecord} from './instagram-media-checkpoint.js';
import {discoveryContentHash} from './discovery-work-state.js';
import {normalizeInstagramPublicPostUrl} from './instagram-page-access.js';

const REPOSITORY='ataalla24-ux/deal-finder',SOURCE='meta-instagram',PLANNED=52;
const RECEIPT='dec20FailedIntakeRecovery',STAGE='failedIntakeRegistration';
const PLAN_HASH='96d89402959e3c76ccb4fe0802bc5d25a8224b83a452301d691c7d67b2e399e0';
const PLAN=JSON.parse(readFileSync(new URL('./instagram-scan-intake-recovery.json',import.meta.url),'utf8'));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const check=value=>{if(!value)throw Error('invalid-instagram-failed-intake-proof');};
check(hash(JSON.stringify(PLAN))===PLAN_HASH && PLAN.scan.bytes===77526903 && PLAN.report.bytes===1077663);
const exact=(bytes,proof)=>Buffer.isBuffer(bytes)&&bytes.length===proof.bytes&&hash(bytes)===proof.sha256;

// The large scan cache has its own exact byte bound. This never changes the
// existing history reader, provider limits, or permits arbitrary large reads.
export function localFailedInstagramScanIntake(root,{allowFetch=false}={}) {
  const env={...process.env,GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'};
  const run=(args,maxBuffer=65536,timeout=15000)=>spawnSync('git',['--no-replace-objects',...args],{cwd:root,env,maxBuffer,timeout});
  const ok=r=>!r.error&&!r.signal&&r.status===0&&!r.stderr.length;
  const loaded={};
  for(const name of ['report','scan']) {
    const proof=PLAN[name],file=join(root,proof.path);
    try {if(statSync(file).size===proof.bytes) {
      const bytes=readFileSync(file);if(exact(bytes,proof))loaded[name]=bytes;
    }} catch(error) {if(!['ENOENT','ENOTDIR'].includes(error.code))throw error;}
  }
  if(loaded.report&&loaded.scan)return loaded;
  const present=()=>ok(run(['cat-file','-e',PLAN.source+'^{commit}']));
  if(!present()) {
    if(!allowFetch)return null;
    const origin=run(['remote','get-url','origin']);
    check(ok(origin)&&/^(?:https:\/\/github\.com\/|git@github\.com:)ataalla24-ux\/deal-finder(?:\.git)?\s*$/.test(origin.stdout.toString()));
    // One fixed repository/commit fetch, never a provider or generic URL.
    const fetched=run(['-c','gc.auto=0','fetch','--no-recurse-submodules','--no-tags','--depth=1','origin',PLAN.source],65536,60000);
    if(fetched.error||fetched.signal||fetched.status!==0)throw Error('instagram-failed-intake-source-unavailable');
    check(present());
  }
  for(const name of ['report','scan']) {
    if(loaded[name])continue;
    const proof=PLAN[name],object=PLAN.source+':'+proof.path;
    const size=run(['cat-file','-s',object]);
    check(ok(size)&&size.stdout.toString().trim()===String(proof.bytes));
    const result=run(['cat-file','blob',object],proof.bytes+1024,30000);
    check(ok(result)&&exact(result.stdout,proof));
    loaded[name]=result.stdout;
  }
  return loaded;
}

export function failedInstagramScanIntakeRecords(bytes,now,scope) {
  check(exact(bytes?.report,PLAN.report)&&exact(bytes?.scan,PLAN.scan));
  const report=JSON.parse(bytes.report.toString('utf8')),scan=JSON.parse(bytes.scan.toString('utf8'));
  check(hash(scope)===PLAN.scopeHash&&scan.scope===scope&&scan.version===1
    &&scan.updatedAt===PLAN.sourceAt&&report.generatedAt===PLAN.sourceAt&&report.finishedAt===PLAN.finishedAt
    &&Date.parse(PLAN.finishedAt)<=+now&&report.sources?.instagramGraph?.fetched===PLANNED
    &&report.runProvenance?.repository===REPOSITORY&&report.runProvenance.runId===PLAN.runId
    &&report.runProvenance.headSha===PLAN.checkoutSha&&report.runProvenance.checkoutSha===PLAN.checkoutSha
    &&report.runProvenance.event==='workflow_dispatch'&&report.runProvenance.runAttempt==='1');
  const result=[];
  for(const {tag,observedAt,members} of PLAN.groups) {
    const source=scan.sources?.['hashtag:'+tag];
    check(source?.updatedAt===observedAt&&source.checkpoint?.lastAttemptAt===observedAt
      &&Date.parse(PLAN.sourceAt)<=Date.parse(observedAt)&&Date.parse(observedAt)<=Date.parse(PLAN.finishedAt));
    const byId=new Map();
    for(const item of source.rows) {const idHash=hash(String(item.id));check(!byId.has(idHash));byId.set(idHash,item);}
    for(const [idHash,version] of members) {
      const item=byId.get(idHash);
      check(item&&/^\d+$/.test(item.id)&&Date.parse(item.timestamp)<=Date.parse(observedAt));
      const audit=report.candidateAudit.filter(row=>row.id===item.id);
      check(audit.length===1&&audit[0].sourceType==='hashtag'&&audit[0].sourceName==='#'+tag
        &&audit[0].url===item.permalink&&Date.parse(audit[0].pubDate)===Date.parse(item.timestamp));
      const record=historicalGraphRecord({item,context:{sourceType:'hashtag',sourceName:'#'+tag,account:null},mediaQueuedAt:observedAt});
      check(record.version===version&&record.item.permalink&&record.item.timestamp===item.timestamp);
      result.push({...record,firstSeenAt:observedAt,lastSeenAt:observedAt,status:'open',
        reason:'historical-current-proof-required',historicalMedia:{category:'failed-intake',source:PLAN.source}});
    }
  }
  check(result.length===PLANNED&&new Set(result.map(row=>row.key)).size===PLANNED);
  return result;
}
const field=(value,key)=>typeof value==='string'?value:value?.[key]||value?.value;
const postUrlKey=value=>{
  const normalized=normalizeInstagramPublicPostUrl(value);
  return normalized?new URL(normalized).pathname.split('/').filter(Boolean).at(-1):null;
};
const countsValid=row=>Number.isSafeInteger(row?.added)&&row.added>=0&&Number.isSafeInteger(row.existing)
  &&row.existing>=0&&row.added+row.existing===PLANNED;
function checkStage(state) {
  const pending=state[STAGE];
  check(Array.isArray(pending?.addedKeys)&&pending.addedKeys.every(key=>/^[a-f0-9]{64}$/.test(key))
    &&new Set(pending.addedKeys).size===pending.addedKeys.length&&pending.addedKeys.length===pending.added);
  const keys=new Set(pending.addedKeys);
  const rows=state.queue.filter(row=>keys.has(row.key));
  check(rows.every(row=>row.historicalMedia?.source===PLAN.source&&row.historicalMedia.category==='failed-intake')
    &&pending?.planHash===PLAN_HASH&&countsValid(pending)&&pending.added===rows.length
    &&pending.rowsHash===discoveryContentHash(rows));
  return pending;
}

export async function recoverFailedInstagramScanIntake({store,now,current={},root,publish,scope,read,options={}}) {
  let state=store.load()??{version:1,source:SOURCE,queue:[],outbox:[],decisions:{},receipts:{}};
  check(state.source===SOURCE&&state.version===1&&Array.isArray(state.queue)&&Array.isArray(state.outbox)
    &&state.receipts&&!Array.isArray(state.receipts)&&typeof publish==='function');
  if(state[RECEIPT]) {
    check(state[RECEIPT].version===1&&state[RECEIPT].planHash===PLAN_HASH&&countsValid(state[RECEIPT])&&!state[STAGE]);
    return state;
  }
  if(!state[STAGE]) {
    const bytes=read?await read():localFailedInstagramScanIntake(root,{allowFetch:true});
    const rows=failedInstagramScanIntakeRecords(bytes,now,scope);
    const known=new Set([...state.queue,...state.outbox,...Object.values(state.decisions||{}),
      ...Object.values(state.receipts),state.inFlight].filter(Boolean).map(row=>row.key));
    const protectedIds=new Set([...(options.blockedIds||[]).map(row=>field(row,'id')),...(options.protectedDeals||[]).map(row=>row.id)]);
    const protectedUrls=new Set([...(options.blockedUrls||[]).map(row=>field(row,'url')),...(options.protectedDeals||[]).map(row=>row.url)].map(postUrlKey).filter(Boolean));
    const added=rows.filter(row=>!known.has(row.key)
      &&!protectedIds.has(row.item.id)&&!protectedIds.has('meta-ig-'+row.item.id)
      &&!protectedUrls.has(postUrlKey(row.item.permalink)));
    const opening=state.queue.length+state.outbox.length;
    state={...state,updatedAt:now.toISOString(),queue:[...state.queue,...added],
      [STAGE]:{planHash:PLAN_HASH,rowsHash:discoveryContentHash(added),addedKeys:added.map(row=>row.key),added:added.length,existing:PLANNED-added.length},
      counts:{opening,received:PLANNED,added:added.length,repeated:PLANNED-added.length,closed:0,
        pending:state.queue.length+added.length,awaitingDelivery:state.outbox.length}};
    store.save(state);
  }
  const force=phase=>{
    const result=publish({source:SOURCE,phase,force:true});
    if(result?.published!==true)throw Error('instagram-failed-intake-publication-failed');
  };
  checkStage(store.load());
  force('failed-intake-register');
  state=store.load();
  const confirmed=checkStage(state);
  const {[STAGE]:ignored,...retained}=state;
  const {addedKeys,...receipt}=confirmed;
  store.save({...retained,[RECEIPT]:{...receipt,version:1,registeredAt:now.toISOString()}});
  force('failed-intake-confirm');
  const durable=store.load();
  check(durable?.[RECEIPT]?.planHash===PLAN_HASH&&!durable[STAGE]);
  return durable;
}
