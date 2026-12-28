import test from 'node:test';
import assert from 'node:assert/strict';
import { blogDay, blogDigest } from './server-blog-content.mjs';
import { publicationDue, planWeekly, eligibleEvent, queue } from './blog-weekly.mjs';
import { createReader, phrases, validateFeature, checkSources } from './blog-weekly-sources.mjs';

const empty = () => ({version:1, articles:{}, updates:{}});
const topics = () => new Map(queue.map(g => [g.related[1], {active:true}]));
const history = (...days) => new Map(days.map((published,i) => [i,{published}]));
const facts = async url => ({text:queue.flatMap(g => g.sources).filter(row => row[1] === url).flatMap(row => row[2]).join(' ')});
const base = () => ({day:'2026-12-29', state:empty(), existing:topics(), read:facts});

test('Vienna publication budget spans 1 January and counts manual articles and backup runs', () => {
  assert.equal(blogDay(new Date('2026-12-28T23:05:00Z')), '2026-12-29');
  assert.equal(publicationDue('2026-12-28', history()),false);
  assert.equal(publicationDue('2026-12-29', history('2026-12-27')),true);
  assert.equal(publicationDue('2026-12-29', history('2026-12-28')),false);
  assert.equal(publicationDue('2026-12-29', history('2026-12-29')),false);
  assert.equal(publicationDue('2027-01-01', history('2026-12-29')),true);
  assert.equal(publicationDue('2027-01-01', history('2026-12-29','2026-12-30')),false);
  assert.equal(publicationDue('2027-01-01', history('2026-12-31')),false);
  assert.equal(publicationDue('2027-01-01', history('2027-01-01')),false);
  assert.equal(publicationDue('2027-01-05', history('2026-12-29','2027-01-01')),true);
});

test('only scheduled runs on main in the Vienna publication window may write', () => {
  const valid = {GITHUB_ACTIONS:'true',GITHUB_REF:'refs/heads/main',GITHUB_EVENT_NAME:'schedule',BLOG_CRON:'30 8 * * *'};
  const now = new Date('2026-12-29T07:40:00Z');
  assert.equal(eligibleEvent(valid,now),true);
  for (const change of [{GITHUB_ACTIONS:''},{GITHUB_EVENT_NAME:'push'},{GITHUB_EVENT_NAME:'workflow_dispatch'},
    {GITHUB_REF:'refs/heads/another'},{BLOG_CRON:'15 9 * * *'},{BLOG_CRON:'* * * * *'}]) {
    assert.equal(eligibleEvent({...valid,...change},now),false);
  }
  assert.equal(eligibleEvent(valid,new Date('2026-12-29T14:55:33Z')),true);
  assert.equal(eligibleEvent(valid,new Date('2026-12-29T22:30:00Z')),false);
});

test('launch queue is distinct, internally linked and checks all factual anchors', async () => {
  const seen = topics();
  for (const item of queue) {
    validateFeature(item,seen);
    await checkSources(item,facts);
    await assert.rejects(checkSources(item,async () => ({text:'source updated'})), /source-fact-changed/);
    seen.set(item.slug,{title:item.title,active:true});
    assert.throws(() => validateFeature({...item,slug:item.slug+'-neu'},seen),/duplicate-guide/);
    assert.throws(() => validateFeature(item,seen),/occupied-slug/);
  }
  assert.throws(() => validateFeature({...queue[0],intro:'<a href="x">LINK</a>'},topics()),/invalid-copy/);
});

test('a different headline cannot hide recycled paragraphs or a one-day offer', async () => {
  const opts = base();
  const guide = queue[0];
  const recycled = guide.sections[0].body.toUpperCase().replace(/\bWIEN\b/g,'GRAZ').replace(/[.,]/g,'!');
  opts.existing.set('anderer-ausflug', {title:'Ein Nachmittag im Grünen', phrases:phrases(recycled)});
  const plan = await planWeekly(opts);
  assert.deepEqual(plan.held[0],{slug:guide.slug,reason:'reused-paragraph'});
  assert.deepEqual(plan.added,[queue[1].slug]);

  const repeated = structuredClone(guide);
  repeated.sections[1].body = recycled;
  assert.throws(() => validateFeature(repeated, topics()), /reused-paragraph/);
  repeated.sections[1].body = 'Mehr für dich in Wien. '.repeat(12);
  assert.throws(() => validateFeature(repeated, topics()), /repetitive-copy/);
  assert.throws(() => validateFeature({...guide,title:'Nur heute im Grünen Prater in Wien'},topics()),/not-a-lasting-guide/);
  const ownWords = topics();
  ownWords.set('kurze-wegstrecke',{phrases:phrases(guide.sections[0].body.split(' ').slice(0,10).join(' '))});
  validateFeature(guide,ownWords);
});

