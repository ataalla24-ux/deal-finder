import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { load } from 'cheerio';
import { blogVisual, visualPicture, polishBlogVisuals, polishBlogCardVisuals, polishVisualDiscovery } from './blog-visuals.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const compact = value => String(value).replace(/\s+/g, ' ').trim();
const escape = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const siteIcons = [
  { rel: 'icon', href: '/favicon.ico', sizes: '16x16 32x32 48x48', type: 'image/x-icon' },
  { rel: 'icon', href: '/favicon-96x96.png', sizes: '96x96', type: 'image/png' },
  { rel: 'apple-touch-icon', href: '/apple-touch-icon.png', sizes: '180x180' },
];
const isSiteIcon = rel => String(rel || '').split(/\s+/).some(value => ['icon', 'apple-touch-icon', 'apple-touch-icon-precomposed'].includes(value.toLowerCase()));

export function polishSiteIcons(source) {
  return source.replace(/<head\b[^>]*>[\s\S]*?<\/head>/i, head => {
    const $ = load(head);
    const current = $('link').toArray().filter(node => isSiteIcon($(node).attr('rel')));
    if (current.length === siteIcons.length && siteIcons.every((icon, index) =>
      Object.entries(icon).every(([key, value]) => $(current[index]).attr(key) === value))) return head.replace(/^[ \t]+$/gm, '');
    const markup = siteIcons.map(icon => `<link ${Object.entries(icon).map(([key, value]) => `${key}="${value}"`).join(' ')}>`).join('\n  ');
    let inserted = false;
    const result = head.replace(/<link\b[^>]*>/gi, tag => {
      if (!isSiteIcon(load(tag)('link').attr('rel'))) return tag;
      if (inserted) return '';
      inserted = true;
      return markup;
    });
    return (inserted ? result : result.replace(/<\/head>/i, `  ${markup}\n</head>`)).replace(/^[ \t]+$/gm, '');
  });
}

export function polishSharingMetadata(source) {
  const $ = load(source);
  const image = $('meta[property="og:image"]').attr('content');
  if (!image) return source;
  const title = $('meta[property="og:title"]').attr('content') || $('title').text();
  const description = $('meta[property="og:description"]').attr('content') || $('meta[name="description"]').attr('content');
  const defaults = {
    'og:site_name': 'FreeFinder',
    'og:locale': 'de_AT',
    'og:image:secure_url': image.startsWith('https://') ? image : undefined,
    'twitter:card': 'summary_large_image',
    'twitter:title': title,
    'twitter:description': description,
    'twitter:image': image,
    'twitter:image:alt': $('meta[property="og:image:alt"]').attr('content'),
    'apple-mobile-web-app-title': 'FreeFinder',
  };
  if (image === 'https://freefinder.at/og-home-20261007.jpg') {
    Object.assign(defaults, {
      'og:image:type': 'image/jpeg', 'og:image:width': '1200', 'og:image:height': '630',
      'og:image:alt': 'FreeFinder: Gratis-Angebote und Rabatte in Wien',
    });
    defaults['twitter:image:alt'] ||= defaults['og:image:alt'];
  }
  const additions = Object.entries(defaults).flatMap(([key, value]) => {
    const attribute = key.startsWith('og:') ? 'property' : 'name';
    return value && !$(`meta[${attribute}="${key}"]`).length
      ? [`  <meta ${attribute}="${key}" content="${escape(value)}">`] : [];
  });
  // Retain page-specific artwork, campaign copy and parameter-sensitive invitation URLs.
  return additions.length ? source.replace(/<\/head>/i, additions.join('\n') + '\n</head>') : source;
}

