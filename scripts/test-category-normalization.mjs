import assert from 'node:assert/strict';

import { inferCategoryFromText, normalizeCategoryForScraper } from '../scraper/category-utils.js';
import { normalizeDealRecord } from '../scraper/deal-normalization-utils.js';
import { buildSlackMessage, normalizeDeal } from '../scraper/slack-notify.js';

const museumAdmission = {
  id: 'tiktok-1h9pwk', brand: 'Museum of Change', title: 'Gratis Eintritt: Museum of Change',
  description: 'Lichtkunst im Innenhof der Alten Hauptpost. Heißen Tee einpacken und vorbeischauen. Kaffee und Kuchen kann man separat kaufen.',
  category: 'kultur', type: 'gratis',
};
const slackMuseum = normalizeDeal(museumAdmission, 'tiktok-browser');
assert.equal(slackMuseum.category, 'kultur');
assert.match(buildSlackMessage(slackMuseum, 1), /Kategorie: kultur\b/);
const oldMuseum = { ...museumAdmission, category: 'kaffee', slackTs: '1795433751.721559' };
assert.equal(normalizeDeal(oldMuseum, 'tiktok-browser').category, 'kultur');
assert.equal(normalizeDealRecord(oldMuseum).category, 'kultur');
assert.equal(normalizeDeal({ ...oldMuseum, slackEditedFields: ['category'] }, 'tiktok-browser').category, 'kaffee');

for (const foodOffer of [
  { title: 'Gratis Pizza bei der Museumsnacht', description: 'Eine Pizza pro Gast.', category: 'essen' },
  { title: 'Museumseintritt inklusive Brunch um 19 €', description: 'Der Brunch ist im Ticket enthalten.', category: 'kultur' },
  { title: 'Museumseintritt um 12 €', description: 'Ein Getränk im Ticketpreis ist inbegriffen.', category: 'kultur' },
]) {
  assert.equal(normalizeDeal(foodOffer, 'merchant').category, 'essen');
  assert.equal(normalizeDealRecord(foodOffer).category, 'essen');
}

assert.equal(
  normalizeCategoryForScraper('shopping', [
    'Gratis 2. Schnitzel mit Schulzeugnis',
    'Centimeter Wien',
  ]),
  'essen',
  'Schnitzel deals should normalize from shopping to food',
);

const starterOffer = {
  brand: 'LanzLamian🍜', category: 'wien', type: 'gratis', source: 'Instagram',
  url: 'https://www.instagram.com/reel/DhkOg1HvMUG/',
  title: 'Gratis Vorspeise zum Hauptgericht am 3.1.',
  description: 'Am 3.1. gibt es zu jedem Hauptgericht eine gratis Vorspeise. Hoher Markt 8–9, 1010 Wien.',
};
assert.equal(normalizeDeal(starterOffer, 'meta-instagram').category, 'essen');
assert.equal(normalizeDealRecord(starterOffer).category, 'essen');
assert.equal(normalizeCategoryForScraper('shopping', ['Gratis Vorspeise']), 'essen');
assert.equal(normalizeCategoryForScraper('gratis', ['Zwei Hauptgerichte zum Preis von einem']), 'essen');
assert.equal(normalizeCategoryForScraper('wien', ['Vorspeisenteller aus Keramik']), 'wien');
assert.equal(normalizeCategoryForScraper('wien', ['Kino mit optionaler Vorspeise']), 'kultur');
assert.equal(normalizeCategoryForScraper('reisen', [starterOffer.title]), 'reisen');
assert.equal(normalizeDealRecord({ ...starterOffer, liveEditedFields: ['category'] }).category, 'wien');
assert.equal(normalizeCategoryForScraper('shopping', [starterOffer.title], { slackEditedFields: ['category'] }), 'shopping');

assert.equal(
  normalizeDealRecord({
    brand: 'lisa.maria.b',
    ownerUsername: 'lisa.maria.b',
    title: 'Indoor-Minigolf mitten in Wien',
    description: '10% Rabatt bei Balls & Clubs.',
    category: 'essen',
    type: 'rabatt',
  }).category,
  'freizeit',
  'strong activity evidence should override a wrong food category',
);

assert.equal(
  normalizeDealRecord({
    brand: 'Bezirksvorstehung Mariahilf',
    title: 'Gratis Sport- und Spielefest für Kids im Esterhazypark',
    category: 'essen',
    type: 'gratis',
  }).category,
  'freizeit',
  'sport and games events should not remain in the food category',
);

assert.equal(
  normalizeDealRecord({
    brand: 'EVO Fitness',
    title: '7 Tage kostenloses Probetraining',
    category: 'essen',
    type: 'gratis',
  }).category,
  'fitness',
  'strong fitness evidence should override a wrong food category',
);

