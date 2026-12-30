import { load } from 'cheerio';
import { backfillCovers } from './blog-backfill-20261018.mjs';
import { catchupCovers } from './blog-backfill-20261030.mjs';
import { novemberGuides, heldRecheckGuides } from './blog-backfill-20261105.mjs';
import { november20Guides } from './blog-backfill-20261120.mjs';
import { photoVisual } from './blog-photo-catalog.mjs';
import { newDistrictGuides, districtGuideLinks } from './blog-district-guides.mjs';

// Editorial subject metadata is retained for generators; images are photographs.
export const covers = {
  'da-luigi-pizza-abholung-33-cm-wien': { lines: ['Da Luigi Wien'], topic: '33-cm-Pizza zum Abholen im Alsergrund', tone: 'yellow' },
  'helloworld-wien-20-prozent-online-reservierung': { lines: ['Helloworld Wien'], topic: '20 Prozent mit Online-Reservierung im Alsergrund', tone: 'green' },
  'dermann-coca-cola-weihnachtstruck-wien-liesing': { lines: ['DerMann'], topic: 'Coca-Cola Weihnachtstruck Wien: DerMann am 18.12.', tone: 'yellow' },
  'topf-deckel-fleischmarkt-gratis-suppe-wien': { lines: ['Topf & Deckel'], topic: 'Topf & Deckel Wien: gratis Suppe oder Getränk zum Lunch', tone: 'yellow' },
  'nuje-mittagsmenue-espresso-1-euro-wien': { lines: ['Nuje'], topic: 'Nuje Wien: Espresso um 1 € zum Mittagsmenü in Penzing', tone: 'yellow' },
  'freiherz-wien-kinder-essen-gratis-sonntag': { lines: ['Freiherz'], topic: 'Freiherz Wien: Kinder essen sonntags gratis am Campus', tone: 'yellow' },
  'vamos-doener-wien-20-prozent-schwedenplatz': { lines: ['Vamos Döner'], topic: 'Vamos Döner Wien: 20 % Rabatt am Franz-Josefs-Kai', tone: 'yellow' },
  'schueler-doener-waehringer-strasse-1090-wien': { lines: ['Schüler-Döner'], topic: 'Schüler-Döner in 1090 Wien: 4,95 € ab 14 Uhr', tone: 'yellow' },
  'griessinger-wien-griessbrei-mini-bowls': { lines: ['Grießinger'], topic: 'Grießinger Wien: 3 Mini-Bowls Grießbrei um 9,90 €', tone: 'yellow' },
  'hitomi-naschmarkt-1plus1-lachsmaki-wien': { lines: ['Hitomi Naschmarkt'], topic: 'Hitomi Naschmarkt Wien: 1+1 Lachsmaki im Dezember', tone: 'yellow' },
  'schmankerl-braeu-backhuhn-990-wien-simmering': { lines: ['Schmankerl-Bräu'], topic: 'Backhuhn um 9,90 € im Schmankerl-Bräu Wien Simmering', tone: 'yellow' },
  'napoleon-gratis-kaffee-querfeld-bonusclub-wien': { lines: ['Napoleon'], topic: 'Gratis Kaffee im Napoleon Wien? So geht der Bonusclub', tone: 'yellow' },
  'noodle-king-magenta-moments-fruehlingsrollen-wien': { lines: ['Noodle King'], topic: 'Noodle King Wien: 6 Mini-Frühlingsrollen mit Magenta', tone: 'yellow' },
  'ryanair-fluege-ab-wien-jaenner-februar-2027': { lines: ['Ryanair ab Wien'], topic: 'Flüge ab Wien im Winter 2027', tone: 'yellow' },
  'adventmarkt-remise-wien-gratis': { lines: ['Adventmarkt Remise'], topic: 'Kostenlose Adventtipps in Wien', tone: 'blue' },
  'pizzeria-conte-pizza-2plus1-wien': { lines: ['Pizzeria Conte'], topic: '2+1 Pizza zum Abholen in Penzing', tone: 'yellow' },
  'x-mak-wintermarkt-wien-gratis': { lines: ['X-MAK Wintermarkt'], topic: 'Kostenloser Designmarkt in Wien', tone: 'blue' },
  'mdw-pop-up-adventkalender-wien-gratis': { lines: ['mdw Adventkalender'], topic: 'Kostenlose Pop-up-Konzerte in Wien', tone: 'blue' },
  'modellbahn-mexikoplatz-wien-gratis': { lines: ['Modellbahn am Mexikoplatz'], topic: 'Fahrtage mit freiem Eintritt', tone: 'blue' },
  'stroeck-newsletter-kaffee-1-euro-wien': { lines: ['Ströck Newsletter-Kaffee'], topic: 'Kleiner Kaffee um 1 Euro', tone: 'yellow' },
  'burgerista-westfield-club-menue-wien-donauzentrum': { lines: ['BURGERISTA Clubmenüs'], topic: 'Burger im Donau Zentrum', tone: 'yellow' },
  'haveli-express-20-prozent-abholung-wien-floridsdorf': { lines: ['Haveli Express'], topic: 'Indisch zum Abholen in Floridsdorf', tone: 'yellow' },
  ...Object.fromEntries(newDistrictGuides.map(({code, slug, short}) => [
    slug, { lines: [short], topic: `Grätzl-Guide für ${code} Wien`, tone: 'green' },
  ])),
  'leopoldstadt-1020-wien-angebote': { lines: ['Prater und Leopoldstadt'], topic: 'Grätzl-Guide für 1020 Wien', tone: 'green' },
  'rudolfsheim-fuenfhaus-1150-wien-angebote': { lines: ['Deals am Westbahnhof'], topic: 'Grätzl-Guide für 1150 Wien', tone: 'blue' },
  'donaustadt-1220-wien-angebote': { lines: ['Donaustadt 1+1 und gratis'], topic: 'Grätzl-Guide für 1220 Wien', tone: 'yellow' },
  'neubau-1070-wien-gratis-guenstig': { lines: ['Neubau gratis und günstig'], topic: 'Grätzl-Guide für 1070 Wien', tone: 'green' },
  'favoriten-1100-wien-angebote': { lines: ['Favoriten 1+1 und gratis'], topic: 'Grätzl-Guide für 1100 Wien', tone: 'yellow' },
  'dcip-bistro-pizza-1plus1-wien-favoriten': { lines: ['DCIP Bistro Pizza'], topic: 'Pizza 1+1 zur Abholung in Favoriten', tone: 'yellow' },
  'mokka-millennium-city-eroeffnung-wien': { lines: ['Mokka am Handelskai'], topic: 'Kaffee und Gebäck zur Eröffnung', tone: 'yellow' },
  'weihnachtspostamt-wien-stadthalle': { lines: ['Weihnachtspostamt Wien'], topic: 'Weihnachtspost in der Stadthalle', tone: 'rose' },
  'gratis-adventkonzerte-wien': { lines: ['Gratis Adventkonzerte'], topic: 'Kostenlose Adventmusik in Wien', tone: 'blue' },
  'gratis-museen-wien-erster-sonntag': { lines: ['Gratis Museen in Wien'], topic: 'Erster Sonntag im Monat', tone: 'blue' },
  'silvester-wien-gratis': { lines: ['Silvester in Wien'], topic: 'Gratis zum Jahreswechsel', tone: 'rose' },
  'feiertage-wien-supermaerkte': { lines: ['Einkauf in Wien'], topic: 'Sonderöffnungszeiten', tone: 'green' },
  'wiener-linien-tickets-preise': { lines: ['Wiener Linien'], topic: 'Ticketvergleich', tone: 'green' },
  'wiener-eistraum-rabatt': { lines: ['Wiener Eistraum'], topic: 'Eintritt und Verleih', tone: 'green' },
  'semesterferien-wien-gratis': { lines: ['Semesterferien'], topic: 'Mit Kindern in Wien', tone: 'green' },
  'gratis-probetraining-wien': { lines: ['Probetraining'], topic: 'Wiener Fitnessstudios', tone: 'green' },
  'valentinstag-wien-unter-20-euro': { lines: ['Valentinstag'], topic: 'Wien zu zweit', tone: 'green' },
  'fast-food-gutscheine-wien': { lines: ['Fast-Food-Gutscheine'], topic: 'Abholung und Clubpreise', tone: 'green' },
  'all-you-can-eat-wien-unter-15-euro': { lines: ['Buffets in Wien'], topic: 'All you can eat', tone: 'green' },
  'wiener-silvesterpfad-programm': { lines: ['Wiener Silvesterpfad'], topic: 'Musik und Tanz in Wien', tone: 'rose' },
  'guenstig-doener-wien': { lines: ['Döner in Wien'], topic: 'Vier Preise nach Bezirk', tone: 'yellow' },
  'guenstig-fruehstuecken-wien': { lines: ['Frühstück in Wien'], topic: 'Frühstückspreise vergleichen', tone: 'yellow' },
  "abra-kebapra-kebab-getraenk-5-euro-wien": { lines: ['Abra Kebapra'], topic: 'Kebab mit Getränk in der Leopoldstadt', tone: 'yellow' },
  'panda-eis-fruehstueck-kaffee-wien-ronacher': { lines: ['PANDA EIS'], topic: 'Frühstück beim Ronacher', tone: 'yellow' },
  'koefteci-wien-gratis-suppe-sandwich': { lines: ['Köfteci'], topic: 'Suppe zum Sandwich in Wien', tone: 'green' },
  'smash-king-schueler-dueruem-wien-favoriten': { lines: ['Smash King'], topic: 'Schüler-Mittagessen in Favoriten', tone: 'yellow' },
  'merkez-huehner-doener-getraenk-wien-favoriten': { lines: ['Merkez Restaurant'], topic: 'Hühner-Döner in Favoriten', tone: 'yellow' },
  'burger-brothers-gamer-menue-wien-brigittenau': { lines: ['Burger Brothers'], topic: 'Burger-Box in Brigittenau', tone: 'yellow' },
  'weihnachtsmaerkte-wien': { lines: ['Weihnachtsmärkte Wien'], topic: 'Advent in Wien', tone: 'rose' },
  'dahab-doener-1plus1-wien-floridsdorf': { lines: ['Dahab Döner 1+1'], topic: 'Döner in Floridsdorf', tone: 'yellow' },
  'aura-doener-eroeffnung-299-wien-ottakring': { lines: ['Aura Döner'], topic: 'Eröffnung in Ottakring', tone: 'yellow' },
  'zushi-market-babenbergerstrasse-eroeffnung-wien': { lines: ['Zushi Market Eröffnung'], topic: 'Bowl und Buffet in der Inneren Stadt', tone: 'green' },
  'm2-la-romana-pizza-ab-850-wien-meidling': { lines: ['M2 La Romana'], topic: 'Pizza in Meidling', tone: 'yellow' },
  'stroeck-bio-wiederweckerl-112-wien': { lines: ['Ströck Bio-Wiederweckerl'], topic: 'Wiener Bäckerei-Aktion', tone: 'yellow' },
  'magenta-black-week-20-prozent-handytarife-oesterreich': { lines: ['Magenta Black Week'], topic: 'Handytarife in Österreich', tone: 'yellow' },
  'paramount-plus-black-friday-75-prozent-oesterreich': { lines: ['Paramount+ Black Friday'], topic: 'Streamingangebot in Österreich', tone: 'yellow' },
  'aida-pink-weeks-gutschein-wien': { lines: ['AÏDA Pink Weeks'], topic: 'Kaffeehaus-Gutscheine in Wien', tone: 'rose' },
  'bombshell-beauty-eroeffnungsrabatt-wien': { lines: ['Bombshell Beauty'], topic: 'Eröffnung am Alsergrund', tone: 'rose' },
  'schinakl-pizza-rabatt-wien-alte-donau': { lines: ['Schinakl Pizza'], topic: 'Pizza-Aktion an der Alten Donau', tone: 'yellow' },
  'burgermanufaktur-3-hamburger-wien-hernals': { lines: ['Burgermanufaktur'], topic: 'Drei Hamburger in Hernals', tone: 'yellow' },
  'vienna-sweets-3plus1-wien-neuer-markt': { lines: ['Vienna Sweets 3+1'], topic: 'Süße Mitbringsel am Neuer Markt', tone: 'yellow' },
  ...backfillCovers,
  ...catchupCovers,
  ...Object.fromEntries([...novemberGuides, ...heldRecheckGuides, ...november20Guides].map(guide => [guide.slug, { lines: [guide.title], topic: guide.eyebrow, tone: 'yellow' }])),
  'xxxlutz-schnitzel-happy-hour-wien': { lines: ['XXXLutz Happy Hour'], topic: 'Schnitzel und Grillteller in Wien', tone: 'yellow' },
  'napoleon-kinder-happy-hour-wien': { lines: ['Napoleon Kinder-Happy-Hour'], topic: 'Familienessen in Kagran', tone: 'green' },
  'dancing-noodles-20-euro-gutschein-wien': { lines: ['Dancing Noodles'], topic: 'Essen in Margareten', tone: 'green' },
  'gratis-omv-kaffee': { lines: ['OMV VIVA', 'Winterkaffee mit jö.'], topic: 'Kaffee & Getränke', tone: 'yellow' },
  'blumencafe-kaffee-kuchen-6-euro-wien': { lines: ['Blumencafé', 'Kaffee & Kuchen.'], topic: 'Kaffeepause in Währing', tone: 'green' },
  'wien-guides': { lines: ['Deals & Gutscheine', 'in Wien.'], topic: 'FreeFinder Blog', tone: 'green' },
  'guenstig-essen-wien': { lines: ['Günstig essen', 'in Wien.'], topic: 'Essen nach Bezirk', tone: 'green' },
  'geburtstag-gratis-wien': { lines: ['Geburtstag', 'in Wien.'], topic: 'Essen, Eintritt & Erlebnisse', tone: 'rose' },
  'kinodonnerstag-wien-drei': { lines: ['KinoDonnerstag', 'mit Drei.'], topic: 'Kino in Wien', brand: 'drei', tone: 'blue' },
  'anker-winterheissgetraenk-20-prozent-wien': { lines: ['ANKER', 'Heißgetränke.'], topic: 'Kaffee & Getränke', brand: 'anker', tone: 'yellow' },
  'autodoc-30-euro-gutschein': { lines: ['AUTODOC', 'Gutscheine.'], topic: 'Online sparen', brand: 'autodoc', tone: 'blue' },
  'dahab-doener-1plus1-wien': { lines: ['Dahab Döner', 'in Wien.'], topic: 'Döner & Aktionen', tone: 'green' },
  'duru-doener-350-wien-2026': { lines: ['Duru Döner', 'Thaliastraße.'], topic: 'Döner in Wien', brand: 'duru', tone: 'green' },
  'duru-kebab-wien-wolt-rabatt': { lines: ['Duru Kebab', 'in Wien.'], topic: 'Bestellen & sparen', brand: 'duru', tone: 'green' },
  'foodora-60-prozent-rabatt-genuss-wien': { lines: ['Foodora', 'Gutschein GENUSS.'], topic: 'Code & Bedingungen', brand: 'foodora', tone: 'rose' },
  'ganesha-10-euro-gutschein-50-euro-wien': { lines: ['Ganesha', 'Restaurant.'], topic: 'Restaurant-Gutschein in Wien', brand: 'ganesha', tone: 'yellow' },
  'gratis-gemuese-kebab-h11-wien': { lines: ['H11', 'Gemüse-Kebab.'], topic: 'Kebab in Wien', tone: 'green' },
  'gratis-heissgetraenk-ikea-wien': { lines: ['IKEA', 'Kaffee & Tee.'], topic: 'IKEA Family in Wien', brand: 'ikea', tone: 'blue' },
  'gratis-pizza-wien-laziz-food': { lines: ['Wiener Laziz Food', 'Pizza-Angebote.'], topic: 'Bestellen in Wien', brand: 'laziz', tone: 'green' },
  'guess-shopping-week-20-prozent-wien': { lines: ['GUESS', 'Shopping Week.'], topic: 'Mode & Rabatte', brand: 'guess', tone: 'rose' },
  'ikea-1-euro-fruehstueck-wien': { lines: ['Frühstück', 'bei IKEA.'], topic: 'Essen in Wien', brand: 'ikea', tone: 'yellow' },
  'interpolburger-2-euro-wien': { lines: ['Interpolburger', 'in Wien.'], topic: 'Burger & Aktionen', tone: 'yellow' },
  'kebab-1-euro-wien-yusis-1030': { lines: ['Yusis x 1030', 'Kebab in Wien.'], topic: 'Wien Landstraße', tone: 'green' },
  'lieferando-plus-drei-wien': { lines: ['Lieferando+', 'mit Drei.'], topic: 'Lieferbedingungen & Vorteile', brand: 'lieferando', tone: 'yellow' },
  'loving-hut-dog-1plus1-wien': { lines: ['Loving Hut', 'Neubau.'], topic: 'Vegan essen in Wien', brand: 'lovinghut', tone: 'green' },
  'lugner-city-50-prozent-gastronomie-5-oktober-2026': { lines: ['Lugner City', 'Gastronomie.'], topic: 'Wien Rudolfsheim-Fünfhaus', tone: 'rose' },
  'magenta-moments-kino-1plus1-wien': { lines: ['Magenta Moments', 'Kino in Wien.'], topic: 'Kinotickets & Vorteile', brand: 'magenta', tone: 'rose' },
  'moebelix-20-prozent-teppiche-wien': { lines: ['Möbelix', 'Teppich-Angebote.'], topic: 'Wohnen & sparen', brand: 'moebelix', tone: 'blue' },
  'papa-duck-bowl-wien-1plus1-gratis': { lines: ['Papa Duck', 'Bowls in Wien.'], topic: 'Essen in Mariahilf', brand: 'papaduck', tone: 'green' },
  'pizza-rando-3-doener-zum-preis-von-2-wien': { lines: ['Pizza Rando', 'Döner in Wien.'], topic: 'Wien Brigittenau', tone: 'yellow' },
  'pizzamann-drei-plus-wien': { lines: ['PizzaMann', 'mit Drei Plus.'], topic: 'Pizza & Bedingungen', brand: 'pizzamann', tone: 'blue' },
  'ryanair-ibiza-ab-5598-wien-oktober-2026': { lines: ['Ryanair', 'Wien – Ibiza.'], topic: 'Flüge ab Wien', brand: 'ryanair', tone: 'blue' },
  'starbucks-5-euro-rabatt-kaffee5-wien': { lines: ['Starbucks', 'Gutschein KAFFEE5.'], topic: 'Kaffee in Wien', brand: 'starbucks', tone: 'green' },
  'filmsommer-moebelmuseum-wien-gratis': { lines: ['Filmsommer', 'Möbelmuseum Wien.'], topic: 'Kino & Kultur', tone: 'blue' },
  'open-house-wien-2026-gratis': { lines: ['Open House', 'Wien.'], topic: 'Architektur entdecken', tone: 'blue' },
  'wien-meine-geschichte-gratis-eintritt': { lines: ['Wien Museum', 'Meine Geschichte.'], topic: 'Kultur & Eintritt', tone: 'yellow' },
  'gratis-wien-wochenende': { lines: ['Gratis in Wien', 'dieses Wochenende.'], topic: 'Freizeit in Wien', tone: 'blue' },
  'app-gutscheine-wien': { lines: ['App-Gutscheine', 'in Wien.'], topic: 'Aktivieren & einlösen', tone: 'blue' },
  'eins-plus-eins-wien': { lines: ['1+1-Aktionen', 'in Wien.'], topic: 'Vergleichen & sparen', tone: 'rose' },
  'gratis-essen-wien': { lines: ['Gratis essen', 'in Wien.'], topic: 'Angebote & Voraussetzungen', tone: 'green' },
  'gratis-kaffee-wien': { lines: ['Gratis Kaffee', 'in Wien.'], topic: 'Kaffee & Getränke', tone: 'yellow' },
  'gutscheine-wien': { lines: ['Gutscheine', 'in Wien.'], topic: 'Codes & Bedingungen', tone: 'rose' },
  'kostenlose-angebote-wien': { lines: ['Kostenlose Angebote', 'in Wien.'], topic: 'Entdecken & einlösen', tone: 'green' },
  'kostenlose-freizeitangebote-wien': { lines: ['Kostenlose Freizeit', 'in Wien.'], topic: 'Kultur, Sport & Erlebnisse', tone: 'blue' },
  'produktproben-wien': { lines: ['Produktproben', 'in Wien.'], topic: 'Samples & Verkostungen', tone: 'yellow' },
  'rabatte-wien': { lines: ['Rabatte', 'in Wien.'], topic: 'Preise vergleichen', tone: 'rose' },
  'restaurant-gutscheine-wien': { lines: ['Restaurant-', 'Gutscheine in Wien.'], topic: 'Essen & sparen', tone: 'green' },
  'studentenrabatte-wien': { lines: ['Studentenrabatte', 'in Wien.'], topic: 'Vorteile fürs Studium', tone: 'blue' },
};

