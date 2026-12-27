import assert from 'node:assert/strict';
import test from 'node:test';
import { evidenceMatchesTitle, merchantKey, offerFacts } from './offer-proof-normalization.mjs';

const now = new Date('2026-12-14T12:00:00.000Z');
const matches = (title, source, extra) => evidenceMatchesTitle({ brand:'Cafe Hummel', title, ...extra },source,now);
function reject(...pairs) {
  for (const [title,source] of pairs) assert.equal(matches(title,source),false,title + ' ← ' + source);
}

test('German formatting preserves the currency, merchant and exact amount', () => {
  assert.equal(merchantKey(' Weiß–Bäckerei '),'weiss-baeckerei');
  assert.equal(matches('Kaffee für 1,50 €','Kaffee um EUR 1.50'),true);
  assert.equal(matches('1 € Kaffee','1,00 EUR Kaffee'),true);
  reject(['8 € Kaffee','8 % Kaffee'],['8 % Rabatt','8 € Rabatt'],['8 € Kaffee','8 Uhr Kaffee'],
    ['8 € Kaffee','8,09 € Kaffee'],['8 € Kaffee','18 € Kaffee'],['1 € Kaffee','1 € Tee'],
    ['Kaffee 1 €','Kaffee 2 € und Tee 1 €'],['Kaffee 8 €','Kaffee statt 8 € nur 3 €']);
  assert.equal(matches('1 € Kaffee','1 € Tee',{brand:'Kaffee'}),false);
  for (const s of ['1,999 €','20,555 %','150 %','\u{f0001}']) assert.equal(offerFacts(s).valid,false,s);
});

test('caps, minimums and percentage discounts cannot trade roles', () => {
  assert.equal(matches('20 % Rabatt ab 8 €','20% Rabatt ab 8 EUR'),true);
  reject(['8 % Rabatt','maximal 8 % Rabatt'],['8 % Rabatt','bis zu 8 % Rabatt'],
    ['bis zu 8 % Rabatt','8 % Rabatt'],['8 € Rabatt','maximal 8 € Rabatt'],
    ['20 % Rabatt ab 8 €','20 % Rabatt bis zu 8 €'],
    ['8 % Rabatt bis zu 20 €','20 % Rabatt bis zu 8 €'],
    ['8 % Rabatt bis zu 20 €','8 % Rabatt ab 20 €'],
    ['8 € Rabatt ab 20 €','20 € Rabatt ab 8 €']);
});

test('a calendar interval requires the same ordered pair, not two dates', () => {
  assert.equal(matches('Kaffee 14.–20.12.2026','Kaffee 14.12.2026 bis 20.12.2026'),true);
  assert.equal(matches('Kaffee am 14.12.2026','Kaffee am 2026-12-14'),true);
  assert.equal(offerFacts('29.02.2028').valid,true);
  for (const s of ['29.02.2026','31.11.2026','2026-13-14','20.12.2026–14.12.2026']) assert.equal(offerFacts(s).valid,false,s);
  reject(['Kaffee am 14.12.2026 bis 20.12.2026','Kaffee am 14.12.2026 und am 20.12.2026'],
    ['Kaffee 20.12.2026–14.12.2026','Kaffee 14.12.2026 und 20.12.2026'],
    ['Kaffee 14.–20.12.','Kaffee am 14.12. und am 20.12.'],
    ['Kaffee 14.12.2026','Kaffee 14.12.'],['Kaffee 14.12.2026','Kaffee 14.12.2027'],
    ['Kaffee bis 15.12.2026','Kaffee ab 15.12.2026']);
});

test('single weekdays and clocks stay distinct from ranges and prices', () => {
  const full = 'Montag bis Freitag von 08:00 bis 09:00 Uhr kostet jeder Kaffee nur €2,50.';
  assert.equal(matches('Kaffee für 2,50 €: Mo–Fr von 8–9 Uhr',full,{description:full}),true);
  assert.equal(matches('Kaffee um 8 Uhr','Kaffee um 08:00'),true);
  for (const s of ['8:60 Uhr','25 Uhr','Fr–Mo','9–8 Uhr','08:45–08:15']) assert.equal(offerFacts(s).valid,false,s);
  reject(['1 € Kaffee am Montag','1 € Kaffee am Freitag'],['Kaffee sonntags','Kaffee samstags'],
    ['Kaffee Mo–Fr','Kaffee Montag und Freitag'],['Kaffee Mo–Fr','Kaffee Fr–Mo'],
    ['Kaffee Montag','Kaffee Montag bis Freitag'],['Kaffee am Montag','Kaffee ab Montag'],
    ['Kaffee 8 Uhr','Kaffee 8 €'],['Kaffee 8 Uhr','Kaffee 18 Uhr'],
    ['Kaffee 8 Uhr','Kaffee ab 8 Uhr'],['Kaffee ab 08:00 Uhr','Kaffee bis 08:00 Uhr'],
    ['Kaffee 8–9 Uhr','Kaffee um 08:00 und 09:00 Uhr'],
    ['Kaffee 8–9 Uhr','Kaffee 8,00 € und 9,00 €'],
    ['Kaffee 8–9 Uhr','Kaffee 08:00–09:05 Uhr']);
});

