import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { load } from 'cheerio';
import { archiveReview, modifiedDay } from './blog-archive-review.mjs';
import { districtReviewDay, newDistrictGuides } from './blog-district-guides.mjs';

const districtGuides = [
  'neubau-1070-wien-gratis-guenstig', 'favoriten-1100-wien-angebote', 'leopoldstadt-1020-wien-angebote',
  'rudolfsheim-fuenfhaus-1150-wien-angebote', 'donaustadt-1220-wien-angebote',
];
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const docs = path.join(root, 'docs');
const sitemap = load(fs.readFileSync(path.join(docs, 'sitemap.xml'), 'utf8'), { xmlMode: true });
const guideDates = {
  'guenstig-essen-wien': '2026-12-31',
  'geburtstag-gratis-wien': '2026-12-31',
  'kinodonnerstag-wien-drei': '2026-12-27',
  'gratis-museen-wien-erster-sonntag': '2026-12-30',
  'silvester-wien-gratis': '2026-12-31',
  'wiener-silvesterpfad-programm': '2026-12-29',
  'weihnachtsmaerkte-wien': '2026-12-28',
  'guenstig-doener-wien': '2026-12-02',
  'guenstig-fruehstuecken-wien': '2026-12-30',
  'dimsumbabe-bubble-tea-gratis-westbahnhof-wien': '2026-12-03',
  'foodora-60-prozent-rabatt-genuss-wien': '2026-12-28',
  'gratis-adventkonzerte-wien': '2026-12-26',
  'restaurant-gutscheine-wien': '2026-12-30',
  'gutscheine-wien': '2026-12-26',
  'studentenrabatte-wien': '2026-12-30',
  'app-gutscheine-wien': '2026-12-28',
  'moemax-restaurant-burger-donut-wien': '2026-12-27',
  'lieferando-neu12-12-euro-gutschein-wien': '2026-12-27',
  'nordsee-coupons-wien': '2026-12-27',
  ...Object.fromEntries(['xxxlutz-schnitzel-happy-hour-wien', 'mdw-pop-up-adventkalender-wien-gratis',
    'dancing-noodles-20-euro-gutschein-wien'].map(slug => [slug, modifiedDay(slug)])),
  ...Object.fromEntries(districtGuides.map(slug => [slug, '2026-12-27'])),
  'donaustadt-1220-wien-angebote': '2026-12-31',
  'leopoldstadt-1020-wien-angebote': '2026-12-29',
  'gratis-essen-wien': '2026-12-29',
  'gratis-kaffee-wien': '2026-12-29',
  'kostenlose-freizeitangebote-wien': '2026-12-29',
  'feiertage-wien-supermaerkte': '2026-12-30',
  'wiener-linien-tickets-preise': '2026-12-30',
  'wiener-eistraum-rabatt': '2026-12-30',
  'semesterferien-wien-gratis': '2026-12-30',
  'gratis-probetraining-wien': '2026-12-30',
  'valentinstag-wien-unter-20-euro': '2026-12-30',
  'fast-food-gutscheine-wien': '2026-12-30',
  'all-you-can-eat-wien-unter-15-euro': '2026-12-30',
  // The editorial revision is distinct from the original source checks below.
  ...Object.fromEntries(newDistrictGuides.map(({ slug, modified }) => [slug, modified || '2026-12-20'])),
};
const slugs = Object.keys(guideDates);
const normalize = text => text.replace(/\s+/g, ' ').trim();