const escape = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const legacy = /(?:current-ios\/|og-preview|og-home-|\/blog\/covers\/)/;
export function blogVisual(slug, currentImage = '') {
  const key = Object.hasOwn(covers, slug) ? slug : legacy.test(currentImage) ? 'wien-guides' : null;
  if (!key) return null;
  return photoVisual(key, covers[key]);
}

export function polishBlogCardVisuals(html, filename) {
  if (!['index.html', 'blog/index.html'].includes(filename)) return html;
  return html.replace(/<article\b[^>]*class="[^"]*\b(?:post-card|blog-card)\b[^"]*"[\s\S]*?<\/article>/g, fragment => {
    const $ = load(fragment);
    const href = $('a[href]').first().attr('href');
    const image = $('img').first();
    if (!href || !image.length) return fragment;
    const visual = blogVisual(href.split('/').pop().replace(/\.html$/, ''), image.attr('src'));
    if (!visual) return fragment;
    const element = image.parent().is('picture') ? image.parent() : image;
    return fragment.replace($.html(element), visualPicture(visual, { eager: image.attr('loading') === 'eager' }));
  });
}

export function visualPicture(visual, { article = false, eager = false, sizes: customSizes } = {}) {
  const sizes = customSizes || (article ? '(max-width: 760px) calc(100vw - 40px), 760px' : '(max-width: 620px) calc(100vw - 40px), (max-width: 950px) calc((100vw - 60px) / 2), 354px');
  return `<picture><source type="image/webp" srcset="${visual.thumbnail} 480w, ${visual.webp} 1200w" sizes="${sizes}"><img${article ? ' class="article-image"' : ''} src="${visual.src}" alt="${escape(visual.alt)}" width="${visual.width}" height="${visual.height}" loading="${eager ? 'eager' : 'lazy'}" decoding="async"></picture>`;
}

