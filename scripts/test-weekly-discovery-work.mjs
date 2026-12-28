import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {collectorState} from '../scraper/discovery-collector-state.js';
import {loadDiscoveryState} from '../scraper/discovery-work-state.js';
import {stageDiscoveryOutboxes} from '../scraper/discovery-work-handoff.js';
import {flightWork,churchWork} from '../scraper/weekly-discovery-work.js';

const fare=(price,days=3)=>({
  outbound:{departureDate:'2027-01-08',arrivalAirport:{iataCode:'VCE',city:{name:'Venedig'}}},
  inbound:{departureDate:'2027-01-'+String(8+days).padStart(2,'0')},summary:{price:{value:price,currencyCode:'EUR'},tripDurationDays:days},
});
const query={startDate:'2027-01-07',endDate:'2027-01-20',minNights:2,maxNights:6,maxPrice:220,limit:1};
const deal={id:'flight-test',title:'VIE → VCE',url:'https://example.test/booking'};

test('both flight providers register every inbound fare before mapping, pricing, duration, ranking or deduplication',async t=>{
  const original=globalThis.fetch,prior=process.env.KIWI_API_KEY;
  process.env.KIWI_API_KEY='offline';
  t.after(()=>{globalThis.fetch=original;if(prior===undefined)delete process.env.KIWI_API_KEY;else process.env.KIWI_API_KEY=prior;});
  let requests=[];
  globalThis.fetch=async url=>{
    requests.push(url);
    if(url.includes('ryanair'))return Response.json({fares:[fare(35),fare(35),fare(401),fare(63,1),fare(40),{}]});
    return Response.json({currency:'EUR',data:[{route:[{return:0,local_departure:'2027-01-08'},{return:1,local_departure:'2027-01-11'}],
      cityTo:'Venedig',flyTo:'VCE',price:35}]});
  };
  const {searchCheapFlightsFromVienna}=await import('../scraper/flight-finder.js?offline-weekly');
  const checkpoints=[];
  const ledger=collectorState('flights',null,{save:value=>checkpoints.push(structuredClone(value))});
  const baseline=await searchCheapFlightsFromVienna(query);
  const work=flightWork(ledger),actual=await searchCheapFlightsFromVienna({...query,work});
  assert.deepEqual(requests.slice(0,2),requests.slice(2));
  assert.deepEqual(actual.results,baseline.results);
  assert.equal(actual.results.length,1);assert.equal(actual.results[0].provider,'Ryanair');
  assert.equal(checkpoints.at(-1).counts.received,7);assert.equal(checkpoints.at(-1).counts.repeated,1);
  assert.equal(checkpoints.at(-1).counts.pending,6);
  assert.equal(checkpoints.at(-1).counts.closed,0);
  const balance=work.finish(actual.results,[deal]);
  assert.equal(balance.pending,1);assert.equal(balance.awaitingDelivery,1);
  assert.equal(ledger.pending()[0].reason,'verification-required');
  assert.deepEqual(Object.values(ledger.store.decisions).map(d=>d.reason).sort(),
    ['above-flight-price','duplicate-or-below-existing-ranking','duplicate-or-below-existing-ranking','mapped-to-candidate','trip-length']);
  assert.ok(!JSON.stringify(ledger.store).includes('apikey'));
  assert.ok(!Object.hasOwn(deal,'_discoveryWork'));
  const failed=flightWork(collectorState('flights',null,{save:()=>{throw Error('test-persistence-failure');}}));
  await assert.rejects(searchCheapFlightsFromVienna({...query,work:failed}),/test-persistence-failure/);
});

test('missing flight provider content and truncated church evidence stay open',()=>{
  const ledger=collectorState('flights',null);
  const flights=flightWork(ledger);
  flights.receive('Ryanair',null,query);flights.errors([{provider:'Kiwi'}]);
  assert.equal(flights.finish([],[]).pending,2);
  flights.receive('Ryanair',[],query);
  assert.equal(flights.finish([],[]).pending,1);
  const church=collectorState('churches',null),send=churchWork(church);
  send({scope:'s',action:'page',item:{url:'https://example.test',html:'incomplete',partial:true}});
  send({scope:'s',action:'result',deals:[]});
  assert.equal(church.pending()[0].reason,'original-evidence-required');
});

