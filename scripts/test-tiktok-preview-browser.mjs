import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { collectTikTokBrowserEvidence, pendingTikTokOriginals } from '../scraper/tiktok-signed-in-browser.js';

const origin = 'https://www.tiktok.com';
const now = new Date('2026-12-14T12:00:00Z');
const id = n => String(7711000000000000000n + BigInt(n));
const path = n => '/@cafe.fixture/video/' + id(n);
const form = '<nav><a href="/@owner.fixture">Profil</a></nav>'
  + '<input type="search" aria-label="Suchen" onclick="this.nextElementSibling.hidden=false">'
  + '<form action="/search" hidden><input name="q" role="combobox"></form>';
const card = (n, date = 'Vor 1 T.', text = 'Gratis Kaffee #wien') =>
  '<article><div><a href="' + path(n) + '?untrusted=1">Video</a></div>'
  + '<div data-e2e="search-card-desc"><div data-e2e="search-card-video-caption">' + text + '</div>'
  + '<p data-e2e="search-card-user-unique-id">cafe.fixture</p><div class="DivTimeTag">' + date + '</div></div></article>';
const cards = (count, make) => Array.from({ length: count }, (_, n) => make(n)).join('');
function original(videoId, overrides = {}) {
  const item = { id: videoId, author: 'cafe.fixture', privateItem: false, desc: 'Original caption',
    createTime: +now / 1000 - 3600, ...overrides };
  return '<script type="application/json" id="SIGI_STATE">' +
    JSON.stringify({ ItemModule: { [videoId]: item } }) + '</script>';
}

let browser;
before(async () => {
  browser = await chromium.launch({ headless: true, args: ['--host-resolver-rules=MAP * ~NOTFOUND'] });
});
after(async () => browser?.close());

async function scan(t, grid, options = {}, handlers = {}) {
  const context = await browser.newContext({ offline: true, serviceWorkers: 'block' });
  const calls = [], progress = [];
  try {
    await context.route('**/*', route => {
      const { origin: host, pathname, searchParams } = new URL(route.request().url());
      if (host !== origin) return route.abort();
      calls.push(pathname);
      if (handlers[pathname]) return route.fulfill(handlers[pathname]);
      let body;
      if (pathname === '/foryou') body = form;
      else if (pathname === '/search') body = form + '<main>' + grid(searchParams.get('q')) + '</main>';
      else if (pathname.startsWith('/@cafe.fixture/video/')) body = original(pathname.split('/').at(-1));
      else return route.abort();
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body });
    });
    const page = await context.newPage();
    t.mock.method(page, 'waitForTimeout', async () => options.duringWait?.(page));
    const result = await collectTikTokBrowserEvidence(page, {
      keywords: ['kaffee'], now, maxPosts: 99, maxQueries: 99, timeoutMs: 2000, settleMs: 0,
      previewFirst: true, onProgress: counts => progress.push(counts), ...options,
    });
    return { result, calls, progress };
  } finally { await context.close(); }
}

test('1,200 distinct previews across queries select at most 16 best originals, including the final ID', async t => {
  // The second grid repeats one ID with a different handle. The 26th grid
  // reaches the cap on its first card. No later preview should be selected.
  const keywords = Array.from({ length: 48 }, (_, n) => 'wien ' + n);
  const { result, calls, progress } = await scan(t, term => {
    const q = Number(term.split(' ')[1]);
    return cards(48, i => {
      const n = q * 48 + i + (q === 0 ? 1 : 0);
      if (q === 1 && i === 0) return card(n).replace('@cafe.fixture', '@renamed.fixture');
      return card(n, 'Vor 1 T.', n >= 1185 ? 'Gratis Kaffee #wien' : 'Rezept');
    });
  }, { keywords });
  assert.equal(result.stop, null);
  assert.equal(result.previewCount, 1200);
  assert.equal(result.recentLocalOfferCount, 16);
  assert.equal(result.queryCount, 26);
  assert.equal(result.videoCount, 16);
  assert.deepEqual(progress[1], { queryCount: 2, previewCount: 95 });
  assert.deepEqual(progress.at(-1), { queryCount: 26, previewCount: 1200 });
  assert.deepEqual(calls, ['/foryou', ...Array(26).fill('/search'), ...Array.from({ length: 16 }, (_, i) => path(1185 + i))]);
  assert.equal(result.posts.length, 16);
  assert.ok(result.posts.every(row => row.caption === 'Original caption' && !row.url.includes('?')));
});

