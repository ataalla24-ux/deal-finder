import {collectorState,archivedCollectorRows} from '../scraper/discovery-collector-state.js';
import {discoveryDeliveryReceipt} from '../scraper/discovery-work-handoff.js';
import {loadDiscoveryState,discoveryReceiptKey} from '../scraper/discovery-work-state.js';
const source='vienna-merchants',token=r=>discoveryReceiptKey(r.key,r.version);
globalThis.fetch=()=>{throw Error('offline')};
function run(){
 const state=loadDiscoveryState(source),arch=archivedCollectorRows(source,state);
 const work=collectorState(source,structuredClone(state));
 const counts={};
 const add=k=>counts[k]=(counts[k]||0)+1;
 for(const p of state.queue.filter(r=>!r.parked&&!arch.has(r)&&r.reason==='child-pending')){
   add('parents');
   for(const c of p.children||[]){
     const t=token(c);
     const r=state.queue.find(x=>token(x)===t),o=state.outbox.find(x=>token(x)===t);
     if(r)add(arch.has(r)?'archived':r.parked?'parked':'queued');
     if(o)add(o.parent&&token(o.parent)===token(p)?'matchingOutbox':'otherOutbox');
     if(state.decisions[t])add('resolved');
     if(discoveryDeliveryReceipt(t,state.receipts[t]))add('delivered');
     if(!r&&!o&&!state.decisions[t]&&!state.receipts[t])add('missing');
   }
 }
 counts.resolvedOnCheckpoint=work.checkpoint().merged;
 return counts;
}
try{console.log('AUDIT',JSON.stringify(run()));}catch{console.error('Aggregate check failed');process.exitCode=1;}
