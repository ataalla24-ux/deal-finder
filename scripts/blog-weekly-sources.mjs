import { load } from 'cheerio';
import { blogDigest } from './server-blog-content.mjs';
import { blogVisual } from './blog-visuals.mjs';

export const compact = text => text.normalize('NFC').replace(/[\u00ad\u200b]/gu, '').replace(/\s+/gu, ' ').trim();
const fold = value => compact(value).toLocaleLowerCase('de-AT').replace(/[–—−]/gu, '-');
export const cityUrl = /^https:\/\/www\.wien\.gv\.at\/freizeit\/[a-z0-9-]+$/;
const maxBytes = 3 * 1024 * 1024;

// Only fetch URLs fixed in reviewed content or the city's own public leisure directory.
// Never forward cookies, prompt-generated links or credentials to a provider.
export function createReader(approved, request = fetch) {
  const cache = new Map();
  async function fetchPage(url) {
    if (!approved.has(url) && !cityUrl.test(url)) throw Error('unapproved-source');
    const start = new URL(url);
    const signal = AbortSignal.timeout(14000);
    let next = start;
    for (let hop = 0; hop <= 3; hop++) {
      if (next.protocol !== 'https:' || next.port || next.username || next.password ||
        next.hostname.replace(/^www\./, '') !== start.hostname.replace(/^www\./, '')) throw Error('unapproved-redirect');
      const response = await request(next.href, { redirect: 'manual', signal,
        headers: { 'accept-language': 'de-AT,de;q=0.9', accept: 'text/html,application/xhtml+xml' } });
      if ([301,302,303,307,308].includes(response.status)) {
        await response.body?.cancel();
        next = new URL(response.headers.get('location'), next);
        continue;
      }
      if (!response.ok || !response.headers.get('content-type')?.includes('html')) throw Error('source-unavailable');
      const chunks = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > maxBytes) throw Error('oversize-source');
        chunks.push(chunk);
      }
      const $ = load(Buffer.concat(chunks).toString('utf8'));
      $('script,style,noscript,svg,template,iframe').remove();
      const text = compact($('body').text());
      const spaced = compact($('body').html()?.replace(/<[^>]*>/gu, ' ').replace(/&nbsp;/gu,' ') || '');
      if (text.length < 100) throw Error('empty-source');
      const main = $('main').length ? $('main').first() : $('body');
      const links = main.find('a[href]').map((_, el) => {
        try { return new URL($(el).attr('href'), next).href; } catch { return ''; }
      }).get().filter(link => cityUrl.test(link));
      main.find('nav,footer,form,header nav,aside').remove();
      const title = compact(main.find('h1').first().text());
      // Avoid merging adjacent headings, table values or times into a new number.
      main.find('br,p,h1,h2,h3,h4,li,th,td,dt,dd').after(' ');
      return { text, spaced, main: compact(main.text()), title, links: [...new Set(links)] };
    }
    throw Error('too-many-redirects');
  }
  return url => {
    if (!cache.has(url)) cache.set(url, fetchPage(url));
    return cache.get(url);
  };
}

export async function checkSources(guide, read) {
  if (new Set(guide.sources.map(([, url]) => url)).size < 2) throw Error('two-sources-required');
  for (const [label, url, facts] of guide.sources) {
    if (!label || !url.startsWith('https://') || !Array.isArray(facts) || facts.length < 2) throw Error('insufficient-evidence');
    const { text, spaced } = await read(url);
    const versions = [fold(text), fold(spaced || '')];
    for (const fact of facts) {
      if (typeof fact !== 'string' || compact(fact).length < 4 || !versions.some(v => v.includes(fold(fact)))) {
        throw Error('source-fact-changed');
      }
    }
  }
}

const words = text => fold(text).match(/[\p{L}\d]+/gu) || [];

// Match prose even when punctuation, prices or place names have been changed.
// Compare paragraphs, so a long new intro cannot hide a recycled section.
export function phrases(text) {
  const tokens = words(text);
  const result = new Set();
  for (let i = 0; i + 4 <= tokens.length; i++) result.add(tokens.slice(i, i + 4).join(' '));
  return result;
}

function checkOriginality(paragraphs, existing) {
  const seen = new Set();
  const corpus = [...existing.values()].map(row => row.phrases).filter(Boolean);
  for (const paragraph of paragraphs) {
    const sample = phrases(paragraph);
    if (sample.size < (words(paragraph).length - 3) / 2) throw Error('repetitive-copy');
    for (const prior of [seen, ...corpus]) {
      let matches = 0;
      for (const phrase of sample) if (prior.has(phrase)) matches++;
      // Ignore short shared facts and directions. A substantial match is
      // held for editorial review, never used to remove an existing page.
      if (matches >= 12 && matches * 2 >= sample.size) throw Error('reused-paragraph');
    }
    for (const phrase of sample) seen.add(phrase);
  }
}

export function titleOverlap(a, b) {
  const tokens = value => new Set(words(value).filter(t => t.length >= 4 && !['wien', 'wiener', 'gratis', 'kostenlos', 'oder', 'eine', 'dein'].includes(t)));
  const x = tokens(a), y = tokens(b);
  const common = [...x].filter(t => y.has(t)).length;
  return common / Math.max(3, Math.min(x.size, y.size));
}

export function validateFeature(article, existing) {
  const {slug, title, description, intro, sections, topic, category, cover, related, sources} = article;
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 86 || existing.has(slug)) throw Error('occupied-slug');
  if (!Array.isArray(sections) || sections.length < 4 || sections.length > 7 ||
      new Set(sections.map(s => fold(s.heading))).size !== sections.length ||
      new Set(sections.map(s => fold(s.body))).size !== sections.length ||
      !['freizeit','ratgeber','essen','kaffee','shopping','geburtstag'].includes(topic) ||
      !blogVisual(cover) || !existing.get(related[1])?.active) throw Error('incomplete-feature');
  const copy = [title, description, intro, category, related[0], ...sections.flatMap(row => [row.heading,row.body]), ...sources.map(([label]) => label)];
  if (copy.some(t => typeof t !== 'string' || !t.trim() || /[<>\u0000-\u001f]|https?:|www\.|\b(?:TODO|PLACEHOLDER)\b/i.test(t)) ||
    title.length < 22 || title.length > 61 || description.length < 95 || description.length > 155 || intro.length < 85 ||
    sections.some(s => s.heading.length < 6 || s.heading.length > 110 || words(s.body).length < 22)) throw Error('invalid-copy');
  const paragraphs = [intro, ...sections.map(s => s.body)];
  const body = paragraphs.join(' ');
  if (words(body).length < 220 || words(body).length > 700 ||
      !/Wien|\b1[012]\d0\b/iu.test(copy.join(' ')) ||
      /\b(nur heute|nur morgen|nur am heutigen|Eröffnungsaktion|Tagesdeal|Flash Sale|unser Test|selbst getestet|garantiert gratis)\b/iu.test(copy.join(' '))) throw Error('not-a-lasting-guide');
  for (const row of existing.values()) {
    if (row.digest === blogDigest(fold(intro)) || row.title && (
        fold(row.title) === fold(title) || titleOverlap(row.title, title) >= 0.8)) throw Error('duplicate-guide');
  }
  checkOriginality(paragraphs, existing);
}
