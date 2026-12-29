import {discoveryReceiptKey} from './discovery-work-state.js';
import {firecrawlEvidencePlan} from './firecrawl-evidence-recovery.js';
import {resolvePreviousAgent} from './firecrawl-agent-utils.js';
import {openCollectorState, discoveryVersion} from './discovery-collector-state.js';
import {isConcreteFirecrawlSearchResult, parseFirecrawlIndexRow} from './firecrawl-search-utils.js';
import {getExcludedGastroDiscoverySource} from './firecrawl-gastro-discovery-policy.js';
import {isVorteilsclubDeal} from './deal-discovery-policy.js';
import {getNonGuaranteedPromotionReason} from './promotion-quality-utils.js';
import {canonicalInstagramPostKey} from './deal-evidence-utils.js';
import {loadInstagramGraphEvidence} from './instagram-graph-evidence.js';
import {discoveryCandidateHash} from './discovery-work-handoff.js';

const reference = Symbol('firecrawl-input');
const object = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const blocked = /^(?:wrong-host|wrong-owner|invalid-original-source|excluded-downstream-source:.*|instagram-target-returned-web-result|web-target-returned-other-domain|vienna-vorteilsclub|non-guaranteed-prize)$/;
const urlOf = raw => raw?.original_post_url || raw?.post_url || raw?.url || raw?.metadata?.sourceURL || raw?.metadata?.url;
const targetId = target => target.id || target.url;
const agentFields = {gastro2:'deals',food3:'offers',firecrawl2:'posts',firecrawl4:'deals',firecrawl5:'offers'};

