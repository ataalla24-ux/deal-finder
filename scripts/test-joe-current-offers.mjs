import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { collectOmvPromotions, parseOmvPromotion, discoverOmvPromotionLinks, omvPromotionUrl, retainActiveOmvPromotions } from '../scraper/omv-promotion-discovery.js';
import { assessJoeAuthPage } from '../scraper/joe-auth-health.js';
import { extractLoggedInJoeBenefitsPage, readJoeBenefits, runJoeScraper } from '../scraper/joe-scraper.js';
import { normalizeDeal, filterDuplicateDealsInRun, buildSlackMessage, addSeenDealsFromThread, filterRecentlySeenDeals, filterAlreadyQueuedDeals, loadQueuedDealDuplicateKeys, loadLiveDealDuplicateKeys } from '../scraper/slack-notify.js';
import { dedupeApprovedDeals } from '../scraper/slack-approve.js';
import { extractDealsFromThreadMessages } from '../scraper/slack-digest-utils.js';
import { officialOmvVariantKey } from '../scraper/deal-evidence-utils.js';
import { normalizeDealRecord } from '../scraper/deal-normalization-utils.js';
import { validateDealsForSlack } from '../scraper/deal-validity-agent.js';

const now = new Date('2026-11-04T17:00:00Z');
const url = 'https://presse.ikp.at/news-omv-viva-winterkaffee?id=251130&menueid=33632&l=deutsch';
// Minimal source-shaped fixture; product names and period are source facts.
const html = '<h1>OMV VIVA: Neue Winterdrinks</h1><time datetime="2026-11-02"></time><div class="detail text-long">'
  + '<p>Entdecke <strong>Cherry Cream Latte,</strong>, <strong>Ube Coconut Latte</strong> und <strong>Double Caramel Latte</strong>.</p>'
  + '<p>Mit der jö App können jö-Mitglieder von 2. November 2026 bis 31. Jänner 2027 alle drei Winterdrinks je einmal gratis testen.</p></div>';

test('independently redeemable drinks produce three complete cards through send and approval dedupe', async () => {
  const parsed = parseOmvPromotion(html, url, now);
  assert.equal(parsed.deals.length, 3);
  const deal = parsed.deals[0];
  assert.equal(deal.validFrom, '2026-11-02');
  assert.equal(deal.validUntil, '2027-01-31');
  assert.equal(deal.sourcePublishedAt, '2026-11-02T00:00:00.000Z');
  assert.equal(deal.promotionProducts.length, 1);
  assert.equal(deal.promotionCampaignProducts.length, 3);
  assert.match(deal.description, /jö-Mitglieder.*je einmal gratis/);
  assert.match(deal.description, /Station.*App prüfen/);
  const normalized = normalizeDeal(deal, 'joe');
  const checked = await validateDealsForSlack([normalized], { now, inspectDealUrlHealth: async () => ({ ok: true, status: 200, contentHints: {}, dateHints: {} }) });
  assert.equal(checked.allowedDeals.length, 1, JSON.stringify(checked.report));
  const stillActive = await validateDealsForSlack([normalized], { now: new Date('2026-11-20T12:00:00Z'), inspectDealUrlHealth: async () => ({ ok: true, status: 200, contentHints: {}, dateHints: {} }) });
  assert.equal(stillActive.allowedDeals.length, 1, 'explicit active validity survives the ordinary seven-day freshness window');
  assert.equal(filterDuplicateDealsInRun([normalized, normalized]).deals.length, 1);
  assert.match(buildSlackMessage(normalized, 1), /Cherry Cream Latte/);
  const variants = parsed.deals.map(d => normalizeDeal(d, 'joe'));
  assert.equal(new Set(variants.map(d => d.id)).size, 3);
  assert.equal(new Set(variants.map(d => d.url)).size, 1, 'real source URL is not faked with fragments');
  for (const variant of variants) {
    assert(variant.title.includes(variant.promotionProducts[0]));
    assert(normalizeDealRecord(variant).title.includes(variant.promotionProducts[0]), 'public feed normalization preserves the named product');
  }
  assert.equal(filterDuplicateDealsInRun([...variants, ...variants]).deals.length, 3);
  const merchantCopies = variants.map(d => ({ ...d, id: d.id.replace('5044fa7c7e98', '000000000000'), url: 'https://www.omv.at/de/viva/viva-kaffee' }));
  assert.equal(filterDuplicateDealsInRun([...variants, ...merchantCopies]).deals.length, 3, 'the same products repeated on two official pages must not make six cards');
  assert.equal(dedupeApprovedDeals([...variants, ...variants]).length, 3);
  const allChecked = await validateDealsForSlack(variants, { now, inspectDealUrlHealth: async () => ({ ok: true, status: 200, contentHints: {}, dateHints: {} }) });
  assert.equal(allChecked.allowedDeals.length, 3);
  const seen = new Set();
  const roundTrip = extractDealsFromThreadMessages([{ ts: '100.001', text: buildSlackMessage(variants[0], 1) }]);
  addSeenDealsFromThread(seen, roundTrip);
  assert.equal(seen.size, 1);
  assert.equal(filterRecentlySeenDeals(variants, seen).deals.length, 2, 'sending one variety must not suppress its siblings');
  assert.equal(filterAlreadyQueuedDeals(variants, loadQueuedDealDuplicateKeys([{ ...variants[0], slackTs: '100.001' }])).deals.length, 2);
  assert.equal(filterAlreadyQueuedDeals(variants, loadLiveDealDuplicateKeys([variants[0]])).deals.length, 2);
  assert.equal(officialOmvVariantKey({ ...variants[0], url: 'https://evil.test/coffee' }), '');
  assert.equal(filterDuplicateDealsInRun(variants.map((d, i) => ({ ...d, id: `ordinary-coffee-${i}` }))).deals.length, 1, 'ordinary same-campaign coffee duplicates remain suppressed');
});

