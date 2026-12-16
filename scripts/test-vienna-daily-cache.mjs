import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { dailyCache } from '../scraper/vienna-daily-cache.js';
import { merchantPageObservation } from '../scraper/merchant-offer-discovery.js';

const start = new Date('2026-12-14T22:59:50.000Z');
const at = n => new Date(+start+n*86400000);
const stamp = start.toISOString();
const url='https://elfenhaus.at/';
const merchant={website:url,name:'Elfenhaus',address:'Praterstraße 12',postcode:'1020',id:'node/3',
  sourceUrl:'https://www.openstreetmap.org/node/3',observedAt:at(-1).toISOString(),kind:'restaurant'};
const task={url,homepageMerchant:merchant};
const profile='https://www.instagram.com/elfenhaus/';
const plain='<main>Willkommen im Elfenhaus in Wien.</main><footer><a href="'+profile+'">Instagram</a></footer>';
const html=(body=plain,headers={etag:'"site-v1"'})=>({url,status:200,body,headers:{'content-type':'text/html; charset=UTF-8',...headers}});
const unchanged={url,status:304,headers:{}};
function row(extra={}) {
  const clean={status:'ok',checkedAt:stamp,lastSuccessfulAt:stamp,policyVersion:2,handles:['elfenhaus'],offerUrls:[],
    homepageDeals:[],coverageLinkEvidence:{pageUrl:url,basis:'same-merchant-host-response',observedAt:stamp,
      handles:['elfenhaus'],offerUrls:[],socialLinks:{instagram:[profile]}},...extra};
  return {...clean,...merchantPageObservation(clean)};
}
const init=(args={})=>dailyCache({now:start,task,...args});
const recorded=(page=html(),state=row(),opts={})=>init(opts).record(page,state);
const next=(previous,args={})=>init({previous,now:at(1),...args});
function miss(previous,options={}) {
  const cache=next(previous,options);
  assert.deepEqual(cache.validators,{});
  assert.equal(cache.reuse(unchanged),null);
  assert.equal(cache.reuse(html()),null);
}

test('exact UTF-8 bytes bind the parsed negative result; identical 200 confirms links and rotates validators',()=>{
  const prior=recorded();
  assert.equal(prior.dailyCache.html,createHash('sha256').update(plain).digest('hex'));
  assert.ok(!JSON.stringify(prior).includes('Willkommen'));
  const cache=next(JSON.parse(JSON.stringify(prior)));
  assert.deepEqual(cache.validators,{'if-none-match':'"site-v1"'});
  const result=cache.reuse(html(plain,{etag:'"fresh"'}));
  assert.equal(result.coverageLinkEvidence.observedAt,at(1).toISOString());
  assert.equal(result.unchangedChecks,1);
  assert.equal(result.dailyCache.at,stamp);
  assert.equal(prior.coverageLinkEvidence.observedAt,stamp);
  assert.equal(result.etag,'"fresh"');
  assert.equal(cache.reuse(html(plain+' ')),null);
  assert.equal(cache.reuse(html(plain.replace('Elfenhaus','Älfenhaus'))),null);
  const noTag=cache.reuse(html(plain,{}));
  assert.deepEqual(next(noTag,{now:at(2)}).validators,{});
  assert.equal(next(noTag,{now:at(2)}).reuse(unchanged),null);
  assert.ok(next(noTag,{now:at(2)}).reuse(html()));
});

test('304 renews access only and never extends the seven-day full parse deadline',()=>{
  let prior=recorded();
  for(let i=1;i<7;i++) {
    prior=next(prior,{now:at(i)}).reuse(unchanged);
    assert.equal(prior.checkedAt,at(i).toISOString());
    assert.equal(prior.lastSuccessfulAt,prior.checkedAt);
    assert.equal(prior.coverageLinkEvidence.observedAt,stamp);
    assert.equal(prior.dailyCache.at,stamp);
  }
  miss(prior,{now:at(7)});
  miss(prior,{now:at(5)});
  miss(recorded(),{now:at(46)});
});

