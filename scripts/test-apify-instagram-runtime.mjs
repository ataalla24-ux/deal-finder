import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';

const source = new URL('../apify/instagram-vienna-food-offers/src/', import.meta.url);
const clock = Date.parse('2026-12-28T12:00:00.000Z');
const post = 'https://www.instagram.com/p/Fixture_12-a/';
const foreign = 'https://notinstagram.com/p/Fixture_12-a/';
const offer = 'Gratis Pizza in Wien gültig bis 31.12.2026';
const byline = (date, text = offer) => `5 likes, 2 comments - test on ${date}: "${text}"`;
const description = byline('December 27, 2026');
const published = '2026-12-27T14:37:00.000Z';
const direct = { seedAccounts: [], seedHashtags: [], seedPostUrls: [post] };

// Copy both production modules verbatim. Only the two external SDKs are
// replaced. No npm install, browser process, credentials or network needed.
const dir = await mkdtemp(join(tmpdir(), 'ff-instagram-'));
const moduleUrl = name => pathToFileURL(join(dir, name)).href;
after(async () => rm(dir, { recursive: true, force: true }));
before(async () => {
  await writeFile(join(dir, 'package.json'), '{"type":"module"}');
  for (const file of ['main.js', 'validity-utils.js']) await copyFile(new URL(file, source), join(dir, file));
  for (const name of ['apify', 'crawlee']) {
    const pkg = join(dir, 'node_modules', name);
    await mkdir(pkg, { recursive: true });
    await writeFile(join(pkg, 'package.json'), '{"type":"module","exports":"./index.js"}');
    await writeFile(join(pkg, 'index.js'), 'export * from "../../doubles.js";');
  }
  await writeFile(join(dir, 'doubles.js'), `
    export const log = { info() {}, warning() {} };
    export const Actor = { main: fn => fn(), createProxyConfiguration: async () => undefined };
    export const RequestQueue = {};
    export class PlaywrightCrawler { constructor(options) { return Actor.createCrawler(options); } }
  `);
});

// Execute the real browser-side extraction callback with a synthetic DOM.
function pageFor({ url = post, canonical = post, meta = description, og = '', publishedTime = '',
  time = '', body = '', ld = [], links = [] }, context) {
  const node = attributes => ({ getAttribute: name => attributes[name] ?? null, querySelector: () => null });
  const elements = {
    'meta[name="description"]': node({ content: meta }),
    'meta[property="og:description"]': node({ content: og }),
    'meta[property="article:published_time"]': node({ content: publishedTime }),
    'link[rel="canonical"]': node({ href: canonical }),
    'header a[href^="/"]': node({ href: '/test/' }),
    time: node({ datetime: time }),
  };
  const document = {
    title: 'Instagram', body: { innerText: body },
    querySelector: key => elements[key] ?? null,
    querySelectorAll: key => key === 'script[type="application/ld+json"]'
      ? ld.map(value => ({ textContent: JSON.stringify(value) }))
      : links.map(href => node({ href })),
  };
  const window = { location: { href: url }, scrollBy() {}, innerHeight: 640 };
  return {
    evaluate: fn => runInNewContext(`(${fn})()`, { document, window }),
    context: () => context, getByRole: () => ({ async click() {} }),
    async waitForSelector() {}, async waitForTimeout() {}, async reload() {}, async content() { return ''; },
  };
}

let runNumber = 0;
async function run(t, snapshot = {}, input = {}) {
  t.mock.timers.enable({ apis: ['Date'], now: clock });
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'));
  const { Actor, RequestQueue } = await import(moduleUrl('doubles.js'));
  const requests = [], rows = [], cookieWrites = [], values = {};
  Actor.getInput = async () => ({ ...direct, ...input });
  Actor.pushData = async item => rows.push(item);
  Actor.setValue = async (name, value) => { values[name] = value; };
  RequestQueue.open = async () => ({ async addRequest(req) { requests.push(req); } });
  Actor.createCrawler = options => ({
    options,
    async addRequests(batch) { requests.push(...batch); },
    async run() {
      assert.equal(this.options.launchContext.useIncognitoPages, true);
      assert.equal(this.options.persistCookiesPerSession, false);
      for (const request of requests) {
        const cookies = [];
        const page = pageFor(snapshot, {
          cookies: async () => cookies,
          async addCookies(batch) { cookieWrites.push(request.url); cookies.push(...batch); },
        });
        const context = { request, page, crawler: this };
        const gotoOptions = {};
        for (const hook of options.preNavigationHooks ?? []) await hook(context, gotoOptions);
        assert.equal(gotoOptions.waitUntil, 'domcontentloaded');
        await options.requestHandler(context);
      }
    },
  });
  // Each test starts a new invocation but shares the same installed doubles.
  await import(moduleUrl('main.js') + '?run=' + ++runNumber);
  assert.ok(values.SUMMARY, 'Actor must finish the run and record SUMMARY');
  return { requests, rows, cookieWrites, summary: values.SUMMARY };
}

