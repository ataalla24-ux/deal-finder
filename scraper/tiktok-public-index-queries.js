const viennaMonth = new Intl.DateTimeFormat('de-AT', {
  timeZone: 'Europe/Vienna', month: 'long', year: 'numeric',
});

const keylessTerms = [
  'Wien gratis Essen Döner Pizza Neueröffnung 1+1 Wien',
  'Wien Neueröffnung gratis Döner Burger Pizza Verkostung Eröffnungsangebot',
  'Wien 1+1 Essen 2 für 1 Döner Pizza Burger Restaurant Angebot',
  'Wien gratis Kaffee Frühstück Croissant günstiges Mittagessen Aktion',
];

const foodDealTerms = [
  // Mix deal mechanics, venues and cuisines so short runs cover several topics.
  'Döner Neueröffnung gratis nur heute',
  'Favoriten Reumannplatz Döner Eröffnungsangebot',
  'McDonald’s App Coupon gratis Burger',
  'Pizza 1+1 Aktion Pizzeria Abholung',
  'gratis Croissant zum Kaffee Café Aktion',
  'Mittagsmenü unter 10 Euro Restaurant',
  'gratis Burger Neueröffnung Eröffnungstag',
  'Brunnenmarkt Döner Aktion Eröffnung',
  'Burger King App Coupon 2 für 1',
  'Sushi 1+1 Angebot Take-away',
  'gratis Matcha Pop-up Eröffnung',
  'Mittagsbuffet Angebot Wochentag',
  'Pizza Neueröffnung gratis Probieren',
  'Naschmarkt Streetfood gratis Verkostung',
  'NORDSEE Gutscheine Fisch Snack 1+1',
  'Ramen Eröffnungsrabatt Nudelbar',
  'Bäckerei gratis Krapfen Aktion',
  'Falafel Wrap günstiger Mittagstisch',
  'erster Döner gratis Eröffnungsaktion',
  'Karmelitermarkt Restaurant Tagesangebot halber Preis',
  'KFC App Coupon gratis Chicken',
  'Bowls 2 für 1 Abholaktion',
  'gratis Donut zum Kaffee Eröffnung',
  'vegetarisches Mittagsmenü Wochenaktion',
  'Café Neueröffnung gratis Kaffee erste Gäste',
  'Mariahilfer Straße Gratisprobe Snacks',
  'foodora 1+1 Burger Angebot',
  'Pizza zweite gratis Abholung',
  'Frühstück 1+1 Café Gutschein',
  'Asia Restaurant Mittagsmenü unter 12 Euro',
  'Gelateria Neueröffnung gratis Eis Kugel',
  'Viktor-Adler-Markt Grill Essen Aktion',
  'Lieferando Restaurant Rabatt Abholung Deal',
  'Smashed Burger 2 für 1 Abholung',
  'Bubble Tea 1+1 zweites Getränk gratis #wien',
  'Wiener Schnitzel Mittagsteller Aktion',
  'Bäckerei Eröffnung gratis Gebäck',
  'Praterstern Neueröffnung Essen Geschenk',
  'Wolt Essensaktion 2 für 1 Restaurant',
  'Chicken Wings All you can eat halber Preis #wienessen',
  'Kaffee Stempelkarte gratis erster Kaffee',
  'Indisches Restaurant Thali Mittagsangebot',
  'Restaurant Wiedereröffnung gratis Kostprobe',
  'Meidling Markt günstiges Mittagsmenü',
  'Anker App Gutschein Kaffee Gebäck',
  'dürüm Gastro Sonderpreis Eröffnung',
  'Eiskaffee 1+1 Kaffeehaus Angebot',
  'Studentenrabatt Restaurant Mittagessen',
  'Bistro Eröffnung alle Speisen halber Preis',
  'Yppenplatz Frühstück Rabatt Café',
  'Ströck Frühstücksangebot Kaffee Gebäck',
  'Pasta Mittag zweite Portion gratis #wienessen',
  'Café Neueröffnung Kaffee gratis #wien #viennafood',
  'veganer Burger Studierendenrabatt',
  'Süßspeise gratis zum Hauptgericht Aktion',
  'Donau Zentrum Food Eröffnungsaktion',
  'Vapiano Gutschein 2 für 1 Pasta',
  'Favoriten türkisches Frühstück Menemen Rabatt',
  'gratis heiße Schokolade Rathausplatz #wien',
  'Mittagsmenü Suppe gratis zum Hauptgericht #wien',
  'Streetfood Eröffnung erste Gäste gratis #wienessen',
  'Kagran Lokal Neueröffnung Essen Sonderpreis',
  'Subway Gutschein Sub Aktion',
  'Korean Fried Chicken 1+1 Angebot',
  'gratis Eiskugel mit Gutschein',
  'italienisches Restaurant Mittagsangebot Pizza',
  'neues Lokal Eröffnungswoche Rabatt Essen',
  'Hauptbahnhof Foodcourt Eröffnungsangebot',
  'Geier Bäckerei Aktion Kaffee Frühstück',
  'veganer Döner 1 Euro Eröffnung #wien',
  'Café Frühstück zweites gratis #wien',
  'Mittagsbuffet vergünstigter Preis Eröffnungswoche',
  'Tacos Neueröffnung gratis Taco',
  'Neubau Lokal gratis Verkostung Eröffnung',
  'Too Good To Go Überraschungssackerl Bäckerei',
  'Bao Buns Eröffnungsangebot 2 für 1',
  'Gratis Getränk zum Mittagsmenü Aktion',
  'Studierendenaktion Mensa günstiges Mittagsgericht',
  'Burrito Neueröffnung Rabatt Eröffnungstag',
  'Ottakring Gratisprobe neues Restaurant',
  'IKEA Restaurant Angebot Essen Aktion',
  'Pita zweite gratis Streetfood',
  'Brunch Rabatt Café Wochenendaktion',
  'Ottakring Balkan Grill Ćevapi Mittagsrabatt',
  'Döner 1 Euro Eröffnung Aktion',
  'Simmering Döner Neueröffnung gratis',
  'Billa gratis Lebensmittel Coupon Verkostung',
  'Schnitzelsemmel Aktionspreis Imbiss',
  'gratis Bauernkrapfen Verkostung Markt',
  'vietnamesisches Restaurant Pho Mittagstisch',
  'Gratis Häppchen Restaurant Jubiläum',
  'Rochusmarkt Kaffee Rabatt Eröffnung',
  'SPAR Gratisprobe Lebensmittel Aktion',
  'Taco Tuesday Taco Bar Rabatt',
  'Dessert kostenfrei Restaurant Geburtstag Aktion',
  'All you can eat Sushi Mittagsrabatt',
  'gratis Probierportion Streetfood Markt',
  'Floridsdorf Pizza Neueröffnung Gratisaktion',
  'Lidl Plus Gratisprodukt Lebensmittel Coupon',
  'Burger Studentenmenü Aktion Rabatt',
  'Palatschinken zweite Portion gratis Café',
  'Gasthaus Mittagsmenü unter 10 Euro #wienessen',
  'Soft Opening Essen gratis #wien #viennafood',
  'Landstraße Neueröffnung Mittagsrabatt Restaurant',
  'Coffee Fellows Gutschein kostenloser Kaffee',
  'Dumplings Eröffnungsrabatt Teigtaschen',
  'Gebäck zum halben Preis vor Ladenschluss',
  'Abendmenü Rabatt Restaurant Wochentag',
  'gratis Willkommenssnack Restauranteröffnung',
  'Leopoldstadt Burger Eröffnungsangebot',
  'Aida Konditorei Angebot Kuchen Kaffee',
  'Sandwich Menü Getränk gratis #wien',
  'Frozen Yogurt 1+1 Aktion',
  'veganes Restaurant Rabatt Mittagsmenü',
  'gratis Kostprobe Feinkost Neueröffnung',
  'Währing Kutschkermarkt Essen Verkostung',
  'Hofer Verkostung Gratisprobe Lebensmittel',
  'Lahmacun Imbiss Angebot Eröffnung',
  'Gratis Dessert zum Menü Gutschein',
  'Wiener Beisl günstiges Wochenmenü',
  'neuer Foodspot kostenlose Verkostung',
  'Josefstadt Café Neueröffnung Rabatt Frühstück',
  'Bäckerei Gutschein gratis Semmel',
  'Halloumi Bowl Aktionspreis Abholung',
  'Kaffee und Torte Kombiangebot Konditorei',
  'Wien Take-away Essen Abholrabatt',
];