// A closed offer should lead to a useful alternative, not to another dated campaign.
// Only reviewed groups are mapped. Unknown offers retain their original fallback.
const archiveGuides = [
  [/^haikky-/, 'floridsdorf-1210-wien-angebote', 'Essen und Ausflüge in Floridsdorf'],
  [/^(?:dahab-|duru-|flamm-|gratis-gemuese-kebab-|kebab-|pizza-rando-|tadima-|rhulo-)/, 'guenstig-doener-wien', 'Dönerpreise in Wien vergleichen'],
  [/^(?:aida-|nuje-|der-mann-|stroeck-|tuchlauben-|xxxl-grill-)/, 'guenstig-fruehstuecken-wien', 'Frühstückspreise in Wien vergleichen'],
  [/^(?:villa-vida-|mokka-)/, 'gratis-kaffee-wien', 'Wo es in Wien Gratiskaffee gibt'],
  [/^(?:lieferando-|seeteufel-|loving-hut-)/, 'app-gutscheine-wien', 'Lieferdienste und App-Gutscheine vergleichen'],
  [/^(?:x-mak-|filmsommer-|open-house-)/, 'gratis-museen-wien-erster-sonntag', 'Museen mit freiem Eintritt am ersten Sonntag'],
  [/^(?:adventmarkt-|dermann-|mdw-|weihnachtspostamt-|wiener-feuerwehrfest-|worship-)/, 'kostenlose-freizeitangebote-wien', 'Kostenlose Ausflüge und Kultur in Wien'],
  [/^(?:topf-deckel-|ikea-kindermenue-)/, 'gratis-essen-wien', 'Gratis essen in Wien und Voraussetzungen prüfen'],
  [/^(?:aura-|dancing-|hong-kong-|interpolburger-|only-noodle-|trattoria-|xxxlutz-|zushi-|mcdonalds-)/, 'guenstig-essen-wien', 'Günstige Mahlzeiten in Wien vergleichen'],
  [/^(?:about-you-|bipa-|bombshell-|brille24-|calvin-klein-|guess-|lugner-|magenta-|marc-o-polo-|paramount-|snipes-)/, 'gutscheine-wien', 'Gutscheine in Wien finden und einlösen'],
  [/^(?:flixbus-|ryanair-)/, 'rabatte-wien', 'Rabatte und Einlösebedingungen vergleichen'],
];

function archiveBanner(html, filename, date) {
  const slug = path.basename(filename, '.html');
  const match = archiveGuides.find(([pattern]) => pattern.test(slug));
  if (!match) return html;
  const [, guide, label] = match;
  const target = `<a href="${guide}.html">${escape(label)}</a>`;
  return html.replace(/(<div\b[^>]*\bdata-deal-status-banner[^>]*>)([\s\S]*?)<\/div>/, (_, start, body) => {
    // The code request deadline can differ from the deadline for redeeming it.
    if (slug === 'lieferando-plus-drei-wien') {
      return start + body.replace(/<a [^>]+>[^<]+<\/a>/, target) + '</div>';
    }
    return `${start}<strong>Aktion beendet am ${date}</strong>${target}</div>`;
  });
}


const expiryFormat = new Intl.DateTimeFormat('de-AT', {
  timeZone: 'Europe/Vienna', day: '2-digit', month: '2-digit', year: 'numeric',
});

function endLabel(expiry) {
  if (!Number.isFinite(Date.parse(expiry))) return '';
  const day = expiryFormat.format(new Date(expiry));
  return `<time class="offer-deadline" datetime="${escape(expiry)}">Zeitraum bis ${day}</time>`;
}

// A mixed guide can have expired and still valid entries side by side.
// Weekly visitor guides manage dated paragraphs in their own reviewed record.
function markEndedItems(html, now) {
  if (!html.includes('data-valid-through=') || html.includes('id="tipp-1"')) return html;
  const item = /(<(tr|p|li|div|section)\b[^>]* data-valid-through="([^"]+)"[^>]*>)(\s*<t[hd]\b[^>]*>)?/g;
  return html.replace(item, (whole, open, tag, expires, cell, offset) => {
    if (!(Date.parse(expires) < now) || (tag === 'tr' && !cell)) return whole;
    if (html.startsWith('<span class="ended-label">', offset + whole.length)) return whole;
    return whole + '<span class="ended-label">Beendet </span>';
  });
}

