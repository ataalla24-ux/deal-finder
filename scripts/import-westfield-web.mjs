// Offline only. Input is a single authorised capture of the public, rendered
// offer lists or an individual offer for a local evidence comparison.
// node scripts/import-westfield-web.mjs --observed-at 2026-12-14T13:00:00Z scs.html dz.html
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { load } from 'cheerio';
import { offerKey, offerLinks, verifyCentreOffer } from '../scraper/centre-offers.js';

const origin = 'https://www.westfield.com';
const maxBytes = 4_000_000;
const maxFiles = 16;
const clean = value => String(value || '').replace(/\s+/g,' ').trim();
const absolute = href => href?.startsWith('/') ? origin + href : href;
const requireValid = condition => { if (!condition) throw Error('Invalid public Westfield export'); };

function readCapture(file, limit) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    requireValid(stat.isFile() && stat.size > 0 && stat.size <= limit);
    const bytes = Buffer.alloc(stat.size);
    requireValid(fs.readSync(fd, bytes) === stat.size);
    const after = fs.fstatSync(fd);
    requireValid(stat.size === after.size && stat.ctimeMs === after.ctimeMs);
    return { html: new TextDecoder('utf-8', { fatal: true }).decode(bytes), size: bytes.length };
  } finally { fs.closeSync(fd); }
}

// Only an operator's local comparison. This can check content but cannot
// authenticate the file's publisher. Never write a result back as approval,
// renew the evidence timestamp or read a path supplied by a candidate.
export async function compareWestfieldDetail(observedAt, file, candidates, now = new Date()) {
  const time = Date.parse(observedAt);
  requireValid(Number.isFinite(time) && time <= +now && +now - time < 86400000);
  const iso = new Date(time).toISOString();
  requireValid(observedAt === iso || observedAt === iso.replace('.000Z','Z'));
  const { html } = readCapture(file, 2500000);
  const $ = load(html);
  const canonical = $('head link[rel~="canonical" i]');
  const url = canonical.attr('href');
  const og = $('head meta[property="og:url" i]');
  requireValid(offerKey(url) && canonical.length === 1 && og.length === 1 && og.attr('content') === url
    && $('main').length === 1 && !$('base[href], meta[http-equiv="refresh" i], main[hidden], main [aria-busy="true"]').length);
  for (const saved of html.matchAll(/<!--\s*saved from url=\(\d+\)(\S+)\s*-->/gi)) requireValid(saved[1] === url);
  const id = 'benefit-centre-' + offerKey(url);
  const rows = candidates.filter(deal => deal.id === id);
  requireValid(rows.length === 1 && rows[0].url === url && time > Date.parse(rows[0].evidence?.checkedAt));
  if (rows[0].officialFoodReverifiedAt) requireValid(time > Date.parse(rows[0].officialFoodReverifiedAt));
  // Ignore invisible offer markup, and refuse partial or conflicting copies.
  $('script,style,noscript,template,svg,iframe,[hidden],[inert],[aria-hidden="true"]').remove();
  $('[style]').filter((_,el) => /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test($(el).attr('style'))).remove();
  const result = await verifyCentreOffer(rows[0], { now, cache:new Map(), fetchPage:async requested => {
    requireValid(requested === url);
    return { finalUrl:url, html:$.html() };
  }});
  return { id, observedAt:iso, comparisonOnly:true, status:result.ok ? 'exact-content-match' : result.reason };
}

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
    const { html, size } = readCapture(file, Math.min(maxBytes, remaining));
    remaining -= size;
    const doc = parseExport(html);
    if (!groups.has(doc.centre)) groups.set(doc.centre, []);
    groups.get(doc.centre).push(doc);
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
    if (option === '--compare-detail') {
      requireValid(files.length === 1);
      const { deals } = JSON.parse(fs.readFileSync(new URL('../docs/deals-pending-all.json', import.meta.url), 'utf8'));
      const result = await compareWestfieldDetail(observedAt, files[0], deals);
      process.stdout.write(JSON.stringify(result) + '\n');
      if (result.status !== 'exact-content-match') process.exitCode = 2;
    } else {
      requireValid(option === '--observed-at');
      process.stdout.write(JSON.stringify(importWestfieldWeb(observedAt, files)) + '\n');
    }
  } catch {
    console.error('Invalid input. Run node scripts/import-westfield-web.mjs --observed-at <UTC ISO time> <HTML file> [...] or --compare-detail <UTC ISO time> <HTML file>');
    process.exitCode = 1;
  }
}
