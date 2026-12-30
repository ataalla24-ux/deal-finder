import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { load } from 'cheerio';
import { polishHtml, polishSiteIcons, polishSharingMetadata } from './polish-website.mjs';
import './test-blog-archive.mjs';
import { blogVisual, covers } from './blog-visuals.mjs';
import { articlePhotos, photoRecipes } from './blog-photo-catalog.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const now = Date.parse('2026-10-07T12:00:00+02:00');
const imprint = load(read('docs/impressum.html'));
const operator = imprint('address strong').text();
const founderReferences = {
  'about.html': '.about-hero .hero-copy, .founder-team, meta[name="description"], meta[property="og:description"], meta[name="twitter:description"]',
  'presse.html': 'a[href="/about.html#team"]',
};
let pages = 0;
// Check the last editorial review without making future expirations break unrelated builds.
const archiveReview = Date.parse('2026-12-16T00:00:00+01:00');
const archivedPaths = new Set();
const recommendations = [];
for (const file of fs.readdirSync(path.join(root, 'docs'), { recursive: true }).filter(file => file.endsWith('.html'))) {
  const html = read(`docs/${file}`);
  assert.equal(polishHtml(html, file, now), html, `${file}: normalization must be idempotent`);
  const $ = load(html);
  const founderReference = founderReferences[file];
  const operatorCopy = founderReference ? load(html) : null;
  if (operatorCopy) operatorCopy(founderReference).remove();
  assert.doesNotMatch(operatorCopy ? operatorCopy.html() : html, /Stefan\s+Ataalla/i, `${file}: Stefan must not be presented as the operator`);
  if ($('.article-byline').length) {
    const responsible = $('.article-byline a[href="/impressum.html"]');
    assert.equal(responsible.length, 1, `${file}: one link to the responsible operator`);
    assert.equal(responsible.text(), operator, `${file}: operator matches legal notice`);
  }
  assert.equal($('link[rel="icon"][href="/favicon.ico"]').length, 1, `${file}: legacy icon fallback`);
  assert.equal($('link[rel="icon"][type="image/png"]').attr('href'), '/favicon-96x96.png');
  assert.equal($('link[rel="apple-touch-icon"]').attr('href'), '/apple-touch-icon.png');
  if (/noindex/i.test($('meta[name="robots"]').attr('content') || '')) continue;
  pages++;
  for (const key of ['og:site_name', 'og:locale', 'og:image:width', 'og:image:height', 'og:image:alt']) {
    assert.ok($(`meta[property="${key}"]`).attr('content'), `${file}: ${key}`);
  }
  for (const key of ['twitter:card', 'twitter:title', 'twitter:description', 'twitter:image', 'twitter:image:alt', 'apple-mobile-web-app-title']) {
    assert.ok($(`meta[name="${key}"]`).attr('content'), `${file}: ${key}`);
  }
  assert.equal($('.skip-link').length, 1, `${file}: keyboard skip link`);
  assert.equal($('main').attr('tabindex'), '-1');
  if ($('body.deal-is-expired').length) {
    const banner = $('[data-deal-status-banner]:not([hidden])');
    assert.equal(banner.length, 1, file);
    const href = banner.find('a').first().attr('href');
    assert.ok(href, `${file}: archive needs a way to find alternatives`);
    const url = new URL(href, $('link[rel="canonical"]').attr('href'));
    assert.equal(url.origin, 'https://freefinder.at');
    const destination = load(read(`docs${url.pathname}`));
    assert.equal(destination('body.deal-is-expired').length, 0, `${file}: archive links to another expired deal`);
    assert.doesNotMatch(destination('meta[name="robots"]').attr('content') || '', /noindex/i, file);
  }
  const expiry = $('main').attr('data-deal-expires');
  if (expiry && Date.parse(expiry) < archiveReview) {
    archivedPaths.add('/' + file.split(path.sep).join('/'));
    const summary = $('main').attr('data-archive-summary');
    if (summary) {
      const description = $('meta[name="description"]').attr('content');
      assert.ok(description.endsWith(summary) && description.length <= 160, file);
      assert.equal($('meta[property="og:description"]').attr('content'), description, file);
      assert.equal($('meta[name="twitter:description"]').attr('content'), description, file);
      const article = JSON.parse($('script[type="application/ld+json"]').text())['@graph'].find(node => node['@type'] === 'Article');
      assert.equal(article.description, description, file);
    }
    assert.match($('title').text(), /Archiv/);
    assert.match($('meta[name="description"]').attr('content'), /Aktion beendet/);
    assert.equal($('[data-deal-status-banner][hidden]').length, 0);
  } else if (file !== path.join('blog', 'index.html')) {
    const source = new URL(file.split(path.sep).join('/'), 'https://freefinder.at/');
    $('main a[href]').each((_, link) => {
      const target = new URL($(link).attr('href'), source);
      if (target.origin === source.origin) recommendations.push([file, target.pathname]);
    });
  }
}
for (const [file, target] of recommendations) {
  assert.ok(!archivedPaths.has(target), `${file}: replace expired recommendation ${target}`);
}
assert.equal(operator, 'Lili Dóra Ataalla');
assert.match(imprint('address').text(), /Lotte-Hass-Weg 2\/23[\s\S]*1220 Wien/);
assert.equal(imprint('address a[href^="mailto:"]').attr('href'), 'mailto:freefinder.at@gmail.com');
assert.equal(imprint('address a[href^="tel:"]').attr('href'), 'tel:+436604904417');
assert.match(imprint('main').text(), /40343846/);
const gisa = imprint('dt').filter((_, node) => imprint(node).text() === 'GISA-Zahl').next('dd');
assert.match(gisa.text(), /^40343846\b/);
assert.equal(gisa.find('a[href^="https://firmen.wko.at/"]').length, 1);
assert.match(imprint('main').text(), /Sammeln und Weitergeben von allgemein zugänglichen Informationen/);
assert.match(imprint('main').text(), /Magistratisches Bezirksamt für den 22\. Bezirk/);
assert.doesNotMatch(imprint('main').text(), /Ankündigungsunternehmen|Anzeigenplätze|geboren/);
for (const file of ['index.html', 'about.html', 'presse.html', 'support.html', 'pro-test.html', 'app/index.html']) {
  const page = load(read(`docs/${file}`));
  assert.ok(page('a').toArray().some(node => {
    const href = page(node).attr('href');
    return href && new URL(href, `https://freefinder.at/${file}`).href === 'https://freefinder.at/impressum.html';
  }), `${file}: link to the public legal notice`);
}

