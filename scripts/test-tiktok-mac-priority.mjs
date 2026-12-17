import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readMacPriority, focusPreviewTerms } from '../scraper/tiktok-mac-priority.js';
import { previewKeywords } from '../scraper/tiktok-preview-keywords.js';
import { rankTikTokPreviews } from '../scraper/tiktok-preview-ranking.js';

const now = new Date('2026-12-17T17:20:00.000Z');
const fresh = new Date(+now-3600000).toISOString();
const stale = new Date(+now-48*3600000).toISOString();
const future = new Date(+now+1).toISOString();
const url = 'https://www.tiktok.com/@cafe.fixture/video/7711000000000000001';
const link = {url,firstSeenAt:fresh,sources:['tavily']};
function file(patch={}) {
  const b = Buffer.from(JSON.stringify({version:1,updatedAt:fresh,linksUpdatedAt:fresh,
    pendingIndexedTikTokLinks:[link],focusHandles:['derputtler','foodiewien','shop.a','shop.b'],
    creatorHandles:['derputtler','foodiewien'],...patch}));
  return {type:'file',path:'source-state/social-tavily-index.json',encoding:'base64',size:b.length,
    content:b.toString('base64').match(/.{1,60}/g).join('\n')+'\n',
    sha:createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex')};
}
function load(patch, extra) {
  let calls=0;
  const result=readMacPriority((path,body)=>{
    calls++;
    assert.equal(body,undefined);
    assert.equal(path,'repos/owner/repo/contents/source-state/social-tavily-index.json?ref=main');
    return {...file(patch),...extra};
  },'owner/repo',now);
  assert.equal(calls,1);
  return result;
}

test('rotates one creator and one local shop within the existing query allocation',()=>{
  const priority=load();
  const base=previewKeywords(now,32);
  const focused=focusPreviewTerms(base,priority,now);
  assert.deepEqual([...priority.urls],[url]);
  assert.equal(new Set(focused).size,48);
  assert.deepEqual(base.flatMap((v,i)=>focused[i]===v?[]:[i]),[7,11]);
  assert.match(focused[7],/^wien (foodiewien|derputtler) gratis$/);
  assert.match(focused[11],/^wien shop\.[ab] aktion$/);
  const next=focusPreviewTerms(base,priority,new Date(+now+12*3600000));
  for (const i of [7,11]) assert.notEqual(focused[i],next[i]);
  assert.deepEqual(focusPreviewTerms(base,null,now),base);
});

test('missing, corrupt, stale and unavailable private files never trigger a retry or alter the fallback',()=>{
  let calls=0;
  assert.equal(readMacPriority(()=>{calls++;throw Error('offline');},'owner/repo',now),undefined);
  assert.equal(calls,1);
  for (const patch of [{version:2},{updatedAt:future},{updatedAt:stale},{linksUpdatedAt:stale},
    {linksUpdatedAt:null},{linksUpdatedAt:future},{updatedAt:1}]) assert.equal(load(patch),undefined);
  for (const extra of [{type:'symlink'},{path:'wrong'},{size:131073},{encoding:'none'},
    {content:'A='},{sha:'x'},{size:1}]) assert.equal(load({},extra),undefined);
});

test('only strict fresh unambiguous canonical links and explicitly admitted handles can affect priority',()=>{
  for (const row of [{url:url+'?q=1'},{url:url.replace('cafe.fixture','freefinderat')},
    {url:url.replace('/@','/@..')},{url:url.replace('.com/','.com.example/ ')},
    {firstSeenAt:stale},{firstSeenAt:future},{sources:['search']},{sources:['tavily','other']}]) {
    assert.equal(load({pendingIndexedTikTokLinks:[{...link,...row}]}).urls.size,0);
  }
  assert.equal(load({pendingIndexedTikTokLinks:[link,{...link,url:url.replace('cafe','renamed')}]}).urls.size,0);
  for (const h of ['bad..name','name?','FreeFinder','bad\nname','freefinder.at','vorteilsclub.wien']) {
    assert.equal(load({focusHandles:[h],creatorHandles:[]}).names.size,0);
  }
  assert.equal(load({creatorHandles:['notapproved']}).names.size,0);
  assert.equal(load({creatorHandles:[]}).names.has('foodiewien'),false);
});

test('a signal cannot override expiry, duplicate, local context or stronger underlying content',()=>{
  const priority=load();
  const card={url,text:'Gratis Kaffee Wien',dateLabel:'heute'};
  const shop={...card,url:url.replace('cafe.fixture','shop.a').replace(/1$/,'2')};
  const neutral={...card,url:url.replace('cafe.fixture','normal').replace(/1$/,'3')};
  const rank=(cards,options={})=>rankTikTokPreviews(cards,{now,priority,...options}).selected;
  assert.deepEqual(rank([neutral,shop,card]),[card,shop,neutral]);
  assert.deepEqual(rank([neutral,{...card,dateLabel:'vor 12 Tagen'}]),[neutral]);
  assert.deepEqual(rank([neutral,card],{skipVideo:u=>u===url}),[neutral]);
  assert.deepEqual(rank([neutral]),[neutral]);
  for (const patch of [{text:'Gratis Kaffee Berlin'},{text:'Kaffee Wien'},{dateLabel:'gestern'},
    {url:url+'?other'},{url:url.replace('cafe.fixture','renamed')}]) {
    assert.equal(rank([neutral,{...card,...patch}])[0],neutral);
  }
});