test('a choice of one drink does not become three independently redeemable offers', () => {
  const choice = html.replace('alle drei Winterdrinks je einmal gratis', 'einen der drei Winterdrinks einmal gratis');
  const result = parseOmvPromotion(choice, url, now);
  assert.equal(result.deals.length, 1);
  assert.equal(officialOmvVariantKey(result.deals[0]), '');
});

test('old campaign years, missing dates, conflicting dates and negated offers fail closed', () => {
  for (const input of [
    html.replaceAll('2026', '2025').replaceAll('2027', '2026'),
    html.replace('von 2. November 2026 bis 31. Jänner 2027', 'ab sofort'),
    html.replace('gratis testen', 'nicht gratis testen'),
    html.replace('je einmal gratis testen.', 'je einmal gratis testen. Nur in Tschechien.'),
    html.replace('</div>', '<p>jö Mitglieder erhalten bis 20. Dezember 2026 gratis Kaffee.</p></div>'),
  ]) assert.equal(parseOmvPromotion(input, url, now).deals.length, 0);
  assert.equal(parseOmvPromotion(html, url, new Date('2027-02-01T10:00:00Z')).deals.length, 0);
});

test('future campaigns derive new products and years without a fixed seasonal list', () => {
  const later = html.replaceAll('2026', '2027')
    .replace('31. Jänner 2027', '31. Jänner 2028').replaceAll('Cherry Cream Latte', 'Hazelnut Spice Latte');
  const next = parseOmvPromotion(later, url.replace('251130', '999999'), new Date('2027-11-03T12:00:00Z')).deals[0];
  assert.equal(next.validUntil, '2028-01-31');
  assert(next.promotionProducts.includes('Hazelnut Spice Latte'));
  assert.notEqual(next.id, parseOmvPromotion(html, url, now).deals[0].id);
  const futureStart = html.replace('2. November 2026', '20. Dezember 2026');
  assert.equal(parseOmvPromotion(futureStart, url, now).deals[0].validFrom, '2026-12-20');
});