test('only strict entity tags or canonical past Last-Modified can enter request headers',()=>{
  const valid=at(-3).toUTCString();
  const expired=at(2).toUTCString();
  for (const tag of ['bare','*','"a", "b"','"foo"\r\nextra: x','"a b"',23,{},'x'.repeat(500)]) {
    const prior=recorded(html(plain,{etag:tag,'last-modified':valid}));
    assert.equal(prior.etag,undefined);
    assert.deepEqual(next(prior).validators,{'if-modified-since':valid});
    assert.ok(next(prior).reuse(unchanged));
  }
  for(const time of [expired,'tomorrow','2026-12-01',valid+'\r\nbad',valid.replace(/^[a-z]+/i,'XXX')]) {
    const prior=recorded(html(plain,{'last-modified':time}));
    assert.deepEqual(next(prior).validators,{});
    assert.equal(next(prior).reuse(unchanged),null);
  }
  const both=recorded(html(plain,{etag:'W/"site"','last-modified':valid}));
  assert.deepEqual(next(both).validators,{'if-none-match':'W/"site"'});
  assert.equal(next(both).reuse({...unchanged,headers:{etag:'"other"'}}),null);
  assert.equal(next(both).reuse({...unchanged,headers:{'last-modified':expired}}),null);
  assert.equal(next(both).reuse({...unchanged,body:'surprise'}),null);
});

test('changed identity, branch, parsing version, task, URL, link or extracted evidence invalidates reuse',()=>{
  const prior=recorded();
  for(const change of [{name:'Andere'},{id:'node/5'},{sourceUrl:'https://other.at/'},{kind:'bar'},{postcode:'1100'},
    {address:'Praterstraße 112'},{instagram:'other'},{website:url+'other'},{observedAt:at(-2).toISOString()}])
    miss(prior,{task:{...task,homepageMerchant:{...merchant,...change}}});
  for(const change of [{lookup:{}},{asPdf:true},{url:url+'other'},{merchant},{curated:true},{benefitKind:'lunch'},
    {centre:{name:'Elfenhaus',kind:'retail',website:url}},{homepageMerchant:null}]) miss(prior,{task:{...task,...change}});
  for(const change of [{dailyCache:undefined},{dailyCache:{...prior.dailyCache,version:prior.dailyCache.version+1}}, {dailyCache:{...prior.dailyCache,version:1}}, {offerHash:'other'},
    {dailyCache:{...prior.dailyCache,html:'f'.repeat(64)}},{etag:'"changed"'},{validatorUrl:url+'other'},
    {coverageLinkEvidence:{...prior.coverageLinkEvidence,socialLinks:{instagram:[]}}},{handles:['unrelated']},
    {policyVersion:1},{unchangedChecks:8},{checkedAt:at(1).toISOString()}]) miss({...prior,...change});
  assert.ok(next(prior,{task:{...task,checkedAt:stamp,dueAt:+start}}).reuse(unchanged));
  miss({...row(),validatorUrl:url,etag:'"legacy"'});
});

test('pinned supplements require the same merchant, source, proof and reference on record and replay',()=>{
  const supplement={...merchant,researchSource:'verified-search',researchLabel:'Elfenhaus',researchReference:url+'impressum'};
  const args={task:{url,homepageMerchant:supplement},supplement};
  const state=row({researchLabel:supplement.researchLabel,researchReference:supplement.researchReference,researchWebsite:url});
  const prior=recorded(html(),state,args);
  assert.ok(next(prior,args).reuse(unchanged));
  miss(prior);
  for(const change of [{researchSource:'official-brand'},{researchLabel:'Other'},{researchReference:url+'kontakt'}]) {
    const changed={...supplement,...change};
    miss(prior,{supplement:changed,task:{url,homepageMerchant:changed}});
  }
  assert.ok(!recorded(html(),state,{...args,supplement:null}).dailyCache);
  assert.ok(!recorded(html(),{...state,researchReference:url},args).dailyCache);
});