function articleInformation(html, $, filename) {
  if (!/^blog\/[a-z0-9-]+\.html$/.test(filename) || !$('.article-body').length) return html;
  const canonical = $('link[rel="canonical"]').attr('href');
  if (canonical !== 'https://freefinder.at/' + filename) return html;
  const contact = 'mailto:freefinder.at@gmail.com?subject=' + encodeURIComponent('Korrektur zu ' + $('h1').text())
    + '&amp;body=' + encodeURIComponent(canonical + '\n\nWas hat sich geändert?\n');
  const source = $('#quelle, #quellen').first().attr('id');
  const actions = [
    ...(source ? [`<a href="#${source}">Zur Quelle</a>`] : []),
    '<a href="/about.html#stand">Wie wir prüfen</a>',
    `<a href="${contact}">Fehler melden</a>`,
  ];
  const byline = `<span class="article-tools">${actions.join('')}</span>`;
  html = html.replace(/<span class="article-tools">[\s\S]*?<\/span>/g, '')
    .replace(/(<div class="article-byline">[\s\S]*?)<\/div>/, (_, author) => author + byline + '</div>');
  const expiry = $('main').attr('data-deal-expires');
  // The date is the outer window of a promotion, not a guarantee of availability.
  return html.replace(/(<div class="article-meta">[\s\S]*?)<\/div>/, (_, meta) =>
    meta.replace(/<time class="offer-deadline"[^>]*>[^<]*<\/time>/g, '') + endLabel(expiry) + '</div>');
}

