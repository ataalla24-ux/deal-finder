import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';

function fixture(pageSize = Infinity) {
  const values = new Map();
  const env = { COMMUNITY_SYNC_TOKEN: 'offline-community-test', REFERRAL_KV: {
    get: async (key, type) => Array.isArray(key)
      ? new Map(key.map(id => [id, JSON.parse(values.get(id) || 'null')]))
      : type === 'json' ? JSON.parse(values.get(key) || 'null') : values.get(key) || null,
    put: async (key, value) => values.set(key, value),
    list: async ({prefix='', limit=1000, cursor='' } = {}) => {
      const all = [...values.keys()].filter(name=>name.startsWith(prefix));
      const start = Number(cursor || 0), end = start+Math.min(pageSize,limit);
      return { keys:all.slice(start,end).map(name=>({name})), list_complete:end>=all.length, cursor:String(end) };
    },
  } };
  const call = (body, route = '/api/deals/submissions', headers = {}) => worker.fetch(new Request(`https://test${route}`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
  }), env);
  const pending = () => worker.fetch(new Request('https://test/api/deals/submissions/admin/pending', {
    headers: { authorization: 'Bearer offline-community-test' },
  }), env);
  return { values, call, pending, env };
}

const draft = { brand: 'Testlokal', title: '1+1 Pizza gratis', distance: 'Testgasse 1, 1010 Wien',
  description: 'Nur vor Ort.', expires: '12.10.2026, 12:00 bis 14.10.2026, 15:00 Uhr',
  url: '', submittedFrom: 'android-native-free-submit' };

test('manual offer without link is queued with date and address unchanged', async () => {
  const { call, values } = fixture();
  const response = await call(draft);
  assert.equal(response.status, 201);
  const saved = [...values.values()].map(value => JSON.parse(value)).find(value => value.title === draft.title);
  assert.equal(saved.url, '');
  assert.equal(saved.distance, draft.distance);
  assert.equal(saved.expires, draft.expires);
  assert.equal(saved.status, 'pending');
});

test('manual required fields and invalid supplied links fail without writes', async () => {
  const { call, values } = fixture();
  for (const field of ['brand', 'title', 'distance']) assert.equal((await call({ ...draft, [field]: '' })).status, 400);
  for (const url of ['javascript:alert(1)', 'bad link', [], 42]) assert.equal((await call({ ...draft, url })).status, 400);
  assert.equal(values.size, 0);
});

test('social link-only import still reaches enrichment, no link alone cannot', async () => {
  const { call } = fixture();
  assert.equal((await call({ url: 'https://www.instagram.com/p/test/', submittedFrom: 'ios-share-extension' })).status, 201);
  assert.equal((await call({ url: '', submittedFrom: 'ios-share-extension' })).status, 400);
});

test('a repeat URL does not reveal the earlier private draft', async () => {
  const { call } = fixture();
  const url = 'https://www.instagram.com/p/test/';
  assert.equal((await call({ ...draft, url })).status, 201);
  for (const endpoint of ['/api/deals/submissions', '/api/deals/submit']) {
    const response = await call({ ...draft, url }, endpoint);
    const body = await response.json();
    assert.equal(body.alreadyQueued, true);
    assert.equal(body.submission, undefined);
    assert.doesNotMatch(JSON.stringify(body), /Testgasse|Nur vor Ort/);
  }
});

test('observed repeated placeholder combinations never write or dispatch, including legacy route', async () => {
  const { call, values } = fixture();
  for (const [brand, title, distance, expires] of [
    ['fnijqz', 'mwfffn', 'zzqlyx', 'qynovx'],
    ['tpkmbw', 'sxgtow', 'gzkzof', 'jytiul'],
  ]) {
    const payload = { ...draft, brand, title, distance, expires };
    for (const route of ['/api/deals/submissions', '/api/deals/submit']) {
      assert.equal((await call(payload, route)).status, 400);
      assert.equal((await call({ ...payload, brand: ` ${brand.toUpperCase()} ` }, route)).status, 400);
      assert.equal((await call({ ...payload, url: `https://${expires}/` }, route)).status, 400);
    }
  }
  assert.equal(values.size, 0);
});

