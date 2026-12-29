import fs from 'node:fs';
import {archivedVersion, isArchived} from '../scraper/discovery-archive.js';
import {metaWorkSummary} from '../scraper/instagram-work-routing.js';
import {reservationGroups} from '../scraper/vienna-reservation-status.js';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadDiscoveryState,listDiscoverySources,hasDiscoveryStateKey,discoveryReceiptKey} from '../scraper/discovery-work-state.js';
import {stageDiscoveryOutboxes,discoveryPendingSources,discoveryDeliveryReceipt,discoveryDeliverySelection} from '../scraper/discovery-work-handoff.js';
const ROOT=fileURLToPath(new URL('../',import.meta.url));
const DAY=86400000;
function expectedSources(env=process.env) {
  return Object.keys(discoveryPendingSources).filter(source=>!['google','freikirchen','tiktok-import'].includes(source)
    &&(source!=='food-providers'||env.FOOD_PROVIDER_DISCOVERY_ENABLED==='true')
    &&(source!=='tiktok-browser'||!['false','0'].includes(env.TIKTOK_CLOUD_SCAN_ENABLED)));
}
// User content and source response strings must never become public labels.
const viennaPageFailures=new Set(['policy-deferred','access-paused','source-unavailable','transient-source-error']);
const publicReasons=new Set([
  'received','child-pending','other-source-candidate','superseded-version','recheck-legacy-decision',
  'conflicting-or-duplicate-offer','review-window-ended','conflicting-offer','web-access-paused',
  'model-pending','original-needed','verification-required','original-evidence-required','evidence-recheck',
  'offer-or-duplicate-review','media-or-original-needed','page-unavailable','media-or-evidence-missing',
  'age-window-unreviewed','version-changed','metadata-missing','model-receipt-pending','ad-evidence-pending',
  'ad-received','ocr-deferred','ocr-pending','model-deferred','provider-hold','unresolved',
  'ocr-video-incomplete','ocr-gallery-incomplete','ocr-unreadable','ocr-missing-image','ocr-failed',
  'missing-post-url','private-offer-review','awaiting-selection','model-error','model-submitted',
  'historical-media-incomplete','historical-current-proof-required',
  'pending','interpreted','media-retry','candidate-handoff-pending','uncertain-model','partial-original',
  'carousel-incomplete','missing-original','video-or-audio-unsampled','carousel-visual-coverage',
  'truncated-text','visual-coverage','video-next','audio-unavailable','carousel-next','unreadable',
  'missing-vienna-redemption-evidence','missing-vienna-evidence','weak-food-offer',
]);
const day=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Vienna'});
const validTime=v=>typeof v==='string' && Number.isFinite(Date.parse(v));
// Separate queue versions from deliveries without changing the collector's
// original decision, daily balance, or the strict completion predicate.
const historicalReasons=new Set(['age-window-unreviewed','version-changed','superseded-version','review-window-ended']);
const blockedReasons=new Set(['historical-current-proof-required','metadata-missing']);
// Classify every operational version exactly once. These action labels do
// not change eligibility, a delivery receipt, a hold or a moderation verdict.
export function followUpAction(source,row,waitingReceipt=false) {
  if(waitingReceipt || row.evidence?.aiFailure?.needsReceipt || ['model-receipt-pending','model-submitted'].includes(row.reason))
    return 'confirmModelResponse';
  if(row.children?.length || row.reason==='child-pending')return 'confirmChildReceipt';
  if(row.reason==='web-access-paused')return 'resumeAfterAccessHold';
  if(['already-live','already-queued-in-slack','seen-in-slack'].includes(row.reason))return 'compareExactCard';
  if(source==='meta-instagram') {
    if(row.kind==='ad')return ['missing-vienna-evidence','missing-vienna-redemption-evidence'].includes(row.reason)
      ? 'confirmViennaRedemption':'collectAdCreative';
    if(row.reason==='missing-original'||row.evidence?.reviewGap==='missing-original')return 'renewVideoOriginal';
    if(row.reason==='media-or-evidence-missing')return 'renewPostMedia';
  }
  if(source==='vienna-websites') {
    if(row.reason==='policy-deferred')return 'respectSitePolicy';
    if(row.retryAt||row.item?.retryAt||['transient-source-error','access-paused','source-unavailable'].includes(row.reason))
      return 'resumeAfterSiteHold';
    return row.reason==='media-or-evidence-missing'?'inspectWebsiteMedia':'confirmMerchantOffer';
  }
  if(['firecrawl2','firecrawl4','firecrawl5','food3','gastro2'].includes(source))
    return row.reason==='outside-post-verification-window'?'requireFreshOriginal':'recheckExactOriginal';
  if(row.reason==='candidate-handoff-pending')return 'verifyCandidateHandoff';
  return 'resumeCollector';
}

