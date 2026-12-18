import {openCollectorState,discoveryVersion} from './discovery-collector-state.js';
import {canonicalInstagramPostKey} from './deal-evidence-utils.js';
import {discoveryCandidateHash} from './discovery-work-handoff.js';
import {getNonGuaranteedPromotionReason} from './promotion-quality-utils.js';

// Keep only actual media fields. Child paging cursors and Graph request URLs
// may carry credentials and must never be serialized into a work item.
function original(input) {
  const clean={};
  for(const field of ['id','caption','timestamp','username','name','media_type','media_product_type',
    'permalink','media_url','thumbnail_url','like_count','comments_count']) {
    if(['string','number'].includes(typeof input?.[field])) clean[field]=input[field];
  }
  if(Array.isArray(input?.children?.data)) clean.children={data:input.children.data.map(original)};
  return clean;
}
function material(item) {
  const {like_count,comments_count,children,...values}=item;
  for(const field of ['media_url','thumbnail_url']) {
    if(values[field]) try {
      const url=new URL(values[field]);
      values[field]=url.origin+url.pathname;
    } catch { /* An invalid URL must remain distinguishable. */ }
  }
  return {...values,children:children?.data?.map(material)};
}
const keyFor=item=>canonicalInstagramPostKey(item?.permalink)||String(item?.id||'');
const terminal = new Set(['non-vienna-location','source-owner-mismatch','self-syndicated-deal',
  'non-original-repost','expired','expired-offer','vienna-vorteilsclub']);

export function combinedWork(state,now) {
  const work=state||openCollectorState('wien-combined',{now});
  const pending=new Map(),seen=new Set(),verified=new Set();
  let observed=0;
  const token=item=>discoveryVersion(material(original(item)));
  function record(rows,hashtag) {
    try {
      for(const value of rows) {
        const raw=original(value);
        const key=keyFor(raw);
        const row=work.receive(key||'unidentified:'+token(raw),{raw,hashtag},material(raw));
        if(row) seen.add(row);
        observed++;
      }
      work.checkpoint({observed});
    } catch(cause) {
      throw Object.assign(Error('Wien Combined intake failed',{cause}),{intakeFailed:true});
    }
  }
  function resume(entries,localOnly=false) {
    // A previous interrupted run can have more than one revision. A fresh
    // response takes precedence, then the most recently received original.
    const rows=[...work.pending(),...work.outgoing()].sort((a,b)=>Date.parse(b.firstSeenAt)-Date.parse(a.firstSeenAt));
    for(const row of rows) {
      if(row.parked) continue;
      const {raw,hashtag}=row.item;
      const key=keyFor(raw);
      if(!key) {work.defer(row,'metadata-missing');continue;}
      const current=entries.get(key);
      if(current && token(current.item)!==token(raw)) {
        work.defer(row,'conflicting-offer');
        continue;
      }
      if(!current) {
        entries.set(key,{key,item:structuredClone(raw),hashtags:new Set([hashtag]),
          context:{sourceType:'hashtag',sourceName:'#'+hashtag,account:null},
          cached:true,reusedAfterPause:localOnly,restored:true});
      }
      if(!row.deal) {
        pending.set(key,row);
        work.defer(row,'verification-required');
      }
    }
    work.checkpoint({observed});
  }
  function outcome(entry,result) {
    const row=pending.get(entry.key);
    if(!row)return;
    if(result.deal) {verified.add(entry.key);return;}
    if(terminal.has(result.rejection)
      || (result.rejection==='excluded-promotion-type' && getNonGuaranteedPromotionReason(row.item.raw.caption))) work.close(row,result.rejection);
    else work.defer(row,result.rejection==='post-too-old'?'age-window-unreviewed':'media-or-original-needed');
  }
  function finish(deals) {
    const admitted=new Map(deals.map(d=>[canonicalInstagramPostKey(d.url),d]));
    for(const row of work.outgoing()) {
      const offer=admitted.get(row.key);
      if(offer && discoveryCandidateHash(offer)!==discoveryCandidateHash(row.deal)) work.park(row,'conflicting-offer');
    }
    for(const [key,row] of pending) {
      const offer=admitted.get(key);
      if(!verified.has(key)) continue;
      if(offer && String(offer.evidence?.mediaId)===String(row.item.raw.id)) work.stage(row,offer);
      else work.defer(row,'offer-or-duplicate-review');
    }
    return {...work.checkpoint({observed}),observed,restored:pending.size-[...pending.values()].filter(r=>seen.has(r)).length};
  }
  return {record,resume,outcome,finish};
}
