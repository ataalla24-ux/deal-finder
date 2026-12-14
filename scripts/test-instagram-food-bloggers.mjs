import assert from 'node:assert/strict';
import test from 'node:test';
import { foodBloggerSeeds, reviewedFoodGuides, moderatedFoodBloggers } from '../scraper/instagram-food-bloggers.js';
import { inferInstagramAccountRole, normalizeInstagramUsername } from '../scraper/instagram-entity-resolution.js';
import { instagramFoodSourceDecision } from '../scraper/instagram-food-source-policy.js';
import { findViennaEvidence } from '../scraper/meta-instagram-deals.js';
import { isViennaFoodGuide, DAILY_GUIDE_GOAL } from '../scraper/instagram-food-bloggers.js';

test('Public Vienna food references nominate unique creators and discovery accounts only',()=>{
  const seeds=foodBloggerSeeds(), names=seeds.map(s=>s.username);
  assert.equal(new Set(names).size,seeds.length);
  assert.equal(seeds.filter(s=>s.accountType==='creator').length,3);
  assert.equal(seeds.filter(s=>s.accountType==='discovery').length,11);
  for(const seed of seeds) {
    assert.equal(seed.username,normalizeInstagramUsername(seed.username));
    assert.match(seed.username,/^[a-z0-9_][a-z0-9_.]{1,28}[a-z0-9_]$/);
    assert.ok(seed.name.trim());
    assert.equal(seed.category,'food');
    assert.equal(inferInstagramAccountRole(seed),seed.accountType);
    assert.ok(['creator','discovery'].includes(seed.accountType));
    assert.deepEqual(Object.keys(seed).sort(),['accountType','category','name','sources','username']);
    assert.ok(new Set(seed.sources).size>=2);
    for(const source of seed.sources) {
      const url=new URL(source);
      assert.equal(url.protocol,'https:');
      assert.ok(!url.search && !url.password && !url.username);
    }
    assert.ok(seed.sources.some(source=>!new URL(source).hostname.endsWith('instagram.com')));
  }
});

test('Website text, unverified profiles, existing watchlist and disallowed accounts stay out',()=>{
  const names=new Set(reviewedFoodGuides().map(s=>s.username));
  for (const handle of ['tasteguide.at','iris.thegoodguides','vorteilsclub.wien','neotaste.app',
    'freefinder.at','foodiewien','lisa.maria.b','tastyfood.vienna','shaysfoodblog','yummy.food.vienna'])
    assert.ok(!names.has(handle));
  for (const handle of ['gastroinsidervienna','1000thingsinvienna','gastro.news_','derputtler','austrias.finest'])
    assert.ok(names.has(handle));
});

test('unregistered editorial candidates must also pass current provider and profile blocks',()=>{
  assert.deepEqual(moderatedFoodBloggers(null),[]);
  assert.deepEqual(moderatedFoodBloggers({blockedProviders:[{}],blockedUrls:[]}),[]);
  const accounts = moderatedFoodBloggers({blockedProviders:[{value:'@Gastrovienna'},'@VEGAN','derputtler'],
    blockedUrls:[{url:'https://www.instagram.com/foodly_vienna/?igsh=x'}]});
  assert.equal(accounts.length, reviewedFoodGuides().length - 4);
  assert.ok(!accounts.some(row=>['gastrovienna_food','vegan.harbour.vienna','derputtler','foodly_vienna'].includes(row.username)));
});

test('Adding an editorial reference cannot undo moderation or carry changed flags between runs',()=>{
  for(const seed of foodBloggerSeeds()) {
    assert.equal(instagramFoodSourceDecision({...seed,blockedByModeration:true}).allowed,false);
  }
  const first=foodBloggerSeeds(), snapshot=structuredClone(first);
  first[0].verifiedVienna=true;
  first[0].accountType='merchant';
  first[0].sources.pop();
  first.shift();
  assert.deepEqual(foodBloggerSeeds(),snapshot);
});

test('reviewed guides have public references, distinct roles and no inferred location or offer privileges', () => {
  const list = reviewedFoodGuides();
  assert.equal(DAILY_GUIDE_GOAL,100);
  assert.ok(list.length >= DAILY_GUIDE_GOAL + 10);
  assert.equal(new Set(list.map(a=>a.username)).size,list.length);
  for (const seed of list) {
    assert.match(seed.username,/^(?!\.)(?!.*\.\.)(?!.*\.$)[a-z0-9._]{2,30}$/);
    assert.equal(seed.category,'food');
    assert.ok(seed.name.trim() && seed.sources.length);
    if ('topic' in seed) assert.ok(seed.topic.trim().length>12);
    assert.ok(seed.sources.some(source=>!new URL(source).hostname.endsWith('instagram.com')));
    for (const source of seed.sources) {
      const url = new URL(source);
      assert.equal(url.protocol,'https:');
      assert.ok(!url.password && !url.username);
      if (url.search) assert.match(source,/^https:\/\/www\.youtube\.com\/watch\?v=[a-zA-Z0-9_-]+$/);
    }
    assert.ok(isViennaFoodGuide(seed));
    const candidate={...seed,origins:['vienna-food-bloggers']};
    assert.equal(instagramFoodSourceDecision(candidate).allowed,true);
    assert.equal(instagramFoodSourceDecision({...candidate,blockedByModeration:true}).allowed,false);
    assert.equal(findViennaEvidence({caption:'2 für 1 heute'},candidate).verified,false);
    assert.equal(candidate.approvedFoodSource,undefined);
  }
  assert.equal(isViennaFoodGuide({username:'foodora.at',accountType:'platform'}),false);
  assert.equal(isViennaFoodGuide({username:'unlisted',accountType:'creator'}),false);
  assert.equal(isViennaFoodGuide({...list[0],blockedByModeration:true}),false);
  assert.equal(isViennaFoodGuide({...list[0],accountType:'merchant'}),false);
});
