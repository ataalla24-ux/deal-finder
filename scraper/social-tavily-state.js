import fs from 'node:fs';
import path from 'node:path';

export const socialFile = 'source-state/social-tavily-index.json';
export const slot = t => Math.floor((t - (5*60+15)*60000) / (12*3600000));
export const valid = t => typeof t === 'string' && Number.isFinite(Date.parse(t)) && new Date(t).toISOString() === t;

// Preserve the cursor, longest hold and original ages across changes in
// browser availability. Private links stay private, even after a mode switch.
export function sharedIndex(root, report, now) {
  const file=path.join(root,socialFile);
  const saved=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):null;
  if (saved && (saved.version!==1 || !valid(saved.startedAt) || Date.parse(saved.startedAt)>Date.parse(saved.updatedAt)
    || !Number.isSafeInteger(saved.slot) || slot(Date.parse(saved.startedAt))!==saved.slot)) throw Error('Invalid index state');
  const browser={...report,updatedAt:report.lastUpdated};
  const sources=saved ? [saved,browser] : [browser];
  for (const s of sources) {
    if (!valid(s.updatedAt) || Date.parse(s.updatedAt)>+now || !Array.isArray(s.pendingIndexedTikTokLinks)
      || !s.tavilyDiscovery || !Number.isSafeInteger(s.tavilyDiscovery.nextQueryIndex) || s.tavilyDiscovery.nextQueryIndex<0
      || (s.tavilyDiscovery.nextRetryAt !== '' && !valid(s.tavilyDiscovery.nextRetryAt))) throw Error('Invalid shared search history');
  }
  const previousAttempt=browser.tavilyDiscovery.lastAttemptedAt;
  if (previousAttempt!=null && (!valid(previousAttempt) || Date.parse(previousAttempt)>Date.parse(browser.updatedAt)))
    throw Error('Invalid browser index timestamp');
  const browserAt=previousAttempt || (browser.tavilyDiscovery.attemptedQueries>0 ? browser.updatedAt : null);
  const last=!saved || (browserAt && Date.parse(browserAt)>Date.parse(saved.updatedAt)) ? browser : saved;
  const retry = Math.max(...sources.map(s=>Date.parse(s.tavilyDiscovery.nextRetryAt)||0));
  const previous={ ...last.tavilyDiscovery, nextRetryAt: retry ? new Date(retry).toISOString() : '' };
  const consumed = saved?.slot>=slot(+now) || (browserAt!=null && slot(Date.parse(browserAt))>=slot(+now));
  return {saved,previous,consumed,browserAt,before:last.pendingIndexedTikTokLinks};
}
