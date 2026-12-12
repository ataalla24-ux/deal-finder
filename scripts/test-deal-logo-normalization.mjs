import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  inferPreferredBrand,
  inferPreferredType,
  normalizeDealRecord,
} from '../scraper/deal-normalization-utils.js';
import { normalizeLogoCacheRecord, repairCachedLogoReference } from './cache-deal-logos.mjs';

for (const title of ['Drei-Kunden: 10–25 % auf 2 Std. Padel je nach Spielzeit', 'Drei-Kunden: 10 % aufs Fitnessabo für Neumitglieder',
  'Bis zu 25 % auf Padel', '10 % weniger auf die Mitgliedschaft', '12,5 % auf Training']) {
  assert.equal(inferPreferredType({ title, description: 'Sende eine gratis SMS fuer deinen Code.', type: 'gratis' }), 'rabatt');
}
for (const title of ['Gratis Kaffee', '100 % kostenlos: Training', '1+1 Pizza gratis']) {
  assert.notEqual(inferPreferredType({ title, description: '25 % auf weitere Produkte.' }), 'rabatt');
}
const secondFree = { title: 'Zu jedem Döner ein zweiter gratis', type: 'gratis',
  description: 'Bei Dahab bekommst du zu jedem gekauften Döner einen zweiten gratis.' };
assert.equal(normalizeDealRecord(secondFree).type, 'bogo');
assert.equal(normalizeDealRecord({ ...secondFree, liveEditedFields: ['type'] }).type, 'gratis');
for (const title of ['Zu jedem Döner ein Getränk gratis', 'Zu jedem Döner kein zweiter gratis', 'Ein zweiter gratis?'])
  assert.notEqual(inferPreferredType({ title }), 'bogo');
const fitnessWithFoodAddOns = {
  id: 'fitness-fixture', brand: 'clever fit', category: 'fitness',
  title: 'Drei-Kunden: 10 % aufs Fitnessabo fuer Neumitglieder', type: 'rabatt',
  description: '25 % auf Add-ons wie Proteinshake und Kaffee. Kostenlose SMS mit CLEVER an 5353.',
  url: 'https://www.drei.at/de/dreiplus/ersparnisse/cleverfit/',
};
assert.equal(normalizeDealRecord(fitnessWithFoodAddOns).logo, '💪');
assert.equal(normalizeDealRecord({ ...fitnessWithFoodAddOns, type: 'gratis',
  description: 'Mit Drei sparst du als Neumitglied 10 % auf alle Mitgliedschaften. Sende CLEVER gratis per SMS an 5353.' }).type, 'rabatt');
assert.equal(normalizeDealRecord({ ...fitnessWithFoodAddOns, logo: '🏋️', liveEditedFields: ['logo'] }).logo, '🏋️');
assert.equal(normalizeDealRecord({ brand: 'Cafe Beispiel', category: 'essen', title: '1+1 Waffel gratis' }).logo, '🥞');

const mardenDelivery = {
  id: 'g2-mpwntm', brand: 'Marden', category: 'essen',
  title: 'Marden: 30 % auf ausgewählte Produkte bei Lieferando',
  url: 'https://www.lieferando.at/speisekarte/marden-1120-wien',
};
const normalizedMardenDelivery = normalizeDealRecord(mardenDelivery);
assert.equal(normalizedMardenDelivery.brand, 'Marden', 'the ordering channel does not replace the restaurant');
assert.equal(normalizeDealRecord(normalizedMardenDelivery).brand, 'Marden', 'a second writer must retain the merchant');
assert.equal(normalizeDealRecord({ ...mardenDelivery, brand: 'Lieferando', title: '30 % bei Lieferando' }).brand,
  'Lieferando', 'the slug does not authorize an identity repair');
assert.equal(normalizeDealRecord({ ...mardenDelivery, brand: 'Lieferando', title: '12 € ab 20 € in der Lieferando-App',
  url: 'https://www.lieferando.at/en/deals/voucher/' }).brand, 'Lieferando', 'a platform coupon keeps its issuer');

const protectedCacheInput = {
  ...fitnessWithFoodAddOns, title: '  Original | title  ', type: 'owner-type',
  description: 'Original | description', expires: 'Original expiry',
  votes: 17, custom: { approval: 'preserve', addresses: ['Original address'] },
};
const cacheOutput = normalizeLogoCacheRecord(protectedCacheInput);
assert.deepEqual(Object.fromEntries(Object.entries(cacheOutput).filter(([key]) => !['logo', 'logoUrl'].includes(key))), protectedCacheInput);
assert.deepEqual(normalizeLogoCacheRecord(cacheOutput), cacheOutput, 'logo refresh must be idempotent');

