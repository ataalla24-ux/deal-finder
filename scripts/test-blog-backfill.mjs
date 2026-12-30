import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { load } from 'cheerio';
import { archiveReview, modifiedDay, originalGuides, revisedGuides } from './blog-archive-review.mjs';
import { backfillGuides } from './blog-backfill-20261018.mjs';
import { polishHtml } from './polish-website.mjs';
import { blogVisual } from './blog-visuals.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const report = JSON.parse(read('reviews/blog-backfill-2026-10-18.json'));
const index = load(read('docs/blog/index.html'));
const sitemap = load(read('docs/sitemap.xml'), { xml: true });
const ids = [...Object.keys(report.existingCoverage), ...backfillGuides.flatMap(g => g.ids), ...report.deferred.map(d => d.id)];
assert.equal(new Set(ids).size, ids.length, 'Every reviewed feed entry has exactly one disposition');
assert.equal(ids.length, report.totalFeedEntries);
assert.equal(backfillGuides.filter(g => !g.updateExisting).length, report.newArticles);
assert.equal(backfillGuides.filter(g => !g.updateExisting).flatMap(g => g.ids).length, report.newArticleDealIds);
assert.equal(backfillGuides.filter(g => g.updateExisting).length, report.updatedArticles);
// The historical ledger still accounts for every feed item after URL retirement.
for (const slug of [...Object.values(report.existingCoverage), ...backfillGuides.map(g => g.slug)]) {
  assert.equal(fs.existsSync(path.join(root, 'docs/blog', `${slug}.html`)), !archiveReview[slug]?.remove || Boolean(archiveReview[slug].referenceArchive), slug);
}
const liveGuides = backfillGuides.filter(g => !archiveReview[g.slug]?.remove);

