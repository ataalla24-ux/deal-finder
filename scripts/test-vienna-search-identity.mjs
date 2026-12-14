import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectVenuePage, venuePhoneHash, canInspectVenuePdf } from '../scraper/vienna-search-identity.js';

const url = 'https://elfenhaus.at/';
const merchant = { name:'Zum Elfenhaus', address:'Praterstraße 12 1020 Wien', postcode:'1020' };
const title = '<title>Zum Elfenhaus – Wien</title>';
const location = '<address>Praterstraße 12<br>A-1020 Wien</address>';
const profile = '<a href="https://www.instagram.com/Elfenhaus.Wien/">Instagram</a>';
const empty = {identity:false, addressMatch:false, phoneMatch:false, instagram:'', links:[], conflict:false};
const page = (html,extra={}) => inspectVenuePage({body:title+html, merchant,url,type:'html',...extra});

test('same venue, complete Vienna address and direct profile, no requests needed',()=>{
  assert.deepEqual(page(location+profile),{...empty, identity:true,addressMatch:true,instagram:'elfenhaus.wien'});
  assert.equal(page('<p>Praterstr. 12, Vienna</p>').identity,true);
  assert.equal(page('<div><span>Praterstrasse 12</span><span>1020</span></div>').identity,true);
  assert.equal(page('<p>1020 Wien, Praterstraße 12</p>').identity,true);
  assert.equal(page('<address>Praterstraße 12a, 1020 Wien</address>',{merchant:'Zum Elfenhaus',
    address:{street:'Praterstraße',houseNumber:'12A',postcode:'1020'}}).identity,true);
  assert.equal(page('<p>Praterstraße 12-14, 1020 Wien</p>',{address:'Praterstraße 12–14, 1020 Wien'}).identity,true);
});

test('a different complete address vetoes profile and contact hints even with one matching address',()=>{
  const links=profile+'<a href="/kontakt">Kontakt</a>';
  for (const place of ['Andere Gasse 3, 1020 Wien','Andere Gasse 3, 1180 Wien','Andere Gasse 3 Wien',
    '1180 Wien, Andere Gasse 3','Andere Gasse 3 A-1020','Praterstraße 12 1020 Wien, Andere Gasse 3 1020 Wien']) {
    const different='<address>'+place+'</address>';
    assert.deepEqual(page(different+links),{...empty,conflict:true},place);
    assert.deepEqual(page(location+different+links),{...empty,conflict:true},place);
  }
  assert.equal(page(location+'<address>Praterstrasse 12 1020 Wien</address>'+links).identity,true);
  assert.equal(page(location+'<aside>Andere Gasse 3 1180 Wien</aside>'+links).identity,true);
  assert.equal(page(location+'<p>Am 15.12.2026 gibt es 50% Rabatt.</p>'+links).identity,true);
  const org = {'@type':'Restaurant',url,name:merchant.name,sameAs:'https://instagram.com/other/',
    address:{'@type':'PostalAddress',streetAddress:'Andere Gasse 3',postalCode:'1020',addressLocality:'Wien'}};
  assert.deepEqual(page(location+'<script type="application/ld+json">'+JSON.stringify(org)+'</script>'),{...empty,conflict:true});
});

test('name alone, generic venues, body mentions, location alone and postcode-only do not establish identity',()=>{
  for (const body of [location,'<title>Other</title><p>Zum Elfenhaus</p>'+location,'<h1>Neues Zum Elfenhaus</h1>'+location,
    '<title>Zum Elfenhaus Bewertungen</title>'+location,'<h1 hidden>Zum Elfenhaus</h1>'+location]) assert.deepEqual(page('',{body}),empty);
  for(const name of ['Café Wien','Kebap','Restaurant','Pizza 1020','Imbiss','Bar','Restaurant Wien','Wiener Bäckerei']) {
    assert.deepEqual(page('',{body:'<h1>'+name+'</h1>'+location,merchant:{...merchant,name}}),empty,name);
  }
  assert.equal(page(profile).identity,false);
  assert.equal(page(location,{address:'1020 Wien'}).identity,false);
  assert.equal(page('<address>Praterstraße 1020 Wien</address>',{address:'Praterstraße 1020 Wien'}).identity,false);
  assert.equal(page(location,{address:''}).identity,false);
  assert.equal(page(location,{address:'Praterstraße 12 1030 Wien'}).identity,false);
});

