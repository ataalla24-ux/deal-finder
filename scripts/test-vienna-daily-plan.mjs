import { test } from 'node:test';
import assert from 'node:assert/strict';
import { districtWebsites } from '../scraper/vienna-district-rotation.js';
import { dailyPlan, reserveDaily, finishDaily, mergeDaily, stableDeals,
  dailyCompletion,recordDailyStart,recordDailyCompletion,sealDailyCompletion,recoverDailyCompletion } from '../scraper/vienna-daily-plan.js';

const hour=3600000;
const start=new Date('2026-12-14T23:10:00Z'); // 00:10 in Vienna
const at=(n,from=start)=>new Date(+from+n*hour);
const stamp=(n,from)=>at(n,from).toISOString();
const blank=()=>({version:1,websites:{},offers:{}});
const host=url=>new URL(url).hostname.replace(/^www\./,'');
const home=i=>'https://restaurant-'+i+'.example/';
const sites=n=>Array.from({length:n},(_,i)=>home(i+1));
const ok=(time,more={})=>({checkedAt:time,status:'ok',policyVersion:2,...more});
const homepageRead=(url,time)=>ok(time,{lastSuccessfulAt:time,homepageDeals:[],
  coverageLinkEvidence:{basis:'same-merchant-host-response',observedAt:time,pageUrl:url,handles:[],offerUrls:[]}});
const base=(urls,now=start)=> {
  const merchants=urls.map((website,i)=>({name:'Restaurant '+host(website),website,kind:'restaurant',
    observedAt:stamp(-12,now),id:'node/'+(i+1),sourceUrl:'https://www.openstreetmap.org/node/'+(i+1)}));
  return {directory:{merchants},homepageMerchants:new Map(merchants.map(r=>[r.website,r])),
    sources:[],powerReport:{},inputs:{},research:{allowed:()=>true}};
};
function prepare(data,ledger,now,state={},offerState={}) {
  const confirmed=mergeDaily(ledger,state,offerState,now);
  const plan=dailyPlan({...data,ledger,now,state,offerState,confirmed});
  return {plan,state,offerState};
}
function run(data,ledger,now) {
  const {plan,state,offerState}=prepare(data,ledger,now);
  assert.ok(!plan.duplicate);
  assert.equal(new Set(plan.tasks.map(t=>host(t.url))).size,plan.tasks.length);
  const claim=reserveDaily(ledger,plan,now);
  assert.equal(claim.report.status,'reserved');
  for(const task of plan.tasks) {
    if(task.merchant) offerState[task.url]=ok(now.toISOString());
    else state[task.url]=homepageRead(task.url,now.toISOString());
  }
  const done=finishDaily(ledger,claim,plan.tasks,state,offerState,{conditional:0,identical:0});
  assert.equal(done.report.status,'completed');
  assert.equal(done.report.run.attempted,plan.tasks.length);
  assert.equal(done.report.run.notStarted,0);
  assert.equal(done.report.run.parsed,plan.tasks.length);
  return {done,plan};
}

test('3,321 independent websites fit one Vienna day in 24 bounded hourly slices with no duplicate pages',()=>{
  const urls=sites(3321),data=base(urls),seen=new Set();
  let ledger=blank();
  for(let i=0;i<24;i++) {
    const {plan,done}=run(data,ledger,at(i));
    assert.equal(plan.localDay,'2026-12-15');
    assert.ok(plan.tasks.length>0 && plan.tasks.length<=(i===0?180:360));
    for(const task of plan.tasks) {
      assert.ok(!seen.has(task.url));
      seen.add(task.url);
    }
    assert.equal(done.report.remaining,urls.length-seen.size);
    assert.equal(done.report.totals.attempted,seen.size);
    assert.equal(done.report.totals.successful,seen.size);
    assert.equal(done.report.readable,seen.size);
    assert.equal(done.unconfirmed.length,0);
    ledger=done;
  }
  assert.equal(ledger.report.totals.runs,24);
  assert.equal(ledger.report.remaining,0);
  assert.deepEqual(seen,new Set(urls));
});