const about = load(read('docs/about.html'));
const press = load(read('docs/presse.html'));
assert.equal(about('link[rel="canonical"]').attr('href'), 'https://freefinder.at/about.html');
assert.match(about('.about-hero .hero-copy').text(), /Lili Dóra Ataalla und Stefan Ataalla haben FreeFinder gemeinsam ins Leben gerufen/);
assert.deepEqual(about('.founder-roles dt').map((_, node) => about(node).text()).get(), [operator, 'Stefan Ataalla']);
assert.deepEqual(about('.founder-roles dd').map((_, node) => about(node).text()).get(), [
  'Mitgründerin, Betreiberin und Medieninhaberin', 'Mitgründer und App-Entwickler',
]);
assert.equal(about('.founder-team a[href="/impressum.html"]').length, 1);
const portrait = about('.founder-portrait img');
assert.equal(portrait.attr('src'), '/assets/freefinder-gruenderteam.jpg');
assert.equal(portrait.attr('width'), '1200');
assert.equal(portrait.attr('height'), '1000');
assert.ok(fs.statSync(path.join(root, 'docs', portrait.attr('src'))).size > 0);
assert.match(portrait.attr('alt'), /Lili Dóra Ataalla und Stefan Ataalla/);
assert.equal(press('main a[href="/about.html#team"]').text(), 'Lili Dóra Ataalla und Stefan Ataalla');
const aboutSitemapEntry = load(read('docs/sitemap.xml'), { xml: true })('loc').filter((_, node) => node.children[0]?.data === 'https://freefinder.at/about.html');
const aboutSchema = JSON.parse(about('script[type="application/ld+json"]').text())['@graph'].find(node => node['@type'] === 'AboutPage');
assert.equal(aboutSitemapEntry.next('lastmod').text(), aboutSchema.dateModified);

