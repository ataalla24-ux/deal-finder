import test from 'node:test';
import assert from 'node:assert/strict';
import { blogDay, blogDigest } from './server-blog-content.mjs';
import { publicationDue, planWeekly, eligibleEvent, queue } from './blog-weekly.mjs';
import { createReader, validateFeature, checkSources } from './blog-weekly-sources.mjs';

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