test('skip known IDs and old cards, ignore malformed previews, and retain only exact public originals', async t => {
  const { result, calls } = await scan(t, () => '<div hidden>' + card(100) + '</div>'
    + card(101, '') + card(102, 'Vor 1 T.', '') + card(103).replace('/@', 'https://foreign.invalid/@')
    + card(104).replace('cafe.fixture</p>', '</p>') + card(1) + card(1)
    + cards(47, i => card(i + 2, i < 4 ? 'Vor 1 T.' : 'Vor 12 T.')),
  { skipVideo: url => url === origin + path(1) }, {
    [path(2)]: { status: 404, body: 'Removed' },
    [path(3)]: { contentType: 'text/html', body: original(id(3), { privateItem: true }) },
    [path(4)]: { contentType: 'text/html', body: original(id(400)) },
  });
  assert.equal(result.stop, null);
  assert.equal(result.previewCount, 48);
  assert.equal(result.staleCount, 43);
  assert.equal(result.previouslyChecked, 1);
  assert.deepEqual(calls, ['/foryou', '/search', path(2), path(3), path(4), path(5)]);
  assert.deepEqual(result.posts.map(row => row.url), [origin + path(5)]);
  assert.deepEqual(result.errors.map(row => row.reason), ['original-removed', 'public-original-unverified', 'public-original-unverified']);
});

for (const kind of ['429', 'login']) {
  test('a ' + kind + ' during a scroll stops before another search or original', async t => {
    const endpoint = '/api/search/general/full/';
    const event = kind === '429' ? 'await fetch("' + endpoint + '")'
      : 'document.querySelector("main").insertAdjacentHTML("beforeend",\'<form><input type="password"></form>\')';
    const { result, calls } = await scan(t, () => card(1)
      + '<script>document.querySelector("article a").scrollIntoView = async () => {'
      + event + '; document.querySelector("main").insertAdjacentHTML("beforeend",' + JSON.stringify(card(2)) + '); }</script>',
    { keywords: ['kaffee', 'pizza'] }, { [endpoint]: { status: 429, headers: { 'Retry-After': '172800' }, body: 'Wait' } });
    assert.deepEqual(calls, ['/foryou', '/search', ...(kind === '429' ? [endpoint] : [])]);
    assert.equal(result.stop.reason, kind === '429' ? 'search-response-refused' : 'login-wall');
    if (kind === '429') assert.equal(result.stop.nextRetryAt, '2026-12-16T12:00:00.000Z');
    assert.deepEqual(result.posts, []);
  });
}

test('a missing next control finishes only the confirmed grid with no further search', async t => {
  const { result, calls } = await scan(t, () => cards(48, i => card(i))
    + '<script>document.querySelector("input[type=search]").remove()</script>',
  { keywords: ['kaffee', 'pizza', 'tee'], maxPosts: 1, timeoutMs: 650 });
  assert.equal(result.stop, null);
  assert.equal(result.previewCount, 48);
  assert.equal(result.queryCount, 1);
  assert.deepEqual(result.errors.map(row => row.reason), ['normal-search-controls-unavailable']);
  assert.equal(result.posts.length, 1);
  assert.deepEqual(calls, ['/foryou','/search',path(0)]);
});

test('a late login wall during spacing blocks the first original after a lost control', async t => {
  const { result, calls } = await scan(t, () => cards(48, i => card(i))
    + '<script>document.querySelector("input[type=search]").onclick=()=>{window.lostControl=true}</script>', {
    keywords: ['kaffee','pizza'], maxPosts: 1, timeoutMs: 650,
    duringWait: page => page.evaluate(() => {
      if (window.lostControl) document.body.insertAdjacentHTML('beforeend', '<form><input type="password"></form>');
    }),
  });
  assert.equal(result.stop?.reason, 'login-wall');
  assert.deepEqual(calls, ['/foryou','/search']);
});

