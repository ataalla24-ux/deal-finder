import assert from 'node:assert/strict';
import fs from 'node:fs';
import { load } from 'cheerio';
import { polishHtml } from './polish-website.mjs';
import { archiveReview, originalGuides, revisedGuides } from './blog-archive-review.mjs';

const read = file => fs.readFileSync(new URL(`../docs/${file}`, import.meta.url), 'utf8');
const file = 'blog/gratis-wien-wochenende.html';
const html = read(file);
const $ = load(html);
const canonical = `https://freefinder.at/${file}`;
assert.equal($('link[rel="canonical"]').attr('href'), canonical);
const expiryValue = $('main').attr('data-deal-expires');
assert.match(expiryValue, /^\d{4}-\d{2}-\d{2}T23:59:59\+0[12]:00$/);
const lastDay = new Date(expiryValue);
const viennaClock = new Intl.DateTimeFormat('de-AT', {
  timeZone: 'Europe/Vienna', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
assert.equal(viennaClock.format(lastDay), '23:59:59');
const sunday = new Date(`${expiryValue.slice(0, 10)}T12:00:00Z`);
assert.equal(sunday.getUTCDay(), 0);
const weekendDate = offset => new Date(sunday.getTime() + offset * 86_400_000);
const dateLabel = new Intl.DateTimeFormat('de-AT', { timeZone: 'UTC', day: 'numeric', month: 'long' });
const checked = $('#quelle').next('p').find('time').attr('datetime');
assert.match(checked, /^\d{4}-\d{2}-\d{2}$/);
const isNewYearPreview = expiryValue.startsWith('2027-01-03') && $('h1').text().includes('1. bis 3. Jänner 2027');
assert.ok(checked >= weekendDate(isNewYearPreview ? -7 : -4).toISOString().slice(0, 10) && checked <= expiryValue.slice(0, 10),
  'Verify the dated New Year preview within a week and regular editions between Wednesday and Sunday');
const article = JSON.parse($('script[type="application/ld+json"]').first().text())['@graph'].find(node => node['@type'] === 'Article');
assert.equal(article.datePublished, '2026-11-13');
const holidayNotice = $('#feiertag-8-dezember').next('p');
const holidayChecked = holidayNotice.find('time').attr('datetime') || checked;
const sourceLinkMaintenance = html.includes('Der ursprüngliche Stadteintrag zu diesem vergangenen Termin ist nicht mehr erreichbar.') ? '2026-12-14' : checked;
assert.equal(article.dateModified, [checked, holidayChecked, sourceLinkMaintenance].sort().at(-1));
const viennaDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna' }).format(new Date());
if (viennaDay >= '2026-12-02' && viennaDay <= '2026-12-08') {
  assert.equal(holidayNotice.find('a[href="weihnachtsmaerkte-wien.html#8-dezember"]').length, 1);
}
for (const [offset, day] of ['freitag', 'samstag', 'sonntag'].entries()) {
  assert.ok($(`#${day}`).text().includes(dateLabel.format(weekendDate(offset - 2))));
  const section = $(`#${day}`).nextUntil('h2');
  assert.match(section.text(), /0 €/);
  assert.match(section.text(), /\b\d{1,2}:\d{2}\b/);
  assert.match(section.text(), /\b1\d{3} Wien\b/);
  assert.ok(section.find('a[href^="https://"]').length);
}
const index = load(read('blog/index.html'));
const card = index('h2 a[href="gratis-wien-wochenende.html"]').closest('.post-card');
assert.equal(card.length, 1);
assert.equal(card.attr('data-topic'), 'freizeit');
assert.equal(card.attr('data-deal-expires'), expiryValue);
if (expiryValue.startsWith('2026-12-20')) {
  for (const [day, guide, source, details] of [
    ['freitag', 'mdw-pop-up-adventkalender-wien-gratis', 'https://www.mdw.ac.at/advent/', /16:00 Uhr.*Kutschkermarkt.*1180 Wien/s],
    ['samstag', 'x-mak-wintermarkt-wien-gratis', 'https://www.mak.at/veranstaltung/x-mak_winter_markt_2026_2026-12-19_1300', /13:00 bis 20:00 Uhr.*Fritz-Wotruba-Promenade.*14:00 bis 17:00 Uhr.*gratis, ohne Anmeldung.*regulären Museumsausstellungen.*Ticket/s],
    ['sonntag', 'modellbahn-mexikoplatz-wien-gratis', 'https://www.mbv-mexikoplatz.com/fahrtage', /14:00 bis 18:00 Uhr.*Mexikoplatz 1.*1020 Wien.*nicht als gratis ausgewiesen/s],
  ]) {
    const tip = $(`#${day}`).nextUntil('h2');
    assert.match(tip.text(), details);
    assert.equal(tip.find(`a[href="${source}"]`).length, 1, day);
    assert.equal(tip.find(`a[href="${guide}.html"]`).length, 1, day);
  }
  assert.equal(card.find('img').attr('src'), '/assets/blog/photos/mak-stubenring.jpg');
  assert.ok($('a[rel="license"][href="https://creativecommons.org/licenses/by-sa/4.0/"]').length);
}
if (isNewYearPreview) {
  for (const [day, guide, source, details] of [
    ['freitag', 'silvester-wien-gratis.html#neujahr', 'https://www.wintermarkt.at/silvester/neujahr/', /11:00 Uhr.*Riesenradplatz.*Leinwand/s],
    ['samstag', 'weihnachtsmaerkte-wien.html', 'https://www.weihnachtsmarkt-schoenbrunn.at/wissenswertes', /10:00 bis 19:00 Uhr.*Ehrenhof.*kein Ticket.*weder eine Schlossbesichtigung noch den Lichtergarten/s],
    ['sonntag', 'gratis-museen-wien-erster-sonntag.html#oeffnungszeiten', 'https://www.wienmuseum.at/roemermuseum', /10:00 bis 17:00 Uhr.*Hoher Markt 3.*Treppenlift.*stufenlosen Zugang/s],
  ]) {
    const tip = $(`#${day}`).nextUntil('h2');
    assert.match(tip.text(), details);
    assert.equal(tip.find(`a[href="${source}"]`).length, 1, day);
    assert.equal(tip.find(`a[href="${guide}"]`).length, 1, day);
  }
  assert.equal(card.find('img').attr('src'), '/assets/blog/photos/riesenrad.jpg');
  assert.equal($('.article-image').attr('src'), '/assets/blog/photos/riesenrad.jpg');
}
const expiry = lastDay.getTime() + 1000;
const archived = load(polishHtml(html, file, expiry));
assert.match(archived('title').text(), /Archiv/);
assert.equal(archived('[data-deal-status-banner][hidden]').length, 0);
const archiveIndex = load(polishHtml(read('blog/index.html'), 'blog/index.html', expiry));
assert.equal(archiveIndex('h2 a[href="gratis-wien-wochenende.html"]').closest('.post-card').attr('data-archive'), 'true');
const sitemap = load(read('sitemap.xml'), { xml: true });
const entry = sitemap('loc').filter((_, loc) => sitemap(loc).text() === canonical).parent();
assert.equal(entry.length, 1);
const lastmod = entry.find('lastmod').text();
assert.match(lastmod, /^\d{4}-\d{2}-\d{2}$/);
assert.ok(lastmod >= article.dateModified, 'Sitemap maintenance must not predate a visible update');
assert.ok(lastmod <= viennaDay, 'Sitemap must not claim a future modification');
if (lastmod > article.dateModified) assert.ok($('body').hasClass('deal-is-expired'), 'A later lastmod reflects the visible archive publication');

const adventFile = 'blog/weihnachtsmaerkte-wien.html';
const adventHtml = read(adventFile);
const advent = load(adventHtml);
const home = load(read('index.html'));
assert.equal(home(`.discovery-seasonal a[href="/${adventFile}"]`).length, 1);
assert.equal($('.article-body a[href="weihnachtsmaerkte-wien.html"]').length, 1);
assert.equal(advent('link[rel="canonical"]').attr('href'), `https://freefinder.at/${adventFile}`);
const markets = advent('#maerkte').nextUntil('h2').filter('h3');
assert.deepEqual(markets.map((_, heading) => advent(heading).attr('id')).get(),
  ['rathausplatz', 'prater', 'spittelberg', 'favoriten', 'schoenbrunn', 'hirschstetten']);
for (const market of markets.toArray()) {
  const hours = advent(market).next('p');
  assert.match(hours.text(), /\b\d{2}:\d{2}\b/);
  assert.ok(hours.find('a[href^="https://"]').length);
}
assert.equal(advent('#heiligabend').next('ul').find('li').length, 4);
const openToday = advent('#heute').nextUntil('h2').text();
assert.match(openToday, /20\. November bis 20\. Dezember 2026.*außer am 7\. und 8\. Dezember/s);
assert.match(openToday, /keine Live-Anzeige/);
const holiday = advent('[id="8-dezember"]').nextUntil('h2');
assert.equal(holiday.filter('h3').length, 5);
assert.match(holiday.text(), /Dienstag, 8\. Dezember 2026.*gratis Punsch und Gebäck.*Eintritt frei/s);
const adventArticle = JSON.parse(advent('script[type="application/ld+json"]').first().text())['@graph'].find(node => node['@type'] === 'Article');
assert.equal(adventArticle.dateModified, '2026-12-28');
assert.match(advent('.article-meta').text(), /28\. Dezember 2026/);
assert.match(advent('#ferienspiel + p').text(), /Anmeldung ist abgelaufen.*bereits angemeldete Kinder/s);
assert.match(advent('#zwischen-den-jahren + ul').text(), /Antike Münzgeschichten.*Nur für bereits angemeldete Kinder/s);
assert.match(advent('[id="8-dezember"]').text(), /^Archiv:/);
for (const [hours, place] of [['18:00–22:00', '1160 Wien'], ['10:00 bis 20:00', '1220 Wien'], ['12:00 bis 20:00', '1040 Wien'], ['11:00 bis 21:30', '1070 Wien'], ['19:30 Uhr', '1130 Wien']]) {
  assert.ok(holiday.filter('p').toArray().some(element => {
    const tip = advent(element);
    return tip.text().includes(hours) && tip.text().includes(place) && tip.find('a[href^="https://"]').length > 0;
  }));
}
assert.equal(holiday.find('a[href="https://la21.wien/termine/"]').length, 1);
assert.match(holiday.text(), /ursprüngliche Eintrag zu diesem vergangenen Termin ist nicht mehr erreichbar/);
assert.match(holiday.text(), /Winterpunsch mit und ohne Alkohol und Gebäck, ohne Kauf oder Anmeldung/);
assert.match(holiday.text(), /Lichterpfad ab 16:00 Uhr/);
assert.doesNotMatch(holiday.text(), /Tag im ORF/);
const punsch = advent('#punschpreise').nextUntil('h2');
assert.equal(punsch.find('li').length, 5);
assert.deepEqual(punsch.find('li strong:last-child').map((_, item) => advent(item).text()).get(),
  ['7,80 € an der Kassa', '7,00 € an der Kassa', '10,00 € an der Kassa', '10,50 € an der Kassa', '10,80 € an der Kassa']);
assert.equal(punsch.find('a[href="https://durchblicker.at/punschpreis-vergleich"]').length, 1);
assert.match(punsch.text(), /keine Einheitspreise oder heutigen Preiszusagen/);
assert.equal(advent('#mit-kindern').nextUntil('h2').filter('h3').length, 3);
assert.match(advent('#nach-weihnachten').nextUntil('h2').text(), /25\. und 26\. Dezember.*6\. Jänner 2027.*Neujahrskonzert/s);
for (const id of ['heute', 'punschpreise', 'mit-kindern', 'nach-weihnachten']) {
  assert.equal(advent(`#${id}`).length, 1);
  assert.ok(advent(`a[href="#${id}"]`).length);
}
assert.match(advent('#deals').nextUntil('h2').text(), /Leihschlittschuhe.*4 €.*Erwachsene zahlen/s);
assert.doesNotMatch(adventHtml, /vorteils[ -]?club|Montagsrabatt im Prater/i);
const christmasDays = advent('#weihnachten-gratis').nextUntil('h2');
assert.equal(christmasDays.find('time').attr('datetime'), '2026-12-20');
assert.match(christmasDays.text(), /0 €/);
assert.deepEqual(christmasDays.find('tbody tr').toArray().map(row => advent(row).find('td').map((_, cell) => advent(cell).text()).get()), [
  ['09:00–12:00', 'Geschlossen', 'Geschlossen'],
  ['10:00–14:00', 'Geschlossen', '10:00–18:00'],
  ['06:30–17:30', '06:30–17:30', '06:30–17:30'],
  ['10:00–18:30', '10:00–22:00', '10:00–22:00'],
]);
assert.equal(advent('a[href="#weihnachten-gratis"]').length, 2);
assert.ok(advent('a[rel="license"][href="https://creativecommons.org/licenses/by-sa/4.0/"]').length);
assert.equal(index('h2 a[href="weihnachtsmaerkte-wien.html"]').length, 1);
assert.equal(sitemap('loc').filter((_, loc) => sitemap(loc).text() === `https://freefinder.at/${adventFile}`).length, 1);
assert.equal(polishHtml(adventHtml, adventFile, Date.parse('2026-11-27T22:00:00+01:00')), adventHtml);
assert.match(load(polishHtml(adventHtml, adventFile, Date.parse('2027-01-07T00:00:00+01:00')))('title').text(), /Archiv/);

const birthday = load(read('blog/geburtstag-gratis-wien.html'));
assert.equal(birthday('.birthday-finder [data-category]').length, 11);
for (const id of ['therme-wien', 'xxxlutz', 'das-flash']) {
  assert.equal(birthday(`.birthday-finder [data-category]:not([data-free]) a[href="#${id}"]`).length, 1);
}
assert.deepEqual(birthday('.birthday-finder [data-free] a').map((_, a) => birthday(a).attr('href')).get(),
  ['#donauturm-ticketkauf', '#madame-tussauds', '#picart', '#geier']);
assert.equal(birthday('.article-body > h2').eq(1).attr('id'), 'terminplaner');
for (const link of birthday('.birthday-finder a').toArray()) assert.equal(birthday(birthday(link).attr('href')).length, 1);
assert.equal(birthday('.article-body > h2').first().attr('id'), 'ohne-begleitung');
const solo = birthday('#ohne-begleitung').nextUntil('h2');
assert.equal(solo.find('a[href="#donauturm-ticketkauf"],a[href="#madame-tussauds"]').length, 2);
assert.doesNotMatch(solo.text(), /Watertuin|Starbucks/);
const conditionalOffers = birthday('#geburtstag-mit-bedingungen').nextUntil('h2');
assert.match(conditionalOffers.text(), /Reservierung.*vollzahlenden erwachsenen Begleitung.*20 € Rabatt ab 50 € Rechnung.*persönliche Gutschein/s);
assert.deepEqual(conditionalOffers.find('a').map((_, a) => birthday(a).attr('href')).get(),
  ['#watertuin-kosten', '#vietsoup', '#starbucks', '#mcdonalds']);
assert.equal(birthday('#watertuin-kosten + p a[href="https://www.watertuin.at/aktionen"]').length, 1);
assert.equal(birthday('#vietsoup + p a[href="https://vietsoup.at/"]').length, 1);
assert.equal(birthday('#vietsoup + p time').attr('datetime'), '2026-12-27');
assert.equal(birthday('[data-birthday-window]').length, 6);
assert.match(birthday('#zu-zweit').next('p').text(), /27\. Dezember 2026/);
assert.match(birthday('#watertuin-kosten').nextUntil('h2').find('tbody tr').last().text(), /24\. und 31\.12\..*33,50 Euro.*100,50 Euro/);
assert.match(birthday('#kostencheck').text(), /48,50 oder 51,50 € mit Online-Begleitticket, 50,40 oder 53,40 € an der Kassa/);
const birthdayGift = birthday('#geburtstagsgeschenke-kinder').nextUntil('h2');
assert.match(birthdayGift.text(), /Müller.*1200 Wien.*LENNI Kids Club Karte.*31\. Dezember 2026.*Für 2027 ist keine Verlängerung bestätigt/s);
assert.equal(birthdayGift.find('a[href^="https://millennium-city.at/"]').length, 3);
assert.match(birthdayGift.text(), /Dauerausstellung.*für alle 0 €.*Gruppen ab zehn/s);
const birthdayFood = birthday('#kaffee-essen-geburtstag').nextUntil('h2');
const birthdayShops = birthday('#geburtstagsgutscheine-shops').nextUntil('h2');
const birthdayFamily = birthday('#familie-freizeit-gutscheine').nextUntil('h2');
assert.equal(birthdayFood.find('li').length, 4);
assert.equal(birthdayShops.find('tbody tr').length, 6);
assert.equal(birthdayShops.find('li').length, 8);
assert.equal(birthdayFamily.find('li').length, 4);
for (const section of [birthdayFood, birthdayShops, birthdayFamily]) {
  assert.equal(section.find('time').attr('datetime'), '2026-12-10');
  for (const offer of section.find('tbody tr, li').toArray()) {
    assert.ok(birthday(offer).find('a[href^="https://"]').length, 'Each birthday offer needs an original source');
  }
}
assert.match(birthdayFood.text(), /Gold-Status.*30 Tage.*Neuanmeldung reicht nicht/s);
assert.match(birthdayFood.text(), /Nicht als aktuell bestätigt:.*Tchibo.*IKEA Family Österreich/s);
assert.match(birthday('#starbucks').nextUntil('h2').text(), /1.500 Sterne.*zwölf Monaten.*Flughafen Wien/s);
assert.match(birthdayShops.find('tr').filter((_, row) => birthday(row).text().includes('Marionnaud')).text(), /15 €, 20 € oder 25 € Rabatt ab 50 €/);
assert.match(birthdayShops.find('li').filter((_, row) => birthday(row).text().startsWith('Rituals')).text(), /Kauf von mindestens einem Produkt.*30 Tagen/s);
assert.match(birthdayFamily.text(), /sieben Tage davor.*14 Tage.*kein allgemeiner Gratisbesuch.*kein freier Eintritt/s);
for (const id of ['kaffee-essen-geburtstag', 'geburtstagsgutscheine-shops', 'familie-freizeit-gutscheine']) {
  assert.equal(birthday(`.article-contents a[href="#${id}"]`).length, 1);
}
const bogo = load(read('blog/eins-plus-eins-wien.html'));
const foodOffers = bogo('#essen-zu-zweit').nextUntil('h2');
assert.equal(foodOffers.filter('h3').length, 4);
assert.equal(foodOffers.find('time').attr('datetime'), '2026-12-10');
assert.match(foodOffers.text(), /1100 Wien.*31\. Jänner 2027.*1060 Wien.*Ende 2026.*1220 Wien.*31\. Dezember 2026.*1150 Wien.*3\. Jänner 2027/s);
assert.equal(foodOffers.find('a[href^="https://"]').length, 5);
assert.equal(index('h2 a[href="eins-plus-eins-wien.html"]').closest('article').attr('data-topic'), 'essen');
// Expired one-off events must not reappear alongside the dated weekend listings.
for (const slug of [
  'dermann-coca-cola-weihnachtstruck-wien-liesing',
  'nuje-mittagsmenue-espresso-1-euro-wien',
  'topf-deckel-fleischmarkt-gratis-suppe-wien',
  'weihnachtspostamt-wien-stadthalle',
]) {
  const relative = `blog/${slug}.html`;
  assert.ok(archiveReview[slug].remove, slug);
  assert.equal(fs.existsSync(new URL('../docs/' + relative, import.meta.url)), Boolean(archiveReview[slug].referenceArchive), slug);
  assert.equal(index(`a[href="${slug}.html"]`).length, 0, slug);
  assert.equal(sitemap('loc').filter((_, node) => sitemap(node).text() === 'https://freefinder.at/' + relative).length, 0, slug);
}
const concertGuide = load(read('blog/gratis-adventkonzerte-wien.html'));
assert.equal(concertGuide('main').attr('data-deal-expires'), '2027-01-06T20:30:00+01:00');
const concertDates = concertGuide('#termine').nextUntil('h2').find('tr[data-valid-through]');
assert.deepEqual(concertDates.map((_, row) => concertGuide(row).find('time').attr('datetime')).get(), [
  '2026-12-27', '2026-12-30', '2027-01-01', '2027-01-02', '2027-01-03', '2027-01-06',
]);
const concertsFinished = concertGuide('body.deal-is-expired').length === 1;
if (concertsFinished) {
  assert.ok(Date.parse(concertGuide('main').attr('data-deal-expires')) < Date.now());
  assert.equal(concertGuide('[data-deal-status-banner]:not([hidden])').length, 1);
}
assert.match(concertGuide('#zaehlkarten + p').text(), /sind vorbei.*abgesagt/);
assert.equal(index('h2 a[href="gratis-adventkonzerte-wien.html"]').closest('article').attr('data-archive'), String(concertsFinished));
assert.equal(home('.discovery-seasonal a[href="/blog/gratis-adventkonzerte-wien.html"]').length, 0, 'Ended Advent concerts are no longer promoted on the home page');
for (const slug of ['silvester-wien-gratis','foodora-60-prozent-rabatt-genuss-wien']) {
  assert.equal(home('.discovery-seasonal a[href="/blog/' + slug + '.html"]').length, 1);
}
// The model railway remains a dated event with automatic expiry.
{
  const slug = 'modellbahn-mexikoplatz-wien-gratis';
  const expires = '2026-12-27T18:00:00+01:00';
  const file = `blog/${slug}.html`;
  const html = read(file);
  const event = load(html);
  const eventCard = index(`h2 a[href="${slug}.html"]`).closest('.post-card');
  assert.equal(eventCard.length, 1, slug);
  assert.equal(eventCard.attr('data-deal-expires'), expires, slug);
  assert.equal(eventCard.find('img').attr('src'), '/assets/blog/photos/modellbahn-blauer-blitz.jpg');
  assert.equal(event('link[rel="canonical"]').attr('href'), `https://freefinder.at/${file}`);
  assert.equal(event('.article-body time').attr('datetime'), '2026-12-14');
  assert.ok(event('a[href="https://www.mbv-mexikoplatz.com/fahrtage"]').length);
  assert.match(event('.article-body').text(), /Eintritt frei.*20\. Dezember.*24\. Dezember.*27\. Dezember/s);
  assert.equal(concertGuide(`a[href="${slug}.html"]`).length, 1);
  const listing = sitemap('url').filter((_, row) => sitemap(row).find('loc').text() === `https://freefinder.at/${file}`);
  assert.equal(listing.length, 1);
  assert.equal(listing.find('lastmod').text(), '2026-12-14');
  assert.match(load(polishHtml(html, file, Date.parse(expires) + 1000))('title').text(), /Archiv/);
}

// Former event dates are historical context, not expiry dates for the visitor guides.
for (const [slug, photo, source] of [
  ['x-mak-wintermarkt-wien-gratis', 'mak-stubenring', 'https://www.mak.at/xmak2026'],
  ['mdw-pop-up-adventkalender-wien-gratis', 'kutschkermarkt', 'https://www.mdw.ac.at/advent/'],
]) {
  const file = `blog/${slug}.html`;
  const rendered = load(polishHtml(read(file), file, Date.parse('2027-01-07T12:00:00+01:00')));
  assert.equal(rendered('[data-deal-page], [data-valid-through], body.deal-is-expired').length, 0, slug);
  assert.doesNotMatch(rendered('title').text(), /Archiv|Aktion beendet/);
  assert.equal(rendered('#quelle').nextUntil('h2').find(`a[href="${source}"]`).length, 1, slug);
  assert.equal(concertGuide(`a[href="${slug}.html"]`).length, 1);
  const eventCard = index(`h2 a[href="${slug}.html"]`).closest('.post-card');
  assert.equal(eventCard.find('img').attr('src'), `/assets/blog/photos/${photo}.jpg`);
}
// Keep the originally researched rates pinned while testing the current price paragraphs.
function museumRates(slug, section, originalRates) {
  const page = load(read('blog/' + slug + '.html'));
  assert.match(originalGuides.find(g => g.slug === slug).sections[section].body, originalRates, slug);
  assert.equal(page('#tipp-' + (section + 1) + ' + p').text(), revisedGuides.find(g => g.slug === slug).sections[section].body, slug);
  return page;
}
const mak = museumRates('x-mak-wintermarkt-wien-gratis', 2, /18 € online oder 19 € an der Kassa.*8,50 € online oder 9,50 € vor Ort/s);
assert.match(mak('.article-body').text(), /11\. bis 13\..*18\. bis 20\. Dezember 2026.*13 bis 20 Uhr.*14 bis 17 Uhr gratis und ohne Anmeldung/s);
assert.match(mak('#tipp-3 + p').text(), /Unter 19 Jahren.*Dienstags von 18 bis 21 Uhr/s);
const mdw = load(read('blog/mdw-pop-up-adventkalender-wien-gratis.html'));
assert.match(mdw('.article-body').text(), /Steinheilgasse 3A.*Sverigestraße 1A.*weder Anmeldung noch Reservierung/s);
assert.match(mdw('.article-body').text(), /Handelskai am 20\. Dezember 2026.*kurzfristig abgesagt/s);
for (const eventId of ['119214', '119215', '119216']) {
  assert.equal(mdw('#quelle').nextUntil('h2').find(`a[href="https://www.mdw.ac.at/veranstaltung/?g=88826&v=${eventId}"]`).length, 1);
}
museumRates('filmsommer-moebelmuseum-wien-gratis', 3, /20 € inklusive Audioguide/);
const remise = museumRates('adventmarkt-remise-wien-gratis', 2, /12 €.*26 €.*siebten Geburtstag.*2 €.*11 €/s);
assert.match(remise('.article-body').text(), /18\. bis 20\. Dezember 2026.*14 bis 21 Uhr frei.*siebten Geburtstag/s);
const flixbus = load(read('blog/flixbus-drei-10-prozent-rabatt-wien.html'));
assert.match(flixbus('.hero-copy').text(), /pausiert.*19\. Dezember 2026 bis 10\. Jänner 2027.*nur Reisen bis 18\. Dezember 2026/s);
assert.match(flixbus('.article-body').text(), /24 € auf 22 €.*7 kg.*20 kg/s);
console.log('Weekend, Advent, birthday and event guides: verified copy, source links, expiry, sitemap and date planner.');