function countAction(actions,source,row,waiting,now){
  const key=followUpAction(source,row,waiting);
  const a=actions[key]??={open:0,over24h:0,waitingUntil:0,earliestRetry:null};
  a.open++;
  if(+now-Date.parse(row.firstSeenAt)>=DAY)a.over24h++;
  const until=Math.max(0,...[row.webRetryAt,row.retryAt,row.item?.retryAt,row.mediaRetry?.until,row.evidence?.aiFailure?.retryAt,row.evidence?.mediaRetryAt]
    .filter(validTime).map(Date.parse));
  if(until>+now) {
    a.waitingUntil++;
    if(!a.earliestRetry||Date.parse(a.earliestRetry)>until)a.earliestRetry=new Date(until).toISOString();
  }
}

function reportMedia(root,now) {
  const unknown={status:'unknown',workerRuns:null,originalDownloads:null};
  try {
    const dir=path.join(root,'source-state'),file=path.join(dir,'instagram-media-report.json');
    if(!fs.lstatSync(dir).isDirectory()||!fs.lstatSync(file).isFile()||fs.statSync(file).size>512000)return unknown;
    const r=JSON.parse(fs.readFileSync(file,'utf8'));
    const m=r.originalsToday;
    if(r.version!==1||!validTime(r.finishedAt)||Date.parse(r.finishedAt)>+now
      ||day.format(new Date(r.finishedAt))!==day.format(now)||m?.day!==day.format(now)
      ||!Number.isSafeInteger(m.workerRuns)||m.workerRuns<1||!Number.isSafeInteger(m.originalDownloads)
      ||m.originalDownloads<0)return unknown;
    return {status:'recorded',workerRuns:m.workerRuns,originalDownloads:m.originalDownloads,
      through:new Date(r.finishedAt).toISOString()};
  }catch{return unknown}
}

