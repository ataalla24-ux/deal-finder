// Independent, cache-only search. No TikTok session, browser, model, or
// publishing client in this process. The existing source admission owns the slot.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverTikTokLinksViaTavily } from '../scraper/tiktok-public-index.js';
import { scheduledStarts, recordIndexYield } from '../scraper/tiktok-index-yield.js';
import { readVerifiedTikTokFocusOriginals } from '../scraper/tiktok-public-index-queries.js';
import { readViennaTikTokFocusHandles, reviewedTikTokCreators } from '../scraper/tiktok-vienna-focus.js';
import { selectTikTokIndexedLeads, retainUnattemptedTikTokIndexLeads } from '../scraper/tiktok-known-links.js';
import { INSTAGRAM_TAVILY_CACHE, readInstagramTavilyCache, updateInstagramTavilyCache, writeInstagramTavilyCache } from '../scraper/instagram-tavily-index.js';

import { sharedIndex, socialFile, slot, valid } from '../scraper/social-tavily-state.js';
import {socialIndexWork} from '../scraper/social-index-work.js';

// The cloud browser and standalone index share their two existing UTC slots.
// Only an explicitly admitted manual index request may exercise a missed slot.
export async function collectIndex({root, runId, event, apiKey, confirmed, clock=()=>new Date(), fetcher, sleep}) {
  const now=clock(), docs=path.join(root,'docs');
  const social=path.join(root,socialFile);
  const instagram=path.join(root,INSTAGRAM_TAVILY_CACHE);
  const ig=readInstagramTavilyCache(instagram);
  if (!confirmed || !apiKey?.trim() || !/^\d+$/.test(runId) || !['schedule','workflow_dispatch'].includes(event)
    || !ig || ig.version!==1 || !valid(ig.updatedAt) || Date.parse(ig.updatedAt)>+now)
    throw Error('Index not configured or invalid Instagram state');
  const report=JSON.parse(fs.readFileSync(path.join(docs,'tiktok-scanner-report.json'),'utf8'));
  const {saved,previous,consumed,before}=sharedIndex(root,report,now);
  if (consumed || saved?.runId===runId) return {status:'slot-used'};
  if (!selectTikTokIndexedLeads(docs,{previous:before,now}).ready) throw Error('Lead checks unavailable');
  const creatorHandles=reviewedTikTokCreators(docs);
  const focusHandles=[...new Set([...creatorHandles,...readViennaTikTokFocusHandles(docs,{now})])].slice(0,64);
  const starts=scheduledStarts(previous.scheduledStarts,{runId,event},now);
  const work=socialIndexWork({root,now});
  work.reconcile();
  const result=await discoverTikTokLinksViaTavily({
    onIndexRows:work.onIndexRows,
    enabled:true, apiKey, requireReceipt:true, freePlanConfirmed:confirmed, clock, fetcher, sleep,
    previous, starts, history:previous.familyHistory, instagramIndex:{enabled:true,previous:ig},
    verifiedOriginals:readVerifiedTikTokFocusOriginals(docs,{now}), viennaHandles:focusHandles,
  });
  const finished=clock();
  const next=updateInstagramTavilyCache(ig,result,{now:finished});
  if (next) writeInstagramTavilyCache(instagram,next);
  const {links, familiesByVideoId, instagramIndex, ...counters}=result;
  const selection=selectTikTokIndexedLeads(docs,{previous:before,tavily:links,familiesByVideoId,now:finished});
  if (!selection.ready) throw Error('Lead checks unavailable');
  const pending=retainUnattemptedTikTokIndexLeads(selection.leads).filter(row=>row.sources.includes('tavily'))
    .map(({url,firstSeenAt})=>({url,firstSeenAt,sources:['tavily']}));
  const updatedAt=finished.toISOString();
  const history=recordIndexYield(previous.familyHistory,now,result.completedQueriesByFamily,[],new Set());
  const ok=result.status==='completed' && result.attemptedQueries>0;
  const retainFocus=ok || (valid(saved?.linksUpdatedAt) && +finished-Date.parse(saved.linksUpdatedAt)<48*3600000);
  const state={version:1,startedAt:now.toISOString(),slot:slot(+now),updatedAt,runId,
    linksUpdatedAt:ok ? updatedAt : saved?.linksUpdatedAt || null,
    pendingIndexedTikTokLinks:pending,focusHandles:retainFocus?focusHandles:[],creatorHandles:retainFocus?creatorHandles:[],
    tavilyDiscovery:{...counters,scheduledStarts:starts,familyHistory:history,
      instagramSearch:{status:instagramIndex?.status||'not-attempted',canonicalLinks:instagramIndex?.links?.length||0}}};
  writeInstagramTavilyCache(social,state);
  return {status:result.status,queries:result.attemptedQueries,credits:result.attemptedQueries===result.queriesWithCreditUsage ? result.reportedSearchCredits : null,
    instagramLinks:instagramIndex?.links?.length||0,queuedTikTokLinks:pending.length,focusHandles:state.focusHandles.length};
}

if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const env=process.env;
  if (env.GITHUB_ACTIONS!=='true' || env.GITHUB_REF!=='refs/heads/main' || env.GITHUB_RUN_ATTEMPT!=='1'
      || env.GITHUB_WORKFLOW!=='TikTok Deal Scanner' || env.INDEX_ADMISSION!=='true'
      || env.TIKTOK_CLOUD_SCAN_ENABLED!=='false' || env.TIKTOK_TAVILY_INDEX_ENABLED!=='1')
    throw Error('Index requires the admitted main workflow');
  const result=await collectIndex({root:process.cwd(),runId:env.GITHUB_RUN_ID,event:env.GITHUB_EVENT_NAME,
    apiKey:env.TAVILY_API_KEY,confirmed:env.TIKTOK_TAVILY_FREE_PLAN_CONFIRMED==='1'});
  console.log('Public index', JSON.stringify(result));
  if (!['completed','cooldown','slot-used','free-credits-exhausted'].includes(result.status)) process.exitCode=1;
}