for (const slug of slugs) {
  const canonical = `https://freefinder.at/blog/${slug}.html`;
  const $ = load(fs.readFileSync(path.join(docs, 'blog', `${slug}.html`), 'utf8'));
  assert.equal($('h1').length, 1, slug);
  assert.equal($('link[rel="canonical"]').attr('href'), canonical);
  assert.ok($('title').text().length <= 75, `${slug}: concise title`);
  assert.ok($('meta[name="description"]').attr('content').length <= 160, `${slug}: concise description`);
  assert.equal($('meta[property="og:url"]').attr('content'), canonical);
  const entry = sitemap('url').filter((_, element) => sitemap(element).find('loc').text() === canonical);
  assert.equal(entry.length, 1, `${slug}: one sitemap entry`);
  const modified = guideDates[slug];
  const lastmod = entry.find('lastmod').text();
  // A visible expiration notice changes the page without rechecking the editorial facts.
  if ($('body.deal-is-expired, .ended-label').length) {
    assert.match(lastmod, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(lastmod >= modified, `${slug}: sitemap predates the article update`);
  } else {
    assert.equal(lastmod, modified, `${slug}: sitemap lastmod`);
  }
  const graph = JSON.parse($('script[type="application/ld+json"]').text())['@graph'];
  const article = graph.find(item => item['@type'] === 'Article');
  assert.equal(article.mainEntityOfPage, canonical);
  assert.equal(article.dateModified, modified, `${slug}: article dateModified`);
  const faq = graph.find(item => item['@type'] === 'FAQPage');
  if (archiveReview[slug]) {
    assert.equal(faq, undefined, `${slug}: the revised guide has no FAQ`);
    assert.equal($('#faq, a[href="#faq"]').length, 0, slug);
  } else {
    assert.ok(faq?.mainEntity?.length, `${slug}: expected FAQ markup`);
    const body = normalize($('.article-body').text());
    for (const question of faq.mainEntity) {
      assert.ok(body.includes(normalize(question.name)), `${slug}: visible FAQ question`);
      assert.ok(body.includes(normalize(question.acceptedAnswer.text)), `${slug}: visible FAQ answer`);
    }
  }
  for (const element of $('a[href]').toArray()) {
    const url = new URL($(element).attr('href'), canonical);
    if (url.origin !== 'https://freefinder.at') continue;
    const target = path.join(docs, decodeURIComponent(url.pathname), url.pathname.endsWith('/') ? 'index.html' : '');
    assert.ok(fs.existsSync(target), `${slug}: missing internal link ${url.pathname}`);
    if (url.hash) {
      const destination = load(fs.readFileSync(target, 'utf8'));
      assert.equal(destination(`[id="${decodeURIComponent(url.hash.slice(1))}"]`).length, 1, `${slug}: missing anchor ${url.hash}`);
    }
  }
  for (const element of $('img[src]').toArray()) {
    assert.ok(fs.existsSync(path.join(docs, $(element).attr('src'))), `${slug}: image exists`);
    assert.ok(Number($(element).attr('width')) > 0 && Number($(element).attr('height')) > 0);
  }
}

// Important local guides must be reachable from relevant articles even without JavaScript.
for (const [from, to, end] of [
  ['guenstig-essen-wien', 'haikky-eroeffnung-gratis-essen-wien-1-november'],
  ['floridsdorf-1210-wien-angebote', 'haikky-eroeffnung-gratis-essen-wien-1-november'],
  ['geburtstag-gratis-wien', 'bipa-therme-wien-wohlfuehlpaket'],
  ['restaurant-gutscheine-wien', 'xxxlutz-schnitzel-happy-hour-wien'],
  ['restaurant-gutscheine-wien', 'nordsee-coupons-wien', '2027-01-05'],
  ['gratis-essen-wien', 'ikea-kindermenue-gratis-family-wien', '2027-01-09'],
  ['gratis-kaffee-wien', 'gratis-omv-kaffee', '2027-01-31'],
  ['kostenlose-freizeitangebote-wien', 'gruener-prater-wien-jesuitenwiese-stadtwanderweg-9'],
]) {
  const page = load(fs.readFileSync(path.join(docs, 'blog', from + '.html'), 'utf8'));
  const anchor = page(`.article-body a[href^="${to}.html"]`).first();
  assert.ok(anchor.text().trim(), `${from} → ${to}`);
  if (end) {
    assert.equal(anchor.closest('[data-valid-through]').attr('data-valid-through'), end + 'T23:59:59+01:00');
    assert.equal(page('script[src^="deal-status.js"]').length, 1, from);
  }
}

const lunch = load(fs.readFileSync(path.join(docs, 'blog', `${slugs[0]}.html`), 'utf8'));
assert.equal(lunch('.article-body h2').first().attr('id'), 'mittagessen-unter-10');
const lunchSection = lunch('#mittagessen-unter-10').nextUntil('h2');
assert.equal(lunchSection.find('time').attr('datetime'), '2026-11-20');
const venues = lunchSection.find('li');
assert.deepEqual(venues.map((_, item) => {
  const [postcode] = lunch(item).find('strong').text().split(' ');
  const price = lunch(item).find('strong').text().match(/\d+,\d{2} €/u)?.[0];
  return `${postcode}: ${price}`;
}).get(), ['1010: 9,50 €', '1040: 8,50 €', '1050: 9,90 €', '1100: 9,20 €', '1160: 7,50 €', '1190: 9,90 €']);
assert.equal(venues.has('a[href^="https://"]').length, venues.length);
assert.equal(lunch('#bezirke').length, 1);
assert.equal(lunch('[id="1220"]').length, 1);
assert.equal(lunch('script[src^="deal-status.js"]').length, 1);
assert.ok(!lunch('main').attr('data-deal-expires'));
for (const code of ['1060', '1010', '1210', '1220', '1100']) {
  const section = lunch(`[id="${code}"]`).nextUntil('h2');
  const end = code === '1100' ? '2027-01-31' : code === '1220' ? '2027-12-31' : '2026-12-31';
  assert.equal(section.filter('[data-valid-through]').length, 1, code);
  assert.equal(section.first().attr('data-valid-through'), end + 'T23:59:59+01:00', code);
}
assert.doesNotMatch(lunch('#faq').nextUntil('h2').text(), /Ganesha/);
assert.match(lunch('#faq').nextUntil('h2').text(), /10-Euro-Gutschein.*12,5 Prozent/s);

const neubau = load(fs.readFileSync(path.join(docs, 'blog/neubau-1070-wien-gratis-guenstig.html'), 'utf8'));
assert.match(neubau('#essen').nextUntil('h2').text(), /4,50 €.*Neubaugasse 71.*6,40 €.*Neubaugasse 39/s);
assert.match(neubau('#eins-plus-eins').next('p').text(), /kein aktuelles 1\+1-Essen/);
const favoriten = load(fs.readFileSync(path.join(docs, 'blog/favoriten-1100-wien-angebote.html'), 'utf8'));
assert.match(favoriten('#eins-plus-eins').nextUntil('h2').text(), /Hintschiggasse 1.*31\. Jänner 2027.*31\. Dezember 2026.*Hauptbahnhof/s);
assert.match(favoriten('#gratis').nextUntil('h2').text(), /Kurpark Oberlaa.*Ada-Christen-Gasse 2b/s);
const newDistrictChecks = [
  [districtGuides[2], /30\. September 2027.*Vorgartenstraße 144.*5 €.*Straße des 1\. Mai 114.*31\. Dezember 2026/s,
    /Wurstelpraters.*kostenlos.*Augarten.*7:00 bis 17:30 Uhr/s],
  [districtGuides[3], /Europaplatz 1.*31\. Dezember 2026.*am selben Tag.*ab 50 €.*Märzstraße 108.*20 € Geburtstagsrabatt ab einer Rechnung von 50 €.*genaues Zeitfenster.*nicht ausgewiesen/s,
    /Rosinagasse 4.*15:30 bis 17:30 Uhr.*Auer-Welsbach-Park/s],
  [districtGuides[4], /Weingartenallee 22.*31\. Dezember 2026.*nur beim Essen im Restaurant.*Sverigestraße 1A.*10:30 Uhr.*2\. Jänner 2027/s,
    /ArbeiterInnenstrand.*kostenlos.*Kagraner Platz 53–54.*14 bis 16 Uhr/s],
];
for (const [slug, dealFacts, freeTips] of newDistrictChecks) {
  const $ = load(fs.readFileSync(path.join(docs, 'blog', `${slug}.html`), 'utf8'));
  const deals = $('#deals').nextUntil('h2');
  assert.match(deals.text(), dealFacts);
  assert.match($('#gratis').nextUntil('h2').text(), freeTips);
  assert.equal(deals.find('time[datetime="2026-12-03"]').length, 1, slug);
  if (slug === 'rudolfsheim-fuenfhaus-1150-wien-angebote') {
    const vietSoup = deals.find('a[href="https://vietsoup.at/"]').closest('p');
    assert.equal(vietSoup.find('time').attr('datetime'), '2026-12-14');
    assert.equal(vietSoup.find('a[href="geburtstag-gratis-wien.html#vietsoup"]').length, 1);
  }
}

const kino = load(fs.readFileSync(path.join(docs, 'blog', `${slugs[2]}.html`), 'utf8'));
assert.equal(kino('#wien').nextUntil('h2').find('li').length, 9);
assert.match(kino('title').text(), /Drei KinoDonnerstag Wien: SMS-Code, Zuschlag & 9 Kinos/);
assert.match(kino('#kassencheck').nextUntil('h2').text(), /23,60 €.*11,80 € plus der tatsächliche Zuschlag.*18,80 €.*7 € sind eine Rechengrenze/s);
assert.equal(kino('#kassencheck + p a[href$="/Apollo-Das-Kino"]').length, 1);
const xxtra = kino('#xxtra-vergleich').nextUntil('h2');
assert.equal(xxtra.find('a[href="https://cineplexx.at/club/bonus-card/"]').length, 1);
assert.match(xxtra.text(), /10 €.*60 €.*20 €.*11,80 €.*8,20 € sind kein tatsächlicher Zuschlag/s);
assert.match(kino('.hero-copy').text(), /Zuschlag.*SMS an 2121.*Mittwoch.*Kinokassa/);
assert.equal(kino('#wien').nextUntil('h2').find('a[href^="tel:"]').length, 9);
assert.match(kino('#kassencheck + p').text(), /9,40 € gelten nicht an Feiertagen.*am 24\. Dezember gelten laut Apollo Wochenendpreise/s);
const foodoraGuide = load(fs.readFileSync(path.join(docs, 'blog/foodora-60-prozent-rabatt-genuss-wien.html'), 'utf8'));
assert.doesNotMatch(foodoraGuide('main').text(), /Einlösung nicht bestätigt|keinen angemeldeten Warenkorb getestet/);
assert.match(foodoraGuide('#rabatt').nextUntil('h2').text(), /27\. Dezember 2026.*eine Einlösung mit GENUSS und 60 % Rabatt gemeldet.*nicht übertragen.*Wiener Aktionsseite.*Warenkorb/s);
const birthday = load(fs.readFileSync(path.join(docs, 'blog', `${slugs[1]}.html`), 'utf8'));
const birthdayRows = birthday('#adressen').next('.table-scroll').find('tbody tr');
assert.equal(birthdayRows.length, 14);
assert.match(birthdayRows.has('a[href="#das-flash"]').text(), /Adolf-Schmidl-Gasse 4.*1200 Wien.*Zeitkarte.*Getränk gratis/s);
assert.match(birthday('#das-flash').next('p').text(), /gültige Zeitkarte.*Geburtstag.*Kassa.*ein Getränk gratis/s);
assert.equal(birthday('.birthday-finder a[href="#adressen"]').text(), 'Adressen und Bedingungen');
assert.equal(birthday('[data-birthday-planner] tbody tr').length, 6);
assert.equal(birthday('#dienstag').nextUntil('h2').find('table').length, 0);
assert.equal(birthday('#dienstag').next('p').find('a[href="#terminplaner"]').length, 1);
for (const id of ['vor-ort', 'vergleich', 'formen', 'kostencheck', 'vorlauf', 'nachweis', 'plan']) {
  assert.equal(birthday(`#${id}`).length, 1, `birthday: keep #${id} deep link`);
}
assert.match(birthday('#kostencheck').text(), /48,50 oder 51,50 €.*50,40 oder 53,40 €/);
const birthdayFaq = JSON.parse(birthday('script[type="application/ld+json"]').first().text())['@graph']
  .find(item => item['@type'] === 'FAQPage');
assert.equal(birthdayFaq.mainEntity.length, 5);
assert.equal(birthday('#oeffis + p a[href="https://www.wienerlinien.at/erm%C3%A4%C3%9Figungen-und-freifahrt"]').length, 1);
assert.match(birthday('#zu-zweit').nextUntil('h2').find('tbody').text(), /18 Euro online oder 19,90 Euro an der Kassa.*24 Euro für eine Begleitung/s);
assert.match(birthday('#picart + p').text(), /Ausweis an der Kassa/);
const picartUpgrade = birthday('#picart-upgrade').nextUntil('h2');
assert.equal(picartUpgrade.find('a[href="https://3dpicart-museum.at/ticket-upgrade/"]').length, 1);
assert.match(picartUpgrade.text(), /ab zwei Personen.*7 € pro Person, auch für das Geburtstagskind.*28 € von Montag bis Freitag.*30 € am Wochenende und an Feiertagen/s);
assert.match(picartUpgrade.text(), /bestätigte Vorab-Reservierung.*nur.*wenn es verfügbar ist/s);
assert.match(birthdayFaq.mainEntity.find(item => item.name.includes('Ticket-Upgrade')).acceptedAnswer.text, /Nein.*7 € je Person.*auch für das Geburtstagskind/s);
assert.match(birthday('#vietsoup').nextUntil('h2').text(), /20 Euro Rabatt ab einer Rechnung von 50 Euro.*31\. Dezember und 1\. Jänner eine Schließung/s);
const golfrausch = birthday('#golfrausch').nextUntil('h2');
assert.equal(golfrausch.find('a[href="https://www.golfrausch.at/events/geburtstag-feiern/"]').length, 1);
assert.match(golfrausch.text(), /Sechs zahlende Personen.*mindestens zu siebt.*60 €.*ab 90 €.*1140 Wien/s);
for (const postcode of ['1010', '1020', '1060', '1100', '1110', '1150', '1210', '1220']) assert.ok(birthday('.table-scroll').text().includes(postcode));
assert.match(birthday('#moemax-geburtstag').nextUntil('h2').text(), /Newsletter.*Bonusheft.*nicht bestätigt/s);
const index = load(fs.readFileSync(path.join(docs, 'blog', 'index.html'), 'utf8'));
const moemax = load(fs.readFileSync(path.join(docs, 'blog/moemax-restaurant-burger-donut-wien.html'), 'utf8'));
assert.equal(moemax('main').attr('data-deal-expires'), '');
assert.equal(moemax('#wintercoupons + [data-valid-through]').attr('data-valid-through'), '2027-01-09T23:59:59+01:00');
assert.match(moemax('#wintercoupons + div').text(), /21\. Dezember 2026 bis 9\. Jänner 2027.*6 €.*7,50 €.*8,50 €.*9,50 €/s);
assert.equal(moemax('#filialen').next('ul').find('li a[href^="https://www.moemax.at/restaurant/"]').length, 4);
assert.match(moemax('#gutschein + p').text(), /endete am 30\. November 2026/);
assert.equal(index('h2 a[href="moemax-restaurant-burger-donut-wien.html"]').closest('article').attr('data-archive'), 'false');
const restaurants = load(fs.readFileSync(path.join(docs, 'blog/restaurant-gutscheine-wien.html'), 'utf8'));
const mealVoucherRows = restaurants('#essensgutscheine').nextUntil('h2').find('tbody tr');
assert.equal(mealVoucherRows.length, 5);
assert.match(mealVoucherRows.eq(0).text(), /Biberstraße 11.*Sodexo Restaurant Pass.*Edenred Ticket Restaurant.*vor Ort/s);
assert.match(mealVoucherRows.eq(1).text(), /Sonnenallee 31.*Edenred und Pluxee.*Betriebsurlaub bis einschließlich 8\. Jänner 2027/s);
assert.equal(mealVoucherRows.find('a[href^="https://"]').length, 5);
assert.match(mealVoucherRows.has('a[href="https://www.mikata.at/contact-us/"]').text(), /Hohenstaufengasse 2.*Pluxee und Edenred.*Dienstag bis Freitag von 11:30 bis 15:00 Uhr/s);
assert.match(mealVoucherRows.has('a[href="https://roterhiasl.at/kontakt/"]').text(), /Biberhaufenweg 228.*Pluxee Restaurant Karte.*Restaurant-Pass-Gutscheine/s);
assert.match(mealVoucherRows.has('a[href^="https://www.vinzirast.at/"]').text(), /Währinger Straße 19.*6. Jänner 2027 geschlossen.*Edenred- und Pluxee-Karten.*5 € Behälterpfand/s);
assert.equal(restaurants('main').attr('data-deal-expires'), '');
assert.equal(restaurants('script[src^="deal-status.js"]').length, 1);
const coupons = restaurants('#beispiele').nextUntil('h2');
assert.equal(coupons.find('li[data-valid-through="2026-12-31T23:59:59+01:00"]').length, 2);
assert.match(coupons.text(), /Kein bestätigter Liefergutschein/);
assert.match(restaurants('#kosten + p').text(), /50 €.*10 €.*40 €/s);
for (const [slug, page] of [['kinodonnerstag-wien-drei', kino], ['restaurant-gutscheine-wien', restaurants]]) {
  assert.equal(index(`h2 a[href="${slug}.html"]`).text(), page('title').text().replace(' | FreeFinder', ''));
}
const neighborhoods = [...districtGuides, ...newDistrictGuides.map(d => d.slug)];
assert.equal(new Set(neighborhoods).size, 22);
const topics = new Set();
for (const slug of neighborhoods) {
  const page = load(fs.readFileSync(path.join(docs, 'blog', slug + '.html'), 'utf8'));
  assert.equal(page('#gratis').nextUntil('h2').find('time').attr('datetime'), '2026-12-27', slug + ': verified local visit information');
  const plan = page('#route, #runde, #planen');
  assert.equal(plan.length, 1, slug);
  assert.ok(!topics.has(plan.text()), slug + ': distinct local planning question');
  topics.add(plan.text());
  assert.ok(plan.next('p').text().trim(), slug);
  assert.equal(index('h2 a[href="' + slug + '.html"]').text(), page('title').text().replace(' | FreeFinder', ''), slug);
  assert.equal(index(`h2 a[href="${slug}.html"]`).length, 1, `${slug}: discoverable from the blog`);
}
const dealPage = load(fs.readFileSync(path.join(docs, 'angebote-wien-heute.html'), 'utf8'));
for (const { slug, code, deals, free, reviewedOn = districtReviewDay } of newDistrictGuides) {
  const $ = load(fs.readFileSync(path.join(docs, 'blog', `${slug}.html`), 'utf8'));
  assert.equal(index(`h2 a[href="${slug}.html"]`).length, 1, slug);
  assert.equal(dealPage(`#graetzl .district-guide-grid a[href="/blog/${slug}.html"]`).length, 1, slug);
  assert.equal($('time').attr('datetime'), reviewedOn, slug);
  assert.match($('.article-image').attr('alt'), /^Symbolfoto: /, slug);
  for (const [kind, entries] of [['deal', deals], ['free', free]]) {
    assert.ok(entries.length >= 2, `${slug}: at least two verified ${kind} entries`);
    const items = $(`[data-district-item="${kind}"]`).toArray();
    assert.equal(items.length, entries.length, slug);
    for (const [at, [title, address, , source]] of entries.entries()) {
      const item = $(items[at]);
      assert.equal(item.find('h3').text(), title, slug);
      assert.ok(item.text().includes(`${address}, ${code} Wien`), slug);
      assert.ok(new URL(source).protocol === 'https:');
      assert.equal(item.find('a').first().attr('href'), source, slug);
    }
  }
}
const museums = load(fs.readFileSync(path.join(docs, 'blog', 'gratis-museen-wien-erster-sonntag.html'), 'utf8'));
const museumHours = museums('#oeffnungszeiten').nextUntil('h2');
assert.equal(museumHours.filter('h3').length, 5);
const pasqualati = museums('#pasqualatihaus').nextUntil('h2');
assert.match(pasqualati.text(), /10:00–13:00 und 14:00–17:00 Uhr.*Mölker Bastei 8.*ersten Sonntag.*kein Eintrittsticket.*vierten Stock ohne Lift/s);
assert.equal(pasqualati.find('a[href^="https://shop.wienmuseum.at/"]').length, 1);
assert.match(museumHours.text(), /10:00–18:00 Uhr.*Karlsplatz 8.*10:00–17:00 Uhr.*Hoher Markt 3.*10:00–17:00 Uhr.*Schulhof 2.*10:00–13:00 und 14:00–17:00 Uhr.*Probusgasse 6/s);
assert.match(museums('#geschlossen').next('ul').text(), /Pratermuseum.*Winterpause.*Hermesvilla.*Winterpause.*Virgilkapelle.*geschlossen/s);
assert.doesNotMatch(museumHours.text(), /Pratermuseum|Hermesvilla|Virgilkapelle/);
assert.equal(index('h2 a[href="gratis-museen-wien-erster-sonntag.html"]').length, 1);
assert.equal(museums('main').attr('data-deal-expires'), '');
assert.match(museumHours.filter('[data-valid-through]').text(), /3\. Jänner/);
assert.match(museumHours.text(), /Treppenlift wird.*derzeit nicht mit Rollstuhl zugänglich.*Wendeltreppe/s);
const voucherGuide = load(fs.readFileSync(path.join(docs, 'blog/gutscheine-wien.html'), 'utf8'));
assert.equal(voucherGuide('#arten').next('dl').find('dt').length, 4);
assert.equal(voucherGuide('#arten').next('dl').find('a[href="restaurant-gutscheine-wien.html#essensgutscheine"]').length, 1);
assert.match(voucherGuide('#wert + p').text(), /Rabattcoupon.*Rechnung auf 19 €.*Geschenkguthaben bleibt die Rechnung 24 €/);
const dancing = load(fs.readFileSync(path.join(docs, 'blog/dancing-noodles-20-euro-gutschein-wien.html'), 'utf8'));
assert.match(dancing('.hero-copy').text(), /Schönbrunner Straße 40.*Dienstag ist Ruhetag/s);
assert.match(dancing('.article-body').text(), /14\.30 Uhr oder vor 22 Uhr.*Ausgabe endete am 13\. Dezember 2026.*Einlösebedingungen auf deinem Bon/s);
assert.equal(dancing('#quelle').nextUntil('h2').find('a[href="https://www.dancingnoodles.at/public/"]').length, 1);
const lutz = load(fs.readFileSync(path.join(docs, 'blog/xxxlutz-schnitzel-happy-hour-wien.html'), 'utf8'));
assert.match(lutz('.hero-copy').text(), /Zwei Schnitzel um 8 €.*bis 8\. Dezember 2026/s);
assert.match(lutz('.article-body').text(), /Winterkarte bis 5\. Jänner 2027.*11,90 €.*14,90 €.*26,80 €.*29,80 €/s);
assert.match(lutz('.article-body').text(), /Hütteldorfer Straße 23.*Wagramer Straße 248.*18\.30 Uhr.*17\.30 Uhr/s);
const students = load(fs.readFileSync(path.join(docs, 'blog', 'studentenrabatte-wien.html'), 'utf8'));
assert.doesNotMatch(students('title').text(), /heute/i);
assert.match(students('#kategorien').nextUntil('h2').text(), /unter 26 Jahren.*Ab 1\. Jänner 2027.*310,40 € bei Einmalzahlung/s);
assert.equal(students('#kategorien').nextUntil('h2').find('a[href="https://www.wienerlinien.at/tarifanpassung-2027"]').length, 1);
assert.match(students('#nachweis').nextUntil('h2').text(), /19 bis 25 Jahren 15,50 € statt 18 €.*Studierendennachweis/s);
assert.match(students('#rechnung').nextUntil('h2').text(), /21,70 € für zwölf Monate.*Verkehrsverbund/s);
assert.equal(students('#aktuell').next('p').find('time').attr('datetime'), '2026-12-27');
const cinemaRates = students('#kino').nextUntil('h2');
assert.match(cinemaRates.text(), /7,50 € statt 8,50 €.*22:00 Uhr.*120 Minuten.*6,50 €.*121 bis 180 Minuten.*1 €.*181 Minuten 1,50 €/s);
assert.match(cinemaRates.text(), /Filmcasino.*Filmhaus.*27 Jahre.*gültigem Ausweis 1 €.*Kinokassa.*beim Onlinekauf nicht/s);
assert.equal(students('#aktuell').next('p').find('time').last().attr('datetime'), '2026-12-30');
const newYear = load(fs.readFileSync(path.join(docs, 'blog', 'silvester-wien-gratis.html'), 'utf8'));
assert.match(newYear('#silvesterpfad').next('p').text(), /31. Dezember 2026, von 14:00 bis 02:00 Uhr am 1. Jänner/);
assert.match(newYear('title').text(), /Silvester in Wien gratis feiern.*Silvesterpfad und Prater/);
assert.match(newYear('h1').text(), /Kinderprogramm.*Prater/);
assert.match(newYear('#vergleich').next('ul').text(), /Freyung.*14 bis 18 Uhr.*Graben.*19 Uhr.*Riesenradplatz.*22 bis 2 Uhr.*Neujahr/s);
assert.equal(newYear('#walzer').length, 1);
const afternoon = newYear('#silvesterpfad').nextUntil('h2');
const kids = afternoon.filter('[data-valid-through="2026-12-31T18:00:00+01:00"]');
assert.match(kids.text(), /Freyung.*14:00 bis 18:00 Uhr.*Helmi.*15:00 Uhr.*Kasperl.*15:35 Uhr.*Gartenpiraten.*17:00 Uhr/s);
assert.equal(kids.find('a[href^="https://kids.orf.at/"]').length, 1);
assert.match(afternoon.find('a[href="https://wienersilvesterpfad.at/acts/graben/"]').parent().text(), /Stephansdom.*am Graben.*bis 19:00 Uhr/s);
assert.doesNotMatch(afternoon.text(), /Kinderprogramm und Walzerkurse am Graben/);
assert.match(newYear('#prater').nextUntil('h2').text(), /12:00 Uhr.*18:00 bis 02:00 Uhr.*Fahrräder und Kinderwagen/s);
assert.match(newYear('#neujahr').next('p').text(), /1. Jänner: Riesenradplatz und Stephansplatz.*11:00 Uhr.*11:15 Uhr/s);
assert.equal(index('h2 a[href="silvester-wien-gratis.html"]').length, 1);
const pathFile = 'wiener-silvesterpfad-programm.html';
const programme = load(fs.readFileSync(path.join(docs, 'blog', pathFile), 'utf8'));
const programmeCard = index(`h2 a[href="${pathFile}"]`).closest('article');
assert.equal(programmeCard.length, 1);
assert.equal(programmeCard.attr('data-deal-expires'), '2027-01-01T02:00:00+01:00');
assert.equal(programme('main').attr('data-deal-expires'), programmeCard.attr('data-deal-expires'));
assert.equal(newYear(`a[href="${pathFile}#programm"]`).length, 1);
assert.equal(programme('#pfad-programm tbody tr').length, 8);
assert.equal(programme('#pfad-programm th[scope="row"] a[href^="https://wienersilvesterpfad.at/"]').length, 8);
assert.equal(programme('#pfad-programm [hidden]').length, 0, 'Full programme is available without the time filter');
assert.match(programme('#pfad-programm [data-start="23:00"][data-end="01:00"]').text(), /Millennial Gems/);
assert.equal(programme('a[href="https://www.wienerlinien.at/silvester-2026"]').length, 1);
const christmas = load(fs.readFileSync(path.join(docs, 'blog', 'weihnachtsmaerkte-wien.html'), 'utf8'));
assert.equal(christmas('#nach-weihnachten').nextUntil('h2').find('a[href="silvester-wien-gratis.html"]').length, 1);
const vacation = christmas('#weihnachtsferien').nextUntil('h2');
const days = vacation.find('li[data-valid-through]').toArray();
assert.equal(days.length, 14);
const ageLabels = [
  'Allgemeines Angebot', 'Allgemeines Angebot', 'ab 8 Jahren', 'Allgemeines Angebot',
  '8–13 Jahre', '3–13 Jahre', '6–10 Jahre', 'Familien, ohne Altersangabe',
  'Allgemeines Angebot', 'ab 7 Jahren', 'ab 6 Jahren', 'bis 13 Jahre', 'ab 2 Jahren', 'bis 13 Jahre',
];
for (const [i, item] of days.entries()) {
  const day = christmas(item);
  const date = new Date(Date.UTC(2026, 11, 24 + i)).toISOString().slice(0, 10);
  assert.equal(day.find('time').attr('datetime'), date);
  assert.ok(day.find('a[href^="https://"]').length, date + ': source link');
  assert.ok(day.find('strong').first().text().endsWith(ageLabels[i]), date + ': age or audience');
  assert.equal(day.attr('data-valid-through').slice(0, 10), date);
}
assert.equal(christmas(days[7]).attr('data-valid-through'), '2026-12-31T17:00:00+01:00');
assert.match(vacation.filter('[data-valid-through="2027-01-01T02:00:00+01:00"]').text(), /Silvesterpfad/);
assert.match(christmas(days[5]).text(), /Begleitperson.*ohne Anmeldung.*Kinderwagen.*Foyer/);
assert.match(christmas(days[6]).text(), /Nur für Kinder.*Nur für bereits angemeldete Kinder.*Anmeldefrist ist abgelaufen/);
assert.match(christmas(days[12]).text(), /16:10.*Gebärdensprache/);
assert.match(christmas('#museumssonntag').next('p').text(), /Treppenlift.*Rollstuhl.*Erdgeschoss.*Papierstadtcollage/s);
assert.equal(vacation.find('a[href="tel:+43140004005"]').length, 1);
assert.match(vacation.text(), /Die Anmeldung ist abgelaufen.*endete die Anmeldefrist am 23\. Dezember.*bereits angemeldete Kinder/s);
assert.equal(vacation.find('a[href="tel:+431404209222"]').length, 0, 'Do not direct readers to expired registration');
const planner = '/assets/FreeFinder-Weihnachtsferien-Wien-2026-27.pdf';
assert.equal(vacation.find(`a[href="${planner}"]`).length, 1);
assert.equal(newYear(`a[href="${planner}"]`).length, 1);
assert.equal(fs.readFileSync(path.join(docs, planner)).subarray(0, 5).toString(), '%PDF-');
assert.match(newYear('#neujahr').nextUntil('h2').text(), /1\. Jänner geschlossen.*19:00 bis 20:30 Uhr.*Maalo/s);
for (const [slug, prices, details] of [
  ['guenstig-doener-wien', ['4,50 €', '5,00 €', '6,50 €', '6,90 €'], [/1050.*Artikelpreis/s, /1020.*Pepsi oder Ayran/s, /1110.*Menüpreis bei Wolt/s, /1150.*Menüpreis bei Wolt/s]],
  ['guenstig-fruehstuecken-wien', ['1 €', '5,20 €', '6,20 €', '6,30 €', '4,90 €'], [/1220.*2\. Jänner 2027.*bis auf Widerruf.*nicht als Bestandteil/s, /1100.*ohne Getränk.*07:00–12:00/s, /1090.*Kaffee, Brioche.*1 € extra/s, /1070.*Sauerteigcroissant.*3,50 €.*2,80 €/s, /1010.*Kaffee und Croissant.*07:30 bis 10:00.*unbestätigt/s]],
]) {
  const $ = load(fs.readFileSync(path.join(docs, 'blog', `${slug}.html`), 'utf8'));
  const section = $('#preise').nextUntil('h2');
  assert.equal(section.find('time').attr('datetime'), guideDates[slug]);
  const table = section.filter('.table-scroll[tabindex="0"][aria-labelledby="preise"]');
  const entries = table.find('tbody tr');
  assert.deepEqual(entries.map((_, row) => $(row).find('strong').first().text()).get(), prices);
  entries.each((i, row) => {
    assert.match($(row).text(), details[i]);
    assert.ok($(row).find('a[href^="https://"]').length > 0);
  });
  assert.equal(index(`h2 a[href="${slug}.html"]`).length, 1);
  assert.equal(lunch('#weitere-preistipps').next('p').find(`a[href="${slug}.html"]`).length, 1);
}
const deliverySlug = 'app-gutscheine-wien';
const deliveryDeadline = '2026-12-31T23:59:59+01:00';
function checkDeliveryRows(page, ended) {
  const table = page('#lieferservice-vergleich').nextUntil('h2').find('table[aria-labelledby="lieferservice-vergleich"]');
  const rows = table.find('tbody tr').toArray().map(row => page(row));
  assert.deepEqual(rows.map(row => row.find('th[scope="row"] > a').text()), ['foodora', 'Wolt', 'Lieferando']);
  assert.deepEqual(rows.map(row => row.find('th[scope="row"]').text()),
    ['foodora', 'Wolt', ended ? 'Beendet Lieferando' : 'Lieferando']);
  assert.equal(rows[2].attr('data-valid-through'), deliveryDeadline);
  assert.equal(table.find('.ended-label').length, ended ? 1 : 0);
  if (ended) {
    const label = rows[2].find('th[scope="row"] > .ended-label');
    assert.equal(label.text(), 'Beendet ');
    assert.equal(label.next('a').attr('href'), 'lieferando-neu12-12-euro-gutschein-wien.html');
  }
  assert.equal(page('body.deal-is-expired').length, 0, 'Only the Lieferando voucher expires');
  return rows;
}
const delivery = load(fs.readFileSync(path.join(docs, 'blog', deliverySlug + '.html'), 'utf8'));
const comparison = delivery('#lieferservice-vergleich').nextUntil('h2');
const rows = checkDeliveryRows(delivery, true);
assert.match(rows[0].text(), /GENUSS.*Wiener Aktionsseite.*27\. Dezember 2026.*60 % Rabatt.*einzelne Bestellung.*dein Konto.*im Warenkorb abzieht.*keinen Mindestbestellwert/s);
assert.match(rows[1].text(), /7 € ab 16 €.*Kein öffentlicher allgemeiner Textcode.*früher geprüften Details/s);
assert.match(rows[2].text(), /12 € ab 20 € mit NEU12.*erste App-Bestellung/s);
assert.equal(comparison.find('a[href="lieferando-neu12-12-euro-gutschein-wien.html#stempelkarte"]').length, 1);
const cartTable = comparison.find('.table-scroll[tabindex="0"] table[aria-labelledby="warenkorb-test"]');
assert.equal(cartTable.length, 1);
const cartRows = cartTable.find('tbody tr').toArray().map(row => delivery(row));
assert.deepEqual(cartRows.map(row => row.find('th[scope="row"] a').text()), ['foodora', 'Lieferando', 'Wolt']);
assert.deepEqual(cartRows.map(row => row.find('th small').text()), ['Rennweg', 'Hauptbahnhof', 'Hauptbahnhof']);
assert.match(cartRows[0].find('th a').attr('href'), /\/oja8\/burger-king-rennweg-oja8$/);
assert.deepEqual(cartRows[0].find('td').toArray().map(cell => delivery(cell).text()), ['15,80 €', '0 € statt 3,99 €', '0,79 €', '16,59 €']);
assert.deepEqual(cartRows[1].find('td').toArray().map(cell => delivery(cell).text()), ['15,80 €', '1,99 €', '0,71 €', '18,50 €']);
assert.deepEqual(cartRows[2].find('td').toArray().map(cell => delivery(cell).text()), ['15,80 €', '0 € statt 3,09 €', '0,95 €', '16,75 €']);
assert.equal(comparison.find('time[datetime="2026-12-28T09:45:00+01:00"]').text(), '28. Dezember, 09:45 Uhr');
assert.match(comparison.text(), /Arsenalstraße 1, 1030 Wien.*foodora leitete auf Burger King Rennweg um.*keine Bestellung.*16,75 € ohne Wolt\+.*rechnerisch 19,84 €.*Termin wurde nicht gebucht.*2,10 € Kleinbestellgebühr.*12,34 €/s);
assert.match(comparison.text(), /vor dem Feld „Ermäßigungen“ die Anmeldung.*GENUSS wurden deshalb.*nicht nachgemessen.*NEU12 nötigen 20 €.*Lieferaktion automatisch angewendet, ohne Code/s);
assert.match(comparison.text(), /Bestandskunden/);
assert.equal(comparison.find('.table-scroll[tabindex="0"] table[aria-labelledby="lieferservice-vergleich"]').length, 1);
for (const row of rows) {
  assert.equal(row.find('a[href^="https://"]').length, 1);
  const provider = load(fs.readFileSync(path.join(docs, 'blog', row.find('th a').attr('href')), 'utf8'));
  assert.equal(provider('a[href="app-gutscheine-wien.html#lieferservice-vergleich"]').length, 1);
}
assert.equal(delivery('link[rel="canonical"]').attr('href'), 'https://freefinder.at/blog/app-gutscheine-wien.html');
assert.equal(index('h2 a[href="app-gutscheine-wien.html"]').length, 1);
const lunchCard = index('h2 a[href="guenstig-essen-wien.html"]');
assert.equal(lunchCard.length, 1);
assert.match(lunchCard.text(), /Mittagessen unter 10 €/u);
for (const slug of ['guenstig-essen-wien', 'geburtstag-gratis-wien', 'kinodonnerstag-wien-drei']) {
  assert.equal(index(`.topic-nav a[href="${slug}.html"]`).length, 1);
  for (const filename of ['index.html', 'angebote-wien-heute.html']) {
    const page = load(fs.readFileSync(path.join(docs, filename), 'utf8'));
    const url = `/blog/${slug}.html`;
    assert.ok(page('a[href]').toArray().some(link => new URL(page(link).attr('href'), 'https://freefinder.at/').pathname === url),
      `${filename}: links to ${slug}`);
  }
}
for (const slug of [
  'lugner-city-50-prozent-gastronomie-5-oktober-2026',
  'interpolburger-2-euro-wien',
  'duru-doener-350-wien-2026',
  'stroeck-bio-wiederweckerl-112-wien',
]) {
  assert.ok(archiveReview[slug].remove, slug);
  assert.equal(fs.existsSync(path.join(docs, 'blog', slug + '.html')), false, slug);
  assert.equal(index(`a[href="${slug}.html"]`).length, 0, slug);
  assert.equal(sitemap('loc').filter((_, node) => sitemap(node).text() === `https://freefinder.at/blog/${slug}.html`).length, 0, slug);
}

// Targeted regeneration must not touch unrelated articles or the shared feed.
fs.mkdirSync(path.join(root, 'tmp'), { recursive: true });
const fixture = fs.mkdtempSync(path.join(root, 'tmp', 'freefinder-vienna-seo-test-'));
try {
  for (const filename of ['scripts/original-deal-photo.mjs', 'scripts/deal-photo-contract.mjs', 'scraper/deal-image-subject.js','scraper/owner-gallery-offers.js','scraper/product-photo-evidence.js','scraper/reviewed-product-assets.js','scraper/offer-photo-scope.js','scraper/deal-enrichment-state.js','scraper/owned-catalog-photos.js', 'scripts/server-blog-content.mjs', 'scripts/generate-topic-guides.mjs', 'scripts/polish-website.mjs', 'scripts/blog-visuals.mjs', 'scripts/blog-photo-catalog.mjs', 'scripts/deal-photos.mjs', 'scripts/blog-backfill-20261018.mjs', 'scripts/blog-backfill-20261030.mjs', 'scripts/blog-backfill-20261105.mjs', 'scripts/blog-backfill-20261120.mjs', 'scripts/blog-district-guides.mjs', 'scripts/blog-vienna-guides.mjs',
    'scripts/blog-archive-review.mjs', 'scripts/blog-archive-20261227.json', 'reviews/blog-weekly-state.json', 'scripts/restaurant-guides.mjs',
    'scripts/savings-guides.mjs', 'scripts/seasonal-guides.mjs', 'reviews/deal-guides.json', 'docs/sitemap.xml']) {
    const destination = path.join(fixture, filename);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(path.join(root, filename), destination);
  }
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(fixture, 'node_modules'), 'dir');
  fs.mkdirSync(path.join(fixture, 'docs/blog'));
  fs.copyFileSync(path.join(docs, 'blog/index.html'), path.join(fixture, 'docs/blog/index.html'));
  // Replay the latest published item expiration, even if a newer one is due but not yet published.
  const endedAt = lunch('[data-valid-through]:has(.ended-label)').toArray()
    .map(node => Date.parse(lunch(node).attr('data-valid-through')) + 1000);
  const replayAt = Math.max(Date.parse('2026-10-21T10:00:00+02:00'), ...endedAt);
  execFileSync(process.execPath, [path.join(fixture, 'scripts/generate-topic-guides.mjs'), ...slugs.slice(0, 2)], {
    env: { ...process.env, SEO_NOW: new Date(replayAt).toISOString() },
  });
  assert.deepEqual(fs.readdirSync(path.join(fixture, 'docs/blog')).sort(), ['index.html', ...slugs.slice(0, 2).map(slug => `${slug}.html`)].sort());
  const regeneratedIndex = load(fs.readFileSync(path.join(fixture, 'docs/blog/index.html'), 'utf8'));
  assert.equal(regeneratedIndex('h2 a[href="geburtstag-gratis-wien.html"]').length, 1);
  assert.equal(regeneratedIndex('h2 a[href="guenstig-essen-wien.html"]').text(), lunchCard.text());
  for (const slug of slugs.slice(0, 2)) {
    assert.equal(fs.readFileSync(path.join(fixture, 'docs/blog', `${slug}.html`), 'utf8'), fs.readFileSync(path.join(docs, 'blog', `${slug}.html`), 'utf8'));
  }
  // Regenerate the comparison on both sides of the Vienna year boundary.
  for (const [instant, ended] of [[deliveryDeadline, false], ['2027-01-01T00:00:00+01:00', true]]) {
    execFileSync(process.execPath, [path.join(fixture, 'scripts/generate-topic-guides.mjs'), deliverySlug], {
      env: { ...process.env, SEO_NOW: instant },
    });
    checkDeliveryRows(load(fs.readFileSync(path.join(fixture, 'docs/blog', deliverySlug + '.html'), 'utf8')), ended);
  }
  assert.equal(fs.existsSync(path.join(fixture, 'docs/deals.json')), false);
} finally {
  fs.rmSync(fixture, { recursive: true, force: true });
}
console.log('Vienna SEO checks passed: metadata, sitemap, visible FAQs, addresses, links, images, archives and targeted regeneration.');