const discoveryTopics = [
  ['guenstig-essen-wien', 'Essen in Wien', 'only-noodle-biang-biang-1plus1-wien'],
  ['gratis-kaffee-wien', 'Kaffee', 'gratis-kaffee-wien'],
  ['eins-plus-eins-wien', '1+1-Aktionen', 'papa-duck-pizza-donnerstag-1plus1-wien'],
  ['geburtstag-gratis-wien', 'Geburtstag', 'geburtstag-gratis-wien'],
  ['kinodonnerstag-wien-drei', 'Kino in Wien', 'kinodonnerstag-wien-drei'],
  [null, 'Alle Angebote', 'wiener-riesenrad-1plus1-gutschein'],
];
const discoveryGuides = {
  'guenstig-essen-wien': 'Günstig essen nach Bezirk',
  'geburtstag-gratis-wien': 'Geburtstag: Essen & Eintritt',
  'kinodonnerstag-wien-drei': 'KinoDonnerstag in Wien',
  'gratis-kaffee-wien': 'Gratis Kaffee in Wien',
  'eins-plus-eins-wien': '1+1-Angebote vergleichen',
  'restaurant-gutscheine-wien': 'Restaurant-Gutscheine',
  'gutscheine-wien': 'Gutscheine in Wien',
  'rabatte-wien': 'Rabatte richtig vergleichen',
  'kostenlose-freizeitangebote-wien': 'Freizeit in Wien',
  'studentenrabatte-wien': 'Vorteile für Studierende',
  'app-gutscheine-wien': 'Lieferdienste im Preisvergleich',
  'guenstig-fruehstuecken-wien': 'Frühstückspreise vergleichen',
  'guenstig-doener-wien': 'Dönerpreise in Wien',
  'gratis-museen-wien-erster-sonntag': 'Museen mit freiem Eintritt',
  'produktproben-wien': 'Produktproben und Cashback',
  'foodsharing-wien-gratis-lebensmittel': 'Lebensmittel teilen',
  'kostenlose-angebote-wien': 'Kostenlose Angebote finden',
  'gratis-essen-wien': 'Wann ist das Essen gratis?',
  'gratis-heissgetraenk-ikea-wien': 'Heißgetränke bei IKEA',
};

