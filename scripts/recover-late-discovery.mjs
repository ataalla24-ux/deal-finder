// Restore only the six provable transitions from the frozen late-work audit.
// No model, source, notification, approval or app transport is available here.
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {archivedVersion} from '../scraper/discovery-archive.js';
import {archivedCollectorRows} from '../scraper/discovery-collector-state.js';
import {loadDiscoveryState,saveDiscoveryState,discoveryReceiptKey,discoveryContentHash as hash} from '../scraper/discovery-work-state.js';
import {discoveryProcessingSummary} from './discovery-work.mjs';
import {publishDiscoveryCheckpoint} from './discovery-work-publish.mjs';
import {failedPreparations,recoverUnsent} from './late-unsent-proof.mjs';
import {reconcileDeliveries} from './late-delivery-proof.mjs';

const frozenRef='a2aa2ea58548bac831e919c0e32a5b78c866c36e';
const cutoff=new Date('2026-12-28T20:09:30.753Z');
const metaRefs=['8de346848f4aebfe7f98a4ae1d047913ff4aea59','8c7d74828ccaecee4848722b438a0f0092fb4928','fef7ac65453ee8e87e5d1167affba2ab2e24a04d'];
const token=r=>discoveryReceiptKey(r.key,r.version);
const requireTrue=value=>{if(!value)throw Error('check failed');};
let phase='context';
function proofDir(dir,ref) {
  const root=path.join(process.env.PROOF_ROOT,dir);
  const git=(...args)=>execFileSync('git',args,{cwd:root,stdio:['ignore','pipe','ignore'],encoding:'utf8'}).trim();
  requireTrue(git('rev-parse','HEAD')===ref&&!git('status','--porcelain','--untracked-files=all'));
  return root;
}
const read=(dir,name)=>JSON.parse(fs.readFileSync(path.join(dir,'docs',name+'.json'),'utf8'));
function run(source) {
  const meta=source==='meta-instagram', now=new Date();
  requireTrue((meta||source==='instagram-ai')&&now>=cutoff&&process.env.GITHUB_REPOSITORY==='ataalla24-ux/deal-finder'
    &&process.env.GITHUB_REF==='refs/heads/main'&&process.env.GITHUB_EVENT_NAME==='workflow_dispatch'
    &&process.env.GITHUB_RUN_ATTEMPT==='1'&&process.env.DISCOVERY_STATE_DURABLE==='1'
    &&process.env.DISCOVERY_STATE_REQUIRED==='1'&&process.env.PROOF_ROOT===path.join(process.env.GITHUB_WORKSPACE,'proof'));
  phase='frozen';
  const frozen=loadDiscoveryState(source,{root:proofDir('frozen',frozenRef)});
  const counts=(s,time=now)=>{
    const c=discoveryProcessingSummary(source,s,time).counts;
    requireTrue(!c.invalidRecords&&!c.duplicateOpen&&!c.orphanModelReceipts);
    return c;
  };
  requireTrue(counts(frozen,cutoff).over24HoursOperational===(meta?45:3));
  phase='intake';
  const state=loadDiscoveryState(source), before=counts(state);
  const logKey=meta?'lateDeliveryEvidence':'unsentPreparations';
  if(Object.keys(state[logKey]||{}).length===3) return {source,alreadyRecorded:true,changed:0};
  requireTrue(!state[logKey]);
  const oldOutbox=hash(state.outbox), previous=hash([state.inFlight||null,state.receiptPending||[],state.hold||null,state.updatedAt]);
  let changed;
  if(meta) {
    phase='delivery-proof';
    const history=metaRefs.map((ref,i)=>{
      const dir=proofDir('abc'[i],ref);
      return {ref,drafts:read(dir,'deals-pending-meta-instagram').deals,
        queue:read(dir,'deals-pending-all').deals,feedback:read(dir,'deal-review-feedback').events};
    });
    changed=reconcileDeliveries({state,frozen,history,events:read('.','deal-review-feedback').events,now});
    console.log('Verified prior Slack deliveries',changed);
    if(changed) {
      requireTrue(state.counts.pending>=changed&&Number.isSafeInteger(state.counts.closed));
      state.counts.pending-=changed;
      state.counts.closed+=changed;
    }
  } else {
    phase='preparation-proof';
    const snapshots={};
    failedPreparations.forEach(([prior,ref],i)=>{
      for(const [name,sha] of [['pre',prior],['post',ref]]) {
        const root=proofDir(name+(i===0?'22':'27'),sha);
        snapshots[sha]=loadDiscoveryState(source,{root});
      }
    });
    changed=recoverUnsent({state,frozen,snapshots,now,archivedVersion});
    console.log('Verified unsent preparations',changed);
  }
  phase='cohort';
  const audit=Object.keys(state[logKey]||{});
  requireTrue(changed===3&&audit.length===3&&hash(state.outbox)===oldOutbox
    &&hash([state.inFlight||null,state.receiptPending||[],state.hold||null,state.updatedAt])===previous);
  const archived=archivedCollectorRows(source,state);
  for(const t of audit) {
    const row=meta?state[logKey][t].row:state.queue.find(r=>token(r)===t);
    requireTrue(row&&token(row)===t&&archivedVersion(source,row.key,row.version)
      &&(meta?state.decisions[t]?.status==='handed-off':archived.has(row)));
  }
  phase='balance';
  const after=counts(state);
  requireTrue(after.over24HoursOperational===before.over24HoursOperational-changed
    &&after.openOperational===before.openOperational-changed
    &&after.recordedVersions===before.recordedVersions
    &&after.pendingModelReceipts===before.pendingModelReceipts-(meta?0:changed)
    &&after.awaitingDelivery===before.awaitingDelivery);
  phase='encrypted-readback';
  const expected=hash(state);
  requireTrue(saveDiscoveryState(source,state).changed);
  requireTrue(hash(loadDiscoveryState(source))===expected);
  phase='publish';
  const result=publishDiscoveryCheckpoint(source,{force:true});
  requireTrue(result.published&&/^[a-f0-9]{40}$/.test(result.head));
  return {source,changed,head:result.head,remainingOver24:after.over24HoursOperational,invalid:after.invalidRecords};
}
try {console.log('RECOVERY',JSON.stringify(run(process.argv[2])));}
catch {console.error('Recovery stopped during',phase);process.exitCode=1;}