export function buildTavilyTikTokQueries(now = new Date()) {
  const period = viennaMonth.format(now);
  // Test local food tags in every fifth food topic. The provider's weekly
  // time filter still applies even when the month is absent from the query.
  // Leave the four keyless terms, topics and rotation positions intact.
  const tags = ['#wienessen', '#viennafood', '#wienfood'];
  return [
    ...keylessTerms.map(terms => `${terms} ${period}`),
    ...foodDealTerms.map((terms, index) => {
      if (index % 5 !== 0) return `Wien ${terms} ${period}`;
      const topic = terms.replace(/^Wien /, '').replace(/\s+#\w+/g, '');
      return `Wien ${tags[(index / 5) % tags.length]} ${topic}`;
    }),
  ];
}
import fs from 'node:fs';
import path from 'node:path';
import { moderationReasonForDeal } from './deal-moderation-utils.js';


const originalTimestampSources = new Set(['time.datetime', 'script.createTime', 'jsonLd.uploadDate', 'jsonLd.datePublished', 'tiktok-timestamp']);
const originalVideo = /^https:\/\/www\.tiktok\.com\/@([a-zA-Z0-9._-]{2,40})\/video\/[1-9]\d{15,21}$/;
const isoTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const viennaDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Vienna', year: 'numeric', month: '2-digit', day: '2-digit' });

export function buildVerifiedTikTokFocusQueries(originals, now = new Date()) {
  if (!Number.isFinite(+now)) return [];
  const creators = new Map();
  for (const row of Array.isArray(originals) ? originals.slice(0, 5000) : []) {
    const match = typeof row?.url === 'string' && originalVideo.exec(row.url);
    if (!match || match[0] !== row.url || row.originSource !== 'tiktok-deals-scanner'
        || !['essen', 'kaffee'].includes(row.category) || row.viennaEvidence?.verified !== true
        || row.viennaEvidence.source !== 'tiktok-post' || !row.viennaEvidence.detail
        || !originalTimestampSources.has(row.pubDateSource) || !isoTimestamp.test(row.pubDate || '')
        || row.sourcePublishedAt !== row.pubDate || row.sourcePublishedAtSource !== row.pubDateSource
        || !isoTimestamp.test(row.pipelineLifecycle?.extractedAt || '')
        || ['rejected', 'removed'].includes(row.pipelineLifecycle?.manualDecision)
        || ['rejected', 'removed'].includes(row.manualDecision)) continue;
    const published = Date.parse(row.pubDate);
    const extracted = Date.parse(row.pipelineLifecycle.extractedAt);
    if (!Number.isFinite(published) || !Number.isFinite(extracted) || extracted < published || extracted > +now
        || published > +now || +now - published > 7 * 86400000) continue;
    if (row.validUntil) {
      if (!/^\d{4}-\d{2}-\d{2}(?:T[^\s]+)?$/.test(row.validUntil) || !Number.isFinite(Date.parse(row.validUntil))) continue;
      if (row.validUntil.includes('T') ? Date.parse(row.validUntil) <= +now : row.validUntil < viennaDay.format(now)) continue;
    }
    const handle = match[1].toLowerCase();
    if (row.ownerUsername?.toLowerCase() !== handle || /^(?:freefinder|freefinderat|freefinderwien)$/.test(handle.replace(/[^a-z0-9]/g, ''))) continue;
    const entry = { handle, originalUrl: row.url, publishedAt: row.pubDate,
      query: `site:tiktok.com/@${handle}/ Wien gratis Essen Aktion Angebot ${viennaMonth.format(now)}` };
    if (!creators.has(handle) || creators.get(handle).publishedAt < row.pubDate) creators.set(handle, entry);
  }
  return [...creators.values()].sort((a, b) => a.handle.localeCompare(b.handle)).slice(0, 40);
}

export function readVerifiedTikTokFocusOriginals(docsDir, { now = new Date() } = {}) {
  let moderation;
  try { moderation = JSON.parse(fs.readFileSync(path.join(docsDir, 'deal-moderation.json'), 'utf8')); } catch { return []; }
  if (!moderation || typeof moderation !== 'object' || Array.isArray(moderation)
      || ['hiddenDeals', 'blockedIds', 'blockedUrls', 'blockedProviders', 'blockedText'].some(key => key in moderation && !Array.isArray(moderation[key]))) return [];
  const rows = [];
  for (const file of ['deals-pending-tiktok.json', 'deals-pending-tiktok-browser.json', 'deals.json', 'deals-pending-all.json']) {
    try {
      const payload = JSON.parse(fs.readFileSync(path.join(docsDir, file), 'utf8'));
      for (const row of Array.isArray(payload?.deals) ? payload.deals.slice(0, 5000) : []) {
        if (row && !moderationReasonForDeal(row, moderation)) rows.push(row);
      }
    } catch { /* Optional outboxes do not supply evidence while unavailable. */ }
  }
  const verified = new Set(buildVerifiedTikTokFocusQueries(rows, now).map(row => row.originalUrl));
  return rows.filter(row => verified.has(row.url));
}
