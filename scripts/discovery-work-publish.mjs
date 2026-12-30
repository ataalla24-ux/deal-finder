import fs from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {isDeepStrictEqual} from 'node:util';
import {isWorkflowPreflightSource} from './workflow-preflight-source.mjs';
import {isGeneratedInstagramRotation,isGeneratedViennaRotation} from './instagram-rotation-snapshot.mjs';
import {discoveryCandidateHash,discoveryDeliveryReceipt,discoveryDeliverySelection,discoveryPendingSources} from '../scraper/discovery-work-handoff.js';
import {loadDiscoveryState,readInstagramPublicationState,saveDiscoveryState,discoveryStateFiles,canonicalDiscoveryJSON,discoveryReceiptKey,listDiscoverySources} from '../scraper/discovery-work-state.js';

const ROOT=fileURLToPath(new URL('../',import.meta.url));
const busy=new Set();
const firecrawlSources=new Set(['firecrawl2','gastro2','food3','firecrawl4','firecrawl5']);
export function firecrawlRegistryChange(source,inputs,root,base,head) {
  if(!firecrawlSources.has(source)||inputs.length!==1||inputs[0]!=='reviews/vienna-coverage-registry.json')return false;
  try {
    // Lazy load so unrelated readers, including the weekly bridge, need no
    // merchant dependencies and cannot take this collector-specific path.
    return createRequire(import.meta.url)('./firecrawl-registry-snapshot.mjs').generatedRegistry({root,base,head});
  } catch { return false; }
}
const checkpointProgress=Symbol('checkpoint-progress');
const batchRemote=Symbol('batch-remote');
const centralBatch=Symbol('central-pages');
const json=canonicalDiscoveryJSON;
const terminal=r=>['slack-delivered','review-delivered'].includes(r?.stage);
export function discoverySourceChanged(names,root) {
  return names.split('\0').some(file=>{
    if(!file||!isWorkflowPreflightSource(file))return false;
    if(root&&file==='node_modules'&&fs.lstatSync(path.join(root,file)).isSymbolicLink())return false;
    return true;
  });
}
// These read-only tools are not loaded by collection, the encryption layer
// or the generated-file publisher. Do not waive local preflight or apply
// this to an entire directory: a new file, policy or runtime is protected.
const independentReports=new Set([
  'scripts/editorial-revisit.mjs','scripts/test-server-operations.mjs',
  'scripts/instagram-local-review.mjs','scripts/test-instagram-local-review.mjs',
  'scripts/merchant-shadow/README.md','scripts/merchant-shadow/report.py',
  'scripts/merchant-shadow/test_shadow.py','scripts/merchant-shadow/test_unbound.py',
  'scripts/merchant-shadow/store.py','scripts/merchant-shadow/vienna.py',
  'scripts/merchant-shadow/unbound-reference.json',
  'scripts/vienna-archive/claims.json','scripts/vienna-archive/test.mjs',
  'scripts/vienna-archive/compare.mjs','scripts/vienna-archive/prepare.py',
  '.github/workflows/vienna-archive-audit.yml','.github/workflows/merchant-shadow.yml',
]);
// The topic guide generator and its tests are run by the blog/website jobs.
// Neither the collectors nor commit-generated load these entry points.
// Keep shared rendering, policy, photo and publication utilities protected.
const guideScripts=new Set([
  'scripts/blog-archive-review.mjs','scripts/blog-vienna-guides.mjs',
  'scripts/generate-topic-guides.mjs','scripts/restaurant-guides.mjs',
  'scripts/test-blog-catchup.mjs','scripts/test-blog-weekend.mjs','scripts/test-vienna-seo-pages.mjs',
  'scripts/test-blog-backfill.mjs','scripts/test-blog-held-recheck.mjs','scripts/test-blog-november.mjs',
  'scripts/test-server-blog-publication.mjs','scripts/test-server-blog-revision.mjs',
]);
const districtGuides='scripts/blog-district-guides.mjs';
const seoPage='scripts/generate-seo-deals-page.mjs';
const seoTest='scripts/test-seo-deals-page.mjs';
const ownerPhotos='reviews/owner-photo-replacements.json';
// Standalone app notification code is not an input to Graph. Scope this
// exception to the two upstream jobs, never to Central or to entire workers.
const notificationFiles=new Set([
  'merchant-worker/test/daily-push-runtime.test.js',
  'referrals-worker/src/daily-push-policy.js','referrals-worker/src/daily-push.js',
  'referrals-worker/src/deal-tip-time.js','referrals-worker/src/silvester-2026.js',
  'referrals-worker/test/deal-tip-time.test.js',
]);
const dailyReview=/^reviews\/(20\d\d-\d\d-\d\d)-daily-blog\.json$/;
const separatePublication=file=>notificationFiles.has(file)||dailyReview.test(file);
export const isolatedInstagramInputs=changes=>[...changes].filter(file=>
  [seoPage,seoTest,ownerPhotos].includes(file)||separatePublication(file));
