import assert from 'node:assert/strict';
import fs from 'node:fs';
import { load } from 'cheerio';
import { archiveReview, reviewDay, modifiedDay, revisedGuides } from './blog-archive-review.mjs';

const docs = new URL('../docs/', import.meta.url);
const read = file => fs.readFileSync(new URL(file, docs), 'utf8');
const index = load(read('blog/index.html'));
const map = load(read('sitemap.xml'), { xml: true });
const retired = new Set();
const referenceArchives = new Set();

assert.equal(Object.keys(archiveReview).length, 55);
assert.equal(revisedGuides.length, 19);
for (const [slug, decision] of Object.entries(archiveReview)) {
  const file = 'blog/' + slug + '.html';
  const canonical = 'https://freefinder.at/' + file;
  const entry = map('url').filter((_, node) => map(node).find('loc').text() === canonical);
  const card = index(`h2 a[href="${slug}.html"]`).closest('article');
  assert.ok(Date.parse(decision.expired) < Date.parse(reviewDay), slug);
  if (decision.remove) {
    retired.add(slug);
    // The promotion stays retired even when the old URL has a hand-written reference page.
    assert.equal(fs.existsSync(new URL(file, docs)), Boolean(decision.referenceArchive), slug);
    assert.equal(entry.length, 0, slug);
    assert.equal(index(`a[href="${slug}.html"], a[href="/${file}"]`).length, 0, slug);
    if (decision.referenceArchive) {
      referenceArchives.add(slug);
      const $ = load(read(file));
      assert.match($('meta[name=robots]').attr('content'), /\bnoindex\b/, slug);
      assert.equal($('meta[http-equiv="refresh"], script, [data-app-deal-link], [data-deal-expires]').length, 0, slug);
      assert.equal($('link[rel=canonical]').attr('href'), canonical, slug);
      assert.equal($('body.deal-is-expired main').length, 1, slug);
      assert.match($('.article-hero .eyebrow').text(), /Archiv.*beendet/i, slug);
      const links = $('.article-body nav a[href^="/"]').map((_, a) => $(a).attr('href')).get();
      assert.ok(links.length >= 1, `${slug} needs a link to a current guide or the deals page`);
      for (const href of links) {
        assert.ok(map('loc').toArray().some(node => map(node).text() === new URL(href, canonical).href), href);
      }
    }
    continue;
  }

  const guide = revisedGuides.find(item => item.slug === slug);
  const $ = load(read(file));
  assert.equal(card.length, 1, slug);
  assert.equal(card.attr('data-archive'), 'false', slug);
  assert.equal(card.attr('data-deal-expires'), '', slug);
  assert.equal(card.attr('data-topic'), decision.topic, slug);
  assert.equal(card.find('h2').text(), guide.title, slug);
  assert.equal(card.find('p').text(), guide.description, slug);
  assert.equal($('h1').text(), guide.title, slug);
  assert.equal($('meta[name=description]').attr('content'), guide.description, slug);
  assert.doesNotMatch($('title').text(), /Archiv|Aktion beendet/, slug);
  assert.equal($('body.deal-is-expired, main[data-deal-expires]:not([data-deal-expires=""]), [data-app-deal-link]').length, 0, slug);
  assert.equal($('link[rel=canonical]').attr('href'), canonical, slug);
  assert.equal(entry.length, 1, slug);
  assert.equal(entry.find('lastmod').text(), modifiedDay(slug), slug);
  const article = JSON.parse($('script[type="application/ld+json"]').text())['@graph'].find(n => n['@type'] === 'Article');
  assert.equal(article.datePublished, decision.published, slug);
  assert.equal(article.dateModified, modifiedDay(slug), slug);
  assert.equal(article.headline, guide.title, slug);
  assert.equal($('.article-body time').attr('datetime'), modifiedDay(slug), slug);
  const sources = $('#quelle').nextUntil('h2').find('a').map((_, a) => $(a).attr('href')).get();
  assert.ok(sources.length && sources.every(url => new URL(url).protocol === 'https:'), slug);
  assert.deepEqual(sources, guide.sources.map(([, href]) => href), slug);
  assert.ok(guide.sections.length >= 3, slug);
  for (const { body } of guide.sections) assert.ok($('.article-body').text().includes(body), slug);
}
assert.equal(retired.size, 36);
assert.equal(referenceArchives.size, 4);
const notFound = load(read('404.html'));
assert.match(notFound('meta[name=robots]').attr('content'), /\bnoindex\b/);
assert.equal(notFound('meta[http-equiv="refresh"], script').length, 0);
assert.equal(notFound('main a[href="/angebote-wien-heute.html"]').first().hasClass('nav-download'), true);
console.log('Archive review passed: 32 removed URLs, 4 unlisted references, 19 revised guides and the helpful 404 page.');