test('reject near address, unrelated address fragments, competing house, city, district and stale hidden content',()=>{
  for (const value of ['Praterstraße 12','1020 Wien','Praterstraße 12a 1020 Wien','Praterstraße 12–14, Wien',
    'Praterstraße 12/1 1020 Wien','Praterstraße 120, Wien','Praterstraße 12, Graz','Praterstraße 12, 1030 Wien',
    'Praterstraße 12, 9000','Alte Praterstraße 12, 1020 Wien','Praterstraße 12, 1020 Linz','Praterstraße 12, Wiener Neustadt',
    'Nebenstraße 12, 1020 Wien','1020 Wien Praterstraße 12 A','Praterstraße 12</div><div>1020 Wien']) {
    assert.equal(page('<div>'+value+'</div>').identity,false,value);
  }
  for(const body of ['<aside>'+location+'</aside>','<template>'+location+'</template>','<div style="display:none">'+location+'</div>',
    '<div class="partner">'+location+'</div>','<div aria-hidden="true">'+location+'</div>','<blockquote>'+location+'</blockquote>'])
    assert.equal(page(body).identity,false,body);
  assert.equal(page(location+'<address>Praterstraße 15, Wien</address>').conflict,true);
});

test('public same-origin contact links on named page are hints only, prioritised before menus',()=>{
  const refs = ['/speisekarte.pdf','/de/menü','/kontakt/','/kontakt','/impressum?utm_source=hero','/wp-content/uploads/2026/01/Speisekarte-DE.pdf',
    'https://bistro.at/contact','http://elfenhaus.at/contact','//elfenhaus.at:9090/impressum','/login/kontakt','/contact?token=x',
    '//user@elfenhaus.at/contact','/admin/../contact','/kontakt#abc','/kontakt.php?go=evil','/download.exe','/menu.exe',
    '/%2e%2e/contact','/order/menu','/contact%2fmenu','javascript:print()','data:text/html,hi','/wp-json/menu','/speisekarte/checkout'];
  const links = refs.map(ref=>'<a href="'+ref+'">Kontakt</a>').join('');
  assert.deepEqual(page(links+'<a href="/about" onclick="buy()">foo</a>'),{...empty,links:[
    url+'kontakt/',url+'impressum',url+'de/men%C3%BC',url+'speisekarte.pdf',url+'wp-content/uploads/2026/01/Speisekarte-DE.pdf']});
  assert.deepEqual(page(links,{body:'<h1>Andere</h1>'+links}),empty);
  assert.deepEqual(page('<base href="https://else.at/">'+links),empty);
});

test('private, non-merchant and directory hosts cannot confirm a venue',()=>{
  for(const addr of ['http://elfenhaus.at','https://127.0.0.1/','https://localhost/','https://user@elfenhaus.at','https://www.westfield.com/',
    'https://www.lieferando.at/','https://www.herold.at','https://www.wko.at','https://www.tripadvisor.at','https://www.opentable.at',
    'https://www.instagram.com/elfenhaus/','https://elfenhaus.at/auth/','https://elfenhaus.at/?token=x']) {
    assert.deepEqual(page(location+profile,{url:addr}),empty,addr);
  }
});

test('social evidence requires a single first-party link and rejects mentions, embeds, redirect links and credits',()=>{
  for(const tag of ['<footer><a href="https://instagram.com/house/">Follow us</a></footer>',
    '<a rel="me" href="https://instagram.com/house/">Follow</a>',
    '<link rel="me" href="https://instagram.com/house/">',
    '<a aria-label="Instagram" href="https://instagram.com/house/"></a>']) assert.equal(page(tag).instagram,'house',tag);
  for(const tag of ['@house','<p><a href="https://instagram.com/house/">@house</a></p>','<blockquote>'+profile+'</blockquote>',
    '<article>'+profile+'</article>','<footer class="credits">'+profile+'</footer>','<footer><a href="https://instagram.com/house/">Webdesign</a></footer>',
    '<aside>'+profile+'</aside>','<template>'+profile+'</template>','<footer class="instagram-feed">'+profile+'</footer>',
    '<a rel="ugc" href="https://instagram.com/house/">Instagram</a>',
    ...['/p/ABC','/reel/ABC','/stories/','/accounts/','/house?token=x','/house/../agency','/x//'].map(x=>'<a rel="me" href="https://instagram.com'+x+'"></a>')])
    assert.equal(page(tag).instagram,'',tag);
  assert.deepEqual(page(location+profile+'<a rel="me" href="https://instagram.com/other"></a>'),{...empty,conflict:true});
});