const index = load(read('docs/blog/index.html'));
const flights = load(read('docs/blog/ryanair-fluege-ab-wien-jaenner-februar-2027.html'));
const trips = flights('tr[data-valid-through]');
assert.equal(trips.length, 22);
const destinations = new Set();
const itineraries = new Set();
for (const row of trips.toArray()) {
  const link = new URL(flights(row).find('a').attr('href'));
  assert.equal(link.origin, 'https://www.ryanair.com');
  assert.equal(link.pathname, '/gb/en/trip/flights/select');
  assert.equal(link.searchParams.get('originIata'), 'VIE');
  assert.equal(link.searchParams.get('adults'), '1');
  assert.equal(link.searchParams.get('isReturn'), 'true');
  const destination = link.searchParams.get('destinationIata');
  assert.match(destination, /^[A-Z]{3}$/);
  assert.ok(flights(row).find('th').text().endsWith(`(${destination})`));
  destinations.add(destination);
  const out = link.searchParams.get('dateOut');
  const back = link.searchParams.get('dateIn');
  itineraries.add([destination, out, back].join('/'));
  const nights = (Date.parse(back) - Date.parse(out)) / 86400000;
  assert.ok(nights >= 2 && nights <= 6);
  assert.equal(flights(row).attr('data-valid-through'), out + 'T00:00:00+01:00');
  const dates = [out, back].map(value => value.slice(5).split('-').reverse().join('.') + '.');
  assert.deepEqual(flights(row).find('td').map((_, td) => flights(td).text()).get(),
    [...dates, String(nights)]);
}
assert.equal(destinations.size, 20);
assert.equal(itineraries.size, trips.length, 'Only distinct dates may repeat a destination');
assert.ok(itineraries.has('CGN/2027-02-25/2027-03-01'));
const lastDeparture = trips.map((_, row) => flights(row).attr('data-valid-through')).get().sort().at(-1);
assert.equal(flights('main').attr('data-deal-expires'), lastDeparture);
assert.equal(index('a[href="ryanair-fluege-ab-wien-jaenner-februar-2027.html"]').closest('article').attr('data-deal-expires'), lastDeparture);
assert.doesNotMatch(flights('main').text(), /€|\bEuro\b/i, 'No unconfirmed fare promises');
const privacyHtml = read('docs/privacy.html');
const privacy = load(privacyHtml);
assert.match(privacy('#addressBlock').text(), /Lotte-Hass-Weg 2\/23/);
assert.equal(privacy('strong').filter((_, el) => privacy(el).text() === 'Lili Dóra Ataalla (FreeFinder)').length, 2);
assert.equal(privacy('#imprintLink').attr('href'), './impressum.html');
assert.equal(privacy('#deletionLink').attr('href'), './data-deletion.html');
assert.match(privacy('#retentionList').text(), /14 Tage nach Einreichung/);
assert.match(privacy('#retentionList').text(), /35 Tagen/);
assert.match(privacy('#retentionList').text(), /180 Tage nach dem letzten Speichern/);
assert.match(privacy('#communityDraftAccess').text(), /nicht als öffentliche Entwurfsliste/);
assert.match(privacy('#transfersList').text(), /ausschließlich in den USA/);
assert.match(privacy('#transfersSafeguards').text(), /EU-Standardvertragsklauseln/);
assert.equal(privacy('#complaintBody a').attr('href'), 'https://dsb.gv.at/eingabe-an-die-dsb/beschwerde');
assert.match(privacyHtml, /Internal community submissions and their review drafts expire 14 days after submission/);
assert.match(privacyHtml, /No public draft list is provided/);
assert.doesNotMatch(privacyHtml, /Stefan Ataalla|auch ohne Anmeldung abrufbar|accessible without signing in/);
const privacyCopyScript = privacy('script').toArray().map(node => privacy(node).text()).find(code => code.includes('const I18N'));
const privacyNodes = new Map();
vm.runInNewContext(privacyCopyScript, {
  document: {
    documentElement: {},
    getElementById(id) {
      if (!privacy(`#${id}`).length) return null;
      if (!privacyNodes.has(id)) privacyNodes.set(id, { classList: { toggle() {} } });
      return privacyNodes.get(id);
    },
  },
  navigator: { language: 'en-GB' },
  localStorage: { getItem() { return null; }, setItem() {} },
});
assert.match(privacyNodes.get('retentionList').innerHTML, /14 days after submission/);
assert.match(privacyNodes.get('transfersList').innerHTML, /exclusively in the United States/);
assert.equal(privacyNodes.get('deletionLink').innerHTML, 'Data deletion information');
assert.match(privacy('#pushWelcome').text(), /beiden Kanälen zustimmen oder ablehnen/);
assert.match(privacy('#pushWelcome').text(), /Einzelne Arten.*Einstellungen und Mein Konto wählen/);
assert.match(privacy('#pushWelcome').text(), /Systemfreigabe allein aktiviert keine E-Mails/);
assert.match(privacy('#pushWelcome').text(), /Bestehende E-Mail-Auswahlen und Abmeldungen werden nicht überschrieben/);
assert.match(privacyHtml, /Existing email choices and opt-outs are not overwritten/);
assert.match(privacy('#accountEmails').text(), /standardmäßig AUS/);
assert.match(privacy('#accountEmails').text(), /für ausdrücklich aktivierte Kategorien freigeschaltet/);
assert.match(privacy('#accountEmails').text(), /ändern keine Push-Zustimmung/);
assert.match(privacy('#emailProvider').text(), /Abmeldelink ohne Anmeldepflicht/);
assert.match(privacyHtml, /Delivery is enabled for categories you explicitly opt into/);
assert.match(privacyHtml, /OFF by default/);
assert.doesNotMatch(privacyHtml, /Der Versand dieser optionalen E-Mails ist derzeit nicht freigeschaltet/);
assert.doesNotMatch(privacyHtml, /Delivery of these optional emails is currently disabled/);
assert.equal(index('#blogSearch').length, 1);
assert.equal(index('#blogTopic').length, 1);
assert.equal(index('#blogArchive').length, 1);
assert.equal(index('.post-card img[loading="eager"]').length, 1);
// Only label articles that actually ended. A fully current blog has no archive quota.
const archivedCards = index('.post-card[data-archive="true"] h2 a').map((_, a) => index(a).attr('href')).get();
const archivedArticles = fs.readdirSync(path.join(root, 'docs/blog'))
  .filter(name => name.endsWith('.html') && load(read('docs/blog/' + name))('body.deal-is-expired').length)
  .filter(name => !/\bnoindex\b/i.test(load(read('docs/blog/' + name))('meta[name=robots]').attr('content') || ''));
