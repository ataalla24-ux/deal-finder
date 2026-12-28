import {discoveryProcessingSummary} from './discovery-work.mjs';
import {listDiscoverySources,loadDiscoveryState,discoveryReceiptKey,readViennaPageContent} from '../scraper/discovery-work-state.js';
import {archivedCollectorRows} from '../scraper/discovery-collector-state.js';
import {metaWorkSummary} from '../scraper/instagram-work-routing.js';
import {assessMediaText} from '../scraper/instagram-media-triage.js';
import assert from 'node:assert/strict';
globalThis.fetch=()=>{throw Error('offline')};
const now=new Date(),key=r=>discoveryReceiptKey(r.key,r.version);
const names={'meta-instagram':116,'instagram-ai':30,'firecrawl2':2,'firecrawl5':6,'vienna-merchants':1,'vienna-websites':29};
const fixed=new Set(('missing-concrete-offer outside-post-verification-window original-post-unverified missing-original-offer exact-internal-instagram-copy already-live already-queued-in-slack seen-in-slack already-seen already-posted duplicate received manual-review child-pending other-source-candidate superseded-version recheck-legacy-decision conflicting-or-duplicate-offer review-window-ended conflicting-offer web-access-paused model-pending original-needed verification-required original-evidence-required evidence-recheck offer-or-duplicate-review media-or-original-needed page-unavailable media-or-evidence-missing age-window-unreviewed version-changed metadata-missing model-receipt-pending ad-evidence-pending ad-received ocr-deferred ocr-pending model-deferred provider-hold unresolved ocr-video-incomplete ocr-gallery-incomplete ocr-unreadable ocr-missing-image ocr-failed missing-post-url private-offer-review pending interpreted media-retry model-error model-submitted historical-media-incomplete historical-current-proof-required candidate-handoff-pending uncertain-model partial-original carousel-incomplete missing-original video-or-audio-unsampled carousel-visual-coverage truncated-text visual-coverage video-next audio-unavailable carousel-next unreadable missing-vienna-redemption-evidence missing-vienna-evidence weak-food-offer policy-deferred transient-source-error access-paused source-unavailable non-food-ad non-offer-content previous-acceptance expired duplicate-source').split(' '));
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
   data.historical=c.openHistorical;data.blocked=c.openBlocked;data.delivery=c.awaitingDelivery;
   data.newSince=live.size-matched.length;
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
   for(const r of old.rows){
      const k=key(r);
      if(!live.has(k)) {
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
 assert.equal(out.original,184);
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
 return out;
}
try{console.log('AUDIT',JSON.stringify(run()));}catch{console.error('Aggregate check failed');process.exitCode=1;}