function backlogCounts(queue,outbox,now,source,pendingReceipts,receipts) {
  const counts={openOperational:0,openHistorical:0,openBlocked:0,
    over24HoursOperational:0,over24HoursHistorical:0,over24HoursBlocked:0,over24HoursDelivery:0,
    over24Hours:0,withoutAge:0};
  let oldest=null, archivedOnce=0, protectedOnce=0;
  const actions={};
  const operational=source==='meta-instagram'?[]:null;
  function observe(row,group) {
    if(group!=='Delivery') counts['open'+group]++;
    if(!validTime(row?.firstSeenAt)) {counts.withoutAge++;return;}
    const age=Math.max(0,+now-Date.parse(row.firstSeenAt));
    oldest=Math.max(oldest??0,age);
    if(age>=DAY){counts.over24Hours++;counts['over24Hours'+group]++;}
  }
  for(const row of queue) {
    let group=historicalReasons.has(row?.reason)?'Historical':
      row?.parked||blockedReasons.has(row?.reason)?'Blocked':'Operational';
    if(group==='Operational'&&archivedVersion(source,row?.key,row?.version)) {
      const token=discoveryReceiptKey(row.key,row.version);
      if(!pendingReceipts.has(token)&&receipts?.[token]?.stage!=='candidate-retained'&&isArchived(source,row)) {
        // This is a private archive, not a model result, a delivery or
        // a rejection. Keep the original open balance and completion gate.
        group='Historical';
        archivedOnce++;
      } else protectedOnce++;
    }
    if(group==='Operational') {
      operational?.push(row);
      countAction(actions,source,row,pendingReceipts.has(discoveryReceiptKey(row.key,row.version)),now);
    }
    observe(row,group);
  }
  for(const row of outbox) observe(row,'Delivery');
  const metaWork=operational && metaWorkSummary(operational,now,
    row=>pendingReceipts.has(discoveryReceiptKey(row?.key,row?.version)));
  return {counts,oldest,archivedOnce,protectedOnce,metaWork,actions};
}
function backlogAlerts(counts) {
  return {operational:counts.over24HoursOperational>0,blocked:counts.over24HoursBlocked>0,
    historical:counts.over24HoursHistorical>0,delivery:counts.over24HoursDelivery>0,unknownAge:counts.withoutAge>0};
}
export function discoveryProcessingSummary(source,state,now=new Date(),slackToday=new Set()) {
  const name=Object.hasOwn(discoveryPendingSources,source)?source:'other-collector';
  const empty={source:name,complete:false,allCollectedResultsEvaluated:false,allTransitionsComplete:false};
  if(!state) return {...empty,status:'missing-intake-receipt'};
  const queue=state.queue||[],outbox=state.outbox||[],decisions=Object.values(state.decisions||{}),receipts=Object.entries(state.receipts||{});
  if(!Array.isArray(queue)||!Array.isArray(outbox)) throw Error('invalid-discovery-report-input');
  const statuses=new Map(),reasons={},versions=new Map(),today=day.format(now),daily={newVersions:0,decisions:0,delivered:0,reused:0};
  const isToday=v=>validTime(v)&&day.format(new Date(v))===today;
  let duplicateOpen=0,invalid=0,delivered=0,reused=0,retained=0,decided=0,parents=0;
  const record=(row,status)=>{
    if(typeof row?.key!=='string'||!row.key||typeof row?.version!=='string'||!row.version){invalid++;return;}
    const key=discoveryReceiptKey(row.key,row.version);
    if(statuses.has(key)){
      if(['open','awaiting-delivery'].includes(statuses.get(key))&&['open','awaiting-delivery'].includes(status)) duplicateOpen++;
      else invalid++;
      return;
    }
    statuses.set(key,status);versions.set(key,row);
  };
  if(state.source&&state.source!==source)invalid++;
  for(const row of queue){
    if(row?.reason==='child-pending'&&row.children?.length) parents++;
    record(row,'open');
    const known=publicReasons.has(row?.reason)||(source==='vienna-websites'&&viennaPageFailures.has(row?.reason));
    const reason=known?row.reason:'unclassified';
    reasons[reason]=(reasons[reason]||0)+1;
  }
  for(const row of outbox) record(row,'awaiting-delivery');
  const pendingReceipts=new Set();
  if(state.receiptPending!=null&&!Array.isArray(state.receiptPending))invalid++;
  for(const key of Array.isArray(state.receiptPending)?state.receiptPending:[]) {
    if(pendingReceipts.has(key))invalid++;
    pendingReceipts.add(key);
  }
  if(state.inFlight!=null)pendingReceipts.add(discoveryReceiptKey(state.inFlight.key,state.inFlight.version));
  for(const row of queue)if(['submitted','uncertain'].includes(row?.model?.status))
    pendingReceipts.add(discoveryReceiptKey(row.key,row.version));
  let orphanReceipts=0;
  for(const key of pendingReceipts)if(statuses.get(key)!=='open')orphanReceipts++;
  invalid+=orphanReceipts;
  for(const row of decisions){
    if(row?.status==='handed-off') {
      const key=discoveryReceiptKey(row.key,row.version);
      if(!discoveryDeliveryReceipt(key,state.receipts?.[key]))invalid++;
      continue;
    }
    if(!['excluded','merged'].includes(row?.status))invalid++;
    record(row,'decided');decided++;
    if(isToday(row?.at||row?.reviewedAt))daily.decisions++;
  }
  for(const [key,row] of receipts){
    if(row?.stage==='candidate-retained') {
      if(!statuses.has(key)||discoveryReceiptKey(row.key,row.version)!==key)invalid++;
      retained++;continue;
    }
    if(!discoveryDeliveryReceipt(key,row)){invalid++;continue;}
    if(row.reusedFrom) {
      const proof=state.receipts?.[row.reusedFrom];
      if(!discoveryDeliveryReceipt(row.reusedFrom,proof)||proof.reusedFrom||proof.candidateHash!==row.candidateHash
        ||proof.at!==row.at||proof.slackTs!==row.slackTs||proof.stage!==row.stage)invalid++;
      reused++;
      if(isToday(row.reusedAt))daily.reused++;
    } else {
      delivered++;
      if(isToday(row.at)) daily.delivered++;
      const stamp=Number(row.slackTs)*1000;
      if(stamp<=+now&&day.format(new Date(stamp))===today)slackToday.add(row.slackTs);
    }
    // Meta can re-evaluate an already delivered version. A historical
    // receipt never cancels the newly opened evaluation in this report.
    if(!statuses.has(key))record(row,'delivered');
    else if(statuses.get(key)==='awaiting-delivery')invalid++;
  }
  for(const row of queue) if(row?.reason==='child-pending'&&(!Array.isArray(row.children)||!row.children.length
    ||row.children.some(child=>!statuses.has(discoveryReceiptKey(child.key,child.version))))) invalid++;
  const intakeToday={finalDecisions:0,merged:0,awaitingDelivery:0,delivered:0,unresolved:0};
  let children=0;
  for(const [key,row] of versions) {
    if(isToday(row.firstSeenAt)){
      daily.newVersions++;
      const status=statuses.get(key);
      if(status==='decided')intakeToday[row.status==='merged'?'merged':'finalDecisions']++;
      else if(status==='awaiting-delivery')intakeToday.awaitingDelivery++;
      else if(status==='delivered')intakeToday.delivered++;
      else intakeToday.unresolved++;
    }
    if(row.parent)children++;
  }
  const {counts:backlog,oldest,archivedOnce,protectedOnce,metaWork,actions}=backlogCounts(queue,outbox,now,source,pendingReceipts,state.receipts);
  // The static manual catalog has no automatic collection cadence. Open
  // work still fails the daily target; completed receipts do not expire.
  const snapshotMaxAge=source==='freikirchen'?null:['flights','churches'].includes(source)?8*DAY:DAY;
  const stale=!validTime(state.updatedAt)||(snapshotMaxAge!==null&&+now-Date.parse(state.updatedAt)>snapshotMaxAge)||Date.parse(state.updatedAt)>+now;
  const c=state.counts;
  const fields=['opening','received','added','repeated','closed','merged','pending','awaitingDelivery'];
  const fullCounts=!!c&&fields.every(k=>(k==='merged'&&c[k]===undefined)||(Number.isSafeInteger(c[k])&&c[k]>=0));
  const balanced=fullCounts&&c.opening+c.added===c.closed+(c.merged||0)+c.pending+c.awaitingDelivery;
  const knownBalance=balanced&&c.pending===queue.length&&c.awaitingDelivery===outbox.length;
  if(c&&!knownBalance) {
    // An ACK can reduce a producer's later snapshot. Unknown counters by
    // themselves are not evidence that missing rows were delivered.
    const pendingDelta=(c.pending??queue.length)-queue.length;
    const awaitingDelta=(c.awaitingDelivery??outbox.length)-outbox.length;
    const proofs=receipts.filter(([token,row])=>discoveryDeliveryReceipt(token,row)
      && Date.parse(row.reusedAt||row.at)>=Date.parse(state.updatedAt)).length;
    if((fullCounts&&!balanced)||pendingDelta<0||awaitingDelta<0||pendingDelta+awaitingDelta>proofs
      ||fields.some(k=>Object.hasOwn(c,k)&&(!Number.isSafeInteger(c[k])||c[k]<0)))invalid++;
  }
  const allCollectedResultsEvaluated=queue.length===parents&&!duplicateOpen&&!invalid&&!stale&&!pendingReceipts.size;
  const complete=allCollectedResultsEvaluated&&!outbox.length&&!queue.length;
  // Graph posts and commercial-ad observations share storage, not a counting
  // unit. Keep the existing version balance and report distinct post IDs
  // separately so an ad intake cannot look like a growing Instagram backlog.
  let instagram=null;
  if(source==='meta-instagram') {
    const ads=queue.filter(row=>row.kind==='ad');
    const posts=queue.filter(row=>row.kind!=='ad'&&/^\d+$/.test(String(row.item?.id||'')));
    const safeCodes=new Set(['insufficient_quota','credit_balance_exhausted','billing_hard_limit_reached',
      'billing_not_active','organization_spend_limit_exceeded','project_spend_limit_exceeded',
      'usage_limit_reached','organization_usage_limit_exceeded','rate_limit_exceeded','rate_limit_error']);
    const retry=validTime(state.hold?.retryAt)?new Date(state.hold.retryAt).toISOString():null;
    instagram={openPostVersions:posts.length,openDistinctPosts:new Set(posts.map(row=>String(row.item.id))).size,
      openAdVersions:ads.length,openDistinctAds:new Set(ads.filter(row=>/^\d+$/.test(String(row.item?.id||'')))
        .map(row=>String(row.item.id))).size,openUnknownVersions:queue.length-posts.length-ads.length,
      modelPause:retry?{active:Date.parse(retry)>+now,code:safeCodes.has(state.hold.code)?state.hold.code:'provider-pause',retryAt:retry}:null};
  }
  return {source:name,status:duplicateOpen||invalid?'inconsistent':stale?'stale':complete?'processed':'partial',complete,
    allCollectedResultsEvaluated,allTransitionsComplete:complete,
    updatedAt:validTime(state.updatedAt)?new Date(state.updatedAt).toISOString():null,
    sourceSnapshotMaxAgeHours:snapshotMaxAge===null?null:snapshotMaxAge/3600000,
    counts:{recordedVersions:versions.size,originals:versions.size-children,childOffers:children,
      open:queue.length,awaitingEvaluation:queue.length-parents,awaitingChildren:parents,awaitingDelivery:outbox.length,
      pendingModelReceipts:pendingReceipts.size,orphanModelReceipts:orphanReceipts,
      decided,delivered,reused,retained,...backlog,duplicateOpen,invalidRecords:invalid,
      ...(archivedOnce||protectedOnce?{archivedOnce,protectedOnce}:{})},
    backlogAlerts:backlogAlerts(backlog),
    oldestOpenHours:oldest===null?null:Math.round(oldest/3600000*10)/10,openReasons:reasons,daily,actions,intakeToday,
    ...(instagram&&{instagram,metaWork}),
    ageCoverageComplete:backlog.withoutAge===0,balanceStatus:knownBalance?'balanced':'unknown',
    reportedRun:knownBalance?Object.fromEntries(fields.filter(k=>Object.hasOwn(c,k)).map(k=>[k,c[k]])):null};
}
function websiteReservations(root) {
  const file=path.join(root,'source-state','vienna-daily.json');
  try {
    if(!fs.lstatSync(file).isFile())throw Error('invalid-ledger');
    const state=JSON.parse(fs.readFileSync(file,'utf8'));
    const {held,counts}=reservationGroups(state);
    const count=value=>Number.isSafeInteger(value)&&value>=0?value:null;
    const media=state.report?.mediaInspection;
    const counters=['eligible','checked','unavailable','held','linkedPages','externalRefs','pagesWithExternalRefs','images','pdfs','attempted',
      'reused','readable','signals','toolDeferred','invalid','recorded','capacityHeld','deadlineHeld'];
    return {...(media&&{mediaInspection:Object.fromEntries(counters.map(k=>[k,count(media[k])]))}),
      status:held.size?'unconfirmed':'clear',unconfirmed:counts.unconfirmedHosts,distinctHosts:held.size,
      awaitingCompletionHosts:counts.awaitingCompletionHosts,unboundHostsForReview:counts.unboundHostsForReview,
      checkedPages:count(state.report?.checked),readablePages:count(state.report?.readable)};
  }catch{return {status:'unknown',unconfirmed:null,distinctHosts:null};}
}
// The official API has its own private queue. Read only the runner's
// aggregate receipt, never decrypt it or mix its counts with browser rows.
function officialTikTokSummary(root,now) {
  const unknown={status:'unknown',updatedAt:null,inspectedOriginals:null,remainingOriginals:null,
    overflow:null,slackDeferred:null,allCollectedResultsEvaluated:false,allTransitionsComplete:false};
  const file=path.join(root,'source-state','tiktok-api.json');
  const count=n=>Number.isSafeInteger(n)&&n>=0;
  try {
    if(!fs.lstatSync(path.dirname(file)).isDirectory()||!fs.lstatSync(file).isFile())return unknown;
    const r=JSON.parse(fs.readFileSync(file,'utf8'));
    const batch=r.originalBatch,stamp=r.lastUpdated;
    if(r.version!==1||r.privateMode!==true||!validTime(stamp)||new Date(stamp).toISOString()!==stamp
      ||![1,2].includes(r.vault?.version)||r.vault.at!==stamp
      ||!['size','inspected','remaining','overflow'].every(k=>count(batch?.[k]))
      ||batch.inspected+batch.remaining>batch.size)return unknown;
    const age=+now-Date.parse(stamp);
    if(age<0||age>=DAY)return {...unknown,status:'stale',updatedAt:stamp};
    const original=r.lanes?.original,media=r.media,slack=r.slack;
    const originalComplete=batch.inspected===batch.size&&(original?original.status==='completed'
      &&original.deferred===0&&original.records===batch.inspected:batch.size===0);
    const mediaComplete=media?.status==='no-new-media'?media.available===0&&media.selected===0
      :media?.status==='completed'&&count(media.selected)&&media.complete===media.selected&&media.available===media.selected;
    const evaluated=r.review==='completed'&&['ok','idle'].includes(r.status)&&!r.reviewOnly
      &&!batch.remaining&&!batch.overflow&&r.needsReview===0&&r.conflicts===0&&r.counts?.capacity===0
      &&originalComplete&&mediaComplete;
    const complete=evaluated&&r.staleUnsentCount===0&&slack?.deferred===0
      &&['completed','idle','ready'].includes(slack.status);
    return {status:complete?'processed':'partial',updatedAt:stamp,inspectedOriginals:batch.inspected,
      remainingOriginals:batch.remaining,overflow:batch.overflow,slackDeferred:count(slack?.deferred)?slack.deferred:null,
      allCollectedResultsEvaluated:evaluated,allTransitionsComplete:complete};
  }catch{return unknown;}
}
// The Slack sender records successful review messages separately from the
// authenticated per-version outbox. This inventory can neither settle the
// outbox nor authorize a post. Feedback may omit community cards and old
// revisions, so report the observed set and overlap, never add both counts.
export function slackReviewActivity(root,now,receipts=new Set()){
  const unknown={status:'unknown',distinctCards:null,alsoReceipted:null};
  try {
    const dir=path.join(root,'docs'),file=path.join(dir,'deal-review-feedback.json');
    if(!fs.lstatSync(dir).isDirectory()||!fs.lstatSync(file).isFile()||fs.statSync(file).size>32*1024*1024)return unknown;
    const store=JSON.parse(fs.readFileSync(file,'utf8'));
    if(store?.version!==1||!Array.isArray(store.events)||!validTime(store.updatedAt)
      ||Date.parse(store.updatedAt)>+now||store.events.length>50000)return unknown;
    const today=day.format(now),cards=new Set();
    for(const event of store.events){
      const ts=event?.slackTs;
      if(typeof ts!=='string'||!/^\d{10}\.\d{6}$/.test(ts)||!validTime(event.slackSentAt)
        ||typeof event.dealId!=='string'||!event.dealId.trim()||typeof event.key!=='string'
        ||!event.key||(event.key!=='slack:'+ts&&event.key!==event.postKey))continue;
      const at=Number(ts)*1000,sent=Date.parse(event.slackSentAt);
      if(at>+now||sent>+now||sent>Date.parse(store.updatedAt)||Math.abs(sent-at)>300000
        ||day.format(new Date(at))!==today)continue;
      cards.add(ts);
    }
    return {status:'recorded',distinctCards:cards.size,alsoReceipted:[...cards].filter(ts=>receipts.has(ts)).length};
  }catch{return unknown}
}