test('missed hours catch up after completed slices today, with no extra reads on an incomplete plan',()=>{
  const data=base(sites(240));
  const {done}=run(data,blank(),at(10));
  assert.equal(done.report.remaining,222);
  assert.equal(prepare(data,done,at(11)).plan.tasks.length,Math.ceil(222/13));
  assert.equal(prepare(data,done,at(14)).plan.tasks.length,Math.ceil(222/3));
  const partial=structuredClone(done);
  partial.report.run.notStarted=1;
  assert.equal(prepare(data,partial,at(14)).plan.tasks.length,Math.ceil(222/10));
  assert.equal(prepare(data,done,at(24)).plan.tasks.length,10);
  const many=base(sites(900)), first=run(many,blank(),at(10));
  assert.equal(prepare(many,first.done,at(14)).plan.tasks.length,180);
});

test('late start and skipped slots respect startup and recovery limits, reporting remaining work truthfully',()=>{
  const data=base(sites(900));
  const a=run(data,blank(),at(20));
  assert.equal(a.plan.tasks.length,180);
  const b=run(data,a.done,at(23));
  assert.equal(b.plan.tasks.length,360);
  assert.equal(b.done.report.remaining,360);
  assert.equal(b.done.report.totals.attempted,540);
  const c=run(data,b.done,at(24));
  assert.equal(c.done.report.day,'2026-12-16');
  assert.equal(c.done.previousDay.remaining,360);
  assert.equal(c.done.report.totals.runs,1);
  assert.equal(c.done.report.readable,c.plan.tasks.length);
});

test('23 and 25 hour local days use distinct physical hours and roll over precisely at Vienna midnight',()=>{
  for(const [date,slots,localDay] of [['2026-03-28T23:10:00Z',23,'2026-03-29'],['2026-10-24T22:10:00Z',25,'2026-10-25']]) {
    const midnight=new Date(date),data=base(sites(125),midnight);
    let ledger=blank();
    const seen=new Set(),periods=new Set();
    for(let i=0;i<slots;i++) {
      const now=at(i,midnight);
      const {plan,done}=run(data,ledger,now);
      assert.equal(done.report.day,localDay);
      periods.add(plan.slot);
      for(const {url} of plan.tasks) {assert.ok(!seen.has(url));seen.add(url);}
      ledger=done;
    }
    assert.equal(seen.size,125);
    assert.equal(periods.size,slots);
    assert.equal(ledger.report.totals.runs,slots);
    const {done}=run(data,ledger,at(slots,midnight));
    assert.equal(done.previousDay.day,localDay);
    assert.notEqual(done.report.day,localDay);
  }
});

test('interrupted reservations block retries and www aliases of uncertain hosts without blocking other hosts',()=>{
  const data=base(sites(48)),initial=blank();
  const {plan}=prepare(data,initial,start);
  const reserved=JSON.parse(JSON.stringify(reserveDaily(initial,plan,start)));
  assert.equal(reserved.unconfirmed.length,plan.tasks.length);
  assert.ok(reserved.unconfirmed.every(key=>/^[a-f0-9]{64}$/.test(key)));
  const duplicate=prepare(data,reserved,at(0.5)).plan;
  assert.equal(duplicate.duplicate,true);
  assert.deepEqual(duplicate.tasks,[]);
  const aliases=plan.tasks.map(t=>'https://www.'+host(t.url)+'/other');
  const next=run(base([...aliases,home(100)]),reserved,at(1));
  assert.deepEqual(next.plan.tasks.map(t=>t.url),[home(100)]);
  assert.equal(next.done.report.held,aliases.length);
  assert.deepEqual(next.done.unconfirmed,reserved.unconfirmed);
  assert.equal(next.done.report.totals.attempted,1);
  assert.equal(next.done.report.unconfirmedHosts,aliases.length);
});

