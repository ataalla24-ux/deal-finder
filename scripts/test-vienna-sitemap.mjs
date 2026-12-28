import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseYieldSitemap, parseYieldSitemapDocument, parseYieldSitemapIndex,
  safeSitemapPromotion, safeSitemapUrl, sitemapForRobots,
} from '../scraper/vienna-yield-sitemap.js';

const home = 'https://cafe.example.at/';
const root = home + 'sitemap.xml';
const headers = { 'content-type':'application/xml; charset=UTF-8' };
const page = (body, extra = {}) => ({url:root, body, status:200, headers, ...extra});
const url = value => '<url><loc>' + value + '</loc></url>';
const urls = (...links) => '<urlset>' + links.map(url).join('') + '</urlset>';
const index = (...links) => '<sitemapindex>' + links.map(link =>
  '<sitemap><loc>' + link + '</loc><lastmod>2026-12-16</lastmod></sitemap>').join('') + '</sitemapindex>';
const hints = links => links.map(url => ({url,kind:'promotion',score:75}));
const failure = {name:'Error', message:'Unsupported merchant sitemap'};

test('exact explicit same-origin robots URL, no probing or implicit defaults', () => {
  for (const file of ['sitemap.xml','sitemap_index.xml','sitemap1.xml','wp-sitemap.xml','page-sitemap.xml',
    'product-sitemap1.xml','post-sitemap.xml','wp-sitemap-posts-page-1.xml','de/sitemap.xml','sitemaps/de/sitemap-pages.xml']) {
    const link = home + file;
    assert.equal(safeSitemapUrl(link,home),link);
    assert.equal(sitemapForRobots('\uFEFF# comment\r\n\tSitemAP : ' + link + '  # foo\r\n',home),link);
  }
  assert.equal(sitemapForRobots('Sitemap: https://other.example.at/sitemap.xml\nSitemap: '+root,home),root);
  for (const bad of [null,undefined,123,{},'', 'User-agent: *\nAllow: /','Sitemap: /sitemap.xml', '# Sitemap: ' + root,
    'Sitemap: ' + root + '#path','Sitemap: ' + root + ' extra','text Sitemap: ' + root,
    '<html>\nSitemap: '+root, '\0Sitemap: ' + root, 'Sitemap: ' + root + '\n' + 'x'.repeat(524288)]) {
    assert.equal(sitemapForRobots(bad,home),'');
  }
});

test('rejects non-public, state-changing, malformed, redirected and cross-origin sitemap names', () => {
  for (const candidate of [home+'private/sitemap.xml',home+'aktionen.xml',home+'sitemap.xml.gz',
    home+'sitemap.xml?utm_medium=x',home+'wp-admin/sitemap.xml',home+'sitemap.xml#anchor',home+'sitemap-logout.xml',
    home+'%2e/sitemap.xml',home+'sitemap%2exml',home+'sitemap.xml\n',home+'../sitemap.xml',
    home+'login/../sitemap.xml',home+'hidden/sitemap.xml',home+'foo-sitemap.xml','http://cafe.example.at/sitemap.xml',
    'https://www.cafe.example.at/sitemap.xml','https://cafe.example.at:443/sitemap.xml','https://u@cafe.example.at/sitemap.xml',
    'https://@cafe.example.at/sitemap.xml','https://cafe.example.at@host.example/sitemap.xml',
    'https://cafe.example.at:8453/sitemap.xml','//cafe.example.at/sitemap.xml',null,[],{}]) {
    assert.equal(safeSitemapUrl(candidate,home),'',String(candidate));
  }
  for (const bad of ['https://127.0.0.1/','https://localhost/','https://shop.example.at/','https://westfield.at/',
    'https://login.example.at/','https://admin.cafe.at/','https://cafe.example.at/checkout/','https://cafe.example.at/admin/']) {
    assert.equal(safeSitemapUrl(bad+'sitemap.xml',bad),'');
  }
});

test('true urlset XML keeps canonical promotional locations only and ignores image metadata', () => {
  const links = ['de/angebote/','aktionen','aktionen/1-plus-1-pizza','aktionen/pizza-2-fuer-1',
    'wochenangebot','news/aktion-pizza','angebote/kaffee','produkte/aktionen','angebote.html'].map(p=>home+p);
  const xml = '\uFEFF<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    + '<?xml-stylesheet type="text/xsl" href="/wp-sitemap.xsl" ?>\n'
    + '<!-- generated sitemap --><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" '
    + 'xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n'
    + '<url><loc>'+links[0]+'</loc><lastmod>2026-12-16T13:20:00+01:00</lastmod>'
    + '<changefreq>daily</changefreq><priority>0.8</priority>'
    + '<image:image><image:loc>'+home+'aktionen/dessert</image:loc></image:image></url>'
    + links.map(url).join('')+url(home+'de/angebote')+'</urlset>\n';
  const data = page(xml,{headers:{'Content-Type':'text/xml; charset="utf-8"','Content-Length':String(Buffer.byteLength(xml))}});
  assert.deepEqual(parseYieldSitemapDocument(data,home),{kind:'urlset',hints:hints(links)});
  assert.deepEqual(parseYieldSitemap(data,home),hints(links));
  assert.throws(()=>parseYieldSitemapIndex(data,home),failure);
});

