import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const pendingUrl = 'https://intake.example.invalid/api/deals/submissions/admin/pending?limit=100&status=pending&pages=1';
const submittedAt = Date.parse('2026-11-30T10:00:00Z');
const submission = (id, extra = {}) => ({ id, submittedAt, url: 'https://unavailable.example.invalid/offer',
  brand: 'Eingereichter Anbieter', title: 'Pizza für 8,50 €', description: 'Nur bei Abholung.\nMit Gutschein.',
  distance: 'Wien', expires: '', ...extra });

function fixture(t, { submissions, previous = [], posts = [], network = 'hang', fault = '', response = {}, pages = {} }) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'community-intake-persistence-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  for (const name of ['scraper', 'scripts', 'sentry']) fs.cpSync(path.join(root, name), path.join(directory, name), { recursive: true });
  fs.copyFileSync(path.join(root, 'package.json'), path.join(directory, 'package.json'));
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(directory, 'node_modules'), 'dir');
  for (const name of ['docs', '.community-internal']) fs.mkdirSync(path.join(directory, name), { mode: 0o700 });
  const write = (name, value) => fs.writeFileSync(path.join(directory, name), JSON.stringify(value), { mode: 0o600 });
  write('docs/instagram-graph-post-evidence.json', { posts });
  write('.community-internal/intake.json', { deals: previous });
  write('response.json', { ok: true, submissions, ...response });
  write('pages.json', pages);
  // Foreign model keys, including a local .env, must not activate extraction.
  fs.writeFileSync(path.join(directory, '.env'), 'OPENAI_API_KEY=offline-dotenv-model\nFIRECRAWL_API_KEY=offline-dotenv-crawler\n');
  const trace = path.join(directory, 'requests.jsonl');
  const preload = path.join(directory, 'offline-network.mjs');
  fs.writeFileSync(preload, `import fs from 'node:fs';
import http from 'node:http'; import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
const record = value => fs.appendFileSync(${JSON.stringify(trace)}, JSON.stringify(value)+'\\n');
http.request = http.get = https.request = https.get = () => { record({forbiddenNativeNetwork:true}); throw Error('Offline test forbids native network'); };
const rename = fs.renameSync;
fs.renameSync = (...args) => { if (${JSON.stringify(fault)} === 'rename' && String(args[1]).endsWith('/intake.json')) throw Error('simulated atomic replacement failure'); return rename(...args); };
syncBuiltinESMExports();
globalThis.fetch = async (url, options={}) => {
  record({url:String(url),method:options.method || 'GET'});
  if(String(url).split('&cursor=')[0]===${JSON.stringify(pendingUrl)} && (!options.method || options.method==='GET')) {
    if(options.headers.Authorization!=='Bearer offline-community-token') throw Error('Missing intake authentication');
    const cursor=new URL(url).searchParams.get('cursor');
    if(cursor) {
      const result=JSON.parse(fs.readFileSync(${JSON.stringify(path.join(directory, 'pages.json'))},'utf8'))[cursor];
      return result ? Response.json(result) : Response.json({ok:false},{status:500});
    }
    return Response.json(JSON.parse(fs.readFileSync(${JSON.stringify(path.join(directory, 'response.json'))},'utf8')));
  }
  if(${JSON.stringify(network)}==='unavailable') throw Error('Offline source is unavailable');
  // A real pending request keeps the process alive. Fail by timeout if any
  // source/model request is accidentally reintroduced before persistence.
  return new Promise(() => setInterval(() => {}, 1000));
};`);
  const run = () => spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, 'scraper/fetch-community-submissions.js'], {
    cwd: directory, encoding: 'utf8', timeout: 5000,
    env: { ...process.env, SENTRY_DISABLED: '1', COMMUNITY_API_BASE: 'https://intake.example.invalid',
      COMMUNITY_SYNC_TOKEN: 'offline-community-token', OPENAI_API_KEY: 'offline-foreign-model',
      FIRECRAWL_API_KEY: 'offline-foreign-crawler', NODE_OPTIONS: '' },
  });
  return { directory, run, write,
    read: () => JSON.parse(fs.readFileSync(path.join(directory, '.community-internal/intake.json'), 'utf8')),
    trace: () => fs.existsSync(trace) ? fs.readFileSync(trace, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [],
  };
}