test('only authenticated exact-claim completion evidence releases a host and failures retain the original Retry-After',()=>{
  const legacy='c'.repeat(64);
  const initial={...blank(),unconfirmed:[legacy]};
  const {plan}=prepare(base(sites(160)),initial,start);
  const claim=reserveDaily(initial,plan,start);
  const proof=dailyCompletion(claim);
  const [good,blocked,missing]=plan.tasks;
  assert.ok(missing);
  recordDailyCompletion(proof,good,ok(stamp(0)),{});
  const pause={checkedAt:stamp(0),status:'deferred',httpStatus:429,retryAt:stamp(48),dailyHostUntil:stamp(48)};
  recordDailyCompletion(proof,blocked,pause,{});
  assert.throws(()=>recordDailyCompletion(proof,good,ok(stamp(0)),{}),/Repeated/);
  assert.equal(recoverDailyCompletion(claim,null,at(1)),claim);
  const changed=structuredClone(claim);
  changed.reservation.attempt='3';
  assert.equal(recoverDailyCompletion(changed,proof,at(1)),changed);
  const result=recoverDailyCompletion(claim,proof,at(1));
  assert.equal(result.unconfirmed.length,claim.unconfirmed.length-2);
  assert.ok(result.unconfirmed.includes(legacy));
  assert.deepEqual(result.websites[blocked.url],pause);
  const permitted=mergeDaily(result,{}, {},at(1));
  assert.equal(permitted(good.url),true);
  assert.equal(permitted(blocked.url),false);
  assert.equal(permitted(missing.url),false);
  assert.equal(recoverDailyCompletion(result,proof,at(1)),result);
  const invalid=structuredClone(proof);
  Object.values(invalid.completed)[0].url=missing.url;
  assert.throws(()=>recoverDailyCompletion(claim,invalid,at(1)),/Invalid Vienna/);
  const stale=structuredClone(proof);
  Object.values(stale.completed)[0].row.checkedAt=stamp(-1);
  assert.throws(()=>recoverDailyCompletion(claim,stale,at(1)),/Invalid Vienna/);
  assert.equal(claim.unconfirmed.length,plan.tasks.length+1);
});

test('aliases have one representative, mixed owners never borrow evidence, and one host receives at most one path per hour',()=>{
  const urls=['https://shared.example/zentrum','https://www.shared.example/zentrum/',
    'https://shared.example/west','https://www.shared.example/east','https://second.example/'];
  const data=base(urls);
  data.directory.merchants[1].name='Different Name';
  const state={[urls[0]]:ok(stamp(-24),{offerUrls:['https://shared.example/aktionen']})};
  const {plan}=prepare(data,blank(),at(23),state);
  assert.equal(plan.report.aliases,1);
  assert.equal(plan.report.ambiguous,1);
  assert.equal(plan.report.offersDue,0);
  assert.equal(plan.report.paths,4);
  assert.equal(plan.tasks.filter(t=>host(t.url)==='shared.example').length,1);
  const pair=prepare(base(urls.slice(0,2)),blank(),at(23),{[urls[0]]:ok(stamp(-24))}).plan;
  assert.equal(pair.tasks.length,1);
  assert.equal(pair.tasks[0].url,urls[0]);
  // An unambiguous owner with an observed promotional page gets the same
  // one-host allocation, with its offer ahead of the homepage.
  const promoted=prepare(base(urls.slice(0,2)),blank(),at(23),state).plan;
  assert.deepEqual(promoted.tasks.map(t=>t.url),['https://shared.example/aktionen']);
  const mixed=prepare({...data,homepageMerchants:new Map([...data.homepageMerchants].slice(0,2))},blank(),at(23),state).plan;
  assert.equal(mixed.tasks[0].homepageMerchant,null);
  assert.equal(mixed.report.offersDue,0);
  const already=prepare(data,blank(),at(23),{},{[urls[1]]:ok(stamp(22.8))}).plan;
  assert.equal(already.report.checked,1);
  assert.equal(already.report.readable,1);
  assert.deepEqual(already.tasks.map(t=>t.url),[urls[4]]);
});

test('deferred sites, Power and research holds prevail across aliases, with a different host still schedulable',()=>{
  const data=base(sites(11));
  const alias=n=>'https://www.'+host(home(n))+'/older';
  const pause=(httpStatus,retryAt)=>({status:'deferred',checkedAt:stamp(-48),httpStatus,retryAt});
  const state={[alias(1)]:pause(403,''),[alias(2)]:pause(429,stamp(500)),[home(3)]:pause(503,stamp(60)),
    [alias(4)]:ok(stamp(-1),{dailyHostUntil:stamp(50)}),[alias(5)]:ok(stamp(-1),{retryAt:'bad time'})};
  const offerState={[alias(6)]:pause(401,stamp(80))};
  data.powerReport={sources:[{url:alias(7),cooldown:{reason:'rate-limited',nextRetryAt:stamp(48)},pages:[{url:home(8)}]}]};
  data.inputs={checks:{entries:{abc:{url:alias(9),at:stamp(0),retryAt:stamp(70)}}}};
  data.research.allowed=url=>url!==home(10);
  const {plan}=prepare(data,blank(),at(23),state,offerState);
  assert.deepEqual(plan.tasks.map(r=>r.url),[home(11)]);
  assert.equal(plan.report.held,8);
  assert.equal(plan.report.otherCollector,1);
  assert.equal(plan.report.excluded,1);
});