for (const guide of liveGuides.filter(g => !archiveReview[g.slug])) {
  const filename = `blog/${guide.slug}.html`;
  const html = read(`docs/${filename}`);
  const $ = load(html);
  const canonical = `https://freefinder.at/${filename}`;
  assert.equal($('h1').text(), guide.title);
  assert.equal($('link[rel="canonical"]').attr('href'), canonical);
  assert.ok($('title').text().length <= 75);
  assert.ok($('meta[name="description"]').attr('content').length <= 165);
  assert.equal($('main').attr('data-deal-expires'), guide.expires || '');
  assert.equal(index(`.post-card h2 a[href="${guide.slug}.html"]`).length, 1);
  assert.equal(index(`.post-card h2 a[href="${guide.slug}.html"]`).closest('article').attr('data-topic'), guide.topic);
  assert.equal(sitemap('url').filter((_, node) => sitemap(node).find('loc').text() === canonical).length, 1);
  assert.equal($('img.article-image').attr('src'), blogVisual(guide.slug).src);
  assert.ok($('#quelle').next('p').find('a[data-track="deal_outbound"]').length === 1);
  assert.doesNotMatch(html, /current-ios|og-preview|PLACEHOLDER|TODO/);
  const graph = JSON.parse($('script[type="application/ld+json"]').text())['@graph'];
  const article = graph.find(item => item['@type'] === 'Article');
  assert.equal(article.datePublished, guide.published);
  assert.equal(article.dateModified, guide.modified);
  for (const question of graph.find(item => item['@type'] === 'FAQPage').mainEntity) {
    assert.ok($('.article-body').text().includes(question.name));
    assert.ok($('.article-body').text().includes(question.acceptedAnswer.text));
  }
  assert.equal(polishHtml(html, filename, Date.parse('2026-10-18T12:00:00+02:00')), html);
  if (guide.expires) {
    const expired = load(polishHtml(html, filename, Date.parse(guide.expires) + 1000));
    assert.match(expired('title').text(), /Archiv/);
    assert.equal(expired('[data-deal-status-banner][hidden]').length, 0);
  }
}
const bipaSlug = 'bipa-therme-wien-wohlfuehlpaket';
const bipa = load(read('docs/blog/' + bipaSlug + '.html'));
const originalBipa = originalGuides.find(g => g.slug === bipaSlug);
const currentBipa = revisedGuides.find(g => g.slug === bipaSlug);
const [bon, admission] = originalBipa.sections;
assert.equal(bon.validThrough, '2027-05-31T23:59:59+02:00');
assert.match(bon.body, /2\. November 2026.*31\. Mai 2027.*Ferien und Feiertage/s);
assert.match(admission.body, /vier Stunden 68 €.*fünf Stunden 74 €.*80 €/s);
assert.equal(bipa('.hero-copy').text(), currentBipa.intro);
assert.deepEqual(bipa('h2[id^="tipp-"] + p').toArray().map(p => bipa(p).text()), currentBipa.sections.map(s => s.body));
if (modifiedDay(bipaSlug) > bon.validThrough.slice(0, 10)) {
  assert.equal(bipa('[data-valid-through]').length, 0);
  assert.match(bipa('.hero-copy').text(), /Einlösefrist.*endete am 31\. Mai 2027/);
  assert.match(bipa('#tipp-1 + p').text(), /2\. November 2026.*Einlösefrist am 31\. Mai 2027.*enthielt zwei Tageseintritte/s);
} else {
  assert.equal(bipa('#tipp-1 + p').attr('data-valid-through'), bon.validThrough);
  assert.equal(bipa('#tipp-1 + p').text(), bon.body);
}
const lieferando = load(read('docs/blog/lieferando-neu12-12-euro-gutschein-wien.html'));
assert.equal(lieferando('main').attr('data-deal-expires'), '');
assert.equal(lieferando('#angebot + [data-valid-through]').attr('data-valid-through'), '2026-12-31T23:59:59+01:00');
assert.equal(lieferando('script[src^="deal-status.js?"]').length, 1);
const stamps = lieferando('#stempelkarte').nextAll('p');
assert.match(stamps.text(), /fünf Stempel beim selben Restaurant.*10 %.*10 € für später.*zwölf Monaten.*90 Tage/s);
assert.equal(stamps.find('a[href="https://www.lieferando.at/deals/stempelkarten/"]').length, 1);
assert.match(lieferando('title').text(), /Lieferando Gutschein Österreich.*NEU12/);
assert.match(lieferando('.article-body').text(), /12 € Rabatt ab 20 € Bestellwert.*erste Bestellung/s);
assert.match(lieferando('.article-body').text(), /keine verlässliche Uhrzeit/);
assert.match(lieferando('.article-body').text(), /Angebote für Bestandskunden/);
assert.ok(lieferando('a[href="wolt-7-euro-neukunden-wien-aida-honu.html"]').length);
const woltPortal = load(read('docs/blog/wolt-12-euro-gutschein-wien.html'));
assert.match(woltPortal('.article-body').text(), /kein Nachweis für den 12-€-Code/);
assert.ok(woltPortal('#angebot').nextUntil('h2').find('a[href="wolt-7-euro-neukunden-wien-aida-honu.html"]').length);
assert.match(read('docs/blog/nordsee-wrap-1plus1-wien.html'), /Thunfisch/);
const wrap = load(read('docs/blog/nordsee-wrap-1plus1-wien.html'));
assert.doesNotMatch(wrap('title').text(), /Garnelen/);
assert.equal(wrap('title').text().includes('Archiv'), wrap('body').hasClass('deal-is-expired'));
if (wrap('body').hasClass('deal-is-expired')) assert.ok(Date.parse(wrap('main').attr('data-deal-expires')) < Date.now());
assert.match(read('docs/blog/therme-wien-drei-plus-mittwoch.html'), /25 Prozent Ersparnis zusammen/);

