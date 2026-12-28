import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const rotation = 'reviews/feed-rotation.json';
const feedPath = 'docs/deals.json';
const featured = ['docs/deal-of-the-day.json', 'docs/deal-of-the-week.json'];
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);

// For the Meta remote preflight or an authenticated Vienna claim, replay every
// transition with the already tested local generator, never code from a fetch.
// The ordinary local checks and the fresh writer's feed guards still apply.
export function isGeneratedInstagramRotation({root, base, head}) {
  if (!sha(base) || !sha(head) || base === head) return false;
  try {
    const git = (...args) => execFileSync('git', args, {
      cwd:root, encoding:'utf8', stdio:['ignore','pipe','pipe'], timeout:15000, maxBuffer:8 * 1024 * 1024,
      env:{...process.env, GIT_NO_REPLACE_OBJECTS:'1', GIT_NO_LAZY_FETCH:'1', GIT_TERMINAL_PROMPT:'0'},
    });
    git('merge-base','--is-ancestor',base,head);
    if (git('rev-list','--merges','--max-count=1',base+'..'+head)) return false;
    const commits = git('log','--reverse','--format=%H',base+'..'+head,'--',rotation).trim().split('\n');
    if (!commits.every(sha)) return false;

    // Load only on a verified rotation path. Other discovery checkpoints
    // (including the dependency-free weekly bridge) need no feed modules.
    const {isWorkflowPreflightSource} = require('./workflow-preflight-source.mjs');
    const {rotateRecommendations} = require('./feed-rotation.mjs');
    const {syncFeaturedDealSnapshots} = require('../scraper/native-weekly-utils.js');
    const {computeDealsFeedVersion, DEALS_FEED_SCHEMA_VERSION} = require('./deals-feed-contract.mjs');
    function read(ref, files) {
      const entries = git('ls-tree','-z',ref,'--',...files).split('\0');
      return files.map(file => {
        const row = entries.find(line => line.endsWith('\t'+file));
        const match = row?.match(/^100644 blob ([a-f0-9]{40})\t/);
        if (!match) throw Error('Invalid rotation input');
        return git('cat-file','blob',match[1]);
      });
    }
    const changed = (a,b) => git('diff','--no-renames','--name-only','-z',a,b,'--').split('\0').filter(Boolean);
    const protectedInput = file => file !== rotation && (isWorkflowPreflightSource(file)
      || file === 'docs/deal-moderation.json' || file === 'docs/instagram-watchlist.json');
    const changes = changed(base,head);
    if (!changes.includes(rotation) || changes.some(protectedInput)) return false;
    let [prior] = read(base,[rotation]);
    // Recheck the latest public snapshot after more commits. A checkpoint
    // alone does not require loading the identical feed a second time.
    const last = commits.at(-1);
    if (head !== last && changed(last,head).some(file => [rotation,feedPath,...featured].includes(file)))
      commits.push(head);
    for (const ref of commits) {
      if (ref !== head && changed(base,ref).some(protectedInput)) return false;
      const [raw, bundle, today, week] = read(ref,[rotation,feedPath,...featured]);
      if (prior !== raw && !changed(ref+'^',ref).includes(feedPath)) return false;
      const feed = JSON.parse(bundle), now = new Date(feed.lastUpdated);
      if (now.toISOString() !== feed.lastUpdated || feed.schemaVersion !== DEALS_FEED_SCHEMA_VERSION
          || feed.totalDeals !== feed.deals.length || feed.feedVersion !== computeDealsFeedVersion(feed.deals)
          || feed.deals.some(d => typeof d.id !== 'string' || !d.id.trim())
          || new Set(feed.deals.map(d => d.id)).size !== feed.deals.length) return false;
      const {daily,weekly} = syncFeaturedDealSnapshots(feed,JSON.parse(today),JSON.parse(week),{now});
      const next = rotateRecommendations(feed.deals,JSON.parse(prior),[daily.payload,weekly.payload],now);
      // Canonical output covers picks, merchants and the complete recent
      // history. Exact deal equality checks every generated and manual pin.
      if (JSON.stringify(next.state,null,2)+'\n' !== raw || JSON.stringify(next.deals) !== JSON.stringify(feed.deals))
        return false;
      prior = raw;
    }
    return true;
  } catch {
    // Missing shallow history, malformed snapshots and failed reads all leave
    // the original source-conflict refusal in force. Do not log feed data.
    return false;
  }
}

