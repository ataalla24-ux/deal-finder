import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { load } from 'cheerio';
import { archiveReview, modifiedDay, revisedGuides } from './blog-archive-review.mjs';
import { verifyWeeklyPublic } from './verify-blog-weekly-public.mjs';

const read = file => fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const original = 'adventmarkt-remise-wien-gratis';
const fresh = 'wochenbeitrag-wien';
const article = slug => `/blog/${slug}.html`;

// Exercise the real generated layout. Only the in-memory responses and weekly state change.
function fixture() {
  const guide = revisedGuides.find(row => row.slug === original);
  const day = modifiedDay(original);
  const published = archiveReview[original].published;
  const html = read('docs' + article(original));
  const index = load(read('docs/blog/index.html'));
  const card = index(`h2 a[href="${original}.html"]`).closest('article');
  const xml = slug => `<url><loc>https://freefinder.at${article(slug)}</loc><lastmod>${day}</lastmod></url>`;
  const pages = {
    '/blog/': `<link rel="canonical" href="https://freefinder.at/blog/">${card}${card.toString().replaceAll(original, fresh)}`,
    '/sitemap.xml': `<urlset>${xml(original)}${xml(fresh)}${xml('unrelated')}</urlset>`,
    [article(original)]: html,
    [article(fresh)]: html.replaceAll(original, fresh).replace(`"datePublished":"${published}"`, `"datePublished":"${day}"`),
  };
  const state = {
    articles: { [fresh]: { ...guide, slug: fresh, published: day, modified: day },
      older: { ...guide, slug: 'older', published: '2025-01-01', modified: '2025-01-02' } },
    updates: { [original]: { modified: day, sections: guide.sections } },
  };
  const calls = [];
  const request = async (url, options) => {
    const { origin, pathname, search } = new URL(url);
    calls.push({ origin, pathname, search, options });
    return new Response(pages[pathname] || '', { status: pages[pathname] ? 200 : 404 });
  };
  return { pages, calls, state, request, day, published, guide, verify: opts =>
    verifyWeeklyPublic({ state, request, attempts: 1, ...opts }) };
}

test('no weekly activity performs no network request and does not claim publication', async () => {
  let calls = 0;
  const result = await verifyWeeklyPublic({ state: { articles: {}, updates: {} }, request: () => { calls++; } });
  assert.equal(calls, 0);
  assert.equal(result.status, 'no-weekly-publication');
  assert.equal(result.published, false);
});

test('one read per deployed document verifies a new guide and an archive revision for the latest day only', async () => {
  const f = fixture();
  const proof = await f.verify();
  assert.equal(proof.status, 'publicly-verified');
  assert.equal(proof.day, f.day);
  assert.deepEqual(f.calls.map(row => row.pathname).sort(), Object.keys(f.pages).sort());
  for (const { origin, search, options } of f.calls) {
    assert.equal(origin, 'https://freefinder.at');
    assert.match(search, /^\?weekly=[a-f0-9]{16}$/);
    assert.deepEqual(options.headers, { 'cache-control': 'no-cache' });
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal instanceof AbortSignal);
  }
  assert.ok(!JSON.stringify(proof).includes(f.guide.title));
});

test('stale article details, sources, metadata and hidden pages cannot confirm publication', async () => {
  const f = fixture(), file = article(original), html = f.pages[file];
  for (const [part, changed] of [
    ['body', html.replace(/(<h2 id="tipp-1">.*?<\/h2><p[^>]*>)/, '$1Alt ')],
    ['source', html.replace(f.guide.sources[0][1], 'https://example.invalid/')],
    ['canonical', html.replace('rel="canonical"', 'rel="other"')],
    ['robots', html.replace('index,follow', 'noindex,follow')],
    ['published', html.replace(`"datePublished":"${f.published}"`, `"datePublished":"${f.day}"`)],
    ['modified', html.replace(`"dateModified":"${f.day}"`, '"dateModified":"2020-01-01"')],
    ['schema', html.replace('"@graph"', 'invalid')],
  ]) {
    assert.notEqual(changed, html, part);
    f.pages[file] = changed;
    const result = await f.verify();
    assert.equal(result.published, false, part);
    assert.deepEqual(result.checks.filter(row => !row.verified).map(row => row.file), [file], part);
  }
});

test('expected revision is compared to weekly state, not just the original archive article', async () => {
  const f = fixture();
  f.state.updates[original].intro = 'Überarbeitete Einleitung';
  assert.equal((await f.verify()).published, false);
  const $ = load(f.pages[article(original)]);
  $('.hero-copy').text(f.state.updates[original].intro);
  f.pages[article(original)] = $.html();
  assert.equal((await f.verify()).published, true);
});

test('a stale preview or duplicate sitemap row fails even with a correct new article', async () => {
  const f = fixture(), key = '/blog/', index = f.pages[key];
  f.pages[key] = index.replace('data-archive="false"', 'data-archive="true"');
  assert.equal((await f.verify()).published, false);
  f.pages[key] = index;
  const sitemap = '/sitemap.xml', xml = f.pages[sitemap];
  f.pages[sitemap] = xml.replace(f.day, '2020-01-01');
  assert.equal((await f.verify()).published, false);
  f.pages[sitemap] = xml.replace('</urlset>', xml.match(/<url>.*?<\/url>/)[0] + '</urlset>');
  assert.equal((await f.verify()).published, false);
});

test('deployment lag retries a complete round, without logging response or error details', async () => {
  const f = fixture(), waits = [];
  let unavailable = true;
  const proof = await f.verify({ attempts: 4, wait: async delay => { waits.push(delay); unavailable = false; },
    request: async (url, opts) => unavailable ? new Response('private response', { status: 503 }) : f.request(url, opts) });
  assert.deepEqual(waits, [15000]);
  assert.equal(proof.attempt, 2);
  assert.equal(proof.published, true);
  let count = 0;
  const failed = await f.verify({ attempts: 100, wait: async () => {}, request: async () => {
    count++;
    throw Error('private response');
  } });
  assert.equal(count, 6 * Object.keys(f.pages).length);
  assert.equal(failed.status, 'publication-not-confirmed');
  assert.doesNotMatch(JSON.stringify(failed), /private response/);
  const blocked = await f.verify({ attempts: 99, maxDurationMs: 2000, wait: async () => assert.fail('deadline'),
    request: async (url, opts) => {
      const response = await f.request(url, opts);
      response.headers.set('x-robots-tag', 'googlebot: noindex');
      return response;
    } });
  assert.equal(blocked.published, false);
});

test('invalid input fails before making requests and the Pages check is independent of receipt commits', async () => {
  const f = fixture();
  f.state.articles['../private'] = f.state.articles[fresh];
  await assert.rejects(f.verify(), /invalid-weekly-entry/);
  assert.equal(f.calls.length, 0);
  const workflow = read('.github/workflows/server-blog-publication.yml');
  assert.match(workflow, /workflow_call:/);
  assert.match(workflow, /schedule:/);
  const caller = fs.readFileSync(new URL('../.github/workflows/pages-publication.yml', import.meta.url), 'utf8');
  assert.ok(caller.includes('uses: ./.github/workflows/server-blog-publication.yml'));
  assert.match(caller, /needs\.deploy\.outputs\.published == 'true'/);
  assert.match(workflow, /timeout-minutes: 2\s+run: node scripts\/verify-blog-weekly-public\.mjs/);
  assert.doesNotMatch(workflow, /secrets\./);
});