test('only the OMV issuer section and allowed merchant paths are followed', () => {
  const links = `<a href="${url}">Kaffee</a><a href="${url}&imageid=1">Bild</a><a href="https://evil.test/omv-kaffee">Gratis Kaffee</a><a href="https://presse.ikp.at/news-other-coffee?id=1&menueid=2182">VIVA</a>`;
  assert.deepEqual(discoverOmvPromotionLinks(links, 'https://presse.ikp.at/News.aspx?menueid=33632'), [url]);
  for (const bad of ['http://www.omv.at/de/viva/viva-kaffee', 'https://www.omv.at.evil.test/de/viva/viva-kaffee', 'https://user:secret@www.omv.at/de/viva/viva-kaffee', 'https://www.omv.at/de/free-coffee-sk']) assert.equal(omvPromotionUrl(bad), '');
});

test('bounded discovery finds a new article from the issuer listing and stops denied hosts', async () => {
  const calls = [];
  const fetchImpl = async value => { calls.push(value); return new URL(value).hostname === 'www.omv.at' ? new Response('', { status: 403, headers: { 'retry-after': '172800' } }) : new Response(value.includes('/News.aspx') ? `<a href="${url}">OMV VIVA Kaffee</a>` : html); };
  const first = await collectOmvPromotions({ fetchImpl, now });
  assert.equal(first.deals.length, 3);
  assert.equal(calls.filter(u => new URL(u).hostname === 'www.omv.at').length, 1);
  assert.equal(first.report.pausesByHost['www.omv.at'].nextRetryAt, '2026-11-06T17:00:00.000Z');
  calls.length = 0;
  await collectOmvPromotions({ fetchImpl, now: new Date('2026-11-05T17:00:00Z'), previous: first.report });
  assert.equal(calls.filter(u => new URL(u).hostname === 'www.omv.at').length, 0);
});

test('hostile redirects and page budgets never trigger outside requests', async () => {
  let calls = 0;
  const result = await collectOmvPromotions({ now, maxRequests: 2, fetchImpl: async () => { calls++; return new Response('', { status: 302, headers: { location: 'https://evil.test/coffee' } }); } });
  assert.equal(calls, 2);
  assert.equal(result.deals.length, 0);
  assert(result.report.pages.every(p => p.error === 'untrusted-or-excessive-redirect'));
  calls = 0;
  const paused = await collectOmvPromotions({ now, previous: { pausesByHost: { 'www.omv.at': { nextRetryAt: '2026-11-06T17:00:00Z' } } }, fetchImpl: async value => {
    calls++;
    assert.equal(new URL(value).hostname, 'presse.ikp.at');
    return new Response('', { status: 302, headers: { location: 'https://www.omv.at/de/viva/viva-kaffee' } });
  } });
  assert.equal(calls, 1, 'redirect cannot bypass the target host cooldown');
  assert(paused.report.pages.some(p => p.error === 'redirect-target-host-paused'));
});

test('last-good campaigns keep original dates during failures; expired and invented old rows do not return', () => {
  const deal = parseOmvPromotion(html, url, now).deals[0];
  const snapshot = structuredClone(deal);
  assert.deepEqual(retainActiveOmvPromotions([], [deal], now), [snapshot]);
  assert.equal(retainActiveOmvPromotions([], [{ ...deal, id: 'joe-omv-viva-free-taste-old' }], now).length, 0);
  assert.equal(retainActiveOmvPromotions([], [deal], new Date('2027-02-01T10:00:00Z')).length, 0);
  assert.deepEqual(deal, snapshot);
  const aggregate = { ...deal, id: deal.promotionCampaignId };
  assert.equal(retainActiveOmvPromotions(parseOmvPromotion(html, url, now).deals, [aggregate], now).length, 3, 'current variants replace the old aggregate outbox row');
});