test('real short offers and OnePlus users are not blocked by the placeholder safeguard', async () => {
  const { call } = fixture();
  const headers = { 'user-agent': 'Dalvik/2.1.0 (Linux; U; Android 11; OnePlus8Pro Build/QKR1.191246.002)' };
  for (const title of ['1 € Wrap', 'Pizza', 'KFC', 'NDLS']) {
    assert.equal((await call({ ...draft, title }, '/api/deals/submissions', headers)).status, 201);
  }
  assert.equal((await call({ ...draft, brand: 'fnijqz' })).status, 201);
  assert.equal((await call({ ...draft, title: 'mwfffn' })).status, 201);
});

test('full shared caption survives storage, response and admin intake beyond 500 characters', async () => {
  for (const route of ['/api/deals/submissions', '/api/deals/submit']) {
    const { call, pending, values } = fixture();
    const description = `${'Alle Bedingungen bleiben erhalten. '.repeat(40)}Nur am 07.11.2026, 12 bis 21 Uhr. Ettenreichgasse 9, 1100 Wien.`;
    assert.ok(description.length > 500 && description.length < 6000);
    const response = await call({ ...draft, description, submittedFrom: 'ios-share-extension',
      url: 'https://www.instagram.com/reel/test/' }, route);
    assert.equal(response.status, 201);
    assert.equal((await response.json()).submission.description, description);
    const saved = [...values.values()].map(value => JSON.parse(value)).find(value => value.title === draft.title);
    assert.equal(saved.description, description);
    const intake = await (await pending()).json();
    assert.equal(intake.ok, true);
    assert.equal(intake.submissions[0].description, description);
  }
});

test('community caption size remains bounded at 6000 characters on input and output', async () => {
  const { call, pending } = fixture();
  const description = 'A'.repeat(7000);
  const response = await call({ ...draft, description });
  assert.equal(response.status, 201);
  assert.equal((await response.json()).submission.description, 'A'.repeat(6000));
  assert.equal((await (await pending()).json()).submissions[0].description.length, 6000);
});

const menu = 'https://restaurant.example/coupons';

test('five distinct coupons on one page, still five after cross-client retries', async()=>{
  const {call,values}=fixture(2);
  const titles=['2 Backfisch-Baguettes kalt oder heiß: 1+1 gratis','2 Fish & Chips normal: Mehr als 22 % Rabatt',
    'Lachsfilet, Beilage, 1 Softdrink 0,2l: mehr als 27% (Coupon)','Garnelen-Box normal: Mehr als 19 % Rabatt',
    '2 Alaska-Seelachsfilets gebacken & Beilage: 1+1 gratis'];
  for(const title of titles) assert.equal((await call({...draft,title,url:menu})).status,201,title);
  for(const title of titles) {
    const response=await call({...draft,title:'JETZT '+title.toUpperCase().replace('1+1','2 für 1')+'!!!',
      description:'Nur vor Ort. Jetzt testen!',url:menu+'?utm_source=app#new'},'/api/deals/submit');
    assert.equal(response.status,200,title);
    const body=await response.json();
    assert.equal(body.alreadyQueued,true,title);
    assert.equal(body.submission,undefined);
  }
  assert.equal(values.size,5);
});

test('a bare link never hides a detailed coupon. Distinguish explicit dates, branches and conditions without arbitrary text variants',async()=>{
  const {call,values}=fixture();
  const offer={...draft,url:menu,expires:'2027-01-05',description:'Ab 10 Euro Mindestumsatz'};
  assert.equal((await call({url:menu})).status,201);
  assert.equal((await call(offer)).status,201);
  for(const extra of [{distance:'Testgasse 2, 1010 Wien'}, {expires:'2027-01-06'}, {description:'Ab 20 € Mindestumsatz'}])
    assert.equal((await call({...offer,...extra})).status,201);
  for(const input of [{url:menu},{...offer,expires:'05.01.2027'},{...offer,title:'1 + 1 PIZZA gratis!!',logo:'123'},
      {...offer,description:'Ab 10 € Mindestumsatz. Super Aktion!'}, {...offer,brand:'Neuer Name'},{...offer,title:'Tipp'}])
    assert.equal((await (await call(input)).json()).alreadyQueued,true);
  assert.equal(values.size,5);
  assert.equal((await call({...offer,url:menu+'?product=1'})).status,201);
});