const reviewedSlugs = [
  'ganesha-10-euro-gutschein-50-euro-wien',
  'hitomi-francis-10-euro-gutschein-wien',
  'alleewirt-schnitzel-1plus1-wien',
  'wiener-riesenrad-1plus1-gutschein',
  'burger-king-crispy-chicken-1plus1-wien',
];
const markedSlugs = fs.readdirSync(path.join(root, 'docs/blog')).filter(name => name.endsWith('.html'))
  .filter(name => load(read(`docs/blog/${name}`))('[data-guide-reviewed="2026-10-26"]').length)
  .map(name => name.slice(0, -5));
assert.deepEqual(markedSlugs.sort(), [...reviewedSlugs].sort(), 'Only the five reviewed guides gain this marker');
for (const slug of reviewedSlugs) {
  const $ = load(read(`docs/blog/${slug}.html`));
  assert.equal($('.article-body[data-guide-reviewed="2026-10-26"]').length, 1);
  const steps = $('#einloesen').nextUntil('h2').filter('ol').children('li')
    .map((_, node) => $(node).text()).get();
  const authenticated = steps.findIndex(step => /Authentifizierung/.test(step));
  const presented = steps.findIndex(step => /zeigen/.test(step) && !/Best\u00e4tigung/.test(step));
  const activated = steps.findIndex(step => /Erst beim Personal.*Original-Gutscheinseite.*Einl\u00f6sen.*Gutscheinbild/.test(step));
  const entered = steps.findIndex(step => /Original-Gutscheinseite eingeben/.test(step));
  const confirmed = steps.findIndex(step => /gr\u00fcne Best\u00e4tigung.*Personal vorzeigen/.test(step));
  assert.ok(authenticated >= 0 && presented >= 0, `${slug}: issuer authentication and staff presentation are required`);
  assert.ok(activated > authenticated && activated > presented, `${slug}: activate the issuer voucher only with staff present`);
  assert.equal(entered, activated + 1, `${slug}: enter the staff code on the issuer page after activation`);
  assert.equal(confirmed, entered + 1, `${slug}: show the issuer confirmation after code entry`);
}
for (const guide of backfillGuides) {
  assert.equal(guide.reviewedAt, reviewedSlugs.includes(guide.slug) ? '2026-10-26' : undefined);
}
const ganesha = load(read('docs/blog/ganesha-10-euro-gutschein-50-euro-wien.html'));
const ganeshaText = ganesha('.article-body').text();
assert.match(ganeshaText, /Bedingungen nennen ausschlie\u00dflich Konsumation im Restaurant.*Lieferung.*Lieferfahrer/);
assert.match(ganeshaText, /nicht best\u00e4tigt/);
assert.match(ganeshaText, /vor der Bestellung mit dem Restaurant kl\u00e4ren/);
assert.match(ganeshaText, /ein Gutschein je Person und Bestellung/);
assert.match(ganeshaText, /keine Barauszahlung/);
assert.doesNotMatch(ganeshaText, /Gutscheine\.at/);
const riesenrad = load(read('docs/blog/wiener-riesenrad-1plus1-gutschein.html'));
assert.equal(riesenrad('a[href="https://www.gutschein.at/11-fahrt-gratis-16"]').length, 1);
assert.equal(riesenrad('#quelle').next('p').find('a').attr('href'), 'https://www.gutschein.at/wiener-riesenrad/1-plus-1-fahrt-gratis');
assert.doesNotMatch(riesenrad('.article-body').text(), /ist kein Zeitfensterticket/);
assert.match(riesenrad('.article-body').text(), /Zeitfenster.*nicht belegt/);
assert.match(load(read('docs/blog/alleewirt-schnitzel-1plus1-wien.html'))('.article-body').text(),
  /Vor der Bestellung dem Service den Original-Gutschein zeigen/);

