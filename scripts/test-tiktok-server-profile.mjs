// Strictly offline. Test only a brand-new temporary browser profile.
// Never open the service's profile, invoke a workflow or access TikTok.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { chromium } from 'playwright';
import { browserOptions } from './run-tiktok-server.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-profile-check-'));
const address = 'https://freefinder.invalid/blank';
const options = { ...browserOptions(process.env), offline: true,
  args: ['--host-resolver-rules=MAP * ~NOTFOUND'] };
assert.equal(options.chromiumSandbox, true);
const key = 'synthetic-browser-installation-check';

async function open(name, expected) {
  const context = await chromium.launchPersistentContext(path.join(root, name), options);
  try {
    let extra = 0;
    await context.route('**/*', route => {
      if (route.request().url() === address) {
        return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Offline check</title>' });
      }
      extra++;
      return route.abort();
    });
    const page = context.pages()[0] || await context.newPage();
    await page.goto(address, { waitUntil: 'domcontentloaded', timeout: 10000 });
    assert.equal(await page.evaluate(name => localStorage.getItem(name), key), expected);
    if (!expected) await page.evaluate(name => localStorage.setItem(name, 'local-test'), key);
    assert.equal(extra, 0);
  } finally { await context.close(); }
}

try {
  await open('A', null);
  await open('A', 'local-test');
  await open('B', null);
  console.log('Offline profile restart and isolation passed (' + process.platform + '/' + process.arch + ').');
} finally { fs.rmSync(root, { force: true, recursive: true }); }
