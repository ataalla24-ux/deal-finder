import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { load } from 'cheerio';
import { archiveReview, revisedGuides, weeklyState } from './blog-archive-review.mjs';
import { polishHtml } from './polish-website.mjs';
import { blogDay, blogDigest, updateBlogSitemap } from './server-blog-content.mjs';
import { viennaBlogSlot } from './vienna-blog-slot.mjs';
import { foodFeatures } from './blog-weekly-food.mjs';
import { viennaFeatures } from './blog-weekly-vienna.mjs';
import { refreshedVisitorGuides } from './blog-weekly-refresh.mjs';
import { cityUrl, compact, phrases, validateFeature, checkSources, createReader } from './blog-weekly-sources.mjs';
import { researchPair, writeComparison } from './blog-weekly-research.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const ledger = 'reviews/blog-weekly-state.json';
const index = 'docs/blog/index.html';
const sitemap = 'docs/sitemap.xml';
const articleFile = slug => 'docs/blog/' + slug + '.html';
const weekday = day => new Date(day).getUTCDay();
const offset = (day, n) => new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10);
const sourceUrls = items => items.flatMap(item => item.sources.map(([, url]) => url));
export const queue = viennaFeatures.flatMap((item, i) => [item, foodFeatures[i]]);
const approved = new Set(sourceUrls([...queue, ...revisedGuides]));