test('no offers or absence of login text never proves a usable account session', async () => {
  assert.equal(assessJoeAuthPage({ url: 'https://www.joe-club.at/vorteile' }).status, 'unverified-session');
  assert.equal(assessJoeAuthPage({ url: 'https://www.joe-club.at/login', authenticatedControls: true }).status, 'login-required');
  assert.equal(assessJoeAuthPage({ requiresLogin: true }).authenticated, false);
  assert.equal(assessJoeAuthPage({ url: 'https://www.joe-club.at/vorteile', loginPrompt: true }).status, 'login-required');
  assert.equal(assessJoeAuthPage({ authenticatedControls: true }).status, 'authenticated-no-readable-offers');
  assert.equal(assessJoeAuthPage({ authenticatedControls: true }, 2).status, 'authenticated-offers-read');
  const result = await extractLoggedInJoeBenefitsPage({ waitForLoadState: async () => {}, waitForFunction: async () => {}, evaluate: async () => ({ url: 'https://www.joe-club.at/vorteile', bodyText: 'OMV VIVA Kaffee', candidates: [], authenticatedControls: false }) });
  assert.equal(result.deals.length, 0, 'no old summer fallback even when OMV is mentioned');
  assert.equal(result.health.status, 'unverified-session');
});

test('render comparison retains only closed technical categories and never extracts or logs coupon text', async () => {
  const page = new EventEmitter(), privateText = 'SENSITIVE_VALUE';
  let documentCode = 200;
  page.goto = async () => {
    const req = { url: () => 'https://www.joe-club.at/bundle.js?key=' + privateText, resourceType: () => 'script' };
    page.emit('response', { request: () => req, status: () => 200, headers: () => ({ 'content-type': 'text/javascript' }) });
    const ignored = Object.assign(Error(privateText), { stack: 'at https://unrelated.example/foo.js' });
    page.emit('pageerror', ignored);
    page.emit('pageerror', Object.assign(new TypeError(privateText), { stack: 'at https://www.joe-club.at/bundle.js:1:2' }));
    page.emit('requestfailed', { ...req, failure: () => ({ errorText: privateText }) });
    page.emit('response', { request: () => ({ url: () => 'https://api.joe-club.at/' + privateText, resourceType: () => 'xhr' }),
      status: () => 503 });
    return { status: () => documentCode, headers: () => ({ 'retry-after': '7200' }) };
  };
  page.waitForTimeout = page.waitForFunction = page.waitForLoadState = async () => {};
  page.evaluate = async (_, signalsOnly) => {
    assert.equal(signalsOnly, true);
    return { url: 'https://www.joe-club.at/vorteile', authenticatedControls: true,
      signals: { readablePage: true }, candidates: [{ text: privateText }] };
  };
  let closed = false;
  const browser = { newContext: async options => {
    assert.equal(options.storageState, undefined);
    return { newPage: async () => page, close: async () => { closed = true; } };
  } };
  const result = await readJoeBenefits(browser, undefined, { signalsOnly: true });
  assert.equal(closed, true);
  assert.deepEqual(result.deals, []);
  assert.equal(result.health.technical.documentStatus, 200);
  assert.equal(result.health.technical.bundleStatus, 200);
  assert.equal(result.health.technical.bundleMime, 'javascript');
  assert.equal(result.health.technical.bundleNetworkError, 'other');
  assert.equal(result.health.technical.firstOwnScriptError, 'TypeError');
  assert.deepEqual(result.health.technical.firstOwnHttpError, { kind: 'xhr', status: 503 });
  assert.equal(JSON.stringify(result).includes(privateText), false);
  assert.notEqual(result.health.status, 'provider-unavailable', 'a failed secondary request alone is not a confirmed page outage');
  for (const [code, expected] of [[429, 'provider-rate-limited'], [403, 'provider-access-denied'], [503, 'provider-unavailable']]) {
    documentCode = code;
    const blocked = await readJoeBenefits(browser, undefined, { signalsOnly: true, clock: () => +now });
    assert.equal(blocked.health.status, expected);
    assert.equal(blocked.health.authenticated, false);
    assert.deepEqual(blocked.deals, []);
    if (code === 429) assert.equal(blocked.health.retryAt, '2026-11-04T19:00:00.000Z');
  }
});