// Exercise exact regeneration twice in a disposable fixture, without touching the feed.
const tempRoot = path.join(root, 'tmp');
fs.mkdirSync(tempRoot, { recursive: true });
const fixture = fs.mkdtempSync(path.join(tempRoot, 'blog-backfill-test-'));
try {
  for (const name of ['scripts/original-deal-photo.mjs', 'scripts/deal-photo-contract.mjs', 'scraper/deal-image-subject.js','scraper/owner-gallery-offers.js','scraper/product-photo-evidence.js','scraper/reviewed-product-assets.js','scraper/offer-photo-scope.js','scraper/deal-enrichment-state.js','scraper/owned-catalog-photos.js', 'scripts/server-blog-content.mjs', 'scripts/generate-topic-guides.mjs', 'scripts/polish-website.mjs', 'scripts/blog-visuals.mjs', 'scripts/blog-photo-catalog.mjs', 'scripts/deal-photos.mjs', 'scripts/blog-backfill-20261018.mjs', 'scripts/blog-backfill-20261030.mjs', 'scripts/blog-backfill-20261105.mjs', 'scripts/blog-backfill-20261120.mjs', 'scripts/blog-district-guides.mjs', 'scripts/blog-vienna-guides.mjs',
    'scripts/blog-archive-review.mjs', 'scripts/blog-archive-20261227.json', 'reviews/blog-weekly-state.json', 'scripts/restaurant-guides.mjs',
    'scripts/savings-guides.mjs', 'scripts/seasonal-guides.mjs', 'reviews/deal-guides.json', 'docs/sitemap.xml', 'docs/blog/index.html']) {
    const destination = path.join(fixture, name);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(path.join(root, name), destination);
  }
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(fixture, 'node_modules'), 'dir');
  fs.writeFileSync(path.join(fixture, 'docs/blog/unrelated.html'), 'preserve');
  const args = [path.join(fixture, 'scripts/generate-topic-guides.mjs'), ...liveGuides.map(g => g.slug), reviewedSlugs[0]];
  // Normalize both sides after the last curated expiry: regeneration remains an
  // exact content comparison independent of the wall clock or stored archive state.
  const comparisonTime = Math.max(...liveGuides.flatMap(guide =>
    [modifiedDay(guide.slug), guide.published, guide.modified, guide.expires].filter(Boolean).map(value => Date.parse(value)))) + 1000;
  assert.ok(Number.isFinite(comparisonTime), 'Curated guide dates must be valid');
  const env = { ...process.env, SEO_NOW: new Date(comparisonTime).toISOString() };
  for (let attempt = 0; attempt < 2; attempt++) {
    execFileSync(process.execPath, args, { env });
    for (const guide of liveGuides) assert.equal(fs.readFileSync(path.join(fixture, 'docs/blog', `${guide.slug}.html`), 'utf8'),
      polishHtml(read(`docs/blog/${guide.slug}.html`), `blog/${guide.slug}.html`, comparisonTime));
    const ganeshaFile = `blog/${reviewedSlugs[0]}.html`;
    assert.equal(fs.readFileSync(path.join(fixture, 'docs', ganeshaFile), 'utf8'),
      polishHtml(read(`docs/${ganeshaFile}`), ganeshaFile, comparisonTime));
    assert.equal(fs.readFileSync(path.join(fixture, 'docs/blog/index.html'), 'utf8'),
      polishHtml(read('docs/blog/index.html'), 'blog/index.html', comparisonTime));
    assert.equal(fs.readFileSync(path.join(fixture, 'docs/sitemap.xml'), 'utf8'), read('docs/sitemap.xml'));
  }
  const invalid = spawnSync(process.execPath, [args[0], 'unknown-typo-slug'], { env });
  assert.notEqual(invalid.status, 0, 'Unknown slug must fail rather than silently publish nothing');
  assert.equal(fs.readFileSync(path.join(fixture, 'docs/blog/unrelated.html'), 'utf8'), 'preserve');
  assert.equal(fs.existsSync(path.join(fixture, 'docs/deals.json')), false);
} finally {
  fs.rmSync(fixture, { recursive: true, force: true });
}
console.log(`Blog backfill checks passed: ${liveGuides.length} live articles, ${ids.length} feed dispositions, metadata, covers, expiry, topics, two idempotent regenerations and feed isolation.`);
