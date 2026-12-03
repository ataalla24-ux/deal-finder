import test from 'node:test';
import assert from 'node:assert/strict';
import {allowedPublicUrl,VENUE} from './sources.mjs';
import {createPublicReader,robotsAllows} from './fetch.mjs';
import {readVenueOffer,readIkeaWienNord,screen,sourceDates,venueLinks,viennaDay} from './offers.mjs';
const date=new Date('2026-12-03T11:00:00Z');
const west=`${VENUE}/en/austria/donauzentrum/restaurants/offers/pho/207161`;
const venueOffer=(end='31 Dec 2026',title='15% auf ausgewählte Speisen')=>`<main><h1>${title}</h1>
<p class="OfferDetail_date__id">22 Jul 2026 — ${end}</p>
<div class="OfferDetail_branded-description__id"><div>Montag – Pho Xao</div><div>Freitag – Pho Suppe</div></div>
<div class="OfferDetail_terms__id">Nur bei Bestellung vor Ort.</div>
<div class="OfferDetail_shop__id"><h1>ABOUT PHO EVER</h1><p class="OpeningBanner_storeLocation">Level 2</p></div></main>`;

test('discovery only accepts in-scope offers and rejects the removed Vorteilsclub origin',()=>{
  const excluded = 'https://vorteilsclub.wien.at/meine-vorteile/test';
  assert.equal(allowedPublicUrl(excluded),false);
  assert.equal(allowedPublicUrl('https://vorteilsclub.wien.at/robots.txt'),false);
  assert.deepEqual(venueLinks(`<main><a href="${west}">Angebot</a><a href="${excluded}">Nein</a></main>`,west,'offer').map(x=>x.href),[west]);
});
test('time-limited and expired offers do not become indefinite',()=>{
  const active=readVenueOffer(venueOffer(),west);
  assert.equal(active.validUntil,'2026-12-31');
  assert.match(active.conditions,/Freitag – Pho Suppe/);
  assert.match(active.conditions,/Nur bei Bestellung vor Ort/);
  assert.equal(screen([active],[],date).candidates[0].status,'current-dated');
  assert.equal(screen([readVenueOffer(venueOffer('30 Nov 2026'),west)],[],date).skipped[0].reason,'ended');
  assert.equal(readVenueOffer(venueOffer('unknown'),west),null);
  assert.deepEqual(sourceDates('1. Dezember 2026 bis 30.02.2026'),['2026-12-01']);
  assert.equal(viennaDay(new Date('2026-12-03T23:10:00Z')),'2026-12-04');
});
test('language URL aliases compare to the same campaign without merging separate branches',()=>{
  const active=readVenueOffer(venueOffer(),west);
  assert.equal(screen([active],[{url:west.replace('/en/','/de/').replace('/pho/','/new-slug/')}],date).duplicates[0].reason,'same-source-url');
  assert.equal(screen([active],[{brand:active.brand,title:active.title,address:'1030 Wien'}],date).candidates.length,1);
});
test('requests stop on protected or limited sites and do not follow redirects',async ()=>{
  let asked=[];
  const request=async url=>{
    asked.push(url);
    if(url.endsWith('/robots.txt'))return new Response('User-agent: *\nDisallow: /hidden');
    return new Response('',{status:429,headers:{'retry-after':'120'}});
  };
  const {read,metrics}=createPublicReader({request,delay:0});
  await assert.rejects(read(west),/http-429/);
  await assert.rejects(read(west.replace('/207161','/207162')),/host-paused/);
  assert.equal(asked.length,2);
  assert.equal(metrics.blockedHosts,1);
  assert.equal(allowedPublicUrl('https://vorteilsclub.wien.at.evil.invalid/meine-vorteile/test'),false);
  assert.equal(allowedPublicUrl(west+'?unknown=1'),false);
  assert.equal(robotsAllows('User-agent: *\nDisallow: /en/austria/*\nAllow: /en/austria/test$',new URL(west)),false);
  assert.equal(robotsAllows('User-agent: *\nDisallow: /en/austria/*\nAllow: /en/austria/test$',new URL(VENUE+'/en/austria/test')),true);
  const x=createPublicReader({delay:0,request:async u=>u.endsWith('/robots.txt')?new Response(''):
    new Response('',{status:302,headers:{location:'http://127.0.0.1/'}})});
  await assert.rejects(x.read(west),/http-302/);
});

test('merchant adapter verifies one exact recurring product and never assigns a date to unknown copy',()=>{
  const url='https://www.ikea.com/at/de/stores/wien-nord/ikea-wien-nord-aktuelles-pubf2fe139e/';
  const text='<main><h1>Aktuelles im IKEA Einrichtungshaus Wien Nord</h1><section><h2>Jeden Freitag bis 21:00 Uhr geöffnet</h2><p>Im Schwedischen Bistro: Hol dir deinen Hot Dog ab 19:00 Uhr um nur € 1,-!</p><p>Das Angebot gilt bis auf Widerruf.</p></section></main>';
  const parsed=readIkeaWienNord(text,url);
  assert.equal(parsed.benefit.value,1);
  assert.equal(parsed.recurring,'friday');
  assert.equal(parsed.validUntil,'');
  assert.equal(readIkeaWienNord(text.replace('Hot Dog','Veggie Bowl'),url),null);
  assert.equal(readIkeaWienNord(text.replace('bis auf Widerruf','bis 12. Dezember'),url),null);
  assert.equal(allowedPublicUrl(url),true);
  assert.equal(allowedPublicUrl(url+'?preview=true'),false);
});
