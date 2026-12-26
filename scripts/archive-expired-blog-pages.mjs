import fs from 'node:fs';
import { load } from 'cheerio';
import { polishHtml } from './polish-website.mjs';
import { updateBlogSitemap } from './server-blog-content.mjs';

const now = process.env.SEO_NOW ? Date.parse(process.env.SEO_NOW) : Date.now();
if (!Number.isFinite(now)) throw new Error('Invalid SEO_NOW');
const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna', dateStyle: 'short' }).format(now);
const blog = new URL('../docs/blog/', import.meta.url);
const index = new URL('index.html', blog);
const sitemapFile = new URL('../docs/sitemap.xml', import.meta.url);
let sitemap = fs.readFileSync(sitemapFile, 'utf8');
const xml = load(sitemap, { xml: true });
const lastmods = new Map(xml('url').toArray().map(node => [
  xml(node).find('loc').text(), xml(node).find('lastmod').text(),
]));
const slugs = [...new Set(process.argv.slice(2))];
if (!slugs.length) throw new Error('Specify the blog slugs to archive');

const changes = [];
for (const slug of slugs) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw new Error(`Invalid blog slug: ${slug}`);
  const name = `${slug}.html`;
  const file = new URL(name, blog);
  const raw = fs.readFileSync(file, 'utf8');
  const current = load(raw);
  const expires = Date.parse(current('main').attr('data-deal-expires'));
  if (!Number.isFinite(expires) || expires >= now) throw new Error(`Page is not expired: ${slug}`);
  if (current('body.deal-is-expired').length && current('[data-deal-status-banner]:not([hidden])').length) continue;

  const html = polishHtml(raw, `blog/${name}`, now);
  const archived = load(html);
  if (!archived('body.deal-is-expired').length || !archived('[data-deal-status-banner]:not([hidden])').length) {
    throw new Error(`Missing archived presentation: ${slug}`);
  }
  const lastmod = lastmods.get(`https://freefinder.at/blog/${name}`);
  sitemap = updateBlogSitemap(sitemap, slug, lastmod > day ? lastmod : day);
  changes.push({ file, html });
}

if (changes.length) {
  const indexHtml = polishHtml(fs.readFileSync(index, 'utf8'), 'blog/index.html', now);
  for (const { file, html } of changes) fs.writeFileSync(file, html);
  fs.writeFileSync(index, indexHtml);
  fs.writeFileSync(sitemapFile, sitemap);
}
console.log(`Archived ${changes.length} blog pages`);