test('duplicate lookup traverses all private pages, suppresses queued offers, ignores rejected and expired offers',async()=>{
  const {call,values}=fixture(80);
  const row={...draft,url:menu,status:'queued',submittedAt:Date.now()-50};
  for(let i=0;i<201;i++) values.set('deal:submission:'+i,JSON.stringify({...row,id:String(i),url:menu+'?k='+i}));
  const key='deal:submission:last';
  values.set(key,JSON.stringify({...row,id:'last'}));
  const result=await (await call(row)).json();
  assert.equal(result.alreadyQueued,true);
  assert.equal(result.slackDeliveryPending,false);
  assert.equal(result.intakeTriggered,false);
  values.set(key,JSON.stringify({...row,id:'last',status:'rejected'}));
  values.set('deal:submission:old',JSON.stringify({...row,id:'old',submittedAt:Date.now()-15*86400000}));
  assert.equal((await call(row)).status,201);
});

test('burst guard rejects excessive new variants without revealing private drafts or suppressing genuine retries',async()=>{
  const {call,values}=fixture();
  for(let i=0;i<20;i++) assert.equal((await call({...draft,url:menu,title:'1+1 Pizza '+i})).status,201);
  const denied=await call({...draft,url:menu,title:'1+1 Burger'});
  assert.equal(denied.status,429);
  assert.doesNotMatch(await denied.text(),/Pizza|Testgasse/);
  assert.equal((await (await call({...draft,url:menu,title:'1+1 Pizza 19'})).json()).alreadyQueued,true);
  assert.equal(values.size,20);
});

test('the free merchant path stays private, requires reviewable facts and never purchases or approves a placement',async()=>{
  const {call,values}=fixture();
  const offer={...draft,submittedFrom:'merchant-editorial-web',url:menu,type:'bogo',campaignId:'ignore',approved:true};
  for(const field of ['title','brand','distance','url','description'])
    assert.equal((await call({...offer,[field]:''})).status,400);
  for(const url of ['http://test.example','https://user:test@restaurant.example/coupon'])
    assert.equal((await call({...offer,url})).status,400);
  assert.equal(values.size,0);
  assert.equal((await call(offer)).status,201);
  const saved=JSON.parse([...values.values()][0]);
  assert.equal(values.size,1);
  assert.equal(saved.status,'pending');
  assert.equal(saved.campaignId,undefined);
  assert.equal(saved.approved,undefined);
});

test('private cursor mode survives an empty filtered page without changing legacy order or exposing request metadata',async()=>{
  const {values,env,pending}=fixture(1);
  for(const [id,status] of [['old','pending'],['middle','queued'],['new','pending']]) {
    values.set('deal:submission:'+id,JSON.stringify({...draft,id,status,ipHint:'private',
      submittedAt:Date.now()-(id==='old'?2000:1000)}));
  }
  const route='https://test/api/deals/submissions/admin/pending?limit=100&status=pending&pages=1';
  const page=async cursor=> (await worker.fetch(new Request(route+'&cursor='+cursor,
    {headers:{authorization:'Bearer offline-community-test'}}),env)).json();
  assert.equal((await worker.fetch(new Request(route),env)).status,401);
  const first=await page(''), empty=await page(first.nextCursor), last=await page(empty.nextCursor);
  assert.deepEqual(empty.submissions,[]);
  assert.deepEqual([first,last].map(r=>r.submissions[0].id),['old','new']);
  assert.doesNotMatch(JSON.stringify(first),/ipHint|private/);
  assert.equal(last.nextCursor,'');
  const legacy=await (await pending()).json();
  assert.deepEqual(legacy.submissions.map(r=>r.id),['new','old']);
  assert.equal(legacy.nextCursor,undefined);
});
