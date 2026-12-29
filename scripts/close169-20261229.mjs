import {loadInstagramGraphEvidence} from '../scraper/instagram-graph-evidence.js';
import {canonicalInstagramPostKey} from '../scraper/deal-evidence-utils.js';
import {discoveryDeliveryReceipt,discoveryCandidateHash} from '../scraper/discovery-work-handoff.js';
import {readFileSync} from 'node:fs';
import {researchUrl} from '../scraper/vienna-location-research.js';
import {load} from 'cheerio';
import {gunzipSync} from 'node:zlib';
const saved=loadInstagramGraphEvidence().byKey;
const readDeals=file=>JSON.parse(readFileSync('docs/'+file+'.json','utf8')).deals;
function detail(source,matched,cur) {
 const stats={};let metaState;const add=k=>stats[k]=(stats[k]||0)+1;
 if(source==='meta-instagram'){
   const pending=new Set(cur.s.receiptPending||[]);
   for(const r of matched)if(pending.has(key(r))||r.reason==='model-receipt-pending'){
     add('pending');
     if(cur.s.mediaCache?.[r.item.id]?.ai)add('sameIdCacheResponse');
     if(r.evidence?.ai||r.model?.response)add('localResponse');
     if(cur.s.queue.some(q=>q!==r&&q.item?.id===r.item.id&&q.evidence?.ai))add('differentVersionResponse');
   }
 }
 if(['firecrawl2','firecrawl5'].includes(source))for(const r of matched) {
   const a=r.item?.raw||{};
   const code=canonicalInstagramPostKey(a.original_post_url||a.post_url||a.url||a.metadata?.sourceURL||a.metadata?.url||'');
   add(saved.has(code)?'graphMatch':'noMatch');
 }
 if(source==='instagram-ai')for(const r of matched) {
   const k=canonicalInstagramPostKey(r.item?.url);
   const p=saved.get(k);
   const type=r.reason==='web-access-paused'?'paused':'mixed';
   add(type+'-'+(!p?'absent':p.blockingReason||p.isRepost?'blocked':!p.mediaId||!p.caption||!p.ownerUsername?'noOriginal':!(+now-Date.parse(p.sourcePublishedAt)>=0&&+now-Date.parse(p.sourcePublishedAt)<7*86400000)?'old':!p.graphAccepted?'held':'accepted'));
   if(p&&!(+now-Date.parse(p.verifiedAt)>=0&&+now-Date.parse(p.verifiedAt)<36*3600000))add(type+'-notFresh');
   if(p&&p.graphAccepted&&p.mediaId) {
      const row=metaState??=loadDiscoveryState('meta-instagram');
      if(row.outbox.some(x=>x.deal?.metaGraphMediaId===p.mediaId))add(type+'-inOutbox');
   }
 }
 if(source==='vienna-merchants')for(const r of matched)for(const child of r.children||[]){
   const ob=cur.s.outbox.find(t=>key(t)===key(child));
   if(discoveryDeliveryReceipt(key(child),cur.s.receipts?.[key(child)]))add('confirmed');
   if(!ob?.deal){add('notFound');continue;}
   add('outbox');
   const h=discoveryCandidateHash(ob.deal);
   if(ob.parent&&key(ob.parent)!==key(r))add('sharedParent');
   if(readDeals('deals-pending-vienna-websites').some(d=>discoveryCandidateHash(d)===h))add('selected');
   if(readDeals('deals-pending-all').some(d=>d.slackTs&&discoveryCandidateHash(d)===h))add('sameSlackCopy');
 }
 if(source==='vienna-websites')for(const r of matched){
   if(!r.item?.content||r.item.type!=='text/html'){
     const ledger=JSON.parse(readFileSync('source-state/vienna-daily.json','utf8'));
     for(const data of [ledger.websites,ledger.offers,ledger.sitemaps]){
       const v=data?.[r.item?.url];
       if(v?.status==='deferred'&&v.failureKind===r.reason&&Number.isFinite(Date.parse(v.retryAt)))add('retry-'+new Date(v.retryAt).toISOString().slice(0,16));
     }
     continue;
   }
   const page=new URL(r.item.url);
   const html=gunzipSync(Buffer.from(readViennaPageContent(r,{root:'.'}),'base64'),{maxOutputLength:2500000}).toString('utf8');
   if(/[\0\ufffd]/.test(html))continue;
   const $=load(html);
   $('script,style,noscript,template,svg,iframe,[hidden],[inert],[aria-hidden=true i]').remove();
   if(/captcha|cf-chl-|access denied|enable javascript|just a moment|zugriff verweigert/i.test($('body').text()) || $('base[href]').length)continue;
   const blocked=$('meta[name=robots i]').toArray().some(el=>/\b(?:none|nofollow)\b/i.test(el.attribs.content));
   const seen=new Set(),promo=/gratis|kostenlos|[12]\s*\+\s*[12]|rabatt|gutschein|coupon|sparpreis|eröffnung|aktion|angebot|special|deal|\d\s*%/i;
   for(const node of $('img,a[href],object[data],embed[src]').toArray()){
     const a=node.attribs;
     const label=[a.alt,a.title,a['aria-label'],node.name==='a'?$(node).text()+' '+($(node).find('img').first().attr('alt')||''):''].join(' ').slice(0,500);
     const raw=(a.href||a['data-src']||a.src||a.data||'').trim();
     if(!raw||a.role==='presentation'||/\b(?:tracking|logo|favicon|pixel|spacer)\b/i.test(label)||seen.has(raw))continue;
     if(!(/^(?:https?:|\/|\.\/|[a-z0-9])/i.test(raw) && (node.name==='img' || /\.(pdf|jpg|jpeg|png)(?:[?#]|$)/i.test(raw))
       && (promo.test(raw+' '+label)||!label.trim()||/\.pdf(?:[?#]|$)/i.test(raw))))continue;
     seen.add(raw);add('refs');
     if(blocked||/\b(?:nofollow|sponsored|ugc)\b/i.test(a.rel||'')||/[?#\\\s\p{Cc}]/u.test(raw)||raw.length>500){add('policyOrParameters');continue;}
     let url;try{url=new URL(raw,page);}catch{add('invalid');continue;}
     if(url.origin!==page.origin){add('otherOrigin');continue;}
     if(/\.pdf$/i.test(url.pathname))add('sameOriginPDF');
     if(promo.test(raw+' '+label))add('sameOriginSignal');
     if(researchUrl(url.href)!==url.href){add('excludedTypeOrUrl');continue;}
     if(!promo.test(raw+' '+label)){add('noPromo');continue;}
     add('normalLink');
   }
 }
 return stats;
}

import {buildDiscoveryProcessingReport,discoveryProcessingSummary} from './discovery-work.mjs';
import {listDiscoverySources,loadDiscoveryState,discoveryReceiptKey,readViennaPageContent} from '../scraper/discovery-work-state.js';
import {archivedCollectorRows} from '../scraper/discovery-collector-state.js';
import {metaWorkSummary} from '../scraper/instagram-work-routing.js';
import {assessMediaText} from '../scraper/instagram-media-triage.js';
import assert from 'node:assert/strict';
globalThis.fetch=()=>{throw Error('offline')};
const now=new Date(),key=r=>discoveryReceiptKey(r.key,r.version);
const names={'meta-instagram':115,'instagram-ai':16,'firecrawl2':2,'firecrawl5':6,'vienna-merchants':1,'vienna-websites':29};
const fixed=new Set(('later-page-received original-page-received no-verified-offer sitemap-processed all-children-resolved missing-concrete-offer outside-post-verification-window original-post-unverified missing-original-offer exact-internal-instagram-copy already-live already-queued-in-slack seen-in-slack already-seen already-posted duplicate received manual-review child-pending other-source-candidate superseded-version recheck-legacy-decision conflicting-or-duplicate-offer review-window-ended conflicting-offer web-access-paused model-pending original-needed verification-required original-evidence-required evidence-recheck offer-or-duplicate-review media-or-original-needed page-unavailable media-or-evidence-missing age-window-unreviewed version-changed metadata-missing model-receipt-pending ad-evidence-pending ad-received ocr-deferred ocr-pending model-deferred provider-hold unresolved ocr-video-incomplete ocr-gallery-incomplete ocr-unreadable ocr-missing-image ocr-failed missing-post-url private-offer-review pending interpreted media-retry model-error model-submitted historical-media-incomplete historical-current-proof-required candidate-handoff-pending uncertain-model partial-original carousel-incomplete missing-original video-or-audio-unsampled carousel-visual-coverage truncated-text visual-coverage video-next audio-unavailable carousel-next unreadable missing-vienna-redemption-evidence missing-vienna-evidence weak-food-offer policy-deferred transient-source-error access-paused source-unavailable non-food-ad non-offer-content previous-acceptance expired duplicate-source').split(' '));
const group=k=>fixed.has(k)?k:'other';
function position(root,source){
 const s=loadDiscoveryState(source,{root});
 const excluded=new Set('age-window-unreviewed version-changed superseded-version review-window-ended historical-current-proof-required metadata-missing'.split(' '));
 const arch=archivedCollectorRows(source,s);
 const rows=s.queue.filter(r=>!excluded.has(r.reason)&&!r.parked&&!arch.has(r));
 const summary=discoveryProcessingSummary(source,s,now);
 assert.equal(rows.length,summary.counts.openOperational);
 assert.equal(summary.counts.invalidRecords,0); assert.equal(summary.counts.duplicateOpen,0);
 return {rows,summary,s};
}
function postCodes(rows,field) {
 const codes=new Set();let missing=0;
 for(const r of rows) {
   try {
     const u=new URL(r.item?.[field]);
     const m=u.pathname.match(/^\/(?:[A-Za-z0-9._]+\/)?(?:p|reels?|tv)\/([A-Za-z0-9_-]+)\/?$/);
     if(!m || !/^(?:www\.|m\.)?instagram\.com$/i.test(u.hostname))throw Error();
     codes.add(m[1]);
   } catch {missing++;}
 }
 return {codes,missing};
}
function run() {
 const codes=new Set();let unknown=0;
 const out={at:now,original:0,openFromInitial:0,active:0,sources:{}};
 const add=(o,k)=>{o[k]=(o[k]||0)+1};
 for (const [source,n] of Object.entries(names)){
   const old=position('frozen',source), cur=position('.',source);
   assert.equal(old.rows.length,n);
   const frozen=new Set(old.rows.map(key)), live=new Map(cur.rows.map(r=>[key(r),r])),queued=new Map(cur.s.queue.map(r=>[key(r),r])),ob=new Set(cur.s.outbox.map(key));
   const matched=cur.rows.filter(r=>frozen.has(key(r)));
   let data=out.sources[source]={before:n,remaining:matched.length,now:live.size,reason:{},flags:{},exit:{},overDay:cur.summary.counts.over24HoursOperational,balance:cur.summary.balanceStatus};
   const c=cur.summary.counts;
   data.details=detail(source,matched,cur);data.actions=cur.summary.actions;data.historical=c.openHistorical;data.blocked=c.openBlocked;data.delivery=c.awaitingDelivery;
   data.newSince=live.size-matched.length;
   assert.equal(Object.values(data.actions).reduce((a,r)=>a+r.open,0),live.size);
   assert.equal(data.balance,'balanced');
   if(source==='meta-instagram'||source==='instagram-ai'){
     const meta=source==='meta-instagram';
     const posts=cur.rows.filter(r=>!meta||r.kind!=='ad');
     const terms=postCodes(posts,meta?'permalink':'url');
     data.codes=terms.codes.size;data.unknown=terms.missing;
     data.postsFromInitial=matched.filter(r=>!meta||r.kind!=='ad').length;
     for(const code of terms.codes)codes.add(code);
     unknown+=terms.missing;
   }
   out.original+=n;out.openFromInitial+=matched.length;out.active+=live.size;
   data.successors={};
   data.changedEvidence=0;data.changedReason=0;data.sameKeyOtherVersion=0;data.confirmedDeliveries=0;
   data.transitions={};
   if(source==='meta-instagram') {
     const beforeWorker=position('prior',source);
     const latestGraph=position('scheduled',source);
     const effective=data.latestOriginal={};
     const choices=[];
     for(const original of old.rows){
       const k=key(original);
       const byId=r=>r.key===original.key&&r.item?.id===original.item?.id;
       const next=latestGraph.rows.filter(byId);
       const active=cur.rows.filter(byId);
       if(live.has(k)){choices.push(live.get(k));add(effective,'originalOpen');continue;}
       if(active.length===1){choices.push(active[0]);add(effective,'changedOpen');continue;}
       if(active.length>1){add(effective,'ambiguous');continue;}
       const previous=beforeWorker.rows.filter(byId);
       const t=next.length===1?key(next[0]):previous.length===1?key(previous[0]):k;
       const dec=cur.s.decisions?.[t];
       if(dec?.status==='excluded'&&Date.parse(dec.at)>Date.parse('2026-12-29T00:22:30Z'))add(effective,'excluded');
       else if(ob.has(t)||discoveryDeliveryReceipt(t,cur.s.receipts?.[t]))add(effective,'transferred');
       else add(effective,'unverified');
     }
     const waits=new Set(cur.s.receiptPending||[]);
     data.currentWork=metaWorkSummary(choices,now,r=>waits.has(key(r))).groups;

     const modelWaitingAtFirst=position('worker',source);
     const firstPending=modelWaitingAtFirst.rows.filter(r=>r.evidence?.aiPending&&!r.evidence?.aiFailure?.needsReceipt&&!modelWaitingAtFirst.s.receiptPending?.includes(key(r)));
     const followup=data.pendingInFirstWorker={total:firstPending.length};
     for (const row of firstPending) {
       const t=key(row);const active=live.get(t);
       const code=active?.evidence?.aiPending?'stillPending':active?.evidence?.aiFailure?.needsReceipt?'newUnconfirmed':active?'otherOpen':queued.has(t)?'inactive':ob.has(t)?'handoff':cur.s.decisions?.[t]?'decided':'unknown';
       add(followup,code);
     }
     const exact=data.mediaFollowUp={};
     const lineage=data.matchedPostProof={};
     const still=[];
     const held=new Set(cur.s.receiptPending||[]);
     for(const original of old.rows) {
       if(beforeWorker.rows.some(r=>key(r)===key(original)))continue;
       const candidates=beforeWorker.rows.filter(r=>r.key===original.key&&r.version!==original.version);
       if(candidates.length!==1){add(exact,'ambiguous');continue;}
       const t=key(candidates[0]),record=cur.s.decisions?.[t];
       const match=candidates[0];
       assert.ok(match.key===original.key && match.version!==original.version && match.item?.id===original.item?.id && match.item?.id);
       const sameCore=['timestamp','id','caption','media_type','permalink','username'].every(f=>match.item[f]===original.item[f]);
       add(lineage,sameCore?'sameCore':'changedCore');
       if(live.has(t)){
         const e=live.get(t);still.push(e);
         add(exact,'open');
         add(lineage,e.evidence?.aiPending?'modelWaiting':e.evidence?.aiFailure?.needsReceipt?'modelUnknown':e.mediaRetry?'retry':e.evidence?.reviewGap?'needsMoreEvidence':'other');
         continue;
       }
       if(record?.status==='excluded') {
         add(lineage,sameCore?'sameCoreExcluded':'changedCoreExcluded');
         if(record.at&&Date.parse(record.at)>Date.parse('2026-12-29T00:52:43.878Z'))add(lineage,'decisionAfterCollection');
         add(lineage,['local-evidence','reel-prefilter'].includes(record.reason)?record.reason:record.reason?.startsWith('model-')?'model': 'normalizer');
         add(lineage,['not-a-deal','media-no-offer','media-no-deal','visual-no-offer','no-concrete-offer','media-ai-no-deal','model-no-offer','no-offer','non-food','ocr-no-offer','local-no-offer','non-food-ad','general-recommendation','no-offer-evidence'].includes(record.reason)?record.reason:'otherExclusion');
       }
       if(discoveryDeliveryReceipt(t,cur.s.receipts?.[t]))add(exact,'delivered');
       else if(ob.has(t))add(exact,'handoff');
       else if(record?.status==='excluded')add(exact,'excluded');
       else if(queued.has(t))add(exact,'waiting-inactive');
       else add(exact,'unconfirmed');
     }
     data.still=metaWorkSummary(still,now,r=>held.has(key(r))).groups;
     data.effective=metaWorkSummary(matched.concat(still),now,r=>held.has(key(r))).groups;
     data.effectivePending=matched.concat(still).filter(r=>r.evidence?.aiPending&&!held.has(key(r))&&!r.evidence?.aiFailure?.needsReceipt).length;
     const transitions=data.activeBeforeWorker={};
     const oldAges=new Set(old.s.queue.filter(q=>q.reason==='age-window-unreviewed').map(key));
     for(const r of beforeWorker.rows){
       const t=key(r);
       const bucket=frozen.has(t)?'original':old.s.decisions?.[t]?'recheck':oldAges.has(t)?'oldMedia':'other';
       const stage=live.has(t)?'active':queued.has(t)?'inactive':ob.has(t)?'handoff':cur.s.decisions?.[t]?'decided':'unknown';
       add(transitions[bucket]??={},stage);
     }
     const keys=new Set(cur.s.receiptPending||[]);
     data.priorGroups=metaWorkSummary(matched,now,r=>keys.has(key(r))).groups;
     const origin={};data.arrivalOrigins=origin;
     const formerlyQueued=new Map(old.s.queue.map(r=>[key(r),r]));
     const formerOutbox=new Set(old.s.outbox.map(key));
     const initialKeys=new Set([...old.s.queue,...old.s.outbox,...Object.values(old.s.decisions||{})].map(r=>r.key));
     const archived=archivedCollectorRows(source,old.s);
     const inactive=new Set(['historical-current-proof-required','metadata-missing','review-window-ended','superseded-version','version-changed','age-window-unreviewed']);
     let cleared=0;
     for(const r of cur.rows)if(!frozen.has(key(r))){
       const prev=formerlyQueued.get(key(r));
       const d=old.s.decisions?.[key(r)];
       const category=prev?(archived.has(prev)?'archived':inactive.has(prev.reason)?'historical-'+group(prev.reason):prev.parked?'parked':'blocked-'+group(prev.reason)):d?'decision-'+group(d.reason):formerOutbox.has(key(r))?'outbox':old.s.receipts?.[key(r)]?'receipt':initialKeys.has(r.key)?'new-revision':'new';
       if(category==='historical-age-window-unreviewed'){
         const same=(a,b)=>{if(!a||!b||typeof a!=='object'||typeof b!=='object')return a===b;
             return Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>Object.hasOwn(b,k)&&same(a[k],b[k]));};
         const s=data.ageProbe??={};
         const stable=same(prev.item,r.item), context=same(prev.context,r.context);
         const bucket=r=>['media-or-evidence-missing','pending','missing-original','weak-food-offer','model-receipt-pending'].includes(r.reason)?r.reason:'other';
         for(const g of ['all',stable?'sameItem':'changedItem',...(stable&&context?['sameBoth']:[])]){
           const f=s[g]??={};
           add(f,'total');add(f,bucket(r));add(f,assessMediaText(r,r.evidence,now));
           for(const prop of ['mediaLastAttemptAt','historicalMedia','mediaRetry','evidence','model','parked','deal','revisedCandidate','retainedCandidate'])if(prev[prop]||r[prop])add(f,prop);
           for(const prop of ['ai','aiError','aiPending','aiFailure','localDecision','partialOriginal','retryableFailure','mediaRetryAt','reviewGap','awaitingVerification','ocrText','mediaIdentity','previewReceipt','visionImageCount','truncatedText'])if(r.evidence?.[prop])add(f,'has-'+prop);
           if(r.evidence?.ai?.isDeal===false)add(f,'negative');
           if(keys.has(key(r))||cur.s.receipts?.[key(r)])add(f,'pendingOrReceipt');
           if(r.context?.account?.graphRotationReplacement)add(f,'replacement');
           if(+now-Date.parse(r.item?.timestamp)>7*86400000)add(f,'old');
           if(context)add(f,'sameContext');
           if(!same(prev.item?.media_url,r.item?.media_url)||!same(prev.item?.thumbnail_url,r.item?.thumbnail_url)||!same(prev.item?.children,r.item?.children))add(f,'changedMedia');
         }
       }

       const c=origin[category]??={total:0,oldPost:0,firstSeenOver24:0,oldDecision:0,wasUnresolved:0,moreMedia:0,sameEvidence:0,mediaNow:0};
       c.total++;
       if(+now-Date.parse(r.item?.timestamp)>7*86400000)c.oldPost++;
       if(+now-Date.parse(r.firstSeenAt)>86400000)c.firstSeenOver24++;
       if(d)c.oldDecision++;
       if(prev){
         c.wasUnresolved++;
         if(!prev.item?.media_url&&r.item?.media_url)c.moreMedia++;
         if(JSON.stringify(prev.evidence||null)===JSON.stringify(r.evidence||null))c.sameEvidence++;
       }
       if(r.item?.media_url)c.mediaNow++;
     }
     data.arrivals=metaWorkSummary(cur.rows.filter(r=>!frozen.has(key(r))),now,r=>keys.has(key(r))).groups;
   }
   for(const r of old.rows){
      const k=key(r);
      if(live.has(k)) {
        const to=live.get(k);
        if(to.reason!==r.reason)data.changedReason++;
        if(JSON.stringify(r.evidence||null)!==JSON.stringify(to.evidence||null))data.changedEvidence++;
      } else {
        const dec=cur.s.decisions?.[k];
        const stage=dec?('decision-'+group(dec.reason)):ob.has(k)?'handoff':discoveryDeliveryReceipt(k,cur.s.receipts?.[k])?'confirmed-delivery':queued.has(k)?'unresolved-move':'unconfirmed';
        add(data.transitions,stage);
        if(stage==='confirmed-delivery')data.confirmedDeliveries++;
        const active=cur.rows.filter(l=>l.key===r.key&&l.version!==r.version);
        if(active.length)data.sameKeyOtherVersion++;
        if(queued.get(k)?.reason==='version-changed') {
          const versions=Object.values(cur.s.decisions).filter(l=>l.key===r.key&&l.version!==r.version&&!old.s.decisions?.[key(l)]);
          const transferred=cur.s.outbox.filter(l=>l.key===r.key&&l.version!==r.version);
          const stillOpen=active.length===1?active[0]:null;
          const sameFacts=stillOpen&&['timestamp','id','caption','media_type','permalink','username'].every(f=>r.item[f]===stillOpen.item[f]);
          const media=stillOpen?.item?.media_url||stillOpen?.item?.children?.data?.some(c=>c.media_url);
          let outcome=active.length?'other-version-active':transferred.length?'handoff':
            versions.length===1&&versions[0].status==='excluded'?'new-exclusion-under-same-id':
            versions.length===1?'new-decision-under-same-id':'unknown';
          if(stillOpen&&sameFacts)outcome=media?'same-facts-with-media':'same-facts-awaiting-media';
          add(data.successors,outcome);
        }

        const to=queued.get(k),receipt=cur.s.receipts?.[k];
        add(data.exit,to?(to.parked?'parked':group(to.reason)):ob.has(k)?'handoff':cur.s.decisions?.[k]?(cur.s.decisions[k].reason==='exact-internal-instagram-copy'&&cur.s.decisions[k].status==='merged'?'exact-copy':cur.s.decisions[k].status==='excluded'?'excluded':'decision'):receipt?'receipt':'missing');
      }
   }
   for(const r of matched){
     add(data.reason,group(r.reason));
     const m=r.item||{},f=data.flags;
     for(const a of ['raw','deal','content','html','sourceUrl','url','text','textSample','caption','media_url','thumbnail_url','originalText','imageUrl','postUrl','previewText','publishedAt','timestamp','snippet','body','title','error','status','summary','httpStatus','sourcePublishedAt','preview','name','children','expiry','postDate','description','pageKind','kind','image','merchant','hash','address','branch','extractedText','bodyText','fullText','media','evidence','postText','textContent','rawText','page','fetch','query','fields','source']) if(m[a])add(f,a);
     if(r.children?.length)add(f,'child');
     if(r.model)add(f,'model');
     if(m.content && source==='vienna-websites' && readViennaPageContent(r,{root:'.'}))add(f,'checkedContent');
     if(source==='meta-instagram' && r.kind!=='ad')add(f,'text-'+assessMediaText(r,r.evidence,now));
     if(Number.isInteger(m.status)&&m.status>=100&&m.status<600)add(f,'http'+m.status);
   }
   if(source==='meta-instagram'){
     data.posts=cur.rows.filter(r=>r.kind!=='ad').length;data.groups=cur.summary.metaWork.groups;data.signals=cur.summary.metaWork.withOfferSignal;
   }
 }
 assert.equal(out.original,169);
 out.postCodes=codes.size;out.unknownLinks=unknown;
 out.additional={};const sources=listDiscoverySources();
 out.checked=sources.length;
 for(const source of sources)if(!(source in names)) {
   const s=loadDiscoveryState(source),summary=discoveryProcessingSummary(source,s,now);
   const c=summary.counts;
   assert.equal(c.invalidRecords+c.duplicateOpen,0);
   if(c.openOperational){out.additional[summary.source]=c.openOperational;out.active+=c.openOperational}
 }
 for(const source of Object.keys(names))assert.ok(sources.includes(source));
 const report=buildDiscoveryProcessingReport({now,expected:sources});out.qualityToday=report.qualityToday;out.totals=report.totals;assert.equal(out.active,report.totals.openOperational);return out;
}
try{console.log('AUDIT',JSON.stringify(run()));}catch{console.error('Aggregate check failed');process.exitCode=1;}