// Pick stable guides in the same subject area. Keep the more specific text links
// within the article and use the cards for additional, distinct destinations.
const food = ['guenstig-essen-wien', 'restaurant-gutscheine-wien', 'eins-plus-eins-wien',
  'guenstig-doener-wien', 'gratis-essen-wien', 'app-gutscheine-wien', 'foodsharing-wien-gratis-lebensmittel'];
const leisure = ['kostenlose-freizeitangebote-wien', 'gratis-museen-wien-erster-sonntag', 'kinodonnerstag-wien-drei',
  'geburtstag-gratis-wien', 'studentenrabatte-wien', 'kostenlose-angebote-wien', 'guenstig-essen-wien'];
const discounts = ['gutscheine-wien', 'app-gutscheine-wien', 'rabatte-wien', 'studentenrabatte-wien',
  'produktproben-wien', 'kostenlose-angebote-wien', 'eins-plus-eins-wien', 'restaurant-gutscheine-wien'];
function readingList(own, linked) {
  const relevant = /-1[012]\d0-wien-/.test(own) ? [food[0], leisure[0], leisure[1], food[1], ...leisure, ...food]
    : /kaffee|cafe|fruehstueck|heissgetraenk|starbucks|anker-|stroeck|baeckerei/.test(own)
      ? ['gratis-kaffee-wien', 'guenstig-fruehstuecken-wien', 'gratis-heissgetraenk-ikea-wien', ...food]
    : /foodora|lieferando|wolt|app-gutschein/.test(own) ? ['app-gutscheine-wien', 'gutscheine-wien', ...food]
    : /kino|freizeit|eintritt|museum|museen|advent|modellbahn|silvester|wochenende|wintermarkt|feuerwehr|weihnacht|open-house|tussauds|riesenrad|evo-|fitness|therme|padel|clever-fit|geburtstag|remise|filmsommer/.test(own) ? leisure
    : /-oesterreich|shein|matratzen|moebelix|autodoc|hot-hofer|ryanair|topwash|produktproben|^rabatte|^gutscheine|studenten|^kostenlose-angebote/.test(own) ? discounts
    : food;
  const choices = [...new Set([...relevant, ...linked, ...discounts])].filter(slug =>
    slug !== own && Object.hasOwn(discoveryGuides, slug) && blogVisual(slug));
  const photos = new Set();
  return [...choices.filter(slug => !linked.includes(slug)), ...choices].filter(slug => {
    const src = blogVisual(slug).src;
    if (photos.has(src)) return false;
    photos.add(src);
    return true;
  }).slice(0, 3);
}

