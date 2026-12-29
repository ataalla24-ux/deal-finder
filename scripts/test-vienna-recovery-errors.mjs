import test from 'node:test';
import assert from 'node:assert/strict';
import { runDiscovery } from './discover-vienna-merchants.mjs';
import { merchantFailureDiagnostics, merchantFailureDueAt, merchantFailureRecovery } from '../scraper/merchant-source-recovery.js';

const start = new Date('2026-12-16T00:00:00Z');
const hour = 3600000;
const at = h => new Date(+start + h * hour);
const home = 'https://gasthaus.example/';
const robots = home + 'robots.txt';
const merchant = { id: 'node/17', name: 'Gasthaus', website: home, kind: 'restaurant',
  sourceUrl: 'https://www.openstreetmap.org/node/17', observedAt: start.toISOString() };
const secret = 'private-token-984';
const network = code => Object.assign(new Error('queryA ' + code + ' ' + secret), { code });
const ok = { status: 200, headers: { 'content-type': 'text/html' }, body: '<h1>Gasthaus in Wien</h1>' };

async function scan({ ledger = { version: 1, websites: {}, offers: {} }, h = 0, policy, content = ok }) {
  const calls = [];
  const files = { 'reviews/vienna-merchant-directory.json': { generatedAt: start.toISOString(), merchants: [merchant] } };
  const next = await runDiscovery({ now: at(h), centreSources: [], curatedPages: [],
    read: (path, fallback) => files[path] ?? fallback,
    save: () => assert.fail('Unexpected write'), fetchImpl: () => assert.fail('Unexpected API request'),
    wait: async () => {}, daily: { ledger, checkpoint: async () => calls.push('claim') },
    fetchPage: async url => {
      calls.push(url);
      const response = url === robots ? policy ?? { status: 404 } : content;
      if (response instanceof Error) throw response;
      return { url, headers: {}, body: '', ...response };
    } });
  assert.ok(!JSON.stringify(next).includes(secret));
  return { calls, ledger: next, row: next.websites[home] };
}

test('merchant scans defer robots outages without fetching content and honor Retry-After on both requests', async () => {
  for (const [policy, content, phase, delay] of [
    [{ status: 503 }, ok, 'robots', 6],
    [{ status: 503, headers: { 'retry-after': '345600' } }, ok, 'robots', 96],
    [{ status: 404, headers: { 'retry-after': '3456000' } }, ok, 'robots', 960],
    [{ status: 404 }, { ...ok, headers: { 'retry-after': '3456000' } }, 'page', 960],
    [{ status: 200, body: 'User-agent: *\nDisallow: /' }, ok, 'robots', 720],
    [network('ENOTFOUND'), ok, 'robots', 6],
  ]) {
    const calls = [], files = { 'reviews/vienna-merchant-directory.json': {
      generatedAt: start.toISOString(), merchants: [merchant] } };
    const options = { centreSources: [], curatedPages: [], wait: async () => {}, log: () => {},
      read: (path, fallback) => files[path] ?? fallback, save: (path, data) => { files[path] = data; },
      fetchImpl: () => assert.fail('Unexpected API request'), fetchPage: async url => {
        calls.push(url);
        const reply = url === robots ? policy : content;
        if (reply instanceof Error) throw reply;
        return { url, headers: {}, body: '', ...reply };
      } };
    const result = await runDiscovery({ ...options, now: start });
    const row = files['reviews/vienna-merchant-website-state.json'][home];
    assert.equal(result.sourceFailures[0].failurePhase, phase);
    assert.equal(row.status, 'deferred');
    assert.equal(row.retryAt, at(delay).toISOString());
    if (row.failureDetail === 'retry-after') assert.equal(row.dailyHostUntil, row.retryAt);
    assert.ok(!JSON.stringify([result, row]).includes(secret));
    await runDiscovery({ ...options, now: at(1) });
    assert.deepEqual(calls, phase === 'robots' ? [robots] : [robots, home]);
  }
});