test('deferred reasons partition unique paths and expose upcoming deadlines without host or raw error data',()=>{
  const data=base(sites(6)),ledger=blank();
  for(const [i,kind] of ['policy-deferred','access-paused','source-unavailable','page-unavailable','transient-source-error'].entries()) {
    ledger.websites[home(i+1)]={checkedAt:stamp(-12),status:'deferred',recoveryVersion:1,
      retryAt:stamp(i===4?15:50),failureKind:kind,reason:'private response detail',httpStatus:i===1?403:0};
  }
  data.inputs={checks:{entries:{abc:{url:home(6),at:stamp(-7)}}}};
  const {plan}=prepare(data,ledger,at(10));
  assert.equal(plan.report.held,6);
  assert.deepEqual(plan.report.heldReasons,{'policy-deferred':1,'access-paused':1,'source-unavailable':1,
    'page-unavailable':1,'transient-source-error':1,'other-source-rule':1});
  assert.equal(plan.report.holdsExpiringToday,1);
  assert.equal(plan.report.earliestHoldExpiry,stamp(15));
  assert.doesNotMatch(JSON.stringify(plan.report),/restaurant-|private response detail/);
  const expired=prepare(data,ledger,at(15)).plan;
  assert.equal(expired.report.held,5);
  assert.equal(expired.report.holdsExpiringToday,0);
  assert.equal(expired.report.recovery.selected,0);
  assert.deepEqual(expired.tasks.map(t=>t.url),[home(5)]);
});

const temporary=()=>({status:'deferred',recoveryVersion:1,failureKind:'transient-source-error',
  consecutiveFailures:1,httpStatus:503,checkedAt:stamp(1),retryAt:stamp(7)});

test('same-day recovery requires a genuine elapsed daily receipt and all active constraints',()=>{
  const data=base(sites(11)),ledger=blank(),state={};
  for(let i=1;i<=10;i++)ledger.websites[home(i)]=temporary();
  state[home(11)]=temporary();
  ledger.websites[home(1)].lastSuccessfulAt=stamp(0);
  ledger.websites[home(2)].consecutiveFailures=2;
  ledger.websites[home(3)].failureKind='access-paused';
  ledger.websites[home(4)].httpStatus=429;
  ledger.websites[home(5)].dailyHostUntil=stamp(15);
  ledger.websites[home(6)].retryAt=stamp(2);
  ledger.websites[home(7)].recoveryVersion=0;
  ledger.websites['https://www.'+host(home(8))+'/']=temporary();
  data.powerReport={sources:[{url:home(9)}]};
  const {plan}=prepare(data,ledger,at(8),state);
  assert.deepEqual(plan.tasks.map(t=>t.url),[home(10)]);
  assert.equal(plan.report.checked,11);
  assert.equal(plan.report.remaining,0);
  assert.equal(plan.report.recovery.selected,1);
});

test('retries leave ordinary work intact and retain the shared hourly host and path ceilings',()=>{
  const data=base(sites(390)),ledger={...blank(),lastSlot:Math.floor(+at(12)/hour)};
  for(let i=1;i<=32;i++)ledger.websites[home(i)]=temporary();
  const earlier=prepare(data,ledger,at(16)).plan;
  assert.equal(earlier.tasks.filter(t=>!t.dailyRetry).length,Math.ceil(358/8));
  assert.equal(earlier.report.recovery.selected,18);
  const late=prepare(data,ledger,at(23)).plan;
  assert.equal(late.tasks.length,360);
  assert.equal(late.report.recovery.selected,2);
  assert.equal(late.report.remaining,358);
  const other=home(1)+'district';
  const shared=prepare(base([home(1),other]),ledger,at(23)).plan;
  assert.deepEqual(shared.tasks.map(t=>t.url),[other]);
  assert.equal(shared.report.recovery.due,1);
  assert.equal(shared.report.recovery.selected,0);
});