test('private HTTP 429 persists past restart while the public OMV lane stays available', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'joe-private-pause-'));
  try {
    const storageStatePath = path.join(dir, 'fixture-auth-state.json');
    fs.writeFileSync(storageStatePath, '{}');
    const retryAt = '2026-11-06T05:00:00.000Z';
    let reads = 0, publicScans = 0;
    const run = at => runJoeScraper({ now: new Date(at), outputDir: dir, sources: [], storageStatePath,
      browserType: { launch: async () => ({ close: async () => {} }) },
      collectPublic: async () => {
        publicScans++;
        return { deals: parseOmvPromotion(html, url, now).deals, report: { pages: [{ status: 'ok', url }], rejected: [], pausesByHost: {} } };
      },
      readBenefits: async () => ({ deals: [], health: ++reads === 1 ? { status: 'provider-rate-limited', retryAt }
        : { status: 'authenticated-no-readable-offers', authenticated: true, readableOffers: 0 } }),
    });
    const first = await run(now);
    assert.equal(first.report.privateAccessPause.retryAt, retryAt);
    assert.equal(first.report.privateAccessPause.providerWaitRecorded, true);
    const during = await run('2026-11-05T18:00:00.000Z');
    assert.equal(during.report.authenticatedCoverage.status, 'provider-rate-limit-cooldown');
    assert.deepEqual(during.report.privateAccessPause, first.report.privateAccessPause);
    assert.equal(during.payload.deals.length, 3);
    assert.equal(reads, 1);
    const after = await run(retryAt);
    assert.equal(after.report.privateAccessPause, undefined);
    assert.equal(reads, 2);
    assert.equal(publicScans, 3);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('scraper writes visible partial coverage, complete candidate and pipeline report without auth claims', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'joe-omv-test-'));
  try {
    const result = await runJoeScraper({ now, outputDir: dir, sources: [], storageStatePath: path.join(dir, 'absent.json'), browserType: { launch: async () => ({ close: async () => {} }) }, collectPublic: async () => ({ deals: parseOmvPromotion(html, url, now).deals, report: { pages: [{ status: 'ok', url }], rejected: [], requests: 1, pausesByHost: {} } }) });
    assert.equal(result.payload.deals.length, 3);
    assert.equal(result.report.status, 'degraded');
    assert.equal(result.report.authenticatedCoverage.status, 'not-configured');
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'deal-pipeline-last-run-joe.json'))).status, 'completed-with-errors');
    execFileSync(process.execPath, ['scraper/build-deal-source-health.js'], { cwd: path.resolve('.'), env: { ...process.env, DEAL_HEALTH_DOCS_DIR: dir, SENTRY_DISABLED: '1' }, stdio: 'pipe' });
    const health = JSON.parse(fs.readFileSync(path.join(dir, 'deal-source-health.json')));
    assert(health.summary.pipelineRuns.completedWithErrors.includes('joe'));
    const source = health.sources.find(s => s.sourceKey === 'joe');
    assert(source.healthScore <= 50);
    assert(source.issues.some(issue => /jö-Zugriff/.test(issue)));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Captured 12 December status and public BILLA period, no cookies or response bodies.