export function inventory(dir = root, state = weeklyState) {
  const listing = load(fs.readFileSync(path.join(dir, index), 'utf8'));
  const current = new Map(Object.keys(archiveReview).map(slug => [slug, { active:false }]));
  for (const file of fs.readdirSync(path.join(dir, 'docs/blog'))) {
    if (!file.endsWith('.html') || file === 'index.html') continue;
    const slug = file.slice(0, -5);
    const $ = load(fs.readFileSync(path.join(dir, 'docs/blog', file), 'utf8'));
    const schema = $('script[type="application/ld+json"]').toArray().flatMap(node => {
      const entry = JSON.parse($(node).text());
      return entry['@graph'] || [entry];
    }).find(item => item['@type'] === 'Article');
    const card = listing('h2 a[href="' + file + '"]').closest('article');
    const intro = compact($('.hero-copy').first().text()).toLocaleLowerCase('de-AT').replace(/[–—−]/gu, '-');
    const paragraphs = $('.article-body p:not(.related-links)').map((_, el) => $(el).text()).get();
    const citySources = $('.article-body a[href]').map((_, el) => $(el).attr('href').split(/[?#]/)[0]).get().filter(url => cityUrl.test(url));
    const deadlines = [];
    if (card.length === 1 && !$('body.deal-is-expired').length && !/noindex/i.test($('meta[name=robots]').attr('content') || '')) {
      deadlines.push(Date.parse($('main').attr('data-deal-expires')));
      if (!$('#tipp-1').length) $('[data-valid-through]').each((_, node) => {
        if (!$(node).find('.ended-label').length) deadlines.push(Date.parse($(node).attr('data-valid-through')));
      });
    }
    current.set(slug, { deadline: Math.min(...deadlines.filter(Number.isFinite)), title: schema?.headline || $('h1').first().text(), digest: blogDigest(intro),
      phrases: phrases([intro, ...paragraphs].join(' ')), citySources,
      published: schema?.datePublished?.slice(0,10), active: card.length === 1 && card.attr('data-archive') === 'false' &&
        !/noindex/i.test($('meta[name="robots"]').attr('content') || '') && !$('body.deal-is-expired').length });
  }
  for (const [slug, guide] of Object.entries(state.articles)) {
    if (slug !== guide.slug || current.get(slug)?.published !== guide.published) throw Error('Inconsistent publication record for ' + slug);
  }
  return current;
}

// Count manual additions too, even over New Year. Both morning runs share these limits.
export function publicationDue(day, existing) {
  if (![2,5].includes(weekday(day))) return false;
  const monday = offset(day, 1 - weekday(day));
  const dates = [...existing.values()].map(item => item.published).filter(Boolean);
  return !dates.some(date => date >= offset(day, -1)) &&
    dates.filter(date => date >= monday).length < (weekday(day) === 2 ? 1 : 2);
}

export function eligibleEvent(env, now) {
  return env.GITHUB_ACTIONS === 'true' && env.GITHUB_REF === 'refs/heads/main' && env.GITHUB_EVENT_NAME === 'schedule' &&
    viennaBlogSlot({ event:'schedule', schedule:env.BLOG_CRON, now }).run;
}

function record(state, feature, day) {
  const {slug} = feature;
  const previous = state.articles[slug];
  state.articles[slug] = {...feature, sources:feature.sources.map(([label, url]) => [label, url]),
    published:previous?.published || day, modified:day};
}

function reason(error) {
  return /^[a-z-]{3,60}$/.test(error.message) ? error.message : 'check-failed';
}

export async function planWeekly({ day, existing, preview = false, read = createReader(approved), state = weeklyState,
  ai = false, write = writeComparison, research = researchPair }) {
  if (state.version !== 1) throw Error('Unknown weekly state');
  const next = structuredClone(state);
  const added = [], changed = [], checked = [], held = [];
  const monday = weekday(day) === 1;
  const due = publicationDue(day, existing);
  const hold = (slug, error) => held.push({slug,reason:reason(error)});
  const guides = revisedGuides.filter(g => monday || preview || g.sections.some(s => s.validThrough?.slice(0,10) < day));
  if (guides.length) {
    const report = await refreshedVisitorGuides({guides, readSource:async url => (await read(url)).text, day});
    checked.push(...report.checked);
    held.push(...report.held);
    for (const {slug,...patch} of report.updates) {
      next.updates[slug] = {...state.updates[slug], ...patch, modified:day};
      changed.push(slug);
    }
  }

  // Rotate through published weekly articles. Only changed evidence can trigger a rewrite.
  if (monday || preview) {
    const published = Object.values(state.articles);
    const start = Math.floor(Date.parse(day) / 604800000) * 4 % Math.max(1,published.length);
    const batch = [...published.slice(start), ...published.slice(0,start)].slice(0,4);
    let usedReview = Object.values(state.articles).some(a => a.modified === day);
    for (const previous of batch) {
      const {slug} = previous;
      if (previous.modified === day) continue;
      try {
        let differs;
        if (previous.sourceDigests) {
          const hashes = [];
          for (const [,url] of previous.sources) {
            hashes.push(blogDigest((await read(url)).main.slice(0, Math.floor(19000 / previous.sources.length))));
          }
          differs = JSON.stringify(hashes) !== JSON.stringify(previous.sourceDigests);
        } else {
          const original = queue.find(item => item.slug === slug);
          if (!original) throw Error('missing-original');
          try { await checkSources(original, read); }
          catch (error) { if (error.message !== 'source-fact-changed') throw error; differs = true; }
        }
        checked.push(slug);
        if (!differs) continue;
        if (preview || !ai || usedReview) throw Error('needs-source-review');
        usedReview = true;
        const others = new Map(existing);
        others.delete(slug);
        const result = await write({seed:previous, read, day, existing:others, previous});
        if (JSON.stringify(result.sections) === JSON.stringify(previous.sections) && previous.intro === result.intro) continue;
        record(next, result, day);
        changed.push(slug);
      } catch (error) { hold(slug, error); }
    }
  }

  if (due || preview) {
    const candidates = queue.filter(g => !existing.has(g.slug) && !state.articles[g.slug]);
    for (const guide of candidates) {
      try {
        validateFeature(guide, existing);
        await checkSources(guide, read);
        record(next, guide, day);
        added.push(guide.slug);
        existing.set(guide.slug,{active:true,title:guide.title,published:day,
          phrases:phrases([guide.intro,...guide.sections.map(row=>row.body)].join(' '))});
        if (!preview) break;
      } catch (error) { hold(guide.slug,error); }
    }
    if (!added.length && (!candidates.length || !preview)) {
      const used = new Set(sourceUrls([...queue, ...revisedGuides, ...Object.values(state.articles)]));
      for (const row of existing.values()) for (const url of row.citySources || []) used.add(url);
      try {
        const seed = await research({day, used, read});
        if (!seed || existing.has(seed.slug)) throw Error('no-distinct-topic');
        if (preview) checked.push(seed.slug);
        else {
          if (!ai) throw Error('no-editor-capacity');
          const feature = await write({seed, read, day, existing});
          record(next, feature, day);
          added.push(feature.slug);
        }
      } catch (error) { hold('research', error); }
    }
  }
  return {day, added, changed, checked, held, next, due};
}

// Use the actual run time in Vienna, not an assumed end of the publication day.
export function expiryDue(existing, now) {
  return [...existing].filter(([, row]) => row.deadline < now).map(([slug]) => slug);
}

export function refreshExpired(dir, slugs, instant) {
  if (!slugs.length) return [];
  const day = blogDay(new Date(instant));
  const read = file => fs.readFileSync(path.join(dir, file), 'utf8');
  const write = (file, html) => fs.writeFileSync(path.join(dir, file), html);
  let xml = read(sitemap);
  let archive = false;
  const files = [];
  for (const slug of slugs) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw Error('Invalid article path');
    const file = articleFile(slug);
    const original = read(file);
    const page = load(original);
    const ended = Date.parse(page('main').attr('data-deal-expires')) < instant;
    const partial = page('[data-valid-through]').toArray().some(node =>
      !page(node).find('.ended-label').length && Date.parse(page(node).attr('data-valid-through')) < instant);
    if ((!ended && !partial) || page('body.deal-is-expired').length || page('#tipp-1').length) continue;
    const html = polishHtml(original, 'blog/' + slug + '.html', instant);
    if (html === original) continue;
    const result = load(html);
    if (ended && !result('body.deal-is-expired [data-deal-status-banner]:not([hidden])').length) throw Error('Missing archive notice');
    if (!ended && !result('[data-valid-through] .ended-label').length) throw Error('Missing item status');
    archive ||= ended;
    write(file, html);
    files.push(file);
    xml = updateBlogSitemap(xml, slug, day);
  }
  if (archive) write(index, polishHtml(read(index), 'blog/index.html', instant));
  if (files.length) write(sitemap, xml);
  return files;
}

function run(dir, day, script, ...args) {
  execFileSync(process.execPath, ['scripts/' + script + '.mjs', ...args], {cwd:dir, stdio:'inherit',
    env:{ PATH:process.env.PATH, SEO_NOW:day+'T12:00:00Z', SENTRY_DISABLED:'1' }});
}

// Render and validate in isolation. Only the exact publication files can be copied back.
export function renderBatch({day, next, added, changed, maintenance = [], instant}, source = root) {
  const targets = [...added, ...changed];
  if (!targets.length && !maintenance.length) return new Map();
  if (new Set(targets).size !== targets.length || targets.some(slug => !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug))) throw Error('Invalid batch');
  if (added.some(slug => fs.existsSync(path.join(source, articleFile(slug))))) throw Error('Existing guide');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-weekly-'));
  try {
    fs.symlinkSync(path.join(source,'node_modules'), path.join(temp,'node_modules'), 'dir');
    for (const file of ['scripts','docs','scraper','package.json',ledger,'reviews/deal-guides.json','reviews/server-blog-publications.json']) {
      const original = path.join(source,file);
      if (fs.existsSync(original)) fs.cpSync(original,path.join(temp,file),{recursive:true});
    }
    const compare = (...slugs) => run(temp, day, 'generate-topic-guides', '--compare-weekly', ...slugs);
    if (changed.length) compare(...changed);
    if (targets.length) {
      fs.writeFileSync(path.join(temp,ledger), JSON.stringify(next,null,2)+'\n');
      run(temp, day, 'generate-topic-guides', ...targets);
    }
    const updated = refreshExpired(temp, maintenance.filter(slug => !targets.includes(slug)), instant);
    if (fs.readFileSync(path.join(temp,index),'utf8') !== fs.readFileSync(path.join(source,index),'utf8')) {
      const xml = fs.readFileSync(path.join(temp,sitemap),'utf8');
      const entry = /(<loc>https:\/\/freefinder\.at\/blog\/<\/loc>\s*<lastmod>)([0-9-]+)(<\/lastmod>)/;
      if (!entry.test(xml)) throw Error('Blog sitemap listing not found');
      fs.writeFileSync(path.join(temp,sitemap), xml.replace(entry,(_,before,old,after) => before + (old > day ? old : day) + after));
    }
    if (targets.length) compare(...targets);
    run(temp,day,'test-website-quality');
    run(temp,day,'test-website-visuals');
    run(temp,day,'audit-website','--summary');
    return new Map([...(targets.length ? [ledger] : []),index,sitemap,...updated,...targets.map(articleFile)].map(file => [file,fs.readFileSync(path.join(temp,file))]));
  } finally { fs.rmSync(temp,{recursive:true,force:true}); }
}

function publish(batch, files) {
  const git = (...args) => execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
  if (!eligibleEvent(process.env,new Date()) || blogDay(new Date()) !== batch.day || batch.added.length > 1 ||
      (batch.added.length && !publicationDue(batch.day,inventory()))) throw Error('Invalid publication window');
  if (git('status','--porcelain','--',...files.keys()) || git('diff','--cached','--name-only')) throw Error('Local editorial changes');
  for (const [file,bytes] of files) fs.writeFileSync(path.join(root,file),bytes);
  git('add','--',...files.keys());
  git('diff','--cached','--check');
  git('-c','user.name=github-actions[bot]','-c','user.email=41898282+github-actions[bot]@users.noreply.github.com',
    'commit','-m','Publish verified Vienna blog changes for ' + batch.day, '--', ...files.keys());
  // A concurrent main update rejects the entire write. Rebuild from main in the backup slot.
  git('push','origin','HEAD:refs/heads/main');
}

async function main(mode) {
  const preview = mode === '--preview';
  const now = new Date();
  const day = blogDay(now);
  const existing = inventory();
  const maintenance = expiryDue(existing, now.getTime());
  if (mode === '--due') {
    const due = eligibleEvent(process.env, now) && (maintenance.length > 0 || weekday(day) === 1 || publicationDue(day,existing) ||
      revisedGuides.some(g => g.sections.some(s => s.validThrough?.slice(0,10) < day)));
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, 'run=' + due + '\n');
    console.log(JSON.stringify({day,due}));
    return;
  }
  if (!preview && !(mode === '--apply' && eligibleEvent(process.env,now))) throw Error('Use --preview outside the scheduled main workflow');
  const plan = await planWeekly({day, existing, preview, ai:!preview && Boolean(process.env.OPENAI_API_KEY)});
  plan.maintenance = maintenance;
  plan.instant = now.getTime();
  const {next, ...report} = plan;
  console.log(JSON.stringify({preview,...report}));
  const lines = ['## FreeFinder · ' + day + (preview ? ' · Vorschau ohne Veröffentlichung' : ''),
    'Neue Artikel im Prüflauf: ' + (plan.added.join(', ') || '–'), 'Bestehende Artikel geprüft: ' + plan.checked.length,
    'Artikel mit abgelaufenen Aktionen zur Prüfung: ' + maintenance.length,
    'Inhaltliche Korrekturen: ' + (plan.changed.join(', ') || '–'), ...plan.held.map(item => '- Zurückgestellt: '+item.slug+' ('+item.reason+')')];
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,lines.join('\n\n')+'\n');
  const files = renderBatch(plan);
  if (!preview && files.size) publish(plan, files);
  if (plan.held.length) console.log('::warning::For unverified guides see the weekly blog summary.');
  if (!plan.added.length && (plan.due && !preview || preview && !plan.checked.length)) throw Error('No verified guide available');
  console.log(preview ? 'Read-only preview complete.' : files.size ? 'Published on main.' : 'No material change.');
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv[2]);
