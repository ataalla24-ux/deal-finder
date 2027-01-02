import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { load } from 'cheerio';
import { polishHtml } from './polish-website.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const published = file => fs.readFileSync(path.join(root, file), 'utf8');
const burger = 'burgerista-westfield-club-menue-wien-donauzentrum';
const ended = ['alleewirt-schnitzel-1plus1-wien', 'ganesha-10-euro-gutschein-50-euro-wien'];
const slugs = [burger, ...ended, 'guenstig-essen-wien', 'donaustadt-1220-wien-angebote'];
const lastSecond = '2026-12-31T23:59:59+01:00';
const january = '2027-01-01T00:00:00+01:00';
const schema = $ => JSON.parse($('script[type="application/ld+json"]').first().text())['@graph'];
const article = $ => schema($).find(item => item['@type'] === 'Article');
const ids = $ => $('[id]').map((_, el) => $(el).attr('id')).get().sort();
function checkFaq($) {
  const faq = schema($).find(item => item['@type'] === 'FAQPage');
  if (!faq) return;
  const visible = $('#faq').nextUntil('h2').filter('h3').map((_, el) =>
    [$(el).text(), $(el).next('p').text()]).get();
  assert.deepEqual(faq.mainEntity.flatMap(item => [item.name, item.acceptedAnswer.text]), visible);
}
// The published pages may already be archived. Archive formatting is one-way,
// so replay the original guide sources at the last valid second in isolation.
const originals = new Map();
const read = file => originals.get(file);
const checkedAt = Date.now();
// Rebuild the public entry points with the real generator under both clocks.
const tempRoot = path.join(root, 'tmp');
fs.mkdirSync(tempRoot, { recursive: true });
const fixture = fs.mkdtempSync(path.join(tempRoot, 'year-rollover-'));
try {
  const files = ['scripts/original-deal-photo.mjs', 'scripts/deal-photo-contract.mjs', 'scraper/deal-image-subject.js',
    'scraper/owner-gallery-offers.js', 'scraper/product-photo-evidence.js', 'scraper/reviewed-product-assets.js',
    'scraper/offer-photo-scope.js', 'scraper/deal-enrichment-state.js', 'scraper/owned-catalog-photos.js',
    'scripts/server-blog-content.mjs', 'scripts/generate-topic-guides.mjs', 'scripts/polish-website.mjs',
    'scripts/blog-visuals.mjs', 'scripts/blog-photo-catalog.mjs', 'scripts/deal-photos.mjs',
    'scripts/blog-backfill-20261018.mjs', 'scripts/blog-backfill-20261030.mjs', 'scripts/blog-backfill-20261105.mjs',
    'scripts/blog-backfill-20261120.mjs', 'scripts/blog-district-guides.mjs', 'scripts/blog-vienna-guides.mjs',
    'scripts/blog-archive-review.mjs', 'scripts/blog-archive-20261227.json', 'scripts/restaurant-guides.mjs',
    'scripts/savings-guides.mjs', 'scripts/seasonal-guides.mjs', 'reviews/blog-weekly-state.json',
    'reviews/deal-guides.json', 'docs/sitemap.xml', 'docs/blog/index.html',
    ...slugs.map(slug => 'docs/blog/' + slug + '.html')];
  if (fs.existsSync(path.join(root, 'reviews/server-blog-publications.json'))) files.push('reviews/server-blog-publications.json');
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(fixture, file)), { recursive: true });
    fs.copyFileSync(path.join(root, file), path.join(fixture, file));
  }
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(fixture, 'node_modules'), 'dir');
  // Ganesha's manually maintained card is preserved by the generator. Restore
  // its two pre-archive labels only in the temporary index, retaining its deadline.
  const indexFile = path.join(fixture, 'docs/blog/index.html');
  const index = load(published('docs/blog/index.html'));
  const ganesha = index('h2 a[href="ganesha-10-euro-gutschein-50-euro-wien.html"]').closest('.post-card');
  assert.equal(ganesha.attr('data-deal-expires'), lastSecond);
  if (ganesha.attr('data-archive') === 'true') {
    ganesha.removeClass('is-expired').attr('data-archive', 'false');
    ganesha.find('.topic-label').text('Restaurant · 10 Euro Rabatt');
    ganesha.find('.post-card-body > a').text('Deal und Bedingungen lesen');
    fs.writeFileSync(indexFile, index.html());
  }
  const publicIndex = load(polishHtml(published('docs/blog/index.html'), 'blog/index.html', checkedAt));
  for (const day of [lastSecond, january]) {
    execFileSync(process.execPath, [path.join(fixture, 'scripts/generate-topic-guides.mjs'), ...slugs],
      { env: { ...process.env, SEO_NOW: day } });
    if (day === lastSecond) {
      for (const slug of [...slugs, 'index']) {
        const file = 'docs/blog/' + slug + '.html';
        originals.set(file, fs.readFileSync(path.join(fixture, file), 'utf8'));
      }
    }
    for (const slug of slugs) {
      const file = 'blog/' + slug + '.html';
      assert.equal(fs.readFileSync(path.join(fixture, 'docs', file), 'utf8'),
        polishHtml(read('docs/' + file), file, Date.parse(day)), slug + ': real clocked regeneration');
    }
    const rebuiltIndex = load(fs.readFileSync(indexFile, 'utf8'));
    const expectedIndex = load(polishHtml(read('docs/blog/index.html'), 'blog/index.html', Date.parse(day)));
    for (const slug of slugs) {
      const card = 'h2 a[href="' + slug + '.html"]';
      assert.equal(rebuiltIndex(card).closest('.post-card').toString(), expectedIndex(card).closest('.post-card').toString(),
        slug + ': normalized index card survives the real rebuild');
    }
  }
  // Keep the checked-in pages and cards under test even after later deals end.
  const replayedIndex = load(polishHtml(read('docs/blog/index.html'), 'blog/index.html', checkedAt));
  for (const slug of slugs) {
    const file = 'blog/' + slug + '.html';
    assert.equal(polishHtml(published('docs/' + file), file, checkedAt),
      polishHtml(read('docs/' + file), file, checkedAt), slug + ': published guide');
    const card = 'h2 a[href="' + slug + '.html"]';
    assert.equal(publicIndex(card).closest('.post-card').toString(),
      replayedIndex(card).closest('.post-card').toString(), slug + ': published card');
  }
  assert.equal(fs.existsSync(path.join(fixture, 'docs/deals.json')), false, 'No feed mutation');
} finally {
  fs.rmSync(fixture, { recursive: true, force: true });
}
for (const day of [lastSecond, january]) {
  const now = Date.parse(day);
  const index = load(polishHtml(read('docs/blog/index.html'), 'blog/index.html', now));
  for (const slug of [burger, ...ended]) {
    const file = 'blog/' + slug + '.html';
    const original = load(read('docs/' + file));
    const rendered = polishHtml(read('docs/' + file), file, now);
    const $ = load(rendered);
    const expired = day === january && slug !== burger;
    const expires = slug === burger ? '2027-12-31T23:59:59+01:00' : lastSecond;
    const card = index('h2 a[href="' + slug + '.html"]').closest('.post-card');
    assert.equal($('main').attr('data-deal-expires'), expires, slug);
    assert.equal(card.attr('data-deal-expires'), expires, slug);
    assert.equal($('body').hasClass('deal-is-expired'), expired, slug + ':' + day);
    assert.equal($('[data-deal-status-banner]:not([hidden])').length, expired ? 1 : 0);
    assert.equal(card.attr('data-archive'), String(expired));
    assert.equal(card.hasClass('is-expired'), expired);
    assert.equal(article($).datePublished, article(original).datePublished);
    assert.equal(article($).dateModified, article(original).dateModified);
    assert.deepEqual(ids($), ids(original), 'Keep historical anchors');
    assert.equal($('.article-body').text(), original('.article-body').text(), 'Keep historical terms');
    if (expired) assert.match(article($).description, /beendet/);
    checkFaq($);
    assert.equal(polishHtml(rendered, file, now), rendered, 'Stable archive rendering');
  }
}
for (const day of [lastSecond, january]) {
  const lunch = load(polishHtml(read('docs/blog/guenstig-essen-wien.html'), 'blog/guenstig-essen-wien.html', Date.parse(day)));
  const burgerParagraph = lunch('[id="1220"]').next('p');
  assert.equal(burgerParagraph.attr('data-valid-through'), '2027-12-31T23:59:59+01:00');
  assert.equal(burgerParagraph.find('.ended-label').length, 0, 'BURGERISTA survives New Year');
  for (const district of ['1060', '1010', '1210']) {
    const oldOffer = lunch('[id="' + district + '"]').next('p');
    assert.equal(oldOffer.attr('data-valid-through'), lastSecond, 'Do not extend unrelated 2026 offers');
    assert.equal(oldOffer.find('.ended-label').length, day === january ? 1 : 0);
  }
  const $ = load(polishHtml(read('docs/blog/donaustadt-1220-wien-angebote.html'), 'blog/donaustadt-1220-wien-angebote.html', Date.parse(day)));
  const coupon = $('[data-valid-through="' + lastSecond + '"]');
  assert.equal(coupon.length, 1);
  assert.equal(coupon.find('.ended-label').length, day === january ? 1 : 0);
  assert.equal($('body').hasClass('deal-is-expired'), false, 'Mixed district guide remains available');
  assert.match($('#faq').nextUntil('h2').text(), /31\. Dezember 2026.*Jänner 2027.*geschlossen.*Verlängerung ist nicht bestätigt/s);
  assert.match($('meta[name="description"]').attr('content'), /31\.12\.2026.*Jänner 2027 geschlossen/);
  checkFaq($);
}

console.log('New Year: BURGERISTA 2027, genuine 2026 expiries, dated district FAQ/schema and real regeneration passed.');
