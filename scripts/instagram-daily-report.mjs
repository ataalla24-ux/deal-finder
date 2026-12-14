// Local, read-only inventory. The report in Actions describes its exact run.
// Re-evaluate the current catalog and pauses here since both can change later.
import fs from 'node:fs';
import { buildConfig, graphAccountCatalog, pruneSourceFailures } from '../scraper/meta-instagram-deals.js';
import { dailyCoverage } from '../scraper/instagram-daily-coverage.js';
import { DAILY_GUIDE_GOAL, isViennaFoodGuide } from '../scraper/instagram-food-bloggers.js';
import { inferInstagramAccountRole } from '../scraper/instagram-entity-resolution.js';

const now = new Date();
const config = buildConfig({
  META_INSTAGRAM_MAX_COVERAGE:'1', META_INSTAGRAM_DAILY_COVERAGE:'1',
  META_INSTAGRAM_FOOD_SOURCES_ONLY:'1', META_INSTAGRAM_DISCOVERY_POOL_LIMIT:'5000',
  META_INSTAGRAM_ACCOUNTS:process.env.META_INSTAGRAM_ACCOUNTS || '',
  META_INSTAGRAM_VERIFIED_ACCOUNTS:process.env.META_INSTAGRAM_VERIFIED_ACCOUNTS || '',
}, now);
config.scanNow = now;
const state = JSON.parse(fs.readFileSync(config.statePath,'utf8'));
const {sourceSelection:{accounts}} = graphAccountCatalog(config,{},state);
const failures = pruneSourceFailures(state.sourceFailures,now).accounts;
const {day,summary,details} = dailyCoverage({accounts,performance:state.accountPerformance,
  failures, previous:state.dailyCoverage, now});
const roles = new Map(accounts.map(account => [account.username, inferInstagramAccountRole(account)]));
const guides = new Set(accounts.filter(isViennaFoodGuide).map(a => a.username));
const profiles = Object.entries(details).flatMap(([status,names]) => names.map(username => ({
  username, role:roles.get(username), status, foodGuide:guides.has(username),
  lastReadAt:state.accountPerformance?.[username]?.lastRunAt || null,
  retryAt:status === 'paused' ? failures[username].cooldownUntil : null,
})));
const {run, ...totals} = summary;
const guideGoal = {target:DAILY_GUIDE_GOAL, missing:Math.max(0,DAILY_GUIDE_GOAL - totals.foodGuides.checked)};
console.log(JSON.stringify({day,asOf:now.toISOString(),stateUpdatedAt:state.updatedAt,totals,guideGoal,profiles}, null, 2));
