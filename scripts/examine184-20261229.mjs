import {isDeepStrictEqual} from 'node:util';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
const local=path=>import(pathToFileURL(resolve(path)).href);
const reasons=new Set(['already-live','already-queued-in-slack','seen-in-slack','original-needed','web-access-paused','received','model-pending','uncertain-model','model-receipt-pending','verification-required','evidence-recheck']);
const inc=(dict,key)=>dict[key]=(dict[key]||0)+1;
const read=name=>{try{return JSON.parse(readFileSync('docs/'+name+'.json'));}catch{return null;}};
const int=(r,t)=>!!r[t]&&Date.parse(r[t])>0;
export function examine({ai,meta,live,pending,scan,now,key,original,held}) {
 const deals=[...(live?.deals||[]),...(pending?.deals||[])];
 const rows=Object.values(scan?.sources||{}).filter(s=>Date.parse(s.updatedAt)<=+now&&Date.parse(s.updatedAt)>+now-1800000).flatMap(s=>s.rows||[]);
 const out={ai:{total:ai.length,groups:{}},meta:{total:meta.length,ads:{},posts:{}},read:{live:!!live,pending:!!pending,scan:!!scan,rows:rows.length}};
 for(const r of ai){
  const c=r.item,d=c.sourceDeal,why=reasons.has(r.reason)?r.reason:'other',a=out.ai.groups[why]??={};
  inc(a,'rows');
  if(held(r)) inc(a,'held');
  if(r.model)inc(a,'model');
  if(d?.id)inc(a,'sourceDealID');
  if(c.preview)inc(a,'withPreview');
  if(!c.title&&!c.description&&!c.snippet&&!d&&!c.preview)inc(a,'linkOnly');
  const matches=deals.filter(x=>key(x.url)===r.key);
  if(matches.length)inc(a,'currentUrl');
  if(d?.id && matches.some(x=>x.id===d.id))inc(a,'idMatch');
  if(d?.id && matches.some(x=>x.id===d.id&&x.slackTs&&x.slackTs===d.slackTs))inc(a,'idSlackTsMatch');
  if(d?.id && matches.some(x=>isDeepStrictEqual(x,d)))inc(a,'rawEqual');
  if(d?.id && matches.some(x=>x.id===d.id && x.title && x.description && x.slackTs && x.slackTs===d.slackTs &&
      ['title','description','price','discount','address','conditions','validUntil','expires','validOn','validFrom','brand','sourcePublishedAt','originalCaption','metaGraphCaption','caption','evidence'].every(k=>isDeepStrictEqual(d[k],x[k]))))inc(a,'fieldsMatch');
  if(rows.some(x=>key(x.permalink)===r.key&&x.caption&&x.timestamp))inc(a,'recentGraph');
 }
 for(const r of meta){
  const i=original(r),ad=r.kind==='ad',g=ad?out.meta.ads:out.meta.posts;
  inc(g,'rows');
  if(ad){
   if(int(i,'ad_delivery_stop_time')&&Date.parse(i.ad_delivery_stop_time)<+now)inc(g,'ended');
   if(['ad_creative_bodies','ad_creative_link_titles','ad_creative_link_descriptions','ad_creative_link_captions'].some(k=>i[k]?.some(txt=>/\b(?:wien|vienna|1(?:0[1-9]|1\d|2[0-3])0)\b/i.test(txt))))inc(g,'viennaToken');
   if(!(i.ad_creative_bodies?.length||i.ad_creative_link_titles?.length))inc(g,'noCopy');
   continue;
  }
  if(held(r))inc(g,'held');
  if(+now-Date.parse(i.timestamp)<86400000)inc(g,'younger24h');
  if(i.media_type==='CAROUSEL_ALBUM'&&i.children?.data?.length)inc(g,'galleryWithData');
  if(!i.media_url&&rows.some(x=>x.id===i.id&&x.permalink===i.permalink&&x.caption===i.caption&&x.timestamp===i.timestamp&&x.media_type===i.media_type&&x.media_url))inc(g,'recentGraphMatch');
 }
 return out;
}
const env={META_INSTAGRAM_FOOD_SOURCES_ONLY:'1',META_INSTAGRAM_MEDIA_PROCESS_ALL:'1',META_INSTAGRAM_MAX_COVERAGE:'1',META_INSTAGRAM_DAILY_COVERAGE:'1',
 META_INSTAGRAM_MEDIA_MAX_ASSETS_PER_POST:'4',META_INSTAGRAM_OUTPUT_ALL_VERIFIED:'1',META_INSTAGRAM_ALLOW_WATCHLIST_VIENNA:'0',META_INSTAGRAM_MAX_POST_AGE_HOURS:'72',
 META_INSTAGRAM_MAX_POST_AGE_WITH_EXPIRY_DAYS:'7',META_INSTAGRAM_UNKNOWN_EXPIRY_TTL_HOURS:'72',META_INSTAGRAM_SEEN_TTL_DAYS:'7',META_INSTAGRAM_REQUIRE_SOURCE:'1',
 META_INSTAGRAM_MEDIA_LOCAL_REVIEW:'1',META_INSTAGRAM_REEL_PREFILTER:'1',META_INSTAGRAM_MEDIA_MAX_POSTS_PER_RUN:'0',
 META_INSTAGRAM_MEDIA_OCR_ENABLED:'1',META_INSTAGRAM_MEDIA_LLM_ENABLED:'1',META_INSTAGRAM_MEDIA_VISION_ENABLED:'1',META_INSTAGRAM_BACKLOG_ONLY:'1',META_INSTAGRAM_DEFER_REVIEW:'0'};