for (const kind of ['login','changed-url','modal','lost-account','429']) {
  test('a missing search control must not continue through ' + kind, async t => {
    const endpoint = '/api/search/general/full/';
    const events = {
      login: 'document.querySelector("form").hidden=false;document.querySelector("form input").type="password"',
      'changed-url': 'history.replaceState({},"","/search?q=other")',
      modal: 'document.body.insertAdjacentHTML("beforeend","<dialog open>Wait</dialog>")',
      'lost-account': 'document.querySelector("nav").remove()',
      '429': 'fetch("' + endpoint + '")',
    };
    const { result, calls } = await scan(t, () => cards(48, i => card(i))
      + '<script>document.querySelector("input[type=search]").onclick=()=>{' + events[kind] + '}</script>',
    { keywords: ['kaffee','pizza'], maxPosts: 1, timeoutMs: 650 },
    { [endpoint]: { status: 429, headers: { 'Retry-After': '172800' }, body: 'Wait' } });
    assert.ok(result.stop);
    if (kind === 'modal' || kind === 'changed-url') {
      assert.equal(result.stop.control, 'fill-search');
      assert.equal(result.stop.detail, kind === 'modal' ? 'visible-dialog' : 'previous-search-changed');
      assert.deepEqual(result.pendingOriginals, [{ url: origin + path(0), at: +now }]);
      assert.equal(result.recentLocalOfferCount, 48);
    } else assert.equal(result.pendingOriginals, undefined);
    if (kind === '429') assert.equal(result.stop.nextRetryAt, '2026-12-16T12:00:00.000Z');
    assert.equal(result.queryCount, 1);
    assert.deepEqual(calls, ['/foryou','/search', ...(kind === '429' ? [endpoint] : [])]);
    assert.equal(result.videoCount, 0);
    assert.deepEqual(result.posts, []);
  });
}

test('only recent public video URLs are queued and they share the original cap after a verified search', async t => {
  const valid = { url: origin + path(85), at: +now - 1000 };
  const pendingOriginals = [valid, { ...valid, url: origin + path(86), at: +now - 86400000 },
    { ...valid, url: origin + path(87) + '?tracking=1' }, { ...valid, url: origin + path(88), at: +now + 1 },
    { ...valid, url: origin + path(89).replace('cafe.fixture','freefinder.at') },
    { ...valid, url: valid.url.replace('cafe.fixture','renamed') }, { ...valid, caption: 'old caption' }];
  assert.deepEqual(pendingTikTokOriginals(pendingOriginals, now), [valid]);
  const { result, calls } = await scan(t, () => cards(48, i => card(i)), { maxPosts: 2, pendingOriginals });
  assert.deepEqual(calls, ['/foryou','/search',path(85),path(0)]);
  assert.equal(result.resumedOriginals, 1);
  assert.equal(result.posts.length, 2);
  assert.equal(result.posts[0].caption, 'Original caption');
});

test('reject ambiguous search URL even when its visible cards look usable', async t => {
  const { result, calls } = await scan(t, () => card(1)
    + '<script>history.replaceState({}, "", "/search?q=kaffee&q=other")</script>');
  assert.equal(result.stop.reason, 'search-page-mismatch');
  assert.deepEqual(calls, ['/foryou', '/search']);
  assert.equal(result.previewCount, 0);
});

test('changing query before replacing a full old grid does not lose the new results', async t => {
  const first = cards(48, i => card(i, '2026-10-28'));
  const second = cards(48, i => card(48 + i));
  const { result, calls } = await scan(t, term => term === 'first' ? first : first
    + '<script>setTimeout(() => {document.querySelector("main").innerHTML=' + JSON.stringify(second) + '}, 200)</script>',
  { keywords: ['first', 'second'], maxPosts: 1 });
  assert.equal(result.stop, null);
  assert.equal(result.previewCount, 96);
  assert.equal(result.staleCount, 48);
  assert.deepEqual(calls, ['/foryou', '/search', '/search', path(48)]);
});

test('reuse the open search input without toggling it shut or filling another combo', async t => {
  const active = form.replace(' hidden>', '>').replace('hidden=false', 'hidden=true')
    + '<input role="combobox" name="unrelated" oninput="document.querySelector(\'nav\').remove()">';
  const { result, calls } = await scan(t, () => cards(60, i => card(i)), { maxPosts: 1 },
    { '/foryou': { contentType: 'text/html', body: active } });
  assert.equal(result.stop, null);
  assert.equal(result.previewCount, 60);
  assert.deepEqual(calls, ['/foryou', '/search', path(0)]);
});

