import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {load} from 'cheerio';
import {createHash} from 'node:crypto';
import {openPageIntake} from '../scraper/discovery-page-work.js';
import {discoveryReceiptKey,loadDiscoveryState,saveDiscoveryState} from '../scraper/discovery-work-state.js';
import { dailyPath, dailyCompletion, interruptedCompletion, recordDailyStart, recordDailyCompletion, sealDailyCompletion, recoverDailyCompletion } from '../scraper/vienna-daily-plan.js';
import { inspectDailyJournals, replaceDailyJournal } from '../scraper/vienna-completion-history.js';
import { openCollectorState, discoveryVersion } from '../scraper/discovery-collector-state.js';
import { discoveryCandidateHash, discoveryDeliveryReceipt } from '../scraper/discovery-work-handoff.js';
import {reviewViennaMedia,mediaPagePriorities,linkedMerchantPages} from '../scraper/vienna-daily-media.js';
import {readResearchInputs} from '../scraper/vienna-location-research.js';
import { dailyIntake } from '../scraper/vienna-daily-intake.js';
import { extractMerchantOfferCandidates, isMerchantWebsiteReview, merchantOfferBrandMatches,
  merchantPageObservation } from '../scraper/merchant-offer-discovery.js';
import { centreSources } from '../scraper/centre-merchant-catalog.js';
import { runDiscovery } from './discover-vienna-merchants.mjs';
import { publishDiscoveryCheckpoint } from './discovery-work-publish.mjs';
import { districtSummary } from '../scraper/vienna-district-rotation.js';
import { runnerAllowed } from './vienna-daily-trigger.mjs';

const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const write=(file,data)=>{
  fs.writeFileSync(file+'.tmp',JSON.stringify(data)+'\n',{flag:'wx'});
  fs.renameSync(file+'.tmp',file);
};
const pendingPath='docs/deals-pending-vienna-websites.json';

export function preflight(read,now) {
  const directory=read('reviews/vienna-merchant-directory.json');
  if (!directory.merchants?.length || !(Date.parse(directory.generatedAt)<=+now)
    || !(Date.parse(directory.generatedAt)>=+now-45*86400000)
    || !Array.isArray(read('docs/deal-moderation.json').blockedUrls)
    || !Array.isArray(read('docs/instagram-merchant-registry.json').accounts)
    || !read('docs/power-scraper-report.json').sources?.length
    || !read('source-state/vienna-search-checks.json').entries)
    throw Error('Vienna directory or source restrictions unavailable');
  for(const name of ['website','offer']) {
    const cache=read('reviews/vienna-merchant-'+name+'-state.json');
    if(!cache || typeof cache!=='object' || Array.isArray(cache) || !Object.keys(cache).length)
      throw Error('Vienna website policy state unavailable');
  }
}

function publish(data,claim=false) {
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'vienna-web-'));
  const output=path.join(tmp,'receipt');
  const message=(claim?'Reserve':'Record')+' Vienna daily website slot '+data.lastSlot+' [skip ci]';
  try {
    write(dailyPath,data);
    execFileSync(process.execPath,['scripts/commit-generated.mjs','--vienna-daily-only',
      '--message',message,'--files',dailyPath],{env:{...process.env,GITHUB_OUTPUT:output},stdio:'inherit'});
    const receipt=/^published_commit=([a-f0-9]{40})$/m.exec(fs.readFileSync(output,'utf8'))?.[1];
    if(!receipt) throw Error('Missing publication receipt');
    if(claim) {
      // The publisher builds a separate tree. Carry only the exact, confirmed
      // reservation forward as the local base for the final conditional write.
      const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trim();
      if(git('rev-parse',receipt+':'+dailyPath)!==git('hash-object',dailyPath))
        throw Error('Unexpected published reservation');
      git('-c','user.name=github-actions[bot]','-c','user.email=41898282+github-actions[bot]@users.noreply.github.com',
        'commit','--only','-m',message,'--',dailyPath);
    }
  } finally { fs.rmSync(tmp,{recursive:true,force:true}); }
}