for (const brand of ['DerMann', 'Der Mann', 'Bäckerei DerMann', 'Bäckerei DerMann']) {
  assert.equal(normalizeDealRecord({brand,title:'26 % auf Snacks',url:'https://www.instagram.com/p/fixture/'}).logoUrl,
    'https://freefinder.at/assets/brand-logos/backerei-dermann-dermann-at.png');
}
for (const brand of ['Bäckerei Schwarz', 'Bäckerei Schwarz', 'Baeckerei Schwarz']) {
  assert.equal(normalizeDealRecord({brand,title:'3 Baguettes kaufen, 1 gratis',url:'https://www.bswien.at/aktionen'}).logoUrl,
    'https://freefinder.at/assets/brand-logos/backerei-schwarz-bswien-at.png');
}
for (const brand of ['Schwarzenberg', 'Schwarz Design', 'Bäckerei Anders']) {
  assert.doesNotMatch(normalizeDealRecord({brand,title:'Angebot',url:'https://example.com/'}).logoUrl||'',/backerei-(?:schwarz|dermann)-/);
}
const dreiCinema={brand:'KinoDonnerstag',title:'Drei-Kunden: 1+1 Kinotickets am Donnerstag',
 description:'Bei teilnehmenden Cineplexx-/Constantin-Film-Kinos. Drei-Vertrag und SMS-Code erforderlich.',
 url:'https://www.drei.at/de/dreiplus/ersparnisse/kinodonnerstag/'};
const cinema=normalizeDealRecord(dreiCinema);
assert.equal(cinema.brand,'Cineplexx / Constantin Film');
assert.equal(cinema.logo,'🎬');
assert.match(cinema.logoUrl,/cineplexx-cineplexx-at\.png$/);
assert.match(cinema.title,/Drei/);assert.match(cinema.description,/Drei-Vertrag/);
assert.notEqual(normalizeDealRecord({...dreiCinema,url:'https://example.com/kinodonnerstag/'}).brand,cinema.brand);
const magentaCinema={brand:'Magenta Moments',title:'1+1 Kinotickets am Dienstag für Magenta-Kunden',
 description:'Mit Magenta Moments dienstags bei Hollywood Megaplex und im Metropol Kino. QR-Code erforderlich.',
 url:'https://www.magenta.at/magenta-moments'};
const mega=normalizeDealRecord(magentaCinema);
assert.equal(mega.brand,'Hollywood Megaplex');assert.equal(mega.logo,'🎬');
assert.match(mega.logoUrl,/hollywood-megaplex-megaplex-at\.png$/);
assert.match(mega.description,/Magenta Moments/);
for(const brand of ['Hollywood Megaplex / Metropol','Hollywood-Megaplex']) {
 const row=normalizeDealRecord({...magentaCinema,brand,url:'https://www.megaplex.at/angebote/magenta-moments'});
 assert.equal(row.brand,'Hollywood Megaplex');assert.doesNotMatch(row.logoUrl,/magenta-moments/);
}
const genericCarrier=normalizeDealRecord({brand:'Magenta Moments',title:'Neuer Mobilfunktarif',url:'https://www.magenta.at/magenta-moments'});
assert.equal(genericCarrier.brand,'Magenta Moments');assert.match(genericCarrier.logoUrl,/magenta-moments/);
for(const brand of ['Noodle King','NoodleKing'])assert.match(normalizeDealRecord({brand,title:'20 % auf Nudelboxen',url:'https://www.instagram.com/p/example/'}).logoUrl,/noodle-king-noodleking-at\.png$/);
assert.doesNotMatch(normalizeDealRecord({brand:'Only Noodle',title:'Nudeln',url:'https://example.com/'}).logoUrl||'',/noodle-king/);
for(const category of ['essen','kaffee','kultur','fitness','reisen','technik','gottesdienste','unknown']) {
 const fallback=normalizeDealRecord({brand:'Unbekannter Anbieter',title:'Aktuelles Angebot',category,url:'https://example.com/',logo:'',logoUrl:''});
 assert.ok(fallback.logo?.trim(),category+' must keep a nonempty symbol without a known merchant or API request');
 assert.doesNotMatch(fallback.logoUrl||'',/drei|magenta|noodleking|cineplexx|megaplex/);
}