test('only repeated missing names at the retry ceiling back off weekly and longer existing pauses survive', () => {
  const retry = previous => merchantFailureRecovery(network('ENOTFOUND'), previous, start, true, 'robots');
  let row;
  for (const wait of [6, 12, 24, 48, 72, 168]) {
    row = { status: 'deferred', ...retry(row) };
    assert.equal(row.retryAt, at(wait).toISOString());
  }
  const legacy = { ...row, reason: 'queryA ENOTFOUND example', failureDetail: undefined, retryAt: '' };
  assert.equal(retry(legacy).retryAt, at(168).toISOString());
  assert.equal(retry({ ...legacy, reason: 'Request timeout' }).retryAt, at(72).toISOString());
  assert.equal(retry({ ...row, retryAt: at(1000).toISOString() }).retryAt, at(1000).toISOString());
  assert.equal(retry({ status: 'ok' }).retryAt, at(6).toISOString());
});

test('new daily transport codes use the existing bounded exponential delays, fresh robots and a single same-day retry', async () => {
  const first = await scan({ policy: network('ETIMEOUT') });
  assert.deepEqual(first.calls, ['claim', robots]);
  assert.equal(first.row.failurePhase, 'robots');
  assert.equal(first.row.failureDetail, 'dns-timeout');
  assert.equal(first.row.failureKind, 'transient-source-error');
  assert.deepEqual(first.ledger.report.failureDetails, { 'robots/dns-timeout': 1 });
  assert.equal(first.row.retryAt, at(6).toISOString());
  assert.deepEqual((await scan({ ledger: first.ledger, h: 5 })).calls, []);
  const second = await scan({ ledger: first.ledger, h: 6, content: network('ESERVFAIL') });
  assert.deepEqual(second.calls, ['claim', robots, home]);
  assert.equal(second.row.failurePhase, 'page');
  assert.equal(second.row.failureDetail, 'dns-temporary');
  assert.deepEqual(second.ledger.report.failureDetails, { 'page/dns-temporary': 1 });
  assert.equal(second.row.retryAt, at(18).toISOString());
  assert.deepEqual(second.ledger.report.recoveryTotals, { attempted: 1, successful: 0 });
  assert.deepEqual((await scan({ ledger: second.ledger, h: 19 })).calls, []);
  let ledger = second.ledger;
  for (const [h, wait] of [[24, 24], [48, 48], [96, 72], [168, 72]]) {
    const result = await scan({ ledger, h, content: new Error('socket hang up') });
    assert.deepEqual(result.calls, ['claim', robots, home]);
    assert.equal(result.row.failureDetail, 'connection-reset');
    assert.equal(result.row.retryAt, at(h + wait).toISOString());
    ledger = result.ledger;
  }
  const recovered = await scan({ ledger, h: 240 });
  assert.equal(recovered.row.status, 'ok');
  assert.ok(!recovered.row.failureDetail && !recovered.row.failurePhase);
});

test('old rows, other collectors and non-network failures never acquire the new retry window', () => {
  for (const homepage of [true, false]) {
    const due = at((homepage ? 30 : 14) * 24);
    for (const error of [network('ETIMEOUT'), network('ESERVFAIL'), new Error('socket hang up')]) {
      const old = { checkedAt: start.toISOString(), status: 'deferred', reason: error.message };
      assert.equal(merchantFailureDueAt(old, homepage), +due);
      assert.equal(merchantFailureRecovery(error, null, start, homepage).retryAt, due.toISOString());
      assert.equal(merchantFailureRecovery(error, null, start, homepage, 'parse').retryAt, due.toISOString());
      const held = { ...old, recoveryVersion: 1, retryAt: at(1500).toISOString(), failureKind: 'source-unavailable' };
      assert.equal(merchantFailureDueAt(held, homepage), +at(1500));
      assert.equal(merchantFailureRecovery(error, held, start, homepage, 'page').retryAt, held.retryAt);
    }
  }
});