for (const [label, snapshot, sourceName, expected] of [
  ['metadata only', {}, 'instagramMetaDescription', '2026-12-27T00:00:00.000Z'],
  ['unquoted metadata', { meta: description.replaceAll('"', '') }, 'instagramMetaDescription', '2026-12-27T00:00:00.000Z'],
  ['German byline', { meta: '5 Likes, 2 Kommentare - test am 27. Dezember 2026: ' + offer },
    'instagramMetaDescription', '2026-12-27T00:00:00.000Z'],
  ['Open Graph byline', { meta: '', og: description }, 'instagramMetaDescription', '2026-12-27T00:00:00.000Z'],
  ['article timestamp', { publishedTime: published }, 'meta.articlePublishedTime', published],
  ['time element', { time: published }, 'time.datetime', published],
  ['LD upload date', { ld: [{ uploadDate: published }], publishedTime: '2026-12-26T17:00:00Z' }, 'ldJson.uploadDate', published],
]) {
  test(`accepts Vienna offer on December 28 using ${label}`, async t => {
    const { rows, summary } = await run(t, snapshot);
    assert.deepEqual([summary.queuedPosts, summary.inspectedPosts, summary.acceptedDeals], [1, 1, 1]);
    assert.equal(rows.length, 1);
    const [item] = rows;
    assert.equal(item.accepted, true);
    assert.equal(item.postUrl, post);
    assert.equal(item.description, offer);
    assert.equal(item.postPublishedAt, expected);
    assert.equal(item.postPublishedAtSource, sourceName);
    assert.equal(item.validFrom, null);
    assert.equal(item.validUntil, '2026-12-31T23:59:59.999Z');
    assert.equal(item.explicitValidityDetected, true);
    assert.equal(item.stillValid, true);
    assert.equal(item.offerKind, 'free');
    assert.equal(item.viennaEvidence.type, 'postText');
  });
}

test('direct-only mode filters invalid seeds, deduplicates before the limit and sends no session cookies', async t => {
  const { requests, cookieWrites, summary, rows } = await run(t, {}, {
    sessionId: 'offline-fixture', maxPostsToInspect: 1,
    seedPostUrls: [foreign, 'https://www.instagram.com/p/bad!/extra/',
      post + '?utm_source=test', post, 'https://instagram.com/reels/Next_2/'],
  });
  assert.deepEqual(requests.map(req => [req.url, req.userData.sourceType]), [[post, 'direct']]);
  assert.equal(summary.seedPostUrls, 2);
  assert.equal(summary.inputCookieDiagnostics.hasProvidedSessionCookie, true);
  assert.deepEqual(cookieWrites, []);
  assert.equal(rows.length, 1);
});

test('a profile can discover an offer using the real source handler', async t => {
  const profile = 'https://www.instagram.com/test/';
  const { requests, rows, summary, cookieWrites } = await run(t, { links: [post, post + '?tracking=1'] },
    { seedAccounts: ['test'], seedPostUrls: [], sessionId: 'offline-fixture' });
  assert.deepEqual(requests.map(req => req.url), [profile, post]);
  assert.deepEqual(cookieWrites, [profile, post]);
  assert.equal(summary.sources[profile].accepted, 1);
  assert.equal(rows[0].sourceType, 'account');
});

test('ignores a foreign canonical when the loaded Instagram URL matches the requested post', async t => {
  const { rows } = await run(t, { canonical: foreign, url: post + '?tracking=1' });
  assert.deepEqual(rows.map(row => row.postUrl), [post]);
});

test('same shortcode survives an Instagram reel redirect and tracking parameters', async t => {
  const { rows } = await run(t, { canonical: '/test/reels/Fixture_12-a/?tracking=1' });
  assert.deepEqual(rows.map(row => [row.postUrl, row.postType]), [[post.replace('/p/', '/reel/'), 'reel']]);
});

test('request URL alone requires publication metadata and a caption', async t => {
  const { rows } = await run(t, { url: '', canonical: '' });
  assert.deepEqual(rows.map(row => row.postUrl), [post]);
});