test('daily receipts respect newer observations and reject invalid URLs, times, states and broken reservations',()=>{
  const url=home(1),offer=url+'aktionen';
  const ledger={...blank(),websites:{[url]:ok(stamp(-2))},offers:{[offer]:ok(stamp(-1))}};
  const state={[url]:ok(stamp(-1))},offers={[offer]:ok(stamp(-2))};
  mergeDaily(ledger,state,offers,start);
  assert.equal(state[url].checkedAt,stamp(-1));
  assert.equal(offers[offer].checkedAt,stamp(-1));
  const slot=Math.floor(+start/hour);
  for(const patch of [{version:2},{offers:[]},{lastSlot:slot+1},{websites:{[url]:ok(stamp(2))}},
    {websites:{[url]:{status:'other',checkedAt:stamp(-1)}}},{websites:{'https://westfield.com/':ok(stamp(-1))}},
    {lastSlot:String(slot)},{lastSlot:-1},{unconfirmed:['bad-host-hash']},{offers:{[offer]:ok(stamp(-1),{retryAt:'bad time'})}}]) {
    assert.throws(()=>mergeDaily({...blank(),...patch},{},{},start),JSON.stringify(patch));
  }
});

test('partial completion counts conditional, unchanged, new and blocked separately, without treating untouched slots as attempts',()=>{
  const ledger=blank(),now=at(23);
  const {plan,state,offerState}=prepare(base(sites(5)),ledger,now);
  const reservation=reserveDaily(ledger,plan,now);
  const completed=plan.tasks.slice(0,4);
  for(const {url} of completed) state[url]=ok(now.toISOString());
  state[completed[2].url].homepageDeals=[{id:'one'},{id:'two'}];
  state[completed[3].url]={status:'deferred',checkedAt:now.toISOString(),httpStatus:403,failureKind:'access-paused'};
  const done=finishDaily(ledger,reservation,completed,state,offerState,{conditional:1,identical:1});
  assert.equal(done.report.checked,4);
  assert.equal(done.report.readable,3);
  assert.equal(done.report.remaining,1);
  assert.equal(Object.keys(done.websites).length,4);
  assert.deepEqual(done.report.run,{runs:1,attempted:4,successful:3,failed:1,blocked:1,conditional:1,
    identical:1,parsed:1,offerChanges:1,reviewCandidates:2,notStarted:1});
  assert.deepEqual(done.report.totals,done.report.run);
});

test('unchanged merchant terms preserve original timestamps, date and source changes or stale evidence require a fresh candidate',()=>{
  for(const name of ['deals','homepageDeals']) {
    const original={id:'merchant-web-abc',title:'Kaffee gratis',brand:'Jasmin',url:home(1),
      validUntil:'2026-12-19',discoveredAt:stamp(-12),evidence:{checkedAt:stamp(-12),contentHash:'proof',directoryLead:{name:'Jasmin'}}};
    const fresh={...original,discoveredAt:stamp(0),evidence:{...original.evidence,checkedAt:stamp(0)}};
    function observed(old) {
      const row={[name]:[fresh]};
      stableDeals(row,{status:'ok',[name]:[old]},start);
      return row[name][0];
    }
    assert.deepEqual(observed(original),original);
    for(const delta of [{validUntil:'2026-12-20'},{validFrom:'2026-12-17'},{brand:'Another'},{title:'Kaffee zum halben Preis'},
      ...[{checkedAt:stamp(-8*24)},{checkedAt:stamp(1)},{contentHash:'changed'},{directoryLead:{name:'Another'}}]
        .map(patch=>({evidence:{...original.evidence,...patch}}))]) {
      assert.deepEqual(observed({...original,...delta}),fresh);
    }
  }
});

test('a newer successful row in either store cannot override an active Retry-After from the other store',()=>{
  const url=home(1),alias='https://www.'+host(url)+'/other';
  const data=base([url,alias,home(2)]);
  const now=at(23);
  const oldPause={status:'deferred',checkedAt:stamp(-48),httpStatus:429,
    retryAt:stamp(12*24),dailyHostUntil:stamp(12*24)};
  const later=ok(stamp(-12));
  for (const dailyBlocked of [true,false]) {
    const ledger={...blank(),websites:{[url]:dailyBlocked?oldPause:later}};
    const state={[url]:dailyBlocked?later:oldPause};
    const {plan}=prepare(data,ledger,now,state);
    assert.deepEqual(plan.tasks.map(r=>r.url),[home(2)],'active pause in '+(dailyBlocked?'daily':'ordinary')+' state');
    assert.equal(plan.report.held,2);
  }
});

