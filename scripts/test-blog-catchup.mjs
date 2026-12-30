import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { load } from 'cheerio';
import { archiveReview, modifiedDay, originalGuides, revisedGuides } from './blog-archive-review.mjs';
import { catchupGuides } from './blog-backfill-20261030.mjs';
import { blogVisual } from './blog-visuals.mjs';
import { polishHtml } from './polish-website.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const index = load(read('docs/blog/index.html'));
const sitemap = load(read('docs/sitemap.xml'), { xml: true });
const review = JSON.parse(read('reviews/blog-coverage-2026-10-30.json'));
assert.equal(new Set(review.entries.map(e => e.id)).size, review.entries.length);
assert.ok(review.entries.every(e => e.status === 'covered' ? e.slug : e.reason));
assert.ok(review.entries.filter(e => e.id.startsWith('flight-')).every(e => e.status === 'held'));
assert.equal(review.entries.filter(e => e.status === 'informational-not-promotion').length, 4);
assert.equal(review.entries.find(e => e.id === 'g2-3dn8v3').status, 'held');
assert.equal(new Set(catchupGuides.map(g => g.slug)).size, catchupGuides.length);
const liveGuides = catchupGuides.filter(g => !archiveReview[g.slug]?.remove);
for (const guide of catchupGuides) {
  for (const id of guide.ids) assert.equal(review.entries.find(e => e.id === id)?.slug, guide.slug);
  assert.equal(fs.existsSync(path.join(root, 'docs/blog', `${guide.slug}.html`)), !archiveReview[guide.slug]?.remove || Boolean(archiveReview[guide.slug].referenceArchive), guide.slug);
}
for (const guide of liveGuides.filter(g => !archiveReview[g.slug])) {
  const file = `blog/${guide.slug}.html`;
  const html = read(`docs/${file}`);
  const $ = load(html);
  assert.equal($('h1').text(), guide.title);
  assert.ok($('title').text().length <= 75);
  assert.ok($('meta[name="description"]').attr('content').length <= 165);
  assert.equal($('link[rel="canonical"]').attr('href'), `https://freefinder.at/${file}`);
  assert.equal(index(`.post-card h2 a[href="${guide.slug}.html"]`).length, 1);
  assert.equal(sitemap('loc').filter((_, e) => sitemap(e).text() === `https://freefinder.at/${file}`).length, 1);
  assert.equal($('img.article-image').attr('src'), blogVisual(guide.slug).src);
  assert.match($('img.article-image').attr('alt'), /^Symbolfoto:/);
  assert.equal($('.article-body > picture source[type="image/webp"]').length, 1);
  assert.equal($('main').attr('data-deal-expires'), guide.expires || '');
  assert.ok($('#quelle').next('p').find('a[data-track="deal_outbound"]').length === 1);
  const graph = JSON.parse($('script[type="application/ld+json"]').text())['@graph'];
  const article = graph.find(e => e['@type'] === 'Article');
  assert.equal(article.datePublished, '2026-10-30', 'Do not backdate catch-up posts');
  assert.equal(article.dateModified, guide.modified);
  for (const q of graph.find(e => e['@type'] === 'FAQPage').mainEntity) {
    assert.ok($('.article-body').text().includes(q.name));
    assert.ok($('.article-body').text().includes(q.acceptedAnswer.text));
  }
  if (guide.expires) {
    const expired = load(polishHtml(html, file, Date.parse(guide.expires) + 1000));
    assert.match(expired('title').text(), /Archiv/);
    assert.equal(expired('[data-deal-status-banner][hidden]').length, 0);
  }
}
const body = slug => load(read(`docs/blog/${slug}.html`))('.article-body').text();
// Check the persisted copy before using the live HTML as a regeneration fixture.
for (const guide of revisedGuides) {
  const page = load(read('docs/blog/' + guide.slug + '.html'));
  assert.equal(page('.hero-copy').text(), guide.intro, guide.slug);
  assert.equal(page('meta[name=description]').attr('content'), guide.description, guide.slug);
  assert.equal(page('#quelle + p time').attr('datetime'), modifiedDay(guide.slug), guide.slug);
  const sections = page('h2[id^="tipp-"]').toArray().map(node => {
    const paragraph = page(node).next('p');
    return [page(node).text(), paragraph.text(), paragraph.attr('data-valid-through')];
  });
  assert.deepEqual(sections, guide.sections.map(s => [s.heading, s.body, s.validThrough]), guide.slug);
}
const ikeaSlug = 'ikea-kindermenue-gratis-family-wien';
const ikea = load(read('docs/blog/' + ikeaSlug + '.html'));
const winterOffer = originalGuides.find(g => g.slug === ikeaSlug).sections.filter(s => s.validThrough);
assert.deepEqual(winterOffer.map(s => s.validThrough), Array(2).fill('2027-01-09T23:59:59+01:00'));
assert.match(winterOffer[0].body, /18\. Dezember 2026 bis 9\. Jänner 2027.*4,99 €.*höchstens zwölf Jahre/s);
assert.match(winterOffer[1].body, /zweiten Kinderteller selbst.*15,98 € für vier Teller/s);
if (modifiedDay(ikeaSlug) > winterOffer[0].validThrough.slice(0, 10)) {
  assert.equal(ikea('[data-valid-through]').length, 0);
  assert.match(ikea('.hero-copy').text(), /endete am 9\. Jänner 2027/);
  assert.match(ikea('#tipp-1 + p').text(), /9\. Jänner 2027 gab es.*bis zwölf Jahre.*4,99 €/s);
  assert.match(ikea('#tipp-2 + p').text(), /blieb der zweite Kinderteller kostenpflichtig.*15,98 €/s);
} else {
  assert.deepEqual(ikea('[data-valid-through]').toArray().map(node => ikea(node).text()), winterOffer.map(s => s.body));
}
assert.match(body('food-up-pizza-790-wien-1030'), /Bei ihr sind Pommes und Getränk.*nicht als inklusive/);
const haikkySlug = 'haikky-eroeffnung-gratis-essen-wien-1-november';
const haikky = body(haikkySlug);
const haikkyPage = load(read('docs/blog/' + haikkySlug + '.html'));
assert.match(haikkyPage('.hero-copy').text(), /Pius-Parsch-Platz 5.*täglich von 11 bis 22 Uhr/);
assert.equal(haikkyPage('a[href="tel:+436645127534"]').text(), '+43 664 5127534');
assert.equal(haikkyPage('a[href="https://www.instagram.com/haikky.wien/"]').length, 1);
assert.match(haikky, /19,90 € waren ein Aktionspreis bis 1. November 2026/);
assert.match(haikky, /1\. November 2026.*einmalige Eröffnungsaktion/s);
assert.match(originalGuides.find(g => g.slug === haikkySlug).sections[3].body,
  /Zushi Market.*16,90 €.*ausschließlich für die beiden Lokale am Handelskai/s);