test('policy, location, active and non-food paths never become hints', () => {
  const bad = ['angebote/hochzeit','angebote/smartphone','haare/angebote','jobs/aktionen','aktionen/hidden','aktionen/expired',
    'aktionen/gewinnspiel','happy-hour','angebote/happy_hour','bier/angebote','angebote/wein','aktionen/aperol','cocktail-aktion',
    'aktionen/jetzt-bestellen','aktionen/redeem','account/aktionen','login/aktionen','angebote/activate','aktionen/claim',
    'aktionen/logout','angebote/preview','aktionen.php','api/angebote','aktionen?utm_source=public','aktionen#food',
    'coupon/submit','newsletter','gutscheine','menu','speisekarte','news','deals.pdf','.%2e/angebote','aktion%2fsushi',
    'aktion/%252e%252e','%61ktionen','aktionen/../angebote','%2e/angebote','aktion/aaa','aktionen/%zz'].map(p=>home+p);
  bad.push('https://cafe.example.at:443/angebote','https://cafe.example.at@other.at/angebote','https://@cafe.example.at/angebote',
    'https://user:pass@cafe.example.at/angebote','https://other.example.at/aktionen','http://cafe.example.at/aktionen',
    'https://cafe.example.at./angebote','https://cafe.example.at:3001/angebote','/aktionen','javascript:aktionen','file:///aktionen');
  for (const link of bad) assert.equal(safeSitemapPromotion(link,home),'',link);
  assert.deepEqual(parseYieldSitemap(page(urls(...bad,home+'angebote')),home),hints([home+'angebote']));
  assert.deepEqual(parseYieldSitemap(page(urls(...bad)),home),[]);
});

test('index has at most three distinct explicitly declared child URLs and no page records', () => {
  const maps = ['page-sitemap.xml','wp-sitemap-posts-page-1.xml','product-sitemap1.xml','post-sitemap.xml'].map(s=>home+s);
  const doc = page(index('https://other.example/sitemap.xml',root,home+'sitemap_index.xml',
    home+'aktionen', home+'private/sitemap.xml',maps[0],...maps));
  assert.deepEqual(parseYieldSitemapDocument(doc,home),{kind:'index',children:maps.slice(0,3)});
  assert.deepEqual(parseYieldSitemapIndex(doc,home),maps.slice(0,3));
  assert.throws(()=>parseYieldSitemap(doc,home),failure);
  assert.deepEqual(parseYieldSitemapIndex(page(index(root,home+'admin/sitemap.xml')),home),[]);
});

test('malformed, hidden and active markup is rejected as a whole with a fixed, private error', () => {
  const link = home + 'aktionen';
  const real = urls(link);
  for (const bad of [
    '',undefined,Buffer.from(real),'not xml', '<html>'+real+'</html>',real+real,real+'x',real.replace('urlset','URLSET'),
    real.replace('<url>','<url hidden>'),real.replace('<url>','<url aria-hidden="true">'),
    real.replace('<loc>','<loc type="x">'),real.replace('</loc>',''),real.replace('</url>','<loc>'+link+'</loc></url>'),
    real.replace('<loc>','<script><loc>'),real.replace(link,'<script>'+link+'</script>'),
    real.replace(link,'<![CDATA['+link+']]>'),real.replace(link,'&payload;'),real.replace(link,'&#x41;'),
    '<!DOCTYPE urlset SYSTEM "https://other.example/secret">'+real,
    '<!DOCTYPE urlset [<!ENTITY xxe SYSTEM "file:///test">]>'+real,
    real.replace('<urlset>', '<urlset xmlns="https://other.example/">'),
    real.replace('<urlset>', '<urlset xmlns="x" xmlns="x">'),real.replace('</url>','<sitemap>bad</sitemap></url>'),
    real.replace('</url>', '<priority>hidden</priority></url>'),real.replace('</url>', '<image:image></image:image></url>'),
    real.replace('</url>', '<lastmod>bad</lastmod></url>'), '<?xml version="1.0" encoding="ISO-8859-1"?>'+real,
    '<?xml-stylesheet href="https://other.example/file.xsl" type="text/xsl"?>'+real, '<?php foo?>'+real,
    '<!--'+real+'-->',real.replace(link,link+'\uFFFD'),real.replace(link,link+'\0'),'<urlset/>',
    '<sitemapindex><url><loc>'+link+'</loc></url></sitemapindex>']) {
    assert.throws(()=>parseYieldSitemapDocument(page(bad),home),failure);
  }
});