assert.deepEqual(archivedCards.sort(), archivedArticles.sort(), 'Archive cards and articles must agree');
for (const card of index('.post-card').toArray()) assert.equal(index(card).find('h2 a').length, 1);
for (const card of index('.post-card').toArray()) {
  const slug = index(card).find('h2 a').attr('href').split('/').pop().replace(/\.html$/, '');
  const article = load(read(`docs/blog/${slug}.html`));
  const image = index(card).find('img');
  assert.doesNotMatch(image.attr('src'), /current-ios|og-preview|og-home/);
  assert.equal(`https://freefinder.at${image.attr('src')}`, article('meta[property="og:image"]').attr('content'), `${slug}: listing and shared preview agree`);
  const visual = blogVisual(slug);
  if (!visual) continue;
  assert.equal(image.attr('src'), visual.src, `${slug}: explicit subject cover`);
  assert.equal(article('meta[name="twitter:image"]').attr('content'), `https://freefinder.at${visual.src}`);
  assert.equal(article('meta[property="og:image:width"]').attr('content'), '1200');
  for (const node of article('.article-image, .article-cover img').toArray()) {
    assert.equal(article(node).attr('src'), visual.src, `${slug}: visible article cover`);
    assert.equal(article(node).attr('alt'), visual.alt);
    const sources = article(node).parent('picture').find('source');
    assert.equal(sources.attr('srcset'), `${visual.thumbnail} 480w, ${visual.webp} 1200w`, `${slug}: responsive photos without stale AVIF sources`);
    assert.ok(sources.attr('sizes'), `${slug}: responsive selection includes high-density displays`);
  }
  assert.doesNotMatch(article('script[type="application/ld+json"]').text(), /current-ios|og-preview|og-home/, `${slug}: schema has no unrelated screenshot`);
}
for (const slug of Object.keys(covers)) {
  const visual = blogVisual(slug);
  const jpeg = fs.readFileSync(path.join(root, 'docs', visual.src));
  assert.equal(jpeg.readUInt16BE(0), 0xffd8);
  assert.match(visual.src, /^\/assets\/blog\/photos\/[a-z-]+\.jpg$/);
  assert.match(visual.alt, photoRecipes[articlePhotos[slug]]?.licensed ? /^Archivfoto: / : /^Symbolfoto: /);
  assert.ok(jpeg.length < 160000, `${slug}: compact photographic cover`);
  const webp = fs.readFileSync(path.join(root, 'docs', visual.webp));
  assert.equal(webp.toString('ascii', 8, 12), 'WEBP');
  assert.ok(webp.length < 160000, `${slug}: compact full-width WebP`);
  const thumbnail = fs.readFileSync(path.join(root, 'docs', visual.thumbnail));
  assert.equal(thumbnail.toString('ascii', 8, 12), 'WEBP');
  assert.ok(thumbnail.length < 35000);
}
assert.deepEqual(Object.keys(articlePhotos).sort(), Object.keys(covers).sort(), 'Every existing editorial subject has an explicit photo assignment');
assert.equal(articlePhotos['pizza-rando-3-doener-zum-preis-von-2-wien'], 'kebab');
assert.equal(articlePhotos['nordsee-wrap-1plus1-wien'], 'tuna-wrap');
assert.equal(articlePhotos['loving-hut-dog-1plus1-wien'], 'vegan-hotdog');
assert.equal(articlePhotos['bipa-therme-wien-wohlfuehlpaket'], 'thermal');
const photoSources = JSON.parse(read('docs/assets/blog/photos/sources.json')).photos;
for (const subject of Object.values(articlePhotos)) {
  assert.ok(Object.hasOwn(photoRecipes, subject));
  assert.ok(photoSources[subject].inputWidth >= 600 && photoSources[subject].inputHeight >= 400, `${subject}: no tiny app tile enlarged into a blog cover`);
}
assert.equal(blogVisual('new-old-cover', '/assets/blog/covers/new-old-cover.jpg').src, blogVisual('wien-guides').src);
// New articles can keep genuine subject photos, but cannot resurrect shared mockups.
assert.equal(blogVisual('new-cafe', '/assets/blog/new-cafe.jpg'), null);
assert.equal(blogVisual('new-cafe', '/assets/current-ios/deals-home.jpg').src, blogVisual('wien-guides').src);
const fallbackFixture = '<html><head><meta property="og:image" content="https://freefinder.at/og-preview-stores.png"></head><body><main><picture><source type="image/avif" srcset="/og-preview-stores-600.avif"><img class="article-image" src="/og-preview-stores.png" alt="old"></picture></main></body></html>';
const fallback = polishHtml(fallbackFixture, 'blog/new-cafe.html', now);
assert.doesNotMatch(fallback, /og-preview|og-home|current-ios/);
assert.equal(polishHtml(fallback, 'blog/new-cafe.html', now), fallback);
const datedTitle = 'IKEA: Kindermenü gratis zum Hauptgericht ab 4,99 Euro';
const archiveFixture = `<html><head><title>${datedTitle} | FreeFinder</title><meta name="description" content="Aktionsbedingungen"><meta property="og:image" content="https://freefinder.at/assets/blog/photos/city.jpg"></head><body><main data-deal-expires="2026-10-06T23:59:59+02:00"><div data-deal-status-banner hidden>Aktion beendet.</div></main></body></html>`;
const archivedHtml = polishHtml(archiveFixture, 'blog/archive-title-fixture.html', now);
const archived = load(archivedHtml);
assert.equal(archived('title').text(), `${datedTitle} (Archiv) | FreeFinder`);
assert.match(archived('meta[name="description"]').attr('content'), /4,99 Euro: Aktion beendet/);
assert.equal(archived('[data-deal-status-banner][hidden]').length, 0);
assert.equal(polishHtml(archivedHtml, 'blog/archive-title-fixture.html', now), archivedHtml);
const longArchiveTitle = 'Haikky Wien: gratis essen für die ersten 50 am 1. November';
const longArchive = load(polishHtml(archiveFixture.replace(datedTitle, longArchiveTitle), 'blog/archive-title-fixture.html', now));
assert.equal(longArchive('title').text(), `${longArchiveTitle} (Archiv)`);
assert.equal(longArchive('meta[property="og:title"]').attr('content'), longArchive('title').text());
assert.equal(longArchive('meta[name="twitter:title"]').attr('content'), longArchive('title').text());
assert.match(read('docs/blog/blog.css'), /prefers-reduced-motion/);
assert.doesNotMatch(read('docs/blog/blog.css'), /a:not\(\.nav-download\)\s*\{\s*display:\s*none/);
const manifest = JSON.parse(read('docs/manifest.json'));
for (const icon of manifest.icons) {
  assert.equal(icon.type, 'image/png');
  const bytes = fs.readFileSync(path.join(root, 'docs', icon.src));
  assert.equal(bytes.subarray(1, 4).toString(), 'PNG');
  assert.equal(`${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`, icon.sizes);
}
const touch = fs.readFileSync(path.join(root, 'docs/apple-touch-icon.png'));
assert.equal(touch.readUInt32BE(16), 180);
assert.equal(touch.readUInt32BE(20), 180);
const ico = fs.readFileSync(path.join(root, 'docs/favicon.ico'));
assert.equal(ico.readUInt16LE(2), 1);
assert.equal(ico.readUInt16LE(4), 3);
for (let i = 0; i < 3; i++) {
  const offset = ico.readUInt32LE(6 + 16 * i + 12);
  assert.equal(ico.subarray(offset + 1, offset + 4).toString(), 'PNG');
}
const iconFixture = '<!doctype html><html><head><meta name="robots" content="noindex"><link rel="shortcut icon" href="old.svg"><link rel="apple-touch-icon" href="old.svg"></head><body><script>keepOriginal()</script><p>Unchanged</p></body></html>';
const normalizedIcons = polishSiteIcons(iconFixture);
assert.equal(normalizedIcons.slice(normalizedIcons.indexOf('<body>')), iconFixture.slice(iconFixture.indexOf('<body>')));
assert.equal(polishSiteIcons(normalizedIcons), normalizedIcons);
assert.doesNotMatch(normalizedIcons, /old\.svg/);
const invitationSource = read('docs/invite.html');
const invitationPage = load(invitationSource);
const appDownloadPage = load(read('docs/app/index.html'));
assert.equal(invitationPage('meta[property="og:url"]').length, 0, 'Keep invitation-link parameters intact');
for (const selector of [
  'meta[property="og:image"]', 'meta[property="og:image:secure_url"]', 'meta[property="og:image:type"]',
  'meta[property="og:image:width"]', 'meta[property="og:image:height"]', 'meta[property="og:image:alt"]',
  'meta[name="twitter:image"]', 'meta[name="twitter:image:alt"]',
]) {
  assert.equal(invitationPage(selector).length, 1, `Invitation preview: ${selector}`);
  assert.equal(invitationPage(selector).attr('content'), appDownloadPage(selector).attr('content'), `Invitation and download preview: ${selector}`);
}
assert.equal(polishSharingMetadata(invitationSource), invitationSource);
assert.equal(polishSharingMetadata(iconFixture), iconFixture, 'Do not add share previews to private tools');
const shortcuts = manifest.shortcuts;
assert.deepEqual(shortcuts.map(item => item.url), ['/angebote-wien-heute.html', '/blog/', '/#pro']);
assert.equal(manifest.screenshots[0].src, 'og-home-20261007.jpg');
assert.equal(manifest.screenshots[0].type, 'image/jpeg');
const socialPreview = fs.readFileSync(path.join(root, 'docs', manifest.screenshots[0].src));
assert.equal(socialPreview.readUInt16BE(0), 0xffd8, 'Manifest preview must contain actual JPEG bytes');
const home = load(read('docs/index.html'));
assert.equal(home('#dealList a[href]').length, 3);
assert.doesNotMatch(home('#dealList').text(), /Cafe Central|Pizza Pronto|Iced Matcha Latte/);
assert.match(home('#dealList').text(), /Café Hummel/);
assert.match(home('#dealList').text(), /vollzahlender Begleitung/);
assert.equal(home('.hero-showcase img[src^="assets/klar-urban-20261030/"]').length, 3);
assert.equal(home('.app-gallery img[src^="assets/klar-urban-20261030/"]').length, 6);
assert.match(home('#heroPreviewNote').text(), /Designvorschau mit Beispieldaten/);
assert.equal(home('img[src*="native-preview-20260923"]').length, 0);
assert.equal(home('meta[property="og:image"]').attr('content'), 'https://freefinder.at/og-home-20261007.jpg');
assert.equal(home('meta[property="og:image:secure_url"]').attr('content'), home('meta[property="og:image"]').attr('content'));
assert.equal(home('meta[property="og:image:type"]').attr('content'), 'image/jpeg');

// Exercise consent without real trackers, including a browser that blocks storage.
for (const blocked of [false, true]) {
  const loads = [];
  const storage = new Map();
  const parent = { insertBefore: script => loads.push(script.src) };
  const document = {
    readyState: 'loading', cookie: '_ga=test; _clck=test',
    head: { appendChild: script => loads.push(script.src) },
    addEventListener() {}, getElementById: () => null,
    createElement: () => ({}), getElementsByTagName: () => [{ parentNode: parent }],
  };
  const window = {
    location: { hostname: 'freefinder.at', pathname: '/blog/' },
    FreeFinderTrackingConfig: { gtmId: 'GTM-TEST123', clarityId: 'test123' },
    localStorage: {
      getItem(key) { if (blocked) throw new Error('Blocked'); return storage.get(key); },
      setItem(key, value) { if (blocked) throw new Error('Blocked'); storage.set(key, value); },
    },
  };
  const code = read('docs/consent.js').replace(/\}\)\(\);\s*$/, 'window.testConsent = { applyConsent, readConsent, trackEvent };})();');
  vm.runInNewContext(code, { window, document, URL });
  window.testConsent.trackEvent('before_consent');
  assert.equal(loads.length, 0);
  assert.equal(window.dataLayer.filter(item => item[0] === 'event').length, 0);
  window.testConsent.applyConsent('granted');
  assert.equal(window.testConsent.readConsent(), 'granted');
  window.testConsent.trackEvent('after_consent');
  assert.equal(loads.length, 2);
  assert.equal(window.dataLayer.filter(item => item[0] === 'event').length, 1);
  window.testConsent.applyConsent('denied');
  window.testConsent.trackEvent('after_revoke');
  assert.equal(window.dataLayer.filter(item => item[0] === 'event').length, 1);
  assert.equal(window.testConsent.readConsent(), 'denied');
  window.testConsent.applyConsent('granted');
  assert.equal(loads.length, 2, 'Do not inject trackers twice');
}