const known=new Set(('missing-ad-snapshot-url ad-inactive ad-too-old ad-not-started ad-received ad-evidence-pending unsupported-ad-platform missing-ad-delivery-date non-food-ad no-consumer-food-benefit non-vienna-location alcohol-offer business-lead-generation excluded-promotion-type employment-only-food-benefit paid-upsell-without-saving non-offer-content missing-vienna-evidence missing-vienna-redemption-evidence candidate-handoff-pending model-receipt-pending pending received media-or-evidence-missing media-retry model-error partial-original uncertain-model weak-food-offer conditional-game-prize non-original-repost offer-expired no-concrete-offer general-recommendation missing-text missing-original carousel-next video-next carousel-visual-coverage truncated-text post-too-old expired age-window-unreviewed media-ai-required-for-ocr-offer media-ai-required-for-combined-offer historical-current-proof-required metadata-missing self-syndicated-deal source-owner-mismatch non-public-offer vorteilsclub vienna-vorteilsclub missing-instagram-permalink').split(' '));
const reason=x=>known.has(x)?x:'other';
const count=(f,k)=>{f[k]=(f[k]||0)+1};
export async function review({out,ai,meta,live,pending,key,original,held,now,states}) {
 const api=await local('scraper/meta-instagram-deals.js');
 const ig=await local('scraper/instagram-ai-agent.js');
 const {discoveryCandidateHash:dealHash}=await local('scraper/discovery-work-handoff.js');
 const {discoveryContentHash:hash,discoveryReceiptKey:token}=await local('scraper/discovery-work-state.js');
 const {createGraphCheckpoint,historicalGraphRecord}=await local('scraper/instagram-media-checkpoint.js');
 const {assessMediaText}=await local('scraper/instagram-media-triage.js');
 const {locationConflictReason}=await local('scraper/deal-factual-guards.js');
 const {hasOriginalViennaExclusion}=await local('scraper/vienna-hashtag-evidence.js');
 Object.assign(env,{META_AD_LIBRARY_FOOD_ONLY:'1',META_INSTAGRAM_MEDIA_MAX_VIDEO_FRAMES:'4',META_INSTAGRAM_MEDIA_VISION_MAX_IMAGES_PER_POST:'2'});
 const cfg=api.buildConfig(env,now);
 const state=states['meta-instagram'];
 const adStats=out.meta.ads,postStats=out.meta.posts;
 const result=x=>x.deal?'potential':reason(x.rejection);
 const bucket=(obj,k,v)=>inc(obj[k]??={},v);
 let scratch;
 const cp=createGraphCheckpoint({owner:'local-offline',config:cfg,now,previous:structuredClone(state),save:r=>{scratch=r;}});
 const ass=[];const published=new Map(state.outbox.filter(r=>r.deal).map(r=>[r.deal.id,r.deal]));
 const pendingRef=(r,s)=>{const t=token(r.key,r.version);
   return held(r)||r.model||r.parked||r.parkedCandidateHash||r.mediaRetry||s.receiptPending?.includes(t)||s.receipts?.[t]||
    s.inFlight&&token(s.inFlight.key,s.inFlight.version)===t;
 };
 for(const r of meta) {
   const ad=r.kind==='ad',input=original(r),stats=ad?adStats:postStats;
   let identity;
   if(ad) identity=hash(input)===r.version;
   else {const v=historicalGraphRecord(r);identity=v.version===r.version&&v.key===r.key;}
   if(!identity)inc(stats,'identityMismatch');
   if(pendingRef(r,state))inc(stats,'protected');
   if(ad){
     const x=api.normalizeAdLibraryItem(input,cfg,now);
     bucket(stats,'checked',result(x));
     const text=['ad_creative_bodies','ad_creative_link_titles','ad_creative_link_descriptions','ad_creative_link_captions'].flatMap(k=>input[k]||[]).join(' ');
     if(locationConflictReason({description:text}))inc(stats,'locationConflict');
     if(hasOriginalViennaExclusion(text))inc(stats,'explicitViennaExclusion');
     if(/(?:nur|ausschließlich|exklusiv|only) (?:in|bei|at) (?:Graz|Berlin|Hamburg|Deutschland|Linz|Salzburg|Innsbruck|München|Klagenfurt|Villach|Germany)\b/i.test(text))inc(stats,'explicitOutsideOnly');
     continue;
   }
   const x=api.normalizeGraphMediaItem(input,r.context,cfg,now);
   const full=api.normalizeGraphMediaItem({...input,_mediaEvidence:r.evidence||{}},r.context,cfg,now);
   bucket(stats,'checked',result(x)+'/'+result(full));
   const label=assessMediaText(r,r.evidence,now);
   const g=['possible-offer','offer-hint','uncertain','other-topic','notice','media-needed','editorial'].includes(label)?label:'other';
   const medium=['VIDEO','REELS','IMAGE','CAROUSEL_ALBUM'].includes(input.media_type)?input.media_type:'other';
   const age=+now-Date.parse(input.timestamp);
   const provider=['account','hashtag','tagged'].includes(r.context?.sourceType)?r.context.sourceType:'other';
   bucket(stats,'coverage',[provider,medium,age<86400000?'within24h':'older',g].join('/'));
   if(!input.media_url && state.queue.some(row=>row.kind!=='ad'&&row.item?.id===input.id&&row.item.media_url&&
       ['timestamp','username','caption','media_type','permalink'].every(k=>row.item[k]===input[k]))) inc(stats,'privateOriginalOtherVersion');
   if(!identity||pendingRef(r,state)||cp.skipMedia(r)||cp.protectsCandidate(r)||r.evidence||state.mediaCache?.[input.id]||r.historicalMedia||
       input.media_url||input.thumbnail_url||input.children?.data?.length)continue;
   ass.push({entry:r,outcome:x});
 }
 const policy=cp.resolve({backlog:[],cache:state.mediaCache||{},report:{audit:{}}},ass,published,new Map(),{
  ad:i=>api.normalizeAdLibraryItem(i,cfg,now),post:(i,c)=>api.normalizeGraphMediaItem(i,c,cfg,now)});
 out.meta.replay={routed:ass.length,storedAdsRechecked:policy.reconciliation.recheckedAds,closed:0,postsClosed:0,adsClosed:0};
 for(const r of meta)if(scratch.decisions?.[token(r.key,r.version)]?.status==='excluded'){
   inc(out.meta.replay,'closed');inc(out.meta.replay,r.kind==='ad'?'adsClosed':'postsClosed');
 }
 const knownPosts=ig.knownInstagramPosts({live:live?.deals,pending:pending?.deals,seen:read('slack-seen-posts')},now);
 const targets=[...(live?.deals||[]),...(pending?.deals||[])];
 const aiStats=out.ai.review={};
 for(const r of ai){
  const c=structuredClone(r.item),src=c.sourceDeal,why=knownPosts.get(key(c.url));
  const guard=!!pendingRef(r,states['instagram-ai']);
  if(guard)inc(aiStats,'protected');
  if(why)bucket(aiStats,'currentlyKnown',reasons.has(why)?why:'other');
  const matches=targets.filter(t=>src?.id&&src.id===t.id&&key(t.url)===r.key&&key(src.url)===r.key&&dealHash(src)===dealHash(t));
  if(matches.length)inc(aiStats,'exactCurrentHash');
  if(!guard&&matches.length===1&&src.slackTs&&src.slackTs===matches[0].slackTs)inc(aiStats,'exactHashSameSlack');
  const structured=ig.hasStructuredPostEvidence(c,now),date=ig.parsePubDate(c)?.date;
  if(structured)inc(aiStats,'structured');if(date)inc(aiStats,'dated');
  const draft=ig.buildHeuristicDeal(c);
  const x=c.rejectionReason||'';
  const type=draft?'heuristic-only':/kein (?:echtes Instagram-Postdatum|Textsignal)|nicht lesbar/.test(x)?'missing-original':
    /aelter|älter/.test(x)?'age-window':ig.isTerminalRejection(x)?'terminal-hint':/Wien/.test(x)?'missing-city':'requires-proof';
  bucket(aiStats,'result',type);
  if(!guard&&!why&&date&&structured&&ig.isTerminalRejection(x))inc(aiStats,'independentTerminalHint');
 }
 return out;
}
export async function inspect() {
 const states={};
 const {loadDiscoveryState}=await local('scraper/discovery-work-state.js'),{archivedCollectorRows}=await local('scraper/discovery-collector-state.js');
 const {needsSettlement:held}=await local('scraper/discovery-archive.js');
 const {canonicalInstagramPostKey:key}=await local('scraper/deal-evidence-utils.js');
 const {originalAdItem:original}=await local('scraper/instagram-media-checkpoint.js');
 const active=source=>{
  const s=loadDiscoveryState(source,{root:'.'}),arch=archivedCollectorRows(source,s);states[source]=s;
  const inactive=new Set(['age-window-unreviewed','version-changed','superseded-version','review-window-ended','historical-current-proof-required','metadata-missing']);
  return s.queue.filter(r=>!arch.has(r)&&!inactive.has(r.reason)&&!r.parked);
 };
 const input={ai:active('instagram-ai'),meta:active('meta-instagram'),live:read('deals'),pending:read('deals-pending-all'),scan:read('meta-instagram-scan-state'),now:new Date(),key,original,held};
 return review({...input,states,out:examine(input)});
}

