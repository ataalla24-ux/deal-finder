import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const rotation = 'reviews/feed-rotation.json';
const feedPath = 'docs/deals.json';
const featured = ['docs/deal-of-the-day.json', 'docs/deal-of-the-week.json'];
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);

// Only the Meta remote preflight may accept a changed rotation. Replay every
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

    // Load only on the exceptional Meta path. Other discovery checkpoints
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