for (const [name, snapshot, reason] of [
  ['redirect to a lookalike host', { url: foreign }, 'missingPostUrl'],
  ['foreign canonical without a matching loaded URL', { url: '', canonical: foreign }, 'missingPostUrl'],
  ['request URL without post data', { url: '', canonical: '', meta: '' }, 'missingPostUrl'],
  ['different canonical shortcode', { canonical: 'https://www.instagram.com/p/Other/' }, 'missingPostUrl'],
  ['different loaded shortcode', { url: 'https://www.instagram.com/p/Other/' }, 'missingPostUrl'],
  ['login redirect with stale canonical', { url: 'https://www.instagram.com/accounts/login/?next=/p/Fixture_12-a/' }, 'missingPostUrl'],
  ['challenge redirect', { url: 'https://www.instagram.com/challenge/' }, 'missingPostUrl'],
  ['impossible metadata date', { meta: byline('February 29, 2026') }, 'missingRealPostTimestamp'],
  ['no real timestamp', { meta: offer, publishedTime: 'not-a-date' }, 'missingRealPostTimestamp'],
  ['date in a caption instead of the byline', { meta: '5 likes, 2 comments - test: on December 27, 2026 ' + offer },
    'missingRealPostTimestamp'],
  ['future publication', { publishedTime: '2026-12-29T11:00:00Z' }, 'futurePostTimestamp'],
  ['expired offer', { meta: byline('December 27, 2026', offer.replace('31.12.', '27.12.')) }, 'expiredOrTooOld'],
  ['impossible offer date', { meta: byline('December 27, 2026', offer.replace('31.12.', '31.11.')) }, 'expiredOrTooOld'],
  ['generic page text', { meta: byline('December 27, 2026', 'Unser Test'), body: offer }, 'notVienna'],
]) {
  test(`rejects ${name} without publishing a deal`, async t => {
    const { summary, rows } = await run(t, snapshot);
    assert.equal(summary.inspectedPosts, 1);
    assert.equal(summary.acceptedDeals, 0);
    assert.equal(summary.rejectReasons[reason], 1, JSON.stringify(summary.rejectReasons));
    assert.deepEqual(rows, []);
  });
}

test('short LD caption retains an expiry supplied only in metadata', async t => {
  const { rows } = await run(t, { ld: [{ caption: 'Gratis Pizza in Wien', uploadDate: published }] });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].validUntil, '2026-12-31T23:59:59.999Z');
});

test('explicit empty lists never fall back to default accounts or hashtags', async t => {
  const { requests, summary } = await run(t, {}, { seedPostUrls: [] });
  assert.deepEqual(requests, []);
  assert.equal(summary.queuedPosts, 0);
  assert.equal(summary.inspectedPosts, 0);
});

test('the deployed input schema exposes every default field including direct post URLs', async () => {
  const actor = new URL('../', source);
  const read = async file => JSON.parse(await readFile(new URL(file, actor), 'utf8'));
  const config = await read('.actor/actor.json');
  const schema = await read('.actor/' + config.input);
  const defaults = await read('default-input.json');
  for (const [field, value] of Object.entries(defaults)) {
    const property = schema.properties[field];
    assert.ok(property, field);
    if (property.default !== undefined) assert.deepEqual(value, property.default);
  }
  assert.equal(schema.properties.seedPostUrls.editor, 'stringList');
  assert.equal(schema.properties.cookieString.isSecret, true);
  assert.equal(schema.properties.sessionId.isSecret, true);
});

test('hyphenated food names, euro prices and "bis zum" survive a New Year boundary', async t => {
  const text = 'Pizza-Fans aufgepasst! Vom 28.12.2026 bis zum 03.01.2027 gibt es alle Sorten um nur 8 € + Pepsi bei Abholung in 1110 Wien.';
  const { rows, summary } = await run(t, { meta: byline('December 27, 2026', text) });
  assert.equal(rows.length, 1, JSON.stringify(summary.rejectReasons));
  assert.equal(rows[0].offerKind, 'discount');
  assert.deepEqual(rows[0].matchedKeywords.foodDrink, ['pizza']);
  assert.equal(rows[0].validFrom, '2026-12-28T00:00:00.000Z');
  assert.equal(rows[0].validUntil, '2027-01-03T23:59:59.999Z');
});

test('a descriptive hyphen never converts sugar-free coffee into a free offer', async t => {
  const { rows, summary } = await run(t, { meta: byline('December 27, 2026', 'Sugar-free coffee in Wien') });
  assert.equal(rows.length, 0);
  assert.equal(summary.rejectReasons.noConcreteOfferSignal, 1);
});

test('Apify Form can omit empty arrays without enabling profile or hashtag discovery for direct URLs', async t => {
  const { requests } = await run(t, {}, { seedAccounts: undefined, seedHashtags: undefined });
  assert.deepEqual(requests.map(r => r.url), [post]);
});
