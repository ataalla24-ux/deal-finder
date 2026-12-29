import { accessSync, constants, appendFileSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { POWER_FOOD_SOURCES } from '../scraper/power-food-sources.js';
import { renderedPowerTarget } from '../scraper/power-food-render.js';

// Only prepare a browser for an eligible pending offer. The approval job
// may have been started by a reaction on an unrelated card.
const approval = process.argv[2] === 'approval';
const target = approval && process.env.TARGET_SLACK_MESSAGE_TS;
const file = approval ? 'docs/deals-pending-all.json' : 'docs/deals-pending-power.json';
const { deals } = JSON.parse(readFileSync(file, 'utf8'));
if (deals.some(d => d.originSource === 'power-official-food'
    && (!approval || (d.slackTs && (!target || target === d.slackTs || target === d.slackThreadTs)))
    && POWER_FOOD_SOURCES.some(source => renderedPowerTarget(d.url, source)))) {
  try {
    accessSync('/usr/bin/google-chrome', constants.X_OK);
  } catch {
    execFileSync('node_modules/.bin/playwright', ['install', 'chromium', '--only-shell'], { stdio: 'inherit' });
  }
  appendFileSync(process.env.GITHUB_OUTPUT, 'ready=1\n');
}