const logoTestDir = await fs.mkdtemp(path.join(os.tmpdir(), 'deal-logo-cache-'));
await fs.writeFile(path.join(logoTestDir, 'present.png'), Buffer.from([1, 2, 3]));
const logoBaseUrl = 'https://freefinder.at/assets/brand-logos';
const presentCachedLogo = await repairCachedLogoReference({
  brand: 'Present',
  logoUrl: `${logoBaseUrl}/present.png`,
}, { logoDir: logoTestDir, publicBaseUrl: logoBaseUrl });
assert.equal(presentCachedLogo.invalid, false);
const missingCachedLogo = await repairCachedLogoReference({
  brand: 'Missing',
  logoUrl: `${logoBaseUrl}/missing.png`,
}, { logoDir: logoTestDir, publicBaseUrl: logoBaseUrl });
assert.equal(missingCachedLogo.invalid, true);
assert.equal(missingCachedLogo.deal.logoUrl, '', 'a missing cached logo is cleared instead of aborting approvals');
const unsafeCachedLogo = await repairCachedLogoReference({
  brand: 'Unsafe',
  logoUrl: `${logoBaseUrl}/..%2Fsecret.png`,
}, { logoDir: logoTestDir, publicBaseUrl: logoBaseUrl });
assert.equal(unsafeCachedLogo.invalid, true);
assert.equal(unsafeCachedLogo.deal.logoUrl, '');
await fs.rm(logoTestDir, { recursive: true, force: true });

assert.equal(
  inferPreferredBrand({
    brand: 'Instagram',
    description: 'Unser abwechslungsreiches FoodMoments Lunch Special in 1090 Wien.',
    url: 'https://www.instagram.com/p/FOODMOMENTS/',
  }),
  'Instagram',
  'the letters dm inside FoodMoments must not identify the dm drugstore',
);
assert.equal(
  inferPreferredBrand({
    brand: 'Instagram',
    description: 'Bei dm in 1090 Wien gibt es heute 20 % Rabatt.',
    url: 'https://www.instagram.com/p/DMDEAL/',
  }),
  'dm',
  'an explicit standalone dm mention must still identify the retailer',
);

function expectNormalizedLogo(name, rawDeal, expected) {
  const normalized = normalizeDealRecord(rawDeal);
  for (const [key, value] of Object.entries(expected)) {
    if (key === 'logoUrlIncludes') {
      assert.match(normalized.logoUrl || '', value, `${name}: logoUrl`);
    } else {
      assert.equal(normalized[key], value, `${name}: ${key}`);
    }
  }
}