assert.match(haikky, /Zushi Market.*beim Running Zushi.*ausschließlich für die beiden Lokale am Handelskai/s);
assert.match(body('papa-duck-pizza-donnerstag-1plus1-wien'), /Follow-Voraussetzung.*nicht ungeprüft/);
assert.ok(archiveReview['about-you-outlet-rabatt-oesterreich'].remove);
const nordsee = body('nordsee-coupons-wien');
assert.match(nordsee, /5\. Jänner 2027/);
assert.match(nordsee, /Classic Fish Burger.*30\. November 2026 abgelaufen/);
assert.doesNotMatch(nordsee, /13,49/);
assert.match(nordsee, /Autobahnraststätten.*ausgeschlossen/);
for (const id of ['power-food-eca409ce31f3', 'power-food-fea2efd7d1c2']) assert.equal(review.entries.find(e => e.id === id)?.slug, 'nordsee-coupons-wien');

fs.mkdirSync(path.join(root, 'tmp'), { recursive: true });
const fixture = fs.mkdtempSync(path.join(root, 'tmp', 'blog-catchup-'));
try {
  for (const file of ['scripts/original-deal-photo.mjs', 'scripts/deal-photo-contract.mjs', 'scraper/deal-image-subject.js','scraper/owner-gallery-offers.js','scraper/product-photo-evidence.js','scraper/reviewed-product-assets.js','scraper/offer-photo-scope.js','scraper/deal-enrichment-state.js','scraper/owned-catalog-photos.js', 'scripts/server-blog-content.mjs', 'scripts/generate-topic-guides.mjs', 'scripts/polish-website.mjs', 'scripts/blog-visuals.mjs', 'scripts/blog-photo-catalog.mjs', 'scripts/deal-photos.mjs', 'scripts/blog-backfill-20261018.mjs', 'scripts/blog-backfill-20261030.mjs', 'scripts/blog-backfill-20261105.mjs', 'scripts/blog-backfill-20261120.mjs', 'scripts/blog-district-guides.mjs', 'scripts/blog-vienna-guides.mjs',
    'scripts/blog-archive-review.mjs', 'scripts/blog-archive-20261227.json', 'reviews/blog-weekly-state.json', 'scripts/restaurant-guides.mjs',
    'scripts/savings-guides.mjs', 'scripts/seasonal-guides.mjs', 'reviews/deal-guides.json', 'docs/blog/index.html', 'docs/sitemap.xml']) {
    fs.mkdirSync(path.dirname(path.join(fixture, file)), { recursive: true });
    fs.copyFileSync(path.join(root, file), path.join(fixture, file));
  }
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(fixture, 'node_modules'), 'dir');
  fs.writeFileSync(path.join(fixture, 'docs/deals.json'), 'unchanged-feed-sentinel');
  const generator = path.join(fixture, 'scripts/generate-topic-guides.mjs');
  const removed = Object.keys(archiveReview).filter(slug => archiveReview[slug].remove);
  assert.throws(() => execFileSync(process.execPath, [generator, ...removed], { stdio: 'pipe' }),
    error => error.stderr.toString().includes('Unknown guides: ' + removed.join(', ')),
    'All retired URLs must be rejected before the generator writes any pages');
  const slugs = new Set([...liveGuides, ...revisedGuides].map(g => g.slug));
  const args = [generator, ...slugs];
  const comparisonTime = Math.max(...revisedGuides.map(g => Date.parse(modifiedDay(g.slug))), ...liveGuides.flatMap(guide =>
    [guide.published, guide.modified, guide.expires].filter(Boolean).map(value => Date.parse(value)))) + 1000;
  assert.ok(Number.isFinite(comparisonTime), 'Curated guide dates must be valid');
  const env = { ...process.env, SEO_NOW: new Date(comparisonTime).toISOString() };
  for (let pass = 0; pass < 2; pass++) {
    execFileSync(process.execPath, args, { env });
    for (const slug of slugs) {
      const file = `blog/${slug}.html`;
      assert.equal(fs.readFileSync(path.join(fixture, 'docs', file), 'utf8'),
        polishHtml(read(`docs/${file}`), file, comparisonTime), file);
    }
    assert.equal(fs.readFileSync(path.join(fixture, 'docs/deals.json'), 'utf8'), 'unchanged-feed-sentinel');
  }
} finally { fs.rmSync(fixture, { recursive: true, force: true }); }
console.log(`Catch-up checks passed: ${liveGuides.length} catch-up articles, archive review, source caveats, exact IDs, publication dates, photos, expiry and isolated regeneration.`);