const districtNames = new Map([
  ...newDistrictGuides.map(({code, name}) => [code, name]),
  [1020, 'Leopoldstadt'], [1070, 'Neubau'], [1100, 'Favoriten'], [1150, 'Rudolfsheim-Fünfhaus'],
  [1180, 'Währing'], [1220, 'Donaustadt'],
]);
function districtDirectory() {
  // Währing has a section with a local example instead of a separate landing page.
  const paths = new Map(districtGuideLinks.map(([code, slug]) => [code, slug + '.html']));
  paths.set(1180, 'guenstig-essen-wien.html#1180');
  return [...paths].sort(([a],[b]) => a - b).map(([code, href]) =>
    `<a href="${href}"><span>${code}</span> ${escape(districtNames.get(code))}</a>`).join('');
}

function photoTopics(relative = false) {
  const topics = relative ? discoveryTopics : [
    ['kostenlose-freizeitangebote-wien', 'Gratis-Freizeit', 'wiener-riesenrad-1plus1-gutschein'], ...discoveryTopics.slice(0, -1),
  ];
  return `<nav class="topic-nav visual-topics" aria-label="Wiener Ratgeber">${topics.map(([slug, label, image]) => `<a href="${slug ? `${relative ? '' : '/blog/'}${slug}.html` : '/angebote-wien-heute.html'}">${visualPicture(blogVisual(image), { sizes: '(max-width: 620px) 120px, 180px' })}<span>${escape(label)}</span></a>`).join('')}</nav>`;
}