expectNormalizedLogo('official ANKER bakery uses the bundled official logo', {
  brand: 'ANKER', title: '20 % Rabatt auf Winterheissgetraenke', category: 'kaffee',
  url: 'https://www.ankerbrot.at/aktionen', logoUrl: '',
}, { logoUrlIncludes: /brand-logos\/anker-ankerbrot-at\.png$/ });
for (const url of ['https://www.anker.com/', 'https://ankerbrot.at.example.com/']) {
  assert.notEqual(normalizeDealRecord({ brand: 'Anker', title: 'Powerbank',
    category: 'shopping', url }).logoUrl, `${logoBaseUrl}/anker-ankerbrot-at.png`,
  'unrelated Anker electronics and lookalike domains must not use the bakery logo');
}
const officialAnker = await fs.readFile(new URL('../docs/assets/brand-logos/anker-ankerbrot-at.png', import.meta.url));
assert.equal(officialAnker.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
assert.ok(officialAnker.readUInt32BE(16) >= 160 && officialAnker.readUInt32BE(20) >= 160);

expectNormalizedLogo(
  'cached FreeFinder brand logo is preserved',
  {
    brand: 'CIG Wien',
    logo: '⛪',
    logoUrl: 'https://freefinder.at/assets/brand-logos/cig-wien-cigwien-at.png',
    title: 'CIG Wien',
    description:
      '⛪ CIG Wien - Christliche Internationale Gemeinde / Kirche - CIG - Christliche Internationale Gemeinde Wien. Evangelikale, zweisprachige Kirche in Wien.',
    type: 'gratis',
    category: 'kirche',
    source: 'Freikirchen Wien',
    url: 'https://www.cigwien.at',
    distance: 'Leebgasse 34, 1100 Wien',
  },
  {
    logo: '⛪',
    logoUrl: 'https://freefinder.at/assets/brand-logos/cig-wien-cigwien-at.png',
  },
);

expectNormalizedLogo(
  'CIG church text does not trigger Eis fallback',
  {
    brand: 'CIG Wien',
    logo: '⛪',
    logoUrl: 'https://www.google.com/s2/favicons?sz=128&domain_url=https://www.cigwien.at',
    title: 'CIG Wien',
    description:
      '⛪ CIG Wien - Christliche Internationale Gemeinde / Kirche - CIG - Christliche Internationale Gemeinde Wien. Evangelikale, zweisprachige Kirche in Wien.',
    type: 'gratis',
    category: 'kirche',
    source: 'Freikirchen Wien',
    url: 'https://www.cigwien.at',
    distance: 'Leebgasse 34, 1100 Wien',
  },
  {
    logo: '⛪',
    logoUrlIncludes: /brand-logos\/cig-wien-cigwien-at\.png$/,
  },
);

expectNormalizedLogo(
  'dominant title brand beats wrong submitted provider',
  {
    brand: "Dunkin'",
    title: 'Starbucks Austria gratis Kaffee am Geburtstag',
    description: 'Gratis Kaffee im Starbucks Store.',
    type: 'gratis',
    category: 'kaffee',
    url: 'https://www.instagram.com/reel/example/',
  },
  {
    brand: 'Starbucks',
    logo: '☕',
    logoUrlIncludes: /brand-logos\/starbucks-starbucks-at\.png$/,
  },
);

expectNormalizedLogo(
  'social creator is replaced by the merchant named in the title',
  {
    brand: 'Shaysfoodblog',
    ownerUsername: 'shaysfoodblog',
    title: '1+1 bei Burgerking nur bei der Foodora bis zum 31.08.',
    description: 'Burger Deal über foodora.',
    type: 'bogo',
    category: 'essen',
    url: 'https://www.instagram.com/reel/example/',
  },
  {
    brand: 'Burger King',
    logo: '🍔',
    logoUrlIncludes: /brand-logos\/burger-king-burgerking-at\.png$/,
  },
);

expectNormalizedLogo(
  'delivery platform logo does not replace an unknown restaurant emblem',
  {
    brand: 'Duru Juicy Kebabs',
    title: '1+1 deals, -30% discounts',
    description: 'Wolt makes it incredibly easy for you to discover and get what you want. Delivered to your home and office',
    type: 'bogo',
    category: 'essen',
    distance: 'Vienna, Austria',
    logoUrl: 'https://www.google.com/s2/favicons?sz=256&domain_url=https://wolt.com',
    url: 'https://wolt.com/de/aut/vienna/restaurant/duru-juicy-kebabs',
  },
  {
    brand: 'Duru Juicy Kebabs',
    title: '1+1-Angebote und 30% Rabatt bei Duru Juicy Kebabs',
    description: '',
    distance: 'Wien',
    type: 'bogo',
    logo: '🌯',
    logoUrl: '',
  },
);

expectNormalizedLogo(
  'social handle fragments before a pinned street address are removed',
  {
    brand: 'Balls & Clubs',
    title: '10% Rabatt auf Indoor-Minigolf bei Balls & Clubs',
    type: 'rabatt',
    category: 'freizeit',
    distance: 'ballsandclubs.austria 📍 Wollzeile 16, 1010 Wien',
  },
  {
    distance: 'Wollzeile 16, 1010 Wien',
  },
);

expectNormalizedLogo(
  'English BOGO title and multi-location text are localized',
  {
    brand: 'Burger King',
    title: '1+1 Crispy Chicken Sandwich Free',
    description: 'Two sandwiches for the price of one.',
    type: 'bogo',
    category: 'essen',
    distance: 'Multiple locations in Vienna',
  },
  {
    title: '1+1 Crispy Chicken Sandwich bei Burger King',
    distance: 'Mehrere Standorte in Wien',
  },
);

expectNormalizedLogo(
  'truncated scraped descriptions are hidden',
  {
    brand: 'Lieferando',
    title: '10 € Rabatt ab 20 € Bestellwert',
    description: 'Bei Lieferando gibt es 10 € Rabatt für Neukunden (ab 20 €',
    type: 'rabatt',
    category: 'essen',
  },
  {
    description: '',
  },
);

expectNormalizedLogo(
  'generic offer overview copy is not shown as a deal description',
  {
    brand: 'IKEA',
    title: 'Frühstück für 1 Euro',
    description: 'Entdecke die besten Angebote bei IKEA Österreich. Spare bei Möbeln, Deko und Haushaltsgeräten – alle laufenden Aktionen auf einen Blick!',
    type: 'rabatt',
    category: 'essen',
  },
  {
    description: '',
  },
);

expectNormalizedLogo(
  'description that only repeats title, validity and location is hidden',
  {
    brand: 'Alfies',
    title: '10 € Rabatt bei Alfies mit Code LISAMARIA10',
    description: '10€ Rabatt bei Alfies mit Code LISAMARIA10, gültig bis 26. August 2026 in Wien.',
    type: 'rabatt',
    category: 'supermarkt',
    distance: 'Wien',
    expiresOriginal: '2026-08-26',
  },
  {
    description: '',
  },
);

expectNormalizedLogo(
  'known brands use bundled high-resolution emblems',
  {
    brand: 'IKEA Restaurant',
    title: 'Frühstück für 1 Euro',
    type: 'rabatt',
    category: 'essen',
    url: 'https://www.ikea.com/at/de/stores/restaurant/',
  },
  {
    brand: 'IKEA',
    logoUrlIncludes: /brand-logos\/ikea-restaurant-ikea-com\.png$/,
  },
);

expectNormalizedLogo(
  'generic benefit copy is replaced by the provider from its target URL',
  {
    brand: 'attraktive Preise warten',
    title: '1+1 gratis bei attraktive Preise warten',
    description: '',
    type: 'bogo',
    category: 'technik',
    url: 'https://www.magenta.at/magenta-moments',
  },
  {
    brand: 'Magenta Moments',
    title: '1+1 gratis bei Magenta Moments',
    logoUrlIncludes: /brand-logos\/magenta-moments-magenta-at\.png$/,
  },
);

expectNormalizedLogo(
  'generic online location is replaced by the product brand',
  {
    brand: 'Online / Österreich',
    title: '130€ Umdenkbonus + 5€ Gutschein extra',
    description: 'Aktuelle Top AEG Gutscheine',
    type: 'gratis',
    category: 'shopping',
    url: 'https://www.gutscheine.at/aeg',
  },
  {
    brand: 'AEG',
    title: '130 € Umdenkbonus + 5 € Gutschein extra',
    type: 'gutschein',
  },
);

expectNormalizedLogo(
  'creator handle is replaced by a venue named in the title',
  {
    brand: '@kseniainvienna',
    title: 'Film Festival am Rathausplatz',
    type: 'gratis',
    category: 'kultur',
    url: 'https://www.tiktok.com/@kseniainvienna/video/example',
  },
  {
    brand: 'Film Festival am Rathausplatz',
    logo: '🎬',
  },
);

expectNormalizedLogo(
  'creator handle is replaced by a provider named in the caption',
  {
    brand: '@kseniainvienna',
    title: 'Gratis Drink bei @kseniainvienna',
    description: 'Gratis Getränk bei @kseniainvienna in Wien',
    viennaEvidence: {
      verified: true,
      detail: 'Vienna Dyson Styling Tour Pop-Up: get your hair styled and enjoy free drinks am Rathausplatz.',
    },
    type: 'gratis',
    category: 'kaffee',
    url: 'https://www.tiktok.com/@kseniainvienna/video/7678002441849425155',
  },
  {
    brand: 'Dyson',
    title: 'Gratis Haarstyling und Drinks beim Dyson Pop-up',
    category: 'beauty',
    logo: '💇',
  },
);

expectNormalizedLogo(
  'English numeric BOGO copy is normalized',
  {
    brand: 'Vienna Marriott Cascade Bar',
    title: 'Happy Hour: Buy 1 get 1 free drink (für 12,50€)',
    description: 'free',
    type: 'gratis',
    category: 'essen',
    url: 'https://www.viennamarriott-restaurants.com/en/cascade-bar',
  },
  {
    title: 'Happy Hour: 1+1 Drink (für 12,50 €)',
    type: 'bogo',
    description: '',
  },
);

expectNormalizedLogo(
  'coupon boilerplate does not turn a percentage discount into a free deal',
  {
    brand: 'Oral-B',
    title: '10% Gutschein für alles',
    description: 'Aktuelle Gutscheine, frisch geprüft & kostenlos sichern.',
    type: 'gratis',
    category: 'shopping',
    url: 'https://www.gutscheine.at/oral-b',
  },
  {
    type: 'rabatt',
    logo: '🏷️',
    description: '',
  },
);

expectNormalizedLogo(
  'euro coupon remains a voucher despite free aggregator boilerplate',
  {
    brand: 'TUI',
    title: '40 € TUI Coupon für Top-Reiseziele',
    description: 'Aktuelle Gutscheine, frisch geprüft & kostenlos sichern.',
    type: 'gratis',
    category: 'reisen',
    url: 'https://www.gutscheine.at/tui',
  },
  {
    type: 'gutschein',
    description: '',
  },
);

expectNormalizedLogo(
  'generic benefit-page call to action is not shown as a deal description',
  {
    brand: 'Nordsee',
    title: '1+1 Wrap gratis bei Nordsee',
    description: 'Hier erfährst du mehr über deinen Vorteil bei Nordsee >> informieren',
    type: 'bogo',
    category: 'essen',
    url: 'https://www.drei.at/de/dreiplus/ersparnisse/nordsee/',
  },
  {
    description: '',
  },
);

expectNormalizedLogo(
  'written Pizzamann buy-two-get-one copy is BOGO and expiry text is deduplicated',
  {
    brand: 'Pizzamann',
    title: 'Gratis Extra-Pizza jeden Donnerstag bei Pizzamann',
    description: 'Beim Kauf von 2 Pizzen ist die günstigere gratis dazu. >> Mehr erfahren',
    type: 'freebie',
    category: 'essen',
    expiresOriginal: 'jeden Donnerstag Donnerstag',
    url: 'https://www.drei.at/de/dreiplus/ersparnisse/pizza-mann/',
  },
  {
    type: 'bogo',
    description: 'Beim Kauf von 2 Pizzen ist die günstigere gratis dazu.',
    expiresOriginal: 'jeden Donnerstag',
    logoUrlIncludes: /brand-logos\/pizzamann-pizzamann-at\.png$/,
  },
);

expectNormalizedLogo(
  'Ryanair uses its bundled high-resolution app emblem',
  {
    brand: 'Ryanair',
    title: 'Flüge ab 19,99 €',
    type: 'rabatt',
    category: 'reisen',
    url: 'https://www.ryanair.com/at/de',
  },
  {
    logoUrlIncludes: /brand-logos\/ryanair-ryanair-com\.png$/,
  },
);

expectNormalizedLogo(
  'Wolt uses its bundled high-resolution app emblem',
  {
    brand: 'Wolt',
    title: '12 € Gutschein bei Wolt',
    type: 'gutschein',
    category: 'essen',
    url: 'https://wolt.com/de/aut/vienna',
  },
  {
    logoUrlIncludes: /brand-logos\/wolt-wolt-com\.png$/,
  },
);

expectNormalizedLogo(
  'truncated Pizzamann qualifier is removed and 2 plus 1 is BOGO',
  {
    brand: 'Pizzamann',
    title: 'Jeden Donnerstag: 2 Pizzen kaufen, 1 Pizza gratis (für Drei',
    description: 'Beim Kauf von 2 Pizzen ist 1 Pizza gratis.',
    type: 'freebie',
    category: 'essen',
    url: 'https://www.drei.at/de/business/vorteile/pizzamann/',
  },
  {
    title: 'Jeden Donnerstag: 2 Pizzen kaufen, 1 Pizza gratis',
    type: 'bogo',
  },
);

expectNormalizedLogo(
  'social creator is replaced by the merchant named in the description',
  {
    brand: 'lisa.maria.b',
    ownerUsername: 'lisa.maria.b',
    title: 'Indoor-Minigolf mitten in Wien',
    description: '10% Rabattcode LISAMARIA bei ballsandclubs.austria.',
    type: 'rabatt',
    category: 'essen',
    url: 'https://www.instagram.com/reel/example/',
  },
  {
    brand: 'Balls & Clubs',
    category: 'freizeit',
    logo: '⛳',
    logoUrlIncludes: /brand-logos\/balls-and-clubs-ballsandclubs-at\.png$/,
    description: '18 abwechslungsreiche Indoor-Minigolf-Bahnen in der Wollzeile 16, 1010 Wien; Online-Reservierung empfohlen.',
  },
);

expectNormalizedLogo(
  'merchant brand polluted with a repeated promo code is repaired',
  {
    brand: 'Balls&Clubs Minigolf Wien mit Code LISAMARIA',
    title: '10% Rabatt auf Indoor-Minigolf bei Balls&Clubs Minigolf Wien mit Code LISAMARIA mit Code LISAMARIA',
    description: '18 abwechslungsreiche Indoor-Minigolf-Bahnen in der Wollzeile 16, 1010 Wien; Online-Reservierung empfohlen.',
    type: 'rabatt',
    category: 'freizeit',
    url: 'https://www.instagram.com/reel/example/',
  },
  {
    brand: 'Balls & Clubs',
    title: '10% Rabatt auf Indoor-Minigolf bei Balls & Clubs mit Code LISAMARIA',
    logo: '⛳',
    logoUrlIncludes: /brand-logos\/balls-and-clubs-ballsandclubs-at\.png$/,
  },
);

expectNormalizedLogo(
  'known truncated Foodsharing copy is replaced with a complete sentence',
  {
    brand: 'Foodsharing',
    title: 'GRATIS Lebensmittel abholen',
    description: 'Auf foodsharing.de kannst du deine Lebensmittel vor dem Verfall an soziale Einrichtungen oder andere Personen',
    type: 'gratis',
    category: 'essen',
    url: 'https://foodsharing.at/',
  },
  {
    description: 'Über foodsharing.at kannst du Lebensmittel kostenlos retten, teilen und abholen.',
  },
);

expectNormalizedLogo(
  'serialized object placeholders are not user-facing descriptions',
  {
    brand: 'OMV VIVA',
    title: 'Gratis Iced Matcha Latte testen',
    description: '[object Object]',
    type: 'gratis',
    category: 'kaffee',
  },
  {
    description: '',
  },
);

expectNormalizedLogo(
  'generic coupon directory copy is not used as a deal description',
  {
    brand: 'Lieferando',
    title: '12 € Rabatt auf erste Bestellung (Neukunden)',
    description: 'Alle aktuellen Lieferando Gutscheine & Rabatte auf GuteGutscheine.at einlösen und sofort profitieren: Lieferando.at Gutschein: 10% Rabatt mit derm Stempelkarten-Programm.',
    type: 'rabatt',
    category: 'essen',
  },
  {
    description: '',
  },
);

expectNormalizedLogo(
  'visible HTML entities are decoded',
  {
    brand: 'Lieferando',
    title: 'Gratis Lieferando+',
    description: '3 Monate keine Liefergeb&uuml;hren &amp; gratis Zustellung',
    type: 'gratis',
    category: 'essen',
    url: 'https://www.lieferando.at/',
  },
  {
    description: '3 Monate keine Liefergebühren & gratis Zustellung',
  },
);

expectNormalizedLogo(
  'wrong cached logo is replaced when brand is corrected',
  {
    brand: "Dunkin'",
    logoUrl: 'https://freefinder.at/assets/brand-logos/dunkin-dunkin-at.png',
    title: 'Starbucks Austria gratis Kaffee am Geburtstag',
    description: 'Gratis Kaffee im Starbucks Store.',
    type: 'gratis',
    category: 'kaffee',
    url: 'https://www.instagram.com/reel/example/',
  },
  {
    brand: 'Starbucks',
    logo: '☕',
    logoUrlIncludes: /brand-logos\/starbucks-starbucks-at\.png$/,
  },
);

expectNormalizedLogo(
  'known brand ignores publisher favicon',
  {
    brand: 'Westfield Club',
    logo: '🛍️',
    logoUrl: 'https://www.google.com/s2/favicons?sz=128&domain_url=https://kurier.at',
    title: '1+1 Gratis Pancake-Kaffee Combo',
    description: 'Westfield Club Angebot in der SCS.',
    type: 'bogo',
    category: 'shopping',
    source: 'Vienna Promo Radar',
    url: 'https://news.google.com/rss/articles/example',
  },
  {
    brand: 'Westfield Club',
    logo: '🛍️',
    logoUrlIncludes: /brand-logos\/westfield-club-westfield-com\.png$/,
  },
);

expectNormalizedLogo(
  'KFC on a Lieferando target keeps the KFC emblem',
  {
    brand: 'KFC Wien',
    logo: '🛵',
    logoUrl: 'https://freefinder.at/assets/brand-logos/kfc-wien-lieferando-at.png',
    title: '2 for 1 Deal (Buy one get one free)',
    description: 'KFC Standorte in Wien',
    type: 'bogo',
    category: 'essen',
    url: 'https://www.lieferando.at/en/menu/kfc-wien-millennium-city',
  },
  {
    brand: 'KFC',
    logo: '🍗',
    logoUrl: 'https://freefinder.at/assets/brand-logos/kfc-wien-kfc-at.png',
  },
);

expectNormalizedLogo(
  'Lieferando uses its cached high resolution emblem',
  {
    brand: 'Lieferando',
    title: 'Gratis Lieferando+ für 90 Tage',
    description: 'Exklusiv für Drei Kund:innen.',
    type: 'gratis',
    category: 'essen',
    url: 'https://www.drei.at/de/dreiplus/ersparnisse/lieferando/',
  },
  {
    brand: 'Lieferando',
    logo: '🛵',
    logoUrl: 'https://freefinder.at/assets/brand-logos/lieferando-lieferando-at.png',
  },
);

expectNormalizedLogo(
  'Vapiano uses its cached official emblem',
  {
    brand: 'Vapiano',
    title: '1+1 gratis Pizza (Studentenrabatt)',
    description: 'Vapiano Wien Studentenrabatt.',
    type: 'bogo',
    category: 'essen',
    url: 'https://www.vapiano.at/',
  },
  {
    brand: 'Vapiano',
    logo: '🍝',
    logoUrl: 'https://freefinder.at/assets/brand-logos/vapiano-vapiano-at.png',
  },
);

expectNormalizedLogo(
  'OMV VIVA uses its cropped official emblem',
  {
    brand: 'OMV VIVA',
    title: 'Gratis Iced Matcha Latte testen',
    description: 'Gratis in OMV Stationen Wien testen.',
    type: 'gratis',
    category: 'kaffee',
    url: 'https://www.joe-club.at/partner/omv',
  },
  {
    brand: 'OMV VIVA',
    logo: '⛽',
    logoUrl: 'https://freefinder.at/assets/brand-logos/omv-viva-omv-at.png',
  },
);

expectNormalizedLogo(
  'Joom is not confused with the similarly named joe club',
  {
    id: 'gs-17484',
    brand: 'joo',
    title: '10% Gutschein für alles bei joo',
    type: 'rabatt',
    category: 'supermarkt',
    url: 'https://www.gutscheine.at/joom',
    logoUrl: 'https://freefinder.at/assets/brand-logos/joo-joe-club-at.png',
  },
  {
    brand: 'Joom',
    title: '10% Gutschein für alles bei Joom',
    category: 'shopping',
    logo: '🛒',
    logoUrlIncludes: /domain_url=https:\/\/joom\.com$/,
  },
);

expectNormalizedLogo(
  'joe club URLs still resolve to the full loyalty-club brand',
  {
    brand: 'jö Bonus Club',
    title: 'Neue Vorteile im jö Bonus Club',
    type: 'rabatt',
    category: 'supermarkt',
    url: 'https://www.joe-club.at/vorteile',
  },
  {
    brand: 'jö Bonus Club',
    logo: '💳',
    logoUrlIncludes: /domain_url=https:\/\/joe-club\.at$/,
  },
);

expectNormalizedLogo(
  'direct unknown provider host can supply logo',
  {
    brand: 'Rooni Restaurant',
    title: 'Gratis Ramen zur Eröffnung',
    description: 'Rooni Restaurant Wien',
    type: 'gratis',
    category: 'essen',
    url: 'https://rooni.at/menu',
  },
  {
    logo: '🍜',
    logoUrlIncludes: /rooni\.at/,
  },
);

expectNormalizedLogo(
  'source-like social host is not used as brand logo',
  {
    brand: 'krimskramsmensch',
    title: 'Ramen Deal in Wien',
    description: 'Instagram Reel mit Food-Angebot',
    type: 'rabatt',
    category: 'essen',
    url: 'https://www.instagram.com/reel/DZ4k5fCOVAK/',
  },
  {
    logo: '🍜',
    logoUrl: '',
  },
);

expectNormalizedLogo(
  'submitted social handle brand is prettified and gets cached domain logo',
  {
    id: 'community:0dac331a-eeb2-42e8-b2bb-e8f1e2aa5007',
    brand: 'Centimeter_vienna',
    title: 'Gratis 2. Schnitzel mit Schulzeugnis',
    description: '1.7 - 7.7: Bestelle ein Schnitzel, das 2. gibt es gratis dazu.',
    type: 'gratis',
    category: 'essen',
    url: 'https://www.instagram.com/reel/example/',
  },
  {
    brand: 'Centimeter Wien',
    logo: '🍽️',
    logoUrlIncludes: /brand-logos\/centimeter-vienna-centimeter-at\.png$/,
  },
);

expectNormalizedLogo(
  'OMV VIVA variants keep the cafe brand instead of generic OMV',
  {
    id: 'joe-omv-viva-free-taste-flur7',
    brand: 'OMV',
    logoUrl: 'https://freefinder.at/assets/brand-logos/omv-viva-omv-at.png',
    title: 'Gratis Sunny Orange Espresso testen',
    description: 'Gratis • Gratis Sunny Orange Espresso testen • OMV Stationen Wien • 2026-08-30T23:59:59.999Z',
    type: 'gratis',
    category: 'kaffee',
    url: 'https://www.joe-club.at/partner/omv#sunny-orange-espresso',
  },
  {
    brand: 'OMV VIVA',
    description: '',
    logoUrl: 'https://freefinder.at/assets/brand-logos/omv-viva-omv-at.png',
  },
);

expectNormalizedLogo(
  'mojibake text is repaired in visible fields',
  {
    brand: 'Therme Wien',
    title: '50% Rabatt bei Therme Wien',
    description: '50% Rabatt bei Therme Wien für Drei Kunden',
    type: 'rabatt',
    category: 'kultur',
    url: 'https://www.drei.at/de/dreiplus/ersparnisse/therme-wien/',
    distance: 'Ãsterreich',
    expiryDisplayText: 'regelmÃ¤Ãig / laut Quelle',
  },
  {
    brand: 'Therme Wien',
    distance: 'Österreich',
    expiryDisplayText: '',
    logoUrlIncludes: /brand-logos\/therme-wien-thermewien-at\.png$/,
  },
);

expectNormalizedLogo(
  'Intersport is not mistaken for SPAR',
  {
    brand: 'Intersport',
    title: 'Bikeleasing mit FIRMENRADL und spare bis zu 42 %',
    description: 'Aktuelles Angebot von Intersport.',
    type: 'rabatt',
    category: 'sport',
    source: 'Intersport',
    url: 'https://www.intersport.at/firmenradl/',
  },
  {
    brand: 'Intersport',
    logo: '⛷️',
    logoUrlIncludes: /intersport\.at/,
  },
);

expectNormalizedLogo(
  'the verb sparen does not replace the Apple brand with SPAR',
  {
    brand: 'Apple',
    title: 'AppleCare+ für Studierende',
    description: 'Qualifizierte Studierende und Lehrkräfte sparen bis zu 10 %.',
    type: 'rabatt',
    category: 'technik',
    source: 'Apple Store',
    url: 'https://www.apple.com/at-edu/shop/',
  },
  {
    brand: 'Apple',
    logo: '🍎',
    logoUrlIncludes: /apple\.com/,
  },
);

console.log('Deal logo normalization checks passed.');
