import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {workflowPreflightSourceHash, verifyWorkflowPreflightSource} from './workflow-preflight-source.mjs';

function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-source-proof-'));
  t.after(() => fs.rmSync(cwd, {recursive: true, force: true}));
  const git = (...args) => execFileSync('git', ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', ...args], {cwd, stdio: 'pipe'});
  const write = (file, value = '{}') => {
    fs.mkdirSync(path.dirname(path.join(cwd, file)), {recursive: true});
    fs.writeFileSync(path.join(cwd, file), value);
  };
  git('init', '-q');
  for (const file of ['scripts/approve.mjs', 'scripts/fixtures/offer.json', 'scraper/source.js',
    '.github/workflows/approve.yml', 'package.json', 'package-lock.json', 'config/validation.json',
    'reviews/ai-credit-policy.json', 'reviews/map-chain-rules.json', 'docs/_config.yml',
    'reviews/restaurant-coupon-documents.json', 'reviews/nordsee-coupon-cards-20261113.json',
    'reviews/merchant-labels-20261130/manifest.json', 'reviews/merchant-labels-20261130/source-evidence.json',
    'reviews/new-static-source.json', 'docs/assets/deal-image-pilot/catalog.json',
    'docs/deals.json', 'reviews/maintenance-source-evidence.json', 'source-state/provider-pause.json']) write(file);
  git('add', '.');
  return {cwd, git, write};
}

test('fresh mutable feed, evidence and provider holds do not stale successful code tests', t => {
  const {cwd, write} = fixture(t);
  const expected = workflowPreflightSourceHash(cwd);
  for (const file of ['docs/deals.json', 'reviews/maintenance-source-evidence.json', 'source-state/provider-pause.json']) write(file, '{"fresh":true}');
  assert.equal(verifyWorkflowPreflightSource(expected, cwd), expected);
});

test('every executable, fixture, dependency, configuration and policy change fails closed', t => {
  const {cwd, write} = fixture(t);
  const expected = workflowPreflightSourceHash(cwd);
  for (const file of ['scripts/approve.mjs', 'scripts/fixtures/offer.json', 'scraper/source.js',
    '.github/workflows/approve.yml', 'package.json', 'package-lock.json', 'config/validation.json',
    'reviews/ai-credit-policy.json', 'reviews/map-chain-rules.json', 'docs/_config.yml',
    'reviews/restaurant-coupon-documents.json', 'reviews/nordsee-coupon-cards-20261113.json',
    'reviews/merchant-labels-20261130/manifest.json', 'reviews/merchant-labels-20261130/source-evidence.json',
    'reviews/new-static-source.json', 'docs/assets/deal-image-pilot/catalog.json']) {
    write(file, '{"changed":true}');
    assert.throws(() => verifyWorkflowPreflightSource(expected, cwd), /Source changed after preflight/, file);
    write(file);
    assert.equal(verifyWorkflowPreflightSource(expected, cwd), expected);
  }
});

test('new tracked code and missing tested code cannot reuse a successful proof', t => {
  const {cwd, git, write} = fixture(t);
  const expected = workflowPreflightSourceHash(cwd);
  write('scripts/new-guard.mjs'); git('add', 'scripts/new-guard.mjs');
  assert.throws(() => verifyWorkflowPreflightSource(expected, cwd), /Source changed/);
  git('rm', '-f', 'scripts/new-guard.mjs');
  fs.unlinkSync(path.join(cwd, 'scripts/approve.mjs'));
  assert.throws(() => verifyWorkflowPreflightSource(expected, cwd), /ENOENT/);
});

test('empty, malformed and absent proof never authorize writer work', t => {
  const {cwd} = fixture(t);
  for (const value of ['', undefined, 'a'.repeat(63), `${'a'.repeat(64)}\n`, 'NOT_A_HASH']) {
    assert.throws(() => verifyWorkflowPreflightSource(value, cwd), /Missing or invalid/);
  }
});

test('source symlinks are rejected rather than reading a moving external dependency', t => {
  const {cwd} = fixture(t);
  fs.unlinkSync(path.join(cwd, 'scripts/approve.mjs'));
  fs.symlinkSync('../scraper/source.js', path.join(cwd, 'scripts/approve.mjs'));
  assert.throws(() => workflowPreflightSourceHash(cwd), /not a regular file/);
});