export function stageIntake(read,now,work) {
  const pending=read(pendingPath);
  const expected=new Set((work?.outgoing()||[]).map(row=>discoveryCandidateHash(row.deal)));
  const deals=dailyIntake({pending:pending.deals,daily:read(dailyPath),now,read,
    awaitingDelivery:deal=>expected.has(discoveryCandidateHash(deal))});
  return {...pending,totalDeals:deals.length,deals};
}

// Reserve room for four in-flight size-bounded responses, their base64
// expansion, record IDs, and the final completion journal. Never evict
// unresolved observations to make room for a new request.
export function dailyPageIntake(work) {
  // Compact only authenticated private originals, before calculating the
  // unchanged admission ceiling. No decisions or retry clocks are reset.
  work.archiveOriginals?.();
  const intake=openPageIntake('vienna-websites',{work});
  // The one-time archive excludes work, never evidence. Conditional reads
  // still require the authenticated bytes and their original observation time.
  const evidence=work.evidenceRows?.()??work.pending();
  const observed=new Map(evidence.filter(r=>r.item.content).map(r=>[r.version,r.item.observedAt??r.firstSeenAt]));
  const originals=new Map([...evidence,...Object.values(work.store.decisions)].filter(r=>r.item?.content&&r.item?.html)
    .map(r=>[r.key+'#'+r.item.html,r]));
  const bodies={has(key){
    const row=originals.get(key);
    if(!row?.item?.content||row.key+'#'+row.item.html!==key)return false;
    // Even an authenticated reference is not proof of available bytes.
    // Check before sending validators and again when accepting a 304.
    return work.verifyOriginal?work.verifyOriginal(row):typeof row.item.content==='string';
  }};
  let bytes=Buffer.byteLength(JSON.stringify(work.store)),capacityHeld=false;
  const check=()=>intake.check();
  return {
    check,checkpoint:intake.checkpoint,
    hasOriginal:(url,hash)=>Boolean(hash&&bodies.has('page:'+url+'#'+hash)),
    get capacityHeld(){return capacityHeld;},
    canStart(){
      check();
      // A completed parent can move from a small archive reference into
      // the inline terminal sample. Include that growth and the live journal
      // as well as the conservative reservation for uncheckpointed rows.
      if(!capacityHeld&&Math.max(bytes,Buffer.byteLength(JSON.stringify(work.store)))>=96*1024*1024)
        capacityHeld=true;
      return !capacityHeld;
    },
    capture(task,page,clock) {
      if(page.status===304)return {conditional:true,bodies};
      const owner=task.merchant||task.homepageMerchant||task.centre;
      const received=page.rawBody??page.body??'';
      const body=received instanceof Uint8Array?Buffer.from(received):received;
      const metadata={url:task.url,finalUrl:page.url,html:createHash('sha256').update(body).digest('hex'),
        kind:task.sitemap?'sitemap':task.cityPage?'city':task.merchant?'offer':'homepage',
        type:String(page.headers?.['content-type']||'').split(';')[0].trim().toLowerCase(),
        owner:discoveryVersion([owner?.id,owner?.name,owner?.website,owner?.sourceUrl,task.linkPath])};
      const key='page:'+task.url;
      const parent=intake.capture(key,body,metadata);
      if(parent){
        parent.item.observedAt=observed.get(parent.version)??(parent.firstSeenAt===work.store.updatedAt?clock.toISOString():parent.firstSeenAt);
        // The serialized opening state already counts every pending body.
        if(!observed.has(parent.version))bytes+=Buffer.byteLength(JSON.stringify(parent.item))+2048;
        observed.set(parent.version,parent.item.observedAt);
      }
      const currentHtml=page.status===200 && metadata.type==='text/html' && typeof body==='string'
        && page.body===body && page.url===task.url && !page.headers?.['content-range'] && !page.headers?.['retry-after'];
      return {parent,intake,body:page.body,metadata,...(currentHtml&&{receivedAt:clock.toISOString()})};
    },
  };
}