const handlers = {};
const cached = new Map();
const cacheWrites = [];
const precached = [];
const notifications = [];
let networkResponse = new Response('fresh');
let offline = false;
let quotaFull = false;
const key = request => typeof request === 'string' ? request : request.url;
const cache = {
  async addAll(urls) { precached.push(...urls); },
  async match(request) { return cached.get(key(request)); },
  async put(request, response) { if (quotaFull) throw new Error('Full'); cacheWrites.push(key(request)); cached.set(key(request), response); },
};
vm.runInNewContext(read('docs/sw.js'), {
  self: { location: { origin: 'https://freefinder.at' }, registration: { scope: 'https://freefinder.at/', showNotification: async (title, options) => notifications.push({ title, options }) }, skipWaiting() {}, addEventListener: (name, fn) => handlers[name] = fn },
  caches: { open: async () => cache }, URL, Response,
  fetch: async () => { if (offline) throw new Error('Offline'); return networkResponse; },
});
let lifecycle;
handlers.install({ waitUntil: promise => lifecycle = promise });
await lifecycle;
for (const file of ['favicon.ico', 'favicon-96x96.png', 'apple-touch-icon.png', ...manifest.icons.map(icon => icon.src)]) {
  assert.ok(precached.includes(`./${file}`), `${file}: available after installation without a network`);
}
handlers.push({ data: { json: () => ({ title: 'Fixture only' }) }, waitUntil: promise => lifecycle = promise });
await lifecycle;
assert.equal(notifications[0].options.icon, './icon-192.png');
handlers.push({ data: { json: () => ({ title: 'Custom fixture', icon: '/custom.png', badge: '/badge.png' }) }, waitUntil: promise => lifecycle = promise });
await lifecycle;
assert.equal(notifications[1].options.icon, '/custom.png');
assert.equal(notifications[1].options.badge, '/badge.png');
async function request(pathname, fields = {}) {
  let response;
  const request = { url: `https://freefinder.at${pathname}`, method: 'GET', mode: 'navigate', ...fields };
  handlers.fetch({ request, respondWith: promise => response = promise });
  return response ? await response : null;
}
assert.equal(await request('/api/merchant/campaigns', { method: 'POST' }), null);
assert.equal(await request('/?session_id=secret'), null);
assert.equal(await request('/checkout-config.json'), null);
assert.equal(await request('/admin.html'), null);
assert.equal(await request('/', { url: 'https://analytics.google.com/test' }), null);
cached.set('https://freefinder.at/blog/blog.css', new Response('stale'));
assert.equal(await (await request('/blog/blog.css?v=8', { mode: 'cors' })).text(), 'fresh');
assert.ok(cacheWrites.includes('https://freefinder.at/blog/blog.css'));
networkResponse = new Response('missing', { status: 404 });
const writes = cacheWrites.length;
assert.equal((await request('/missing.html')).status, 404);
assert.equal(cacheWrites.length, writes, 'Do not cache errors');
networkResponse = new Response('fresh even with full cache');
quotaFull = true;
assert.equal(await (await request('/')).text(), 'fresh even with full cache');
quotaFull = false;
offline = true;
cached.set('https://freefinder.at/offline.html', new Response('offline page'));
assert.equal(await (await request('/unvisited.html')).text(), 'offline page');
assert.equal((await request('/unknown.json', { mode: 'cors' })).status, 503);
assert.equal(await (await request('/blog/blog.css?v=8', { mode: 'cors' })).text(), 'fresh');

