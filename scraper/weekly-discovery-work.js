// Side ledger only: catalog and provider requests, ranking, files and the
// approval path belong to the existing weekly collectors.
import {openCollectorState,discoveryVersion} from './discovery-collector-state.js';
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';

function unavailable(work,scope) {
  work.defer(work.receive(discoveryVersion(['access',scope]),{kind:'access',scope}),'page-unavailable');
}
function accessed(work,scope) {
  for (const row of work.pending()) {
    if (row.item.kind==='access' && row.item.scope===scope) work.close(row,'access-restored',true);
  }
}
function candidate(work,deal,parent) {
  if (!deal?.id || !deal.title || !deal.url) throw Error('invalid-weekly-candidate');
  // Candidate identity includes the original generated ID and date; a
  // receipt for a former week cannot deliver a changed offer.
  const row=work.receive(discoveryVersion(['weekly-output',deal.id]),{kind:'candidate',deal},deal);
  if (!row) return;
  if (parent) row.parent={key:parent.key,version:parent.version};
  work.stage(row,deal);
}

export function flightWork(work=openCollectorState('flights')) {
  const mapped=new Map(),unresolved=new Set();
  let persistenceError;
  return {
    receive(provider,fares,search) {
      try {
        if (!Array.isArray(fares)) {
          unavailable(work,provider);
          work.checkpoint();
          return;
        }
        accessed(work,provider);
        const rows=fares.map(fare=>{
          const item={kind:'fare',provider,fare,search};
          const row=work.receive(discoveryVersion(['fare',provider,fare]),item);
          if(row)unresolved.add(row);
          return row;
        });
        work.checkpoint();
        return (i,result)=>{
          const row=rows[i];
          if (row && result) mapped.set(result,row);
        };
      } catch(error) {
        // Promise.allSettled may isolate a provider error, never a failed
        // private checkpoint. The caller checks this before returning.
        persistenceError=error;
        throw error;
      }
    },
    errors(errors) {
      if(persistenceError)throw persistenceError;
      for(const {provider} of errors)unavailable(work,provider);
      if(errors.length)work.checkpoint();
    },
    finish(selected,deals) {
      if(selected.length!==deals.length)throw Error('weekly-result-mismatch');
      const selectedRows=new Set();
      for(const [i,result] of selected.entries()) {
        const row=mapped.get(result);
        candidate(work,deals[i],row);
        if(row)selectedRows.add(row);
      }
      for(const [result,row] of mapped) {
        if(!unresolved.delete(row))continue;
        if(selectedRows.has(row)) {
          work.close(row,'mapped-to-candidate',true);
          continue;
        }
        const {minNights,maxNights,maxPrice}=row.item.search;
        if(!Number.isFinite(result.tripDurationDays))work.defer(row,'verification-required');
        else if(result.tripDurationDays<minNights || result.tripDurationDays>maxNights)work.close(row,'trip-length');
        else if(maxPrice!==null && result.price.value>maxPrice)work.close(row,'above-flight-price');
        else work.close(row,'duplicate-or-below-existing-ranking');
      }
      for(const row of unresolved)work.defer(row,'verification-required');
      return work.checkpoint();
    },
  };
}

export function churchWork(work) {
  const pages=new Map();
  return event=>{
    const {scope,action}=event;
    if(typeof scope!=='string' || !scope)throw Error('invalid-church-scope');
    const inputs=pages.get(scope)||[];
    if(action==='page' || action==='catalog') {
      const item=event.item;
      if(typeof item?.url!=='string'|| !item.url)throw Error('invalid-church-source');
      const locator=discoveryVersion([scope,item.url]);
      if(action==='page' && !item.html)unavailable(work,locator);
      else {
        accessed(work,locator);
        const row=work.receive(locator,{kind:action,scope,...item});
        if(row)inputs.push(row);
      }
      pages.set(scope,inputs);
    } else if(action==='result') {
      if(!pages.has(scope) || !Array.isArray(event.deals)) throw Error('missing-church-observation');
      const parent=inputs.find(row=>!row.item.partial);
      for(const deal of event.deals)candidate(work,deal,parent);
      for(const row of inputs) {
        if(row.item.partial)work.defer(row,'original-evidence-required');
        else if(!event.deals.length)work.close(row,'unsupported-church');
        else work.close(row,'evaluated-for-church-listings',true);
      }
      pages.delete(scope);
    } else throw Error('invalid-church-action');
    work.checkpoint();
  };
}

// A single child process holds the original run counters. A Python source
// gets an acknowledgement after every local encrypted checkpoint and before
// applying the next filter. No page content is passed on the command line.
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const source=process.argv[2];
  if(!['churches','freikirchen'].includes(source))throw Error('unknown-church-collector');
  const accept=churchWork(openCollectorState(source,{required:true}));
  for await (const line of createInterface({input:process.stdin,crlfDelay:Infinity})) {
    try {accept(JSON.parse(line));}
    catch {throw Error('weekly-checkpoint-failed');}
    process.stdout.write('saved\n');
  }
}