function missingPageEvidence(task,row,observation) {
  if(Object.entries(row.rejected||{}).some(([reason,n])=>n && !['inactive','expired','duplicate'].includes(reason))
    ||row.retailReview?.length || row.retailHints>(row.retailDeals?.length||0))return 'verification-required';
  if(task.sitemap)return row.proof?'':'verification-required';
  const html=observation?.body;
  if(typeof html!=='string'||/[\0\ufffd]|captcha|cf-chl-|access denied|enable javascript|just a moment|zugriff verweigert/i.test(html))
    return 'media-or-evidence-missing';
  const $=load(html);
  $('script,style,noscript,template,[hidden]').remove();
  const text=$('body').text().replace(/\s+/g,' ').trim();
  if(!/\p{L}{3}/u.test(text)||$('video,canvas,embed,object,a[href*=".pdf" i],iframe[src*="menu" i]').length)
    return 'media-or-evidence-missing';
  const hint=/aktion|angebot|coupon|gratis|rabatt|kostenlos|[12]\s*\+\s*[12]|special|gutschein|[0-9]\s*%/i;
  if($('img,picture source').toArray().some(el=>{
    const alt=el.attribs.alt?.trim(),src=el.attribs.src||el.attribs['data-src']||el.attribs.srcset||'';
    return hint.test([src,alt,el.attribs.title].join(' ')) ||
      (!alt && !/logo|favicon|icon|pixel|spacer/i.test(src) && el.attribs.role!=='presentation');
  }))return 'media-or-evidence-missing';
  if(![row.deals,row.homepageDeals,row.cityCards,row.retailDeals].some(a=>a?.length)
    && !row.rejected && hint.test(text))return 'verification-required';
  return '';
}

// A mixed page already has immutable references to earlier offers. Revisiting
// the same bytes after a parser improvement must not replace those references,
// reuse a different revision's receipt or lose a newly understood offer.
function resumeMixedPage(work,task,row,observation,offers,incomplete) {
  const {parent,body,intake,receivedAt,metadata}=observation;
  const merchant=task.merchant||task.homepageMerchant;
  const now=new Date(row.checkedAt), age=Date.parse(receivedAt)-now;
  if (!merchant || task.sitemap || task.route || task.cityPage || task.centre
      || !(age>=0 && age<=3600000) || row.lastSuccessfulAt!==row.checkedAt
      || row.retryAt || row.failureKind || row.blocked || row.centrePage || row.retailDeals || (row.httpStatus && row.httpStatus!==200)
      || !offers.size || row.offerHash!==merchantPageObservation(row).offerHash
      || metadata?.url!==task.url || metadata.finalUrl!==task.url || metadata.type!=='text/html'
      || parent.key!=='page:'+task.url || parent.parked || parent.item.owner!==metadata.owner
      || parent.item.kind!==(task.merchant?'offer':'homepage')
      || metadata.owner!==discoveryVersion([merchant.id,merchant.name,merchant.website,merchant.sourceUrl,task.linkPath])
      || typeof body!=='string' || parent.item.bodyHash!==discoveryVersion(body)
      || parent.item.html!==createHash('sha256').update(body).digest('hex')
      || /[\0\ufffd]|captcha|cf-chl-|access denied|enable javascript|just a moment|zugriff verweigert/i.test(body)) return;

  const pending=work.pending(), outgoing=work.outgoing(), extra=new Map(offers);
  let rest=parent;
  while (rest.children) {
    const unresolved=rest.key+'#unresolved', prefix=rest.key+'#offer-';
    const refs=rest.children.filter(r=>r.key===unresolved);
    if (refs.length!==1 || rest.children.length<2 || rest.reason!=='child-pending') return;
    for (const ref of rest.children) {
      if (ref.key===unresolved) continue;
      const hash=ref.key.slice(prefix.length);
      if (!ref.key.startsWith(prefix) || !extra.delete(hash)) return;
      const token=discoveryReceiptKey(ref.key,ref.version);
      const draft=outgoing.find(r=>r.key===ref.key && r.version===ref.version);
      const receipt=work.store.receipts[token];
      if (draft) {
        if (draft.parent?.key!==rest.key || draft.parent.version!==rest.version
            || discoveryCandidateHash(draft.deal)!==hash) return;
      } else if (!discoveryDeliveryReceipt(token,receipt) || receipt.candidateHash!==hash
          || receipt.parent?.key!==rest.key || receipt.parent.version!==rest.version
          || Date.parse(receipt.at)>Date.parse(receivedAt)) return;
    }
    const child=pending.find(r=>r.key===unresolved && r.version===refs[0].version);
    if (!child || child.parked || child.item.deal || child.parent?.key!==rest.key
        || child.parent.version!==rest.version || child.item.pageVersion!==rest.version) return;
    rest=child;
  }
  if (!extra.size || !['verification-required','media-or-evidence-missing'].includes(rest.reason)) return;

  // Repeat the ordinary extractor on the actual HTTP 200 response. A changed
  // merchant, price, validity, prior offer, or injected extra fails closed.
  const diagnostics={};
  const verified=extractMerchantOfferCandidates(body,task.merchant?task:
    {url:task.url,merchant,pageKind:'homepage',recoveredHomepage:false},now,diagnostics);
  const byHash=new Map(verified.map(d=>[discoveryCandidateHash(d),d]));
  if (verified.length!==offers.size || byHash.size!==offers.size || new Set(verified.map(d=>d.id)).size!==offers.size
      || discoveryVersion(diagnostics)!==discoveryVersion(row.rejected||{})
      || verified.some(d=>!offers.has(discoveryCandidateHash(d)) || d.reviewRequired!==true
        || d.url!==task.url || !isMerchantWebsiteReview(d,now) || !merchantOfferBrandMatches(merchant,d))) return;
  for (const [hash,d] of extra) {
    if (d.approvedAt || d.slackTs || d.manualDecision || d._discoveryWork
        || discoveryVersion(d)!==discoveryVersion(byHash.get(hash))) return;
  }
  if ([...pending,...outgoing].some(r=>{
    const deal=r.deal||r.item?.deal;
    return deal && extra.has(discoveryCandidateHash(deal));
  }) || Object.values(work.store.receipts).some(r=>extra.has(r.candidateHash))) return;

  // A new text offer cannot verify an unread picture. Preserve that hold on
  // a separate leaf. Only the normal Central path may deliver the new draft.
  const hold=rest.reason==='media-or-evidence-missing'?rest.reason:incomplete;
  const parts=intake.parsed(rest,[...extra.values()],{incomplete:hold,retry:hold});
  for (const [hash,child] of parts) if (extra.has(hash)) work.stage(child,extra.get(hash));
}