export async function inspectWeb() {
  const {loadDiscoveryState,discoveryReceiptKey,readViennaPageContent,discoveryContentHash}=await import('../scraper/discovery-work-state.js');
  const {archivedCollectorRows}=await import('../scraper/discovery-collector-state.js');
  const {discoveryCandidateHash,discoveryDeliveryReceipt}=await import('../scraper/discovery-work-handoff.js');
  const {loadInstagramGraphEvidence}=await import('../scraper/instagram-graph-evidence.js');
  const {canonicalInstagramPostKey,decodeInstagramShortcodeDate}=await import('../scraper/deal-evidence-utils.js');
  const {load}=await import('cheerio');
  const {gunzipSync}=await import('node:zlib');
  const {readFileSync}=await import('node:fs');
  const read=p=>JSON.parse(readFileSync(p,'utf8'));
  const now=Date.now(), day=86400000;
  const graph=loadInstagramGraphEvidence().byKey;
  const daily=read('source-state/vienna-daily.json');
  const selected=read('docs/deals-pending-vienna-websites.json').deals;
  const pp=read('docs/deals-pending-all.json'), all=pp.deals||pp;
  const names=['vienna-websites','vienna-merchants','firecrawl2','firecrawl5'];
  const token=r=>discoveryReceiptKey(r.key,r.version);
  function active(root,source) {
    const s=loadDiscoveryState(source,{root}),arch=archivedCollectorRows(source,s);
    const skip=['age-window-unreviewed','version-changed','superseded-version','review-window-ended','historical-current-proof-required','metadata-missing'];
    return {s,rows:s.queue.filter(r=>!skip.includes(r.reason)&&!r.parked&&!arch.has(r))};
  }
  const fixed=new Set(('verification-required received page-unavailable original-needed media-or-evidence-missing child-pending policy-deferred transient-source-error access-paused source-unavailable original-evidence-required post-time-unavailable outside-post-verification-window original-post-unverified graph-blocked missing-original-offer missing-original-vienna invalid-original-post-url generic-collection missing-concrete-offer excluded-giveaway unconfirmed-retail-owner original-page-required original-page-deferred original-page-unavailable original-page-checked original-post-checked unreadable-row missing-original-url missing-owner centre-original-required').split(' '));
  const inc=(o,k)=>{o[k]=(o[k]||0)+1;};
  const out={};
  for(const name of names) {
    const original=new Set(active('frozen',name).rows.map(token)),{s,rows}=active('.',name);
    const current=rows.filter(r=>original.has(token(r)));
    const o=out[name]={matched:current.length,reasons:{},checks:{},cases:{},retryHoursUTC:{}};
    const mark=k=>inc(o.checks,k);
    for(const row of current) {
      const reason=fixed.has(row.reason)?row.reason:'other', item=row.item||{};
      inc(o.reasons,reason);
      const classify=k=>inc(o.cases,reason+' / '+k);
      if(name==='vienna-merchants') {
        if(!row.children?.length){classify('no-children');continue;}
        let resolved=true;
        for(const child of row.children) {
          const key=token(child), r=s.outbox.find(z=>token(z)===key), prior=s.receipts?.[key];
          if(discoveryDeliveryReceipt(key,prior)) {mark('exactDeliveryReceipt');continue;}
          resolved=false;
          if (!r?.deal || !r.parent || token(r.parent)!==token(row)) {mark('otherChild');continue;}
          mark('awaitingDelivery');
          const h=discoveryCandidateHash(r.deal);
          if(selected.some(d=>discoveryCandidateHash(d)===h))mark('currentSourceHash');
          if(Object.entries(s.receipts||{}).some(([k,p])=>discoveryDeliveryReceipt(k,p)&&p.candidateHash===h&&!p.reusedFrom&&!p.verifiedCandidateHash))mark('earlierReceiptForHash');
          const matches=all.filter(d=>d.id===r.deal.id&&/^\d{10}\.\d{6}$/.test(d.slackTs));
          if(matches.length)mark('slackIdOnly');
          if(matches.some(d=>discoveryCandidateHash(d)===h))mark('slackExactHash');
          if(matches.some(d=>['validFrom','validUntil','validOn','expires','title','url','brand'].some(k=>d[k]!==r.deal[k])))mark('slackFieldConflict');
        }
        classify(resolved?'all-children-delivered':'children-pending');
      } else if(name.startsWith('firecrawl')) {
        const raw=item.raw||{}, url=raw.original_post_url||raw.post_url||raw.url||raw.metadata?.sourceURL||raw.metadata?.url||'';
        const postKey=canonicalInstagramPostKey(url);
        if(!postKey){classify('no-permalink');continue;}
        const post=graph.get(postKey), decoded=decodeInstagramShortcodeDate(url);
        if(decoded && now-Number(decoded)>7*day)mark('shortcodeOlderThan7d');
        if(!post){classify('no-graph-proof');continue;}
        if(post.blockingReason||post.isRepost){classify('graph-blocked');continue;}
        const age=now-Date.parse(post.sourcePublishedAt);
        if(age>7*day){classify('graph-older-than-7d');continue;}
        const owner=String(raw.owner_username||raw.ownerUsername||'').replace(/^@/,'').toLowerCase();
        if(!(age>=-600000)||!post.ownerUsername||owner&&owner!==post.ownerUsername||!post.caption||post.graphAccepted!==true){
          classify('insufficient-graph-evidence');continue;
        }
        classify('eligible-for-ordinary-graph-recheck');
      } else {
        const ledger=[daily.websites,daily.offers,daily.sitemaps].map(m=>m?.[item.url]).filter(Boolean)
          .filter(v=>v.status==='deferred'&&v.failureKind===reason);
        if(ledger.length===1 && Number.isFinite(Date.parse(ledger[0].retryAt))) {
          const at=Date.parse(ledger[0].retryAt);
          mark(at>now?'retryHeld':'retryDue');
          inc(o.retryHoursUTC,reason+' / '+new Date(at).toISOString().slice(0,13));
        }
        if(!item.content){classify('no-response-body');continue;}
        const encoded=readViennaPageContent(row,{root:'.'});
        const bytes=gunzipSync(Buffer.from(encoded,'base64'),{maxOutputLength:2500000});
        mark('bodyConfirmed');
        if(item.type!=='text/html'){classify(item.type==='application/pdf'?'pdf':'other-format');continue;}
        if(item.finalUrl!==item.url)mark('redirect');
        const html=bytes.toString('utf8');
        if(!Buffer.from(html).equals(bytes)||/[\0\ufffd]/.test(html)){classify('incomplete-text');continue;}
        if(discoveryContentHash(html)!==item.bodyHash){classify('binary');continue;}
        const $=load(html);
        const challenge=/captcha|cf-chl-|access denied|enable javascript|just a moment|zugriff verweigert/i;
        const hint=/aktion|angebot|coupon|gratis|rabatt|kostenlos|[12]\s*\+\s*[12]|special|gutschein|[0-9]\s*%|\bfree\b|\bbogo\b|\bstatt\b|\bdeal\b|\bgratis\w*|eröffnung|eroeffnung|verschenk|geschenkt|\b2\s*(?:für|for)\s*1/i;
        const deepMedia=$('video,canvas,embed,object,a[href*=".pdf" i],iframe,audio').length>0;
        const hiddenHint=$('noscript,template,[hidden]').toArray().some(el=>hint.test($(el).text()));
        $('script,style,noscript,template,[hidden]').remove();
        const text=$('body').text().replace(/\s+/g,' ').trim();
        const sign=hint.test(text);
        const imgs=$('img,picture source').toArray();
        const visual=imgs.some(el=>hint.test(Object.values(el.attribs).join(' ')));
        const unread=imgs.some(el=>!el.attribs.alt?.trim()&&el.attribs.role!=='presentation'
          && !/logo|favicon|icon|pixel|spacer/i.test(el.attribs.src||el.attribs['data-src']||el.attribs.srcset||''));
        const flags={deepMedia,hiddenHint,textHint:sign,visualHint:visual,unlabelledMedia:unread,challenge:challenge.test(html),rejected:!!Object.keys(item.rejected||{}).length};
        for(const [k,v] of Object.entries(flags))if(v)mark(k);
        if(!/\p{L}{3}/u.test(text)){classify('no-text');continue;}
        if(text.length<80 || challenge.test(text)){classify('short-or-challenge');continue;}
        if(sign||visual||hiddenHint||flags.rejected){classify('manual-evidence-review');continue;}
        if(deepMedia||unread){classify('media-needed');continue;}
        if(challenge.test(html)){classify('challenge-code');continue;}
        if(item.finalUrl!==item.url||!['offer','homepage'].includes(item.kind)){classify('check-source');continue;}
        classify('recheck-no-signal');
      }
    }
  }
  return out;
}

globalThis.fetch=()=>{throw Error('offline')};
const results={};
for(const [field,action] of [['ig',inspect],['web',inspectWeb]]) {
 try { results[field]=await action(); } catch(err){results[field]={failed:true,location:String(err.stack||'').split('\n').slice(1,4).map(s=>s.match(/([\w-]+\.[cm]?js:\d+:\d+)/)?.[1])};process.exitCode=1;}
}
console.log('AUDIT',JSON.stringify(results));
