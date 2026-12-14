import test from 'node:test';
import assert from 'node:assert/strict';
import {assessClip,clipSource,selectClips,inspectClips,clipHistory} from '../scraper/tiktok-official-clips.js';
const now=new Date('2026-12-14T20:00:00Z');
const ad={id:'12345678901234567',status:'active',first_shown_date:20261213,
  videos:[{url:'https://video.tiktokcdn.com/example.mp4?sign=secret'}]};
const source=clipSource({kind:'ads',item:ad,hit:{id:ad.id,advertiser:'Café Wien'}},now);
const safe='Kaffee gratis in Wien. Gültig bis 20.12.2026.';
test('image, speech or combined direct evidence, active period and first shown date are independent',()=>{
  for(const sample of [{ocr:safe},{speech:safe},{ocr:'Wien. Bis 20.12.2026.',speech:'Heute nicht. Kaffee gratis.'},
      {speech:'In Wien zwanzig Prozent Rabatt. Gültig bis 20.12.2026.'},
      {ocr:'In Wien',speech:'Zwei für eins. Bis 20.12.2026.'}]){
    const checked=assessClip(source,sample,now);
    if(sample.speech?.includes('Heute')){ assert.ok(!checked.deal);continue; }
    assert.equal(checked.deal?.validUntil,'2026-12-20',JSON.stringify(checked));
    assert.equal(checked.deal.sourcePublishedAtSource,'ad-first-shown-day');
    assert.doesNotMatch(JSON.stringify(checked.deal),/secret|tiktokcdn/);
  }
  for(const sample of [{ocr:safe,speech:'Nur in Linz'},{ocr:'Heute 1+1 in Wien'},{ocr:'1+1 in Wien'},
      {ocr:safe.replace('20.12','09.12')},{speech:'Kein Kaffee gratis in Wien. Bis 20.12.2026.'},
      {ocr:safe.replace('Wien','Berlin')},{ocr:'Nur Versand gratis in Wien. Bis 20.12.2026.'},
      {ocr:safe,speech:'Die Aktion ist abgesagt.'},{ocr:safe,speech:'Vorteilsclub'}]){
    assert.equal(assessClip(source,sample,now).deal,undefined);
  }
  assert.equal(assessClip({...source,url:''},{ocr:safe},now).status,'unlinked');
});
test('inactive, stale, invalid and known media are not downloaded, selection is bounded',()=>{
  for(const v of [{status:'inactive'},{first_shown_date:20261204},{first_shown_date:20261131},{videos:[{url:'https://example.org/ad'}]}]){
    assert.equal(clipSource({kind:'ads',hit:{id:ad.id},item:{...ad,...v}},now),undefined);
  }
  const clips=Array.from({length:15},(_,i)=>({...source,key:'k'+i,url:source.url+i,kind:i>10?'commercial':'ads'}));
  const result=selectClips([...clips,...clips],{k0:+now},new Set([clips[1].url]),{},{},6);
  assert.equal(result.length,6);
  assert.equal(result.filter(clip=>clip.kind==='commercial').length,2);
  assert.ok(result.every(c=>!['k0','k1'].includes(c.key)));
  assert.deepEqual(clipHistory({mediaChecks:{[source.key]:+now-8*86400000}},now),{});
  assert.throws(()=>clipHistory({mediaChecks:{error:0}},now));
});
test('CDN holds survive a blocked transfer and no subsequent clip can run',async()=>{
  let called=0, saved;
  const report=await inspectClips({clips:[source,source],checks:{},now,
    fetchMedia:async()=>{called++;return {status:'rate-limited',holdUntil:'review'};},checkpoint:s=>saved=s});
  assert.equal(called,1);
  assert.equal(saved.hold,'review');
  assert.equal(report.stats.status,'paused');
});
test('incomplete media never becomes a deal and bytes are released',async()=>{
  const bytes=Buffer.from('test');
  const r=await inspectClips({clips:[source],checks:{},now,fetchMedia:async()=>({status:'ok',bytes}),
    analyze:async()=>({ocr:safe,frames:1,status:'partial'})});
  assert.equal(r.deals.length,0);
  assert.equal(r.stats.incomplete,1);
  assert.ok(bytes.every(x=>x===0));
});
test('matching spoken period corroborates OCR, conflicting amounts or denials do not',()=>{
  const ocr='Wien 20 % Rabatt bis 20.12.2026';
  for(const speech of ['Wien 50 Prozent Rabatt','Dieses Angebot gibt es nicht.', 'Das gilt leider nicht mehr.',
    'Nur bis 21.12.2026.']) {
    assert.equal(assessClip(source,{ocr,speech},now).deal,undefined);
  }
  assert.equal(assessClip(source,{ocr,speech:'Zwanzig Prozent Rabatt bis 20. Dezember 2026.'},now).deal.validUntil,'2026-12-20');
});
test('a failed attempt rotates behind unseen videos without being classified as checked',async()=>{
  const clips=[source,{...source,key:'unseen',url:source.url+'1',at:source.at-1000}];
  const result=await inspectClips({clips:[source],checks:{},now,fetchMedia:async()=>({status:'too-large'})});
  assert.deepEqual(result.checks,{});
  assert.equal(result.attempts[source.key],+now);
  assert.equal(selectClips(clips,result.checks,new Set(),{},result.attempts)[0].key,'unseen');
});
test('a current ad needs recent delivery and a separate explicit offer period even when it started earlier',()=>{
  const counts={};
  const item={...ad,first_shown_date:20261015,last_shown_date:'2026-12-13'};
  const clip=clipSource({kind:'ads',hit:{id:ad.id,advertiser:'Lokales Café'},item},now,counts);
  assert.equal(counts.olderFirstDelivery,1);
  assert.equal(assessClip(clip,{speech:safe},now).deal.sourcePublishedAtSource,'ad-last-shown-day');
  assert.equal(assessClip(clip,{speech:'Nur heute Kaffee gratis in Wien'},now).deal,undefined);
  assert.equal(assessClip(clip,{speech:'Kaffee gratis in Wien'},now).deal,undefined);
  for(const last_shown_date of [20261011,20261129,20261231,20261131]) {
    assert.equal(clipSource({kind:'ads',hit:{id:ad.id},item:{...item,last_shown_date}},now),undefined);
  }
});
test('the last five matching ads fit alongside one creator and media diagnostics stay numeric',async()=>{
  const ads=Array.from({length:5},(_,i)=>({...source,key:'key'+i,url:source.url+i}));
  const creators=[{...source,kind:'commercial',key:'test'},{...source,kind:'commercial',key:'test2'}];
  assert.equal(selectClips([...ads,...creators],{},new Set(),{}).filter(c=>c.kind==='ads').length,5);
  const items=selectClips([...ads,...creators],{},new Set(),{},{key1:+now},6);
  assert.equal(items.length,6);
  assert.ok(items.every(c=>c.key!=='key1'));
  const r=await inspectClips({clips:[source],checks:{},now,fetchMedia:async()=>({status:'ok',bytes:Buffer.from('fixture')}),
    analyze:async()=>({ocr:'Wien',frames:8,status:'partial',warnings:['duration-truncated','private-native-text']})});
  assert.equal(r.stats.partial,1);
  assert.equal(r.stats.complete,0);
  assert.deepEqual(r.stats.warnings,{'duration-truncated':1});
  assert.doesNotMatch(JSON.stringify(r),/private-native-text/);
});

test('a full priority batch analyzes 24 and checkpoints completed reviews without raw text in counters',async()=>{
  const clips=Array.from({length:24},(_,i)=>({...source,key:'key'+i,priorityBasis:i<18?'merchant':'ad-search'}));
  const saved=[],waits=[];
  const out=await inspectClips({clips,checks:{},now,clock:()=>0,wait:ms=>waits.push(ms),
    fetchMedia:async()=>({status:'ok',bytes:Buffer.from('fixture')}),
    analyze:async()=>({status:'completed',frames:8,ocr:'private-only text'}),
    checkpoint:r=>saved.push([r.stats.analyzed,r.stats.status,Object.keys(r.checks).length])});
  assert.deepEqual(saved.at(-1),[24,'pending',24]);
  assert.equal(out.stats.status,'completed');
  assert.equal(out.stats.frames,192);
  assert.equal(out.stats.priority.merchant.complete,18);
  assert.equal(out.stats.priority['ad-search'].analyzed,6);
  assert.doesNotMatch(JSON.stringify(out.stats),/private-only|secret/);
  assert.deepEqual(waits,Array(23).fill(1500));
});