test('robots, policy, identity, TLS, size and unsupported pages stay deferred with bounded diagnostics', async () => {
  for (const [policy, detail] of [
    [{ status: 200, body: 'User-agent: *\nDisallow: /' }, 'robots-disallow'],
    [{ status: 200, body: '<html>' + secret }, 'robots-html'],
    [{ status: 200, body: 'User-agent: *\nCrawl-delay: 80' }, 'crawl-delay'],
    [{ status: 200, url: 'https://www.gasthaus.example/robots.txt' }, 'redirect-www'],
    [new Error('Non-public destination'), 'non-public'],
  ]) {
    const { row, calls } = await scan({ policy });
    assert.deepEqual(calls, ['claim', robots]);
    assert.equal(row.reason, 'policy-deferred');
    assert.equal(row.failurePhase, 'robots');
    assert.equal(row.failureDetail, detail);
    assert.equal(row.retryAt, at(720).toISOString());
  }
  for (const [content, detail] of [
    [{ ...ok, url: home + secret }, 'redirect-path'],
    [{ ...ok, url: 'https://unrelated.example/' + secret }, 'redirect-origin'],
    [network('CERT_HAS_EXPIRED'), 'tls-certificate'], [network('EPROTO'), 'tls-protocol'],
    [Object.assign(new Error('certificate ECONNRESET ' + secret), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' }), 'tls-certificate'],
    [network('ENODATA'), 'dns-missing'], [new Error('Response too large'), 'response-size'],
    [{ status: 200, headers: { 'content-type': 'image/png' } }, 'non-html'],
    [{ status: 304 }, 'cache-unusable'], [new Error('Merchant identity unconfirmed'), 'merchant-identity'],
    [new Error('unexpected ' + secret), 'unknown'],
  ]) {
    const { row, calls } = await scan({ content });
    assert.deepEqual(calls, ['claim', robots, home]);
    assert.equal(row.failurePhase, 'page');
    assert.equal(row.failureDetail, detail);
    assert.equal(row.retryAt, at(720).toISOString());
  }
});

test('a later report counts a hold by safe phase and detail without reclassifying historical data', async () => {
  const first = await scan({ content: network('EPROTO') });
  const held = await scan({ ledger: first.ledger, h: 24 });
  assert.deepEqual(held.calls, []);
  assert.deepEqual(held.ledger.report.heldDetails, { 'page/tls-protocol': 1 });
  const legacy = structuredClone(first.ledger);
  delete legacy.websites[home].failureDetail;
  delete legacy.websites[home].failurePhase;
  const old = await scan({ ledger: legacy, h: 24 });
  assert.deepEqual(old.calls, []);
  assert.deepEqual(old.ledger.report.heldDetails, { 'unknown/unknown': 1 });
  assert.deepEqual(old.row, legacy.websites[home]);
});

test('provider refusals and retry-after remain authoritative on either request', async () => {
  for (const stage of ['policy', 'content']) {
    for (const status of [401, 403, 429, 404, 410, 451, 503]) {
      const { row } = await scan({ [stage]: { status, headers: { 'retry-after': String(1800 * 3600) } } });
      assert.equal(row.httpStatus, status);
      assert.equal(row.failureDetail, 'retry-after');
      assert.equal(row.retryAt, at(1800).toISOString());
      assert.equal(row.dailyHostUntil, row.retryAt);
    }
    const held = await scan({ [stage]: { status: 429, headers: { 'retry-after': secret } } });
    assert.equal(held.row.failureKind, 'access-paused');
    assert.equal(held.row.dailyHostUntil, at(720).toISOString());
    assert.deepEqual((await scan({ ledger: held.ledger, h: 24 })).calls, []);
    const regular = await scan({ [stage]: { status: 403 } });
    assert.equal(regular.row.failureDetail, 'http-status');
    assert.equal(regular.row.dailyHostUntil, at(720).toISOString());
  }
});

test('stored unknown diagnostics cannot become arbitrary report keys or trigger new network retries', () => {
  for (const row of [undefined, {}, { failurePhase: '__proto__', failureDetail: secret },
    { failurePhase: ['robots'], failureDetail: 'constructor' }])
    assert.deepEqual(merchantFailureDiagnostics(row), { failurePhase: 'unknown', failureDetail: 'unknown' });
  const error = Object.assign(new Error(secret), { failureDetail: 'connection-reset', failurePhase: 'robots' });
  const row = merchantFailureRecovery(error, null, start, true, 'page');
  assert.equal(row.failureDetail, 'unknown');
  assert.equal(row.failureKind, 'source-unavailable');
  assert.equal(row.retryAt, at(720).toISOString());
});
