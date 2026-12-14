import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractCentreRetailCards } from '../scraper/centre-retail-cards.js';

const website = 'https://shop.example.at/de/';
const offerUrl = website + 'aktionen';
const source = {url:offerUrl, name:'Schuhwelt', centres:['donauzentrum','scs'], website, offerUrl};
const now = new Date('2026-12-14T12:00:00Z');
const title = '20 % Rabatt auf alle Winterschuhe';
const dates = 'Gültig vom 10.12.2026 bis 14.12.2026';
const branch = 'in unserer Filiale im Westfield Donau Zentrum';
const card = (terms = dates + ' ' + branch, heading = title) =>
  '<article><h2>' + heading + '</h2><p>' + terms + '</p></article>';
const read = (html, extra = {}, date = now) => extractCentreRetailCards(html, {...source, ...extra}, date);
const empty = {deals:[], hints:0};

test('separate nested cards and disabled offers cannot prove a current store promotion', () => {
  const first = '<div class="offer-card"><h2>' + title + '</h2></div>';
  const other = '<div class="offer-card"><p>' + dates + ' ' + branch + '</p></div>';
  assert.deepEqual(read('<article>' + first + other + '</article>'), empty);
  for (const attr of ['class="expired"', 'class="inactive"', 'class="sold-out"', 'data-status="expired"']) {
    assert.deepEqual(read('<div ' + attr + '>' + card() + '</div>'), empty);
    assert.deepEqual(read(card().replace('<article>', '<article ' + attr + '>')), empty);
  }
});

test('exact product, source, Vienna and date evidence yields only a pending shopping candidate', () => {
  const {deals:[row], hints} = read(card());
  assert.equal(hints, 0);
  assert.equal(row.title, 'Schuhwelt: ' + title);
  assert.equal(row.description, title+' '+dates+' '+branch);
  assert.equal(row.category,'shopping');
  assert.equal(row.originSource,'centre-retail-website');
  assert.equal(row.needsReview,true);
  assert.equal(row.evidence.sourceUrl,offerUrl);
  assert.equal(row.evidence.textSample,row.description);
  assert.equal(row.validFrom,'2026-12-10');
  assert.equal(row.validUntil,'2026-12-14');
  for (const key of ['price','address','approved','slackTs','latitude','longitude','viennaEvidence']) assert.ok(!(key in row));
  const later = read('<div>'+card()+card()+'</div>',{},new Date('2026-12-14T22:59:59Z'));
  assert.equal(later.deals.length,1);
  assert.equal(later.deals[0].id,row.id);
  assert.equal(later.deals[0].evidence.contentHash,row.evidence.contentHash);
  assert.notEqual(read(card(),{url:website}).deals[0].id,row.id);
  assert.notEqual(read(card().replace('20 %','35 %')).deals[0].id,row.id);
});

test('rejects unpinned paths, foreign origins, credentials and noncanonical URLs', () => {
  for (const url of [website+'sale',offerUrl+'/',offerUrl+'?id=x',offerUrl+'#x']) assert.deepEqual(read(card(),{url}),empty);
  for (const url of ['https://other.example.at/de/','https://foo@shop.example.at/de/','http://shop.example.at/de/','invalid'])
    assert.deepEqual(read(card(),{url,offerUrl:url}),empty);
  assert.deepEqual(read(card(),{centres:undefined}),empty);
});

test('calendar uses Vienna dates including end of day, validates exact full dates', () => {
  assert.deepEqual(read(card(),{},new Date('2026-12-14T23:00:00Z')),empty);
  assert.equal(read(card('Im Donauzentrum. Gültig am 14.12.2026.')).deals[0].validFrom,'2026-12-14');
  assert.equal(read(card('Gültig bis 14.12.2026 im Donau Zentrum.')).deals[0].validFrom,undefined);
  for (const date of ['bis 31.02.2027','bis 13.12.2026','am 15.12.2026','15.12.2026 – 22.12.2026'])
    assert.deepEqual(read(card(date+' '+branch)),empty);
  for (const date of ['14.12.', 'bis 14.12.26','bis morgen',dates+' oder am 22.12.2026',dates+' ab 17 Uhr'])
    assert.equal(read(card(date+' '+branch)).deals.length,0);
});

test('separate hints for distinct named products, never infer from a header, locator or SCS', () => {
  const html='<h1>Filiale im Donau Zentrum</h1>'+card(dates)+card(dates)+card(branch)+'<footer>'+dates+'</footer>';
  assert.deepEqual(read(html),{deals:[],hints:2});
  assert.deepEqual(read(card(),{centres:['scs']}),{deals:[],hints:1});
  for (const where of ['im SCS', 'österreichweit', 'in Wien', 'im Donau Zentrum und in Graz', 'Infos im Donau Zentrum'])
    assert.deepEqual(read(card(dates+' '+where),{name:'Store im Donau Zentrum'}),{deals:[],hints:1});
});

test('rejects hidden or nested data and multiple, generic or non-retail benefits', () => {
  for (const attr of ['hidden','aria-hidden="true"','class="hidden"','style="display: none"','style="opacity:0"'])
    assert.deepEqual(read('<div '+attr+'>'+card()+'</div>'),empty);
  for (const html of ['<template>'+card()+'</template>',card().replace('<p>','<p hidden>'),
    card().replace('<p>','<h3>10 % auf Jeans</h3><p>'),card().replace('<p>','<p>10 % auf Taschen '),
    '<article>'+card()+card()+'</article>']) assert.equal(read(html).deals.length,0);
  for (const heading of ['Alles im Sale','15 % Rabatt auf alles','15 % auf Kaffee','20 % auf Pizza','150 % auf Taschen','1+1 gratis'])
    assert.deepEqual(read(card(dates+' '+branch,heading)),empty);
});

test('exclusions, promotions with conditions, raffles and policy-rejected products fail closed', () => {
  for (const suffix of ['Nur online','Mitglieder','Westfield Club','Nur mit App','*','Ausgenommen Taschen','Gewinnspiel',
    'Verlosung','Gutschein','Nur solange der Vorrat reicht','bereits abgelaufen','Nicht am Samstag'])
    assert.deepEqual(read(card(dates+' '+branch+' '+suffix)),empty,suffix);
  assert.equal(read(card(dates+' '+branch, '20 % auf Wodka und Taschen')).deals.length,0);
});
