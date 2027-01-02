import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import vm from 'node:vm';
import { load } from 'cheerio';
import { photoKey, photoDefinitions } from './deal-photos.mjs';
import { districtGuideLinks } from './blog-district-guides.mjs';
import { parseScheduledOfferDays, scheduledOfferPeriod } from '../scraper/explicit-offer-period.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempRoot = path.join(ROOT, 'tmp');
fs.mkdirSync(tempRoot, { recursive: true });
const fixtureRoot = fs.mkdtempSync(path.join(tempRoot, 'seo-deals-page-'));
fs.mkdirSync(path.join(fixtureRoot, 'scripts'));
fs.mkdirSync(path.join(fixtureRoot, 'scraper'));
fs.copyFileSync(path.join(ROOT, 'scraper/explicit-offer-period.js'), path.join(fixtureRoot, 'scraper/explicit-offer-period.js'));
fs.copyFileSync(path.join(ROOT, 'scraper/deal-image-subject.js'), path.join(fixtureRoot, 'scraper/deal-image-subject.js'));
fs.copyFileSync(path.join(ROOT, 'scraper/offer-photo-scope.js'), path.join(fixtureRoot, 'scraper/offer-photo-scope.js'));
fs.copyFileSync(path.join(ROOT, 'scraper/deal-enrichment-state.js'), path.join(fixtureRoot, 'scraper/deal-enrichment-state.js'));
fs.copyFileSync(path.join(ROOT, 'scraper/reviewed-product-assets.js'), path.join(fixtureRoot, 'scraper/reviewed-product-assets.js'));
fs.copyFileSync(path.join(ROOT, 'scraper/product-photo-evidence.js'), path.join(fixtureRoot, 'scraper/product-photo-evidence.js'));
fs.copyFileSync(path.join(ROOT, 'scraper/owner-gallery-offers.js'), path.join(fixtureRoot, 'scraper/owner-gallery-offers.js'));
fs.copyFileSync(path.join(ROOT, 'scraper/owned-catalog-photos.js'), path.join(fixtureRoot, 'scraper/owned-catalog-photos.js'));
fs.copyFileSync(path.join(ROOT, 'scripts/offer-terms.mjs'), path.join(fixtureRoot, 'scripts/offer-terms.mjs'));
fs.copyFileSync(path.join(ROOT, 'scripts/reviewed-redemption.mjs'), path.join(fixtureRoot, 'scripts/reviewed-redemption.mjs'));
fs.copyFileSync(path.join(ROOT, 'scraper/firecrawl-offer-type.js'), path.join(fixtureRoot, 'scraper/firecrawl-offer-type.js'));
fs.mkdirSync(path.join(fixtureRoot, 'docs'));
fs.copyFileSync(path.join(ROOT, 'scripts/public-offer-window.mjs'), path.join(fixtureRoot, 'scripts/public-offer-window.mjs'));
fs.copyFileSync(path.join(ROOT, 'scripts/generate-seo-deals-page.mjs'), path.join(fixtureRoot, 'scripts/generate-seo-deals-page.mjs'));
fs.copyFileSync(path.join(ROOT, 'scripts/website-deal-articles.mjs'), path.join(fixtureRoot, 'scripts/website-deal-articles.mjs'));
fs.copyFileSync(path.join(ROOT, 'scripts/polish-website.mjs'), path.join(fixtureRoot, 'scripts/polish-website.mjs'));
fs.copyFileSync(path.join(ROOT, 'scripts/blog-visuals.mjs'), path.join(fixtureRoot, 'scripts/blog-visuals.mjs'));
fs.copyFileSync(path.join(ROOT, 'scripts/blog-photo-catalog.mjs'), path.join(fixtureRoot, 'scripts/blog-photo-catalog.mjs'));
fs.copyFileSync(path.join(ROOT, 'scripts/blog-backfill-20261018.mjs'), path.join(fixtureRoot, 'scripts/blog-backfill-20261018.mjs'));
fs.copyFileSync(path.join(ROOT, 'scripts/blog-backfill-20261030.mjs'), path.join(fixtureRoot, 'scripts/blog-backfill-20261030.mjs'));
fs.copyFileSync(path.join(ROOT, 'scripts/blog-backfill-20261105.mjs'), path.join(fixtureRoot, 'scripts/blog-backfill-20261105.mjs'));
fs.copyFileSync(path.join(ROOT, 'scripts/blog-backfill-20261120.mjs'), path.join(fixtureRoot, 'scripts/blog-backfill-20261120.mjs'));
fs.copyFileSync(path.join(ROOT, 'scripts/blog-district-guides.mjs'), path.join(fixtureRoot, 'scripts/blog-district-guides.mjs'));
fs.copyFileSync(path.join(ROOT, 'scripts/deal-photos.mjs'), path.join(fixtureRoot, 'scripts/deal-photos.mjs'));
for (const file of ['original-deal-photo.mjs','deal-photo-contract.mjs'])
  fs.copyFileSync(path.join(ROOT,'scripts',file),path.join(fixtureRoot,'scripts',file));
fs.cpSync(path.join(ROOT, 'docs/assets/deal-photos'), path.join(fixtureRoot, 'docs/assets/deal-photos'), { recursive: true });
fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(fixtureRoot, 'node_modules'), 'dir');

const approvedLegacy = { stage: 'published', manualDecision: 'approved', publishedAt: '2026-09-01T10:00:00Z' };
function deal(id, fields = {}) {
  return { id, pipelineLifecycle: approvedLegacy, brand: 'Wien Anbieter', title: 'Geprüftes Angebot in Wien', url: `https://example.com/${id}`,
    category: 'essen', type: 'rabatt', expires: '2026-10-31T23:59:59.999Z', ...fields };
}

function generate(deals, now = '2026-10-05T10:00:00Z', locations = []) {
  const feedText = JSON.stringify({ lastUpdated: '2026-10-05T09:00:00Z', deals });
  const feedPath = path.join(fixtureRoot, 'docs/deals.json');
  fs.writeFileSync(feedPath, feedText);
  const mapPath = path.join(fixtureRoot, 'docs/deal-map-locations.json');
  const mapText = JSON.stringify({ locations });
  fs.writeFileSync(mapPath, mapText);
  fs.writeFileSync(path.join(fixtureRoot, 'docs/sitemap.xml'), '<urlset><url><loc>https://freefinder.at/angebote-wien-heute.html</loc><lastmod>2026-09-01</lastmod></url></urlset>');
  const result = spawnSync(process.execPath, [path.join(fixtureRoot, 'scripts/generate-seo-deals-page.mjs')], {
    env: { ...process.env, SEO_NOW: now }, encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(feedPath, 'utf8'), feedText, 'SEO generation must never mutate its feed');
  assert.equal(fs.readFileSync(mapPath, 'utf8'), mapText, 'SEO generation must never mutate the map');
  const html = fs.readFileSync(path.join(fixtureRoot, 'docs/angebote-wien-heute.html'), 'utf8');
  const ids = [...html.matchAll(/<article class="live-deal-card" id="deal-([^"]+)"/g)].map(match => match[1]);
  const schema = JSON.parse(html.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)[1]);
  const $ = load(html);
  assert.match($('.deals-app-note').text(), /Hier eine Auswahl\. Alle Deals in der App/);
  assert.equal($('.deals-app-note[hidden], .deals-app-note details').length, 0, 'Subset disclosure is visible without interaction or JS');
  assert.equal($('.deals-app-note a[href^="https://apps.apple.com/"]').length, 1);
  assert.equal($('.deals-app-note a[href^="https://play.google.com/"]').length, 1);
  const weekendPath = path.join(fixtureRoot, 'docs/blog/gratis-wien-wochenende.html');
  const weekendOpen = fs.existsSync(weekendPath) && Date.parse(now) <= Date.parse('2026-10-11T23:59:59+02:00');
  assert.equal($('.deals-intro a[href="/blog/gratis-wien-wochenende.html"]').length, Number(weekendOpen));
  assert.equal($('.deals-intro a[href="/blog/kostenlose-freizeitangebote-wien.html"]').length, Number(!weekendOpen));
  assert.equal($('.deals-intro a[href="#graetzl"]').length, 1);
  assert.equal($('#angebote .deal-filters').length, 1);
  const districtNav = $('#graetzl .district-guide-grid');
  assert.deepEqual(districtNav.find('a').map((_, a) => $(a).attr('href')).get(),
    districtGuideLinks.map(([, slug]) => `/blog/${slug}.html`));
  assert.equal(districtNav.find('a[href*="1180"]').length, 0, 'No placeholder for an unconfirmed district');
  assert.equal($('#graetzl a[href="/blog/guenstig-essen-wien.html"]').length, 1);
  assert.equal($('#graetzl a[href="/blog/geburtstag-gratis-wien.html#adressen"]').length, 1);
  const topicNav = $('#graetzl nav[aria-labelledby="dealsOccasionGuides"]');
  for (const [slug, label] of [
    ['guenstig-doener-wien', 'Günstige Dönerpreise vergleichen'],
    ['gutscheine-wien', 'Gutscheinarten und Einlösung'],
  ]) {
    const link = topicNav.find(`a[href="/blog/${slug}.html"]`);
    assert.equal(link.length, 1, `${slug} should have one direct, crawlable link on the deals page`);
    assert.equal(link.find('strong').text(), label);
  }
  assert.match($('#dealHubTitle').text(), /Web-Auswahl/);
  assert.equal(schema['@graph'][0].mainEntity.numberOfItems, ids.length, 'Schema and visible card counts must agree');
  assert.deepEqual(schema['@graph'][0].mainEntity.itemListElement.map(item => new URL(item.url).hash),
    ids.map(id => '#deal-' + id), 'Schema targets must be the visible, ordered cards');
  assert.equal(schema['@graph'].some(item => item['@type'] === 'FAQPage'), false);
  assert.doesNotMatch($('title').text(), /\bheute\b/i, 'The selection also contains offers limited to other weekdays');
  assert.equal(schema['@graph'][0].name, $('meta[property="og:title"]').attr('content'), 'Schema and social title describe the same selection');
  assert.equal(schema['@graph'][0].description, $('meta[name="description"]').attr('content'), 'Structured and search descriptions agree on redemption conditions');
  return { html, ids, $: load(html) };
}