// Keep hand-written HTML formatting; only replace the audited elements.
export function polishHtml(source, filename, now = Date.now()) {
  let html = polishSiteIcons(source);
  let $ = load(html);
  const publicPage = !/noindex/i.test($('meta[name="robots"]').attr('content') || '') || ['404.html', 'offline.html'].includes(filename);
  if (!publicPage) return polishSharingMetadata(html);
  html = html.replace(/https:\/\/freefinder\.at\/og-preview-stores\.png/g, 'https://freefinder.at/og-home-20261007.jpg');
  html = polishBlogVisuals(html, filename);
  if (filename === 'index.html') html = polishBlogCardVisuals(html, filename);
  if (filename === 'blog/index.html') {
    const cards = [...html.matchAll(/<article\b[^>]*class="[^\"]*\bpost-card\b[^\"]*"[\s\S]*?<\/article>/g)];
    const updated = cards.map(match => {
      const card = load(match[0]);
      const href = card('a[href]').first().attr('href');
      const visual = blogVisual((href || '').split('/').pop().replace(/\.html$/, ''), card('img').first().attr('src'));
      if (visual) {
        const image = card('img').first();
        (image.parent().is('picture') ? image.parent() : image).replaceWith(visualPicture(visual));
      }
      const expires = card('article').attr('data-deal-expires');
      const archived = card('article').attr('data-archive') === 'true' || Boolean(expires && Date.parse(expires) < now);
      card('.offer-deadline').remove();
      if (!archived && endLabel(expires) && !/bis \d/.test(card('.topic-label').text())) {
        card('.post-card-body h2').first().before(endLabel(expires));
      }
      const topics = [
        ['geburtstag', /geburtstag/], ['kaffee', /kaffee|heissgetraenk|winterheiss|starbucks/],
        ['freizeit', /kino|worship|feuerwehr|fitness|evo-|freizeit|filmsommer|open-house|geschichte/],
        ['shopping', /shopping|guess|moebelix|autodoc|produktproben/],
        ['essen', /essen|restaurant|food|pizza|kebab|doener|duru|burger|dahab|duck|ganesha|nordsee|hut|lugner|fruehstueck/],
      ];
      const assignedTopic = card('article').attr('data-topic');
      const allowedTopics = ['ratgeber', ...topics.map(([topic]) => topic)];
      card('article').attr('data-topic', allowedTopics.includes(assignedTopic) ? assignedTopic : topics.find(([, pattern]) => pattern.test(href || ''))?.[0] || 'ratgeber');
      card('article').attr('data-archive', String(archived));
      if (!card('h2 a').length && href) card('h2').html(`<a href="${escape(href)}">${escape(card('h2').text())}</a>`);
      if (archived) {
        card('article').addClass('is-expired');
        card('.topic-label').text('Aktion beendet · Archiv');
        card('.post-card-body > a').last().text('Im Archiv lesen');
      }
      card('img').attr('loading', 'lazy');
      const priorities = ['guenstig-essen-wien.html', 'geburtstag-gratis-wien.html', 'kinodonnerstag-wien-drei.html', 'gratis-wien-wochenende.html'];
      const priority = priorities.indexOf(href);
      return { html: card('article').toString(), archived, priority: priority < 0 ? priorities.length : priority };
    }).sort((a, b) => Number(a.archived) - Number(b.archived) || a.priority - b.priority);
    if (cards.length) {
      updated[0].html = updated[0].html.replace('loading="lazy"', 'loading="eager"');
      html = html.slice(0, cards[0].index) + updated.map(item => item.html).join('\n        ') + html.slice(cards.at(-1).index + cards.at(-1)[0].length);
    }
    if (!html.includes('id="blogFilters"')) html = html.replace('<div class="post-grid">', `<form class="blog-filters" id="blogFilters" role="search" aria-label="Blog durchsuchen" hidden>
        <label class="blog-search" for="blogSearch">Beiträge suchen<input id="blogSearch" type="search" placeholder="z. B. Geburtstag, Döner, 1080" autocomplete="off"></label>
        <label for="blogTopic">Thema<select id="blogTopic"><option value="">Alle Themen</option><option value="essen">Essen &amp; Restaurants</option><option value="kaffee">Kaffee &amp; Getränke</option><option value="geburtstag">Geburtstag</option><option value="freizeit">Freizeit &amp; Kino</option><option value="shopping">Shopping &amp; Online</option><option value="ratgeber">Gutscheine &amp; Ratgeber</option></select></label>
        <label class="blog-archive" for="blogArchive"><input id="blogArchive" type="checkbox">Archiv anzeigen</label>
        <p class="blog-results" id="blogResults" role="status" aria-live="polite" aria-atomic="true"></p>
      </form>
      <div class="post-grid">`);
  }
  html = html.replace(/consent\.js\?v=\d+/g, 'consent.js?v=8').replace(/consent\.css\?v=\d+/g, 'consent.css?v=7');
  if (!html.includes('consent.css')) html = html.replace('</head>', '  <link rel="stylesheet" href="/consent.css?v=7">\n</head>');
  const main = $('main').first();
  if (main.length && !$('.skip-link').length) {
    const target = main.attr('id') || 'main-content';
    html = html.replace(/<main\b([^>]*)>/, (_, attrs) => `<main${attrs}${main.attr('id') ? '' : ` id="${target}"`}${main.attr('tabindex') ? '' : ' tabindex="-1"'}>`);
    html = html.replace(/<body\b[^>]*>/, opening => `${opening}\n  <a class="skip-link" href="#${target}">Zum Inhalt</a>`);
  }
  html = html.replace(/<aside\b([^>]*)class="article-aside"([^>]*)>([\s\S]*?)<\/aside>/g, (whole, before, after, inner) => {
    if (inner.includes('article-contents')) return whole;
    return `<aside${before}class="article-aside"${after}><details class="article-contents"><summary>In diesem Guide</summary>${inner.replace(/<h2\b[^>]*>[\s\S]*?<\/h2>/, '')}</details></aside>`;
  });
  const expiry = main.attr('data-deal-expires');
  let archiveTitle;
  if (expiry && Number.isFinite(Date.parse(expiry)) && Date.parse(expiry) < now) {
    const base = compact($('title').text()).replace(/\s*\|\s*FreeFinder\s*$/, '').replace(/\s*\(Archiv\)$/, '');
    archiveTitle = `${base} (Archiv)`;
    const brandedTitle = `${archiveTitle} | FreeFinder`;
    const title = brandedTitle.length <= 75 ? brandedTitle : archiveTitle;
    const date = new Intl.DateTimeFormat('de-AT', { dateStyle: 'medium', timeZone: 'Europe/Vienna' }).format(new Date(expiry));
    const summary = main.attr('data-archive-summary');
    const fallback = `Aktion beendet am ${date}. Bedingungen im Archiv; aktuelle Wiener Deals in unserer Übersicht.`;
    const archiveDescription = summary ? `Aktion beendet am ${date}. ${summary}` : `${base}: ${fallback}`;
    const description = archiveDescription.length <= 160 ? archiveDescription : fallback;
    html = html.replace(/<title>[\s\S]*?<\/title>/, `<title>${escape(title)}</title>`);
    html = html.replace(/(<meta\s+(?:name|property)="(?:description|og:description|twitter:description)"\s+content=")[^"]*/g, `$1${escape(description)}`);
    html = html.replace(/(<meta\s+(?:name|property)="(?:og:title|twitter:title)"\s+content=")[^"]*/g, `$1${escape(archiveTitle)}`);
    html = html.replace(/<body\b([^>]*)>/, (whole, attrs) => {
      if (/deal-is-expired/.test(attrs)) return whole;
      return attrs.includes('class="') ? whole.replace('class="', 'class="deal-is-expired ') : `<body${attrs} class="deal-is-expired">`;
    });
    html = html.replace(/(<[^>]*data-deal-status-banner)\s+hidden/g, '$1');
    html = html.replace(/<p class="eyebrow">[\s\S]*?<\/p>/, '<p class="eyebrow">Aktion beendet · Archiv</p>');
    html = archiveBanner(html, filename, date);
  }
  $ = load(html);
  if (filename.startsWith('blog/')) {
    html = markEndedItems(articleInformation(html, $, filename), now)
      .replace(/(src="deal-status\.js)(?:\?[^"]*)?"/g, '$1?v=20261228"');
  }
  const visibleFaqs = [];
  $('.faq-item').each((_, node) => {
    visibleFaqs.push([compact($(node).find('summary').text()), compact($(node).find('p').text())]);
  });
  if (!visibleFaqs.length) $('h3').each((_, node) => {
    const heading = $(node).prevAll('h2').first();
    if (/faq|fragen/i.test(heading.attr('id') || '') || /FAQ|Häufige Fragen/i.test(heading.text())) {
      const answer = compact($(node).nextUntil('h2, h3').filter('p').text());
      if (answer) visibleFaqs.push([compact($(node).text()), answer]);
    }
  });
  html = html.replace(/(<script\b[^>]*type="application\/ld\+json"[^>]*>)([\s\S]*?)(<\/script>)/g, (whole, start, text, end) => {
    const data = JSON.parse(text);
    const original = JSON.stringify(data);
    const graph = data['@graph'] || [data];
    for (const item of graph) {
      if (filename === 'index.html' && item['@type'] === 'MobileApplication') item.image = 'https://freefinder.at/og-home-20261007.jpg';
      if (item['@type'] === 'FAQPage') item.mainEntity = visibleFaqs.map(([question, answer]) => ({ '@type': 'Question', name: question, acceptedAnswer: { '@type': 'Answer', text: answer } }));
      if (item['@type'] === 'Article' && expiry && Date.parse(expiry) < now) {
        item.headline = $('title').text().replace(' | FreeFinder', '');
        item.description = $('meta[name="description"]').attr('content');
      }
    }
    if (data['@graph']) data['@graph'] = graph.filter(item => item['@type'] !== 'FAQPage' || item.mainEntity.length);
    else if (data['@type'] === 'FAQPage' && !data.mainEntity.length) return '';
    return JSON.stringify(data) === original ? whole : `${start}${JSON.stringify(data).replace(/</g, '\\u003c')}${end}`;
  });
  if (!/noindex/i.test($('meta[name="robots"]').attr('content') || '')) {
    const metadata = {
      'og:title': archiveTitle ?? $('title').text(), 'og:description': $('meta[name="description"]').attr('content'),
      'og:url': $('link[rel="canonical"]').attr('href'), 'og:image': 'https://freefinder.at/og-home-20261007.jpg', 'og:type': 'website',
    };
    const additions = Object.entries(metadata).filter(([name, value]) => value && !$(`meta[property="${name}"]`).length).map(([name, value]) => `  <meta property="${name}" content="${escape(value)}">`);
    if (additions.length) html = html.replace('</head>', additions.join('\n') + '\n</head>');
  }
  return polishVisualDiscovery(polishSharingMetadata(html).replace(/^[ \t]+$/gm, ''), filename);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const docs = path.join(root, 'docs');
  let changed = 0;
  for (const file of fs.readdirSync(docs, { recursive: true }).filter(file => file.endsWith('.html'))) {
    const location = path.join(docs, file);
    const source = fs.readFileSync(location, 'utf8');
    const result = process.argv.includes('--visuals-only') ? polishBlogCardVisuals(polishBlogVisuals(source, file), file)
      : process.argv.includes('--icons-only') ? polishSiteIcons(source)
      : process.argv.includes('--sharing-only') ? polishSharingMetadata(source) : polishHtml(source, file);
    if (result === source) continue;
    changed++;
    if (!process.argv.includes('--check')) fs.writeFileSync(location, result);
  }
  console.log(`${changed} page(s) ${process.argv.includes('--check') ? 'need normalization' : 'normalized'}.`);
  if (changed && process.argv.includes('--check')) process.exitCode = 1;
}
