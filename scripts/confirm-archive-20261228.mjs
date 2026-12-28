// Aggregate-only proof. No acquisition, persistence, original IDs or content.
import fs from 'node:fs';
import {discoveryProcessingSummary} from './discovery-work.mjs';
import {archivedVersion,archiveCut} from '../scraper/discovery-archive.js';
import {listDiscoverySources,loadDiscoveryState,discoveryReceiptKey} from '../scraper/discovery-work-state.js';
import {archivedCollectorRows} from '../scraper/discovery-collector-state.js';
import {createGraphCheckpoint} from '../scraper/instagram-media-checkpoint.js';
const isHistory=r=>['superseded-version','version-changed','age-window-unreviewed','review-window-ended'].includes(r.reason);
const held=r=>r.parked||['metadata-missing','historical-current-proof-required'].includes(r.reason);
async function run(){
 const tally={sources:0,inventoryInQueue:0,alreadyHistorical:0,alreadyHeld:0,terminal:0,outbox:0,oldIdentityMissing:0,archived:0,protected:0,protectedModel:0,protectedCandidate:0,otherProtected:0,
  oldWorkLeft:0,otherOrdinary:0,uncoveredBeforeCut:0,afterCut:0,awaitingDelivery:0,invalid:0};
 for(const source of listDiscoverySources()){
   const state=loadDiscoveryState(source),now=new Date();
   const counts=discoveryProcessingSummary(source,state,now).counts;
   const archive=archivedCollectorRows(source,state);
   tally.sources++;
   tally.archived+=counts.archivedOnce||0;
   tally.protected+=counts.protectedOnce||0;
   tally.otherOrdinary+=counts.openOperational-(counts.protectedOnce||0);
   tally.awaitingDelivery+=counts.awaitingDelivery;
   tally.invalid+=counts.invalidRecords+counts.duplicateOpen;
   const pending=new Set(state.receiptPending||[]);
   if(state.inFlight)pending.add(discoveryReceiptKey(state.inFlight.key,state.inFlight.version));
   const tagged=r=>archivedVersion(source,r.key,r.version);
   tally.terminal+=Object.values(state.decisions||{}).filter(tagged).length;
   tally.outbox+=state.outbox.filter(tagged).length;
   for(const r of state.queue){
     if(tagged(r)&&isHistory(r))tally.alreadyHistorical++;
     else if(tagged(r)&&held(r))tally.alreadyHeld++;
     if(held(r)||isHistory(r)) continue;
     if(!archivedVersion(source,r.key,r.version)){
       if(Date.parse(r.firstSeenAt)>Date.parse(archiveCut))tally.afterCut++;
       else tally.uncoveredBeforeCut++;
       continue;
     }
     tally.inventoryInQueue++;
     if(archive.has(r))continue;
     const id=discoveryReceiptKey(r.key,r.version);
     if(pending.has(id)||['submitted','uncertain'].includes(r.model?.status))tally.protectedModel++;
     else if(state.receipts?.[id]?.stage==='candidate-retained'||r.deal||r.revisedCandidate||r.retainedCandidate||r.reason==='candidate-handoff-pending')tally.protectedCandidate++;
     else tally.otherProtected++;
   }
   if(source==='meta-instagram'){
     const cp=createGraphCheckpoint({previous:state,now,owner:'verification',save(){throw Error('disabled')}});
     const rows=cp.resume({forMedia:true}).backlog;
     tally.savedMedia=rows.length;
     tally.modelReceiptsOnly=cp.receiptOnlyCount;
     tally.ordinarySavedSkipped=rows.filter(e=>cp.skipMedia(e)).length;
     const old=JSON.parse(fs.readFileSync('docs/meta-instagram-state.json','utf8')).mediaBacklog;
     tally.publicPlaceholders=old.filter(e=>e.privateWork===true).length;
     const actual=old.filter(e=>e.privateWork!==true);
     tally.publicBacklog=actual.length;
     tally.publicArchive=actual.filter(e=>cp.archivedPost(e)).length;
     tally.publicReceipts=actual.filter(e=>cp.receiptOnly(e)).length;
     tally.publicResumable=actual.filter(e=>!cp.skipMedia(e)).length;
   }
 }
 tally.oldIdentityMissing=6722-tally.inventoryInQueue-tally.alreadyHistorical-tally.alreadyHeld-tally.terminal-tally.outbox;
 tally.oldWorkLeft=tally.inventoryInQueue-tally.archived-tally.protected;
 if(tally.sources!==22||tally.oldWorkLeft!==0||tally.ordinarySavedSkipped!==0||
  tally.protected!==tally.protectedModel+tally.protectedCandidate+tally.otherProtected||
  tally.publicArchive+tally.publicReceipts+tally.publicResumable!==tally.publicBacklog)throw Error('counts');
 return tally;
}
try{console.log('Inventory verification',JSON.stringify(await run()));}
catch {console.error('Evidence or balance validation failed.');process.exitCode=1;}