// Exercise the shipped filter script against generated cards without network
// or a browser install. The adapter supplies only the DOM methods it uses.
function filterPage(html, now, sort = 'recommended', district = 'all', search = '', tick = null, state = {}) {
  let moves = 0, timeout;
  const $ = load(html), wrappers = new Map();
  function wrap(node) {
    if (!node) return null;
    if (wrappers.has(node)) return wrappers.get(node);
    const element = {
      node, value: ({ dealSort: sort, dealDistrict: district, dealSearch: search })[$(node).attr('id')] ?? $(node).attr('value') ?? '',
      hidden: $(node).attr('hidden') !== undefined,
      dataset: Object.fromEntries(Object.entries(node.attribs || {}).filter(([key]) => key.startsWith('data-'))
        .map(([key, value]) => [key.slice(5).replace(/-([a-z])/g, (_, char) => char.toUpperCase()), value])),
      get textContent() { return $(node).text(); },
      set textContent(value) { $(node).text(value); },
      querySelector: selector => wrap($(node).find(selector)[0]),
      querySelectorAll: selector => $(node).find(selector).toArray().map(wrap),
      appendChild: child => { moves++; $(node).append(child.node); },
      setAttribute: (key, value) => $(node).attr(key, String(value)),
      addEventListener() {},
    };
    wrappers.set(node, element); return element;
  }
  const document = { querySelector: selector => wrap($(selector)[0]),
    getElementById: id => wrap($(`[id="${id}"]`)[0]), addEventListener() {} };
  class FixedDate extends Date { static now() { return Date.parse(now); } }
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'docs/deals.js'), 'utf8'),
    { document, window: { history: { state }, addEventListener() {}, clearTimeout() {}, setTimeout(fn, delay) { timeout = { fn, delay }; } }, Date: FixedDate, Intl });
  for (const instant of [tick].flat().filter(Boolean)) {
    assert.equal(timeout.delay, Date.parse(instant) - Date.parse(now));
    now = instant;
    timeout.fn();
  }
  return { visible: $('#dealGrid .live-deal-card').toArray().filter(node => !wrap(node).hidden).map(node => $(node).attr('id')),
    count: $('#dealCount').text(), moves,
    counts: Object.fromEntries($('[data-deal-type]').toArray().map(node =>
      [$(node).attr('data-deal-type'), Number($(node).find('span').text())])) };
}