test('centre food pins are checked under the exact reviewed URL without transferring alias evidence',()=>{
  const website='https://www.tenant.example/',alias='https://tenant.example/';
  for(const entry of [website,alias]) {
    const data=base([entry]);
    data.sources=[{website,name:'Tenant',kind:'food'}];
    const {plan}=prepare(data,blank(),at(23));
    assert.equal(plan.tasks.length,1);
    assert.equal(plan.tasks[0].url,website);
    assert.equal(plan.tasks[0].pinnedFood,true);
    assert.equal(Boolean(plan.tasks[0].homepageMerchant),entry===website);
  }
});

test('positive ranking breaks ties without changing allocation, host holds or later coverage',()=>{
  const data=base(sites(24));
  data.inputs.outcomes={bonus:u=>u===home(24)?6:0};
  const {plan,done}=run(data,blank(),start);
  assert.deepEqual(plan.tasks.map(t=>t.url),[home(24)]);
  const {plan:next}=prepare(data,done,at(1));
  assert.equal(next.tasks.length,1);
  assert.notEqual(next.tasks[0].url,home(24));
  const held=blank();
  held.websites[home(24)]={status:'deferred',checkedAt:stamp(-12),retryAt:stamp(12),httpStatus:429};
  const missed=prepare(data,held,start).plan;
  assert.equal(missed.tasks.length,1);
  assert.notEqual(missed.tasks[0].url,home(24));
});

test('first ordinary slot spans 23 verified districts within the same share, never promoting a held address',()=>{
  const data=base(sites(552));
  data.directory.merchants.forEach((m,i)=>{m.rotationDistrict=1+Math.floor(i/24);});
  data.inputs.activeDeals=Array(24).fill(9);
  data.inputs.activeDeals[6]=0;
  data.inputs.activeDeals[13]=1;
  const first=prepare(data,blank(),start).plan;
  const buckets=first.tasks.map(t=>t.homepageMerchant.rotationDistrict);
  assert.equal(first.tasks.length,23);
  assert.equal(new Set(buckets).size,23);
  assert.deepEqual(buckets.slice(0,2),[6,13]);
  const firstUrl=first.tasks[0].url;
  const held=prepare(data,blank(),start,{[firstUrl]:ok(stamp(-4),{retryAt:stamp(2)})}).plan;
  assert.ok(held.tasks.every(t=>t.url!==firstUrl));
  assert.equal(held.tasks[0].homepageMerchant.rotationDistrict,6);
  const recent=prepare(data,blank(),at(1),{[firstUrl]:homepageRead(firstUrl,stamp(0))}).plan;
  assert.equal(recent.tasks[0].homepageMerchant.rotationDistrict,13);
});

test('late authenticated completions reconcile an interrupted older slot after a later slot finished',()=>{
  const legacy='a'.repeat(64),initial={...blank(),unconfirmed:[legacy]};
  const {plan}=prepare(base(sites(160)),initial,start);
  const a=reserveDaily(initial,plan,start);
  const proof=dailyCompletion(a);
  const [good,blocked,open]=plan.tasks;
  const b=run(base([home(999)]),a,at(1)).done;
  assert.equal(b.report.unboundHostsForReview,1);
  assert.equal(b.report.awaitingCompletionHosts,plan.tasks.length);
  assert.equal(b.heldReservations.length,1);
  assert.doesNotMatch(JSON.stringify(b.heldReservations),/restaurant-|https:/);
  recordDailyStart(proof,good,start);
  recordDailyCompletion(proof,good,ok(stamp(0)),{});
  recordDailyStart(proof,open,start);
  const changed=structuredClone(b);
  changed.heldReservations[0].hosts.reverse();
  assert.equal(recoverDailyCompletion(changed,proof,at(2)),changed);
  const recovered=recoverDailyCompletion(b,proof,at(2));
  assert.equal(recovered.lastSlot,b.lastSlot);
  assert.equal(recovered.report.status,'completed');
  assert.equal(mergeDaily(recovered,{},{},at(2))(good.url),true);
  assert.equal(mergeDaily(recovered,{},{},at(2))(open.url),false);
  assert.equal(recoverDailyCompletion(recovered,proof,at(2)),recovered);
  recordDailyStart(proof,blocked,start);
  recordDailyCompletion(proof,blocked,{checkedAt:stamp(0),status:'deferred',httpStatus:429,
    retryAt:stamp(72),dailyHostUntil:stamp(72)},{});
  const next=recoverDailyCompletion(recovered,proof,at(2));
  assert.equal(mergeDaily(next,{},{},at(2))(blocked.url),false);
  assert.equal(mergeDaily(next,{},{},at(73))(blocked.url),false,'the host-wide 429 pause still applies');
  assert.equal(mergeDaily(next,{},{},at(14*24+1))(blocked.url),true);
  assert.equal(mergeDaily(next,{},{},at(73))(open.url),false);
  assert.equal(next.unconfirmed.includes(legacy),true);
  const conflict=structuredClone(proof);
  Object.values(conflict.completed)[0].row.status='deferred';
  assert.throws(()=>recoverDailyCompletion(next,conflict,at(3)),/Invalid Vienna/);
});