function scriptBlob(check,id) {
  const blob=check('cat-file','blob',id);
  return blob.status===0 && !/[\0\r\u2028\u2029\ufffd]/.test(blob.stdout) ? blob.stdout : null;
}
// Only new, dated editorial notes. Older review files can be bindings for
// provider evidence. Refuse edits, other schemas and malformed references.
function dailyReviewAddition(check,file,id) {
  try {
    const day=dailyReview.exec(file)[1];
    if(day<'2026-12-30' || new Date(day).toISOString().slice(0,10)!==day) return false;
    const text=scriptBlob(check,id);
    if(!text || Buffer.byteLength(text)>131072) return false;
    const value=JSON.parse(text);
    return value.date===day && Object.keys(value).length===2
      && Array.isArray(value.updates) && value.updates.length>0 && value.updates.length<=64
      && value.updates.every(row=>Object.keys(row).length===4
        && typeof row.slug==='string' && /^[a-z0-9-]{1,128}$/.test(row.slug)
        && typeof row.change==='string' && row.change.trim().length>0
        && typeof row.checkedAt==='string' && row.checkedAt.startsWith(day+'T') && Number.isFinite(Date.parse(row.checkedAt))
        && Array.isArray(row.sourceUrls) && row.sourceUrls.length>0 && row.sourceUrls.length<=64
        && row.sourceUrls.every(url=>typeof url==='string' && new URL(url).protocol==='https:'));
  } catch {return false;}
}
// Only the upstream Instagram jobs can defer the optional SEO rebuild. The
// generator is compared as data, never imported. Strip only complete card
// overrides made of equality/description checks and literal presentation
// fields. Code before/after cardDetails and all other logic must be identical.
function seoCardCopyOnly(check,before,after) {
  function snapshot(id) {
    const text=scriptBlob(check,id);
    if(!text) return null;
    const signature='\nfunction cardDetails(deal, article) {\n';
    const start=text.indexOf(signature)+signature.length, end=text.indexOf('\n}\n',start);
    if(start<signature.length || end<=start || end-start>16384) return null;
    const body=text.slice(start,end+1).replace(/^  if \([\s\S]*?^  \}\n/gm,block=>{
      // NUL cannot occur in a source blob. Use it as the sole literal marker
      // so unquoted identifiers, escapes and interpolated values fail closed.
      const plain=block.replace(/'[^'\\\n]*'|"[^"\\\n]*"/g,'\0').replace(/\s+/g,' ').trim();
      const parts=/^if \(([^{};]+)\) \{ return \{ ([^{};]+) \}; \}$/.exec(plain);
      if(!parts) return block;
      const condition=term=>/^(?:article|deal\.(?:id|sourceUrl|brand|title|expiryDay)) === \0$/.test(term)
        || /^deal\.description\??\.includes\(\0\)$/.test(term)
        || /^\[\0(?:, \0)*\]\.every\(part => deal\.description\??\.includes\(part\)\)$/.test(term);
      const fields=parts[2].replace(/districts: \[\0(?:, \0)*\]/g,'districts: \0');
      if(!parts[1].split(' && ').every(condition)
          || !fields.split(', ').every(field=>/^(?:displayTitle|displayLocation|description|caveat|brand|districts): \0$/.test(field))) return block;
      return '';
    });
    return text.slice(0,start)+body+text.slice(end+1);
  }
  const original=snapshot(before);
  return original!==null && original===snapshot(after);
}
// An overdue integrity sweep can regenerate the SEO page in the final Meta
// commit. That page and the visual catalogue import the district module, but
// use only its links, district identity, short labels and photos. Compare the
// complete blobs except for literal article copy. Never evaluate remote JS.
function districtCopyOnly(check,before,after) {
  function snapshot(id) {
    const text=scriptBlob(check,id);
    if(!text) return null;
    const start=text.indexOf('\nexport const newDistrictGuides = [\n');
    const end=text.indexOf('\n].map(guide =>',start);
    if(start<0 || end<=start) return null;
    const body=text.slice(start,end)
      .replace(/^    (intro|focus): '[^'\\\n]*',$/gm, "    $1: '',")
      .replace(/^    modified: '\d{4}-\d\d-\d\d', modifiedLabel: '\d{1,2}\. [\p{L}]+ \d{4}',/gmu, "    modified: '', modifiedLabel: '',")
      .replace(/^    extraSections: \[\n(?:      \['[a-z0-9-]+', '[^'\\\n]+', `[^`$\\\n]+`\],\n){1,8}    \],\n(?=    free: \[\n)/gm,'');
    return text.slice(0,start)+body+text.slice(end);
  }
  const original=snapshot(before);
  return original!==null && original===snapshot(after);
}
// A photo correction on the live feed is independent of Instagram intake.
// Replay each append at its own parent, never against an unrelated later
// copy of the feed. Only the tested local validator runs. A successful check
// permits private intake and isolated Meta outputs, never a photo publication.
function ownerPhotoAppends(check,readBytes,base,head) {
  let scratch;
  try {
    const git=(...args)=>{
      const result=check(...args);
      if(result.status!==0) throw Error('unavailable owner decision history');
      return result.stdout;
    };
    const range=base+'..'+head;
    if(git('rev-list','--merges','--max-count=1',range)) return false;
    const commits=git('log','--reverse','--format=%H',range,'--',ownerPhotos).trim().split('\n');
    if(commits.length>16 || !commits.every(id=>/^[a-f0-9]{40}$/.test(id))) return false;
    const blob=(ref,file)=>{
      const row=git('ls-tree','-z',ref,'--',file);
      const match=/^100644 blob ([a-f0-9]{40})\t/.exec(row);
      if(!match || row!==match[0]+file+'\0') throw Error('invalid owner decision input');
      return match[1];
    };
    const read=(ref,file)=>git('cat-file','blob',blob(ref,file));
    const manifest=ref=>{
      const raw=read(ref,ownerPhotos), value=JSON.parse(raw);
      if(Buffer.byteLength(raw)>1_000_000 || value.version!==1 || !Array.isArray(value.decisions) || value.decisions.length>1000
          || raw!==JSON.stringify({version:1,decisions:value.decisions},null,2)+'\n') throw Error('invalid owner decision list');
      return value.decisions;
    };
    const feed=ref=>JSON.parse(read(ref,'docs/deals.json')).deals;
    const deal=(rows,id)=>{
      const matches=rows.filter(row=>row?.id===id);
      if(matches.length!==1) throw Error('ambiguous owner decision');
      return matches[0];
    };
    const {approvedDealPhotoURL,photoDigest,inspectOriginalJPEG}=createRequire(import.meta.url)('./deal-photo-contract.mjs');
    const {readBoundPhotoSnapshot,validatePhotoPermission}=createRequire(import.meta.url)('./original-deal-photo.mjs');
    const {ownerPhotoReplacementDecision,createOwnerPhotoReplacementDecision}=createRequire(import.meta.url)('./owner-photo-replacements.mjs');
    scratch=fs.mkdtempSync(path.join(os.tmpdir(),'meta-owner-reviews-'));
    fs.mkdirSync(path.join(scratch,'reviews/deal-photos'),{recursive:true});
    fs.mkdirSync(path.join(scratch,'docs/assets/approved-deal-photos'),{recursive:true});
    let prior=manifest(base);
    const originalCount=prior.length;
    const latest=new Map();
    const binding=row=>JSON.stringify([row.photoUrl,row.approvedDealImage]);
    for(const commit of commits) {
      const next=manifest(commit);
      if(next.length<=prior.length || next.length-originalCount>16
          || JSON.stringify(next.slice(0,prior.length))!==JSON.stringify(prior)) return false;
      const before=feed(commit+'^'), after=feed(commit);
      fs.writeFileSync(path.join(scratch,ownerPhotos),JSON.stringify({version:1,decisions:next}));
      for(const row of next.slice(prior.length)) {
        const from=deal(before,row.dealId), to=deal(after,row.dealId);
        if(latest.has(row.dealId) && latest.get(row.dealId)!==binding(from)) return false;
        for(const [record,ref] of [[from,commit+'^'],[to,commit]]) {
          if(!approvedDealPhotoURL(record.photoUrl,row.dealId)) return false;
          const name=path.basename(new URL(record.photoUrl).pathname);
          const review='reviews/deal-photos/'+name+'.json';
          const image='docs/assets/approved-deal-photos/'+name;
          // Neither an old review nor its referenced asset may have been
          // swapped after validation, including in an intervening feed edit.
          const proof=blob(ref,review), asset=blob(ref,image);
          if(proof!==blob(head,review) || asset!==blob(head,image)) return false;
          const bytes=readBytes(asset), receipt=readBytes(proof);
          if(bytes.status!==0 || receipt.status!==0 || receipt.stdout.length>100_000
            || photoDigest(bytes.stdout)!==record.photoUrl.slice(-68,-4)) return false;
          inspectOriginalJPEG(bytes.stdout);
          validatePhotoPermission(JSON.parse(receipt.stdout));
          fs.writeFileSync(path.join(scratch,review),receipt.stdout);
          fs.writeFileSync(path.join(scratch,image),bytes.stdout);
        }
        const valid=ownerPhotoReplacementDecision(from,to,{root:scratch});
        if(!valid || valid.decisionSha256!==row.decisionSha256) return false;
        const rebuilt=createOwnerPhotoReplacementDecision({...row,before:from,after:to,root:scratch});
        if(JSON.stringify(rebuilt)!==JSON.stringify(row)) return false;
        const {review}=readBoundPhotoSnapshot(to,{root:scratch});
        if((review.kind || 'merchant-photo')!==to.approvedDealImage.kind) return false;
        latest.set(row.dealId,binding(to));
      }
      prior=next;
    }
    const final=feed(head);
    return [...latest].every(([id,lock])=>{
      const current=deal(final,id);
      return binding(current)===lock && !!readBoundPhotoSnapshot(current,{root:scratch});
    });
  } catch {return false;}
  finally {if(scratch)fs.rmSync(scratch,{recursive:true,force:true});}
}
function independentRemoteInputs(inputs,root,base,head,metaProducer) {
  if(!inputs.length || ![base,head].every(ref=>/^[0-9a-f]{40}$/.test(ref))) return false;
  // Central executes slack-notify. Only the two upstream Instagram jobs
  // can finish across edits to that renderer or the public submission UI.
  const upstream=metaProducer && process.env.GITHUB_ACTIONS==='true'
    && process.env.GITHUB_REPOSITORY==='ataalla24-ux/deal-finder'
    && process.env.GITHUB_REF==='refs/heads/main'
    && ['Meta Instagram Deal Discovery','Instagram Media Review'].includes(process.env.GITHUB_WORKFLOW);
  const photoOnly=upstream && inputs.length===1 && inputs[0]===ownerPhotos;
  if(!photoOnly && !inputs.every(file=>independentReports.has(file) || guideScripts.has(file) || file===districtGuides ||
    (upstream && (separatePublication(file) || [seoPage,seoTest,'scraper/slack-notify.js','scripts/test-automatic-photo-entrypoint.mjs',
      'docs/deal-melden.js','scripts/test-business-draft.mjs'].includes(file))))) return false;
  const options={cwd:root,timeout:15000,maxBuffer:4*1024*1024,
    env:{...process.env,GIT_NO_REPLACE_OBJECTS:'1',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'}};
  const check=(...args)=>spawnSync('git',args,{...options,encoding:'utf8'});
  if(check('merge-base','--is-ancestor',base,head).status!==0) return false;
  if(photoOnly) return ownerPhotoAppends(check,id=>spawnSync('git',['cat-file','blob',id],options),base,head);
  const diff=check('diff','--raw','--no-abbrev','--no-renames','-z',base,head,'--',...inputs);
  if(diff.status!==0) return false;
  const rows=diff.stdout.split('\0'),pending=new Set(inputs);
  if(rows.pop()!=='' || rows.length!==2*pending.size) return false;
  for(let i=0;i<rows.length;i+=2) {
    const file=rows[i+1];
    const match=/^:(?:100644|000000) (?:100644|000000) ([0-9a-f]{40}) ([0-9a-f]{40}) ([AMD])$/.exec(rows[i]);
    if(!match || !pending.delete(file)) return false;
    if(notificationFiles.has(file) && match[3]==='D') return false;
    if(dailyReview.test(file) && (match[3]!=='A' || !dailyReviewAddition(check,file,match[2]))) return false;
    if((guideScripts.has(file) || file===seoTest) && match[3]==='D') return false;
    if(file===seoPage && (match[3]!=='M' || !seoCardCopyOnly(check,match[1],match[2]))) return false;
    if(file===districtGuides && (match[3]!=='M' || !districtCopyOnly(check,match[1],match[2]))) return false;
  }
  return pending.size===0;
}
export function instagramRemoteSourceChanged(files,root,base,head) {
  const names=[...files], inputs=names.filter(file=>file && isWorkflowPreflightSource(file));
  if(inputs.includes(ownerPhotos) && names.some(file=>[
    'docs/deal-moderation.json','docs/instagram-watchlist.json','docs/deals-pending-meta-instagram.json',
    'docs/meta-instagram-scan-state.json','docs/meta-instagram-state.json','docs/meta-instagram-report.json',
    'docs/meta-instagram-auth-health.json','docs/meta-instagram-alert-state.json','source-state/instagram-media-report.json',
  ].includes(file))) return true;
  if(!inputs.length || independentRemoteInputs(inputs,root,base,head,true)) return false;
  // Only saved-media review is independent of venue discovery. Never let
  // a collector selecting accounts or a central sender take this path.
  if(inputs.length===1 && inputs[0]==='reviews/vienna-coverage-registry.json'
      && process.env.GITHUB_ACTIONS==='true' && process.env.GITHUB_REF==='refs/heads/main'
      && process.env.GITHUB_REPOSITORY==='ataalla24-ux/deal-finder'
      && process.env.GITHUB_WORKFLOW==='Instagram Media Review' && process.env.GITHUB_JOB==='review') {
    try {
      return !createRequire(import.meta.url)('./firecrawl-registry-snapshot.mjs')
        .generatedRegistry({root,base,head,mediaReview:true});
    } catch {return true;}
  }
  return inputs.length!==1 || inputs[0]!=='reviews/feed-rotation.json'
    || !isGeneratedInstagramRotation({root,base,head});
}
function withoutAcks(p) {
  if(!p) return null;
  const {receipts,...rest}=p;
  return rest;
}
function addAcks(payload,receipts) {
  if(!payload) throw Error('missing-discovery-payload');
  const merged={};
  for(const [key,row] of [...Object.entries(payload.receipts||{}),...Object.entries(receipts||{})]) {
    if(!row || discoveryReceiptKey(row.key,row.version)!==key) throw Error('invalid-discovery-receipt');
    if(terminal(row)&&!discoveryDeliveryReceipt(key,row)) throw Error('invalid-discovery-delivery-receipt');
    if(merged[key]?.candidateHash && row.candidateHash && merged[key].candidateHash!==row.candidateHash)
      throw Error('conflicting-discovery-receipt');
    if(!merged[key] || (!terminal(merged[key]) && terminal(row))) merged[key]=row;
  }
  const consumed=new Set();
  const consume=token=>{
    if(payload.source!=='meta-instagram')return;
    if(consumed.has(token))throw Error('conflicting-discovery-candidate');
    consumed.add(token);
  };
  const retain=r=>{
    const token=discoveryReceiptKey(r.key,r.version);
    const receipt=merged[token];
    if(!terminal(receipt)) return true;
    const hash=r.deal?discoveryCandidateHash(r.deal):r.parkedCandidateHash;
    if(receipt.candidateHash!==hash) throw Error('conflicting-discovery-candidate');
    consume(token);
    return false;
  };
  const revisions=[];
  const result={...payload,receipts:merged,outbox:(payload.outbox||[]).filter(row=>{
    const token=discoveryReceiptKey(row.key,row.version);
    const delivery=merged[token];
    // A concurrent delivery of the previous draft only acknowledges that
    // draft. Keep its replacement open. All unbound conflicts still fail.
    if(payload.source==='meta-instagram' && row.status==='candidate' && row.deal && row.observation?.item
        && !terminal(payload.receipts?.[token]) && discoveryDeliveryReceipt(token,delivery)
        && row.previousHash===delivery.candidateHash && discoveryCandidateHash(row.deal)!==row.previousHash) {
      if(!Array.isArray(payload.queue) || payload.queue.some(q=>discoveryReceiptKey(q.key,q.version)===token))
        throw Error('conflicting-discovery-candidate');
      consume(token);
      const {previousHash,observation,deal,...record}=row;
      revisions.push({...observation,...record,status:'open',reason:'candidate-handoff-pending',
        revisedCandidate:{deal,candidateHash:discoveryCandidateHash(deal),at:row.at}});
      return false;
    }
    return retain(row);
  })};
  // An old version can have been quarantined while Central delivered it.
  // Unresolved raw observations remain open unless the exact card is known.
  if(payload.queue) result.queue=payload.queue.filter(r=>!(r.parkedCandidateHash||(r.reason==='version-changed'&&r.deal))||retain(r));
  if(revisions.length) {
    result.queue.push(...revisions);
    if(payload.counts) result.counts={...payload.counts,pending:result.queue.length,awaitingDelivery:result.outbox.length};
  }
  // The filters above only remove rows. With no revisions, no removals and
  // the exact same receipt objects, the authenticated Meta state is unchanged.
  if(payload.source==='meta-instagram' && !revisions.length && result.queue?.length===payload.queue?.length
    && result.outbox.length===payload.outbox?.length && payload.receipts && !Array.isArray(payload.receipts)
    && Object.keys(payload.receipts).length===Object.keys(merged).length
    && Object.keys(merged).every(key=>merged[key]===payload.receipts[key])) return payload;
  return result;
}
// A producer may start *after* Central acknowledged an entry but work from
// an earlier checkout. The receipt correctly predates the new run. Close
// only exact drafts removed during this merge, not a revised draft moved
// back to the queue. Never repair unexplained differences from lengths.
function publishWithAcks(payload,receipts) {
  const result=addAcks(payload,receipts);
  if(payload.source!=='meta-instagram' || result===payload || !payload.counts
      || !Array.isArray(payload.queue) || !Array.isArray(payload.outbox)) return result;
  const c=payload.counts, merged=c.merged===undefined?0:c.merged;
  const dropped=payload.queue.length+payload.outbox.length-result.queue.length-result.outbox.length;
  if(dropped<=0 || c.pending!==payload.queue.length || c.awaitingDelivery!==payload.outbox.length
      || ![c.opening,c.added,c.received,c.repeated,c.closed,merged].every(n=>Number.isSafeInteger(n)&&n>=0)
      || !Number.isSafeInteger(c.opening+c.added)
      || c.opening+c.added!==c.pending+c.awaitingDelivery+c.closed+merged) return result;
  result.counts={...c,closed:c.closed+dropped,pending:result.queue.length,awaitingDelivery:result.outbox.length};
  return result;
}
export function mergeDiscoveryPublication(base,remote,local) {
  if(base&&!remote) throw Error('missing-remote-discovery-checkpoint');
  // The authenticated Graph snapshots are plain JSON. Compare them in memory
  // instead of sorting and serializing the whole archive on every push retry.
  const instagram=base?.source==='meta-instagram' && remote?.source===base.source && local?.source===base.source;
  const equal=instagram?isDeepStrictEqual:(a,b)=>json(a)===json(b);
  if(remote===base||equal(remote,base)) return publishWithAcks(local,remote?.receipts);
  if(local===base||equal(local,base)) return publishWithAcks(remote,local?.receipts);
  // Only the producer owns working state. Central can acknowledge a delivered
  // exact version; it cannot overwrite a concurrently advanced collector.
  const compare=(a,b)=>{
    // The first merge can close drafts and balance the producer counters.
    // If main moves again, that exact staged ACK is still a delivery, not
    // a second collector. Replay it on its parent and compare EVERY field.
    // Never ignore counts or infer a receipt from a shorter queue.
    if(instagram && !equal(a.counts,b.counts)) {
      // The exact draft can already be parked in the queue by the media
      // worker. A receipt can consume it there, but not a raw observation.
      if(!b.counts || !a.receipts || !(a.outbox?.length<b.outbox?.length || a.queue?.length<b.queue?.length)) return false;
      return equal(publishWithAcks(b,a.receipts),a);
    }
    const aReceipts={...(a?.receipts||{}),...(b?.receipts||{})};
    return equal(withoutAcks(a?addAcks(a,aReceipts):null),withoutAcks(b?addAcks(b,aReceipts):null));
  };
  if(compare(remote,base)) return publishWithAcks(local,remote?.receipts);
  if(compare(local,base)) return publishWithAcks(remote,local?.receipts);
  throw Error('concurrent-discovery-producer-change');
}

// Only the regular Central CLI batch may finish an exact delivery here.
// Never load a remote script or consume a newly generated registry.
function centralDeliveryContext(inputs,checkout,remote,git) {
  const pages='.github/workflows/pages-publication.yml', script='scripts/prepare-pages-publication.mjs';
  const registry='reviews/vienna-coverage-registry.json', report='docs/vienna-coverage-report.json';
  const directory=inputs.length===1 && inputs[0]===registry;
  const e=process.env, repo='ataalla24-ux/deal-finder';
  if((!directory && (inputs.length!==2 || !inputs.includes(pages) || !inputs.includes(script)))
    || e.GITHUB_ACTIONS!=='true' || e.GITHUB_REPOSITORY!==repo || e.GITHUB_REF!=='refs/heads/main'
    || e.GITHUB_WORKFLOW!=='Central Deal Dispatch' || e.GITHUB_JOB!=='dispatch-deals'
    || e.GITHUB_WORKFLOW_REF!==repo+'/.github/workflows/daily-digest.yml@refs/heads/main'
    || e.COMMUNITY_ONLY_DISPATCH!=='false' || e.GITHUB_EVENT_NAME!=='workflow_run'
    || !/^[1-9]\d*$/.test(e.GITHUB_RUN_ID) || !/^[1-9]\d*$/.test(e.GITHUB_RUN_ATTEMPT)
    || !/^[a-f0-9]{40}$/.test(e.GITHUB_SHA)) return false;
  try {
    const event=JSON.parse(fs.readFileSync(e.GITHUB_EVENT_PATH)), run=event.workflow_run;
    const {name,path:file,workflow_id:id}=run;
    if(event.repository.full_name!==repo || run.head_repository.full_name!==repo || run.head_branch!=='main'
      || run.conclusion!=='success' || event.action!=='completed' || !Number.isSafeInteger(id) || id<1
      || !Number.isSafeInteger(run.id) || run.id<1 || !/^[a-f0-9]{40}$/.test(run.head_sha)
      || !/^[A-Za-z0-9][A-Za-z0-9 +()._-]{0,99}$/.test(name)
      || !/^\.github\/workflows\/[a-z0-9-]+\.yml$/.test(file)) return false;
    const read=args=>git(args,{env:{GIT_NO_REPLACE_OBJECTS:'1',GIT_NO_LAZY_FETCH:'1'},maxBuffer:512*1024});
    read(['merge-base','--is-ancestor',checkout,remote]);
    const blob=(ref,f)=>{
      const line=read(['ls-tree','-z',ref,'--',f]), match=/^100644 blob ([a-f0-9]{40})\t/.exec(line);
      if(!match || line!==match[0]+f+'\0') throw Error('invalid-registration');
      const raw=read(['cat-file','blob',match[1]]);
      if(/[\0\r\u2028\u2029\ufffd]/.test(raw)) throw Error('invalid-registration');
      return raw;
    };
    const workflow=blob(checkout,file);
    if(workflow!==blob(remote,file) || !['name: '+name,'name: "'+name+'"',"name: '"+name+"'"]
      .includes(workflow.match(/^name: .*$/gm)?.join('\n'))) return false;
    if(directory) {
      // Central never reads this directory for an ACK. A merchant refresh
      // can coincide with a shallow checkout that lacks its earlier inputs.
      // Permit only a no-op or the independent Slack proof checked below.
      const range=checkout+'..'+remote;
      const commit=read(['log','--format=%H',range,'--',registry]).trim();
      if(!/^[a-f0-9]{40}$/.test(commit) || read(['rev-list','--merges','--max-count=1',range])
        || read(['show','-s','--format=%s',commit]).trim()!=='Refresh Vienna merchant discovery'
        || read(['diff','--name-only',checkout,remote,'--','docs/instagram-watchlist.json','docs/deal-moderation.json']))return false;
      for(const path of [registry,report]) {
        const entry=read(['ls-tree','-z',commit,'--',path]);
        if(!/^100644 blob [a-f0-9]{40}\t/.test(entry) || !entry.endsWith('\t'+path+'\0')
          || !read(['diff','--name-only',commit+'^',commit,'--',path])
          || read(['diff','--name-only',commit,remote,'--',path]))return false;
      }
      return run;
    }
    const insertion=(f,start,end,added)=>{
      const before=blob(checkout,f), after=blob(remote,f), index=before.indexOf(start);
      const begin=index+start.length, stop=before.indexOf(end,begin), at=after.indexOf(added);
      if(index<0 || before.lastIndexOf(start)!==index || at<begin || at>stop || before[at-1]!=='\n'
          || after.slice(0,at)+after.slice(at+added.length)!==before) throw Error('invalid-registration');
      return {lines:before.slice(begin,stop).trimEnd().split('\n'),
        row:before.slice(begin,at).split('\n').length};
    };
    const yaml=insertion(pages,'  workflow_run:\n    workflows:\n','    branches: [main]\n',"      - '"+name+"'\n");
    const writers=insertion(script,'export const PAGES_WRITER_IDENTITIES = [\n','];\n',
      '  {"name": "'+name+'", "path": "'+file+'", "workflowId": '+id+'},\n');
    if(yaml.row!==writers.row || yaml.lines.length!==writers.lines.length) return false;
    for(const [i,line] of writers.lines.entries()) {
      const writer=JSON.parse(line.slice(0,-1));
      if(!line.endsWith(',') || yaml.lines[i]!=="      - '"+writer.name+"'" || writer.name===name
        || writer.path===file || writer.workflowId===id) return false;
    }
    return run;
  } catch {return false;}
}

// A terminal-looking record by itself is not evidence of delivery. Replay
// the exact outbox removals against both authenticated snapshots and bind
// each receipt to the selected deal and this dispatch's new Slack evidence.
function centralDeliveryMerge({prior,local,latest,source,checkout,remote,root,git,run}) {
  const check=value=>{if(!value)throw Error('invalid-discovery-delivery-receipt');};
  const one=rows=>{check(rows.length===1);return rows[0];};
  const read=file=>{
    const name=path.join(root,'docs',file+'.json'), stat=fs.lstatSync(name);
    check(fs.lstatSync(path.dirname(name)).isDirectory() && stat.isFile() && stat.size<=32*1024*1024);
    return JSON.parse(fs.readFileSync(name));
  };
  const e=process.env, report=read('deal-validity-report'), proof=report.runProvenance;
  check(proof?.repository===e.GITHUB_REPOSITORY && proof.checkoutSha===checkout && proof.headSha===e.GITHUB_SHA
    && proof.runId===e.GITHUB_RUN_ID && proof.runAttempt===e.GITHUB_RUN_ATTEMPT && proof.event==='workflow_run'
    && proof.triggeringRun?.runId===String(run.id) && proof.triggeringRun.name===run.name
    && proof.triggeringRun.headSha===run.head_sha && prior?.source===source && latest?.source===source);
  const suffix=discoveryPendingSources[source];
  check(Object.hasOwn(discoveryPendingSources,source) && suffix);
  const selection=[suffix].flat().map(s=>'docs/deals-pending-'+s+'.json');
  const outputs=['docs/deals-pending-all.json','docs/deal-review-feedback.json','docs/deal-validity-report.json'];
  check(!git(['diff','--no-renames','--name-only',checkout,remote,'--',...selection,...outputs])
    && !git(['diff','--no-renames','--name-only',checkout,'--',...selection])
    && !git(['ls-files','--others','--',...selection]));
  const cards=read('deals-pending-all').deals, events=read('deal-review-feedback').events;
  const old=outputs.slice(0,2).map(file=>JSON.parse(git(['cat-file','blob',checkout+':'+file])));
  const used=new Set([...old[0].deals,...old[1].events].map(row=>row.slackTs));
  const key=row=>discoveryReceiptKey(row.key,row.version);
  const acks={};
  for(const [token,r] of Object.entries(local.receipts||{})) {
    if(Object.hasOwn(prior.receipts,token))continue;
    check(discoveryDeliveryReceipt(token,r) && !used.has(r.slackTs));
    const draft=one(prior.outbox.filter(row=>key(row)===token)), deal=draft.deal;
    check(!Object.hasOwn(latest.receipts,token) && json(one(latest.outbox.filter(row=>key(row)===token)))===json(draft)
      && !latest.queue.some(row=>key(row)===token) && /^[a-f0-9]{64}$/.test(draft.version)
      && discoveryDeliverySelection(source,{outbox:[draft]},{root}).selected===1);
    const {stage,slackTs,at}=r, {firstSeenAt,parent}=draft;
    check(json(r)===json({key:draft.key,version:draft.version,firstSeenAt,stage,slackTs,at,
      candidateHash:discoveryCandidateHash(deal),...(parent&&{parent})})
      && Date.parse(firstSeenAt)<=Date.parse(at) && new Date(at).toISOString()===at
      && Math.abs(Date.parse(at)-Number(slackTs)*1000)<=300000);
    const card=one(cards.filter(row=>row.slackTs===slackTs)), event=one(events.filter(row=>row.slackTs===slackTs));
    const same=row=>row.url===deal.url && row.title===deal.title && row.brand===deal.brand;
    // The posted card has additional lifecycle and image fields. Compare
    // its original offer fields, allowing the validation checklist to close.
    const echoed=Object.fromEntries(Object.keys(deal).map(k=>[k,k==='missingFields'?deal[k]:card[k]]));
    check(discoveryCandidateHash(echoed)===r.candidateHash && (!card.pendingDealImage
      || (card.pendingDealImage.slackMessageTs===slackTs && card.pendingDealImage.sentAt===at)));
    for(const field of ['price','originalPrice','discount','discountPercent','conditions','minimumOrder',
      'membershipRequired','terms','minimumSpend','minOrderValue','couponCode','promoCode','code','eligibility'])
      check(json(card[field])===json(deal[field]));
    const sent=new Date(Math.floor(Date.parse(at)/1000)*1000).toISOString();
    check(card.id===deal.id && event.dealId===deal.id && same(card) && same(event)
      && /^\d{10}\.\d{6}$/.test(card.slackThreadTs) && event.slackThreadTs===card.slackThreadTs
      && card.pipelineLifecycle?.stage==='slack-sent' && card.pipelineLifecycle.slackSentAt===sent && event.slackSentAt===sent);
    const marker=card.firecrawlReviewQueuedAt || card.socialFoodReviewQueuedAt;
    if(stage==='review-delivered') check(marker===at);
    else {
      const passed=one(report.allowed.filter(row=>row.id===deal.id));
      check(!marker && same(passed) && passed.reasons?.length===0);
    }
    used.add(slackTs);
    acks[token]=r;
  }
  check(Object.keys(acks).length>0);
  const apply=state=>({...state,receipts:{...state.receipts,...acks},outbox:state.outbox.filter(row=>!Object.hasOwn(acks,key(row)))});
  check(json(apply(prior))===json(local));
  const merged=publishWithAcks(latest,acks);
  check(json(merged)===json({...apply(latest),...(merged.counts&&{counts:merged.counts})}));
  return merged;
}
// Central may have checked out an older tree than the website collector.
// The merge can then retain pages authenticated only in stateAt's temporary
// remote tree. Bring across just these detached originals before saving.
// Never replace a local file, import arbitrary remote shards or copy a
// manifest. saveDiscoveryState authenticates the old and merged states
// (including every page) again before switching the local manifest.
function adoptViennaOriginals(root,remoteRoot,local,latest,merged) {
  const pages=state=>new Set((state?.queue||[]).map(r=>r?.item?.content?.page).filter(Boolean));
  const owned=pages(local),available=pages(latest);
  for(const id of pages(merged)) {
    if(owned.has(id)) continue;
    if(typeof id!=='string'||!/^[a-f0-9]{64}$/.test(id)||!available.has(id))
      throw Error('invalid-discovery-state');
    const file=path.join('source-state','discovery-work','vienna-websites',id+'.json');
    try {fs.copyFileSync(path.join(remoteRoot,file),path.join(root,file),fs.constants.COPYFILE_EXCL);}
    catch(error) {
      if(error.code!=='EEXIST') throw Error('discovery-vienna-page-import-failed');
    }
  }
}

// A rejected non-fast-forward is an unambiguous refusal. A timeout, server
// error, hook or access failure is not. Never retry a model call here.
const raced=Symbol('discovery-main-race');
const pushFailure=Symbol('instagram-checkpoint-push');
function classifyPushFailure(result) {
  if(result.error || result.signal || ![1,128].includes(result.status)) return 'failed';
  const text=String(result.stderr||'');
  if (/retry-after|rate limit|HTTP 429|error: 429/i.test(text)) return 'rate-limit';
  if (/authentication failed|permission denied|HTTP 40[13]|error: 40[13]/i.test(text)) return 'access';
  if (/^!\t/m.test(result.stdout||'') || /remote rejected|hook declined|protected branch/i.test(text)) return 'failed';
  if (/^error: RPC failed; HTTP (502|504)\b/m.test(text)
    || /^error: RPC failed; curl (?:52|55|56)\b/m.test(text)) return 'transport';
  return 'failed';
}
// Git can reject while advertising refs or later, after it has accepted
// the pack but lost the atomic ref update. Only explicit refusals for this
// branch qualify. Both callers then verify that main really advanced.
export function rejectedInstagramMainUpdate(result) {
  if(result.error || result.status!==1) return false;
  const reason=/^!\t[^\t\n]+:refs\/heads\/main\t([^\n]+)$/m.exec(result.stdout||'')?.[1];
  if(!reason) return false;
  if(/^\[rejected\] \((?:fetch first|non-fast-forward)\)$/.test(reason)) return true;
  return /^\[remote rejected\] \((?:incorrect old value provided|failed to update ref|cannot lock ref 'refs\/heads\/main': is at [a-f0-9]{40} but expected [a-f0-9]{40})\)$/.test(reason);
}
const gitOperations=new Set(['fetch','push','ls-files','diff','rev-parse','merge-base','ls-tree',
  'cat-file','read-tree','update-index','hash-object','write-tree','commit-tree']);
const safeFailures=new Set([
  'changed-discovery-source','uncommitted-discovery-source','discovery-main-race',
  'concurrent-discovery-producer-change','conflicting-discovery-candidate',
  'conflicting-discovery-receipt','invalid-discovery-receipt','invalid-discovery-delivery-receipt',
  'invalid-discovery-state','invalid-discovery-state-blob','missing-remote-discovery-checkpoint',
  'invalid-discovery-state-path','missing-discovery-manifest','invalid-discovery-local-receipt',
  'discovery-vienna-page-import-failed',
  'discovery-git-operation-failed','discovery-state-capacity','discovery-state-key-required',
  'discovery-git-push-rate-limit','discovery-git-push-access','discovery-git-push-transport',
  ...[...gitOperations].map(name=>'discovery-git-'+name+'-failed'),
]);
export function discoveryFailureCode(error) {
  return safeFailures.has(error?.message) ? error.message : 'discovery-checkpoint-failed';
}
// A failed fetch has not submitted a deal, an API call or a write. Retry
// one explicit gateway/transport failure only, retaining the exact refspec.
export function retryableDiscoveryRead(args,r) {
  return args.length===4&&args[0]==='fetch'&&args[1]==='--no-tags'
    &&args[2]==='origin'&&args[3]==='refs/heads/main:refs/remotes/origin/main'
    &&classifyPushFailure(r)==='transport';
}
export function publishDiscoveryCheckpoint(source,options={}) {
  let rejected;
  for (let attempt=0; ; attempt++) {
    try {return publishOnce(source,options,rejected,attempt===0);}
    catch(error) {
      if (!error?.[raced] || attempt>=2) throw error;
      rejected=error[raced];
    }
  }
}
function publishOnce(source,options,rejected,firstAttempt) {
  if(typeof source!=='string'||!/^[a-z][a-z0-9-]{0,63}$/.test(source)) throw Error('invalid-discovery-source');
  const progress=options[checkpointProgress]||{};
  progress.phase='local-receipt';
  const root=options.root||ROOT,now=(options.clock||Date.now)();
  if(process.env.DISCOVERY_STATE_DURABLE!=='1' && !options.allowPublish) return {published:false,reason:'local-only'};
  if(busy.has(source)) throw Error('discovery-publication-reentered');
  const stateDir=path.join(root,'.discovery-work-local');
  fs.mkdirSync(stateDir,{recursive:true,mode:0o700});
  if(!fs.lstatSync(stateDir).isDirectory()) throw Error('invalid-discovery-receipt-directory');
  const receiptPath=path.join(stateDir,source+'.json');
  let receipt=null;
  try{
    const stat=fs.lstatSync(receiptPath);
    if(!stat.isFile()||stat.size>1024) throw Error('invalid-discovery-local-receipt');
    receipt=JSON.parse(fs.readFileSync(receiptPath,'utf8'));
    if(!/^[a-f0-9]{40}$/.test(receipt?.head)|| !Number.isSafeInteger(receipt.at)) throw Error('invalid-discovery-local-receipt');
  }catch(e){if(e.code!=='ENOENT') throw e;}
  if(receipt) progress.lastConfirmedHead=receipt.head;
  if(!options.force && receipt?.at<=now && receipt.at>now-60000) return {published:false,reason:'checkpoint-interval'};
  busy.add(source);
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'discovery-publish-'));
  const git=(args,extra={})=>{
    const call=()=>spawnSync('git',args,{cwd:root,encoding:'utf8',timeout:45000,maxBuffer:160*1024*1024,
      ...extra,env:{...process.env,GIT_CONFIG_COUNT:'2',GIT_CONFIG_KEY_0:'gc.auto',GIT_CONFIG_VALUE_0:'0',GIT_CONFIG_KEY_1:'maintenance.auto',GIT_CONFIG_VALUE_1:'false',...extra.env}});
    let r=call();
    if(firstAttempt&&retryableDiscoveryRead(args,r))r=call();
    if(args[0]==='push' && args[1]==='--porcelain' && rejectedInstagramMainUpdate(r)
        && !/retry-after|rate limit|HTTP 429|error: 429/i.test(String(r.stderr||''))) {
      const error=Error('discovery-main-race');
      error[raced]=pushParent;
      throw error;
    }
    if(r.error || r.status!==0) {
      if(args[0]==='push' && args[1]==='--porcelain') {
        const code=classifyPushFailure(r);
        const error=Error('discovery-git-push-'+code);
        error[pushFailure]=code;
        throw error;
      }
      const operation=args[0]==='-c'?'commit-tree':args[0];
      throw Error('discovery-git-'+(gitOperations.has(operation)?operation:'operation')+'-failed');
    }
    return r.stdout;
  };
  let pushParent;
  try {
    progress.phase='load-local';
    const instagram=source==='meta-instagram',vienna=source==='vienna-websites';
    const snapshot=instagram && readInstagramPublicationState({root,key:options.key,mediaSession:options.mediaSession});
    let latestDigest;
    const local=instagram?snapshot.state:loadDiscoveryState(source,{root,key:options.key});
    if(!local) return {published:false,reason:'no-state'};
    const changedFiles=['diff','--no-renames','--name-only','-z','HEAD'];
    if(discoverySourceChanged(git([...changedFiles,'--']))
      ||discoverySourceChanged(git(['ls-files','--others','--exclude-standard','-z']),root)) throw Error('uncommitted-discovery-source');
    // Saving a merged snapshot before a rejected push puts the
    // previous remote intake on disk. It is not a second local producer.
    // Only rebase the exact authenticated merge staged by this invocation.
    if(rejected && (instagram ? !snapshot.digest || snapshot.digest!==rejected.digest
        : json(local)!==json(rejected.state)))
      throw Error('concurrent-discovery-producer-change');
    const base=rejected ? rejected.head : receipt?.head||git(['rev-parse','HEAD']).trim();
    function stateAt(ref,label) {
      const prefix='source-state/discovery-work/'+source+'/';
      const entries=git(['ls-tree',vienna?'-rl':'-r',ref,'--',prefix]).trim().split('\n').filter(Boolean);
      if(!entries.length)return null;
      const files=entries.map(line=>{
        const parts=vienna?/^100644 blob ([a-f0-9]{40}) +([0-9]+)\t(.*)$/.exec(line)
          :/^100644 blob ([a-f0-9]{40})\t(.*)$/.exec(line);
        const size=vienna&&parts?Number(parts.splice(2,1)[0]):0;
        if(vienna&&(!Number.isSafeInteger(size)||size<1||size>8*1024*1024))throw Error('invalid-discovery-state-blob');
        if(!parts||!new RegExp('^'+prefix+'(?:manifest|[a-f0-9]{64})\\.json$').test(parts[2]))throw Error('invalid-discovery-state-path');
        return {hash:parts[1],file:parts[2],size};
      });
      if(!files.some(r=>r.file===prefix+'manifest.json')) throw Error('missing-discovery-manifest');
      const dir=path.join(tmp,label);fs.mkdirSync(path.join(dir,prefix),{recursive:true});
      // Detached Vienna originals may exceed a single Git command's buffer.
      // Use the immutable tree's sizes, then check every returned object.
      for(let start=0;start<files.length;) {
        let stop=start,bytes=0;
        while(stop<files.length&&(!vienna||bytes+files[stop].size+64<=24*1024*1024))
          bytes+=files[stop++].size+64;
        const group=files.slice(start,stop);
        const batch=git(['cat-file','--batch'],{input:group.map(r=>r.hash+'\n').join(''),encoding:null});
        let offset=0;
        for(const {hash,file,size} of group) {
          const end=batch.indexOf(10,offset),header=batch.toString('ascii',offset,end).split(' ');
          const length=Number(header[2]);
          if(end<offset||header[0]!==hash||header[1]!=='blob'||!Number.isSafeInteger(length)||length<1||length>8*1024*1024
            || (vienna&&length!==size)||batch[end+1+length]!==10) throw Error('invalid-discovery-state-blob');
          fs.writeFileSync(path.join(dir,file),batch.subarray(end+1,end+1+length),{mode:0o600});
          offset=end+2+length;
        }
        if(offset!==batch.length) throw Error('invalid-discovery-state-blob');
        start=stop;
      }
      if(!instagram) return loadDiscoveryState(source,{root:dir,key:options.key});
      const read=snapshot.remote(dir);
      latestDigest=read.digest;
      return read.state;
    }
    progress.phase='verify-base';
    const prior=stateAt(base,'base');
    // Authenticating all page originals can take longer than the interval
    // between other writers' commits. Stage immutable objects first so the
    // main-branch snapshot is still fresh when the index is assembled.
    function hashFiles(active) {
      const hashes=git(['hash-object','--no-filters','-w','--stdin-paths'],{input:active.join('\n')+'\n'}).trim().split('\n');
      if(hashes.length!==active.length||hashes.some(h=>!/^[a-f0-9]{40}$/.test(h))) throw Error('invalid-discovery-state-blob');
      return hashes;
    }
    let prepared;
    if(vienna) {
      const active=discoveryStateFiles(source,{root,key:options.key});
      prepared={active,hashes:hashFiles(active)};
    }
    progress.phase='fetch';
    // Share a verified remote *read* only within this batch, only if both
    // local and upstream still match the authenticated base for this source.
    // Re-fetch for any write, receipt merge, retry or media transaction.
    const snapshotRef=options[batchRemote];
    let remote=snapshotRef?.head;
    if(!remote || instagram || rejected || !prior || json(local)!==json(prior)
        || json(addAcks(local,prior.receipts))!==json(prior)
        || git(['diff','--no-renames','--name-only','-z',base,remote,'--','source-state/discovery-work/'+source+'/'])) {
      git(['fetch','--no-tags','origin','refs/heads/main:refs/remotes/origin/main']);
      remote=git(['rev-parse','origin/main']).trim();
      if(snapshotRef) snapshotRef.head=remote;
    }
    progress.phase='verify-remote';
    if(rejected) {
      if(remote===rejected.head) throw Error('discovery-main-race');
      git(['merge-base','--is-ancestor',rejected.head,remote]);
    }
    const changes=git([...changedFiles,remote,'--']);
    let delivery;
    if(discoverySourceChanged(changes)) {
      const checkout=git(['rev-parse','HEAD']).trim();
      const names=changes.split('\0');
      const inputs=names.filter(name=>name && isWorkflowPreflightSource(name));
      const generated=instagram ? !instagramRemoteSourceChanged(names,root,checkout,remote)
        : independentRemoteInputs(inputs,root,checkout,remote,false)
        || firecrawlRegistryChange(source,inputs,root,checkout,remote)
        || vienna && inputs.length===1 && inputs[0]==='reviews/feed-rotation.json'
          && isGeneratedViennaRotation({root,base:checkout,head:remote,completion:local.completion});
      if(!generated) {
        if(!options[centralBatch] || !snapshotRef || receipt || !prior || (rejected && !rejected.delivery))
          throw Error('changed-discovery-source');
        const cached=snapshotRef.registration;
        const run=cached?.checkout===checkout && cached.remote===remote ? cached.run
          : centralDeliveryContext(inputs,checkout,remote,git);
        if(!run) throw Error('changed-discovery-source');
        snapshotRef.registration={checkout,remote,run};
        if(json(prior)===json(local))return {published:false,reason:'unchanged'};
        delivery={checkout,run};
      }
    }
    // Reuse a fully authenticated read only for an identical Git subtree.
    // A changed receipt or any other file requires the complete merge below.
    const sameTree=base===remote || ((source==='meta-instagram'||source==='vienna-websites')
      && !git(['diff','--no-renames','--name-only','-z',base,remote,'--','source-state/discovery-work/'+source+'/']));
    const latest=sameTree?prior:stateAt(remote,'remote');
    progress.phase='merge';
    const merged=delivery ? centralDeliveryMerge({...delivery,prior,latest,local,source,remote,root,git})
      : mergeDiscoveryPublication(prior,latest,local);
    // A concurrent receipt changes the canonical payload. In that case
    // discard the staged list, seal the actual merge and verify it again.
    if(prepared && json(merged)!==json(local)) {
      prepared=null;
      progress.phase='adopt-page-originals';
      adoptViennaOriginals(root,path.join(tmp,sameTree?'base':'remote'),local,latest,merged);
      progress.phase='merge';
    }
    let digest;
    if(instagram && merged===local && snapshot.confirm()) digest=snapshot.digest;
    else if(!prepared) digest=saveDiscoveryState(source,merged,{root,key:options.key,now}).digest;
    const active=prepared?.active??discoveryStateFiles(source,{root,key:options.key});
    const remember=head=>{
      progress.phase='receipt';
      if(snapshotRef) snapshotRef.head=head;
      const tempReceipt=receiptPath+'.'+process.pid+'.tmp';
      fs.writeFileSync(tempReceipt,JSON.stringify({head,at:now}),{mode:0o600,flag:'wx'});
      fs.renameSync(tempReceipt,receiptPath);
      return {published:true,head,source,files:active.length};
    };
    // Same authenticated data can have a different IV on the remote. Do not
    // churn its ciphertext or initiate an unrelated write from Central.
    if(instagram ? digest===latestDigest && isDeepStrictEqual(merged,latest) : json(merged)===json(latest)) return remember(remote);
    progress.phase='stage';
    const index=path.join(tmp,'index');const env={GIT_INDEX_FILE:index};
    git(['read-tree',remote],{env});
    const previousFiles=git(['ls-tree','-r','--name-only',remote,'--','source-state/discovery-work/'+source+'/']).trim().split('\n').filter(Boolean);
    const stale=previousFiles.filter(f=>!active.includes(f));
    if(stale.length)git(['update-index','--force-remove','--stdin'],{env,input:stale.join('\n')+'\n'});
    const hashes=prepared?.hashes??hashFiles(active);
    git(['update-index','--index-info'],{env,input:active.map((file,i)=>'100644 '+hashes[i]+'\t'+file+'\n').join('')});
    const tree=git(['write-tree'],{env}).trim();
    let head=remote;
    if(tree!==git(['rev-parse',remote+'^{tree}']).trim()) {
      head=git(['-c','user.name=FreeFinder Discovery','-c','user.email=discovery@users.noreply.github.com',
        'commit-tree',tree,'-p',remote,'-m','Checkpoint discovery '+source+' [skip ci]']).trim();
      pushParent={head:remote,digest,state:instagram?null:merged,delivery};
      const push=['push','--porcelain','origin',head+':refs/heads/main'];
      progress.phase='push';
      try {git(push);}
      catch(error) {
        // A dropped connection can hide a successful atomic update. Confirm
        // the exact commit before writing the receipt. Only retry a known
        // transport failure once against the unchanged parent, with the
        // identical immutable commit. Never repeat a model submission.
        if(error[pushFailure]!=='transport') throw error;
        git(['fetch','--no-tags','origin','refs/heads/main:refs/remotes/origin/main']);
        const observed=git(['rev-parse','origin/main']).trim();
        if(observed===head) return remember(head);
        // The other writers can confirm a lost ACK, but must never repeat an
        // ambiguous POST. The existing Meta-only retry keeps all of its guards.
        if(!instagram || !firstAttempt || observed!==remote) throw error;
        try {git(push);}
        catch(retryError) {
          if(retryError?.[raced]) throw Error('discovery-main-race');
          throw retryError;
        }
      }
    }
    return remember(head);
  }finally{busy.delete(source);fs.rmSync(tmp,{recursive:true,force:true});}
}
export function publishDiscoverySources(sources,options={},publish=publishDiscoveryCheckpoint) {
  const results=[];
  let failures=0;
  const shared={};
  for(const source of new Set(sources)) {
    const progress={phase:'checkpoint'};
    const label=typeof source==='string' && /^[a-z][a-z0-9-]{0,63}$/.test(source)?source:'invalid-source';
    try {
      const row=publish(source,{...options,[checkpointProgress]:progress,[batchRemote]:shared});
      results.push({...row,source:label});
    }
    catch (error) {
      // Separate source states share no transaction. A single conflicting
      // producer must not suppress the other independent checkpoints.
      failures++;
      delete shared.head;
      results.push({published:false,source:label,phase:progress.phase,reason:discoveryFailureCode(error),
        lastConfirmedHead:progress.lastConfirmedHead||null,pending:true});
    }
  }
  return {results,failures};
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const sources=process.argv.slice(2).filter(s=>s!=='--force');
  const result=publishDiscoverySources(sources.length?sources:listDiscoverySources(),{force:process.argv.includes('--force'),
    [centralBatch]:process.argv.length===3 && process.argv[2]==='--force'});
  console.log(JSON.stringify(result));
  if(result.failures)process.exitCode=1;
}
