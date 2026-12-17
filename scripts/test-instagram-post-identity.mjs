import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {identifyInstagramCandidates} from '../scraper/instagram-ai-agent.js';

function draft(title, code='CafE12345', type='p') {
  const url='https://www.instagram.com/'+type+'/'+code+'/';
  return {title,url,id:'instagram-ai-'+createHash('sha1').update(url+'|'+title).digest('hex').slice(0,12),
    originSource:'instagram-ai-agent',description:'new description'};
}
const one=(row,previous=[],mod={})=>identifyInstagramCandidates([row],previous,mod).deals[0];

test('new AI and heuristic copy, repost formats and query noise retain the exact case-sensitive post key',()=>{
  const a=one(draft('Kaffee gratis'));
  const b=one({...draft('1 Kaffee','CafE12345','reel'),url:'https://m.instagram.com/reels/CafE12345/?utm_source=test'});
  assert.equal(a.id,b.id);
  assert.notEqual(a.id,one(draft(a.title,'cafe12345')).id);
  assert.notEqual(a.id,one(draft(a.title,'CafE12346')).id);
  for (const url of ['https://other.invalid/p/CafE12345/','https://www.instagram.com/p/CafE12345/child']) {
    assert.notEqual(one({...draft('1 Kaffee'),url}).id,a.id);
  }
});
test('existing shortcodes keep a verifiable legacy ID through multiple edits without moving decisions',()=>{
  const prior={...draft('Kaffee'),slackTs:'1.1',photoUrl:'abc',approvedAt:'old',evidence:{note:'old'}};
  const next=one(draft('Kaffee umsonst','CafE12345','reel'),[prior]);
  assert.equal(next.id,prior.id);
  assert.equal(one(draft('Gratis Kaffee'),[next]).id,prior.id);
  for (const key of ['slackTs','photoUrl','approvedAt','evidence']) assert.ok(!(key in next));
  assert.equal(next.title,'Kaffee umsonst');
  for(const old of [{...prior,id:'forged'},{...prior,url:'https://www.instagram.com/p/ABCDEF/'},
    {...prior,originSource:'other'}, {...prior,instagramIdSeed:{title:'alt',url:prior.url}}])
    assert.equal(one(draft('X'),[old]).id,one(draft('X')).id);
});
test('a change in title or permalink never bypasses a previous, current or canonical block',()=>{
  const old=draft('A'), latest=draft('B','CafE12345','reel');
  for(const id of [old.id,latest.id,one(latest).id]){
    assert.equal(one(latest,[old],{blockedIds:[id]}),undefined);
    assert.equal(one(latest,[old],{hiddenDeals:[{id}]}),undefined);
  }
  assert.equal(one(latest,[],{blockedUrls:[old.url]}),undefined);
  assert.equal(one(old,[latest],{blockedUrls:[latest.url]}),undefined);
});
