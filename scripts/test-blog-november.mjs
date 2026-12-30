import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { load } from 'cheerio';
import { archiveReview, modifiedDay, originalGuides, revisedGuides } from './blog-archive-review.mjs';
import { novemberGuides } from './blog-backfill-20261105.mjs';
import { blogVisual } from './blog-visuals.mjs';
import { polishHtml } from './polish-website.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const index = load(read('docs/blog/index.html'));
const sitemap = load(read('docs/sitemap.xml'), { xml: true });
const review = JSON.parse(read('reviews/blog-coverage-2026-10-30.json'));
const retiredSlug = 'noodle-king-wien-20-prozent-vorteilsclub';
const retiredFile = `blog/${retiredSlug}.html`;
const activeNovemberGuides = novemberGuides.filter(guide => !guide.retired);
assert.equal(novemberGuides.length, 11);
assert.equal(new Set(novemberGuides.flatMap(g => g.ids)).size, 11);
assert.equal(activeNovemberGuides.length, 10);
assert.ok(review.entries.some(entry => entry.slug === retiredSlug), 'keep the historical audit');
const withdrawn = load(read(`docs/${retiredFile}`));
assert.match(withdrawn('meta[name="robots"]').attr('content'), /\bnoindex\b/);
assert.match(withdrawn('h1').text(), /Angebot wurde entfernt/);
assert.equal(withdrawn('[data-deal-page],script[type="application/ld+json"],a[href^="https://vorteilsclub.wien.at"]').length, 0);
assert.equal(index(`a[href="${retiredSlug}.html"]`).length, 0);
assert.ok(!sitemap('loc').toArray().some(node => sitemap(node).text() === `https://freefinder.at/${retiredFile}`));
const liveGuides = activeNovemberGuides.filter(g => !archiveReview[g.slug]?.remove);
for (const guide of activeNovemberGuides) {
  for (const id of guide.ids) assert.equal(review.entries.find(e => e.id === id)?.slug, guide.slug);
  assert.equal(fs.existsSync(path.join(root, 'docs/blog', `${guide.slug}.html`)), !archiveReview[guide.slug]?.remove || Boolean(archiveReview[guide.slug].referenceArchive), guide.slug);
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
  for (const question of graph.find(e => e['@type'] === 'FAQPage').mainEntity) {
    assert.ok(q('.article-body').text().includes(question.name));
    assert.ok(q('.article-body').text().includes(question.acceptedAnswer.text));
  }
  assert.ok(q('#quelle').next('p').find('a[data-track="deal_outbound"]').length >= 1);
  assert.ok(q('.article-body').text().split(/\s+/).length >= 300);
  if (guide.expires) {
    const expired = load(polishHtml(html, file, Date.parse(guide.expires) + 1000));
    assert.match(expired('title').text(), /Archiv/);
    assert.equal(expired('[data-deal-status-banner][hidden]').length, 0);
  }
}
const body = slug => load(read(`docs/blog/${slug}.html`))('.article-body').text();
assert.match(body('ikea-westbahnhof-10-euro-gutschein-restaurant-wien'), /mindestens 50 Euro/);
assert.ok(archiveReview['der-mann-snacks-26-prozent-wien-november'].remove);
assert.ok(archiveReview['flamm-wien-steak-doener-1plus1-6-november'].remove);
const flixbus = load(read('docs/blog/flixbus-drei-10-prozent-rabatt-wien.html'));
assert.match(flixbus('.hero-copy').text(), /19\. Dezember 2026 bis 10\. Jänner 2027.*11\. Jänner angekündigt/s);
assert.match(flixbus('.article-body').text(), /Wertkarte.*Internet-Tarife.*ausgenommen.*Servicegebühren.*24 € auf 22 €/s);
assert.match(body('padelzone-wien-rabatt-drei'), /Montag bis Freitag bis 16 Uhr, inklusive Feiertagen/);
assert.match(body('abby-smashburger-990-wien-rochusmarkt'), /nicht zwei/);
const retiredDahab = 'dahab-doener-1plus1-wien';
assert.ok(archiveReview[retiredDahab].remove);
assert.equal(fs.existsSync(path.join(root, 'docs/blog', `${retiredDahab}.html`)), Boolean(archiveReview[retiredDahab].referenceArchive));
assert.equal(index(`a[href="${retiredDahab}.html"]`).length, 0);
const updated = ['gratis-heissgetraenk-ikea-wien', 'foodsharing-wien-gratis-lebensmittel', 'foodora-60-prozent-rabatt-genuss-wien'];
const published = ['2026-09-01', '2026-10-18', '2026-09-28'];
const modified = ['2026-11-05', '2026-11-30', '2026-12-28'];
for (const [i, slug] of updated.entries()) {
  const q = load(read(`docs/blog/${slug}.html`));
  const article = JSON.parse(q('script[type="application/ld+json"]').text())['@graph'].find(e => e['@type'] === 'Article');
  assert.equal(article.datePublished, published[i]);
  assert.equal(article.dateModified, modified[i]);
  assert.equal(index(`.post-card h2 a[href="${slug}.html"]`).length, 1);
}
assert.match(body(updated[0]), /Westbahnhof.*ausgenommen/);
assert.match(body(updated[1]), /15 zugängliche institutionelle beziehungsweise geschäftliche Wiener Fairteiler/);
const lutzSlug = 'xxxlutz-schnitzel-happy-hour-wien';
const lutz = load(read('docs/blog/' + lutzSlug + '.html'));
const winterMenu = originalGuides.find(g => g.slug === lutzSlug).sections[1];
assert.match(lutz('.hero-copy').text(), /8 € ab 16 Uhr.*bis 8\. Dezember 2026/);
assert.equal(winterMenu.validThrough, '2027-01-05T23:59:59+01:00');
assert.match(winterMenu.body, /5\. Jänner 2027.*11,90 €.*14,90 €.*26,80 €/s);
assert.equal(lutz('#tipp-2 + p').text(), revisedGuides.find(g => g.slug === lutzSlug).sections[1].body);
if (modifiedDay(lutzSlug) > winterMenu.validThrough.slice(0, 10)) {
  assert.equal(lutz('[data-valid-through]').length, 0);
  assert.match(lutz('#tipp-2 + p').text(), /5\. Jänner 2027 führte.*kosteten damals 26,80 €/s);
} else {
  assert.equal(lutz('#tipp-2 + p').attr('data-valid-through'), winterMenu.validThrough);
  assert.equal(lutz('#tipp-2 + p').text(), winterMenu.body);
}
assert.match(lutz('.article-body').text(), /18\.30 Uhr.*Samstag um 17\.30 Uhr/);
assert.equal(lutz('.article-body a[href^="https://www.xxxlutz.at/restaurant/"]').length, 2);
assert.notEqual(index('h2 a[href="xxxlutz-schnitzel-happy-hour-wien.html"]').closest('article').attr('data-archive'), 'true');
const foodora = load(read(`docs/blog/${updated[2]}.html`));
assert.equal(foodora('title').text(), 'foodora Gutschein Österreich: 10 € per Einladung & GENUSS | FreeFinder');
assert.match(foodora('h1').text(), /^foodora Gutschein Österreich: Was gilt für Neu- und Bestandskunden/);
assert.equal(foodora('.article-body > h2').first().attr('id'), 'gutscheine');
assert.match(foodora('#gutscheine').nextUntil('h2').text(), /5 € statt 13 €.*2 € Liefergebühr/s);
const offers = foodora('#gutscheine + .table-scroll tbody tr');
assert.equal(offers.length, 4);
assert.match(offers.eq(0).text(), /10 € ab 15 €.*Neukunden.*31 Tage/);
assert.doesNotMatch(offers.text(), /7 € ab 20 €/);
assert.match(offers.eq(2).text(), /GENUSS.*Wiener Aktionsseite.*Kein allgemein zugesagter Prozentsatz.*Ermäßigungen.*Warenkorb/);
assert.match(offers.last().text(), /foodora PRO.*Abo-Vorteil, kein Code/);
const proDelivery = foodora('#pro-liefergebuehr').nextUntil('h2');
assert.match(proDelivery.text(), /3 € Abzug.*ab 15 €.*ab 25 €.*1,50 € Lieferkosten.*eines passenden Rabattcodes.*Mindestbestellwert/s);
assert.equal(proDelivery.find('a[href^="https://"]').length, 3);
assert.match(foodora('.hero-copy').text(), /GENUSS.*ohne festen Rabattsatz.*Warenkorb.*persönliche Einladung.*15 € Warenwert.*10-€-Gutschein/);
assert.equal(foodora('#rabatt + .article-note time').attr('datetime'), '2026-12-27');
assert.match(foodora('#rabatt + .article-note').text(), /eine Einlösung mit GENUSS und 60 % Rabatt gemeldet.*nicht übertragen.*Wiener Aktionsseite.*weder einen festen Rabattsatz noch einen Mindestbestellwert oder ein Ablaufdatum/);
assert.match(foodora('#rabatt + .article-note + p').text(), /GENUSS.*Ermäßigungen.*Abzug.*Warenkorb/);
assert.equal(foodora('[data-cart-comparison] input').length, 4);
assert.equal(foodora('script[src^="gutschein-rechner.js"]').length, 1);
assert.equal(foodora('#quelle + p time').attr('datetime'), '2026-12-28');
assert.ok(foodora('#bedingungen + p a[href="https://www.foodora.at/contents/gutscheinbedingungen.htm"]').length);
assert.match(foodora('meta[name="description"]').attr('content'), /^foodora Österreich.*GENUSS ohne festen Rabattsatz.*10-€-Gutschein für Neukunden ab 15 € Warenwert/);
assert.match(foodora('#alternative + p').text(), /Aktion beendet.*21\. Dezember 2026.*7 €.*20 € Mindestbestellwert.*nicht der Code GENUSS/s);
assert.ok(foodora('#alternative + p a[href^="https://www.foodora.com/newsroom/"]').length);
assert.match(foodora('#empfehlung + p').text(), /10 € für die erste Bestellung ab 15 € Warenwert.*31 Tage.*kein frei verfügbarer Gutscheincode/s);
assert.ok(foodora('#empfehlung + p a[href="https://www.foodora.at/contents/freunde-werben"]').length);
assert.ok(foodora('a[href="wolt-7-euro-neukunden-wien-aida-honu.html"]').length);
assert.ok(foodora('a[href="lieferando-neu12-12-euro-gutschein-wien.html"]').length);
const november30 = [
  ['meta-ig-18059054681584811', 'panda-eis-fruehstueck-kaffee-wien-ronacher', /07:30 bis 10:00 Uhr.*4,90 €.*7,50 €.*Seilerstätte 16/s],
  ['fc4g-lz0vhn', 'koefteci-wien-gratis-suppe-sandwich', /gekauften Sandwich.*Leibnizgasse 9.*keine separate Bestätigung/s],
  ['meta-ig-17951877888349508', 'smash-king-schueler-dueruem-wien-favoriten', /Schüler-Mittagessen.*Schülerausweis.*Stand 53\/54.*Mitautor/s],
  ['fc4g-4p4aom', 'merkez-huehner-doener-getraenk-wien-favoriten', /Cola oder Ayran.*3,99 €.*Gudrunstraße 189.*keine heutige Einlösung/s],
  ['meta-ig-18140009089632190', 'burger-brothers-gamer-menue-wien-brigittenau', /acht Stück Fingerfood.*21,90 €.*Jägerstraße 40.*nicht dieselbe Box/s],
];
for (const [id, slug, conditions] of november30) {
  const html = load(read(`docs/blog/${slug}.html`));
  const article = JSON.parse(html('script[type="application/ld+json"]').text())['@graph'].find(e => e['@type'] === 'Article');
  const url = `https://freefinder.at/blog/${slug}.html`;
  const entry = review.entries.find(e => e.id === id);
  assert.equal(entry?.status, 'covered');
  assert.equal(entry?.slug, slug);
  assert.ok(html(`.article-body a[href="${entry.source}"]`).length);
  assert.equal(html('link[rel="canonical"]').attr('href'), url);
  assert.ok(html('title').text().length <= 75);
  assert.ok(html('meta[name="description"]').attr('content').length <= 165);
  assert.equal(html('main').attr('data-deal-expires'), '');
  assert.equal(article.datePublished, '2026-11-30');
  assert.equal(article.dateModified, '2026-11-30');
  assert.match(html('.article-body').text(), conditions);
  assert.match(html('img.article-image').attr('alt'), /^Symbolfoto:/);
  assert.equal(index(`.post-card h2 a[href="${slug}.html"]`).length, 1);
  assert.equal(sitemap('loc').filter((_, e) => sitemap(e).text() === url).length, 1);
}