test('strict response checks prevent partial, redirected, untyped or withheld data', () => {
  const xml = urls(home + 'aktionen');
  for (const extra of [{url:'https://other.example/sitemap.xml'},{status:304},{status:403},{status:'200'},
    {headers:{}},{headers:{'content-type':'text/html'}},{headers:{'content-type':'application/xml;charset=ISO-8859-1'}},
    ...Object.entries({'retry-after':'60','location':root,'content-range':'bytes 0-23/100','content-length':'1',
      'content-encoding':'gzip','x-robots-tag':'noindex,nofollow'}).map(pair=>({headers:{...headers,...Object.fromEntries([pair])}}))]) {
    assert.throws(()=>parseYieldSitemap(page(xml,extra),home),failure);
  }
});

test('caps, deduplication and full tail validation are independent', () => {
  const links = Array.from({length:15},(_,i)=>home+'aktionen/'+i);
  const xml = urls(...links);
  assert.deepEqual(parseYieldSitemap(page(xml),home),hints(links.slice(0,10)));
  assert.throws(()=>parseYieldSitemap(page(xml.replace('</urlset>','<url></urlset>')),home),failure);
  assert.throws(()=>parseYieldSitemap(page(xml+' '.repeat(1024*1024)),home),failure);
  assert.throws(()=>parseYieldSitemap(page('<urlset>'+url(home+'angebote').repeat(4097)+'</urlset>'),home),failure);
});

test('WordPress stylesheet and schema declarations are inert, exact and never child links', () => {
  const declaration = '<?xml version="1.0" encoding="UTF-8"?>'
    + '<?xml-stylesheet type="text/xsl" href="//cafe.example.at/main-sitemap.xsl" ?>\n';
  const ns = ' xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"'
    + ' xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"'
    + ' xsi:schemaLocation="http://www.sitemaps.org/schemas/sitemap/0.9 http://www.sitemaps.org/schemas/sitemap/0.9/sitemapindex.xsd"';
  const child = home + 'page-sitemap.xml';
  const body = declaration + index(child).replace('<sitemapindex>','<sitemapindex'+ns+'>') + '\n<!-- generated -->';
  assert.deepEqual(parseYieldSitemapIndex(page(body),home),[child]);
  for (const bad of [body.replace('//cafe.', '//other.'),body.replace('/main-', '/../../main-'),
    body.replace('sitemapindex.xsd','other.xsd'),body.replace('main-sitemap.xsl','file.js'),
    body.replace('type="text/xsl"','onload="test"'),body.replace('<!-- generated -->','<!-- hidden --> <script/>')]) {
    assert.throws(()=>parseYieldSitemapDocument(page(bad),home),failure);
  }
});

test('official food benefit landing pages are nominated, ordinary menus and transactions stay excluded',()=>{
  const locations=['lunch','de/mittagsmenü','speisekarte/mittags-menue','neueröffnung','grand-opening',
    'studentenangebot','geburtstagsgeschenk','birthday-special','gutscheinaktion','rabattaktionen'].map(p=>new URL(p,home).href);
  const ignored=['lunch.pdf','mittagstisch?token=bad','shop/lunch','press/lunch','account/mittagstisch','newsletter',
    'events/geburtstagsgeschenk','speisekarte','menu','geburtstag','happy-hour','coupon/redeem'].map(p=>home+p);
  assert.deepEqual(parseYieldSitemap(page(urls(...ignored,...locations)),home),hints(locations));
});

test('same-origin multilingual sitemap metadata is inert and validated through the last URL',()=>{
  const target=home+'aktionen';
  const ns=' xmlns:xhtml="http://www.w3.org/1999/xhtml"';
  const defaultLink='<xhtml:link rel="alternate" hreflang="x-default" href="'+home+'aktionen/kaffee"/>';
  const de='<xhtml:link rel="alternate" hreflang="de-AT" href="'+home+'angebote" />';
  const body='<urlset'+ns+'><url><loc>'+target+'</loc>'+defaultLink+de+'</url></urlset>';
  assert.deepEqual(parseYieldSitemap(page(body),home),hints([target]));
  for(const other of [body.replace(ns,''),body.replace('x-default','bad lang'),body.replace('alternate','stylesheet'),
    body.replace(de,de.repeat(17)),body.replace(home+'angebote','https://other.example/aktionen'),
    body.replace('href=', 'onclick="run()" href='),body.replace('href=', 'href="x" href=')])
    assert.throws(()=>parseYieldSitemap(page(other),home),failure);
});
