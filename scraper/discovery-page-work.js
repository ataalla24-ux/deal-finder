import {gzipSync} from 'node:zlib';
import {openCollectorState,discoveryVersion} from './discovery-collector-state.js';
import {discoveryCandidateHash} from './discovery-work-handoff.js';

// Capture a public response before parsing. No headers, cookies, browser
// state or provider credentials. Nested offers wait for the caller's ordinary
// verification and selection before they can become private handoffs.
export function openPageIntake(source,options={}) {
  const work=options.work||openCollectorState(source,options);
  const captured=new Map();
  let failed=false;
  function check() {if(failed)throw Error('discovery-page-checkpoint-failed');}
  function protect(fn) {
    return (...args)=>{
      check();
      try{return fn(...args);}catch(error){failed=true;throw error;}
    };
  }
  const checkpoint=protect(()=>work.checkpoint());
  const capture=protect((key,body,metadata={})=>{
    const bytes=typeof body==='string'||Buffer.isBuffer(body)?body:JSON.stringify(body);
    if(bytes==null)throw Error('invalid-discovery-page');
    const material={...metadata,bodyHash:discoveryVersion(bytes)};
    const row=work.receive(key,{...material,content:gzipSync(bytes).toString('base64')},material);
    captured.set(key,row?.firstSeenAt??work.firstSeen(key,material));
    if(row&&!row.children)checkpoint();
    return row;
  });
  const parsed=protect((row,deals,{empty='parsed-no-concrete-offer',retry='',incomplete=''}={})=>{
    if(!row)return new Map();
    if(row.children) return new Map(work.pending().filter(c=>!c.parked&&c.item.deal
      &&c.parent?.key===row.key&&c.parent.version===row.version).map(c=>[discoveryCandidateHash(c.item.deal),c]));
    if(!deals.length) {
      if(retry||incomplete)work.defer(row,retry||incomplete);
      else work.close(row,empty);
      return new Map();
    }
    const unique=[...new Map(deals.map(d=>[discoveryCandidateHash(d),d]))].sort(([a],[b])=>a.localeCompare(b));
    const children=unique.map(([hash,deal])=>({key:row.key+'#offer-'+hash,item:{deal},material:hash}));
    // Keep an unread part of a mixed page independent of its valid offers.
    // Binding it to the page version avoids closing a different response.
    if(incomplete)children.push({key:row.key+'#unresolved',item:{pageVersion:row.version},material:row.version});
    const pending=work.split(row,children);
    const bindings=new Map();
    for(let i=0;i<pending.length;i++) {
      const child=pending[i];
      if(!child||child.parked)continue;
      if(i===unique.length){work.defer(child,incomplete);continue;}
      bindings.set(unique[i][0],child);
      work.defer(child,'verification-required');
    }
    return bindings;
  });
  const finish=protect(candidates=>{
    const exact=new Map(candidates.map(deal=>[discoveryCandidateHash(deal),deal]));
    for(const row of work.pending()) {
      if(row.parked||!row.item.deal||row.children)continue;
      const deal=exact.get(discoveryCandidateHash(row.verifiedDeal||row.item.deal));
      if(deal)work.stage(row,deal);
    }
    return checkpoint();
  });
  return {work,capture,capturedAt:key=>captured.get(key),parsed,finish,checkpoint,check};
}
