import {reconcileDeliveries} from './late-delivery-proof.mjs';
import {historicalGraphRecord} from '../scraper/instagram-media-checkpoint.js';
import fs from 'node:fs';
import {discoveryProcessingSummary} from './discovery-work.mjs';
import {archivedVersion,needsSettlement} from '../scraper/discovery-archive.js';
import {loadDiscoveryState,discoveryReceiptKey} from '../scraper/discovery-work-state.js';
import {archivedCollectorRows} from '../scraper/discovery-collector-state.js';
import {discoveryCandidateHash,discoveryDeliveryReceipt} from '../scraper/discovery-work-handoff.js';
const token=r=>discoveryReceiptKey(r.key,r.version), start=Date.parse('2026-12-28T20:09:30.753Z'), now=Date.now();
const reason=r=>['superseded-version','version-changed','age-window-unreviewed','review-window-ended','historical-current-proof-required','metadata-missing','model-receipt-pending','media-or-evidence-missing','pending','unclassified','candidate-handoff-pending','model-submitted','uncertain-model','historical-media-incomplete','ad-evidence-pending','ad-received','media-retry','carousel-visual-coverage','carousel-next','model-deferred','original-evidence-required','provider-hold','model-error','ocr-pending','awaiting-selection','expired','delivered','no-concrete-offer','missing-original','non-vienna-location','truncated-text','ocr-deferred','visual-coverage','carousel-incomplete','packet','missing-text'].includes(r?.reason) ? r.reason:'other';
function stat(source,root,at){
 const s=loadDiscoveryState(source,{root}),arch=archivedCollectorRows(source,s), keys=new Map(),pending=new Set(s.receiptPending||[]);
 if(s.inFlight)pending.add(token(s.inFlight));
 const counts=discoveryProcessingSummary(source,s,new Date(at)).counts;
 for (const [k,rows] of Object.entries({queue:s.queue,delivery:s.outbox,decided:Object.values(s.decisions||{})}))for(const r of rows){
   const t=token(r),rec=s.receipts[t],tag=archivedVersion(source,r.key,r.version);
   const group=k!=='queue'?k:['superseded-version','version-changed','age-window-unreviewed','review-window-ended'].includes(r.reason)?'history':r.parked||['metadata-missing','historical-current-proof-required'].includes(r.reason)?'parked':arch.has(r)?'archive':'active';
   keys.set(t,{r,group,tag,pending:pending.has(t),rec,aged:at-Date.parse(r.firstSeenAt)>=86400000});
 }
 if([...keys.values()].filter(x=>x.group==='active'&&x.aged).length!==counts.over24HoursOperational)throw Error('totals');
 return {s,keys,counts};
}
const inc=(f,k)=>f[k]=(f[k]||0)+1;
function group(x){
 const r=x.r;
 if(x.group!=='active')return x.group;
 return x.pending||['submitted','uncertain'].includes(r.model?.status)?'model':
   needsSettlement(r)||x.rec?.stage==='candidate-retained'?'candidate':'ordinary';
}
function run(){
 const tally={};
 for(const source of ['meta-instagram','instagram-ai']){
  const a=stat(source,'frozen',start),b=stat(source,'.',now),before=stat(source,'early',Date.parse('2026-12-28T19:31:19.542Z'));
  const all=[...a.keys].filter(([,v])=>v.aged&&v.group==='active');
  if(all.length!==(source==='instagram-ai'?3:45))throw Error('wrong snapshot');
  const obj=tally[source]={atCut:all.length,active:b.counts.openOperational,over24:b.counts.over24HoursOperational,invalid:b.counts.invalidRecords,transition:{},live:{},additionalAged:{},pending:b.counts.pendingModelReceipts,delivery:b.counts.awaitingDelivery};
  for(const [t,x]of all){
   const y=b.keys.get(t);
   inc(obj.transition,[before.keys.get(t)?.group||'new',group(x),reason(x.r),y?group(y):'missing',reason(y?.r)].join('/'));
  }
  for(const [t,x] of b.keys){
   if(!x.aged||x.group!=='active')continue;
   const r=x.r, row=r.item||{},e=r.evidence||{},d=r.deal||r.revisedCandidate?.deal||r.retainedCandidate?.deal;
   const expired=Date.parse(row.timestamp)<now-7*864e5;
   const prev=[...b.keys.values()].filter(v=>v.r.key===r.key&&v.r.version!==r.version);
   const sha=d&&discoveryCandidateHash(d);
   const match=!!sha && Object.entries(b.s.receipts||{}).some(([k,v])=>v.candidateHash===sha&&discoveryDeliveryReceipt(k,v));
   const parts=[group(x),reason(r),x.tag?'tagged':'untagged',r.kind==='ad'?'ad':row.id?'post':'other',expired?'7d+':row.timestamp?'recent':'undated'];
   const flags={pending:x.pending,submitted:r.model?.status==='submitted',uncertain:r.model?.status==='uncertain',response:!!(r.model?.response||r.model?.responseId||r.model?.result),rDeal:!!r.deal,retained:!!r.retainedCandidate,revised:!!r.revisedCandidate,retainedReceipt:x.rec?.stage==='candidate-retained',exactReceipt:!!x.rec&&discoveryDeliveryReceipt(t,x.rec),match,history:!!r.historicalMedia,ai:!!e.ai,aiFailed:!!e.aiError,needsReceipt:!!e.aiFailure?.needsReceipt,evidence:!!r.evidence,decision:!!e.localDecision,stored:!!b.s.mediaCache?.[row.id],sameKey:prev.length>0,otherDelivered:prev.some(v=>v.rec&&discoveryDeliveryReceipt(token(v.r),v.rec)),otherCandidate:prev.some(v=>v.group==='delivery'),coverage:!!r.mediaLastAttemptAt,hasMedia:!!row.media_url,hasCaption:!!row.caption,children:!!row.children?.data?.length};
   inc(all.some(([k])=>k===t)?obj.live:obj.additionalAged,[...parts,...Object.keys(flags).filter(k=>flags[k])].join('/'));
  }
 }
 const fc=stat('firecrawl2','.',now),f=fc.s;
 tally.firecrawl={active:!!f.activeAgentJob,pause:f.searchRetryAt>now,open:fc.counts.openOperational,delivery:fc.counts.awaitingDelivery,invalid:fc.counts.invalidRecords,stages:{}};
 for(const x of fc.keys.values())if(x.group==='active')inc(tally.firecrawl.stages,[reason(x.r),x.r.item?.kind==='agent'?'agent':'index',x.aged?'aged':'recent'].join('/'));
 const ids=['a','b','c'];
 const read=(name,dir='.')=>JSON.parse(fs.readFileSync(dir+'/docs/'+name+'.json'));
 const olds=ids.map(dir=>({drafts:read('deals-pending-meta-instagram',dir).deals,queue:read('deals-pending-all',dir).deals,feedback:read('deal-review-feedback',dir).events}));
 const active=read('deal-review-feedback').events;
 for(const source of ['meta-instagram','instagram-ai']){
  const a=stat(source,'frozen',start), b=stat(source,'.',now), f=tally[source].lineage={};
  for(const [t,x] of a.keys){
    if(x.group!=='active'||!x.aged)continue;
    const y=b.keys.get(t);
    if(!['candidate','model'].includes(group(x)))continue;
    const r=x.r,d=r.retainedCandidate?.deal||r.revisedCandidate?.deal,rec=x.rec;
    const same=[...b.keys.values()].filter(z=>z.r.key===r.key&&z.r.version!==r.version);
    if(!d){
      const ce=b.s.mediaCache?.[r.item?.id],z=r.evidence;
      inc(f,[group(x),r.model?.status==='submitted'?'submitted':'pending',y?group(y):'missing',ce?.ai?'storedAI':'none',z?.aiPending?'pendingAI':'other',z?.aiFailure?.needsReceipt?'needsReceipt':'noFlag',
      Date.parse(r.model?.at)>=Date.parse('2026-12-27T12:30Z')&&Date.parse(r.model?.at)<Date.parse('2026-12-27T13:00Z')?'batch27':'other',
      same.length?'sibling':'unique',...same.map(n=>[group(n),reason(n.r),n.r.model?.status==='complete'?'response':'unsettled'].join('-'))].join('/'));
      continue;
    }
    const hints=[];
    for(const [i,old] of olds.entries()) {
     const original=old.drafts.find(q=>q.id===d.id);
     if(!original)continue;
     const raw=discoveryCandidateHash(original);
     const revised=discoveryCandidateHash({...d,discoveredAt:original.discoveredAt,pipelineLifecycle:{...d.pipelineLifecycle,discoveredAt:original.discoveredAt,extractedAt:original.pipelineLifecycle?.extractedAt}});
     const event=old.feedback.filter(q=>q.dealId===d.id && q.url===d.url);
     const q=old.queue.find(q=>q.id===d.id && q.slackTs && event.some(e=>q.slackTs===e.slackTs));
     const flags={exact:raw===discoveryCandidateHash(d),clock:raw===revised,receipt:raw===rec?.candidateHash,one:event.length===1,queued:!!q,current:active.some(e=>e.dealId===d.id && e.slackTs===q?.slackTs && e.url===d.url),ts:!!q && rec?.slackTs===q.slackTs,branch:d.location===original.location,brand:d.brand===original.brand,title:d.title===original.title,description:d.description===original.description,rawId:r.item?.id===original.id.slice(8),expired:Date.parse(d.validUntil)<now};
     hints.push(ids[i]+':'+Object.keys(flags).filter(k=>flags[k]).join(','));
    }
    inc(f,[(r.revisedCandidate?'revised':'retained'),y?group(y):'missing',...hints].join('/'));
  }
 }

 const source='meta-instagram',cut=stat(source,'frozen',start),live=stat(source,'.',now),old22=stat(source,'beforeMeta',now),failed22=stat(source,'afterMeta',now);
 const activeSet=new Set([...cut.keys].filter(([,v])=>v.aged&&v.group==='active').map(([t])=>t));
 const earlyCheck={hasFlight:!!failed22.s.inFlight,owner:String(failed22.s.inFlight?.owner)==='51085300769',rows:{},delivery:{},blocked:{}};
 const changes=reconcileDeliveries({state:live.s,frozen:cut.s,history:olds.map((s,i)=>({...s,ref:['8de346848f4aebfe7f98a4ae1d047913ff4aea59','8c7d74828ccaecee4848722b438a0f0092fb4928','fef7ac65453ee8e87e5d1167affba2ab2e24a04d'][i]})),events:active,now:new Date(now)});
 earlyCheck.proven=changes;
 for(const t of activeSet){
   const x=cut.keys.get(t),y=live.keys.get(t);
   if(group(x)==='model'){
     const e=x.r.evidence||{}, before=old22.keys.get(t),after=failed22.keys.get(t);
     const mark=['at'+([21,22,23,24,25,26,27,28].includes(new Date(x.r.mediaLastAttemptAt).getUTCDate())?new Date(x.r.mediaLastAttemptAt).getUTCDate():'other')];
     const flags={before:!!before,after:!!after,wasPending:before?.pending,thenPending:after?.pending,flight:failed22.s.inFlight&&token(failed22.s.inFlight)===t,needsReceipt:!!e.aiFailure?.needsReceipt,hasText:!!e.ocrText,hasPost:!!x.r.item?.caption,ai:!!e.ai,storedResult:!!live.s.mediaCache?.[x.r.item.id]?.ai};
     inc(earlyCheck.rows,[...mark,...Object.keys(flags).filter(k=>flags[k])].join('/'));
   }
   if(group(x)==='candidate'){
    const r=x.r,d=r.retainedCandidate?.deal||r.revisedCandidate?.deal;
    if(!d)continue;
    const i=olds.findIndex((s,j)=>s.drafts.some(o=>o.id===d.id)&&s.feedback.some(o=>o.dealId===d.id));
    if(i<0){inc(earlyCheck.blocked,'noHistory');continue;}
    const orig=olds[i].drafts.find(o=>o.id===d.id),ev=olds[i].feedback.find(o=>o.dealId===d.id),rec=x.rec;
    const flags={done:!!live.s.lateDeliveryEvidence?.[t],status:r.status==='open',string:r.item.id===d.id.slice(8),rawClock:d.discoveredAt===orig.discoveredAt,changedClock:d.discoveredAt!==orig.discoveredAt,life:d.pipelineLifecycle?.stage==='extracted',extracted:d.pipelineLifecycle?.extractedAt===d.discoveredAt,stamp:Date.parse(r.item.timestamp)===Date.parse(orig.pubDate),receiptSecond:!!rec&&Math.floor(Date.parse(rec.at)/1000)===Math.floor(Date.parse(ev.slackSentAt)/1000),aiPending:!!r.evidence?.aiPending,prior:!!cut.s.decisions[t],currentSame:!!y&&r.reason===y.r.reason,currentAgain:!!y&&r.firstSeenAt===y.r.firstSeenAt,sameIdentity:token(historicalGraphRecord(r))===t,matchEvent:['key','offerKey','postKey','dealId','url','brand','title','category','source','originSource','slackTs','slackThreadTs','slackSentAt','socialFoodReview'].every(k=>active.some(z=>z.dealId===d.id&&z[k]===ev[k]))};
    inc(earlyCheck.delivery,[r.revisedCandidate?'revised':'retained',...Object.keys(flags).filter(k=>flags[k])].join('/'));
   }
 }
 return earlyCheck;
}
try{console.log('AUDIT',JSON.stringify(run()));}catch{console.error('Aggregate check failed');process.exitCode=1}