test('an unrelated input, ambiguous search or changed value never submits', async t => {
  for (const extra of ['<input role="combobox" name="other">',
    '<input name="q" role="combobox"><input name="q" role="combobox">',
    '<input name="q" role="combobox" oninput="this.value=123">']) {
    const { result, calls } = await scan(t, () => '', { timeoutMs: 550 }, {
      '/foryou': { contentType: 'text/html', body: form.split('<input')[0] + '<form action="/search">' + extra + '</form>' },
    });
    assert.equal(result.stop?.reason, 'normal-search-controls-unavailable');
    assert.deepEqual(calls, ['/foryou']);
  }
});

test('search opener cannot submit a different form or a POST even if it reveals a single combo', async t => {
  for (const attrs of ['action="/other"', 'action="https://example.com/search"', 'action="/search" method="post"']) {
    const { result, calls } = await scan(t, () => '', { timeoutMs: 550 }, {
      '/foryou': { contentType: 'text/html', body: form.replace('action="/search"', attrs) },
    });
    assert.equal(result.stop?.reason, 'normal-search-controls-unavailable');
    assert.deepEqual(calls, ['/foryou']);
  }
});

test('a passive overlay may disappear on its own before the next verified search',async t=>{
  const {result,calls,progress}=await scan(t,term=>cards(48,i=>card(i+(term==='pizza'?48:0)))
    +(term==='kaffee'?'<script>window.showPanel=true</script>':''),{
    keywords:['kaffee','pizza'],maxPosts:1,duringWait:page=>page.evaluate(()=>{
      if (!window.showPanel) return;
      window.showPanel=false;
      document.body.insertAdjacentHTML('beforeend','<dialog open>private fixture text</dialog>');
      setTimeout(()=>document.querySelector('dialog').remove(),420);
    }),
  });
  assert.equal(result.stop,null);
  assert.equal(result.previewCount,96);
  assert.equal(calls.filter(s=>s==='/search').length,2);
  assert.ok(progress.some(p=>p.dialog==='other'));
  assert.doesNotMatch(JSON.stringify(progress),/private fixture/);
});

test('visible verification in a dialog stops both search and video checks',async t=>{
  const {result,calls}=await scan(t,()=>cards(48,i=>card(i))+'<dialog open>CAPTCHA</dialog>',
    {keywords:['kaffee','pizza'],maxPosts:1});
  assert.equal(result.stop?.reason,'access-challenge');
  assert.ok(Date.parse(result.stop.nextRetryAt)>+now);
  assert.deepEqual(calls,['/foryou','/search']);
});

test('after a real pause only links survive for the next slot, still within the original cap',async t=>{
  const hour=3600000,at=+now-33*hour;
  const links=Array.from({length:15},(_,i)=>({url:origin+path(90+i),at}));
  const resumeAfter=new Date(+now-8*hour).toISOString();
  assert.equal(pendingTikTokOriginals(links,now).length,0);
  assert.equal(pendingTikTokOriginals(links,now,new Date(+now+hour).toISOString()).length,0);
  assert.equal(pendingTikTokOriginals(links,new Date(at+48*hour),resumeAfter).length,0);
  const {result}=await scan(t,()=>cards(48,i=>card(i)),{maxPosts:16,pendingOriginals:links,resumeAfter});
  assert.equal(result.stop,null);
  assert.equal(result.resumedOriginals,8);
  assert.equal(result.videoCount,16);
  assert.deepEqual(result.remainingOriginals,links.slice(8));
  assert.equal(result.posts[0].caption,'Original caption');
});

test('private index can break a tie only between verified grid URLs inside the existing cap', async t => {
  const priority = { names: new Set(), urls: new Set([origin+path(40), origin+path(97)]) };
  const { result, calls } = await scan(t, () => cards(48, i => card(i)), { maxPosts: 2, priority });
  assert.equal(result.videoCount, 2);
  assert.deepEqual(calls, ['/foryou','/search',path(40),path(0)]);
  assert.ok(result.posts.every(row => row.caption === 'Original caption'));
});