try {
  {
    const hummel = {
      id: "power-food-59969e313103",
      title: "Kaffee für 2,50 €: Mo–Fr von 8–9 Uhr",
      description: "Early-Hummel-Aktion: Montag bis Freitag von 08:00 bis 09:00 Uhr kostet jeder Kaffee 2,50 €. Im Café Hummel, Josefstädter Straße 66, 1080 Wien. Ein Enddatum nennt der Anbieter nicht.",
      distance: "Josefstädter Straße 66, 1080 Wien",
      address: "Josefstädter Straße 66, 1080 Wien",
      brand: "Cafe Hummel",
      expiryKind: "recurring",
      city: "Wien",
      url: "https://cafehummel.at/",
      category: "kaffee",
      type: "rabatt",
    };
    const mak = {
      id: "wien-20261230-mak",
      title: "Im Pyjama gratis ins MAK zur Konzertübertragung",
      description: "Am 1. Jänner 2027 um 11.15 Uhr im MAK. Komm im Pyjama oder im festlichen Outfit. Dann sind die Liveübertragung des ORF-Neujahrskonzerts in der Säulenhalle und die aktuellen Ausstellungen gratis. Die Plätze sind begrenzt. Wer zuerst kommt, bekommt zuerst einen Platz.",
      distance: "Stubenring 5, 1010 Wien",
      location: "Stubenring 5, 1010 Wien",
      address: "Stubenring 5, 1010 Wien",
      brand: "MAK Wien",
      validFrom: "2027-01-01",
      validUntil: "2027-01-01",
      expires: "2027-01-01T22:59:59.999Z",
      expiryKind: "single",
      city: "Wien",
      url: "https://www.mak.at/veranstaltung/screening_orf-neujahrskonzert_2027_im_mak_2027-01-01_1115",
      category: "kultur",
      type: "gratis",
      approvalPublicationMode: "two-stage-v1",
      publishedAt: "2026-12-30T08:45:02.235Z",
    };
    const wrap = {
      id: "benefit-drei-plus-aekytk",
      title: "Drei-Kunden: 1+1 Thunfisch-Wrap gratis",
      description: "Bei NORDSEE mit Drei Plus zwei Thunfisch-Wraps zum Preis von einem erhalten. Den QR-Gutschein über den Angebotslink öffnen und beim Kauf vorzeigen. Die aktuelle Sorte gilt bis 03.01.2027; danach wechselt der Aktions-Wrap. Pro Person und Einkauf einlösbar, in teilnehmenden Filialen in Österreich außer Autobahnraststätten.",
      distance: "Teilnehmende NORDSEE-Filialen in Österreich",
      location: "Teilnehmende Filialen, keine Autobahnraststätten",
      brand: "NORDSEE",
      validUntil: "2027-01-03",
      expires: "2027-01-03T23:59:59.999Z",
      expiryKind: "end",
      url: "https://www.drei.at/de/dreiplus/ersparnisse/nordsee/",
      category: "essen",
      type: "bogo",
    };
    const cinema = {
      id: "benefit-drei-plus-1g2bha9",
      title: "Drei-Kunden: 1+1 Kinotickets am Donnerstag",
      description: "Bei teilnehmenden Cineplexx-/Constantin-Film-Kinos donnerstags 2 Tickets zum Preis von 1. Für Drei-Handyverträge, außer up-Abo, Wertkarte und Internet-Tarifen. Code per SMS KINO an 2121 holen, an der Kinokassa zeigen; pro Person und Donnerstag ein nicht übertragbarer Code. Sondervorstellungen, Suiten und MX4D ausgenommen. Bei Überlänge, bestimmten Formaten und Sitzkategorien Zuschläge, auch für Ticket 2. Gültig bis auf Widerruf.",
      distance: "Österreich",
      brand: "Cineplexx / Constantin Film",
      expiryKind: "unknown",
      url: "https://www.drei.at/de/dreiplus/ersparnisse/kinodonnerstag/",
      category: "kultur",
      type: "bogo",
    };
    mak.validity = { status: 'ok' };
    mak.pipelineLifecycle = { stage: 'published', manualDecision: 'approved', publishedAt: mak.publishedAt };
    const winterDay = '2026-12-30T10:00:00+01:00';
    const winter = generate([hummel, mak, wrap, cinema], winterDay);
    assert.deepEqual(winter.ids.sort(), [hummel.id, wrap.id, cinema.id].sort());
    assert.equal(winter.$('#termine [data-calendar-end]').length, 1);
    assert.equal(winter.$('#termin-' + mak.id).attr('href'), mak.url);
    assert.equal(winter.$('#deal-' + hummel.id).attr('data-expiry-unknown'), 'true');
    assert.equal(winter.$('#deal-' + hummel.id + ' time').length, 0);
    assert.equal(winter.$('#deal-' + cinema.id).attr('data-type'), 'rabatt');
    assert.equal(winter.$('#deal-' + cinema.id).attr('data-paid'), '0');
    assert.match(winter.$('#deal-' + cinema.id + ' h3').text(), /Zuschlag/);
    assert.equal(winter.$('#deal-' + wrap.id).attr('data-expiry-day'), '2027-01-03');
    const newYear = generate([mak], '2027-01-01T10:00:00+01:00');
    assert.deepEqual(newYear.ids, [mak.id]);
    assert.equal(newYear.$('#termine').length, 0);
    const stale = generate([hummel, wrap, mak], '2027-01-30T10:00:00+01:00');
    assert.deepEqual(stale.ids, []);
    assert.equal(stale.$('#termine').length, 0);
    assert.deepEqual(filterPage(winter.html, '2027-01-30T10:00:00+01:00').visible, []);
    const unreviewed = generate([
      { ...hummel, title: 'Neues Angebot in Wien' },
      { ...hummel, url: 'https://example.org/' },
      { ...hummel, validity: { status: 'blocked' } },
      { ...hummel, pipelineLifecycle: { stage: 'pending' } },
      { ...hummel, validFrom: '2027-01-01' },
      { ...hummel, expiresOriginal: '2027-02-30' },
      { ...hummel, hidden: true },
      { ...mak, pipelineLifecycle: { ...mak.pipelineLifecycle, manualDecision:'rejected' } },
      { ...mak, url: 'https://example.org/' },
    ], winterDay);
    assert.deepEqual(unreviewed.ids, []);
    assert.equal(unreviewed.$('#termine').length, 0);
  }

  const eligible = Array.from({ length: 30 }, (_, i) => deal('eligible-' + i));
  const allOffers = generate([...eligible, deal('expired', { validUntil: '2026-10-04' })], '2026-10-05T12:00Z');
  assert.deepEqual(new Set(allOffers.ids), new Set(eligible.map(item => item.id)), 'Do not truncate eligible offers at 24');

  const bonuses = generate([
    deal('drink', { type: 'gratis', title: 'Gratis Kaffee mit der App', description: 'Kein Mindestbestellwert.' }),
    deal('bundle', { type: 'gratis', title: '3+1 gratis auf Pralinen' }),
    deal('pizza', { type: 'gratis', description: '2 + 1 gratis bei Abholung. #food #wien #österreich' }),
    deal('gift', { type: 'gratis', description: 'Beim Kauf einer Box gibt es einen Kopfhörer dazu.' }),
    deal('contract', { type: 'gratis', description: 'Mitgliedschaft, danach 64,90 € pro Monat.' }),
    deal('coupon', { type: 'gutschein', url: 'https://www.example.org/deal?one=1&two=2' }),
    deal('markup', { title: 'Kaffee </script><script>Hi</script> in Wien' }),
    deal('invalid-link', { url: 'https://example.org@wrong.example/' }),
    deal('blocked', { validity: { status: 'blocked' } }),
    deal('rejected', { pipelineLifecycle: { manualDecision: 'rejected' } }),
  ]);
  assert.equal(bonuses.ids.length, 7);
  assert.equal(bonuses.$('[data-type="gratis"]').attr('id'), 'deal-drink');
  assert.equal(bonuses.$('#deal-contract').attr('data-type'), 'rabatt');
  assert.equal(bonuses.$('#deal-gift').attr('data-type'), 'zugabe');
  assert.equal(bonuses.$('#deal-coupon .live-deal-source').text(), 'Zur Quelle · example.org');
  assert.equal(bonuses.$('#deal-coupon .live-deal-source').attr('href'), 'https://www.example.org/deal?one=1&two=2');
  assert.equal(bonuses.$('#deal-pizza .deal-conditions p').text(), '2 + 1 gratis bei Abholung.');
  assert.equal(bonuses.$('script').filter((_, script) => bonuses.$(script).text() === 'Hi').length, 0);
  assert.deepEqual(filterPage(bonuses.html, '2026-10-05T10:00:00Z').counts,
    { all: 7, gratis: 1, bogo: 0, rabatt: 2, gutschein: 1, zugabe: 3 });

  const intent = generate([
    deal('pair', { type:'bogo', title:'Zwei Pizzen zum Preis einer Pizza' }),
    deal('pair2', { type:'bogo', title:'Zwei Burger, einer gratis' }),
    deal('tv', { type:'gratis', title:'Soundbar gratis zum Aktions-TV', description:'Kaufe einen teilnehmenden Fernseher.' }),
    deal('bundle', { type:'gratis', title:'2+1 Pizza abholen' }),
    deal('baguette', { type:'freebie', title:'3 Baguettes kaufen, 1 Baguette gratis' }),
    deal('coffee', { type:'gratis', title:'Gratis Kaffee mit der App' }),
    deal('price', { title:'2 für 1,99 € in Wien' }),
  ]);
  const query = (q, state = {}) => filterPage(intent.html, '2026-10-05T10:00:00Z', 'recommended','all',q,null,state).visible.sort();
  for (const q of ['1+1','1 + 1','BOGO','1+1 gratis','2 für 1','2 fuer 1','2für1','2for1']) {
    assert.deepEqual(query(q), ['deal-pair','deal-pair2'],q);
    assert.deepEqual(query(q+' Pizza'),['deal-pair'],q);
  }
  assert.deepEqual(query('gratis'),['deal-coffee']);
  assert.deepEqual(query('Ohne Einkauf'),['deal-coffee']);
  assert.deepEqual(query('2+1'),['deal-bundle']);
  assert.deepEqual(query('3+1'),['deal-baguette']);
  assert.deepEqual(query('2 für 1,99'),['deal-price']);
  assert.deepEqual(query('2+1 1+1'),[]);
  assert.deepEqual(query('12+1'),[]);
  assert.deepEqual(query(''),query('ignored',{ ffFilters:{ type:'all',search:'',district:'0000',sort:'none' } }));
  assert.deepEqual(query('', { ffFilters:{ type:'bogo',search:'pizza',district:'all',sort:'ending' } }),['deal-pair']);
  assert.deepEqual(query('', { ffFilters:{ type:'all',search:'',app:true } }),['deal-coffee']);
  assert.deepEqual(query('', { ffFilters:{ type:'all',search:'',today:true } }),query(''));
  const weekly=generate([deal('weekly',{title:'Pizza donnerstags 1+1'}),deal('daily',{title:'Lovisa-Schmuck zum Aktionspreis'}),
    deal('unclear',{title:'Aktion nur Mo–Mi in Wien'})]);
  const todayOnly = day => filterPage(weekly.html,day+'T14:00:00Z','recommended','all','',null,{ffFilters:{search:'',today:true}}).visible.sort();
  assert.deepEqual(todayOnly('2026-10-05'),['deal-daily']);
  assert.deepEqual(todayOnly('2026-10-08'),['deal-daily','deal-weekly']);
  assert.equal(intent.$('#deal-tv').attr('data-type'),'zugabe');

  const scheduled = (name, text) => {
    const sourcePublishedAt = '2026-12-05T10:00:00Z';
    const period = scheduledOfferPeriod(parseScheduledOfferDays(text, { referenceDate: sourcePublishedAt }));
    assert.ok(period);
    return deal(name, { metaGraphCaption: text, sourcePublishedAt, ...period });
  };
  const market = scheduled('market', 'Gratis Lebkuchen am 8. & 12. Dezember in Wien.');
  const sunday = scheduled('sunday', 'Bis Ende Dezember gibt’s jeden Sonntag von 12:00 bis 17:00 Uhr eine kostenlose Kinderspeise pro Kind bis 12 Jahre.');
  assert.deepEqual(generate([market, sunday], '2026-12-10T12:00Z').ids, []);
  const validDay = generate([market, sunday], '2026-12-12T12:00Z');
  assert.deepEqual(validDay.ids, ['market']);
  assert.ok(validDay.$('#deal-market').text().includes(market.expiryDisplayText));
  assert.deepEqual(generate([sunday], '2026-12-13T10:59Z').ids, []);
  const validHours = generate([sunday], '2026-12-13T11:00Z');
  assert.deepEqual(validHours.ids, ['sunday']);
  assert.ok(validHours.$('#deal-sunday').text().includes(sunday.expiryDisplayText));
  assert.deepEqual(filterPage(validHours.html, '2026-12-13T16:00:01Z').visible, []);
  assert.deepEqual(generate([sunday], '2026-12-13T16:00Z').ids, []);
  const blej = deal('meta-ig-17888338026528890', {
    brand: '@blejmarkt', title: '10% Rabatt bei @blejmarkt', url: 'https://www.instagram.com/reel/DhXTt53BAzu/',
    validUntil: '2027-01-03', expires: '2027-01-03T23:59:59.999Z',
    location: '\uFFFD Direkt vor Ort in der Buchengasse 74, 1100 Wien',
    description: '-10 % auf alles, -15 % auf Süßwaren. Buchengasse 74, 1100 Wien und www.blej.at',
  });
  const lastDay = '2027-01-03T23:59:59+01:00';
  const marketPage = generate([blej], lastDay);
  const marketCard = marketPage.$('#deal-' + blej.id);
  assert.equal(marketCard.find('h3').text(), '10 % auf das Sortiment, 15 % auf Süßwaren');
  assert.equal(marketCard.find('.live-deal-location').text(), 'Buchengasse 74, 1100 Wien');
  assert.doesNotMatch(marketCard.text(), /\uFFFD/);
  assert.match(marketPage.$('script[type="application/ld+json"]').text(), /@blejmarkt: 10 % auf das Sortiment, 15 % auf Süßwaren/);
  assert.deepEqual(generate([blej], '2027-01-04T00:00:00+01:00').ids, []);
  assert.doesNotMatch(generate([{ ...blej, description: 'Neue Aktion in Wien' }], lastDay).html, /15 % auf Süßwaren/);

  const reviewed = {
    pipelineLifecycle: approvedLegacy,
    id: 'meta-ig-18358319731269651', brand: 'Hong Kong Cafe', type: 'rabatt', category: 'kaffee',
    title: 'Mapo Doufu oder Char Siu für 1 € mit Follow + Like',
    description: 'Am 27. November gibt es bei Hong Kong Cafe Mapo Doufu oder Char Siu für 1 €. Dafür hongkongcafewien auf Instagram folgen, den Originalbeitrag liken und zwischen 13 und 15 Uhr vorbeikommen. Adresse: Wipplingerstraße 32, 1010 Wien. Vergabe nach Ankunft, nur solange der Vorrat reicht.',
    url: 'https://www.instagram.com/p/DfruFTOta3N/', address: 'Wipplingerstraße 32, 1010 Wien',
    distance: 'Wipplingerstraße 32, 1010 Wien', location: 'Hong Kong Cafe',
    validUntil: '2026-11-27', expires: '2026-11-27T23:59:59.999Z', expiryKind: 'end',
  };
  const articlePath = '/blog/hong-kong-cafe-wien-1-euro-lunch.html';
  const articleFile = path.join(fixtureRoot, 'docs', articlePath);
  const articleHtml = `<!doctype html><html><head><link rel="canonical" href="https://freefinder.at${articlePath}"></head><body><main data-deal-expires="2026-11-27T15:00:00+01:00"><article class="article-body">Reviewed guide</article></main></body></html>`;
  const before = '2026-11-27T13:30:00+01:00';
  const card = '#deal-' + reviewed.id;
  assert.equal(generate([reviewed], before).$(card + ' .live-deal-article').length, 0, 'Missing local article must not link');
  fs.mkdirSync(path.dirname(articleFile), { recursive: true });
  fs.writeFileSync(articleFile, articleHtml);
  const exact = generate([reviewed, { ...reviewed, id: 'similar-offer' }], before).$;
  assert.equal(exact(card + ' .live-deal-article').attr('href'), articlePath);
  assert.equal(exact(card + ' .live-deal-source').attr('href'), reviewed.url);
  assert.equal(exact('#deal-similar-offer .live-deal-article').length, 0);
  assert.equal(generate([{ ...reviewed, address: 'Andere Gasse 1, 1010 Wien' }], before).$(card + ' .live-deal-article').length, 0);
  assert.equal(generate([{ ...reviewed, validUntil: '2026-11-30' }], before).$(card + ' .live-deal-article').length, 0);
  assert.equal(generate([reviewed], '2026-11-27T15:00:00+01:00').$(card + ' .live-deal-article').length, 0);
  fs.writeFileSync(articleFile, articleHtml.replace('<head>', '<head><meta name="robots" content="noindex">'));
  assert.equal(generate([reviewed], before).$(card + ' .live-deal-article').length, 0);

  const drinks = [['299871f8c80c', 'Cherry Cream'], ['60064851e04f', 'Double Caramel'], ['e11d8dffaa96', 'Ube Coconut']]
    .map(([id, name]) => deal('joe-omv-current-5044fa7c7e98-' + id, {
      brand: 'OMV VIVA', type: 'gratis', title: `Gratis ${name} Latte mit jö`,
      description: `${name} Latte mit der jö App einmal gratis testen. Laut OMV können jö-Mitglieder vom 2. November 2026 bis 31. Jänner 2027 jede der drei neuen Wintersorten je einmal kostenlos probieren. Einlösung und Verfügbarkeit in der jö App prüfen.`,
      url: 'https://presse.ikp.at/news-wintergenuss-bei-omv-viva-drei-neue-kaffee-kreationen-fuer-die-kalte-jahreszeit?id=251130&menueid=33632&l=deutsch',
      location: 'Österreich – teilnehmende OMV/VIVA-Stationen', distance: 'Österreich – teilnehmende OMV/VIVA-Stationen (Wien in der App prüfen)',
      validUntil: '2027-01-31', expires: '2027-01-31T23:59:59.999Z', expiryKind: 'end',
    }));
  const omvPath = '/blog/gratis-omv-kaffee.html';
  fs.writeFileSync(path.join(fixtureRoot, 'docs', omvPath), articleHtml.replace(articlePath, omvPath)
    .replace('2026-11-27T15:00:00+01:00', '2027-01-31T23:59:59+01:00'));
  const combined = generate(drinks, before);
  assert.equal(combined.ids.length, 1, 'Combine all three matching winter drinks in one campaign card');
  for (const drink of drinks) assert.equal(combined.$('#deal-' + drink.id).length, 1, 'Keep the original fragment');
  assert.match(combined.$('.deal-conditions').text(), /Cherry Cream.*Ube Coconut.*Double Caramel/);
  assert.equal(generate(drinks.slice(1), before).ids.length, 2, 'Never infer missing variants');
  assert.equal(generate([{ ...drinks[0], title: 'Geändertes Angebot' }, ...drinks.slice(1)], before).ids.length, 3,
    'A changed offer must not be grouped into the previously reviewed campaign');

  const breakfast = deal('breakfast', { validUntil: '2027-01-02', expires: '2027-01-02T09:30:00Z',
    expiresPrecision: 'day', expiryKind: 'recurring' });
  const early = generate([breakfast], '2027-01-02T09:29:59Z');
  assert.deepEqual(early.ids, ['breakfast']);
  const expiredOpen = filterPage(early.html, '2027-01-02T09:29:59Z', 'recommended', 'all', '', '2027-01-02T09:30:00Z');
  assert.deepEqual(expiredOpen.visible, []);
  assert.equal(expiredOpen.moves, 0);
  const local = generate([deal('free', { title: 'Gratis Pizza', type:'gratis', distance:'1120 Wien' }),
    deal('local', { title: 'Pizza mit Rabatt', distance:'1110 Wien' }), deal('coffee', { title:'Kaffee', type:'gratis', distance:'1110 Wien' })]);
  const access = generate([
    deal('clubpair',{title:'Drei-Kunden: 1+1 Pizza gratis',type:'bogo'}),
    deal('clubonly',{title:'Gratis Kaffee mit der Bonusclub-App',type:'gratis'}),
    deal('delivery',{title:'Panda Espresso für 2 €',description:'Ab einem Bestellwert von 20 € liefern wir.'}),
    deal('minimum',{title:'10 € Rabatt ab 50 € Konsumation'}),
    deal('unknown',{title:'Kaffee ohne Mitgliedschaft',type:'gratis'}),
  ]);
  const accessMatches = flags => filterPage(access.html,'2026-10-05T10:00:00Z','recommended','all','',null,
    {ffFilters:{search:'',...flags}}).visible.sort();
  assert.deepEqual(accessMatches({member:true}),['deal-clubonly','deal-clubpair']);
  assert.deepEqual(accessMatches({purchase:true}),['deal-clubpair','deal-minimum']);
  assert.deepEqual(accessMatches({member:true,purchase:true}),['deal-clubpair']);
  assert.deepEqual(accessMatches({member:true,app:true}),['deal-clubonly']);
  assert.deepEqual(accessMatches({type:'gratis',purchase:true}),[]);
  assert.equal(accessMatches({}).length,5);
  const found = filterPage(local.html, '2026-10-05T10:00:00Z', 'recommended', '1110', 'Pizza');
  assert.deepEqual(found.visible, ['deal-local']);
  assert.equal(found.counts.gratis, 0);
  assert.equal(found.counts.rabatt, 1);
  assert.equal(found.moves, 0);
  assert.match(early.$('article time').text(), /10:30/);
  assert.deepEqual(filterPage(early.html, '2027-01-02T09:30:00Z').visible, []);
  assert.deepEqual(generate([breakfast], '2027-01-02T09:30:00Z').ids, []);
  const pickup = deal('pizza', { description: 'Pizza vom 28.12.2026 bis 03.01.2027', validUntil: '2027-01-03', expires: '2027-01-03T23:59:59.999Z' });
  assert.deepEqual(generate([pickup], '2026-12-27T22:59Z').ids, []);
  assert.deepEqual(generate([pickup], '2026-12-27T23:00Z').ids, ['pizza']);
  const current = generate([
    deal('flight-normalized', { category: 'reisen' }),
    deal('structured-airfare', { category: 'reisen', flight: { outbound: { departureDate: '2026-11-05' } } }),
    deal('legacy-flight', { category: 'flights' }),
    deal('local-transit', { category: 'reisen', title: 'Rabatt für die Wiener Bahn' }),
    deal('earlier-end', { validUntil: '2026-10-07' }),
    deal('past-end', { validUntil: '2026-10-04' }),
    deal('current-single', { validOn: '2026-10-05', expires: '2026-10-01T23:59:59.999Z' }),
    deal('past-single', { validOn: '2026-10-04' }),
    deal('future-single', { validOn: '2026-10-15' }),
    deal('future-start', { validFrom: '2026-10-06', validUntil: '2026-10-31' }),
    deal('current-start', { validFrom: '2026-10-05', validUntil: '2026-10-07' }),
    deal('calendar-after-timestamp', { validUntil: '2026-10-05', expires: '2026-10-04T23:59:59Z' }),
    deal('fallback-active'),
    deal('fallback-past', { expires: '2026-10-05T09:00:00Z' }),
    deal('invalid-day', { validOn: '2026-02-30' }),
    deal('invalid-month', { validUntil: '2026-13-01' }),
    deal('invalid-start', { validFrom: 'tomorrow' }),
    deal('invalid-range', { validFrom: '2026-10-04', validUntil: '2026-10-03' }),
    deal('invalid-expiry', { expires: 'unknown' }),
    deal('iso-calendar-end', { validUntil: '2026-10-07T23:59:59.999Z' }),
  ]);
  assert.deepEqual([...current.ids].sort(), ['local-transit', 'earlier-end', 'current-single', 'current-start',
    'calendar-after-timestamp', 'fallback-active', 'iso-calendar-end'].sort());
  assert.match(current.$('#deal-earlier-end .deal-facts').text(), /Gültig bis 07\. Oktober 2026/, 'Explicit validUntil must supply the visible date');
  assert.match(current.$('#deal-current-single .deal-facts').text(), /Gültig am 05\. Oktober 2026/, 'A one-day deal must be labeled as a day, not an end');

  const presentation = generate([
    deal('multiple-districts', { distance: '1150 Wien und 1220 Wien', description: 'Ab 40 Euro. Nur Mo–Fr, 12–14 Uhr. Code A&B. <script>alert(1)</script>', logoUrl: 'https://untrusted.example/logo.png' }),
    deal('unknown-district', { distance: 'Mehrere Standorte in Wien' }),
    deal('non-vienna-postcode', { distance: 'Wien und 1240 Beispielort' }),
  ]);
  assert.equal(presentation.$('#deal-multiple-districts').attr('data-districts'), '1150 1220');
  assert.equal(presentation.$('#deal-unknown-district').attr('data-districts'), '');
  assert.equal(presentation.$('#deal-non-vienna-postcode').attr('data-districts'), '');
  assert.equal(presentation.$('#deal-multiple-districts .deal-conditions p').text(), 'Ab 40 Euro. Nur Mo–Fr, 12–14 Uhr. Code A&B. <script>alert(1)</script>');
  assert.equal(presentation.$('.live-deal-card script, .deal-brand-image img').length, 0, 'Conditions are text and untrusted remote logos are not embedded');

  const plain = ['Preis 25 €** bis morgen', 'Nur **abholen', 'A**B**C', '**Preis****Ende**',
    '**Abholung** und **offen', '***Text***', '5**3', '** A **', '**' + 'x'.repeat(261) + '**'];
  const emphasis = generate([
    deal('family', {description: '🎉 **Angebot!** Nur **25 € statt 30 €!** ⚠️ **Nur Abholung!**'}),
    deal('escape', {description: '**A&B <img src=x>**. **</strong><script>Hi</script>**'}),
    ...plain.map((description,i) => deal('plain-' + i, {description})),
  ]);
  const details = id => emphasis.$('#deal-' + id + ' .deal-conditions p');
  assert.equal(details('family').text(), '🎉 Angebot! Nur 25 € statt 30 €! ⚠️ Nur Abholung!');
  assert.equal(details('family').find('strong').length, 3);
  assert.equal(details('escape').text(), 'A&B <img src=x>. </strong><script>Hi</script>');
  assert.equal(details('escape').find('img,script').length, 0);
  assert.equal(details('escape').find('strong').length, 2);
  plain.forEach((value,i) => assert.equal(details('plain-' + i).text(), value));

  const midnightDeals = [deal('last-day', { validUntil: '2026-10-05' }),
    deal('single-day', { validOn: '2026-10-05' }),
    deal('timestamp-fallback', { expires: '2026-10-05T22:00:30Z' })];
  assert.equal(generate(midnightDeals, '2026-10-05T21:59:59Z').ids.length, 3, 'Calendar deals last through 23:59 in Vienna');
  assert.deepEqual(generate(midnightDeals, '2026-10-05T22:00:00Z').ids, ['timestamp-fallback'], 'Vienna midnight ends calendar deals before UTC midnight');
  assert.deepEqual(generate(midnightDeals, '2026-10-05T22:00:31Z').ids, [], 'Timestamp-only fallback retains its exact expiration');
  const autumn = generate([
    deal('full-day', { validUntil: '2026-10-25' }),
    deal('early-end', { expires: '2026-10-25T18:00:00Z' }),
    deal('next-day', { expires: '2026-10-25T23:30:00Z' }),
    deal('contradiction', { validOn: '2026-10-25', validUntil: '2026-10-23' }),
    deal('invalid-fallback', { expires: '2027-02-30' }),
  ], '2026-10-25T07:00:00Z');
  assert.deepEqual(filterPage(autumn.html, '2026-10-25T08:00:00Z', 'ending').visible,
    ['deal-early-end', 'deal-full-day', 'deal-next-day'], 'Sort all-day coupons by Vienna midnight, not noon UTC');
  assert.match(autumn.$('#deal-next-day time').text(), /26\. Oktober 2026, 00:30 Uhr/);
  const fallbackDay = [deal('date-only', { expires: '2026-10-25' }), deal('sentinel', { expires: '2026-10-25T23:59:59.999Z' })];
  assert.equal(generate(fallbackDay, '2026-10-25T22:59:59Z').ids.length, 2);
  assert.equal(generate(fallbackDay, '2026-10-25T23:00:00Z').ids.length, 0);
  const pickupDays = deal('meta-ig-17971980297233407', { brand: 'Daluigi', distance: 'Wien',
    description: '33 cm zum Preis der 26er. Montag bis Donnerstag. 01 310 19 30',
    validUntil: '2027-01-29', url: 'https://www.instagram.com/p/Dg-je5Wg8zB/' });
  assert.equal(generate([pickupDays], '2027-01-28T15:00:00Z').$('article time').attr('datetime'), '2027-01-28');
  assert.equal(generate([pickupDays], '2027-01-28T23:00:00Z').ids.length, 0);
  assert.equal(generate([{ ...pickupDays, url: 'https://example.com/other' }], '2027-01-28T23:00:00Z').ids.length, 1);
  assert.deepEqual(generate([deal('leap-day', { validOn: '2028-02-29' })], '2028-02-29T10:00:00Z').ids, ['leap-day']);
  assert.deepEqual(generate([deal('not-leap-day', { validOn: '2026-02-29' })], '2026-03-01T10:00:00Z').ids, []);
  const validatedStarts = [
    deal('validated-future-start', { validity: { warnings: ['startet am 2026-10-21T12:00:00.000Z'] } }),
    deal('validated-opening-day', { validUntil: '2026-10-22', validity: { warnings: ['startet am 2026-10-22T12:00:00.000Z'] } }),
    deal('invalid-start-warning', { validity: { warnings: ['startet am not-a-date'] } }),
    deal('invalid-calendar-warning', { validity: { warnings: ['startet am 2026-02-30T12:00:00.000Z'] } }),
    deal('free-text-start-warning', { validity: { warnings: ['Aktion startet am 2026-10-21T12:00:00.000Z'] } }),
    deal('missing-start-warning', { validity: {} }),
  ];
  assert.deepEqual(generate(validatedStarts, '2026-10-20T10:00:00Z').ids,
    ['invalid-start-warning', 'invalid-calendar-warning', 'free-text-start-warning', 'missing-start-warning'],
    'A source-validated future start must prevent an offer from appearing as current');
  assert.ok(generate(validatedStarts, '2026-10-20T22:00:00Z').ids.includes('validated-future-start'),
    'A validated calendar start becomes eligible at Vienna midnight');
  assert.deepEqual(generate([validatedStarts[1]], '2026-10-22T10:00:00Z').ids, ['validated-opening-day']);
  assert.deepEqual(generate([validatedStarts[1]], '2026-10-22T22:00:00Z').ids, []);
  const expiryEvidence = generate([
    deal('unproven-url-timestamp', { expiryKind: 'unknown', expirySource: 'url' }),
    deal('no-reviewed-expiry', { validity: { warnings: ['kein Ablaufdatum gefunden'] } }),
    deal('explicit-date-after-review', { validUntil: '2026-10-07', validity: { warnings: ['kein Ablaufdatum gefunden'] } }),
    deal('legacy-timestamp'),
  ]);
  assert.deepEqual(expiryEvidence.ids, ['explicit-date-after-review', 'legacy-timestamp']);
  assert.equal(expiryEvidence.$('#deal-explicit-date-after-review').attr('data-expiry-day'), '2026-10-07');
  assert.equal(expiryEvidence.$('#deal-legacy-timestamp').attr('data-expiry-day'), undefined);

  const published = (id, fields = {}) => deal(id, { expires: '', expiryKind: 'unknown',
    approvalPublicationMode: 'two-stage-v1', enrichmentPending: true,
    enrichmentFields: ['description', 'map'], enrichmentNextReviewAt: '2026-10-06T09:00:00Z',
    validity: { status: 'warning', warnings: ['kein Ablaufdatum gefunden'] },
    pipelineLifecycle: { manualDecision: 'approved', stage: 'published', publishedAt: '2026-10-05T09:00:00Z' },
    distance: 'Wien · Standort folgt', ...fields });
  // A new app approval needs no hand-maintained website ID. A later
  // withdrawal, a change of status or a clock boundary must remove it from
  // the HTML and ItemList even if the feed timestamp stays unchanged.
  const day = '2026-10-06';
  const shop = published('billa-plus', { brand: 'BILLA PLUS', validFrom: '2026-12-28', validUntil: '2026-12-31',
    expiresPrecision: 'day', expiryKind: 'range', expires: '2026-12-31T16:00:00.000Z',
    description: 'Am 31.12. bis 17 Uhr.', validity: { status: 'ok' } });
  const beforeClose = '2026-12-31T15:59:59.999Z';
  const shopPage = generate([shop], beforeClose);
  assert.match(shopPage.$('#deal-billa-plus .deal-facts').text(), /17:00 Uhr/);
  assert.equal(shopPage.$('#deal-billa-plus').attr('data-expiry-day'), undefined);
  assert.deepEqual(filterPage(shopPage.html, beforeClose, 'recommended', 'all', '', shop.expires).visible, []);
  assert.deepEqual(generate([shop], shop.expires).ids, []);
  const night = published('instagram-ai-b0aed63a60c8', {
    brand: 'Silvesterpfad', title: 'Gratis zum Wiener Silvesterpfad am 31. Dezember', type: 'gratis', category: 'events',
    address: '', location: '', distance: 'Wien · mehrere Standorte', city: 'Wien',
    description: 'Freier Eintritt an acht Orten in der Wiener Innenstadt und im Prater. Das Programm beginnt am 31.12.2026 um 14 Uhr und endet am 1.1.2027 um 2 Uhr früh. Ab 14 Uhr kannst du am Graben gratis Walzer lernen. Am Riesenradplatz beginnt das Bühnenprogramm um 18 Uhr, am Rathausplatz um 22 Uhr. Speisen und Getränke kosten extra.',
    url: 'https://www.instagram.com/reel/DhfSwWURhEq/', validity: { status: 'ok' },
    validOn: '2026-12-31', validUntil: '2026-12-31', expires: '2026-12-31T23:59:59.999Z',
    expiresPrecision: 'day', expiryKind: 'single',
  });
  const last = '2026-12-31T22:59:59.999Z', midnight = '2026-12-31T23:00:00Z', close = '2027-01-01T01:00:00Z';
  const latePage = generate([night], last);
  assert.deepEqual(latePage.ids, [night.id]);
  assert.match(latePage.$('article.live-deal-card .deal-facts').text(), /02:00 Uhr/);
  assert.equal(generate([night], '2026-12-30T12:00Z').$('[data-calendar-end]').attr('data-calendar-end'), String(Date.parse(close)));
  assert.deepEqual(filterPage(latePage.html, last, 'recommended', 'all', '', midnight).visible, ['deal-' + night.id]);
  assert.deepEqual(filterPage(latePage.html, last, 'recommended', 'all', '', [midnight, close]).visible, []);
  assert.deepEqual(generate([night], '2027-01-01T00:59:59.999Z').ids, [night.id]);
  assert.deepEqual(generate([night], close).ids, []);
  const dateFields = { validOn: day, expires: day + 'T13:00:00Z', expiresPrecision: 'minute',
    expiryKind: 'single', viennaVerified: true, category: 'events', type: 'gratis' };
  const promo = published('new-admission', { ...dateFields, title: 'Freier Eintritt in die Schau' });
  const denied = [
    { ...promo, id: 'hidden', hidden: true },
    { ...promo, id: 'not-local', viennaVerified: false, city: 'Graz', category: 'essen' },
    { ...promo, id: 'pending', pipelineLifecycle: { ...approvedLegacy, stage: 'pending' } },
    { ...promo, id: 'rejected-new', pipelineLifecycle: { ...approvedLegacy, manualDecision: 'rejected' } },
    { ...promo, id: 'unverified', approvalPublicationMode: undefined, pipelineLifecycle: undefined, category: 'kaffee' },
    { ...promo, id: 'unpublished', approvalPublicationMode: undefined, category: 'essen',
      pipelineLifecycle: { ...approvedLegacy, stage: 'withdrawn' } },
    { ...promo, id: 'wrong-source', url: 'javascript:alert(1)' },
    { ...promo, id: 'informational', type: 'event' },
    { ...promo, id: 'church', category: 'kirche' },
    { ...promo, id: 'flight-anything', category: 'reisen' },
    { ...promo, id: 'invalid-basic-check', validity: { status: 'blocked' } },
    { ...promo, id: 'approval-block', approvalBlock: 'missing proof' },
  ];
  const batch = [promo, ...denied];
  const preview = generate(batch, '2026-10-05T21:59:59Z');
  assert.deepEqual(preview.ids, []);
  assert.equal(preview.$('[data-calendar-end]').length, 1);
  assert.equal(preview.$('#termin-new-admission').attr('href'), promo.url);
  assert.equal(preview.$('#termin-new-admission').attr('data-calendar-end'), String(Date.parse(promo.expires)));
  const active = generate(batch, '2026-10-05T22:00:00Z');
  assert.deepEqual(active.ids, [promo.id]);
  assert.equal(active.$('#termine').length, 0);
  assert.match(active.html, /"dateModified":"2026-10-06"/);
  assert.equal(active.$('.deals-updated time').attr('datetime'), '2026-10-05');
  assert.equal(generate(batch, '2026-10-06T12:59:59Z').html, active.html);
  assert.deepEqual(filterPage(active.html, '2026-10-06T12:59:59Z', 'recommended', 'all', '', promo.expires).visible, []);
  assert.deepEqual(generate(batch, promo.expires).ids, []);
  assert.deepEqual(generate(denied, '2026-10-06T09:00:00Z').ids, []);
  const pointOnly = published('map-only', { ...dateFields, category: 'kaffee', brand: 'Café', title: 'Kaffee zum halben Preis',
    viennaVerified: false, distance: '', city: '', location: '' });
  const geo = [{ source: 'verified-fixture', confidence: 1, address: 'Beispiel 2, 1030 Wien', dealIds: [pointOnly.id] }];
  assert.deepEqual(generate([pointOnly], '2026-10-06T09:00:00Z', geo).ids, ['map-only']);
  assert.deepEqual(generate([pointOnly], '2026-10-06T09:00:00Z', [{ ...geo[0], confidence: 0.8 }]).ids, []);
  const multiDay = published('future-week', { viennaVerified: true, validFrom: day, validUntil: '2026-10-08' });
  const weekPreview = generate([multiDay]);
  assert.match(weekPreview.$('#termin-future-week').text(), /Ab 06\. Oktober/);
  const started = generate([multiDay], '2026-10-06T12:00:00Z');
  assert.deepEqual(started.ids, ['future-week']);
  assert.equal(started.html, generate([multiDay], '2026-10-07T12:00:00Z').html, 'No artificial daily modification');
  assert.deepEqual(generate([multiDay], '2026-10-08T22:00:00Z').ids, []);

  const studio = 'Prinz-Eugen-Straße 18, Stiege 2, Top 28, 1040 Wien';
  const yoga = published('wien-20261230-sivananda', {
    brand: 'Sivananda Yoga Wien', type: 'gratis', category: 'fitness', viennaVerified: true,
    title: '90 Minuten Yoga für Einsteiger gratis ausprobieren',
    description: 'Am 7., 14. oder 21. Jänner 2027 von 19.30 bis 21 Uhr kannst du einmal gratis mitmachen. Melde dich für einen der drei Termine an. Bring bequeme Kleidung und eine Yogamatte oder ein großes Handtuch mit. Komm 15 Minuten vor Beginn.',
    address: studio, location: studio, distance: studio, validFrom: '2027-01-07', validUntil: '2027-01-21',
    expiryKind: 'range', expiresPrecision: 'day', expires: '2027-01-21T20:00:00.000Z',
    url: 'https://wien.sivananda.yoga/probestunde/',
  });
  const yogaPage = generate([yoga], '2027-01-07T19:59:59Z');
  assert.deepEqual(yogaPage.ids, [yoga.id]);
  assert.equal(yogaPage.$('article.live-deal-card').attr('data-valid-days'), '2027-01-07 2027-01-14 2027-01-21');
  assert.deepEqual(filterPage(yogaPage.html, '2027-01-07T19:59:59Z', 'recommended', 'all', '', '2027-01-07T20:00:00Z').visible, []);
  const gap = generate([yoga], '2027-01-08T17:00:00Z');
  assert.deepEqual(gap.ids, []);
  assert.equal(gap.$('#termin-' + yoga.id).length, 1);
  assert.deepEqual(generate([{ ...yoga, url: 'https://example.com/different' }], '2027-01-08T17:00:00Z').ids, []);
  const lastClass = generate([yoga], '2027-01-21T20:00:00Z');
  assert.deepEqual(lastClass.ids, []);
  assert.equal(lastClass.$('#termine').length, 0);
  const noon = published('day-precision', { validity: { status: 'ok' }, expiryKind: 'end', expires: '2026-10-06T12:00:00Z', expiresPrecision: 'day' });
  assert.deepEqual(generate([noon], '2026-10-06T21:59:59Z').ids, [noon.id]);
  assert.deepEqual(generate([noon], '2026-10-06T22:00:00Z').ids, []);
  const disputed = { ...noon, validity: { status: 'warning', warnings: ['kein Ablaufdatum gefunden'] } };
  assert.deepEqual(generate([disputed], '2026-10-06T14:00:00Z').ids, [], 'Contradictory expiry evidence stays excluded');
  const daysOnly = load(yogaPage.html);
  // Exercise disjoint dates independently of the earlier clock cutoff
  daysOnly('article.live-deal-card').attr('data-expiry-day', '2027-01-21');
  assert.deepEqual(filterPage(daysOnly.html(), '2027-01-08T15:00:00Z').visible, []);
  assert.deepEqual(filterPage(daysOnly.html(), '2027-01-14T15:00:00Z').visible, ['deal-' + yoga.id]);

  const staged = generate([
    published('published-unknown'),
    published('published-known', { validUntil: '2026-10-07' }),
    published('published-enriched', { enrichmentPending: false, enrichmentNextReviewAt: null }),
    published('raw-pending', { approvalPublicationMode: undefined }),
    published('not-published', { pipelineLifecycle: { manualDecision: 'approved', stage: 'validated' } }),
    published('not-approved', { pipelineLifecycle: { manualDecision: 'rejected', stage: 'published', publishedAt: '2026-10-05T09:00:00Z' } }),
    published('blocked-basic-check', { validity: { status: 'blocked' } }),
    published('no-basic-check', { validity: undefined }),
    published('future-publication', { pipelineLifecycle: { manualDecision: 'approved', stage: 'published', publishedAt: '2026-10-06T09:00:00Z' } }),
    published('staged-expired', { validUntil: '2026-10-04' }),
    published('staged-expired-timestamp', { expires: '2026-10-05T09:00:00Z' }),
    published('staged-future', { validFrom: '2026-10-06' }),
    published('staged-invalid-date', { validUntil: '2026-02-30' }),
    published('staged-unresolved-date', { expires: '2026-13-01' }),
    published('staged-invalid-legacy-date', { expires: '2027-02-30', expiryKind: 'end', validity: { status: 'ok' } }),
  ]);
  assert.deepEqual([...staged.ids].sort(), ['published-unknown', 'published-known', 'published-enriched'].sort(),
    'Only approved, basically valid and already published rows gain the unknown-end path; genuine date conflicts remain excluded');
  const unknownCard = staged.$('#deal-published-unknown');
  assert.equal(unknownCard.attr('data-expiry'), undefined, 'Unknown end must not become an artificial timestamp');
  assert.equal(unknownCard.attr('data-expiry-unknown'), 'true');
  assert.equal(unknownCard.find('time').length, 0, 'Next review is not an offer deadline');
  assert.match(unknownCard.find('.deal-facts').text(), /Enddatum unbekannt/);
  assert.match(unknownCard.find('.deal-facts').text(), /Bei FreeFinder seit 05\. Oktober 2026/);
  assert.match(unknownCard.find('.deal-card-badges').text(), /Details werden ergänzt/);
  assert.match(unknownCard.find('.live-deal-location').text(), /Standort folgt/);
  assert.ok(!unknownCard.text().includes('06. Oktober'), 'Review schedule stays out of public validity copy');
  assert.match(staged.$('#deal-published-known .deal-facts').text(), /Gültig bis 07\. Oktober 2026/);
  assert.doesNotMatch(staged.$('#deal-published-enriched .deal-card-badges').text(), /ergänzt/);
  assert.doesNotMatch(staged.$('.deal-selection-note').text(), /Weitere Angebote ohne bekanntes Enddatum findest du in der App/,
    'Public selection explanation must include the new approved unknown-end path');
  assert.deepEqual(filterPage(staged.html, '2026-10-06T12:00:00Z', 'ending').visible,
    ['deal-published-known', 'deal-published-unknown', 'deal-published-enriched'],
    'Browser ending-first sorting places unknown ends last without treating the next review as an expiry');
  assert.deepEqual(filterPage(staged.html, '2026-10-08T12:00:00Z').visible.sort(),
    ['deal-published-enriched', 'deal-published-unknown'], 'Browser filtering still removes real ended offers');
  const klanglicht = published('meta-ig-18092703281322808', { url: 'https://www.instagram.com/reel/DhLBjK8orqd/' });
  const peaq = published('power-729bbd101e30', { url: 'https://www.mediamarkt.at/de/campaign/peaq' });
  const reviewedDates = generate([klanglicht, peaq], '2026-12-27T11:00:00Z').$;
  assert.equal(reviewedDates('#deal-meta-ig-18092703281322808 time').attr('datetime'), '2027-01-10');
  assert.equal(reviewedDates('#deal-meta-ig-18092703281322808 .live-deal-source').attr('href'), 'https://klanglichtimpark.at/faq');
  assert.equal(reviewedDates('#deal-power-729bbd101e30 time').attr('datetime'), '2026-12-31');
  assert.match(reviewedDates('#deal-power-729bbd101e30 .deal-conditions p').text(), /Kauf einer teilnehmenden PEAQ-Partybox/);
  assert.deepEqual(generate([klanglicht, peaq], '2027-01-11T00:00:00+01:00').ids, []);
  assert.equal(generate([{ ...peaq, url: 'https://example.com/other' }], '2026-12-27T11:00:00Z').$('article.live-deal-card').attr('data-expiry-unknown'), 'true');
  assert.deepEqual(generate([{ ...peaq, validity: { status: 'blocked' } }], '2026-12-27T11:00:00Z').ids, []);
  const districtTime = '2026-10-05T10:00:00Z';
  const point = (address, dealIds, confidence = 1) => ({ address, dealIds, confidence, source: 'verified-fixture' });
  const districtPage = generate([
    published('mapped'),
    deal('paying-conditions', { distance: 'Teilnehmende Stationen in Wien (in der App prüfen)' }),
    deal('not-linked'),
    deal('low-confidence'),
    deal('specific', { address: 'Europaplatz 1, 1150 Wien' }),
    deal('neubau', { address: 'Stiftgasse 8, 1070 Wien' }),
    deal('numbers', { distance: 'Wien, 1100 Bonuspunkte oder 1220 Rabattpunkte' }),
    deal('multiple', { distance: 'Wien · mehrere Standorte' }),
    published('meta-ig-18144035935652051', { url: 'https://www.instagram.com/p/DgcjRUoiKxl/' }),
    deal('fc4g-1f2mc3', { url: 'https://example.com/different-campaign' }),
  ], districtTime, [
    point('Europaplatz 1, 1150 Wien', ['mapped', 'multiple']),
    point('Sonnenallee 30, 1220 Wien', ['different-campaign', 'specific', 'multiple']),
    point('Wagramer Straße 80, 1220 Wien', ['low-confidence'], 0.6),
    point('Triester Straße 219, 1232 Wien', ['paying-conditions']),
  ]);
  const $district = districtPage.$;
  assert.match($district('#deal-mapped .live-deal-location').text(), /Europaplatz 1, 1150 Wien/);
  assert.doesNotMatch($district('#deal-mapped .deal-card-badges').text(), /Standort folgt/);
  assert.match($district('#deal-mapped .deal-card-badges').text(), /Details werden ergänzt/);
  assert.match($district('#deal-paying-conditions .live-deal-location').text(), /in der App prüfen/);
  assert.match($district('#deal-meta-ig-18144035935652051 .live-deal-location').text(), /Handelskai 94–96, 1200 Wien/);
  for (const id of ['not-linked', 'low-confidence', 'numbers', 'fc4g-1f2mc3']) {
    assert.equal($district(`#deal-${id}`).attr('data-districts'), '');
  }
  assert.deepEqual($district('#dealDistrict option').map((_, option) => $district(option).val()).get(),
    ['all', '1070', '1150', '1200', '1220', '1230']);
  assert.equal($district('#dealDistrict option[value="1070"]').text(), '1070 Neubau');
  assert.equal($district('#dealDistrict option[value="1200"]').text(), '1200 Brigittenau');
  const visibleIn = code => filterPage(districtPage.html, districtTime, 'recommended', code).visible.sort();
  assert.deepEqual(visibleIn('1150'), ['deal-mapped', 'deal-multiple', 'deal-specific']);
  assert.deepEqual(visibleIn('1200'), ['deal-meta-ig-18144035935652051']);
  assert.deepEqual(visibleIn('1220'), ['deal-multiple'], 'Another district cannot override an explicit single branch');
  assert.deepEqual(visibleIn('1230'), ['deal-paying-conditions'], 'Delivery postcode belongs to its district');
  assert.ok(filterPage(districtPage.html, districtTime, 'recommended', 'all', '1220').visible.includes('deal-multiple'),
    'Free-text postcode search also finds cards with multi-branch labels');
  assert.deepEqual(filterPage(districtPage.html, districtTime, 'recommended', 'all', 'Neubau').visible, ['deal-neubau']);
  assert.deepEqual(filterPage(districtPage.html, districtTime, 'recommended', 'all', 'Brigittenau').visible,
    ['deal-meta-ig-18144035935652051']);
  const conflictingMarker = load(staged.html);
  conflictingMarker('#deal-published-known').attr('data-expiry-unknown', 'true');
  assert.ok(!filterPage(conflictingMarker.html(), '2026-10-08T12:00:00Z').visible.includes('deal-published-known'),
    'An unknown marker cannot override an actual calendar deadline');
  const missingMarker = load(staged.html);
  missingMarker('#deal-published-unknown').removeAttr('data-expiry-unknown');
  assert.ok(!filterPage(missingMarker.html(), '2026-10-06T12:00:00Z').visible.includes('deal-published-unknown'),
    'Missing expiry alone is not a browser visibility grant');

  const caption = 'Wohlfühl-Paket für 64 €: gültig bis 02.11.2026. <script>alert(1)</script>';
  const descriptions = generate([
    deal('verified-caption', { description: 'WohlfÃ¼hl-Paket fÃ¼r 64 â\u0082¬', metaGraphVerified: true, metaGraphAccepted: true, metaGraphCaption: caption,
      postVerification: { status: 'verified-meta-graph', originalPostUrl: 'https://example.com/verified-caption' } }),
    deal('unverified-caption', { description: 'WohlfÃ¼hl-Paket', metaGraphVerified: false, metaGraphAccepted: true, metaGraphCaption: caption }),
    deal('rejected-caption', { description: 'WohlfÃ¼hl-Paket', metaGraphVerified: true, metaGraphAccepted: false, metaGraphCaption: caption }),
    deal('clean-editorial-description', { description: 'Korrekt redigierte Bedingungen.', metaGraphVerified: true, metaGraphAccepted: true, metaGraphCaption: caption }),
    deal('different-source-caption', { description: 'WohlfÃ¼hl-Paket', metaGraphVerified: true, metaGraphAccepted: true, metaGraphCaption: caption,
      postVerification: { status: 'verified-meta-graph', originalPostUrl: 'https://example.com/different-post' } }),
  ]);
  assert.equal(descriptions.$('#deal-verified-caption .deal-conditions p').text(), caption,
    'A corrupted description may use the same record’s accepted Graph caption');
  assert.equal(descriptions.$('#deal-unverified-caption .deal-conditions p').text(), 'WohlfÃ¼hl-Paket');
  assert.equal(descriptions.$('#deal-rejected-caption .deal-conditions p').text(), 'WohlfÃ¼hl-Paket');
  assert.equal(descriptions.$('#deal-clean-editorial-description .deal-conditions p').text(), 'Korrekt redigierte Bedingungen.');
  assert.equal(descriptions.$('#deal-different-source-caption .deal-conditions p').text(), 'WohlfÃ¼hl-Paket');
  assert.equal(descriptions.$('.live-deal-card script').length, 0, 'Source captions remain escaped plain text');
  for (const source of descriptions.$('.live-deal-source').toArray()) {
    assert.ok(descriptions.$(source).attr('aria-label').startsWith(descriptions.$(source).text().trim()),
      'Accessible source-link name must include its visible label at the start');
  }
  const winterOffer = {
    brand: 'Alleewirt', title: '1+1 Schnitzel mit Gutschein', location: 'Weingartenallee 22, 1220 Wien',
    url: 'https://www.gutschein.at/alleewirt/1-plus-1-schnitzel-gratis', validUntil: '2026-12-31',
    expires: '2026-12-31T23:59:59.999Z', description: 'Im Restaurant bis 31.12.2026; warme Küche bis 19:30 Uhr.',
  };
  const winter = generate([deal('g2-sfff19', winterOffer), deal('other-coupon', winterOffer)], '2026-12-27T11:00:00Z').$;
  assert.match(winter('#deal-g2-sfff19 .deal-conditions p').text(), /18:30 Uhr.*Silvesterparty vorab klären/);
  assert.match(winter('#deal-other-coupon .deal-conditions p').text(), /19:30 Uhr/);
  const photos = generate([
    deal('pizza-photo', { title: '1+1 Pizza gratis mit Gutschein' }),
    deal('fish-photo', { title: 'Fish & Chips um 7 Euro in Wien' }),
    deal('burger-photo', { title: 'Crispy Chicken 1+1 gratis', brand: 'Burger King', distance: 'Wien' }),
    deal('thermal-photo', { title: 'Therme Wien Tagespaket', brand: 'BIPA', category: 'beauty' }),
    deal('unknown-photo', { title: 'Kinderticket für den Zirkus', category: 'shopping', imageUrl: 'https://untrusted.example/image.jpg' }),
  ]);
  assert.match(photos.$('#deal-pizza-photo .deal-photo img').attr('src'), /\/pizza(?:-alternative)?\.webp$/);
  assert.match(photos.$('#deal-fish-photo .deal-photo img').attr('src'), /\/fish\.webp$/);
  assert.match(photos.$('#deal-burger-photo .deal-photo img').attr('src'), /\/crispy-chicken\.webp$/);
  assert.match(photos.$('#deal-thermal-photo .deal-photo img').attr('src'), /\/thermal\.webp$/);
  assert.match(photos.$('#deal-unknown-photo .deal-photo img').attr('src'), /\/gift\.webp$/,
    'Unknown ticket offers must not inherit fashion photos from the shopping category');
  for (const image of photos.$('.deal-photo img').toArray()) {
    const attributes = photos.$(image).attr();
    assert.match(attributes.src, /^\/assets\/deal-photos\/[a-z-]+\.webp$/);
    assert.ok(fs.existsSync(path.join(ROOT, 'docs', attributes.src)));
    assert.match(attributes.alt, /^Symbolfoto: /);
    assert.match(attributes.srcset, /-160\.webp 160w,/);
    assert.equal(attributes.loading, 'lazy');
    assert.ok(Number(attributes.width) > 0 && Number(attributes.height) > 0);
  }
  const reordered = generate([
    deal('unrelated-extra'), deal('pizza-photo', { title: '1+1 Pizza gratis mit Gutschein' }),
  ]);
  assert.equal(reordered.$('#deal-pizza-photo .deal-photo img').attr('src'), photos.$('#deal-pizza-photo .deal-photo img').attr('src'),
    'Other feed entries and order must not change an existing offer photo');
  fs.renameSync(path.join(fixtureRoot, 'docs/assets/deal-photos/gift.webp'), path.join(fixtureRoot, 'docs/assets/deal-photos/gift-disabled.webp'));
  const missing = generate([deal('missing-photo', { category: 'shopping' })]);
  assert.equal(missing.$('.deal-photo').length, 0, 'Missing local images fall back without a broken image');
  assert.equal(missing.$('.deal-brand-image').length, 1);
  assert.equal(photoKey({ title: '1+1 Kinotickets', brand: 'Magenta' }), 'cinema');
  assert.ok(['restaurant', 'casual-restaurant'].includes(photoKey({ title: 'Kindermenü gratis zum Hauptgericht', brand: 'IKEA', category: 'essen' })));
  assert.equal(photoKey({ title: '10 Euro Rabatt ab 50 Euro', brand: 'Ganesha' }), 'indian-restaurant');
  assert.ok(['takeaway', 'delivery'].includes(photoKey({ title: '12 Euro auf die erste Bestellung', brand: 'Wolt' })));
  const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/assets/deal-photos/sources.json'), 'utf8'));
  assert.deepEqual(Object.keys(catalog.photos), Object.keys(photoDefinitions));
  for (const [key, image] of Object.entries(catalog.photos)) {
    assert.equal(image.nativeIndex, photoDefinitions[key][0]);
    assert.ok(image.width <= image.crop.width, 'Existing native photos are not artificially upscaled');
    assert.match(image.sourceSha256, /^[a-f0-9]{64}$/);
    for (const [suffix, bytes] of [['', image.bytes], ['-160', image.thumbBytes]]) {
      const data = fs.readFileSync(path.join(ROOT, 'docs/assets/deal-photos', `${key}${suffix}.webp`));
      assert.equal(data.length, bytes);
      assert.equal(data.toString('ascii', 0, 4), 'RIFF');
      assert.equal(data.toString('ascii', 8, 12), 'WEBP');
    }
  }
  console.log('SEO deals page regression tests passed (dates, scope, captions, schema, local app photos, stable assignments, missing-asset fallback and feed preservation).');
  fs.mkdirSync(path.join(fixtureRoot, 'docs/blog'), { recursive:true });
  fs.writeFileSync(path.join(fixtureRoot,'docs/blog/gratis-wien-wochenende.html'), '<main data-deal-expires="2026-10-11T23:59:59+02:00"></main>');
  generate([], '2026-10-11T23:59:59+02:00');
  generate([], '2026-10-12T00:00:00+02:00');
} finally {
  fs.rmSync(fixtureRoot, { recursive: true, force: true });
}