export function registerDailyPage(work,task,row,observation) {
  const deals=[...(row.deals||[]),...(row.homepageDeals||[]),...(row.cityCards||[]),...(row.retailDeals||[])];
  const offers=new Map(deals.map(deal=>[discoveryCandidateHash(deal),deal]));
  // A validated 304 confirms access only. It supplies neither new bytes
  // nor a new interpretation of an unresolved prior image.
  const key='page:'+task.url;
  if(observation?.conditional&&(row.status==='ok'||observation.missingOriginal)){
    const prior=observation.missingOriginal||row.dailyCache;
    const html=prior?.html;
    if(!html||!observation.bodies.has(key+'#'+html)) {
      const pending=work.receive(key,{url:task.url,status:'conditional',html,originalAt:prior?.at},['304',html]);
      work.defer(pending,'original-needed');
    }
    return;
  }
  if(row.status==='ok')for(const old of work.pending()) {
    if(old.key===key && old.item.status==='deferred' && !old.item.content)work.close(old,'later-page-received',true);
    if(old.key===key && old.item.status==='conditional' && old.item.html && old.item.html===observation?.metadata?.html)
      work.close(old,'original-page-received',true);
  }
  if(observation?.intake){
    const {parent,intake}=observation;
    if(!parent)return;
    if(row.status!=='ok'){
      if(!parent.children)work.defer(parent,row.failureKind||'page-unavailable');
      return;
    }
    const incomplete=missingPageEvidence(task,row,observation);
    if (parent.children) resumeMixedPage(work,task,row,observation,offers,incomplete);
    parent.item.rejected=row.rejected;
    const parts=intake.parsed(parent,[...offers.values()],{incomplete,retry:incomplete,
      empty:task.sitemap?'sitemap-processed':'no-verified-offer'});
    for(const [hash,child] of parts)if(offers.has(hash))work.stage(child,offers.get(hash));
    return;
  }
  const version=[row.status,row.offerHash,row.dailyCache?.html,row.failureKind,row.httpStatus,
    [...offers.keys()].sort(),row.rejected,row.offerUrls,row.handles];
  const item={url:task.url,status:row.status,checkedAt:row.checkedAt,offerHash:row.offerHash,
    evidence:row.rejected,offers:[...offers.keys()]};
  const parent=work.receive(key,item,version);
  if(!parent) return;
  if(row.status!=='ok') {
    work.defer(parent,row.failureKind||'page-unavailable');
    return;
  }
  if(!offers.size) {
    work.defer(parent,'original-needed');
    return;
  }
  const children=[...offers].sort(([a],[b])=>a.localeCompare(b)).map(([hash,deal])=>({
    key:key+'#'+hash,item:{deal},material:[hash,deal.evidence?.contentHash],
  }));
  const parts=work.split(parent,children);
  for(const child of parts) if(child && !child.parked) work.stage(child,child.item.deal);
}