test('city sources in older guides count as previously covered during new research', async () => {
  const opts = base();
  const url = 'https://www.wien.gv.at/freizeit/beispielpark';
  queue.forEach(g => opts.existing.set(g.slug,{active:true}));
  opts.existing.set('familienausflug',{active:true,citySources:[url]});
  let used;
  await planWeekly({...opts,research:async params=>{used=params.used;return null;}});
  assert.ok(used.has(url));
});

test('publish exactly one researched guide and skip the backup without requests', async () => {
  const opts = base();
  const first = await planWeekly(opts);
  assert.deepEqual(first.added, [queue[0].slug]);
  const article = first.next.articles[first.added[0]];
  assert.equal(article.modified,opts.day);
  assert.ok(article.sources.every(pair => pair.length === 2));
  assert.deepEqual(opts.state,empty());
  let requests = 0;
  const again = await planWeekly({...opts,state:first.next,read:async () => requests++});
  assert.equal(requests,0);
  assert.deepEqual(again.added,[]);
  assert.deepEqual(again.next,first.next);
  const friday = await planWeekly({...opts,state:first.next,day:'2027-01-01'});
  assert.deepEqual(friday.added,[queue[1].slug]);
});

test('changed sources defer only that candidate, an outage cannot publish guesses', async () => {
  const checked = await planWeekly({...base(),read:url => url === queue[0].sources[0][1] ? {text:'changed'} : facts(url)});
  assert.equal(checked.held[0].reason,'source-fact-changed');
  assert.deepEqual(checked.added,[queue[1].slug]);
  const held = await planWeekly({...base(),read:async () => { throw Error('unavailable'); },research:async () => null});
  assert.deepEqual(held.added,[]);
  assert.deepEqual(held.next,empty());
});

test('no provider is ever called by preview or without capacity after launch queue', async () => {
  const opts = base();
  queue.forEach(g => opts.existing.set(g.slug,{active:true}));
  let calls = 0;
  const research = async () => ({slug:'neue-idee-wien'});
  const write = async () => {calls++; throw Error('unexpected-call');};
  const trial = await planWeekly({...opts, preview:true, ai:true, research, write});
  assert.deepEqual(trial.added,[]);
  const paused = await planWeekly({...opts, research, write});
  assert.equal(paused.held.at(-1).reason,'no-editor-capacity');
  assert.equal(calls,0);
  const next = await planWeekly({...opts,ai:true,research,write:async ({seed}) => ({...queue[0],...seed})});
  assert.deepEqual(next.added,['neue-idee-wien']);
});

test('Monday review keeps original publication dates, no cosmetic date bump or second revision', async () => {
  const {next} = await planWeekly(base());
  const previous = next.articles[queue[0].slug];
  previous.sourceDigests = previous.sources.map(() => blogDigest('original'));
  const opts = {...base(),day:'2027-01-04',state:next,ai:true};
  let calls = 0;
  const write = async ({previous}) => {
    calls++;
    return {...previous, intro:previous.intro + ' Eine neue Ausnahme gilt für Familien.',sourceDigests:previous.sources.map(() => blogDigest('new'))};
  };
  const same = await planWeekly({...opts,write,read:async () => ({text:'',main:'original'})});
  assert.deepEqual(same.next,next);
  assert.equal(calls,0);
  const correction = await planWeekly({...opts,write,read:async () => ({text:'',main:'new'})});
  assert.equal(calls,1);
  assert.deepEqual(correction.changed,[previous.slug]);
  assert.equal(correction.next.articles[previous.slug].published,'2026-12-29');
  assert.equal(correction.next.articles[previous.slug].modified,opts.day);
  const backup = await planWeekly({...opts,write,state:correction.next});
  assert.deepEqual(backup.changed,[]);
  assert.equal(calls,1);
});