// A website runner commits its own already published reservation locally,
// on its original checkout. Never use an arbitrary merge base. Prove the
// one-file fork, the owner, the remote claim and the unchanged local bytes
// before running the same full rotation replay against the actual parent.
export function isGeneratedViennaRotation({root,base,head,completion,env=process.env}) {
  if (!sha(base) || !sha(head) || env.GITHUB_ACTIONS!=='true'
    || env.GITHUB_REPOSITORY!=='ataalla24-ux/deal-finder' || env.GITHUB_REF!=='refs/heads/main'
    || env.GITHUB_WORKFLOW!=='Vienna Daily Websites'
    || !/^[1-9]\d*$/.test(env.GITHUB_RUN_ID||'') || !/^[1-9]\d*$/.test(env.GITHUB_RUN_ATTEMPT||'')) return false;
  const file='source-state/vienna-daily.json';
  try {
    const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe'],
      timeout:15000,maxBuffer:8*1024*1024,
      env:{...process.env,GIT_NO_REPLACE_OBJECTS:'1',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'}});
    if (git('rev-parse','HEAD').trim()!==base) return false;
    const parent=git('show','-s','--format=%P',base).trim();
    if (!sha(parent) || git('diff','--no-renames','--name-only','-z',parent,base,'--')!==file+'\0') return false;
    const entry=git('ls-tree','-z',base,'--',file);
    if (!/^100644 blob [a-f0-9]{40}\t/.test(entry)) return false;
    const claim=JSON.parse(git('show',base+':'+file)), r=claim?.reservation;
    if (claim?.version!==1 || claim.report?.status!=='reserved' || r?.version!==1
      || r.owner!==env.GITHUB_RUN_ID || r.attempt!==env.GITHUB_RUN_ATTEMPT
      || !Number.isSafeInteger(r.slot) || claim.lastSlot!==r.slot
      || Math.floor(Date.parse(claim.reservedAt)/3600000)!==r.slot
      || git('show','-s','--format=%s',base).trim()!=='Reserve Vienna daily website slot '+r.slot+' [skip ci]') return false;
    const history=git('log','--reverse','--format=%H',parent+'..'+head,'--',file).trim().split('\n');
    if (history.length>2 || !history.every(sha) || git('ls-tree','-z',history[0],'--',file)!==entry) return false;
    for (const rev of history) {
      if (!sha(git('show','-s','--format=%P',rev).trim())
          || git('diff','--no-renames','--name-only','-z',rev+'^',rev,'--')!==file+'\0') return false;
    }
    const last=git('ls-tree','-z',head,'--',file);
    if (last!==git('ls-tree','-z',history.at(-1),'--',file)
        || git('diff','--name-only','-z',head,'--',file)
        || last!=='100644 blob '+git('hash-object','--no-filters',file).trim()+'\t'+file+'\0') return false;
    if (history.length===2) {
      // The final workflow step saves the encrypted journal after the public
      // slot commit. Require identical local output and re-seal its original
      // authenticated journal. Neither the public report nor a title suffices.
      if (git('show','-s','--format=%s',history[1]).trim()!=='Record Vienna daily website slot '+r.slot+' [skip ci]'
          || !Array.isArray(completion?.neverStarted) || completion.interruptedAt!==undefined) return false;
      const result=JSON.parse(git('show',head+':'+file)), report=result.report, saved=report?.completion;
      const {dailyCompletion,sealDailyCompletion}=require('../scraper/vienna-daily-plan.js');
      const {discoveryContentHash}=require('../scraper/discovery-work-state.js');
      const proof={...dailyCompletion(claim),started:completion.started,completed:completion.completed};
      sealDailyCompletion(proof,r,report?.run?.notStarted);
      if (result.version!==1 || result.lastSlot!==r.slot || result.reservedAt!==claim.reservedAt
          || 'reservation' in result || report.status!=='completed' || report.day!==claim.report.day
          || saved?.slot!==r.slot || saved.recorded!==Object.keys(proof.completed).length
          || saved.recorded!==report.run.attempted || saved.digest!==discoveryContentHash(proof)
          || saved.digest!==discoveryContentHash(completion)) return false;
    }
    return isGeneratedInstagramRotation({root,base:parent,head});
  } catch {return false;}
}
