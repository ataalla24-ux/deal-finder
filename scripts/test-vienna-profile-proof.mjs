import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildMerchantDirectory, discoveryAccounts, extractMerchantLinks, instagramHandle,
  merchantProfileEvidence, selectDiscoveryAccounts,
} from '../scraper/vienna-merchant-discovery.js';

const now = new Date('2026-12-14T12:00:00.000Z');
const checkedAt = now.toISOString();
const day = 86400000;
const earlier = days => new Date(+now - days * day).toISOString();
const website = 'https://cafe.example/';
const profile = 'https://www.instagram.com/wien.kuchen/';
const directory = (...venues) => buildMerchantDirectory({ elements: venues.map((tags, i) => ({
  type: 'node', id: i + 1, tags: { name: 'Cafe Kuchen', amenity: 'cafe', ...tags },
})) }, now);
const cafe = directory({ website });
function site(proof = {}, page = {}) {
  return { [website]: { checkedAt, lastSuccessfulAt: checkedAt, status: 'ok', handles: ['unrelated.account'],
    coverageLinkEvidence: { pageUrl: website, basis: 'same-merchant-host-response', observedAt: earlier(3),
      socialLinks: { instagram: [profile] }, ...proof }, ...page } };
}

test('additional directory contact fields and exact-name brand hints stay distinct from verified claims', () => {
  const [direct, brand, other, conflict] = directory(
    { 'contact:website':'https://cafe.example/account/login', 'contact:url':'www.cafe.example',
      'contact:instagram':'@Wien.Kuchen', opening_date:'2026-12-17', 'brand:wikidata':'Q124' },
    { brand:'CAFE Kuchen', 'brand:website':'https://cafe.example/?utm_source=public',
      'brand:instagram':profile, opening_date:'2026-02-29', 'brand:wikidata':'bad' },
    { operator:'Other group', 'operator:website':website, 'operator:instagram':'other.group',
      website:profile, opening_date:'2027' },
    { 'contact:instagram':'@cafe.other', instagram:'@wien.kuchen' },
  ).merchants;
  assert.equal(direct.website,'https://www.cafe.example/');
  assert.equal(direct.websiteTag,'contact:url');
  assert.equal(direct.instagram,'wien.kuchen');
  assert.equal(direct.openingDate,'2026-12-17');
  assert.equal(direct.brandWikidata,'Q124');
  assert.equal(direct.verifiedVienna,undefined);
  assert.equal(brand.website,website);
  assert.equal(brand.instagram,'wien.kuchen');
  assert.equal(brand.instagramTag,'brand:instagram');
  assert.equal(brand.openingDate,undefined);
  assert.equal(brand.brandWikidata,undefined);
  assert.equal(other.operatorWebsite,website);
  assert.equal(other.website,'');
  assert.equal(other.instagram,'wien.kuchen');
  assert.equal(other.openingDate,undefined);
  assert.equal(conflict.instagram,'');
  assert.equal(conflict.instagramConflict,true);
});

test('malformed URLs, credentials, private paths, forbidden providers and contacts cannot seed profiles or sites', () => {
  for (const bad of ['https://localhost/', 'https://127.0.0.1/', 'https://team:secret@cafe.example/',
    'https://example.internal/', website+'%6cogin', website+'?token=secret', website+'#fragment',
    website+'owner@cafe.example', website+'owner%40cafe.example',
    'https://app.westfield.com/', 'https://vorteilsclub.wien.at/', 'https://www.lieferando.at/']) {
    const [merchant] = directory({ 'operator:website':bad, 'contact:website':bad, 'contact:email':'secret@test.example' }).merchants;
    assert.equal(merchant.website,'',bad);
    assert.equal(merchant.operatorWebsite,undefined);
    assert.ok(!JSON.stringify(merchant).includes('secret'));
  }
  for (const handle of ['a..b','.start','end.','https://user:secret@instagram.com/x/',
    'https://instagram.com:8443/x/','https://instagram.com/accounts/','https://instagram.com//fake/',
    'https://instagram.com.example/real','https://instagram.com/p/ABC/','https://instagram.com/foo/../unrelated/']) {
    assert.equal(instagramHandle(handle),'',handle);
  }
  assert.equal(directory({instagram:profile+'?token=secret'}).merchants[0].instagram,'');
});