// The initial archive can be much larger than an ordinary hourly delta.
// Confirm its publication before reserving any host. If main is busy or
// the migration fails, a later runner can still claim the same hour.
export function prepareDailyIntake(work) {
  const inline=work.archiveOriginals&&(work.evidenceRows?.()??work.pending()).some(r=>typeof r.item.content==='string');
  const intake=dailyPageIntake(work);
  if(inline) work.checkpoint({},{force:true});
  return intake;
}

// Keep the last valid private payload, never the potentially half-written
// parser state. The existing always() checkpoint step publishes it once.
export function saveInterruptedDaily(reservation,live,cursor,options={}) {
  if(cursor===reservation.reservation.targets.length)return;
  const source='vienna-websites';
  const state=loadDiscoveryState(source,options);
  if(!state || state.version!==1 || state.source!==source) throw Error('Missing Vienna checkpoint');
  const journal=interruptedCompletion(reservation,live,state.completion,cursor);
  replaceDailyJournal(reservation,state,journal,new Date());
  saveDiscoveryState(source,state,options);
}

// Called exclusively by the owning runner after all workers have joined.
// A private checkpoint can fail independently of the public, conditional
// single-file write. In that case carry forward *only* proof of non-start.
// Even a completed response in memory is not a durable response receipt.
export function joinedDailyRecovery(reservation,live,cursor,now,operations) {
  if(cursor===reservation.reservation.targets.length)return;
  const proof=interruptedCompletion(reservation,live,null,cursor);
  const suffix=recoverDailyCompletion(reservation,proof,now);
  if(suffix===reservation || suffix.unconfirmed.length!==reservation.unconfirmed.length-proof.neverStarted.length
      || suffix.lastRecovery?.uncertain!==cursor || suffix.lastRecovery?.recovered!==proof.neverStarted.length)
    throw Error('Invalid Vienna untouched suffix');
  // A later authenticated checkpoint can still supply the missing prefix.
  // Leave the worker failure visible even when both recovery paths succeed.
  let saved=false;
  try { operations.save(reservation,live,cursor); saved=true; }
  finally {
    try { operations.publish(suffix); }
    catch {
      if(!saved)throw Error('Vienna recovery not persisted');
      operations.warn('Vienna conditional write unavailable. Private journal pending.');
    }
  }
}