test('only a joined pool with a sealed journal can release explicitly unstarted work',()=>{
  const {plan}=prepare(base(sites(160)),blank(),start);
  const claim=reserveDaily(blank(),plan,start),proof=dailyCompletion(claim);
  recordDailyStart(proof,plan.tasks[0],start);
  assert.throws(()=>sealDailyCompletion(proof,claim.reservation,plan.tasks.length),/Incomplete/);
  assert.equal(recoverDailyCompletion(claim,proof,at(1)),claim);
  recordDailyCompletion(proof,plan.tasks[0],ok(stamp(0)),{});
  sealDailyCompletion(proof,claim.reservation,plan.tasks.length-1);
  const done=recoverDailyCompletion(claim,proof,at(1));
  assert.deepEqual(done.unconfirmed,[]);
  assert.deepEqual(done.heldReservations,[]);
  assert.equal(Object.keys(done.websites).length,1);
  const broken=structuredClone(proof);
  broken.neverStarted.pop();
  assert.throws(()=>recoverDailyCompletion(claim,broken,at(1)),/Invalid Vienna/);
});

test('local reservation review lists hosts only, without URLs, credentials, query strings or hashes',async()=>{
  const {listHeldHosts,asCsv}=await import('./vienna-held-hosts.mjs');
  const {createHash}=await import('node:crypto');
  const key=host=>createHash('sha256').update(host).digest('hex');
  const unconfirmed=['merchant.at','other.at','city.at','private.at','missing.at'].map(key);
  const ledger={version:1,unconfirmed,websites:{'https://other.at/menu?token=hidden':{}},
    heldReservations:[{hosts:[key('other.at')],targets:['key'],resolved:{}}]};
  const raw=JSON.stringify(ledger);
  const merchants=['https://www.merchant.at/secret','https://user:pass@private.at/','https://merchant.at/a'].map(website=>({website}));
  const {counts,rows}=listHeldHosts(ledger,merchants,[{url:'https://city.at/path'}]);
  assert.deepEqual(counts,{distinctHosts:5,unconfirmedHosts:5,awaitingCompletionHosts:1,unboundHostsForReview:4,mapped:3,unknown:2});
  assert.deepEqual(rows.map(r=>r.host),['city.at','merchant.at','other.at']);
  assert.equal(rows[2].bound,true);
  assert.doesNotMatch(asCsv(rows),/hidden|https|secret|private|pass|path|[a-f0-9]{64}/);
  assert.equal(JSON.stringify(ledger),raw);
});