test('own-site identity metadata supplies links, embedded posts and unrelated sameAs do not', () => {
  const article = '<footer><blockquote><a href="'+profile+'">Instagram</a></blockquote></footer>'
    +'<div hidden><a href="'+profile+'" rel="me">Instagram</a></div>';
  const schema = url => '<script type="application/ld+json">'+JSON.stringify({'@graph':[
    {'@type':'Restaurant', url, sameAs:[profile]},
    {'@type':'Review',url:website,sameAs:'https://instagram.com/not.a.merchant/'},
  ]})+'</script>';
  const mentions = extractMerchantLinks(article+schema('https://other.example/'),website);
  assert.deepEqual(mentions.handles,['wien.kuchen']);
  assert.equal(mentions.socialLinks,undefined);
  assert.equal(extractMerchantLinks(schema(website+'another/'),website).socialLinks,undefined);
  assert.equal(extractMerchantLinks('<template>'+schema(website)+'</template>',website).socialLinks,undefined);
  assert.equal(extractMerchantLinks('<footer><a href="'+profile+'">Site by</a></footer>',website).socialLinks,undefined);
  for (const html of [schema(website),'<head><link rel="me" href="'+profile+'"></head>',
    '<header><a href="'+profile+'">Instagram</a></header>']) {
    assert.deepEqual(extractMerchantLinks(html,website).socialLinks.instagram,[profile]);
  }
});

test('a same-host exact current profile is a Graph lead only and checkedAt never renews its observation', () => {
  const evidence = merchantProfileEvidence(cafe,site({pageUrl:'https://www.cafe.example/'}),now);
  assert.equal(evidence.size,1);
  assert.equal(evidence.get(cafe.merchants[0].sourceUrl).username,'wien.kuchen');
  const accounts = discoveryAccounts(cafe,site(),now);
  assert.equal(accounts.length,1);
  assert.equal(accounts[0].verifiedVienna,false);
  assert.equal(accounts[0].evidenceKind,'directory-and-website-link');
  assert.equal(accounts[0].merchants[0].profileObservedAt, earlier(3));
  assert.deepEqual(selectDiscoveryAccounts({generatedAt:checkedAt,accounts},new Date(+now+43*day)),[]);
  assert.deepEqual(selectDiscoveryAccounts({generatedAt:earlier(-1),accounts},now),[]);
});

test('mentions, multiple handles, conflicting identities, redirects and stale or invalid receipts stay unassigned', () => {
  for (const state of [site({}, {coverageLinkEvidence:undefined}), site({basis:'legacy-homepage-response'}),
    site({pageUrl:'https://other.example/'}),site({pageUrl:website+'mall/'}),
    site({observedAt:earlier(46)}),site({observedAt:earlier(-1)}),
    site({observedAt:'2026-11-31T12:00:00.000Z'}),site({}, {status:'deferred'}),
    site({}, {lastSuccessfulAt:earlier(7)}), site({}, {checkedAt:earlier(5)}),
    site({socialLinks:{instagram:[profile,'https://www.instagram.com/wien.cafe/']}}),
    site({socialLinks:{instagram:['https://www.instagram.com/p/1234/']}})]) {
    assert.deepEqual(discoveryAccounts(cafe,state,now),[]);
  }
  const shared = directory({website},{website:website+'hall/',name:'Other operator'});
  assert.deepEqual(discoveryAccounts(shared,site(),now),[]);
  const brokenIdentity = directory({website, instagram:'@different.owner'});
  assert.deepEqual(discoveryAccounts(brokenIdentity,site(),now),[]);
  const old = structuredClone(cafe);
  old.merchants[0].observedAt = earlier(46);
  assert.deepEqual(discoveryAccounts(old,site(),now),[]);
});

test('deduplicates profiles while preserving per-venue receipts and the unexpired branch after an old proof expires', () => {
  const two = directory({instagram:'@wien.kuchen'}, {website});
  const accounts = discoveryAccounts(two,site(),now);
  assert.equal(accounts.length,1);
  assert.equal(accounts[0].evidenceKind,'directory-and-website-link');
  assert.equal(accounts[0].merchants.length,2);
  const [remaining] = selectDiscoveryAccounts({generatedAt:checkedAt,accounts},new Date(+now+43*day));
  assert.equal(remaining.evidenceKind,'directory-tag');
  assert.equal(remaining.merchants.length,1);
  assert.equal(remaining.merchants[0].sourceUrl,two.merchants[0].sourceUrl);
});