async function main(mode) {
  if(process.argv.length!==3 || !['--stage','--run','--plan'].includes(mode)) throw Error('Choose a Vienna website operation');
  const now=new Date();
  const env=process.env;
  const work=mode==='--plan'?null:openCollectorState('vienna-websites',{now});
  const live=env.GITHUB_ACTIONS==='true' && env.GITHUB_REF==='refs/heads/main';
  if(mode==='--stage') {
    if(!live || env.GITHUB_WORKFLOW!=='Central Deal Dispatch' || env.COMMUNITY_ONLY_DISPATCH==='true')
      throw Error('Only the regular Central queue may stage Vienna candidates');
    const pending=stageIntake(read,now,work);
    // Runner-local overlay for the ordinary pending-file reader, never pushed.
    write(pendingPath,pending);
    console.log('Vienna pending for normal checks:',pending.deals.length);
    return;
  }
  if(mode==='--run' && !runnerAllowed(env)) throw Error('Daily runner required');
  preflight(read,now);
  const original=read(dailyPath);
  const recovery=work ? inspectDailyJournals(original,work,now) : null;
  const ledger=recovery?.ledger??original;
  if(recovery)console.log('Vienna private journal counts',JSON.stringify(recovery.counts));
  let claim;
  const intake=work&&prepareDailyIntake(work);
  const research=readResearchInputs(read);
  if(work){
    research.mediaPages=mediaPagePriorities(work.store,now);
    // Sources are authenticated by the ordinary preflight. Load separately
    // and release each one before moving on. Links cannot grant admission.
    for(const lane of ['meta-instagram','instagram-ai','firecrawl2','firecrawl5','apify-discovery','apify-import','social-tavily-index']){
      const state=loadDiscoveryState(lane);
      for(const key of linkedMerchantPages([state],now))research.mediaPages.add(key);
    }
  }
  const result=await runDiscovery({read,research,centreSources:centreSources(),
    daily:{ledger,city:true,preview:mode==='--plan',intake,checkpoint:data=>{
      publish(data,true);
      claim=data.reservation;
      const history=replaceDailyJournal(data,work.store,dailyCompletion(data),now);
      Object.assign(recovery.counts,history);
      if(history.historyLimited)console.warn('Vienna backup journal capacity reached. Existing holds are unchanged.');
    },interrupted:(reservation,cursor)=>joinedDailyRecovery(reservation,work.store.completion,cursor,new Date(),{
      save:(claim,journal,n)=>{
        saveInterruptedDaily(claim,journal,n);
        // Try the ordinary authenticated writer first. A concurrent change
        // must never be treated as a successful private publication.
        if(env.DISCOVERY_STATE_DURABLE==='1')publishDiscoveryCheckpoint('vienna-websites',{force:true});
      },
      publish,warn:message=>console.warn(message),
    }),
    start:(task,at)=>recordDailyStart(work.store.completion,task,at),
    record:(task,row,policies,count,observation)=>{
      recordDailyCompletion(work.store.completion,task,row,policies);
      registerDailyPage(work,task,row,observation);
      if(count%32===0) intake.checkpoint();
    }}});
  if(mode==='--run' && result!==original) {
    if(claim) {
      sealDailyCompletion(work.store.completion,claim,result.report.run.notStarted);
      result.report.completion={slot:result.lastSlot,recorded:Object.keys(work.store.completion.completed).length,
        digest:discoveryVersion(work.store.completion)};
      // Run after network work is sealed. Parsed text never enters the
      // website ledger, and failure leaves ordinary checks untouched.
      try {
        result.report.mediaInspection=reviewViennaMedia({...work.store,queue:work.evidenceRows()},{attach:true}).summary;
      } catch {
        result.report.mediaInspection={unavailable:true};
      }
      // A local save can still be throttled by the private publisher. Require
      // the sealed receipt on the durable writer before releasing any host.
      result.report.processing=work.checkpoint({},{force:true});
    }
    publish(result);
  }
  if(mode==='--run') {
    // Informational only, after the last write. A missing or changed snapshot
    // must not disrupt unrelated collection, receipts or source restrictions.
    try {
      const {historicalObservationCounts}=await import('./vienna-hold-review.mjs');
      const observed=[...work.evidenceRows(),...Object.values(work.store.decisions||{})];
      Object.assign(recovery.counts,historicalObservationCounts(original,observed,now));
      console.log('Vienna post-run journal counts',JSON.stringify(recovery.counts));
    } catch {console.warn('Vienna historical comparison unavailable.');}
  }
  console.log('Vienna daily summary',JSON.stringify(result.report));
  if(mode==='--run' && env.GITHUB_STEP_SUMMARY) {
    if(result.report.status==='completed' && result.report.districtWebsites)
      fs.appendFileSync(env.GITHUB_STEP_SUMMARY,districtSummary({day:result.report.day,...result.report.districtWebsites},true)+'\n');
    fs.appendFileSync(env.GITHUB_STEP_SUMMARY,'## Vienna daily websites\n\n    '+JSON.stringify(result.report)
      +'\n\nPrivate journal counts\n\n    '+JSON.stringify(recovery.counts)+'\n');
  }
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  main(process.argv[2]).catch(error=>{console.error(error.message);process.exitCode=1;});
}