test('joined interruption releases only its exact untouched suffix and persisted results, never a started gap',async()=>{
  const {interruptedCompletion}=await import('../scraper/vienna-daily-plan.js');
  const data=base(sites(192));
  const {plan}=prepare(data,blank(),start);
  assert.equal(plan.tasks.length,8);
  const reservation=reserveDaily(blank(),plan,start),live=dailyCompletion(reservation);
  for(const task of plan.tasks.slice(0,4))recordDailyStart(live,task,start);
  const pause={checkedAt:stamp(0),status:'deferred',httpStatus:429,retryAt:stamp(80),dailyHostUntil:stamp(80)};
  recordDailyCompletion(live,plan.tasks[1],pause,{});
  const durable=structuredClone(live);
  recordDailyCompletion(live,plan.tasks[3],ok(stamp(0)),{});
  const proof=interruptedCompletion(reservation,live,durable,4);
  const result=recoverDailyCompletion(reservation,proof,at(1));
  assert.deepEqual(result.unconfirmed,[0,2,3].map(i=>reservation.unconfirmed[i]));
  assert.equal(result.websites[plan.tasks[1].url].dailyHostUntil,stamp(80));
  assert.equal(result.websites[plan.tasks[3].url],undefined);
  assert.equal(recoverDailyCompletion(result,proof,at(1)),result);
  assert.equal(mergeDaily(result,{}, {},at(1))(plan.tasks[1].url),false);
  assert.equal(mergeDaily(result,{}, {},at(1))(plan.tasks[5].url),true);
  assert.throws(()=>interruptedCompletion(reservation,live,durable,3),/cursor/);
  assert.throws(()=>interruptedCompletion(reservation,live,{...durable,binding:'wrong'},4),/saved prefix/);
  for(const bad of [{interruptedAt:3},{interruptedAt:-1},{started:{}},{neverStarted:proof.neverStarted.slice(1)},
    {neverStarted:proof.neverStarted.toReversed()},{started:{...proof.started,[reservation.reservation.targets[0]]:stamp(2)}}])
    assert.throws(()=>recoverDailyCompletion(reservation,{...proof,...bad},at(1)),/interruption receipt/);
  assert.equal(recoverDailyCompletion(reservation,{...proof,claim:'not-the-claim'},at(1)),reservation);
  assert.equal(recoverDailyCompletion(reservation,interruptedCompletion(reservation,live,null,4),at(1)).unconfirmed.length,4);
});

test('small hourly slices complete the district sweep before extra turns, then favor scarce deals',()=>{
  const data=base(sites(288));
  data.directory.merchants.forEach((m,i)=>{m.rotationDistrict=i%23+1;});
  data.inputs.activeDeals=Array(24).fill(8);
  data.inputs.activeDeals[13]=0;
  let ledger=blank();
  const turns=[];
  for(let i=0;i<6;i++) {
    const {plan,done}=run(data,ledger,at(i));
    assert.equal(plan.tasks.length,12);
    turns.push(...plan.tasks.map(t=>t.homepageMerchant.rotationDistrict));
    ledger=done;
  }
  assert.equal(new Set(turns.slice(0,23)).size,23);
  assert.equal(turns[0],13);
  assert.ok(turns.filter(d=>d===13).length>turns.filter(d=>d===11).length);
  assert.equal(prepare(data,ledger,at(6)).plan.report.districtWebsites.covered,23);
  assert.equal(prepare(data,ledger,at(24)).plan.report.districtWebsites.covered,0);
});

test('one blocked district stays visible and a failed page cannot count for a new day or a shared URL',()=>{
  const data=base(sites(72));
  const rows=data.directory.merchants;
  rows.forEach((m,i)=>{m.rotationDistrict=i<2?20:i===2?3:4;});
  rows.push({...rows[2],rotationDistrict:7});
  const state={
    [home(1)]:{status:'deferred',checkedAt:stamp(0),retryAt:stamp(12),httpStatus:429},
    [home(3)]:homepageRead(home(3),stamp(0)),[home(4)]:homepageRead(home(4),stamp(0))
  };
  const {plan}=prepare(data,blank(),at(1),state);
  const c=plan.report.districtWebsites;
  assert.equal(c.covered,1);
  assert.equal(c.rows[19].websiteChecks,1);
  assert.ok([3,7,20].every(d=>c.missing.includes(d)));
  assert.equal(plan.tasks[0].url,home(2));
  assert.ok(!plan.tasks.some(t=>t.url===home(1)));
});

test('a late failure counts once on the run date, never as a successful read or across midnight',()=>{
  const {directory}=base(sites(2));
  for(const m of directory.merchants) m.rotationDistrict=20;
  const state={[home(1)]:{status:'deferred',checkedAt:stamp(23.5)},[home(2)]:ok(stamp(24))};
  assert.equal(districtWebsites(directory,state,at(23)).attempts[20],0);
  const reported=districtWebsites(directory,state,at(23),at(24.1));
  assert.equal(reported.attempts[20],1);
  assert.equal(reported.reads[20],0);
});
