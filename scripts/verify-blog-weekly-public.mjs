import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { load } from 'cheerio';
import { archiveReview, revisedGuides, weeklyState } from './blog-archive-review.mjs';
import { blogDigest } from './server-blog-content.mjs';

const origin = 'https://freefinder.at';
const articleURL = slug => `${origin}/blog/${slug}.html`;
const validDay = day => /^20\d\d-\d\d-\d\d$/.test(day) && Number.isFinite(Date.parse(day))
  && new Date(day).toISOString().slice(0, 10) === day;

function latestBatch({ articles, updates }) {
  const rows = Object.entries(articles).map(([slug, article]) => ({ ...article, slug }));
  for (const [slug, update] of Object.entries(updates)) {
    const guide = revisedGuides.find(item => item.slug === slug);
    if (!guide || Object.hasOwn(articles, slug)) throw Error('unknown-or-duplicate-weekly-update');
    rows.push({ ...guide, ...update, slug, published: archiveReview[slug].published });
  }
  if (rows.some(row => !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(row.slug) || !validDay(row.modified))) {
    throw Error('invalid-weekly-entry');
  }
  const day = rows.map(row => row.modified).sort().at(-1);
  const batch = rows.filter(row => row.modified === day);
  if (batch.some(row => !validDay(row.published) || row.published > day || !row.title || !row.description ||
    !row.sections?.length || !row.sources?.length)) throw Error('incomplete-weekly-entry');
  return batch;
}

function visiblePage($, canonical) {
  return $('link[rel="canonical"]').length === 1 && $('link[rel="canonical"]').attr('href') === canonical
    && !$('meta[name]').toArray().some(el => /^(robots|googlebot)$/i.test($(el).attr('name'))
      && /\b(noindex|none)\b/i.test($(el).attr('content')));
}

function matchesArticle($, row) {
  const url = articleURL(row.slug);
  const schemas = $('script[type="application/ld+json"]').toArray().flatMap(el => {
    const data = JSON.parse($(el).text());
    return data['@graph'] || [data];
  }).filter(item => item['@type'] === 'Article');
  const body = $('article.article-body');
  const tips = body.children('h2[id^="tipp-"]');
  const sources = body.find('#quelle').nextUntil('h2');
  const links = sources.find('a');
  return visiblePage($, url) && $('h1').length === 1 && $('h1').text() === row.title
    && $('meta[name="description"]').attr('content') === row.description
    && (!row.intro || $('.hero-copy').text() === row.intro)
    && schemas.length === 1 && schemas[0].mainEntityOfPage === url && schemas[0].headline === row.title
    && schemas[0].description === row.description && schemas[0].datePublished === row.published
    && schemas[0].dateModified === row.modified && body.length === 1
    && body.attr('data-guide-reviewed') === row.modified && sources.find('time').attr('datetime') === row.modified
    && tips.length === row.sections.length && row.sections.every(({ heading, body, validThrough }, i) => {
      const paragraph = tips.eq(i).next('p');
      return tips.eq(i).text() === heading && paragraph.text() === body && paragraph.attr('data-valid-through') === validThrough;
    })
    && links.length === row.sources.length && row.sources.every(([label, url], i) =>
      links.eq(i).text() === label && links.eq(i).attr('href') === url);
}

function matchesCard($, row) {
  const link = $(`article.post-card h2 a[href="${row.slug}.html"]`);
  const card = link.closest('article.post-card');
  return visiblePage($, origin + '/blog/') && link.length === 1 && link.text() === row.title
    && card.attr('data-archive') === 'false' && card.find('.post-card-body > p').text() === row.description;
}

function matchesSitemap($, row) {
  const entry = $('url').filter((_, el) => $(el).find('loc').text() === articleURL(row.slug));
  return entry.length === 1 && entry.find('lastmod').length === 1 && entry.find('lastmod').text() === row.modified;
}

// Read only FreeFinder's public pages. Never put response bodies or request errors into Actions logs.
export async function verifyWeeklyPublic({ state = weeklyState, request = fetch, attempts = 6, clock = Date.now,
  maxDurationMs = 90000, wait = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  const batch = latestBatch(state);
  if (!batch.length) return { status: 'no-weekly-publication', published: false, checks: [] };
  const day = batch[0].modified;
  const version = blogDigest(JSON.stringify(batch)).slice(0, 16);
  const files = [
    ['/blog/', $ => batch.every(row => matchesCard($, row))],
    ['/sitemap.xml', $ => batch.every(row => matchesSitemap($, row))],
    ...batch.map(row => [`/blog/${row.slug}.html`, $ => matchesArticle($, row)]),
  ];
  const deadline = clock() + Math.max(1, Math.min(90000, maxDurationMs));
  const limit = Math.max(1, Math.min(6, attempts));
  async function check([file, matches]) {
    const remaining = deadline - clock();
    if (remaining <= 0) return { file, verified: false, reason: 'deadline' };
    try {
      const res = await request(`${origin}${file}?weekly=${version}`, {
        redirect: 'error', signal: AbortSignal.timeout(Math.min(10000, remaining)), headers: { 'cache-control': 'no-cache' },
      });
      if (res.status !== 200 || /\b(noindex|none)\b/i.test(res.headers.get('x-robots-tag'))) {
        await res.body?.cancel();
        return { file, status: res.status, verified: false, reason: 'not-public' };
      }
      const $ = load(await res.text(), { xml: file === '/sitemap.xml' });
      return { file, status: res.status, verified: matches($) };
    } catch { return { file, verified: false, reason: 'unavailable-or-invalid' }; }
  }
  let checks = [];
  for (let attempt = 1; attempt <= limit; attempt++) {
    // Read the shared index and sitemap once per round, even for several concurrent revisions.
    checks = [];
    for (let i = 0; i < files.length; i += 3) {
      checks.push(...await Promise.all(files.slice(i, i + 3).map(check)));
    }
    if (checks.every(row => row.verified)) return { status: 'publicly-verified', published: true, day, attempt, checks };
    if (attempt === limit || clock() + 15000 >= deadline) break;
    await wait(15000);
  }
  return { status: 'publication-not-confirmed', published: false, day, checks };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await verifyWeeklyPublic();
  console.log(JSON.stringify(result));
  if (result.status === 'publication-not-confirmed') process.exitCode = 1;
}