console.log(`Website quality checks passed: ${pages} public pages, archive/search markup, shortcuts, blocked-storage consent, tracker revocation and 11 cache scenarios.`);

const districts = index('.district-directory nav a');
assert.equal(districts.length, 23);
assert.deepEqual(districts.map((_, a) => Number(index(a).find('span').text())).get(),
  Array.from({ length: 23 }, (_, i) => 1010 + i * 10));
assert.equal(districts.eq(17).attr('href'), 'guenstig-essen-wien.html#1180');
const linkedArticles = new Set();
for (const el of index('.post-card').toArray()) {
  const card = index(el);
  const file = card.find('h2 a').attr('href');
  assert.ok(!linkedArticles.has(file), 'Duplicate card for ' + file);
  linkedArticles.add(file);
  const page = load(read('docs/blog/'+file));
  assert.equal(card.attr('data-deal-expires') || '', page('main').attr('data-deal-expires') || '', file);
  const report = page('.article-tools a[href^="mailto:"]');
  assert.equal(report.length,1,file);
  assert.ok(new URL(report.attr('href')).searchParams.get('body').startsWith('https://freefinder.at/blog/'+file+'\n'));
  assert.equal(new Set(page('.discovery-guide').map((_, a) => page(a).attr('href')).get()).size, 3, file);
}
const calculator = load(read('docs/blog/foodora-60-prozent-rabatt-genuss-wien.html'));
const inputs = calculator('[data-cart-comparison] input').toArray().map(node => ({value:calculator(node).attr('value')}));
const result = {};
let update;
const box = { querySelectorAll:() => inputs, querySelector:() => result, addEventListener:(_, callback) => update = callback };
vm.runInNewContext(read('docs/blog/gutschein-rechner.js'), { document:{ querySelector:() => box } });
assert.equal(box.hidden, false);
assert.match(result.textContent, /15,50.*7,50.*sparst.*8,00/);
inputs[1].value = '1,99';
update();
assert.match(result.textContent, /fehlen.*0,01/);
inputs[1].value = '15.00';
update();
assert.match(result.textContent, /zahlst.*5,00.*mehr/);
inputs[1].value = '-5';
update();
assert.match(result.textContent, /positiven Betrag/);
console.log('Article contacts, district destinations, status consistency and voucher calculator passed.');