for (const network of ['hang', 'unavailable']) test(`actual intake persists every saved submission without contacting ${network} sources or models`, t => {
  const rows = [submission('complete'), submission('link-only', { brand: 'Instagram', title: 'Instagram-Deal geteilt',
    description: 'https://www.instagram.com/p/OfflinePost123/', url: 'https://www.instagram.com/p/OfflinePost123/' }),
  submission('expired', { expires: '2020-01-01' }), submission('manual', { url: '', expires: '' })];
  const f = fixture(t, { submissions: rows, network });
  fs.chmodSync(path.join(f.directory, '.community-internal/intake.json'), 0o644);
  const result = f.run();
  assert.equal(result.status, 0, result.stderr + result.stdout + String(result.error || ''));
  assert.deepEqual(f.trace(), [{ url: pendingUrl, method: 'GET' }]);
  assert.deepEqual(f.read().deals.map(row => row.id), rows.map(row => `community:${row.id}`));
  for (const row of f.read().deals) {
    const original = rows.find(value => value.id === row.submissionId);
    assert.equal(row.submittedContent.description, original.description, 'literal submitted conditions are retained separately');
    assert.equal(row.submittedAt, new Date(original.submittedAt).toISOString(), 'no retention refresh');
    assert.equal(row.communityExtraction.requiresReview, true);
    assert.equal(row.communityExtraction.checkedAt, undefined, 'intake is not a fresh source check');
    assert.equal(row.approvedAt, undefined);
    assert.equal(row.imageApprovalRequired, true);
  }
  assert.equal(fs.statSync(path.join(f.directory, '.community-internal/intake.json')).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(path.join(f.directory, '.community-internal')), ['intake.json']);
  const before = f.read().deals;
  const replay = f.run();
  assert.equal(replay.status, 0, replay.stderr);
  assert.deepEqual(f.read().deals, before, 'replay does not rewrite source facts, decisions or timestamps');
});

test('retained exact Graph evidence is optional; corrupt or blocked evidence cannot lose a batch row', t => {
  const rows = [submission('exact', { title: 'Instagram-Deal geteilt', description: 'https://www.instagram.com/p/ExactPost123/',
    url: 'https://www.instagram.com/p/ExactPost123/' }),
  submission('broken', { url: 'https://www.instagram.com/p/BrokenPost123/' }),
  submission('blocked', { url: 'https://www.instagram.com/p/BlockedPost123/' }),
  submission('after-broken')];
  const caption = 'Ciğköfte Wrap für nur 1 €! Nur bei Abholung und solange der Vorrat reicht.';
  const posts = [
    { postKey: 'instagram:ExactPost123', url: rows[0].url, caption, graphAccepted: true },
    { postKey: 'instagram:BrokenPost123', url: rows[1].url, caption: { toString: null }, graphAccepted: true },
    { postKey: 'instagram:BlockedPost123', url: rows[2].url, caption: 'Pizza gratis', blockingReason: 'source-unavailable', graphAccepted: false },
  ];
  const f = fixture(t, { submissions: rows, posts });
  const result = f.run();
  assert.equal(result.status, 0, result.stderr + result.stdout + String(result.error || ''));
  assert.deepEqual(f.trace(), [{ url: pendingUrl, method: 'GET' }]);
  assert.equal(f.read().deals.length, rows.length);
  const [exact, broken, blocked] = f.read().deals;
  assert.equal(exact.description, caption);
  assert.equal(exact.title, 'Ciğköfte Wrap für nur 1 €');
  assert.equal(exact.communityExtraction.sourceStatus, 'graph-evidence');
  assert.equal(broken.title, rows[1].title);
  assert.equal(blocked.title, rows[2].title);
  assert.ok(!blocked.description.includes('Pizza gratis'));
  assert.equal(exact.communityExtraction.checkedAt, undefined);
});

test('existing reviewed, edited and checked draft data survive an API replay unchanged', t => {
  const rows = ['reviewed', 'edited', 'checked'].map(id => submission(id));
  const previous = rows.map((row, index) => ({ id: `community:${row.id}`, submissionId: row.id,
    originSource: 'community-submission', submittedAt: new Date(submittedAt).toISOString(),
    title: 'Bereits geprüfter Titel', description: 'Alle geprüften Bedingungen.', url: row.url,
    submittedContent: { title: 'Früherer Originaltitel', description: 'Unverändertes Original' },
    communityExtraction: { status: 'draft', sourceStatus: 'target-page', checkedAt: '2026-11-29T12:00:00Z', key: 'old-proof' },
    ...(index === 0 ? { approvedAt: '2026-11-29T13:00:00Z', pipelineLifecycle: { manualDecision: 'approved' } }
      : index === 1 ? { editedInSlack: true, slackEditedFields: ['title'], slackTs: '1796000000.000001' } : {}),
  }));
  const f = fixture(t, { submissions: rows, previous });
  const result = f.run();
  assert.equal(result.status, 0, result.stderr + result.stdout + String(result.error || ''));
  assert.deepEqual(f.read().deals, previous);
  assert.deepEqual(f.trace(), [{ url: pendingUrl, method: 'GET' }]);
});