fs.mkdirSync(path.join(root, 'tmp'), { recursive: true });
const fixture = fs.mkdtempSync(path.join(root, 'tmp', 'blog-november-'));
try {
  for (const file of ['scripts/original-deal-photo.mjs', 'scripts/deal-photo-contract.mjs', 'scraper/deal-image-subject.js','scraper/owner-gallery-offers.js','scraper/product-photo-evidence.js','scraper/reviewed-product-assets.js','scraper/offer-photo-scope.js','scraper/deal-enrichment-state.js','scraper/owned-catalog-photos.js', 'scripts/server-blog-content.mjs', 'scripts/generate-topic-guides.mjs', 'scripts/polish-website.mjs', 'scripts/blog-visuals.mjs', 'scripts/blog-photo-catalog.mjs', 'scripts/deal-photos.mjs', 'scripts/blog-backfill-20261018.mjs', 'scripts/blog-backfill-20261030.mjs', 'scripts/blog-backfill-20261105.mjs', 'scripts/blog-backfill-20261120.mjs', 'scripts/blog-district-guides.mjs', 'scripts/blog-vienna-guides.mjs',
    'scripts/blog-archive-review.mjs', 'scripts/blog-archive-20261227.json', 'reviews/blog-weekly-state.json', 'scripts/restaurant-guides.mjs',
    'scripts/savings-guides.mjs', 'scripts/seasonal-guides.mjs', 'reviews/deal-guides.json', 'docs/blog/index.html', 'docs/sitemap.xml', `docs/${retiredFile}`]) {
    fs.mkdirSync(path.dirname(path.join(fixture, file)), { recursive: true });
    fs.copyFileSync(path.join(root, file), path.join(fixture, file));
  }
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(fixture, 'node_modules'), 'dir');
  fs.writeFileSync(path.join(fixture, 'docs/deals.json'), 'unchanged-feed-sentinel');
  const slugs = [...liveGuides.map(g => g.slug), ...updated, ...november30.map(([, slug]) => slug)];
  const comparisonTime = Math.max(...slugs.map(slug => {
    const expiry = load(read(`docs/blog/${slug}.html`))('main').attr('data-deal-expires');
    return Math.max(Date.parse(modifiedDay(slug)), expiry ? Date.parse(expiry) : 0);
  })) + 1000;
  assert.ok(Number.isFinite(comparisonTime), 'Curated guide dates must be valid');
  const env = { ...process.env, SEO_NOW: new Date(comparisonTime).toISOString() };
  assert.throws(() => execFileSync(
    process.execPath, [path.join(fixture, 'scripts/generate-topic-guides.mjs'), retiredSlug], { env, stdio: 'pipe' },
  ), /Unknown guides:/);
  for (let pass = 0; pass < 2; pass++) {
    execFileSync(process.execPath, [path.join(fixture, 'scripts/generate-topic-guides.mjs'), ...slugs], { env });
    for (const slug of slugs) {
      const file = `blog/${slug}.html`;
      assert.equal(fs.readFileSync(path.join(fixture, 'docs', file), 'utf8'),
        polishHtml(read(`docs/${file}`), file, comparisonTime), file);
    }
    assert.equal(fs.readFileSync(path.join(fixture, 'docs/deals.json'), 'utf8'), 'unchanged-feed-sentinel');
    assert.equal(fs.readFileSync(path.join(fixture, 'docs', retiredFile), 'utf8'), read(`docs/${retiredFile}`));
    assert.equal(fs.readFileSync(path.join(fixture, 'reviews/deal-guides.json'), 'utf8'), read('reviews/deal-guides.json'));
  }
  // A later archive publication is a real modification, not a new source check.
  // Preserve it across template replay, while rejecting future/invalid dates.
  const sitemapFile = path.join(fixture, 'docs/sitemap.xml');
  const maintenanceCases = [
    ['clever-fit-wien-drei-rabatt', '2026-11-23', '2026-11-23'],
    ['baeckerei-schwarz-baguette-3plus1-wien', '2030-01-01', '2026-11-05'],
    ['abby-smashburger-990-wien-rochusmarkt', '2026-02-30', '2026-11-05'],
    ['hot-hofer-10-euro-gutschein-rufnummernmitnahme', '2026-10-01', '2026-11-05'],
  ];
  const maintenanceXml = load(fs.readFileSync(sitemapFile, 'utf8'), { xml: true });
  for (const [slug, existing] of maintenanceCases) maintenanceXml('loc')
    .filter((_, node) => maintenanceXml(node).text() === `https://freefinder.at/blog/${slug}.html`).next('lastmod').text(existing);
  fs.writeFileSync(sitemapFile, maintenanceXml.xml());
  const runMaintenance = () => execFileSync(process.execPath,
    [path.join(fixture, 'scripts/generate-topic-guides.mjs'), ...maintenanceCases.map(([slug]) => slug)],
    { env: { ...process.env, SEO_NOW: '2026-11-22T23:30:00Z' } });
  runMaintenance();
  const result = load(fs.readFileSync(sitemapFile, 'utf8'), { xml: true });
  for (const [slug, , expected] of maintenanceCases) assert.equal(result('loc')
    .filter((_, node) => result(node).text() === `https://freefinder.at/blog/${slug}.html`).next('lastmod').text(), expected, slug);
  const maintained = fs.readFileSync(sitemapFile, 'utf8');
  runMaintenance();
  assert.equal(fs.readFileSync(sitemapFile, 'utf8'), maintained, 'Lastmod replay is idempotent');
} finally { fs.rmSync(fixture, { recursive: true, force: true }); }
console.log('November blog checks passed: 8 live guides, 1 withdrawal, 2 retirements, 3 continuing updates and repeatable isolated regeneration.');