function browserReplay(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'joe-browser-replay-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const storageStatePath = path.join(dir, 'fixture.json');
  fs.writeFileSync(storageStatePath, '{}');
  const calls = [];
  const run = async (at, { code = 429, billa = 200, partner = 429, retryAfter = '', empty = false } = {}) => {
    const browser = { close: async () => {}, newPage: async () => {
      const page = new EventEmitter();
      let actions = false;
      page.route = async pattern => {
        assert.match('https://www.joe-club.at/vorteile', pattern);
        assert.doesNotMatch('https://www.billa.at/', pattern);
      };
      page.goto = async url => {
        calls.push(new URL(url).pathname);
        actions = url.endsWith('/aktionen');
        const status = url.includes('/partner/') ? partner : billa;
        const response = { status: () => status, url: () => url, headers: () => ({ 'retry-after': retryAfter }) };
        page.emit('response', response);
        return response;
      };
      page.close = page.waitForTimeout = async () => {};
      page.evaluate = async () => actions ? { links: [],
        text: empty ? 'BILLA' : 'Extrem Aktion* Gültig von Donnerstag, 10.12. bis Mittwoch, 16.12.2026' }
        : [{ heading: 'jö Einkaufsbonus', text: 'jö Einkaufsbonus Für 100 Ös gibt es 1 Euro Vergünstigung.', links: [] }];
      return page;
    } };
    return runJoeScraper({ now: new Date(at), outputDir: dir, storageStatePath, browserType: { launch: async () => browser },
      collectPublic: async () => ({ deals: parseOmvPromotion(html, url, new Date(at)).deals, report: { pages: [] } }),
      readBenefits: async () => {
        calls.push('/vorteile');
        return { deals: [], health: { status: code === 429 ? 'provider-rate-limited' : code === 403 ? 'provider-access-denied' : 'authenticated-no-readable-offers',
          authenticated: code === 200, readableOffers: 0 } };
      } });
  };
  return { calls, run };
}

test('private refusal is checked first and suspends the two partner pages only, preserving public validity and IDs', async t => {
  const { calls, run } = browserReplay(t);
  const a = await run('2026-12-12T09:42:32.874Z');
  assert.deepEqual(calls, ['/vorteile', '/unsere-aktionen/aktionen', '/unsere-aktionen/jo-bonus-club-vorteile-billa']);
  assert.equal(a.report.privateAccessPause.retryAt, '2026-12-13T09:42:32.874Z');
  assert.equal(a.report.privateAccessPause.providerWaitRecorded, false);
  assert.deepEqual(a.report.sources.map(r => r.status), ['ok', 'ok', 'deferred', 'deferred']);
  assert.equal(a.report.newPendingCandidates, 5);
  const b = await run('2026-12-13T09:42:32.873Z');
  assert.equal(calls.filter(p => p === '/vorteile' || p.startsWith('/partner/')).length, 1);
  assert.equal(b.report.newPendingCandidates, 0);
  assert.equal(b.report.retainedPreviousDeals, 5);
  assert(b.payload.deals.every(d => d.isNew === false));
  const evidence = ({ id, pubDate, expires, discoveredAt }) => ({ id, pubDate, expires, discoveredAt });
  assert.deepEqual(b.payload.deals.map(evidence), a.payload.deals.map(evidence));
  const c = await run(b.report.privateAccessPause.retryAt, { code: 200, retryAfter: '172800' });
  assert.equal(calls.at(-1), '/partner/omv');
  assert.equal(c.report.sources[2].status, 'error');
  assert.equal(c.report.sources[2].httpStatus, 429);
  assert.equal(c.report.sources[3].status, 'deferred');
  assert.equal(c.report.privateAccessPause.retryAt, '2026-12-15T09:42:32.874Z');
  assert.equal(c.report.privateAccessPause.providerWaitRecorded, true);
  const d = await run('2026-12-15T09:42:32.873Z');
  assert.equal(d.report.authenticatedCoverage.status, 'provider-rate-limit-cooldown');
  assert.equal(calls.filter(p => p === '/vorteile').length, 2);
});

test('temporary BILLA hold preserves verified public rows, never extends expiry or invents an action', async t => {
  const { calls, run } = browserReplay(t);
  const first = await run('2026-12-16T08:00:00Z');
  const down = await run('2026-12-16T09:00:00Z', { billa: 503, retryAfter: '259200' });
  assert.equal(down.report.cachedBrowserCandidates, 2);
  assert.equal(down.report.newPendingCandidates, 0);
  assert.equal(down.report.sources[1].status, 'deferred');
  assert.equal(down.payload.deals.at(-1).lastCheckedAt, first.payload.deals.at(-1).lastCheckedAt);
  const midnight = await run('2026-12-16T23:00:00Z');
  assert.equal(midnight.report.expired.length, 1);
  assert.equal(midnight.report.cachedBrowserCandidates, 1);
  const late = await run('2026-12-18T08:00:00.001Z');
  assert.equal(late.report.cachedBrowserCandidates, 0);
  assert.equal(calls.filter(p => p.startsWith('/unsere-aktionen/')).length, 3);
  const clear = await run('2026-12-19T10:00:00Z', { empty: true });
  assert.equal(clear.report.sources[0].candidates, 0);
  assert(!clear.payload.deals.some(row => /Extrem Aktion/.test(row.title)));
});

