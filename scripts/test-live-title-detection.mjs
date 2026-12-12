import assert from 'node:assert/strict';
import test from 'node:test';
import { isIncompleteLiveTitle, needsLiveTitleRepair, needsSourceBackedTitle } from '../scraper/offer-title-utils.js';

test('live review catches visibly clipped lists, words and incomplete German phrases', () => {
  for (const title of [
    'Frühstück mit Kaffee und', 'Pizza für', 'Gratis Kaffee zur', '20 % auf eine', '2 Menüs zum Preis von',
    '1+1 Döner bei', 'Gratis Obst zum Menü,', 'Menü mit Pommes &', 'Brunch: Tee /',
    'Gratis Getränk (bei Abholung', 'Eintritt für Kinder…', 'Mittagsmenü ab 5 € ...',
    'Gutschein für Neukunden –', '1+1 Kinder-',
  ]) {
    assert.equal(isIncompleteLiveTitle(title), true, title);
    assert.equal(needsLiveTitleRepair(title), true, title);
  }
});

test('an original caption can expose an otherwise invisible word or clause cutoff', () => {
  const clipped = 'Eine kostenlose Kinderspeise pro Kind bis 12 Jahre, wenn die Begleitpersonen ebenfalls Speisen';
  const caption = 'Sonntags gibt es ' + clipped.toLowerCase() + ' bestellen.';
  assert.equal(isIncompleteLiveTitle(clipped, caption), true);
  assert.equal(isIncompleteLiveTitle(clipped + ' bestellen', caption), false);
  assert.equal(needsLiveTitleRepair('Gratis Essen, wenn Eltern Speisen', 'Gratis Essen, wenn Eltern Speisen bestellen.'), true);
  assert.equal(needsLiveTitleRepair('Rabatt auf alle Frühstücksmen', 'Heute: Rabatt auf alle Frühstücksmenüs.'), true);
  assert.equal(needsLiveTitleRepair('Rabatt auf alle Frühstücksmenüs', 'Heute: Rabatt auf alle Frühstücksmenüs.'), false);
  assert.equal(isIncompleteLiveTitle('Gratis Essen, wenn Eltern Speisen', 'Gratis Essen, wenn Familien Speisen bestellen.'), false);
  assert.equal(isIncompleteLiveTitle('Eintritt für Kinder', 'Sondereintritt für Kindergruppen'), false);
  assert.equal(isIncompleteLiveTitle('Eintritt für Kinder', 'Eintritt für Kinder bis 12 Jahre'), false);
});

test('live-only fallback and BOGO labels still need an offer, while concrete product titles do not', () => {
  for (const title of [
    '1+1 bei Dahab Döner', '1+1 bei DCIP Bistro', '1 + 1 Aktion bei Beispiel',
    '1+1-Deal', '1+1 gratis bei Beispiel', '🎉 1+1: Bei Beispiel',
    'Geteilter Deal-Link', 'Angebot des Tages',
  ]) assert.equal(needsLiveTitleRepair(title), true, title);
  for (const title of [
    '1+1 Döner bei Dahab Döner', '1+1 Nudeln bei DCIP Bistro', '1+1 gratis auf Pizza',
    '1+1-Angebot für Sushi', 'Kindermenü um 5,-', 'Freier Eintritt ab 60+',
    'Kaffee um 1 € (Mo–Fr)', 'Gratis Mittagessen für die ersten 50',
    '20 % Rabatt bei SHEIN', 'Schoko- und Vanilleeis um 2 €', '1+1 Fahrt mit dem Riesenrad',
  ]) assert.equal(needsLiveTitleRepair(title), false, title);
});

test('a length hint does not make a complete title unusable or change pre-approval detection', () => {
  const complete = '50 % auf Kindergerichte bis 12 Jahre, Mo–Fr 15:30–17:30';
  assert.equal(needsLiveTitleRepair(complete), true);
  assert.equal(isIncompleteLiveTitle(complete), false);
  assert.equal(needsLiveTitleRepair('Gratis Kaffee und'), true);
  assert.equal(needsSourceBackedTitle('Gratis Kaffee und'), false);
  assert.equal(needsLiveTitleRepair('1+1 Burger bei Test', '1+1 Pizza.'), true);
  assert.equal(needsLiveTitleRepair('Pro Rechnung nur ein Gutschein'), true);
});