test('only known HTTPS sources, no cross-site redirects or error bodies, repeated reads cached', async () => {
  const target = 'https://trusted.example/menu/';
  let requests = 0;
  const read = createReader(new Set([target]),async () => {requests++; return Response.redirect('https://another.example/');});
  await assert.rejects(read('https://untrusted.example/'),/unapproved-source/);
  await assert.rejects(read(target),/unapproved-redirect/);
  await assert.rejects(read(target),/unapproved-redirect/);
  assert.equal(requests,1);
  await assert.rejects(createReader(new Set([target]),async () => new Response('error',{status:500}))(target),/source-unavailable/);
});

test('a scheduled pass retires only dated content and is safe to repeat across New Year', async t => {
  const fs = await import('node:fs');
  const {tmpdir} = await import('node:os');
  const {join} = await import('node:path');
  const {load} = await import('cheerio');
  const {expiryDue, inventory, refreshExpired} = await import('./blog-weekly.mjs');
  const root = fs.mkdtempSync(join(tmpdir(), 'guide-expiry-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  fs.mkdirSync(join(root,'docs/blog'), {recursive:true});
  const write = (file, data) => fs.writeFileSync(join(root, 'docs', file), data);
  const read = file => fs.readFileSync(join(root, 'docs', file), 'utf8');
  const ends = '2026-12-31T23:59:59+01:00';
  const instant = Date.parse(ends);
  const url = slug => 'https://freefinder.at/blog/' + slug + '.html';
  const slugs = ['event','mixed'];
  const page = (slug, deadline, body) => `<html><head><title>Winter ${slug}</title><link rel="canonical" href="${url(slug)}"><meta name="description" content="Winter"></head><body><main data-deal-expires="${deadline}"><div data-deal-status-banner hidden><a href="/blog/">Mehr</a></div><article class="article-body">${body}</article></main></body></html>`;
  write('blog/event.html',page('event',ends,'One evening'));
  write('blog/mixed.html',page('mixed','',`<table><tr data-valid-through="${ends}"><td>Dec</td></tr></table><section data-valid-through="2027-01-03T14:00:00+01:00">Jan</section>`));
  write('blog/index.html', '<body><main><div class="post-grid">' + slugs.map(slug =>
    `<article class="post-card" data-archive="false" data-deal-expires="${slug==='event'?ends:''}"><div class="post-card-body"><h2><a href="${slug}.html">${slug}</a></h2></div></article>`).join('') + '</div></main></body>');
  write('sitemap.xml','<urlset>' + slugs.map(slug => '<url><loc>'+url(slug)+'</loc><lastmod>2026-12-20</lastmod></url>').join('')+'</urlset>');
  const before = inventory(root, empty());
  assert.deepEqual(expiryDue(before,instant),[]);
  assert.deepEqual(expiryDue(before,instant+1000).sort(),slugs);
  assert.equal(refreshExpired(root,slugs,instant+1000).length,2);
  assert.equal(load(read('blog/event.html'))('body.deal-is-expired [data-deal-status-banner]:not([hidden])').length,1);
  const listing = load(read('blog/index.html'));
  assert.equal(listing('article[data-archive=true] h2 a').attr('href'),'event.html');
  const mixed = load(read('blog/mixed.html'));
  assert.equal(mixed('td > .ended-label').length,1);
  assert.equal(mixed('section .ended-label, .deal-is-expired').length,0);
  assert.equal(read('sitemap.xml').match(/2027-01-01/g)?.length,2);
  assert.deepEqual(expiryDue(inventory(root, empty()),instant+1000),[]);
  assert.deepEqual(refreshExpired(root,slugs,instant+1000),[]);
  assert.deepEqual(expiryDue(inventory(root, empty()),Date.parse('2027-01-04')),['mixed']);
  assert.throws(() => refreshExpired(root,['../index'],instant), /Invalid article path/);
});
