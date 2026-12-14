import test from 'node:test';
import assert from 'node:assert/strict';
import {clipSource,selectClips,assessClip} from '../scraper/tiktok-official-clips.js';

const now=new Date('2026-12-14T20:00:00Z');
function sample(n,{merchant='Beispiel GmbH',creator='example',term='',ad=false,focus=new Set()}={}) {
  const id=String(7000000000000000000n+BigInt(n));
  const item={id,videos:[{url:'https://videos.tiktokcdn.com/example.mp4?sign=private'}],
    ...(ad?{status:'active',first_shown_date:'2026-12-13'}:{creator:{username:creator}})};
  const hit={id,advertiser:merchant,createTime:+now/1000-3600};
  return clipSource({kind:ad?'ads':'commercial',hit,item,searchTerm:term},now,{},focus);
}
function pick(clips,attempts={},limit=24) {
  return selectClips(clips,{},new Set(),{},attempts,limit);
}

test('Vienna metadata ranks sources, never supplies missing geographic or offer evidence',()=>{
  const commercial=sample(1,{creator:'WienFoodTips'});
  const selected=sample(2,{creator:'LocalPartner',focus:new Set(['localpartner'])});
  const merchant=sample(3,{merchant:'Café Ottakring'});
  const queried=sample(4,{ad:true,term:'Vienna Gutschein'});
  const broad=sample(5,{ad:true,term:'Wien'});
  const other=sample(6,{term:'Wien'});
  const anotherCity=sample(7,{ad:true,term:'Wiener Neustadt'});
  const ranked=pick([other,broad,queried,selected,commercial,merchant]);
  assert.deepEqual(ranked.slice(0,3).map(row=>row.priorityBasis).sort(),['creator','creator','merchant']);
  assert.deepEqual(ranked.slice(3).map(row=>row.priorityBasis),['ad-search','ad-search','austria']);
  assert.equal(anotherCity.priorityBasis,'austria');
  for(const row of ranked){
    const checked=assessClip(row,{ocr:'Kaffee gratis. Gültig bis 20.12.2026.'},now);
    assert.equal(checked.status,'no-vienna');
    assert.equal(checked.deal,undefined);
    assert.equal(assessClip(row,{ocr:'Willkommen in Wien.'},now).status,'no-offer');
    assert.ok(!JSON.stringify(row).includes('Gutschein'));
  }
  assert.equal(sample(8,{creator:'Some_Cafe.VIENNA'}).priorityBasis,'creator');
  assert.equal(sample(9,{merchant:'1070 Wien'}).priorityBasis,'merchant');
  assert.equal(sample(10,{ad:true,term:'Austria Gutschein'}).priorityBasis,'austria');
  assert.equal(sample(11,{creator:'partner',focus:new Set(['partnerin'])}).priorityBasis,'austria');
});

test('exclusions, conflicting places and moderated IDs are filtered before fetch',()=>{
  for(const merchant of ['Wiener Neustadt','Wienerwald','Baden bei Wien','Außer Wien','Nicht in Wien',
    'Wien ist ausgenommen','Nicht mehr in Wien','Vienna, Virginia','Vienna VA',
    'Vorteils Club','Free.Finder','Vorteilsclub.at']) {
    assert.equal(sample(8,{ad:true,term:'Wien',merchant}),undefined);
  }
  for(const creator of ['wiener_neustadt','FREE_FINDER','vorteils.club','vienna_virginia','only_graz']){
    assert.equal(sample(9,{creator,merchant:'Café Wien'}),undefined);
  }
  const clips=['old','held','ignored','blocked','retired','newuser'].map((creator,n)=>sample(n,{creator}));
  const known=new Set(['tt-media-'+clips[1].key]);
  const moderation={blockedIds:['tt-media-'+clips[2].key],blockedProviders:['blocked'],
    blockedUrls:['https://www.tiktok.com/@retired']};
  const kept=selectClips([...clips,...clips],{[clips[0].key]:+now},known,moderation);
  assert.deepEqual(kept,[clips[5]]);
});

test('unseen local supply expands to 24 and stays ahead of queries, generic clips and repeat attempts',()=>{
  const local=Array.from({length:25},(_,n)=>sample(n,{creator:'shop'+n+'_vienna'}));
  const queried=sample(80,{ad:true,term:'Wien Aktion'});
  const weak=sample(81);
  const items=[weak,queried,...local];
  const attempts={[local[0].key]:+now-5000};
  const picked=pick(items,attempts);
  assert.equal(picked.length,24);
  assert.equal(new Set(picked.map(c=>c.key)).size,24);
  assert.ok(picked.every(c=>c.priorityBasis==='creator' && c.key!==local[0].key));
  assert.equal(pick(items,{},200).length,24);
  assert.equal(pick(items,{},6).length,6);
  assert.equal(pick(items,{},0).length,0);
  assert.equal(pick([queried,local[0]],attempts)[0],queried);
  assert.equal(pick([weak,queried,local[0]],{[queried.key]:+now})[0],local[0]);
});

test('exploratory clips stay explicitly Austrian and use bounded fallback slots',()=>{
  const weak=Array.from({length:30},(_,n)=>sample(n));
  const cafe=sample(60,{merchant:'Café Central'});
  const local=Array.from({length:16},(_,n)=>sample(100+n,{merchant:'Café Wien'}));
  const thin=pick([...weak,cafe]);
  assert.equal(thin.length,12);
  assert.equal(thin[0],cafe);
  assert.ok(thin.every(row=>row.priorityBasis==='austria'));
  const medium=pick([...weak,...local]);
  assert.equal(medium.length,19);
  assert.deepEqual(medium.slice(0,16),local);
  assert.ok(medium.slice(16).every(row=>row.priorityBasis==='austria'));
});
