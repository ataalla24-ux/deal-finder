import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { observeTikTokLoginEvents } from '../scraper/tiktok-cloud-login-diagnostics.js';

// Synthetic Playwright event order and request identity only. No browser,
// network, account, environment or saved provider data.
const main = 'https://www.tiktok.com';
const regional = 'https://login-eu.www.tiktok.com';
const path = '/passport/web/fixture_init/';
const target = regional + path;
const success = '{"message":"success","details":"private-marker"}';

async function fixture() {
  const context = new EventEmitter();
  const providerBlock = { rateLimited: false, challenge: false, otp: false, retryAfter: false };
  const report = { providerBlock, passportResponses: [],
    passportRequests: { beforeSubmit: 0, afterSubmit: 0, credentialLogin: 0, locallyBlocked: 0 } };
  const events = observeTikTokLoginEvents(context, report, providerBlock, { timeout: 100 });
  const next = new WeakMap();
  function request(url, from = null, method = 'POST') {
    const req = { url: () => url, method: () => method, redirectedFrom: () => from,
      redirectedTo: () => next.get(req) ?? null };
    if (from) next.set(from, req);
    context.emit('request', req);
    return req;
  }
  function reply(req, { status = 200, location = null, retry = null, body = success } = {}) {
    context.emit('response', {
      request: () => req, url: req.url, status: () => status,
      headerValue: async name => name === 'location' ? location : name === 'retry-after' ? retry : null,
      text: async () => {
        // Playwright does not provide a response body for redirects.
        if (status === 307 || body === null) throw Error('private-marker');
        return body;
      },
    });
    context.emit('requestfinished', req);
  }
  function redirect(options = {}) {
    const req = request(main + path);
    reply(req, { status: 307, location: target, ...options });
    return req;
  }
  async function check(expected) {
    const ready = await events.ready();
    assert.equal(events.initialized(), expected);
    if (expected) assert.equal(ready, true);
    assert.doesNotMatch(JSON.stringify({ report, summary: events.summary() }),
      /private-marker|https?:|tiktok\.com|fixture_init|\/passport\//i);
  }
  reply(request(main + '/passport/web/store_region/'), { body: '{"status_code":0}' });
  await check(true);
  return { events, report, request, reply, redirect, check, fail: req => context.emit('requestfailed', req) };
}

test('one pre-login 307 requires its exact linked POST and a successful region response', async () => {
  const f = await fixture();
  const source = f.redirect();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.events.initialized(), false);
  const end = f.request(target, source);
  assert.equal(f.events.initialized(), false);
  f.reply(end);
  await f.check(true);
  assert.equal(f.report.passportRequests.beforeSubmit, 3);
  assert.equal(f.report.passportRequests.credentialLogin, 0);
});

test('a fast redirect target cannot authorize input before the Location check finishes', async () => {
  const f = await fixture();
  const { promise, resolve } = Promise.withResolvers();
  const source = f.redirect({ location: promise });
  f.reply(f.request(target, source));
  await new Promise(finish => setImmediate(finish));
  assert.equal(f.events.initialized(), false);
  resolve(target);
  await f.check(true);
});

test('no destination, broken links and unrelated responses cannot satisfy a redirect', async () => {
  for (const kind of ['missing', 'unlinked', 'missing-location', 'wrong-method', 'failed', 'direct']) {
    const f = await fixture();
    const source = kind === 'direct' ? null : f.redirect(kind === 'missing-location' ? { location: null } : {});
    if (kind !== 'missing') {
      const end = f.request(target, kind === 'unlinked' ? null : source, kind === 'wrong-method' ? 'GET' : 'POST');
      if (kind === 'failed') f.fail(end);
      else f.reply(end);
    }
    await f.check(false);
  }
});

test('a redirect cannot change paths, use an untrusted host or disagree with the issued target', async () => {
  for (const [location, issued] of [
    [regional + '/passport/web/different/', regional + '/passport/web/different/'],
    ['https://login-eu.www.tiktok.com.invalid' + path, 'https://login-eu.www.tiktok.com.invalid' + path],
    [target, 'https://login-us.www.tiktok.com' + path],
    [target, regional + '/passport/web/different/'],
    [regional + '/passport/web/different/', target],
  ]) {
    const f = await fixture();
    f.reply(f.request(issued, f.redirect({ location })));
    await f.check(false);
  }
});

test('a second redirect and any post-submit redirect cannot authorize initialization', async () => {
  for (const phase of ['chain', 'before-source', 'before-target']) {
    const f = await fixture();
    if (phase === 'before-source') f.events.submitted();
    const source = f.redirect();
    if (phase === 'before-target') f.events.submitted();
    const next = f.request(target, source);
    if (phase === 'chain') {
      const third = 'https://login-us.www.tiktok.com' + path;
      f.reply(next, { status: 307, location: third });
      f.reply(f.request(third, next));
    } else f.reply(next);
    await f.check(false);
  }
});

test('a redirected response must positively confirm success', async () => {
  for (const [body, expected] of [['{}', false], ['{"message":""}', false], ['{"success":false}', false],
    ['{"message":"success","status_code":7}', false], ['{"status_code":0}', true], ['{"success":true}', true]]) {
    const f = await fixture();
    f.reply(f.request(target, f.redirect()), { body });
    await f.check(expected);
  }
});

test('Retry-After on either response blocks the whole chain', async () => {
  for (const retry of ['120', '']) {
    for (const first of [true, false]) {
      const f = await fixture();
      const source = f.redirect({ retry: first ? retry : null });
      f.reply(f.request(target, source), { retry: first ? null : retry });
      await f.check(false);
      assert.equal(f.report.providerBlock.retryAfter, true);
    }
  }
});

test('challenge, OTP, throttling, HTTP and JSON errors at the target never authorize input', async () => {
  for (const options of [{ body: '{"message":"Complete the CAPTCHA"}' }, { body: '{"message":"Enter your code"}' },
    { status: 429 }, { status: 403 }, { body: '{"error_code":7}' }, { body: '{"message":"private-marker"}' },
    { body: '{"message":"success","success":false}' }, { body: 'invalid' }, { body: null }]) {
    const f = await fixture();
    f.reply(f.request(target, f.redirect()), options);
    await f.check(false);
  }
});