assert.equal(
  normalizeDealRecord({
    brand: 'Afterfive',
    title: 'Gratis-Eintritt zum Open-Air-Event: Volksgarten Pavillon',
    description: 'Free Entry, Drinks und House Music am 11.09.2026 im Volksgarten Pavillon Wien.',
    category: 'essen',
    type: 'gratis',
  }).category,
  'kultur',
  'Afterfive free-entry events must not be categorized as food because of drink mentions',
);

assert.equal(
  normalizeCategoryForScraper('shopping', [
    'Tomochan Ramen',
    'Gratis Ramen',
  ]),
  'essen',
  'Ramen deals should normalize from shopping to food',
);

assert.equal(
  normalizeDealRecord({
    brand: 'Centimeter_vienna',
    title: 'Gratis 2. Schnitzel mit Schulzeugnis',
    description: 'Gratis 2. Schnitzel mit Schulzeugnis in Wien',
    category: 'shopping',
    type: 'gratis',
  }).category,
  'essen',
  'normalizeDealRecord should correct food deals before they reach the live feed',
);

assert.equal(
  normalizeDealRecord({
    brand: 'OMV VIVA',
    title: 'Gratis Coconut Strawberry Sunset testen',
    description: '',
    category: 'supermarkt',
    type: 'gratis',
    distance: 'OMV Stationen Wien',
  }).category,
  'kaffee',
  'OMV VIVA drink deals should normalize to the drink/coffee category',
);

assert.equal(
  normalizeDealRecord({
    brand: 'OMV VIVA',
    title: 'OMV VIVA: 50% auf Sandwiches',
    description: '',
    category: 'supermarkt',
    type: 'rabatt',
    distance: 'OMV Stationen Wien',
  }).category,
  'essen',
  'OMV VIVA sandwich deals should not stay in supermarket',
);

assert.equal(
  normalizeCategoryForScraper('shopping', [
    '1+1 Aktion auf Schokoerdbeeren',
    'Beim Kauf eines Bechers gibt es einen zweiten kostenlos dazu',
    'Chocoberry Wien',
  ]),
  'essen',
  'Schokoerdbeeren should normalize from shopping to food',
);

assert.equal(
  normalizeCategoryForScraper('beauty', [
    'Gratis Eis in teilnehmenden Eissalons',
    'Raiffeisen RaiffEIStag in Wien, NÖ und Burgenland',
  ]),
  'essen',
  'ice cream deals should normalize from beauty to food',
);

assert.equal(
  normalizeCategoryForScraper('shopping', [
    'Gratis Eis in teilnehmenden Eissalons',
    'Raiffeisen RaiffEIStag in Wien, NÖ und Burgenland',
  ]),
  'essen',
  'ice cream deals should normalize from shopping to food',
);

assert.notEqual(
  normalizeCategoryForScraper('events', [
    'Hillsong Vienna Events',
    'Community genießen und unserer Stadt dienen',
    'Freikirchen Wien',
  ]),
  'essen',
  'Hillsong event copy must not match food via genießen',
);

assert.equal(
  normalizeCategoryForScraper('events', [
    'Hillsong Vienna Events',
    'Events oder gemeinsam im Gottesdienst',
  ]),
  'events',
  'Church event entries should stay events, not Gottesdienste',
);

assert.equal(
  normalizeCategoryForScraper('events', [
    'CIG Wien Events',
    'Community und Treffen',
  ]),
  'events',
  'CIG event entries should stay events',
);

console.log('Category normalization checks passed.');

assert.equal(normalizeCategoryForScraper('gottesdienste', ['ICF Wien']), 'kirche');
assert.equal(normalizeCategoryForScraper('shopping', ['ICF Wien Gottesdienst am Sonntag']), 'kirche');
assert.equal(normalizeCategoryForScraper('', ['Gottesdienst am Sonntag']), 'kirche');
assert.equal(normalizeCategoryForScraper('kirche', ['CIG Wien Gottesdienste']), 'kirche');
assert.equal(inferCategoryFromText(['Mit 27 € CHRIST Rabattcode ins neue Jahr!']), 'shopping');
assert.equal(normalizeCategoryForScraper('kirche', ['CHRIST', '27 € Rabatt auf ausgewählte Accessoires', 'Im CHRIST-Onlineshop einlösen']), 'shopping');
assert.equal(normalizeCategoryForScraper('shopping', ['CHRIST', 'Gutschein', 'https://www.gutscheine.at/christ']), 'shopping');
assert.equal(inferCategoryFromText(['Christ ist geboren', 'Gottesdienst am Sonntag']), 'kirche');
assert.equal(normalizeCategoryForScraper('essen', ['Burger King: zum Preis von einem, jetzt sparen']), 'essen');
assert.equal(normalizeCategoryForScraper('shopping', ['NORDSEE Menue und Schnitzel']), 'essen');
assert.equal(normalizeCategoryForScraper('gewinnspiel', ['Gutschein gewinnen']), 'gewinnspiel');
console.log('Unified church and price/savings category regression checks passed.');
