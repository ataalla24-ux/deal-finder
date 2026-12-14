// Offline only. Input is a single authorised capture of the public, rendered
// offer lists. Output contains discovery links, never eligibility or deal copy.
// node scripts/import-westfield-web.mjs --observed-at 2026-12-14T13:00:00Z scs.html dz.html
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { load } from 'cheerio';
import { offerKey, offerLinks } from '../scraper/centre-offers.js';

const origin = 'https://www.westfield.com';
const maxBytes = 4_000_000;
const maxFiles = 16;
const clean = value => String(value || '').replace(/\s+/g,' ').trim();
const absolute = href => href?.startsWith('/') ? origin + href : href;
const requireValid = condition => { if (!condition) throw Error('Invalid public Westfield export'); };

function parseExport(html) {
  const $ = load(html);
  $('script,style,noscript,template,svg,iframe,[hidden],[inert],[aria-hidden="true"]').remove();
  $('main [style]').filter((_,el) => /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test($(el).attr('style'))).remove();
  const canonical = $('head link[rel~="canonical" i]');
  const url = canonical.attr('href');
  const centre = /^https:\/\/www\.westfield\.com\/de\/austria\/(scs|donauzentrum)\/angebote$/.exec(url)?.[1];
  requireValid(centre && canonical.length === 1 && !$('base[href]').length && $('main').length === 1);
  const main = $('main');
  const heading = main.find('h1');
  let intact = heading.length === 1 && clean(heading.text()) === 'Aktuelle Angebote';

  // Additional files only prove continuity with explicit page numbers and a
  // next link. A canonical alone cannot distinguish a filtered browser view.
  function pageNumber(href) {
    if (href === url) return 1;
    const value = href?.startsWith(url + '?page=') ? href.slice(url.length + 6) : '';
    return /^[1-9]\d?$/.test(value) ? Number(value) : null;
  }
  const sources = $('head meta[property="og:url"]').map((_, el) => $(el).attr('content') || '').get();
  const saved = html.match(/<!--\s*saved from url=\(\d+\)(\S+)\s*-->/i);
  if (saved) sources.push(saved[1]);
  const page = sources.length ? pageNumber(sources[0]) : null;
  if (!page || sources.some(source => pageNumber(source) !== page)) intact = false;

  if (main.find('input[checked], option[selected], [aria-pressed="true"], [aria-selected="true"], [aria-checked="true"], ' +
    '[data-filter-active="true"], [class*="activeFilter" i], input[type="search"][value]:not([value=""]), [aria-busy="true"]').length) intact = false;
  const next = new Set();
  for (const el of $('[rel~="next" i], main a, main button, main [role="button"]').toArray()) {
    const item = $(el);
    const raw = item.attr('href');
    const href = raw?.startsWith('?') ? url + raw : absolute(raw);
    const number = pageNumber(href);
    if (item.is('[rel~="next" i]') || (number && number > page)) next.add(number);
    else if ((!number && /[?&](?:page|offset|cursor)=/i.test(raw)) || item.is('[class*="loadMoreButton" i]')
      || /^(?:(?:mehr|weitere)(?: angebote)?(?: anzeigen| laden)?|nächste(?: seite)?|weiter|load more|show more|next)(?:\s*[\d()[\]\/+., -]+)?$/i
      .test(clean(item.attr('aria-label') || item.text()))) intact = false;
  }
  if (next.size && (next.size !== 1 || !next.has(page + 1))) intact = false;
  const counts = new Set();
  for (const el of main.find('[class*="numberOfItems"],p,h2,span,div').toArray()) {
    const item = $(el);
    if (item.children().length && !item.is('[class*="numberOfItems"]')) continue;
    const match = /^(0|[1-9]\d{0,4})\s+Angebote?$/i.exec(clean(item.text()));
    if (match && !item.closest('article, a, nav, header, footer, [role=navigation]').length) counts.add(Number(match[1]));
  }
  const links = [];
  for (const el of main.find('a[href]').toArray()) {
    if ($(el).closest('nav, header, footer, [role=navigation]').length) continue;
    const href = absolute($(el).attr('href'));
    if (offerKey(href).startsWith(centre + '-')) links.push(href);
    else if (/\/offers\//i.test(href)) intact = false;
  }
  return { centre, page, more: next.size > 0, intact, counts, links: offerLinks(links) };
}

export function importWestfieldWeb(observedAt, files, now = new Date()) {
  requireValid(typeof observedAt === 'string' && Date.parse(observedAt) <= +now && files.length && files.length <= maxFiles);
  const iso = new Date(observedAt).toISOString();
  requireValid(observedAt === iso || observedAt === iso.replace('.000Z','Z'));
  const groups = new Map(), centres = {};
  let remaining = 4 * maxBytes;
  for (const file of files) {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const stat = fs.fstatSync(fd);
      requireValid(stat.isFile() && stat.size > 0 && stat.size <= maxBytes && stat.size <= remaining);
      remaining -= stat.size;
      const bytes = Buffer.alloc(stat.size);
      requireValid(fs.readSync(fd, bytes) === stat.size && fs.fstatSync(fd).size === stat.size);
      const doc = parseExport(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      if (!groups.has(doc.centre)) groups.set(doc.centre, []);
      groups.get(doc.centre).push(doc);
    } finally { fs.closeSync(fd); }
  }
  for (const [centre, pages] of groups) {
    const counts = new Set(pages.flatMap(doc => [...doc.counts]));
    const total = counts.size === 1 && [...counts][0] <= 240 ? [...counts][0] : null;
    const links = offerLinks(pages.flatMap(doc => doc.links));
    requireValid(links.length <= 240);
    const complete = total > 0 && total === links.length && pages.sort((a,b) => a.page - b.page).every((doc,i) =>
      doc.intact && doc.page === i + 1 && doc.more === (i < pages.length - 1) && doc.counts.size === 1);
    centres[centre] = { web: { observedAt: iso, total, links, complete } };
  }
  return { version: 1, centres };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [option, observedAt, ...files] = process.argv.slice(2);
    requireValid(option === '--observed-at');
    process.stdout.write(JSON.stringify(importWestfieldWeb(observedAt, files)) + '\n');
  } catch {
    console.error('Invalid input. Run node scripts/import-westfield-web.mjs --observed-at <UTC ISO time> <HTML file> [...]');
    process.exitCode = 1;
  }
}