test('only named, same-origin top-level typed entity can supply its own contact evidence',()=>{
  const org = {'@type':'Restaurant',url,name:merchant.name,sameAs:['https://www.instagram.com/elfenhaus'],
    address:{'@type':'PostalAddress',streetAddress:'Praterstraße 12',postalCode:'1020',addressLocality:'Wien',addressCountry:'AT'}};
  const json = obj=>'<script type="application/ld+json">'+JSON.stringify(obj)+'</script>';
  assert.deepEqual(page('',{body:json({'@graph':[org]})}),{...empty,identity:true,addressMatch:true,instagram:'elfenhaus'});
  for(const obj of [{...org,name:'Other'},{...org,url:'https://other.at/'},{...org,'@type':'Review'},{review:org},{'@type':'ItemList',itemListElement:[org]}])
    assert.deepEqual(page(json(obj)),empty);
});

test('phone hash accepts one Austrian number and requires a real contact area; phone alone never confirms identity',()=>{
  const phone = venuePhoneHash('+43 (0)1 123 4567');
  assert.match(phone,/^sha256:[a-f0-9]{64}$/);
  for (const raw of ['01 1234567','0043 1 1234567','+43 1 123 45 67']) assert.equal(venuePhoneHash(raw),phone);
  for (const raw of ['+49 1 1234567','01 1234567;01 7654321','123456789','019','+43 1 123 foo']) assert.equal(venuePhoneHash(raw),'');
  const tel = '<a href="tel:+4311234567">Telefon</a>';
  assert.deepEqual(page('<footer>'+tel+'</footer>',{phone}),{...empty,phoneMatch:true});
  assert.equal(page('<div class="contact">Telefon: 01 123 4567</div>',{phone:'004311234567'}).phoneMatch,true);
  assert.equal(page('<p>01 1234567</p>'+tel+'<article><footer>'+tel+'</footer></article>',{phone}).phoneMatch,false);
  assert.equal(page(location+'<footer>'+tel+'</footer>',{phone:'011112233'}).conflict,true);
});

test('text menu corroborates only; malformed, oversized or active PDFs never invoke a viewer',()=>{
  const menu='Zum Elfenhaus\nPraterstraße 12, 1020 Wien\n@elfenhaus';
  assert.deepEqual(page('',{body:menu,type:'text'}),{...empty,addressMatch:true});
  const igMenu = 'Rocky Docky Western Steakhouse\nInstagram: rockydocky_western_steakhouse';
  assert.deepEqual(page('',{merchant:'Rocky Docky Western Steakhouse',body:igMenu,type:'text'}),
    {...empty,instagram:'rockydocky_western_steakhouse'});
  assert.deepEqual(page('',{body:igMenu,type:'text'}),empty);
  assert.deepEqual(page('',{body:menu+'\nInstagram: @foo\nInstagram: @bar',type:'text'}),{...empty,conflict:true});
  assert.deepEqual(page('',{body:menu+'\nPartner Instagram: other',type:'text'}),{...empty,addressMatch:true});
  for (const body of ['plain',Buffer.from(menu),Buffer.alloc(2097153),Buffer.from('%PDF-1.6\n/JavaScript '+menu.repeat(3)+'\n%%EOF')]) {
    assert.deepEqual(page('',{body,type:'pdf'}),empty);
  }
  assert.equal(typeof canInspectVenuePdf(),'boolean');
  assert.deepEqual(page(location+'x'.repeat(2097152)),empty);
});

test('a valid menu can corroborate an Instagram handle only inside the Linux sandbox',()=>{
  const text = 'BT /F1 14 Tf 50 720 Td (Zum Elfenhaus) Tj 0 -24 Td (Instagram: elfenhaus) Tj ET\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length '+text.length+' >>\nstream\n'+text+'endstream'
  ];
  let pdf='%PDF-1.4\n', index='xref\n0 6\n0000000000 65535 f \n';
  objects.forEach((value,i)=>{
    index+=String(pdf.length).padStart(10,'0')+' 00000 n \n';
    pdf+=(i+1)+' 0 obj\n'+value+'\nendobj\n';
  });
  pdf+=index+'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+pdf.length+'\n%%EOF\n';
  console.log('Isolated menu PDF reader available:',canInspectVenuePdf());
  assert.deepEqual(page('',{type:'pdf',body:Buffer.from(pdf)}),
    {...empty,instagram:canInspectVenuePdf() ? 'elfenhaus' : ''});
});