test('deals, hints, partial or failed states and malformed social proof always force full parsing',()=>{
  for(const patch of [{homepageDeals:undefined},{homepageDeals:[{id:'live'}]},{deals:[{id:'live'}]},{retailDeals:[{id:'live'}]},
    {retailHints:1},{retailReview:[{}]},{httpStatus:403},{blocked:true},{status:'deferred'},{retryAt:at(1).toISOString()},
    {reason:'challenge'},{lastSuccessfulAt:null},{coverageLinkEvidence:null},
    ...[{basis:'legacy-homepage-response'},{observedAt:at(-1).toISOString()},{pageUrl:url+'other'},
      {socialLinks:{instagram:['https://www.instagram.com/p/ABC/']}},{socialLinks:{instagram:Array(11).fill(profile)}}]
      .map(value=>({coverageLinkEvidence:{...row().coverageLinkEvidence,...value}}))]) {
    const stored=recorded(html(),row({...patch,validatorUrl:url,etag:'"old"'}));
    assert.equal(stored.dailyCache,undefined);
    assert.equal(stored.etag,undefined);
    miss(stored);
  }
});

test('dynamic promotions and relative deadlines are re-extracted even seconds across Vienna midnight',()=>{
  const tomorrow=new Date(+start+20000);
  for(const snippet of ['heute', 'morgen', 'MONTAG', 'next week', 'von 16:00 bis 18:00', 'ab 2.1.2027',
    'ab 2027-01-02', 'Happy <b>Hour</b>', 'Hap&#112;y-Hour', 'jede Woche', 'Gratis Pizza', 'Brot um 1 &euro;',
    '5&#48;&#37; auf Pizza', '1+1 Kaffee', '<time datetime="2026-12-15">Start</time>', '<img alt="Aktion">',
    '<span hidden>Rabatt</span>','<script type="application/ld+json">{"validFrom":"2026-12-15"}</script>']) {
    const page=html(plain+snippet);
    const saved=recorded(page);
    assert.equal(saved.dailyCache,undefined,snippet);
    assert.equal(next(saved,{now:tomorrow}).reuse(page),null,snippet);
    assert.equal(next(saved,{now:tomorrow}).reuse(unchanged),null,snippet);
  }
});

test('blocked, private, truncated and non-exact responses cannot seed or replay the daily cache',()=>{
  for(const page of [html(''),html('Access Denied'),html('<h1>Just a moment...</h1>'),html('<form>Captcha</form>'),
    html('<h1>Page not found</h1>'),html('X'.repeat(2500001)),html('Malformed \ufffd text'),
    ...[{'cache-control':'private'},{'cache-control':'no-store'},{'content-type':'application/json'},
      {'set-cookie':'private'},{'content-length':'12'},{'content-range':'bytes 0-23/82'},{'retry-after':'90'}].map(h=>html(plain,h)),
    {...html(),status:403},{...html(),status:429},{...html(),url:url+'redirect'},unchanged]) {
    const saved=recorded(page);
    assert.equal(saved.dailyCache,undefined);
    if(page!==unchanged) assert.equal(next(recorded()).reuse(page),null);
  }
  assert.equal(next(recorded()).reuse({...unchanged,url:url+'redirect'}),null);
});

test('offer pages have a separate exact binding; empty retail pages require explicit zero hints',()=>{
  const page={...html(),url:url+'angebote'};
  const offer={url:page.url,merchant};
  const state={status:'ok',checkedAt:stamp,lastSuccessfulAt:stamp,deals:[]};
  Object.assign(state,merchantPageObservation(state));
  const saved=recorded(page,state,{task:offer});
  assert.ok(next(saved,{task:offer}).reuse(page));
  assert.equal(next(saved,{task:{...offer,chainPage:true}}).reuse(page),null);
  const retail={...offer,centre:{name:'Elfenhaus',kind:'retail',website:url,centres:['scs']}};
  const emptyRetail={...state,centrePage:'retail',retailHints:0,retailReview:[],retailDeals:[]};
  assert.ok(recorded(page,emptyRetail,{task:retail}).dailyCache);
  assert.equal(recorded(page,{...emptyRetail,retailHints:1},{task:retail}).dailyCache,undefined);
});
