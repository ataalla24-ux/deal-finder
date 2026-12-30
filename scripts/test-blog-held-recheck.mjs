import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { load } from 'cheerio';
import { archiveReview, reviewDay } from './blog-archive-review.mjs';
import { heldRecheckGuides } from './blog-backfill-20261105.mjs';
import { blogVisual } from './blog-visuals.mjs';
import { polishHtml } from './polish-website.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const review = JSON.parse(read('reviews/blog-held-recheck-2026-11-05.json'));
const coverage = JSON.parse(read('reviews/blog-coverage-2026-10-30.json'));
const index = load(read('docs/blog/index.html'));
const sitemap = load(read('docs/sitemap.xml'), { xml: true });
assert.equal(review.decisions.length, 19);
assert.equal(new Set(review.decisions.map(e => e.id)).size, 19);
assert.equal(review.decisions.filter(e => e.status === 'covered').length, 5);
assert.equal(review.decisions.filter(e => e.status === 'held').length, 14);
assert.equal(review.decisions.filter(e => e.id.startsWith('flight-')).length, 10);
assert.equal(heldRecheckGuides.length, 5);
assert.equal(heldRecheckGuides.flatMap(g => g.ids).length, 4);
const liveGuides = heldRecheckGuides.filter(g => !archiveReview[g.slug]?.remove);
for (const guide of heldRecheckGuides) {
  for (const id of guide.ids) assert.equal(coverage.entries.find(e => e.id === id)?.slug, guide.slug);
  assert.equal(fs.existsSync(path.join(root, 'docs/blog', `${guide.slug}.html`)), !archiveReview[guide.slug]?.remove, guide.slug);
}
for (const guide of liveGuides.filter(g => !archiveReview[g.slug])) {
  const file = `blog/${guide.slug}.html`;
  const html = read(`docs/${file}`);
  const q = load(html);
  assert.equal(q('h1').text(), guide.title);
  assert.ok(q('title').text().length <= 75);
  assert.ok(q('meta[name="description"]').attr('content').length <= 165);
  assert.equal(q('link[rel="canonical"]').attr('href'), `https://freefinder.at/${file}`);
  assert.equal(index(`.post-card h2 a[href="${guide.slug}.html"]`).length, 1);
  assert.equal(sitemap('loc').filter((_, e) => sitemap(e).text() === `https://freefinder.at/${file}`).length, 1);
  assert.equal(q('img.article-image').attr('src'), blogVisual(guide.slug).src);
  assert.match(q('img.article-image').attr('alt'), /^Symbolfoto:/);
  assert.equal(q('main').attr('data-deal-expires'), guide.expires || '');
  const graph = JSON.parse(q('script[type="application/ld+json"]').text())['@graph'];
  const article = graph.find(e => e['@type'] === 'Article');
  assert.equal(article.datePublished, '2026-11-05');
  assert.equal(article.dateModified, guide.modified);
  assert.ok(q('.article-body').text().split(/\s+/).length >= 300);
  for (const question of graph.find(e => e['@type'] === 'FAQPage').mainEntity) {
    assert.ok(q('.article-body').text().includes(question.name));
    assert.ok(q('.article-body').text().includes(question.acceptedAnswer.text));
  }
  if (guide.expires) {
    const expired = load(polishHtml(html, file, Date.parse(guide.expires) + 1000));
    assert.match(expired('title').text(), /Archiv/);
    assert.equal(expired('[data-deal-status-banner][hidden]').length, 0);
  }
}
const text = slug => load(read(`docs/blog/${slug}.html`))('.article-body').text();
assert.match(text('fat-monk-dc-tower-wien-lieferando-rabatt'), /8,94 statt 14,90/);
assert.match(text('fat-monk-dc-tower-wien-lieferando-rabatt'), /Lieferando\+-Stufe/);
const marden = text('marden-wien-1120-lieferando-super-deals');
assert.doesNotMatch(marden, /7,77|11,10|8,68|12,40|13,93|19,90/);
assert.match(marden, /10\. Dezember 2026/);
assert.match(marden, /30 % auf ausgewählte Produkte für Lieferung/);
assert.match(marden, /keine aktuellen Einzelpreise oder vollständige Produktauswahl/);
assert.match(marden, /Keine neue Quellenabfrage vom 11\. Dezember/);
assert.ok(archiveReview['brille24-novlens-50-prozent-glaeser-oesterreich'].remove);
assert.match(text('urfa-wien-huhn-steak-sandwich-350'), /bestätigt Aktionen allgemein, nicht erneut jeden Einzelpreis/);
const wolt = text('wolt-7-euro-neukunden-wien-aida-honu');
assert.match(load(read('docs/blog/wolt-7-euro-neukunden-wien-aida-honu.html'))('.hero-copy').text(), /nur für neue Nutzer mit lokaler Telefonnummer/);
assert.match(wolt, /nicht mit anderen Aktionen kombinierbar/);
assert.match(wolt, /früher notierte Honu-Angebot mit fünf Euro.*nicht als weiterhin gültig/);
assert.match(wolt, /2\. Dezember 2026.*Honu Tiki Bowls.*Five Guys Graben/s);
assert.match(wolt, /nicht die Teilnahme von AIDA Neubaugasse/);
assert.match(wolt, /9 € vor Gebühren/);
assert.match(wolt, /Bestandskunden/);
assert.match(wolt, /ohne öffentlichen Textcode/);
for (const id of ['g2-awsiz4', 'g2-ezkkws']) {
  const entry = review.decisions.find(e => e.id === id);
  assert.equal(entry.status, 'held', 'A related current offer does not verify the old exact claim');
  assert.equal(entry.relatedSlug, 'wolt-7-euro-neukunden-wien-aida-honu');
}
const mcdSlug = 'mcdonalds-chicken-mcnuggets-1plus1-oesterreich';
const mcd = load(read(`docs/blog/${mcdSlug}.html`));
const article = JSON.parse(mcd('script[type="application/ld+json"]').text())['@graph'].find(e => e['@type'] === 'Article');
assert.equal(article.datePublished, '2026-10-30');
assert.equal(article.dateModified, reviewDay);
assert.match(mcd('.hero-copy').text(), /November 2026 sind vorbei/);
assert.match(mcd('.article-body').text(), /6er-Packungen.*60 Prozent.*20er-Box.*9er-Packungen.*90 Prozent/s);
assert.match(mcd('.article-body').text(), /QR-Code.*McDrive.*foodora.*Gebühren/s);
assert.equal(mcd('body').hasClass('deal-is-expired'), false);
assert.equal(index(`.post-card h2 a[href="${mcdSlug}.html"]`).length, 1);
assert.equal(review.decisions.find(e => e.id === 'fc4g-rw3rck').slug, mcdSlug);