test('first intake creates private storage; malformed optional dates do not abort other submissions or renew retention', t => {
  const rows = [submission('before'), submission('bad-date', { submittedAt: 1e100 }), submission('after')];
  const f = fixture(t, { submissions: rows });
  fs.rmSync(path.join(f.directory, '.community-internal'), { recursive: true });
  const result = f.run();
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.equal(f.read().deals.length, rows.length);
  const broken = f.read().deals.find(row => row.submissionId === 'bad-date');
  assert.equal(broken.submittedAt, '1e+100');
  assert.equal(broken.pubDate, '');
  assert.ok(broken.missingFields.includes('Einreichungszeitpunkt'));
  assert.equal(fs.statSync(path.join(f.directory, '.community-internal')).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(f.directory, '.community-internal/intake.json')).mode & 0o777, 0o600);
  assert.deepEqual(f.trace(), [{ url: pendingUrl, method: 'GET' }]);
});

test('failed atomic replacement and API failure preserve the previous private intake', t => {
  const previous = [{ id: 'community:existing', submissionId: 'existing', title: 'Unverändert' }];
  const f = fixture(t, { submissions: [submission('new')], previous, fault: 'rename' });
  const result = f.run();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /simulated atomic replacement failure/);
  assert.deepEqual(f.read().deals, previous);
  assert.deepEqual(fs.readdirSync(path.join(f.directory, '.community-internal')), ['intake.json']);
  f.write('response.json', { ok: false, error: 'offline failure' });
  const apiFailure = f.run();
  assert.notEqual(apiFailure.status, 0);
  assert.deepEqual(f.read().deals, previous);
  f.write('response.json', { ok: true, submissions: {} });
  const malformed = f.run();
  assert.notEqual(malformed.status, 0);
  assert.deepEqual(f.read().deals, previous, 'a malformed success response cannot empty the private cache');
  f.write('response.json', { ok: true, submissions: [submission('new')] });
  const intakePath = path.join(f.directory, '.community-internal/intake.json');
  fs.writeFileSync(intakePath, '{broken');
  const corruptCache = f.run();
  assert.notEqual(corruptCache.status, 0);
  assert.equal(fs.readFileSync(intakePath, 'utf8'), '{broken', 'corrupt reviewed state is not silently replaced');
});

test('Community intake workflow no longer supplies model or crawler credentials and runs this regression', () => {
  const workflow = fs.readFileSync(path.join(root, '.github/workflows/community-submissions.yml'), 'utf8');
  const intake = workflow.split('- name: Process submissions in private storage')[1];
  assert.doesNotMatch(intake, /OPENAI_API_KEY|FIRECRAWL_API_KEY/);
  assert.match(workflow, /node --test scripts\/test-community-intake-persistence\.mjs/);
});

test('walk private pages through an empty page, retain the oldest draft, never trust a cursor as a URL',t=>{
  const cursor='a+b=/&host=invalid';
  const recent=Array.from({length:100},(_,i)=>submission('row-'+i));
  const f=fixture(t,{submissions:recent,response:{nextCursor:cursor},pages:{
    [cursor]:{ok:true,submissions:[],nextCursor:'two'},
    two:{ok:true,submissions:[recent[99],submission('oldest',{submittedAt:submittedAt-86400000})],nextCursor:''},
  }});
  const result=f.run();
  assert.equal(result.status,0,result.stderr);
  assert.equal(f.read().deals.length,101);
  assert.ok(f.read().deals.some(d=>d.id==='community:oldest'));
  assert.deepEqual(f.trace().map(r=>r.url),[pendingUrl,pendingUrl+'&cursor='+encodeURIComponent(cursor),pendingUrl+'&cursor=two']);
});

test('a broken later page or non-advancing cursor retains the complete prior cache',t=>{
  const previous=[{id:'community:approved',submissionId:'approved',title:'Private review'}];
  for(const pages of [{},{second:{ok:true,submissions:[],nextCursor:'second'}}]) {
    const f=fixture(t,{previous,submissions:[submission('partial')],response:{nextCursor:'second'},pages});
    assert.notEqual(f.run().status,0);
    assert.deepEqual(f.read().deals,previous);
    assert.equal(f.trace().length,2);
  }
});