export function buildDiscoveryProcessingReport(options={}) {
  const env=options.env||process.env;
  const now=new Date(options.now??Date.now()),stored=listDiscoverySources(options);
  // Disabled acquisition and manual imports need no daily intake. Any work
  // already stored for them remains included and can still fail the target.
  const sources=[...new Set([...(options.expected||expectedSources(env)),...stored])].sort();
  const slackToday=new Set();
  const rows=sources.map(source=>{
    const state=loadDiscoveryState(source,options);
    const row=discoveryProcessingSummary(source,state,now,slackToday);
    if (state?.outbox?.length) {
      try {row.deliverySelection=discoveryDeliverySelection(source,state,{...options,now});}
      catch {row.deliverySelection={status:'unknown'};}
    }
    return row;
  });
  const intakeToday={newVersions:0,finalDecisions:0,merged:0,awaitingDelivery:0,delivered:0,unresolved:0};
  for(const row of rows) {
    intakeToday.newVersions+=row.daily?.newVersions||0;
    for(const field of Object.keys(row.intakeToday||{}))intakeToday[field]+=row.intakeToday[field];
  }
  // An old website reservation proves neither a fetch nor a disposition.
  // Keep the hold separately from the work actually observed by collectors.
  const reservations=sources.includes('vienna-websites')?websiteReservations(options.root||ROOT):null;
  const tiktokOfficial=officialTikTokSummary(options.root||ROOT,now);
  const allTransitionsComplete=rows.length>0&&rows.every(r=>r.complete)&&(!reservations||reservations.status==='clear')
    &&tiktokOfficial.allTransitionsComplete;
  const totals={recordedVersions:0,originals:0,childOffers:0,open:0,awaitingEvaluation:0,awaitingDelivery:0,awaitingChildren:0,
    openOperational:0,openHistorical:0,openBlocked:0,over24HoursOperational:0,over24HoursHistorical:0,
    over24HoursBlocked:0,over24HoursDelivery:0,
    decided:0,delivered:0,reused:0,over24Hours:0,withoutAge:0,pendingModelReceipts:0,orphanModelReceipts:0};
  for(const row of rows)for(const key of Object.keys(totals))totals[key]+=row.counts?.[key]||0;
  for(const field of ['archivedOnce','protectedOnce']){
    const count=rows.reduce((n,r)=>n+(r.counts?.[field]||0),0);
    if(count)totals[field]=count;
  }
  totals.missingIntakeSources=rows.filter(row=>row.status==='missing-intake-receipt').length;
  const report={version:1,generatedAt:now.toISOString(),day:day.format(now),timeZone:'Europe/Vienna',
    status:allTransitionsComplete?'processed':'partial',allCollectedResultsProcessed:allTransitionsComplete,
    allCollectedResultsEvaluated:rows.length>0&&rows.every(r=>r.allCollectedResultsEvaluated)&&tiktokOfficial.allCollectedResultsEvaluated,
    allTransitionsComplete,
    scope:'Totals cover registered content versions. The official TikTok API is reported separately. Availability of unregistered or unreachable sources is not measured.',
    targetHours:24,
    qualityToday:{intakeToday,distinctSlackCardsWithReceipt:slackToday.size,
      slackReviewLog:slackReviewActivity(options.root||ROOT,now,slackToday),
      media:reportMedia(options.root||ROOT,now),inconsistentSources:rows.filter(r=>r.status==='inconsistent').length},
    backlogAlerts:backlogAlerts(totals),sources:rows,websiteReservations:reservations,tiktokOfficial,totals};
  report.inactiveAcquisition=[{source:'tiktok-import',reason:'manual-input'},
    ...(['false','0'].includes(env.TIKTOK_CLOUD_SCAN_ENABLED)?[{source:'tiktok-browser',reason:'configured-disabled'}]:[])]
    .map(row=>({...row,storedWorkIncluded:stored.includes(row.source)}));
  const file=path.join(options.root||ROOT,'docs','discovery-processing-report.json');
  fs.mkdirSync(path.dirname(file),{recursive:true});
  if(!fs.lstatSync(path.dirname(file)).isDirectory()) throw Error('invalid-discovery-report-directory');
  const tmp=file+'.'+process.pid+'.tmp';
  fs.writeFileSync(tmp,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
  fs.renameSync(tmp,file);
  return report;
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const command=process.argv[2];
  if(!hasDiscoveryStateKey()) throw Error('discovery-state-key-required');
  if(command==='preflight') {
    for(const source of listDiscoverySources()) loadDiscoveryState(source);
    console.log('Private discovery state authenticated.');
  } else if(command==='stage') console.log(JSON.stringify(stageDiscoveryOutboxes()));
  else if(command==='report') {const report=buildDiscoveryProcessingReport();console.log(JSON.stringify({status:report.status,...report.totals}));}
  else throw Error('unknown-discovery-work-command');
}