fs.mkdirSync(path.join(root, 'tmp'), { recursive: true });
const fixture = fs.mkdtempSync(path.join(root, 'tmp', 'blog-held-recheck-'));
try {
  for (const file of ['scripts/original-deal-photo.mjs', 'scripts/deal-photo-contract.mjs', 'scraper/deal-image-subject.js','scraper/owner-gallery-offers.js','scraper/product-photo-evidence.js','scraper/reviewed-product-assets.js','scraper/offer-photo-scope.js','scraper/deal-enrichment-state.js','scraper/owned-catalog-photos.js', 'scripts/server-blog-content.mjs', 'scripts/generate-topic-guides.mjs', 'scripts/polish-website.mjs', 'scripts/blog-visuals.mjs', 'scripts/blog-photo-catalog.mjs', 'scripts/deal-photos.mjs', 'scripts/blog-backfill-20261018.mjs', 'scripts/blog-backfill-20261030.mjs', 'scripts/blog-backfill-20261105.mjs', 'scripts/blog-backfill-20261120.mjs', 'scripts/blog-district-guides.mjs', 'scripts/blog-vienna-guides.mjs',
    'scripts/blog-archive-review.mjs', 'scripts/blog-archive-20261227.json', 'reviews/blog-weekly-state.json', 'scripts/restaurant-guides.mjs',
    'scripts/savings-guides.mjs', 'scripts/seasonal-guides.mjs', 'reviews/deal-guides.json', 'docs/blog/index.html', 'docs/sitemap.xml']) {
    fs.mkdirSync(path.dirname(path.join(fixture, file)), { recursive: true });
    fs.copyFileSync(path.join(root, file), path.join(fixture, file));
  }
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(fixture, 'node_modules'), 'dir');
  fs.writeFileSync(path.join(fixture, 'docs/deals.json'), 'unchanged-feed-sentinel');
  const slugs = [...liveGuides.map(g => g.slug), mcdSlug];
  const comparisonTime = Math.max(Date.parse(reviewDay), ...slugs.map(slug => {
    const expiry = load(read(`docs/blog/${slug}.html`))('main').attr('data-deal-expires');
    return expiry ? Date.parse(expiry) : 0;
  })) + 1000;
  for (let pass = 0; pass < 2; pass++) {
    execFileSync(process.execPath, [path.join(fixture, 'scripts/generate-topic-guides.mjs'), ...slugs], { env: { ...process.env, SEO_NOW: new Date(comparisonTime).toISOString() } });
    for (const slug of slugs) assert.equal(fs.readFileSync(path.join(fixture, 'docs/blog', `${slug}.html`), 'utf8'), polishHtml(read(`docs/blog/${slug}.html`), `blog/${slug}.html`, comparisonTime));
    assert.equal(fs.readFileSync(path.join(fixture, 'docs/deals.json'), 'utf8'), 'unchanged-feed-sentinel');
    assert.equal(fs.readFileSync(path.join(fixture, 'reviews/deal-guides.json'), 'utf8'), read('reviews/deal-guides.json'));
  }
} finally { fs.rmSync(fixture, { recursive: true, force: true }); }
console.log('Held-deal recheck PASS: 19 decisions, 4 continuing guides, 1 retirement, McDonalds update, honest partial coverage, dates, photos, sources and isolated regeneration.');
