// Package executable sources only. No checkout metadata, cloud state,
// .env, browser profile, user caches, queues or logs travel to the server.
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const dest = path.resolve(process.argv[2] || '.');
if (process.argv.length !== 3 || !dest.endsWith('.tar.gz')) throw Error('Expected output path ending in .tar.gz');
process.env.SENTRY_DISABLED = '1';
const files = new Set([
  'package.json', 'package-lock.json', 'reviews/ai-credit-policy.json',
  'scripts/test-tiktok-server-state.mjs', 'scripts/test-tiktok-server-runner.mjs', 'scripts/test-tiktok-server-profile.mjs',
  ...['README.md', 'freefinder-tiktok', 'install.sh', 'freefinder-tiktok.service', 'freefinder-tiktok.timer']
    .map(name => 'ops/tiktok-browser/' + name),
]);
const hooks = registerHooks({
  load(url, context, next) {
    if (url.startsWith('file:')) {
      const file = path.relative(root, fileURLToPath(url));
      if (!file.split(path.sep).includes('node_modules')) {
        if (!/^(?:scraper|scripts|sentry)\/[\w.-]+\.m?js$/.test(file)) throw Error('Unexpected module outside application');
        files.add(file);
      }
    }
    return next(url, context);
  },
});
await import('./run-tiktok-server.mjs');
await import('./import-tiktok-browser-posts.mjs');
hooks.deregister();
const names = [...files].sort();
for (const name of names) {
  const full = path.join(root, name);
  if (!fs.lstatSync(full).isFile() || fs.realpathSync(full) !== full) throw Error('Unsafe archive path');
}
const result = spawnSync('tar', ['-cf', '-', ...names], {
  cwd: root, env: { PATH: process.env.PATH, COPYFILE_DISABLE: '1' },
  stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 16 * 1024 * 1024,
});
if (result.status !== 0) throw Error('Archive creation failed');
const data = gzipSync(result.stdout);
fs.writeFileSync(dest, data, { mode: 0o600, flag: 'wx' });
console.log(JSON.stringify({ files: names.length, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') }));