// Keep the same presentation after future targeted article/feed regeneration.
export function polishVisualDiscovery(html, filename) {
  const home = filename === 'index.html';
  const blog = /^blog\/[^/]+\.html$/.test(filename);
  if (!home && !blog && filename !== 'angebote-wien-heute.html') return html;
  html = html.replace(/\s*<link\b[^>]*href="\/visual-refresh\.css(?:\?[^"]*)?"[^>]*>/g, '');
  html = html.replace('</head>', `  <link rel="stylesheet" href="/visual-refresh.css?v=${home ? '20261127' : '20261030'}">\n</head>`);
  if (home) {
    const band = `<section class="discovery-band" aria-labelledby="discoveryTitle"><div class="discovery-inner"><div class="discovery-heading"><h2 id="discoveryTitle">Wien nach Thema entdecken</h2><a href="/blog/#bezirke">Alle Bezirke</a></div><p class="discovery-seasonal"><a href="/blog/foodora-60-prozent-rabatt-genuss-wien.html">foodora Gutscheine in Österreich</a><a href="/blog/weihnachtsmaerkte-wien.html" data-until="2027-01-06T22:00:00+01:00">Weihnachtsmärkte in Wien</a><a href="/blog/silvester-wien-gratis.html" data-until="2027-01-01T23:59:59+01:00">Silvester gratis in Wien</a></p>${photoTopics()}</div></section>`;
    const existing = /<section class="discovery-band"[\s\S]*?<\/section>/;
    if (existing.test(html)) html = html.replace(existing, band);
    else html = html.replace(/<section class="section app-section"/, `${band}\n      <section class="section app-section"`);
    html = html.replace(/<a\b[^>]*class="deal-card has-photo"[\s\S]*?<\/a>/g, fragment => {
      const $ = load(fragment);
      const href = $('a').attr('href') || '';
      const slug = href.includes('restaurant-gutscheine-wien') ? 'restaurant-gutscheine-wien'
        : href.includes('ganesha') ? 'ganesha-10-euro-gutschein-50-euro-wien'
        : href.includes('#1080') ? 'cafe-hummel-kaffee-250-wien'
        : href.includes('geburtstag') ? 'haikky-eroeffnung-gratis-essen-wien-1-november' : '';
      const picture = $('picture.deal-thumb');
      if (!slug || !picture.length) return fragment;
      return fragment.replace($.html(picture), visualPicture(blogVisual(slug), { sizes: '(max-width: 620px) 110px, 130px' }).replace('<picture>', '<picture class="deal-thumb">'));
    });
  } else if (filename === 'blog/index.html') {
    html = html.replace(/(<nav aria-label="Wiener Bezirke">)[\s\S]*?<\/nav>/, (_, start) => start + districtDirectory() + '</nav>');
    html = html.replace(/<nav class="topic-nav(?: visual-topics)?" aria-label="Wiener Ratgeber">[\s\S]*?<\/nav>/, photoTopics(true));
  } else if (blog) {
    const $ = load(html);
    if (!$('.article-body').length || !$('.article-layout').length) return html;
    const own = filename.slice(5, -5);
    const linked = $('.related-links a[href]').toArray().map(a => ($(a).attr('href') || '').split(/[?#]/)[0].split('/').pop().replace(/\.html$/, ''));
    const slugs = readingList(own, linked);
    const section = `<section class="article-discovery" aria-labelledby="moreViennaTitle"><h2 id="moreViennaTitle">Weitere Ratgeber</h2><div class="discovery-guides">${slugs.map(slug => `<a class="discovery-guide" href="/blog/${slug}.html">${visualPicture(blogVisual(slug))}<span>${escape(discoveryGuides[slug])}</span></a>`).join('')}</div></section>`;
    const existing = /<section class="article-discovery"[\s\S]*?<\/section>/;
    html = existing.test(html) ? html.replace(existing, section) : html.replace('</main>', `${section}\n  </main>`);
  }
  return html;
}

export function polishBlogVisuals(html, filename) {
  if (!/^blog\/[^/]+\.html$/.test(filename)) return html;
  html = html.replace(/(<link\b[^>]*href="(?:\/blog\/)?blog\.css)(?:\?[^"]*)?"/g, '$1?v=20261228"');
  const $ = load(html);
  const slug = filename.slice(5, -5);
  const hero = $('.article-image, .article-cover img').first();
  const visual = blogVisual(slug === 'index' ? 'wien-guides' : slug, $('meta[property="og:image"]').attr('content') || hero.attr('src'));
  if (!visual) return html;
  const social = `https://freefinder.at${visual.src}`;
  // Replace the complete picture, including AVIF sources, not just its fallback img.
  if (hero.length) {
    const element = hero.parent().is('picture') ? hero.parent() : hero;
    html = html.replace($.html(element), visualPicture(visual, { article: hero.hasClass('article-image'), eager: true }));
  }
  const metadata = { 'og:image': social, 'og:image:secure_url': social, 'og:image:type': 'image/jpeg',
    'og:image:width': String(visual.width), 'og:image:height': String(visual.height), 'og:image:alt': visual.alt, 'twitter:image': social, 'twitter:image:alt': visual.alt };
  const seen = new Set();
  html = html.replace(/<meta\b[^>]*>/g, tag => {
    const meta = load(tag)('meta');
    const name = meta.attr('property') || meta.attr('name');
    if (!Object.hasOwn(metadata, name)) return tag;
    seen.add(name);
    return `<meta ${name.startsWith('twitter:') ? 'name' : 'property'}="${name}" content="${escape(metadata[name])}">`;
  });
  const additions = Object.entries(metadata).filter(([name]) => !seen.has(name)).map(([name, value]) =>
    `  <meta ${name.startsWith('twitter:') ? 'name' : 'property'}="${name}" content="${escape(value)}">`).join('\n');
  if (additions) html = html.replace('</head>', `${additions}\n</head>`);
  html = html.replace(/(<script\b[^>]*type="application\/ld\+json"[^>]*>)([\s\S]*?)(<\/script>)/g, (whole, start, text, end) => {
    const data = JSON.parse(text);
    let changed = false;
    const visit = item => {
      if (!item || typeof item !== 'object') return;
      if (['Article', 'BlogPosting'].some(type => [].concat(item['@type'] || []).includes(type)) && item.image !== social) {
        item.image = social; changed = true;
      }
      Object.values(item).forEach(value => { if (Array.isArray(value)) value.forEach(visit); else if (value && typeof value === 'object') visit(value); });
    };
    visit(data);
    return changed ? `${start}${JSON.stringify(data).replace(/</g, '\\u003c')}${end}` : whole;
  });
  return html;
}