test('an own API 429 preserves the longest Retry-After even when main navigation fails', async () => {
  const page = new EventEmitter();
  page.goto = async () => {
    for (const [host, seconds] of [['external.test', '864000'], ['api.joe-club.at', '172800'], ['www.joe-club.at', '15']]) {
      const request = { url: () => 'https://' + host + '/redacted', resourceType: () => 'xhr' };
      page.emit('response', { request: () => request, status: () => 429, headers: () => ({ 'retry-after': seconds }) });
    }
    throw Error('navigation failed');
  };
  const browser = { newContext: async () => ({ newPage: async () => page, close: async () => {} }) };
  const result = await readJoeBenefits(browser, undefined, { clock: () => +now });
  assert.equal(result.health.status, 'provider-rate-limited');
  assert.equal(result.health.retryAt, '2026-11-06T17:00:00.000Z');
  assert(!JSON.stringify(result).includes('redacted'));
});

test('repeated jö throttles back off across restarts without refreshing the pause on skipped runs', async t => {
  const { calls, run } = browserReplay(t);
  let at = '2026-12-12T08:00:00.000Z';
  for (const days of [1, 2, 4, 7, 7]) {
    const { report } = await run(at);
    const deadline = new Date(Date.parse(at) + days * 86400000).toISOString();
    assert.equal(report.privateAccessPause.retryAt, deadline);
    const reads = calls.filter(path => path === '/vorteile').length;
    const skip = await run(new Date(Date.parse(deadline) - 1));
    assert.deepEqual(skip.report.privateAccessPause, report.privateAccessPause);
    assert.equal(calls.filter(path => path === '/vorteile').length, reads);
    assert.deepEqual(skip.report.sources.map(row => row.status), ['ok', 'ok', 'deferred', 'deferred']);
    at = deadline;
  }
  const recovered = await run(at, { code: 200, partner: 200 });
  assert.equal(recovered.report.privateAccessPause, undefined);
  const next = await run(new Date(Date.parse(at) + 86400000));
  assert.equal(next.report.privateAccessPause.consecutiveRefusals, 1);
});

test('jö access denial pauses partner pages and respects a longer server deadline', async t => {
  const { calls, run } = browserReplay(t);
  const denied = await run('2026-12-12T08:00:00Z', { code: 403 });
  assert.equal(denied.report.privateAccessPause.reason, 'provider-access-denied');
  assert.equal(denied.report.privateAccessPause.retryAt, '2026-12-15T08:00:00.000Z');
  assert.ok(calls.every(path => !path.startsWith('/partner/')));
  const later = await run(denied.report.privateAccessPause.retryAt, { code: 200, partner: 403, retryAfter: '864000' });
  assert.equal(later.report.privateAccessPause.retryAt, '2026-12-25T08:00:00.000Z');
  assert.equal(later.report.sources[3].status, 'deferred');
});

test('only a refused document, script or API call indicates jö access denial', async () => {
  for (const resource of ['image', 'xhr', 'script']) {
    const page = new EventEmitter();
    page.goto = async () => {
      const request = { url: () => 'https://www.joe-club.at/example', resourceType: () => resource };
      page.emit('response', { request: () => request, status: () => 403, headers: () => ({}) });
      return null;
    };
    const browser = { newContext: async () => ({ newPage: async () => page, close: async () => {} }) };
    const result = await readJoeBenefits(browser, undefined, { clock: () => +now });
    assert.equal(result.health.status, resource === 'image' ? 'provider-unavailable' : 'provider-access-denied');
  }
});