test('counts and buy/get ratios bind to the stated item', () => {
  assert.equal(matches('3 Baguettes kaufen, 1 Baguette gratis','Baguette Aktion - 3+1 Gratis'),true);
  assert.equal(matches('6 Minifrühlingsrollen gratis ab 10 €','Ab 10€ gibt es 6 Mini Frühlingsrollen gratis dazu.'),true);
  reject(['3 Kaffee gratis','Für 3 Tee gibt es Kaffee gratis'],['1+1 Kaffee','Kaffee oder 1+1 Tee'],
    ['1+1 Kaffee','2+1 Kaffee'],['3+1 Baguette gratis','1+3 Baguette gratis'],
    ['3 Baguettes kaufen, 1 Baguette gratis','Baguette Aktion - 3 Tee zum Preis von 1 Kaffee gratis'],
    ['6 Minifrühlingsrollen gratis ab 10 €','Ab 10€ gibt es 5 Mini Frühlingsrollen gratis um 6 Uhr.']);
});

test('a different product price, an opening hour or an unverified ordinal are not enough', () => {
  const food = 'Klassische Pizzen ab 8,50 € • Spezialpizzen nur 11,50 €';
  assert.equal(matches('Klassische Pizzen ab 8,50 €, Spezialpizzen 11,50 €',food),true);
  reject(['Spezialpizzen ab 8,50 €, Klassische Pizzen 11,50 €',food],
    ['11,50 € Klassische Pizzen, ab 8,50 € Spezialpizzen',food],
    ['1,90 € Espresso','Espresso: 1,00 € und Limonade: 1,90 €'],
    ['Sonntags Kinderspeise bis 12 gratis','Sonntag gibt es eine Kinderspeise gratis von 12:00 bis 17:00 Uhr.'],
    ['1+1 neapolitanische Pizza zur Abholung (2. nicht teurer)','1+1 neapolitanische Pizza zur Abholung']);
});

test('explicit eligibility and ordering restrictions survive title comparison', () => {
  const source = '1+1 gratis Pasta mit Studentenrabatt in der App bei Neuanmeldung.';
  assert.equal(matches('1+1 Pasta für Studierende bei App-Neuanmeldung',source),true);
  reject(['1+1 Pasta bei App-Neuanmeldung',source],
    ['1+1 Pasta für Studierende',source],
    ['1+1 Pizza','1+1 Pizza nur zur Abholung'],
    ['6 Minifrühlingsrollen gratis','Für Magentakunden 6 Mini Frühlingsrollen gratis.'],
    ['Kinderspeise gratis','Kinderspeise gratis, wenn die Begleitpersonen ebenfalls Speisen bestellen.']);
});

test('copy and approval guards continue to veto misleading or withdrawn claims', () => {
  reject(['1 € Kaffee','1 € Kaffee nicht mehr verfügbar'],['Kaffee gratis','Kaffee nicht gratis, Tee gratis'],
    ['Kaffee für 2 €','Kein Kaffee für 2 €'],['Kaffee gratis','Kaffee kostet 2 €']);
});

test('all pizza varieties can mean every pizza only for the same price and bundled drink', () => {
  const title = 'Jede Pizza mit Pepsi für 8 € – nur bei Abholung';
  const text = 'Vom 28.12.2026 bis zum 03.01.2027 gibt es alle Pizzasorten um nur 8 € + Pepsi! Aktion nur bei Abholung.';
  assert.equal(matches(title,text),true);
  assert.equal(matches(title,text.replace('Pizzasorten','Pizzen')),true);
  for (const other of [text.replace('alle','nicht alle'), text.replace('alle','ausgewählte'),
    text.replace('Pepsi','Cola'),text.replace('Pepsi','Pepsi gegen Aufpreis'),
    text.replace('8 €','9 €')+' Pepsi für 8 €.', text.replace('+ Pepsi','! Pepsi für 2 €'),
    text.replace('um nur','ab'), text.replace('Pizzasorten','Pastagerichte'), text+' Ausgenommen Salami.'])
    reject([title,other]);
  reject([title.replace(' – nur bei Abholung',''),text],
    [title.replace('Pepsi','Cola'),text+' Cola gibt es auch.']);
});

test('including a named variety requires the same brand, exact 1+1 and explicit inclusion', () => {
  const title = 'Muster Döner: 1+1 gratis inkl. Langos-Döner';
  const text = '1 + 1 Döner GRATIS🔥 auf alle Dönersorten, auch unseren neuen Langos-Döner!';
  const owner = {brand:'musterdoener',ownerUsername:'musterdoener'};
  assert.equal(matches(title,text,owner),true);
  assert.equal(matches(title,text,{...owner,ownerUsername:'andere'}),false);
  for (const other of [text.replace('1 + 1','2 + 1'), text.replace('Döner GRATIS','Cola GRATIS'),
    text.replace('auch','außer'),text.replace('Langos','Steak'),text+' Nicht auf Langos-Döner.'])
    assert.equal(matches(title,other,owner),false,other);
});
