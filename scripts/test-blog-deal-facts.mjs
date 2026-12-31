import assert from 'node:assert/strict';
import './test-blog-year-rollover.mjs';
import fs from 'node:fs';
import vm from 'node:vm';
import { load } from 'cheerio';
import { polishHtml } from './polish-website.mjs';
import { modifiedDay, originalGuides, revisedGuides } from './blog-archive-review.mjs';
import { inspectBlogRevision } from './server-blog-content.mjs';

const read = file => fs.readFileSync(new URL(`../docs/${file}`, import.meta.url), 'utf8');
const cases = [
  ['nordsee-coupons-wien', '2026-10-18', '2026-12-27', /7,49 €.*10,49 €/,
    ['Wagramer Straße 94, 1220 Wien'], /teilnehmenden Restaurants.*nicht an Autobahnraststätten/],
  ['hitomi-francis-10-euro-gutschein-wien', '2026-10-18', '2026-11-10', /10 € Rabatt ab 40 €/,
    ['Julius-Tandler-Platz 3, 1090 Wien'], /Smartphone authentifizieren.*Code vom Personal/],
  ['therme-wien-drei-plus-mittwoch', '2026-10-18', '2026-11-10', /50 % Rabatt.*Begleitperson/,
    ['Kurbadstraße 14, 1100 Wien'], /mittwochs ab 18 Uhr.*Feiertagen.*selben Tag/],
];
const sitemap = load(read('sitemap.xml'), { xml: true });
for (const [slug, published, checked, price, addresses, conditions] of cases) {
  const file = `blog/${slug}.html`;
  const html = read(file);
  const $ = load(html);
  const block = $('.article-body > .deal-facts');
  assert.equal(block.length, 1, slug);
  assert.equal(block.attr('aria-labelledby'), block.find('h2').attr('id'));
  assert.equal(block.find('time').attr('datetime'), checked);
  assert.match(block.text().replace(/\s+/g, ' '), price);
  assert.match(block.text().replace(/\s+/g, ' '), conditions);
  const maps = block.find('li a').map((_, link) => new URL($(link).attr('href'))).get();
  assert.equal(maps.length, addresses.length);
  for (const [index, url] of maps.entries()) {
    assert.equal(url.origin, 'https://www.google.com');
    assert.equal(url.pathname, '/maps/search/');
    assert.equal(url.searchParams.get('api'), '1');
    assert.ok(url.searchParams.get('query').endsWith(addresses[index]));
  }
  assert.equal(block.find('iframe, script').length, 0);
  assert.doesNotMatch(html, /"@type"\s*:\s*"(?:AggregateRating|Review)"/);
  const canonical = `https://freefinder.at/${file}`;
  assert.equal($('link[rel="canonical"]').attr('href'), canonical);
  const article = JSON.parse($('script[type="application/ld+json"]').text())['@graph'].find(item => item['@type'] === 'Article');
  assert.equal(article.datePublished, published);
  assert.equal(article.dateModified, slug === 'nordsee-coupons-wien' ? checked : '2026-11-10');
  const entry = sitemap('loc').filter((_, loc) => sitemap(loc).text() === canonical).parent();
  assert.equal(entry.length, 1);
  const lastmod = entry.find('lastmod').text();
  assert.match(lastmod, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(lastmod >= article.dateModified, 'Sitemap maintenance must not predate the source review');
  assert.ok(lastmod <= new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Vienna' }), 'Maintenance must not be future-dated');
  if (lastmod > article.dateModified) assert.ok($('body').hasClass('deal-is-expired'), 'Later maintenance records the archive publication');
  const expiry = $('main').attr('data-deal-expires');
  assert.equal(inspectBlogRevision(html, slug, expiry?.slice(0, 10)), 'curated-deal-summary-needs-review');
  if (expiry) {
    const archived = load(polishHtml(html, file, Date.parse(expiry) + 1000));
    assert.ok(archived('body').hasClass('deal-is-expired'));
    assert.equal(archived('[data-deal-status-banner][hidden]').length, 0);
  }
}
assert.match(read('blog/blog.css'), /\.deal-is-expired \.deal-facts\s*\{\s*display:\s*none/);
// A code seen in an old campaign must not reappear as today's guaranteed saving.
const blogCards = load(read('blog/index.html'));
for (const [slug, source, check] of [
  ['anker-winterheissgetraenk-20-prozent-wien', 'https://www.ankerbrot.at/aktionen', /20 %.*ANKER-Boxen/],
  ['starbucks-5-euro-rabatt-kaffee5-wien', 'https://www.lieferando.at/speisekarte/starbucks-wien-rotenturmstrasse', /KAFFEE5.*nicht mehr bestätigen/],
  ['autodoc-30-euro-gutschein', 'https://www.auto-doc.at/bonus-system', /30 €.*nicht bestätigen/],
  ['moebelix-20-prozent-teppiche-wien', 'https://www.moebelix.at/c/aktionen', /11\. Jänner 2027.*25 %.*TEPPICH25/],
]) {
  const page = load(read(`blog/${slug}.html`));
  const card = blogCards(`h2 a[href="${slug}.html"]`).closest('article');
  assert.equal(card.length, 1, slug);
  assert.equal(page(`.article-body a[href="${source}"]`).length, 1, slug);
  assert.match(page('.hero-copy').text(), check, slug);
  assert.equal(card.find('p').first().text(), page('meta[name="description"]').attr('content'), slug);
  assert.equal(card.attr('data-deal-expires'), page('main').attr('data-deal-expires') || '', slug);
}
const carpet = 'blog/moebelix-20-prozent-teppiche-wien.html';
const endsAt = '2027-01-11T23:59:59+01:00';
assert.equal(load(read(carpet))('main').attr('data-deal-expires'), endsAt);
const afterOffer = load(polishHtml(read(carpet), carpet, Date.parse(endsAt) + 1000));
assert.ok(afterOffer('body.deal-is-expired [data-deal-status-banner]:not([hidden])').length);
assert.match(afterOffer('title').text(), /Archiv/);


const nordsee = load(read('blog/nordsee-coupons-wien.html'));
const outsideCoupons = nordsee('#ohne-pdf').nextUntil('h2');
assert.equal(outsideCoupons.find('a[href="https://www.nordsee.com/at/umgang-mit-unserer-umwelt"]').length, 1);
assert.match(outsideCoupons.text(), /0,10 € Rabatt.*mitgebrachten Becher.*Too Good To Go.*Preis und Vorrat direkt in der App/s);

const zushiSlug = 'zushi-market-babenbergerstrasse-eroeffnung-wien';
const zushi = load(read('blog/' + zushiSlug + '.html'));
const originalZushi = originalGuides.find(g => g.slug === zushiSlug);
const currentZushi = revisedGuides.find(g => g.slug === zushiSlug);
assert.equal(zushi('a[href^="freefinder://"],[data-app-deal-link]').length, 0);
assert.match(originalZushi.sections.map(s => s.body).join(' '), /Babenbergerstraße 5.*20,90 €.*23,90 €.*53,70 €.*60,70 €/s);
assert.match(zushi('.article-body').text(), /Babenbergerstraße 5.*Zwei Erwachsene mit einem achtjährigen Kind/s);
assert.equal(zushi('.hero-copy').text(), currentZushi.intro);
assert.equal(zushi('#tipp-3 + p').text(), currentZushi.sections[2].body);
assert.equal(zushi('a[href^="https://zushi-market.at/"]').length, 2);
assert.doesNotMatch(zushi('h1').text(), /1 €|1\+1|Eröffnung/);

// Two independently expiring deep links, even after the real campaign is gone.
const fixture = load(`<p data-app-deal-link data-deal-expires="2026-12-07T23:59:59.999+01:00"></p>
  <p data-app-deal-link data-deal-expires="2026-12-08T22:00:00+01:00"></p>`);
const appLinks = fixture('[data-app-deal-link]').toArray().map(node => fixture(node));
function hiddenAppLinks(day) {
  class FixedDate extends Date { static now() { return Date.parse(day); } }
  const links = appLinks.map(row => ({
    hidden: false,
    matches: selector => row.is(selector),
    getAttribute: name => row.attr(name),
  }));
  vm.runInNewContext(read('blog/deal-status.js'), {
    Date: FixedDate,
    document: {
      readyState: 'complete',
      getElementById: () => null,
      querySelectorAll: selector => links.filter(link => link.matches(selector)),
    },
  });
  return links.map(link => link.hidden);
}
assert.deepEqual(hiddenAppLinks('2026-12-07T14:00:00+01:00'), [false, false]);
assert.deepEqual(hiddenAppLinks('2026-12-08T14:00:00+01:00'), [true, false]);
assert.deepEqual(hiddenAppLinks('2026-12-08T22:00:01+01:00'), [true, true]);
function couponLabelsAfter($, day) {
  class FixedDate extends Date { static now() { return Date.parse(day); } }
  let wholePageExpired = false;
  const labels = [];
  const coupons = $('[data-valid-through]').toArray().map(node => {
    const prepend = label => labels.push(label.textContent.trim());
    return { getAttribute: name => $(node).attr(name), matches: selector => $(node).is(selector), prepend,
      cells: [{ prepend }], parentElement: { appendChild() {} } };
  });
  const page = { getAttribute: name => $('main').attr(name), matches: selector => $('main').is(selector), querySelector: () => null };
  vm.runInNewContext(read('blog/deal-status.js'), {
    Date: FixedDate,
    document: {
      title: $('title').text(), readyState: 'complete',
      body: { classList: { add() { wholePageExpired = true; } } },
      createElement: () => ({}), getElementById: () => null,
      querySelectorAll: selector => selector === '[data-valid-through]' ? coupons : selector === '[data-deal-expires]' ? [page] : [],
    },
  });
  return { wholePageExpired, labels };
}
for (const [slug, before, after, count = 1] of [
  ['ikea-kindermenue-gratis-family-wien', '2027-01-09T23:59:59+01:00', '2027-01-10T00:00:00+01:00', 2],
  ['bipa-therme-wien-wohlfuehlpaket', '2027-05-31T23:59:59+02:00', '2027-06-01T00:00:00+02:00'],
  ['xxxlutz-schnitzel-happy-hour-wien', '2027-01-05T23:59:59+01:00', '2027-01-06T00:00:00+01:00'],
  ['lieferando-neu12-12-euro-gutschein-wien', '2026-12-30T12:00:00+01:00', '2027-01-01T12:00:00+01:00'],
  ['app-gutscheine-wien', '2026-12-30T12:00:00+01:00', '2027-01-01T12:00:00+01:00'],
  ['moemax-restaurant-burger-donut-wien', '2027-01-09T12:00:00+01:00', '2027-01-10T12:00:00+01:00'],
]) {
  const live = load(read('blog/' + slug + '.html'));
  const historical = originalGuides.find(g => g.slug === slug)?.sections.filter(s => s.validThrough);
  const archived = historical?.length && modifiedDay(slug) > before.slice(0, 10);
  const empty = { wholePageExpired: false, labels: [] };
  const ended = { wholePageExpired: false, labels: Array(count).fill('Beendet') };
  if (historical?.length) {
    // Replay the original coupons even after the weekly update removes the date attributes.
    assert.deepEqual(historical.map(s => s.validThrough), Array(count).fill(before), slug);
    const original = load('<main></main>');
    for (const section of historical) original('main').append(original('<p>').attr('data-valid-through', section.validThrough).text(section.body));
    assert.deepEqual(couponLabelsAfter(original, before), empty, slug);
    assert.deepEqual(couponLabelsAfter(original, after), ended, slug);
    assert.equal(live('[data-valid-through]').length, archived ? 0 : count, slug);
  }
  assert.deepEqual(couponLabelsAfter(live, before), empty, slug);
  assert.deepEqual(couponLabelsAfter(live, after), archived ? empty : ended, slug);
}
console.log('Deal summaries, Zushi links and dated coupons: verified details and independent expiries.');