test('Python and dependency-free Node bridge keep the normal three church files, static catalog and source refusals',t=>{
  const root=fs.mkdtempSync(join(tmpdir(),'church-bridge-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const key='aa'.repeat(32);
  fs.writeFileSync(join(root,'package.json'),'{"type":"module"}');
  for(const name of [
    'wien_deals/discovery_checkpoint.py','wien_deals/church_scraper.py','wien_deals/freikirchen_scraper.py',
    'scraper/weekly-discovery-work.js','scraper/discovery-collector-state.js','scraper/discovery-work-state.js',
    'scraper/discovery-archive.js','scraper/discovery-archive-20261228.json',
    'scraper/discovery-work-handoff.js','scripts/discovery-work-publish.mjs','scripts/workflow-preflight-source.mjs',
    'scripts/instagram-rotation-snapshot.mjs']) {
    fs.mkdirSync(join(root,name.split('/')[0]),{recursive:true});
    fs.copyFileSync(new URL('../'+name,import.meta.url),join(root,name));
  }
  const py=String.raw`
from wien_deals import church_scraper as c,freikirchen_scraper as f
c.SOURCES=[c.Source('a','Gemeinde','https://example.test'),c.Source('b','B','https://excluded.test'),c.Source('c','C','https://failure.test')]
def fixture(url):
    if 'failure' in url: raise RuntimeError('unavailable')
    if 'excluded' in url: return '<p>katholische Gemeinde</p>'
    if '/event' in url: return '<p>Events am Samstag mit Workshop</p>'
    return '<p>Gemeinde Freikirche. Sonntag 10:00 Uhr Gottesdienst</p><a href="/events">Info</a>'
c.fetch_url=fixture
c.main()
f.FREECHURCHES=f.FREECHURCHES[:2]
f.scrape_all()
`;
  const result=spawnSync('python3',['-c',py],{cwd:root,timeout:30000,encoding:'utf8',env:{PATH:process.env.PATH,
    PYTHONDONTWRITEBYTECODE:'1',DISCOVERY_STATE_KEY:key,DISCOVERY_STATE_REQUIRED:'1'}});
  assert.equal(result.status,0,result.stderr);
  const churches=loadDiscoveryState('churches',{root,key}),statics=loadDiscoveryState('freikirchen',{root,key});
  assert.equal(churches.counts.received,7);
  assert.equal(churches.queue.length,1);assert.equal(churches.queue[0].reason,'page-unavailable');
  assert.equal(churches.outbox.length,3);assert.equal(statics.outbox.length,2);
  assert.equal(Object.values(churches.decisions).filter(row=>row.reason==='unsupported-church').length,1);
  const staged=stageDiscoveryOutboxes({root,key});
  assert.equal(staged.matched,5);
  for(const file of fs.readdirSync(join(root,'docs'))) {
    const raw=fs.readFileSync(join(root,'docs',file),'utf8');
    assert.doesNotMatch(raw,/_discoveryWork|katholische Gemeinde|failure\.test/);
  }
  for(const file of fs.readdirSync(join(root,'source-state/discovery-work/churches'))) {
    const raw=fs.readFileSync(join(root,'source-state/discovery-work/churches',file),'utf8');
    assert.doesNotMatch(raw,/example\.test|katholische Gemeinde|Gemeinde Freikirche/);
  }
});

test('flight feeds fail closed on malformed responses, preserve valid empties and use stable trip IDs',async t=>{
  const prior=process.env.KIWI_API_KEY;
  delete process.env.KIWI_API_KEY;
  t.after(()=>{if(prior!==undefined)process.env.KIWI_API_KEY=prior;});
  const {searchCheapFlightsFromVienna:search}=await import('../scraper/flight-finder.js?offline-price');
  const {toPendingDeal}=await import('../scraper/flights-vienna-scraper.js');
  const source=t.mock.method(globalThis,'fetch',async()=>Response.json({fares:[]}));
  assert.deepEqual((await search(query)).results,[]);
  for(const payload of [{error:'maintenance'},{fares:{},success:true},{fares:[],success:false}]) {
    source.mock.mockImplementation(async()=>Response.json(payload));
    await assert.rejects(search(query),/Preisliste/);
  }
  const noCurrency=fare(20); delete noCurrency.summary.price.currencyCode;
  const usd=fare(20); usd.summary.price.currencyCode='USD';
  const impossible=fare(20); impossible.inbound.departureDate='2027-02-31';
  const invalid=[null,'',false,true,' ',[],{},-1,0,'0',0.001,'10.20x','1e2'].map(v=>fare(v));
  invalid.push(noCurrency,usd,impossible);
  source.mock.mockImplementation(async()=>Response.json({fares:invalid}));
  await assert.rejects(search(query),/ungültige Flugdaten/);
  const other=fare(35); other.outbound.arrivalAirport.iataCode='BCN';
  const run=async fares=>{
    source.mock.mockImplementation(async()=>Response.json({fares}));
    return (await search({...query,limit:10})).results.map(toPendingDeal);
  };
  const initial=await run([fare(60),other,...invalid,fare('42.10')]);
  const next=await run([fare(30),other]);
  assert.deepEqual(initial.map(d=>d.flight.price.value),[35,42.1]);
  assert.equal(next[0].id,initial[1].id);
  assert.notEqual(next[0].id,next[1].id);
  assert.notEqual(next[0].title,initial[1].title);
});