// Parse each original result again, including deferred ones. Keep snippets
// distinct from the original page and never turn a discovery time into a date.
export function openFirecrawlWork(source,options={}) {
  const now=options.now || new Date();
  const work=openCollectorState(source,{...options,now});
  const seen=new Set();
  const graph=options.graph || loadInstagramGraphEvidence(options.graphEvidencePath).byKey;
  let observed=0;
  const recovered=new Set();
  function checkpoint(force=false) {
    try { return work.checkpoint({observed},{force}); }
    catch (cause) { throw Object.assign(Error('firecrawl-checkpoint-failed',{cause}),{checkpointFailed:true}); }
  }
  function pauseSearch(retryAt) {
    if (!Number.isFinite(retryAt) || retryAt <= +now) throw Error('Invalid Firecrawl pause');
    work.store.searchRetryAt = Math.max(retryAt,work.store.searchRetryAt || 0);
    checkpoint();
  }
  function saveCompletion(finished,input,completion) {
    if(String(completion?.status).trim().toLowerCase()!=='completed' || completion.success===false) return;
    if(completion.id!=null && completion.id!==finished) throw Error('firecrawl-job-mismatch');
    let data=completion.data;
    if(typeof data==='string') {
      try { data=JSON.parse(data); } catch { data=null; }
    }
    const rows=data?.[agentFields[source]];
    if(input && Array.isArray(rows)) {
      register('agent',rows,input.target,input.at);
    } else if(completion.data!=null) {
      // Old job IDs lack a trusted target. Keep unbound or malformed results
      // private, outside evaluation and handoff. Never guess a rotated target.
      (work.store.heldAgentResults??=[]).push({jobId:finished,input,data:completion.data});
    }
  }
  function onJob(jobId,{target,finished,completion}={}) {
    const store=work.store;
    try {
      if(jobId) {
        if(store.activeAgentJob || store.activeAgentInput) throw Error('firecrawl-job-already-open');
        store.activeAgentJob=jobId;
        if(target) store.activeAgentInput={jobId,target:structuredClone(target),at:now.toISOString()};
      } else {
        const input=store.activeAgentInput;
        if(!finished || finished!==store.activeAgentJob || (input && input.jobId!==finished))
          throw Error('firecrawl-job-mismatch');
        saveCompletion(finished,input,completion);
        delete store.activeAgentJob;
        delete store.activeAgentInput;
      }
    } catch (cause) {
      throw Object.assign(Error('firecrawl-agent-receipt-failed',{cause}),{checkpointFailed:true});
    }
    // Flush preceding search batches with the job before the first poll.
    // Success writes the rows and clears the job in the same encrypted state.
    checkpoint(true);
  }
  async function resume(client) {
    if (work.store.searchRetryAt > +now) throw Object.assign(Error('Firecrawl Search rate limit – Warteschlange pausiert'), {
      statusCode: 429, retryAt: work.store.searchRetryAt,
    });
    delete work.store.searchRetryAt;
    if (work.store.activeAgentJob) {
      const finished=work.store.activeAgentJob;
      const completion=await resolvePreviousAgent(client,finished);
      onJob(null,{finished,completion});
    }
  }
  function register(kind, rows, target, startedAt) {
    // A restart is not a newer discovery of the same original.
    function mark(row) {
      if(!row) return;
      if(Date.parse(startedAt)<Date.parse(row.firstSeenAt)) row.firstSeenAt=startedAt;
      if(!row.children) seen.add(row);
    }
    observed+=rows.length;
    const groups=new Map();
    for (const raw of rows) {
      const item={kind,target,raw};
      const identity=[kind,targetId(target),target.url,urlOf(raw) || discoveryVersion(raw??null)];
      // Ignore index ranking, request IDs and scrape times in the version,
      // but retain the full original row for replay in encrypted storage.
      const material=kind==='agent' ? item : [identity,target.requireOwner,
        raw?.title,raw?.description,raw?.markdown,raw?.metadata?.title,raw?.metadata?.description];
      const key='firecrawl:'+discoveryVersion(identity);
      if (!groups.has(key)) groups.set(key,[]);
      groups.get(key).push({key:key+':'+discoveryVersion(material),item,material});
    }
    for (const [key, children] of groups) {
      const unique=new Map(children.map(child=>[discoveryVersion(child.material),child]));
      if (unique.size===1) {
        for(const child of children) {
          const row=work.receive(child.key,child.item,child.material);
          mark(row);
        }
        continue;
      }
      // An agent may describe separate products or dates at the same URL.
      // Keep each distinct result independently addressable, in stable order.
      const variants=[...unique].sort(([a],[b])=>a.localeCompare(b)).map(([,child])=>child);
      const parent=work.receive(key+':group',{kind:'group',target,raw:rowsFor(children)},variants.map(v=>v.material));
      if(parent) {
        mark(parent);
        for(const row of work.split(parent,variants)) mark(row);
      }
    }
  }
  function rowsFor(children) {return children.map(c=>c.item.raw);}
  function record(kind, rows, target) {
    try {
      if (!rows.length) return;
      register(kind,rows,target);
      checkpoint();
    }
    catch (cause) { throw Object.assign(Error('firecrawl-input-not-saved',{cause}),{checkpointFailed:true}); }
  }
  const index = (target={}) => (rows,kind,url,requireOwner) => record(kind,rows,{...target,url,requireOwner});
  const agent = (rows,target) => record('agent',rows,target);

  function evaluate(row, normalize) {
    const {kind,target,raw}=row.item;
    if(!object(raw)) return {reason:'unreadable-row'};
    if(isVorteilsclubDeal(raw) || isVorteilsclubDeal(urlOf(raw))) return {reason:'vienna-vorteilsclub'};
    if(kind==='agent') {
      const signal=[raw.item_given_away,raw.item_or_service,raw.product_type,raw.offer_type,raw.offer_description,raw.participation_conditions].filter(Boolean).join(' ');
      if(getNonGuaranteedPromotionReason(signal)) return {reason:'non-guaranteed-prize'};
      return normalize({...raw,discovery_method:'firecrawl-agent'},target,kind);
    }
    const parsed=parseFirecrawlIndexRow(raw,kind,target.url,target);
    if(!parsed.candidate) return parsed;
    const candidate=parsed.candidate;
    if(new URL(target.url).hostname.replace(/^www\./,'')==='westfield.com') return {reason:'centre-original-required'};
    if(['gastro2','firecrawl4'].includes(source)) {
      const forbidden=getExcludedGastroDiscoverySource(candidate,candidate.url);
      if(forbidden) return {reason:'excluded-downstream-source:'+forbidden};
    }
    if(!isConcreteFirecrawlSearchResult(candidate)) {
      // Reuse only the exact, accepted post. The normal verifier below
      // still has to confirm its age, merchant, location and actual offer.
      const post=kind==='instagram' && graph.get(canonicalInstagramPostKey(candidate.url));
      if(!post || post.graphAccepted!==true || post.isRepost || post.blockingReason
          || !post.caption || !post.ownerUsername || (candidate.ownerUsername && candidate.ownerUsername!==post.ownerUsername)
          || !isConcreteFirecrawlSearchResult({description:post.caption})) {
        if(getNonGuaranteedPromotionReason([candidate.title,candidate.description].join(' '))) return {reason:'non-guaranteed-prize'};
        return {reason:'original-evidence-required'};
      }
      candidate.description=post.caption;
      candidate.title=post.ownerUsername;
      candidate.ownerUsername=post.ownerUsername;
    }
    return normalize(candidate,target,kind);
  }
  function drain(normalize, stats=[], {receivedOnly=false}={}) {
    const deals=[],rejected=[];
    // Reconsider otherwise deferred rows only when a new exact original
    // arrived. The ordinary verifier and Slack gates still own acceptance.
    const {candidates}=firecrawlEvidencePlan({source,work,graph,now});
    const queue=work.pending().filter(row=>!row.children && !row.parked
      && (!receivedOnly || candidates.has(row) || (row.reason==='received' && !row.deal && !row.model)));
    for(const row of receivedOnly ? queue : [...queue,...work.outgoing()]) {
      const outgoing=Boolean(row.deal);
      if(row.recoveredGraphOriginal && !candidates.has(row))continue;
      if(candidates.has(row))recovered.add(discoveryReceiptKey(row.key,row.version));
      let result;
      try { result=candidates.has(row)?{deal:candidates.get(row)}:evaluate(row,normalize); }
      catch { result={reason:'unreadable-row'}; }
      const {deal,reason}=result;
      if(reason) {
        if(outgoing) {
          if(blocked.test(reason)) work.park(row,reason);
          continue;
        }
        if(blocked.test(reason) || (reason==='excluded-giveaway' && getNonGuaranteedPromotionReason(deal?.title))) {
          work.close(row,reason);
          rejected.push({reason});
        } else work.defer(row,reason);
        continue;
      }
      if(!deal?.id || !deal?.url) throw Error('missing-firecrawl-candidate');
      // Do not consume the freshness marker before the verifier has finished.
      if(!outgoing && !candidates.has(row)) work.defer(row,'verification-required');
      const stat=seen.has(row) && stats.find(s=>s.id===targetId(row.item.target) || s.url===row.item.target.url && s.url);
      if(stat) stat.normalizedCandidates=(stat.normalizedCandidates||0)+1;
      deals.push({...deal,discoveredAt:row.firstSeenAt,[reference]:row});
    }
    if(!receivedOnly||queue.length)checkpoint();
    return {deals,rejected,...(receivedOnly && {inspected:queue.length})};
  }
  const verification={
    requireOriginal:true,
    previousAttempt:deal=>deal[reference]?.attemptedAt || (deal[reference]?.deal ? deal[reference].updatedAt : ''),
    onVerification:(deal,reason,attempted)=>{
      const row=deal[reference];
      if(!row) return;
      if(attempted) row.attemptedAt=now.toISOString();
      if(row.deal) return;
      work.defer(row,reason);
    },
  };
  function finish(verifiedDeals) {
    const distinct=new Map();
    for(const deal of verifiedDeals) {
      const row=deal[reference];
      delete deal[reference];
      const checked=['verified-original-post','verified-meta-graph'].includes(deal.postVerification?.status)
        || deal.webVerification?.status==='verified-source-page' && deal.webVerification.exactOffer && deal.webVerification.exactVienna;
      if(!checked) {
        if(row && !row.deal) work.defer(row,'original-evidence-required');
        continue;
      }
      distinct.set(discoveryCandidateHash(deal),deal);
      if(!row) continue;
      if(row.deal) {
        // Verification may refresh a caption or period. Bind the receipt to
        // exactly what the current verifier produced, never to an old card.
        row.deal={...structuredClone(deal),_discoveryWork:row.deal._discoveryWork};
        row.updatedAt=now.toISOString();
      } else work.stage(row,deal);
    }
    if(recovered.size)for(const r of work.outgoing()){
      if(recovered.has(discoveryReceiptKey(r.key,r.version)))r.recoveredGraphOriginal=true;
    }
    verifiedDeals.length=0;
    for(const deal of distinct.values()) verifiedDeals.push(deal);
    const counts=checkpoint();
    const pendingByReason={};
    for(const row of work.pending()) {
      pendingByReason[row.reason]=(pendingByReason[row.reason]||0)+1;
    }
    return {...counts,observed,pendingByReason,heldAgentResults:work.store.heldAgentResults?.length||0};
  }
  return {agent,index,drain,verification,finish,pauseSearch,onJob,resume};
}
