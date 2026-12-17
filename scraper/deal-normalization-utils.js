import { normalizeCategoryForScraper } from './category-utils.js';
import { explicitFoodMerchant, isDirectMessageInstruction } from './deal-factual-guards.js';
import { sanitizePublicDealText } from './public-deal-text.js';
import { cardEditorialWhen } from './deal-card-editor.js';
import { concreteFoodOfferTitle, isMenuLabel, isPromotionalIntro, polishOfferTitle, stripSlackEmojiCodes } from './offer-title-utils.js';
import { isCommunitySubmission } from './community-identity-utils.js';
import { hasReviewedOfferPeriod } from './offer-period-fields.js';
import { matchingScheduledOffer } from './explicit-offer-period.js';

const PUBLIC_BRAND_LOGO_BASE_URL = 'https://freefinder.at/assets/brand-logos';

const BRAND_RULES = [
  // Merchant spellings present in their captured original announcements.
  { key: 'abrakebapra', name: 'Abra Kebapra', logo: '🥙', category: 'essen' },
  { key: 'abra kebapra', name: 'Abra Kebapra', logo: '🥙', category: 'essen' },
  { key: 'zushimarket', name: 'Zushi Market', logo: '🍣', category: 'essen' },
  { key: 'zushi market', name: 'Zushi Market', logo: '🍣', category: 'essen' },
  { key: 'noodle king', name: 'Noodle King', logo: '🍜', category: 'essen', domain: 'noodleking.at', logoFile: 'noodle-king-noodleking-at.png' },
  { key: 'noodleking', name: 'Noodle King', logo: '🍜', category: 'essen', domain: 'noodleking.at', logoFile: 'noodle-king-noodleking-at.png' },
  { key: 'cineplexx', name: 'Cineplexx / Constantin Film', logo: '🎬', category: 'kultur', domain: 'cineplexx.at', logoFile: 'cineplexx-cineplexx-at.png' },
  { key: 'hollywood megaplex', name: 'Hollywood Megaplex', logo: '🎬', category: 'kultur', domain: 'megaplex.at', logoFile: 'hollywood-megaplex-megaplex-at.png' },
  { key: 'hollywood-megaplex', name: 'Hollywood Megaplex', logo: '🎬', category: 'kultur', domain: 'megaplex.at', logoFile: 'hollywood-megaplex-megaplex-at.png' },
  { key: 'bäckerei schwarz', name: 'Bäckerei Schwarz', logo: '🥖', category: 'essen', domain: 'bswien.at', logoFile: 'backerei-schwarz-bswien-at.png' },
  { key: 'baeckerei schwarz', name: 'Bäckerei Schwarz', logo: '🥖', category: 'essen', domain: 'bswien.at', logoFile: 'backerei-schwarz-bswien-at.png' },
  { key: 'dermann', name: 'Bäckerei DerMann', logo: '🥐', category: 'essen', domain: 'dermann.at', logoFile: 'backerei-dermann-dermann-at.png' },
  { key: 'der mann', name: 'Bäckerei DerMann', logo: '🥐', category: 'essen', domain: 'dermann.at', logoFile: 'backerei-dermann-dermann-at.png' },
  { key: 'duruvienna', name: 'Duru Döner', logo: '🌯', category: 'essen' },
  { key: 'duru döner', name: 'Duru Döner', logo: '🌯', category: 'essen' },
  { key: 'duru kebap', name: 'Duru Döner', logo: '🌯', category: 'essen' },
  { key: 'centimeter_vienna', name: 'Centimeter Wien', logo: '🍽️', category: 'essen', domain: 'centimeter.at', logoFile: 'centimeter-vienna-centimeter-at.png' },
  { key: 'centimeter vienna', name: 'Centimeter Wien', logo: '🍽️', category: 'essen', domain: 'centimeter.at', logoFile: 'centimeter-vienna-centimeter-at.png' },
  { key: 'centimeter', name: 'Centimeter Wien', logo: '🍽️', category: 'essen', domain: 'centimeter.at', logoFile: 'centimeter-vienna-centimeter-at.png' },
  { key: 'chocoberry', name: 'Chocoberry', logo: '🍓', category: 'essen', domain: 'chocoberry.at' },
  { key: 'aida', name: 'AIDA', logo: '🍦', category: 'essen', domain: 'aida.at' },
  { key: 'tomochan', name: 'Tomochan Ramen', logo: '🍜', category: 'essen' },
  { key: 'apapika', name: 'Apapika', logo: '🍲', category: 'essen', domain: 'apapika.com', logoFile: 'apapika-apapika-com.png' },
  { key: 'honu tiki', name: 'Honu Tiki Bowls', logo: '🥗', category: 'essen', domain: 'honutikibowls.com', logoFile: 'honu-tiki-bowls-honutikibowls-com.png' },
  { key: 'öh mensa', name: 'ÖH Mensa Wien', logo: '🍽️', category: 'essen', domain: 'oeh.ac.at', logoFile: 'oh-mensa-wien-oeh-ac-at.png' },
  { key: 'oeh mensa', name: 'ÖH Mensa Wien', logo: '🍽️', category: 'essen', domain: 'oeh.ac.at', logoFile: 'oh-mensa-wien-oeh-ac-at.png' },
  { key: 'oh mensa', name: 'ÖH Mensa Wien', logo: '🍽️', category: 'essen', domain: 'oeh.ac.at', logoFile: 'oh-mensa-wien-oeh-ac-at.png' },
  { key: 'raiffeisen raiffeistag', name: 'Raiffeisen RaiffEIStag', logo: '🍦', category: 'essen', domain: 'raiffeisen.at', logoFile: 'raiffeisen-raiffeistag-raiffeisen-at.png' },
  { key: 'mcdonald', name: "McDonald's", logo: '🍟', category: 'essen', domain: 'mcdonalds.at', logoFile: 'mcdonald-s-mcdonalds-at.png' },
  { key: 'mcdonalds', name: "McDonald's", logo: '🍟', category: 'essen', domain: 'mcdonalds.at', logoFile: 'mcdonald-s-mcdonalds-at.png' },
  { key: 'burger king', name: 'Burger King', logo: '🍔', category: 'essen', domain: 'burgerking.at', logoFile: 'burger-king-burgerking-at.png' },
  { key: 'burgerking', name: 'Burger King', logo: '🍔', category: 'essen', domain: 'burgerking.at', logoFile: 'burger-king-burgerking-at.png' },
  { key: 'kfc', name: 'KFC', logo: '🍗', category: 'essen', domain: 'kfc.at', logoFile: 'kfc-wien-kfc-at.png' },
  { key: 'starbucks', name: 'Starbucks', logo: '☕', category: 'kaffee', domain: 'starbucks.at', logoFile: 'starbucks-starbucks-at.png' },
  { key: 'foodora', name: 'foodora', logo: '🍴', category: 'essen', domain: 'foodora.at', logoFile: 'foodora-foodora-at.png' },
  { key: 'alfies', name: 'Alfies', logo: '🛒', category: 'supermarkt', domain: 'alfies.at', logoFile: 'alfies-alfies-at.png' },
  { key: 'balls & clubs', name: 'Balls & Clubs', logo: '⛳', category: 'freizeit', domain: 'ballsandclubs.at', logoFile: 'balls-and-clubs-ballsandclubs-at.png' },
  { key: 'balls&clubs', name: 'Balls & Clubs', logo: '⛳', category: 'freizeit', domain: 'ballsandclubs.at', logoFile: 'balls-and-clubs-ballsandclubs-at.png' },
  { key: 'balls and clubs', name: 'Balls & Clubs', logo: '⛳', category: 'freizeit', domain: 'ballsandclubs.at', logoFile: 'balls-and-clubs-ballsandclubs-at.png' },
  { key: 'ballsandclubs', name: 'Balls & Clubs', logo: '⛳', category: 'freizeit', domain: 'ballsandclubs.at', logoFile: 'balls-and-clubs-ballsandclubs-at.png' },
  { key: 'domino', name: "Domino's Pizza", logo: '🍕', category: 'essen', domain: 'dominos.at' },
  { key: 'dominos', name: "Domino's Pizza", logo: '🍕', category: 'essen', domain: 'dominos.at' },
  { key: 'dunkin', name: "Dunkin'", logo: '☕', category: 'kaffee', domain: 'dunkin.at', logoFile: 'dunkin-dunkin-at.png' },
  { key: 'tchibo', name: 'Tchibo', logo: '☕', category: 'kaffee', domain: 'tchibo.at' },
  { key: 'nespresso', name: 'Nespresso', logo: '☕', category: 'kaffee', domain: 'nespresso.com' },
  { key: 'sephora', name: 'SEPHORA', logo: '💄', category: 'beauty', domain: 'sephora.at' },
  { key: 'thalia', name: 'Thalia', logo: '📚', category: 'shopping', domain: 'thalia.at', logoFile: 'thalia-thalia-at.png' },
  { key: 'intimissimi', name: 'Intimissimi', logo: '🧦', category: 'shopping', domain: 'intimissimi.com' },
  { key: 'bipa', name: 'BIPA', logo: '💄', category: 'beauty', domain: 'bipa.at' },
  { key: 'dm', name: 'dm', logo: '🧴', category: 'beauty', domain: 'dm.at' },
  { key: 'muller', name: 'Muller', logo: '💋', category: 'beauty', domain: 'mueller.at' },
  { key: 'mueller', name: 'Muller', logo: '💋', category: 'beauty', domain: 'mueller.at' },
  { key: 'apple', name: 'Apple', logo: '🍎', category: 'technik', domain: 'apple.com' },
  { key: 'dyson', name: 'Dyson', logo: '💇', category: 'beauty', domain: 'dyson.at', logoFile: 'dyson-dyson-at.png' },
  { key: 'intersport', name: 'Intersport', logo: '⛷️', category: 'sport', domain: 'intersport.at' },
  { key: 'sportscheck', name: 'Sportscheck', logo: '🏃', category: 'sport', domain: 'sportscheck.at' },
  { key: 'spar', name: 'SPAR', logo: '🛒', category: 'supermarkt', domain: 'spar.at' },
  { key: 'billa', name: 'BILLA', logo: '🛒', category: 'supermarkt', domain: 'billa.at', logoFile: 'billa-billa-at.png' },
  { key: 'hofer', name: 'HOFER', logo: '🛒', category: 'supermarkt', domain: 'hofer.at' },
  { key: 'lidl', name: 'Lidl', logo: '🛒', category: 'supermarkt', domain: 'lidl.at' },
  { key: 'ikea', name: 'IKEA', logo: '🪑', category: 'shopping', domain: 'ikea.com', logoFile: 'ikea-restaurant-ikea-com.png' },
  { key: 'xxxlutz', name: 'XXXLutz', logo: '🪑', category: 'shopping', domain: 'xxxlutz.at' },
  { key: 'botanischer garten', name: 'Botanischer Garten der Universität Wien', logo: '🌿', category: 'kultur' },
  { key: 'shell', name: 'Shell Österreich', logo: '⛽', category: 'kaffee', domain: 'shell.at' },
  { key: 'european street food festival', name: 'European Street Food Festival', logo: '🌮', category: 'essen' },
  { key: 'vienna coffee festival', name: 'Vienna Coffee Festival', logo: '☕', category: 'kaffee' },
  { key: 'rooni', name: 'Rooni Restaurant', logo: '🍜', category: 'essen' },
  { key: 'leopoldauer alm', name: 'Leopoldauer Alm', logo: '🍖', category: 'essen' },
  { key: 'jala falafel', name: 'Jala Falafel', logo: '🧆', category: 'essen' },
  { key: 'burgallio', name: 'Burgallio', logo: '🍔', category: 'essen' },
  { key: 'cavallo', name: 'Cavallo Vienna', logo: '🍝', category: 'essen' },
  { key: 'tybah', name: 'Tybah Pizzeria-Ristorante', logo: '🍕', category: 'essen' },
  { key: 'eismacher', name: 'Der Eismacher', logo: '🍨', category: 'essen' },
  { key: 'ben & jerry', name: "Ben & Jerry's", logo: '🍦', category: 'essen', domain: 'benjerry.at' },
  { key: 'nordsee', name: 'NORDSEE', logo: '🐟', category: 'essen', domain: 'nordsee.com', logoFile: 'nordsee-nordsee-com.png' },
  { key: 'donauturm', name: 'Donauturm', logo: '🗼', category: 'kultur' },
  { key: 'genuss-festival', name: 'Genuss-Festival Wien', logo: '🧀', category: 'essen' },
  { key: 'momax', name: 'mömax Restaurant', logo: '🛋️', category: 'essen' },
  { key: 'mömax', name: 'mömax Restaurant', logo: '🛋️', category: 'essen' },
  { key: 'vapiano', name: 'Vapiano', logo: '🍝', category: 'essen', domain: 'vapiano.at', logoFile: 'vapiano-vapiano-at.png' },
  { key: 'too good to go', name: 'Too Good To Go', logo: '🍴', category: 'essen', domain: 'toogoodtogo.com', logoFile: 'too-good-to-go-toogoodtogo-com.png' },
  { key: 'grill heaven', name: 'Grill Heaven Wien', logo: '🔥', category: 'essen' },
  { key: 'gigafit', name: 'GigaFit', logo: '💪', category: 'fitness' },
  { key: 'datri boxing', name: 'Datri Boxing', logo: '🥊', category: 'fitness' },
  { key: 'asiannight', name: 'ASIANNIGHT', logo: '🎟️', category: 'kultur' },
  { key: 'frishwienxtra', name: 'WIENXTRA', logo: '🎬', category: 'kultur' },
  { key: 'wienxtra', name: 'WIENXTRA', logo: '🎬', category: 'kultur' },
  { key: 'ori fusion', name: 'Ori Fusion Kitchen', logo: '🥢', category: 'essen' },
  { key: 'das lugeck', name: 'Das Lugeck', logo: '🍽️', category: 'essen' },
  { key: 'restaurant roth', name: 'Restaurant ROTH', logo: '🍽️', category: 'essen' },
  { key: 'restaurantroth', name: 'Restaurant ROTH', logo: '🍽️', category: 'essen' },
  { key: 'restaurant bierraum', name: 'Restaurant Bierraum', logo: '🍝', category: 'essen' },
  { key: 'bierraum', name: 'Restaurant Bierraum', logo: '🍝', category: 'essen' },
  { key: 'afterfive', name: 'Afterfive', logo: '🎉', category: 'kultur' },
  { key: 'spelunke', name: 'Spelunke', logo: '🍽️', category: 'essen', domain: 'spelunke.at' },
  { key: 'klavier galerie', name: 'Klavier Galerie', logo: '🎹', category: 'shopping' },
  { key: 'klaviergalerie', name: 'Klavier Galerie', logo: '🎹', category: 'shopping' },
  { key: 'deva', name: 'DEVA', logo: '🛒', category: 'shopping' },
  { key: 'hci kitchen', name: 'HCI Kitchen', logo: '🍳', category: 'essen' },
  { key: 'healthy cooking innovation', name: 'HCI Kitchen', logo: '🍳', category: 'essen' },
  { key: 'whatseat', name: 'WhatsEat', logo: '🍽️', category: 'essen' },
  { key: 'coffee u-boot', name: 'Coffee U-Boot 1060', logo: '☕', category: 'kaffee' },
  { key: 'wolke pizza', name: 'WOLKE Pizza', logo: '🍕', category: 'essen' },
  { key: 'makotoya', name: 'Ramen Makotoya', logo: '🍜', category: 'essen' },
  { key: "mama's crepes", name: "Mama's Crêpes & Shakes", logo: '🥞', category: 'essen' },
  { key: 'mamas crepes', name: "Mama's Crêpes & Shakes", logo: '🥞', category: 'essen' },
  { key: 'rafas', name: 'RAFAS', logo: '🥐', category: 'essen' },
  { key: 'chasen brew', name: 'Chasen Brew', logo: '🍵', category: 'kaffee' },
  { key: 'wiener eistraum', name: 'Wiener Eistraum', logo: '⛸️', category: 'events' },
  { key: 'donauinselfest', name: 'Donauinselfest', logo: '🎸', category: 'kultur', preferFallback: true },
  { key: 'foodsharing', name: 'Foodsharing', logo: '🍴', category: 'essen', domain: 'foodsharing.at', logoFile: 'foodsharing-foodsharing-at.png' },
  { key: 'peter hahn', name: 'Peter Hahn', logo: '👗', category: 'shopping' },
  { key: 'pneus online', name: 'Pneus Online', logo: '🛞', category: 'shopping' },
  { key: 'omv viva', name: 'OMV VIVA', logo: '⛽', category: 'shopping', domain: 'omv.at', logoFile: 'omv-viva-omv-at.png' },
  { key: 'omv maxxmotion', name: 'OMV MaxxMotion', logo: '⛽', category: 'shopping', domain: 'omv.at', logoFile: 'omv-viva-omv-at.png' },
  { key: 'omv', name: 'OMV', logo: '⛽', category: 'shopping', domain: 'omv.at', logoFile: 'omv-viva-omv-at.png' },
  { key: 'spotify', name: 'Spotify', logo: '🎵', category: 'streaming', domain: 'spotify.com', logoFile: 'spotify-spotify-com.png' },
  { key: 'evo fitness', name: 'EVO Fitness', logo: '💪', category: 'fitness', domain: 'evofitness.at', logoFile: 'evo-fitness-evofitness-at.png' },
  { key: 'joom', name: 'Joom', logo: '🛒', category: 'shopping', domain: 'joom.com' },
  { key: 'jo bonus club', name: 'jö Bonus Club', logo: '💳', category: 'supermarkt', domain: 'joe-club.at' },
  { key: 'joe-club', name: 'jö Bonus Club', logo: '💳', category: 'supermarkt', domain: 'joe-club.at' },
  { key: 'wolt', name: 'Wolt', logo: '🛵', category: 'essen', domain: 'wolt.com', logoFile: 'wolt-wolt-com.png' },
  { key: 'lieferando', name: 'Lieferando', logo: '🛵', category: 'essen', domain: 'lieferando.at', logoFile: 'lieferando-lieferando-at.png' },
  { key: 'magenta moments', name: 'Magenta Moments', logo: '🎁', category: 'technik', domain: 'magenta.at', logoFile: 'magenta-moments-magenta-at.png', benefitIssuer: true },
  { key: 'magenta.at', name: 'Magenta Moments', logo: '🎁', category: 'technik', domain: 'magenta.at', logoFile: 'magenta-moments-magenta-at.png', benefitIssuer: true },
  { key: 'aeg', name: 'AEG', logo: '🏠', category: 'shopping', domain: 'aeg.at', logoFile: 'aeg-aeg-at.png' },
  { key: 'pizzamann', name: 'Pizzamann', logo: '🍕', category: 'essen', domain: 'pizzamann.at', logoFile: 'pizzamann-pizzamann-at.png' },
  { key: 'vienna marriott', name: 'Vienna Marriott Cascade Bar', logo: '🍸', category: 'bars', domain: 'viennamarriott-restaurants.com', logoFile: 'vienna-marriott-cascade-bar-viennamarriott-restaurants-com.png' },
  { key: 'film festival am rathausplatz', name: 'Film Festival am Rathausplatz', logo: '🎬', category: 'kultur' },
  { key: 'bezirksvorstehung mariahilf', name: 'Bezirksvorstehung Mariahilf', logo: '🎉', category: 'freizeit' },
  { key: 'bezirksvorstehung_mariahilf', name: 'Bezirksvorstehung Mariahilf', logo: '🎉', category: 'freizeit' },
  { key: 'uber eats', name: 'Uber Eats', logo: '🛵', category: 'essen', domain: 'ubereats.com' },
  { key: 'all4golf', name: 'ALL4GOLF', logo: '⛳', category: 'shopping', domain: 'all4golf.de', logoFile: 'all4golf-all4golf-de.png' },
  { key: 'therme wien', name: 'Therme Wien', logo: '💧', category: 'wellness', domain: 'thermewien.at', logoFile: 'therme-wien-thermewien-at.png' },
  { key: 'madame tussauds', name: 'Madame Tussauds Wien', logo: '🎭', category: 'kultur', domain: 'madametussauds.com', logoFile: 'madame-tussauds-wien-madametussauds-com.png' },
  { key: 'spee', name: 'Spee', logo: '🧺', category: 'shopping' },
  { key: 'westfield', name: 'Westfield Club', logo: '🛍️', category: 'shopping', domain: 'westfield.com', logoFile: 'westfield-club-westfield-com.png' },
  { key: 'hillsong', name: 'Hillsong Vienna', logo: '⛪', category: 'gottesdienste', domain: 'hillsong.com', logoFile: 'hillsong-vienna-hillsong-com.png' },
  { key: 'cig wien', name: 'CIG Wien', logo: '⛪', category: 'gottesdienste', domain: 'cigwien.at', logoFile: 'cig-wien-cigwien-at.png' },
  { key: 'icf wien', name: 'ICF Wien', logo: '⛪', category: 'kirche', domain: 'icf-wien.at', logoFile: 'icf-wien-icf-wien-at.png' },
  { key: 'vcc jesuszentrum', name: 'VCC JesusZentrum', logo: '⛪', category: 'kirche', domain: 'jesuszentrum.at', logoFile: 'vcc-jesuszentrum-jesuszentrum-at.png' },
  { key: 'marsch für jesus', name: 'Marsch für Jesus', logo: '✝️', category: 'events', domain: 'marschfuerjesus.com', logoFile: 'marschfuerjesus-marschfuerjesus-com.png' },
  { key: 'marsch fur jesus', name: 'Marsch für Jesus', logo: '✝️', category: 'events', domain: 'marschfuerjesus.com', logoFile: 'marschfuerjesus-marschfuerjesus-com.png' },
  { key: 'marschfuerjesus', name: 'Marsch für Jesus', logo: '✝️', category: 'events', domain: 'marschfuerjesus.com', logoFile: 'marschfuerjesus-marschfuerjesus-com.png' },
  { key: 'wiener deewan', name: 'Wiener Deewan', logo: '🍛', category: 'essen', domain: 'deewan.at', logoFile: 'wiener-deewan-deewan-at.png' },
  { key: 'ryanair', name: 'Ryanair', logo: '✈️', category: 'reisen', domain: 'ryanair.com', logoFile: 'ryanair-ryanair-com.png' },
  { key: 'wizz air', name: 'Wizz Air', logo: '✈️', category: 'reisen', domain: 'wizzair.com' },
  { key: 'wizz', name: 'Wizz Air', logo: '✈️', category: 'reisen', domain: 'wizzair.com' },
  { key: 'oebb', name: 'ÖBB', logo: '🚂', category: 'reisen', domain: 'oebb.at' },
  { key: 'öbb', name: 'ÖBB', logo: '🚂', category: 'reisen', domain: 'oebb.at' },
  { key: 'flixbus', name: 'FlixBus', logo: '🚌', category: 'reisen', domain: 'flixbus.at' },
  { key: 'booking', name: 'Booking.com', logo: '🏨', category: 'reisen', domain: 'booking.com' },
  { key: 'airbnb', name: 'Airbnb', logo: '🏠', category: 'reisen', domain: 'airbnb.com' },
  { key: 'expedia', name: 'Expedia', logo: '✈️', category: 'reisen', domain: 'expedia.at' },
  { key: 'tui', name: 'TUI', logo: '✈️', category: 'reisen', domain: 'tui.at', logoFile: 'tui-tui-at.png' },
  { key: 'wiener laziz food', name: 'Wiener Laziz Food', logo: '🍽️', category: 'essen', domain: 'wienerlazizfood.com', logoFile: 'wiener-laziz-food-wienerlazizfood-com.png' },
  { key: 'preisjaeger', name: 'Preisjaeger', logo: '🎯', category: 'shopping', source: true },
  { key: 'wien deals', name: 'Wien Deals', logo: '🎯', category: 'shopping', source: true },
  { key: 'instagram', name: 'Instagram', logo: '📸', category: 'shopping', source: true },
  { key: 'tiktok', name: 'TikTok', logo: '🎵', category: 'shopping', source: true },
];

const SOURCE_LIKE_BRANDS = [
  /^preisjaeger$/i,
  /^wien deals$/i,
  /^instagram$/i,
  /^tiktok$/i,
  /^slack digest$/i,
  /^restaurant \(wien\)$/i,
  /^gemeinde$/i,
  /^kirche$/i,
  /^(?:aktuelle\s+)?angebote?$/i,
  /^attraktive preise warten$/i,
];

const GENERIC_TITLES = [
  /^neueste gutscheine$/i,
  /^rabatt$/i,
  /^gewinnspiel$/i,
  /^giveaway$/i,
  /^gratis$/i,
  /^deal$/i,
];

const GENERIC_CATEGORIES = new Set(['', 'wien', 'gratis', 'shopping']);
const TRAVEL_SIGNAL_PATTERN = /\b(flug|flight|hotel|reise|urlaub|trip|ryanair|wizz|wizzair|oebb|obb|flixbus|booking|airbnb|sparschiene|bahnticket|railjet|zugticket)\b/i;

const SOURCE_LIKE_HOSTS = [
  /(^|\.)instagram\.com$/i,
  /(^|\.)tiktok\.com$/i,
  /(^|\.)facebook\.com$/i,
  /(^|\.)x\.com$/i,
  /(^|\.)twitter\.com$/i,
  /(^|\.)slack\.com$/i,
  /(^|\.)preisjaeger\./i,
  /(^|\.)1000thingsmagazine\.com$/i,
  /(^|\.)1000things\.at$/i,
  /(^|\.)heute\.at$/i,
  /(^|\.)vienna\.at$/i,
  /(^|\.)falstaff\./i,
  /(^|\.)events\.at$/i,
  /(^|\.)viennawurstelstand\.com$/i,
  /(^|\.)restauranttester\./i,
];

function cleanText(value) {
  if (!value) return '';
  return decodeHtmlEntities(repairMojibake(String(value)))
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function decodeHtmlEntities(value) {
  const named = {
    amp: '&', quot: '"', apos: "'", nbsp: ' ', euro: '€',
    auml: 'ä', Auml: 'Ä', ouml: 'ö', Ouml: 'Ö', uuml: 'ü', Uuml: 'Ü', szlig: 'ß',
    ndash: '–', mdash: '—', hellip: '…', laquo: '«', raquo: '»',
  };
  return String(value || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (match, entity) => {
    if (entity[0] === '#') {
      const radix = entity[1]?.toLowerCase() === 'x' ? 16 : 10;
      const digits = radix === 16 ? entity.slice(2) : entity.slice(1);
      const codePoint = Number.parseInt(digits, radix);
      return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : match;
    }
    return Object.prototype.hasOwnProperty.call(named, entity) ? named[entity] : match;
  });
}

function repairMojibake(value) {
  const text = String(value || '');
  if (!/[ÃÂâð]/.test(text)) return text;

  try {
    const repaired = Buffer.from(text, 'latin1').toString('utf8');
    const originalNoise = (text.match(/[ÃÂâð]/g) || []).length;
    const repairedNoise = (repaired.match(/[ÃÂâð]/g) || []).length;
    return repairedNoise < originalNoise ? repaired : text;
  } catch {
    return text;
  }
}

function cleanUiNoiseText(value) {
  let text = stripSlackEmojiCodes(cleanText(value));
  if (!text) return '';
  const junkPatterns = [
    /\balle anzeigen\b/gi,
    /\bkategorien\b/gi,
  ];
  junkPatterns.forEach((pattern) => {
    text = text.replace(pattern, ' ');
  });
  return text
    .replace(/\bBestellunge\b/gi, 'Bestellung')
    .replace(/\*{3,}/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[,:\-–\s]+|[,:\-–\s]+$/g, '')
    .trim();
}

function cleanLocationForDisplay(value) {
  let text = cleanUiNoiseText(value);
  if (!text) return '';

  const pinIndex = text.lastIndexOf('📍');
  if (pinIndex >= 0) {
    const pinnedLocation = cleanUiNoiseText(text.slice(pinIndex + 2));
    if (pinnedLocation && /\b\d{4}\s+(?:wien|vienna)\b|\b(?:straße|strasse|gasse|platz|weg|ring|allee)\b/i.test(pinnedLocation)) {
      text = pinnedLocation;
    }
  }

  // Keep the address of a single pin. Never collapse multiple branches.
  if (pinIndex >= 0 && !String(value).slice(0,pinIndex).match(/📍|\b1(?:0[1-9]|1\d|2[0-3])0 Wien\b/iu)
    && /^[^📍]{3,88}\d[a-z]?,\s*1(?:0[1-9]|1\d|2[0-3])0 Wien\s+[🕐-🕧]/iu.test(text)
    && (text.match(/\b1(?:0[1-9]|1\d|2[0-3])0 Wien\b/giu)||[]).length === 1)
    text = text.replace(/\s+[🕐-🕧].*$/u,'');
  if (/^vienna,\s*austria$/i.test(text)) return 'Wien';
  if (/^multiple locations in vienna$/i.test(text)) return 'Mehrere Standorte in Wien';

  return text
    .replace(/^@[a-z0-9_.]+\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanTitleForDisplay(value) {
  return cleanUiNoiseText(value)
    .replace(/\bbuy\s*(?:one|1)\s+get\s*(?:one|1)\s+free\s+drinks?\b/gi, '1+1 Drink')
    .replace(/\s*\(für\s+drei\s*$/i, '')
    .replace(/(\d)€/g, '$1 €')
    .replace(/\s+/g, ' ')
    .trim();
}

function polishKnownDealTitle(value, brand = '', context = '') {
  const title = cleanTitleForDisplay(value);
  const provider = cleanUiNoiseText(brand);
  const signal = cleanUiNoiseText(context);
  if (/^dyson$/i.test(provider) && /\b(?:styling\s+tour|pop[- ]?up|hair\s+styled)\b/i.test(signal) && /\bfree\s+drinks?\b/i.test(signal)) {
    return 'Gratis Haarstyling und Drinks beim Dyson Pop-up';
  }
  if (/^1\+1 deals?,\s*-?\s*30\s*% discounts?$/i.test(title)) {
    return `1+1-Angebote und 30% Rabatt${provider ? ` bei ${provider}` : ''}`;
  }
  if (/^1\+1 crispy chicken sandwich free$/i.test(title)) {
    return `1+1 Crispy Chicken Sandwich${provider ? ` bei ${provider}` : ''}`;
  }
  return title;
}

function normalizeAscii(value) {
  return cleanUiNoiseText(value)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function findBrandRule(signal) {
  const normalized = normalizeAscii(signal);
  const directMessageInstruction = isDirectMessageInstruction(normalized);
  const escapedWordMatch = (key) => {
    const escaped = normalizeAscii(key).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    return new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped}(?:$|[^\\p{L}\\p{N}])`, 'iu');
  };
  const eligibleRules = directMessageInstruction
    ? BRAND_RULES.filter((rule) => rule.key !== 'dm')
    : BRAND_RULES;
  // A street (Thaliastraße) or hashtag substring is not merchant evidence.
  // Compound brand spellings must be explicit aliases in BRAND_RULES.
  return eligibleRules.find((rule) => escapedWordMatch(rule.key).test(normalized));
}

function extractHostFromUrl(url) {
  try {
    const host = new URL(String(url)).hostname.toLowerCase().replace(/^www\./, '');
    return host;
  } catch {
    return '';
  }
}

function isSourceLikeHost(host) {
  if (!host) return true;
  return SOURCE_LIKE_HOSTS.some((pattern) => pattern.test(host));
}

function buildLogoUrl(host, { allowSourceLike = false } = {}) {
  if (!host || (!allowSourceLike && isSourceLikeHost(host))) return '';
  return `https://www.google.com/s2/favicons?sz=256&domain_url=https://${host}`;
}

function normalizeBrandKey(value) {
  return cleanUiNoiseText(value)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, '');
}

function isGoogleFaviconUrl(url) {
  return /https?:\/\/(?:www\.)?google\.com\/s2\/favicons/i.test(String(url || ''));
}

function isCachedBrandLogoUrl(url) {
  try {
    const parsed = new URL(String(url || ''));
    return /(^|\.)freefinder\.at$/i.test(parsed.hostname) && /\/assets\/brand-logos\//i.test(parsed.pathname);
  } catch {
    return false;
  }
}

function extractGoogleFaviconTargetHost(url) {
  if (!isGoogleFaviconUrl(url)) return '';
  try {
    const parsed = new URL(String(url));
    const rawTarget = parsed.searchParams.get('domain_url') || parsed.searchParams.get('domain') || '';
    if (!rawTarget) return '';
    const targetUrl = /^[a-z][a-z0-9+.-]*:\/\//i.test(rawTarget) ? rawTarget : `https://${rawTarget}`;
    return extractHostFromUrl(targetUrl);
  } catch {
    return '';
  }
}

function extractLogoTargetHost(url) {
  return isGoogleFaviconUrl(url) ? extractGoogleFaviconTargetHost(url) : extractHostFromUrl(url);
}

function getHostKey(host) {
  const parts = cleanUiNoiseText(String(host || '').replace(/^www\./i, '')).split('.').filter(Boolean);
  if (!parts.length) return '';
  const root = parts.length > 1 ? parts[parts.length - 2] : parts[0];
  return normalizeBrandKey(root);
}

function cachedBrandLogoMatches(logoUrl, brand = '', known = null) {
  if (!isCachedBrandLogoUrl(logoUrl)) return false;
  let fileKey = '';
  try {
    const parsed = new URL(String(logoUrl));
    const filename = decodeURIComponent(parsed.pathname.split('/').pop() || '').replace(/\.[a-z0-9]+$/i, '');
    fileKey = normalizeBrandKey(filename);
  } catch {
    return false;
  }
  if (!fileKey) return false;

  const candidateKeys = [
    brand,
    known?.name,
    known?.key,
    known?.domain ? getHostKey(known.domain) : '',
  ].map(normalizeBrandKey).filter(Boolean);

  return candidateKeys.some((key) => fileKey.includes(key) || key.includes(fileKey));
}

function brandMatchesHost(brand, host) {
  const brandKey = normalizeBrandKey(brand);
  const hostKey = getHostKey(host);
  if (!brandKey || !hostKey) return false;
  return brandKey === hostKey || brandKey.includes(hostKey) || hostKey.includes(brandKey);
}

function hostMatchesKnownDomain(host, known = null) {
  const knownHost = extractHostFromUrl(known?.domain ? `https://${known.domain}` : '');
  if (!host || !knownHost) return false;
  return host === knownHost || host.endsWith(`.${knownHost}`) || brandMatchesHost(known?.name || known?.key || '', host);
}

function shouldUseHostLogo(deal = {}, brand = '', host = '', known = null) {
  if (!host || isSourceLikeHost(host)) return false;
  if (known?.preferFallback || known?.source) return false;
  if (known?.domain) return hostMatchesKnownDomain(host, known);

  const candidateBrand = brand || cleanUiNoiseText(deal.brand || '');
  if (!candidateBrand || isSourceLikeBrand(candidateBrand) || isLikelyGenericLocation(candidateBrand)) return false;
  return brandMatchesHost(candidateBrand, host);
}

function shouldUseLogoImage(deal = {}, brand = '', logoUrl = '', known = null) {
  if (!logoUrl) return false;
  const host = extractLogoTargetHost(logoUrl);
  if (!host) return false;
  return shouldUseHostLogo(deal, brand, host, known);
}

function hasSignalTerm(signal, pattern) {
  return new RegExp(`(?:^|[^a-z0-9])(?:${pattern})(?=$|[^a-z0-9])`, 'i').test(signal);
}

function isLikelyGenericLocation(value) {
  const text = cleanUiNoiseText(value);
  if (!text) return true;
  if (isStreetAddressBrand(text)) return true;
  if (/^(wien|vienna|online|österreich|osterreich|ganz wien|restaurant \(wien\)|gemeinde|kirche)$/i.test(text)) return true;
  if (/^(?:online|wien|vienna|österreich|osterreich)(?:\s*[\/|,&-]\s*(?:online|wien|vienna|österreich|osterreich))+$/i.test(text)) return true;
  if (/^\d{4}\s+wien/i.test(text)) return false;
  if (/,/.test(text) || /\b(straße|strasse|gasse|platz|weg|ring|allee|bezirk)\b/i.test(text)) return false;
  return text.length <= 4;
}

function isStreetAddressBrand(value) {
  return /\b[\p{L}.-]*(?:straße|strasse|gasse|platz|weg|ring|allee)\s+\d+[a-z]?(?:\b|\/)/iu.test(value)
    || /^\d{4}\s+(?:Wien|Vienna)\b/i.test(value);
}

function isSourceLikeBrand(value) {
  const text = cleanUiNoiseText(value);
  if (!text) return true;
  if (/^\d{4}\s+(?:wien|vienna)$/i.test(text)) return true;
  return SOURCE_LIKE_BRANDS.some((pattern) => pattern.test(text));
}

function isPlausibleCaptionBrand(value) {
  if (isStreetAddressBrand(value) || isMenuLabel(value)) return false;
  const text = cleanUiNoiseText(value).replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
  if (!text || text.length < 3 || text.length > 60) return false;
  if (text.split(/\s+/).length > 7 || /\d/.test(text)) return false;
  if (/\b(?:stra(?:ß|ss)e|gasse|platz|weg|ring|allee|adresse|austria|wien|vienna)\b/i.test(text)) return false;
  if (/\b(?:rabatt|gratis|kostenlos|free|angebot|aktion|special|restaurantwoche)\b/i.test(text)) return false;
  return !isSourceLikeBrand(text) && !isLikelyGenericLocation(text);
}

function extractPinnedCaptionBrand(value) {
  const text = cleanUiNoiseText(value);
  for (const match of text.matchAll(/📍\s*([^|#\n]{2,80}?)(?=\s*[,•|–—]|\s+\d{4}\b)/gu)) {
    const candidate = cleanUiNoiseText(match[1]);
    if (isPlausibleCaptionBrand(candidate)) return candidate;
  }
  for (const match of text.matchAll(/📍\s*([^|#]{2,90}?)(?=\s*\||\s+\d{4}\b)/gu)) {
    const candidate = cleanUiNoiseText(match[1]).replace(/[,:;|\s]+$/g, '');
    if (isPlausibleCaptionBrand(candidate)) return candidate;
  }
  return '';
}

function prettifyBrandHashtag(value) {
  const raw = cleanUiNoiseText(value).replace(/[_.-]+/g, ' ');
  const spaced = raw.replace(/([\p{Ll}])([\p{Lu}])/gu, '$1 $2').replace(/\s+/g, ' ').trim();
  if (!spaced) return '';
  return spaced === spaced.toLowerCase()
    ? `${spaced[0].toUpperCase()}${spaced.slice(1)}`
    : spaced;
}

function extractRepeatedBrandHashtag(value) {
  const text = cleanUiNoiseText(value);
  const prose = text.replace(/#[\p{L}\p{N}_.-]+/gu, ' ');
  const proseKey = normalizeAscii(prose).replace(/[^a-z0-9]+/g, '');
  for (const match of text.matchAll(/#([\p{L}\p{N}_.-]{3,50})/gu)) {
    const raw = match[1];
    const key = normalizeAscii(raw).replace(/[^a-z0-9]+/g, '');
    if (!key || /^(?:wien|vienna|food|foodie|foodlover|viennafood|wienisst|wienevent|wienevents|viennaevent|viennaevents|viennaeats|wienergastro|essenwien|wochenmenu|wochenmenue|mittagsmenu|mittagsmenue|tagesmenu|tagesmenue|mittagstisch|restaurantwoche|culinarius|schulstart|aktion|angebot|rabatt|deal|special|fyp|viral|reel|reels)$/.test(key)) continue;
    if (!proseKey.includes(key)) continue;
    const candidate = prettifyBrandHashtag(raw);
    if (isPlausibleCaptionBrand(candidate)) return candidate;
  }
  return '';
}

function extractCaptionBrand(value) {
  const text = cleanUiNoiseText(value);
  const namedVenue = text.match(/\b[Bb]ei\s+([\p{Lu}][\p{L}\p{N}&' -]{1,40}?)\s+gibt es\b/u)?.[1];
  if (namedVenue && !isMenuLabel(namedVenue) && !/\b(?:wien|vienna|uns|euch)\b/i.test(namedVenue)) return namedVenue;
  const welcomeName = text.match(/\b[Ww]illkommen bei\s+([\p{Lu}][\p{L}&' -]{2,45}?)\s*(?=[–—.!:])/u)?.[1]?.trim();
  if (welcomeName && isPlausibleCaptionBrand(welcomeName)) {
    const brandKey = normalizeAscii(welcomeName).replace(/[^a-z0-9]/g, '');
    const exactHost = new RegExp(`(?:^|[\\s(:])(?:https?://)?(?:www\\.)?${brandKey}\\.(?:at|com|wien)(?=$|[/#?\\s,)]|[.!](?=\\s|$))`, 'i');
    if (brandKey.length >= 4 && exactHost.test(text)) return welcomeName;
  }
  return extractPinnedCaptionBrand(value) || extractRepeatedBrandHashtag(value);
}

function extractBracketBrand(title) {
  const match = cleanUiNoiseText(title).match(/^\[([^\]]{2,40})\]/);
  return match ? cleanUiNoiseText(match[1]) : '';
}

function extractBeiBrand(title) {
  const match = cleanUiNoiseText(title).match(/\bbei\s+([A-Za-z0-9À-ÿ&' .\-]{2,50})$/i);
  return match ? cleanUiNoiseText(match[1]) : '';
}

function extractFromDistance(distance) {
  const text = cleanUiNoiseText(distance);
  if (!text) return '';
  const candidate = cleanUiNoiseText(text.split(',')[0]);
  if (!candidate || isLikelyGenericLocation(candidate)) return '';
  return candidate;
}

function brandRuleMatchesBrand(rule, brand) {
  if (!rule || !brand) return false;
  const brandKey = normalizeAscii(brand);
  const ruleKey = normalizeAscii(rule.key || '');
  const ruleName = normalizeAscii(rule.name || '');
  return Boolean(
    brandKey &&
      ((ruleKey && (brandKey === ruleKey || brandKey.includes(ruleKey) || ruleKey.includes(brandKey))) ||
        (ruleName && (brandKey === ruleName || brandKey.includes(ruleName) || ruleName.includes(brandKey))))
  );
}

function titleHasDominantBrandRule(title, rule) {
  if (!rule) return false;
  const text = normalizeAscii(title);
  if (!text) return false;

  const keys = [rule.key, rule.name]
    .map((value) => normalizeAscii(value || ''))
    .filter((value, index, all) => value && all.indexOf(value) === index);

  return keys.some((key) => {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return (
      new RegExp(`^${escaped}(?:\\b|\\s|:|-)`).test(text) ||
      new RegExp(`\\bbei\\s+${escaped}(?:\\b|\\s|:|-)`).test(text)
    );
  });
}

function sameBrandText(a, b) {
  const first = normalizeAscii(a);
  const second = normalizeAscii(b);
  return Boolean(first && second && first === second);
}

function replaceBrandMention(text, fromBrand, toBrand) {
  const value = cleanUiNoiseText(text);
  const from = cleanUiNoiseText(fromBrand);
  const to = cleanUiNoiseText(toBrand);
  if (!value || !from || !to || sameBrandText(from, to)) return value;

  const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return value.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'giu'), () => to).replace(/\s+/g, ' ').trim();
}

function cinemaRedemptionBrand(deal, explicitBrand) {
  // Only these source-backed cinema campaigns identify the redemption operator.
  // A generic carrier or ticket mention is not enough to invent a partner.
  const sourceHost = extractHostFromUrl(deal.url || deal.post_url);
  const cinemaText = normalizeAscii([deal.title, deal.description].filter(Boolean).join(' '));
  let sourcePath = '';
  try { sourcePath = new URL(deal.url || deal.post_url).pathname.replace(/\/$/, ''); } catch {}
  if (sourceHost === 'drei.at' && sourcePath === '/de/dreiplus/ersparnisse/kinodonnerstag'
      && /\b(?:kinotickets?|kinodonnerstag|cineplexx)\b/.test(cinemaText)
      && /^(?:kinodonnerstag|drei(?: plus)?|kino|cineplexx(?:\s*\/\s*constantin film)?)$/i.test(explicitBrand)) {
    return 'Cineplexx / Constantin Film';
  }
  if (sourceHost === 'magenta.at' && sourcePath === '/magenta-moments'
      && /\bkinotickets?\b/.test(cinemaText) && /\bhollywood[- ]megaplex\b/.test(cinemaText)
      && /^(?:magenta moments|hollywood[- ]megaplex(?:\s*\/\s*metropol)?)$/i.test(explicitBrand)) {
    return 'Hollywood Megaplex';
  }
  return '';
}

function cleanSocialMerchantLabel(deal) {
  const label = cleanUiNoiseText(deal.brand || '');
  const host = extractHostFromUrl(deal.url || deal.post_url);
  // Open Graph page titles append the publishing platform to the merchant.
  // Remove only that exact suffix on its corresponding source; prose and
  // genuine merchant names from unrelated websites remain untouched.
  const platform = /(^|\.)instagram\.com$/i.test(host) ? 'Instagram'
    : /(^|\.)facebook\.com$/i.test(host) ? 'Facebook'
    : /(^|\.)tiktok\.com$/i.test(host) ? 'TikTok' : '';
  if (!platform) return label;
  return label.replace(new RegExp(`\\s+(?:on|auf)\\s+${platform}\\s*:?$`, 'i'), '').trim();
}

function reviewedGraphOfferMerchant(deal, graphOriginal, explicitBrand) {
  // A platform placeholder may use the venue explicitly offering the product
  // in the original Graph caption. OCR, editorial copy and the scout are separate.
  if ((explicitBrand && explicitBrand !== 'Instagram') || deal.merchantUsername
    || (deal.ownerUsername && deal.sourceAccountType === 'merchant')
    || deal.slackEditedFields?.includes('brand') || deal.liveEditedFields?.includes('brand')
    || deal.approvedDealImage?.status === 'locked' || deal.approvedExpiryEvidence
    || deal.approvedAt || deal.publishedAt || deal.pipelineLifecycle?.publishedAt) return '';
  const original = graphOriginal || deal;
  const mediaId = original.metaGraphMediaId;
  if (original.metaGraphVerified !== true || (!graphOriginal && original.metaGraphAccepted !== true)
    || original.metaGraphRejection || original.metaGraphBlockingReason || original.metaGraphIsRepost || deal.isRepost
    || !/^\d+$/.test(mediaId || '') || (deal.id && deal.id !== `meta-ig-${mediaId}`)
    || (deal.evidence?.mediaId && deal.evidence.mediaId !== mediaId) || original.url !== deal.url
    || !/^https:\/\/(?:www\.)?instagram\.com\/(?:p|reel|tv)\/[\w-]+\/?(?:\?[^#]*)?$/.test(deal.url || '')) return '';
  // Only the directly attributed product announcement qualifies, optionally
  // preceded by the original local introduction.
  const offer = cleanText(original.metaGraphCaption)
    .replace(/^Am Naschmarkt gibt[’']s auch Schnäppchen Essen[\s\p{Extended_Pictographic}!.]*/iu, '');
  if (mediaId === '18159765517547717' && deal.url === 'https://www.instagram.com/reel/DhDQem7RwWS/'
    && !deal.ownerUsername && !original.ownerUsername && !deal.slackTs
    && /\bkomm bei ONLY PIZZA vorbei\b/u.test(offer)
    && /Bei direkter telefonischer Bestellung gibt[’']s eine Pepsi GRATIS dazu!/u.test(offer)
    && /📞 \+43 1 9474583 📍 Lassallestraße 11, 1020 Wien\b/u.test(offer)
    && /Auch auf Lieferando & Foodora #onlypizza\b/u.test(offer)
    && !/(?:\brepost\b|@|gewinnspiel|mindestbestell|ausgenommen)/iu.test(offer)
    && offer.split('📍').length === 2) return 'Only Pizza';
  // The Graph hashtag search omitted the account. The exact address and
  // reservation number agree with https://www.falstaff.com/at/restaurants/nuje
  // and https://servusinwien.at/eintraege/nuje-wiener-beisl-mit-italienischer-kueche/.
  // Do not infer the current occupant from just the street or from hashtags.
  if (mediaId === '18106761872167127' && deal.url === 'https://www.instagram.com/p/Dg5uXzcCKkG/'
    && !deal.ownerUsername && !original.ownerUsername
    && /📍\s*Märzstraße 138, 1140 Wien\b/u.test(offer)
    && /\bTischreservierung:\s*06644516792\b/u.test(offer)
    && /\bWochenmenü vom 14\.12\. bis 18\.12\./u.test(offer) && /\bEspresso:\s*1,00\s*€/u.test(offer)) return 'Nuje';
  return /^Das Hitomi Naschmarkt hat (?:im (?:Jänner|Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember) )?(?:diese|folgende) (?:Aktionen|Angebote)[\s\p{Extended_Pictographic}\uFE0F]*:[\s\p{Extended_Pictographic}\uFE0F]*1\s*\+\s*1 Lachsmaki\b/iu.test(offer)
    ? 'Hitomi Naschmarkt' : '';
}

function inferPreferredBrand(deal = {}, graphOriginal = null) {
  // A shared-post placeholder is not a merchant. Keep it for human review until
  // extraction supplies an actual name; never turn a caption's address into it.
  if (isCommunitySubmission(deal) && /^(?:Community Fund|Instagram|TikTok|Facebook)$/i.test(cleanUiNoiseText(deal.brand))) return deal.brand;
  const namedFoodMerchant = explicitFoodMerchant(deal);
  if (namedFoodMerchant && isDirectMessageInstruction(deal.description || deal.evidence?.textSample)
    && (!deal.brand || /^dm$|^@|instagram/i.test(deal.brand))) return namedFoodMerchant;
  const explicitBrand = cleanSocialMerchantLabel(deal);
  const reviewedMerchant = reviewedGraphOfferMerchant(deal, graphOriginal, explicitBrand);
  if (reviewedMerchant) return reviewedMerchant;
  const redemptionBrand = cinemaRedemptionBrand(deal, explicitBrand);
  if (redemptionBrand) return redemptionBrand;
  const idSignal = cleanUiNoiseText(deal.id || '');
  const logoSignal = cleanUiNoiseText(deal.logoUrl || '');
  if (/joe-omv-viva|omv-viva/i.test(`${idSignal} ${logoSignal}`)) {
    return 'OMV VIVA';
  }

  const titleSignal = cleanUiNoiseText(deal.title || '');
  const descriptionSignal = cleanUiNoiseText([
    deal.description,
    deal.viennaEvidence?.detail,
    deal.evidence?.textSample,
    deal.metaGraphCaption,
    typeof deal.location === 'string' ? deal.location : deal.location?.name,
    deal.address,
  ].filter(Boolean).join(' '));
  const ownerUsername = cleanUiNoiseText(deal.ownerUsername || deal.instagramHandle || '');
  const explicitLooksLikePublisher = Boolean(
    ownerUsername && sameBrandText(ownerUsername, explicitBrand)
  ) || /^@/.test(explicitBrand) || (/^[a-z0-9_.]{3,32}$/i.test(explicitBrand) && /[._]/.test(explicitBrand));
  const knownInExplicitBrand = findBrandRule(explicitBrand);
  const knownInTitle = findBrandRule(titleSignal);
  // A list of alternative ordering channels is no proof of a restaurant.
  // Limit this to social listings with a separate direct-order instruction.
  const socialOrder = /^https:\/\/(?:www\.)?(?:instagram|tiktok)\.com\//i.test(deal.url || '')
    && /\bdirekte[rn]?\s+(?:telefonische[rn]?\s+)?Bestellung\b/iu.test(descriptionSignal);
  const knownInDescription = findBrandRule(socialOrder ? descriptionSignal.replace(
    /\bauch\s+(?:auf|bei|über)\s+(?:lieferando|foodora|wolt)(?:\s*(?:&|,|und|oder)\s*(?:lieferando|foodora|wolt))*/giu, ' ') : descriptionSignal);
  const knownInURL = findBrandRule([deal.url, deal.post_url].filter(Boolean).join(' '));
  const captionBrand = extractCaptionBrand(descriptionSignal);
  const pinnedBrand = extractPinnedCaptionBrand(descriptionSignal);
  if (pinnedBrand && (!explicitBrand || explicitLooksLikePublisher || isSourceLikeBrand(explicitBrand)
      || isLikelyGenericLocation(explicitBrand))) return pinnedBrand;
  const merchantUsername = cleanUiNoiseText(deal.merchantUsername || '');
  const knownMerchant = merchantUsername && findBrandRule(merchantUsername);
  if (deal.metaGraphVerified === true && deal.sourceAccountType === 'merchant'
      && sameBrandText(ownerUsername, merchantUsername) && knownMerchant && !knownMerchant.source) {
    return knownMerchant.name;
  }

  // On a bound restaurant menu, "bei Lieferando" describes where to order.
  // Keep the existing merchant; a menu slug alone cannot supply its name.
  const titleNamesDeliveryChannel = knownInTitle?.key === 'lieferando'
    && /^https:\/\/www\.lieferando\.at\/(?:speisekarte|en\/menu)\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(deal.url)
    && !explicitLooksLikePublisher && !isSourceLikeBrand(explicitBrand) && !isLikelyGenericLocation(explicitBrand);
  if (
    knownInTitle &&
    !knownInTitle.source &&
    !titleNamesDeliveryChannel &&
    !(knownInTitle.benefitIssuer && explicitBrand && !isSourceLikeBrand(explicitBrand) && !isLikelyGenericLocation(explicitBrand)) &&
    titleHasDominantBrandRule(titleSignal, knownInTitle) &&
    !brandRuleMatchesBrand(knownInTitle, explicitBrand)
  ) {
    return knownInTitle.name;
  }

  if (knownInExplicitBrand && !knownInExplicitBrand.source) {
    return knownInExplicitBrand.name;
  }

  if (
    knownInURL &&
    !knownInURL.source &&
    (!explicitBrand || explicitLooksLikePublisher || isSourceLikeBrand(explicitBrand) || isLikelyGenericLocation(explicitBrand))
  ) {
    return knownInURL.name;
  }

  if (
    knownInDescription
    && !knownInDescription.source
    && (!explicitBrand || explicitLooksLikePublisher || isSourceLikeBrand(explicitBrand) || isLikelyGenericLocation(explicitBrand))
  ) {
    return knownInDescription.name;
  }

  if (
    captionBrand
    && (!explicitBrand || explicitLooksLikePublisher || isSourceLikeBrand(explicitBrand) || isLikelyGenericLocation(explicitBrand))
  ) {
    return captionBrand;
  }

  if (explicitBrand && !explicitLooksLikePublisher && !isSourceLikeBrand(explicitBrand) && !isLikelyGenericLocation(explicitBrand)) {
    return explicitBrand;
  }

  const bracketBrand = extractBracketBrand(deal.title);
  if (bracketBrand) return bracketBrand;

  if (knownInTitle && !knownInTitle.source) return knownInTitle.name;

  const beiBrand = extractBeiBrand(titleSignal);
  if (beiBrand && !isSourceLikeBrand(beiBrand) && !isLikelyGenericLocation(beiBrand)) {
    return beiBrand;
  }

  const distanceBrand = extractFromDistance(deal.distance);
  if (distanceBrand) return distanceBrand;

  if (isStreetAddressBrand(explicitBrand)) return ownerUsername ? `@${ownerUsername.replace(/^@/, '')}` : 'Instagram';
  return explicitBrand || '';
}

function inferLogoUrl(deal = {}, brand = '') {
  const explicitBrand = cleanUiNoiseText(brand || deal.brand || '');
  if (/^(?:anker|ankerbrot)$/i.test(explicitBrand)
      && extractHostFromUrl(deal.url || deal.post_url) === 'ankerbrot.at') {
    return `${PUBLIC_BRAND_LOGO_BASE_URL}/anker-ankerbrot-at.png`;
  }
  const hasSpecificBrand = Boolean(
    explicitBrand && !isSourceLikeBrand(explicitBrand) && !isLikelyGenericLocation(explicitBrand)
  );
  const knownFromBrand = findBrandRule(explicitBrand);
  const fallbackSignal = [deal.title, deal.description, deal.distance, deal.url, deal.post_url, deal.source]
    .filter(Boolean)
    .join(' ');
  const known = knownFromBrand || (!hasSpecificBrand ? findBrandRule(fallbackSignal) : null);
  if (known?.logoFile) return `${PUBLIC_BRAND_LOGO_BASE_URL}/${known.logoFile}`;
  if (deal.logoUrl && cachedBrandLogoMatches(deal.logoUrl, brand || deal.brand, known)) return deal.logoUrl;
  if (known?.domain && !known?.preferFallback) return buildLogoUrl(known.domain, { allowSourceLike: true });
  if (deal.logoUrl && shouldUseLogoImage(deal, brand, deal.logoUrl, known)) return deal.logoUrl;

  const directHost = extractHostFromUrl(deal.image || deal.imageUrl || deal.url || deal.post_url);
  if (shouldUseHostLogo(deal, brand, directHost, known)) return buildLogoUrl(directHost);

  return '';
}

function inferLogo(deal = {}, brand = '') {
  const combined = [brand, deal.title, deal.description, deal.distance, deal.url, deal.category, deal.type]
    .filter(Boolean)
    .join(' ');
  const explicitBrand = cleanUiNoiseText(brand || deal.brand || '');
  const hasSpecificBrand = Boolean(
    explicitBrand && !isSourceLikeBrand(explicitBrand) && !isLikelyGenericLocation(explicitBrand)
  );
  const known = findBrandRule(explicitBrand) || (!hasSpecificBrand ? findBrandRule(combined) : null);
  if (known && !known.source) return known.logo;

  const signal = normalizeAscii(combined);
  const type = cleanUiNoiseText(deal.type || '').toLowerCase();
  const category = cleanUiNoiseText(deal.category || '').toLowerCase();
  // Food add-ons in the conditions do not change the main fitness benefit.
  if (category === 'fitness' && hasSignalTerm(normalizeAscii(deal.title || ''),
    'fitnessabo|fitnessstudio|fitness|mitgliedschaft|mitgliedschaften|training|trainingsabo|padel|tennis')) return '💪';
  if (/(pizza)/.test(signal)) return '🍕';
  if (/(burger)/.test(signal)) return '🍔';
  if (/(kebab|doner|döner|falafel|wrap)/.test(signal)) return '🌯';
  if (/(ramen|noodle)/.test(signal)) return '🍜';
  if (/(crepe|crepes|crêpe|crêpes|waffel|shake)/.test(signal)) return '🥞';
  if (/(croissant|brioche|pastry|bakery)/.test(signal)) return '🥐';
  if (hasSignalTerm(signal, 'ice cream|eis|eiscreme|gelato|cone')) return '🍦';
  if (hasSignalTerm(signal, 'kaffee|coffee|espresso|latte|matcha|tea|tee')) return '☕';
  if (hasSignalTerm(signal, 'ticket|festival|museum|concert|ausstellung|show')) return '🎫';
  if (hasSignalTerm(signal, 'garten|botanisch|park')) return '🌿';
  if (hasSignalTerm(signal, 'book|buch|thalia')) return '📚';
  if (category === 'kaffee') return '☕';
  if (category === 'essen') return '🍴';
  if (category === 'supermarkt') return '🛒';
  if (category === 'fitness') return '💪';
  if (category === 'reisen') return '✈️';
  if (category === 'kultur') return '🎭';
  if (category === 'beauty') return '💄';
  if (category === 'technik') return '📱';
  if (category === 'kirche') return '⛪';
  if (category === 'gottesdienste') return '🕊️';
  if (category === 'events') return '🎫';
  if (type === 'gewinnspiel') return '🎉';
  if (type === 'bogo') return '🔁';
  if (type === 'freebie') return '✨';
  if (type === 'gratis') return '🎁';
  if (type === 'rabatt' || type === 'gutschein') return '🏷️';
  return '🎯';
}

function inferPreferredType(deal = {}) {
  const title = cleanUiNoiseText(deal.title || '').toLowerCase();
  const combined = cleanUiNoiseText([
    deal.title,
    deal.description,
    deal.brand,
    deal.distance,
    deal.url,
  ].filter(Boolean).join(' ')).toLowerCase();
  const titleClaimsFree = /\b(gratis|kostenlos|free|pay what you want)\b/i.test(title);

  if (/\b(gewinnspiel|giveaway|verlosen|zu gewinnen|chance auf|gl[üu]cksrad)\b/i.test(combined)) {
    return 'gewinnspiel';
  }

  if (/\b(1\+1|2for1|2 for 1|2f[üu]r1|2 f[üu]r 1|bogo)\b/i.test(title)
      || /^zu\s+jed(?:em|er)\s+(?:[\p{L}-]+\s+){1,5}ein(?:e|en)?\s+zweite(?:r|s|n)?\s+(?:gratis|kostenlos)[.!]?$/iu.test(title)
      || /\b3\b[^.!?]{0,40}\bzum preis von\s*2\b/i.test(title)) {
    return 'bogo';
  }

  if (!titleClaimsFree && /\b\d{1,2}\s*%[^.]{0,50}\b(?:gutschein|coupon|rabatt)\b|\b(?:gutschein|coupon|rabatt)\b[^.]{0,50}\d{1,2}\s*%/i.test(title)) {
    return 'rabatt';
  }

  // "10–25 % auf ..." remains a discount even when requesting its code is free.
  if (!titleClaimsFree && /\b\d{1,2}(?:[,.]\d+)?\s*%\s+(?:aufs?|weniger|sparen)\b/i.test(title)) {
    return 'rabatt';
  }

  if (!titleClaimsFree && /(?:\b\d+(?:[,.]\d+)?\s*€[^.]{0,50}\b(?:gutschein|coupon|bonus)\b|\b(?:gutschein|coupon|bonus)\b[^.]{0,50}\d+(?:[,.]\d+)?\s*€)/i.test(title)) {
    return 'gutschein';
  }

  if (/(?:\b\d+(?:[,.]\d+)?\s*€[^.]{0,40}\b(?:gutschein|coupon|bonus)\b|\b(?:gutschein|coupon|bonus)\b[^.]{0,40}\d+(?:[,.]\d+)?\s*€)/i.test(combined)) {
    return 'gutschein';
  }

  if (/\b(1\+1|2for1|2 for 1|2f[üu]r1|2 f[üu]r 1|buy (?:one|1) get (?:one|1)|bogo|4 f[üu]r 3|3\+3|4\+2|mix&match|2x .+ \+ 1 gratis)\b/i.test(combined)
      || /\b(?:kauf von|buy)\s*2\b[^.]{0,80}\b1\b[^.]{0,30}\bgratis\b/i.test(combined)
      || /\b2\s+pizzen?\b[^.]{0,50}\b1\s+pizza\b[^.]{0,24}\bgratis\b/i.test(combined)
      || /\bkauf von\s*2\s+pizzen?\b[^.]{0,80}\b(?:g[üu]nstigere|eine|1)\b[^.]{0,30}\bgratis\b/i.test(combined)) {
    return 'bogo';
  }

  if (/\b(freebie|willkommensgeschenk|welcome gift|welcome bonus|goodie bag|gratis[- ]?beigabe|gratis dazu|2 go bons|app-vorteil|bonusclub-vorteil)\b/i.test(combined)) {
    return 'freebie';
  }

  if (/\b(rabatt|discount|gutschein|voucher|verg[üu]nstig(?:t|te|ten|ter|tes)?|sale|aktion)\b/i.test(combined) || /(^|[^0-9])\d{1,2}\s?%/.test(combined)) {
    if (!/\b(gratis|kostenlos|free entry|eintritt frei|ohne kaufzwang)\b/i.test(combined)) {
      return 'rabatt';
    }
  }

  if (/\b(gratis|kostenlos|free|ohne kaufzwang|eintritt frei|pay what you want)\b/i.test(combined)) {
    return 'gratis';
  }

  return cleanUiNoiseText(deal.type || '').toLowerCase();
}

function isGenericJunkDeal(deal = {}) {
  const title = cleanUiNoiseText(deal.title || '');
  if (GENERIC_TITLES.some((pattern) => pattern.test(title))) return true;
  if (isSourceLikeBrand(deal.brand || '') && /^gratis (wrap|burger|pizza|kebab|eintritt|essen|kaffee)$/i.test(title) && !cleanUiNoiseText(deal.description || '')) {
    return true;
  }
  return false;
}

function buildFallbackDescription(deal = {}) {
  const title = cleanUiNoiseText(deal.title || '');
  const brand = cleanUiNoiseText(deal.brand || '');
  const location = cleanUiNoiseText(deal.distance || deal.location || '');
  const type = cleanUiNoiseText(deal.type || '').toLowerCase();
  const category = cleanUiNoiseText(deal.category || '').toLowerCase();

  if (/gratis/i.test(title) || type === 'gratis') {
    return [title, location].filter(Boolean).join(' in ');
  }
  if (type === 'bogo') {
    return [title, '1+1 bzw. Kombi-Aktion', location].filter(Boolean).join(' • ');
  }
  if (type === 'rabatt') {
    return [title, location].filter(Boolean).join(' • ');
  }
  if (type === 'freebie') {
    return [title, 'Bonus/Freebie', location].filter(Boolean).join(' • ');
  }
  if (type === 'gewinnspiel') {
    return [title, 'Gewinnspiel', location].filter(Boolean).join(' • ');
  }
  return [brand, title, location, category].filter(Boolean).join(' • ');
}

function normalizeDescriptionKey(value = '') {
  return cleanUiNoiseText(value)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' und ')
    .replace(/(\d)\s*([%€])/g, '$1$2')
    .replace(/[^\p{L}\p{N}%€]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function descriptionMetadataWords(deal = {}) {
  const base = [
    'gratis',
    'kostenlos',
    'rabatt',
    'aktion',
    'angebot',
    'deal',
    'bzw',
    'bogo',
    'kombination',
    'kombi',
    'wien',
    'online',
    'osterreich',
    'österreich',
    'standort',
    'standorte',
    'station',
    'stationen',
    'filiale',
    'filialen',
    'app',
    'bei',
    'in',
    'auf',
    'bis',
    'ca',
    'am',
    'gültig',
    'gueltig',
    'laut',
    'quelle',
    'januar',
    'februar',
    'märz',
    'maerz',
    'april',
    'mai',
    'juni',
    'juli',
    'august',
    'september',
    'oktober',
    'november',
    'dezember',
  ];
  return new Set([
    ...base.flatMap((value) => normalizeDescriptionKey(value).split(' ')),
    ...normalizeDescriptionKey([deal.brand, deal.distance, deal.location, deal.category, deal.type].filter(Boolean).join(' ')).split(' '),
  ].filter(Boolean));
}

function isRedundantDescription(description = '', deal = {}) {
  const titleKey = normalizeDescriptionKey(deal.title || '');
  const descriptionKey = normalizeDescriptionKey(description);
  if (!titleKey || !descriptionKey) return false;
  if (descriptionKey === titleKey) return true;

  const metadata = descriptionMetadataWords(deal);
  const descriptionWords = descriptionKey.split(' ').filter((word) => word.length > 1 || /^\d+$/.test(word));
  if (descriptionWords.length > 0 && descriptionWords.every((word) => metadata.has(word) || /^\d+$/.test(word))) {
    return true;
  }

  const residue = descriptionKey.replace(titleKey, ' ').replace(/\s+/g, ' ').trim();
  if (!residue) return true;
  const residueWords = residue.split(' ').filter((word) => word.length > 1 || /^\d+$/.test(word));
  return residueWords.length > 0 && residueWords.every((word) => metadata.has(word) || /^\d+$/.test(word));
}

function cleanDescriptionForDisplay(description = '', deal = {}) {
  let text = cleanUiNoiseText(description);
  if (!text) return '';
  if (/^(free|gratis|kostenlos|deal|angebot)$/i.test(text)) return '';
  if (/^\[object Object\]$/i.test(text)) return '';
  if (/^wolt makes it incredibly easy for you to discover and get what you want\b/i.test(text)) return '';
  if (/^entdecke die besten angebote bei\b/i.test(text) && /\balle laufenden aktionen\b/i.test(text)) return '';
  if (/^alle aktuellen\b.*\bgutscheine\s*&\s*rabatte auf gutegutscheine\.at\b/i.test(text)) return '';
  if (/^anzeige\b/i.test(text) && /\bcode\b/i.test(deal.title || '')) return '';
  if (/\.\.\.$/.test(text)) return '';
  if ((text.match(/\(/g) || []).length > (text.match(/\)/g) || []).length) return '';
  if (text.length >= 80 && /\b(?:an|der|die|das|den|dem|des|in|auf|von|oder|und|zum|zur|mit|für)$/i.test(text)) return '';
  if (/^aktuelle\b.*\bgutscheine?\b/i.test(text)
      && /\bfrisch gepr[üu]ft\b/i.test(text)
      && /\bkostenlos\b/i.test(text)
      && /\bsichern\b/i.test(text)) return '';
  if (/^hier erf[äa]hrst du mehr [üu]ber deinen vorteil bei\b/i.test(text)) return '';

  const brand = cleanUiNoiseText(deal.brand || '');
  if (/^foodsharing$/i.test(brand) && /^auf foodsharing\.de kannst du deine lebensmittel vor dem verfall an soziale einrichtungen oder andere personen$/i.test(text)) {
    return 'Über foodsharing.at kannst du Lebensmittel kostenlos retten, teilen und abholen.';
  }
  if (/balls\s*(?:&|and)\s*clubs/i.test(brand) && /\blisamaria\b/i.test(text)) {
    return '18 abwechslungsreiche Indoor-Minigolf-Bahnen in der Wollzeile 16, 1010 Wien; Online-Reservierung empfohlen.';
  }
  if (brand) {
    const escapedBrand = brand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    text = text
      .replace(new RegExp(`^[^\\p{L}\\p{N}]{0,4}\\s*${escapedBrand}\\s*[-–:]\\s*`, 'iu'), '')
      .trim();
  }

  const titleKey = normalizeDescriptionKey(deal.title || '');
  const rawDescriptionKey = normalizeDescriptionKey(text);
  if (titleKey && rawDescriptionKey.includes(titleKey) && /laut screenshot|screenshot ist|den vorteil/i.test(text)) {
    return '';
  }

  text = text
    .replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z\b/gi, ' ')
    .replace(/\bGratis\s*[•|-]\s*Gratis\b/gi, 'Gratis')
    .replace(/\s*(?:>>|►|→)\s*mehr erfahren\b.*$/i, ' ')
    .replace(/\.\s*sichern!?$/i, '.')
    .replace(/\s*[•|]\s*/g, ' • ')
    .replace(/\s+/g, ' ')
    .replace(/^[•,:\-–\s]+|[•,:\-–\s]+$/g, '')
    .trim();

  if (/^bei\b/.test(text)) {
    text = `B${text.slice(1)}`;
  }

  if (brand) {
    const escaped = brand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    text = text.replace(new RegExp(`^${escaped}\\s*:\\s*`, 'i'), '').trim();
  }

  const title = cleanUiNoiseText(deal.title || '');
  if (title) {
    const escapedTitle = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const compacted = text
      .replace(new RegExp(`^${escapedTitle}\\s*`, 'i'), '')
      .replace(/^[,.:;\-–\s]+/, '')
      .trim();
    if (compacted && compacted.length < text.length && compacted.split(/\s+/).length <= 8) {
      text = compacted.replace(/^(für|fur)\b/i, 'Für');
    }
  }

  const parts = text.split(/\s+•\s+/).map(cleanUiNoiseText).filter(Boolean);
  if (parts.length > 1) {
    const metadata = descriptionMetadataWords(deal);
    const filtered = parts.filter((part) => {
      if (isRedundantDescription(part, deal)) return false;
      const key = normalizeDescriptionKey(part);
      if (!key) return false;
      const words = key.split(' ').filter(Boolean);
      return !words.every((word) => metadata.has(word) || /^\d{4}$/.test(word));
    });
    text = filtered.join(' • ');
  }

  if (isRedundantDescription(text, deal)) return '';
  return text;
}

function sanitizeExpiryText(value) {
  const raw = cleanUiNoiseText(value || '');
  if (!raw) return '';
  if (/^\d{4}-\d{2}-\d{2}t/i.test(raw) || /^\d{4}-\d{2}-\d{2}T/.test(raw)) return raw;

  let text = raw
    .replace(/\bunknown\b/gi, ' ')
    .replace(/\bk\.?\s*a\.?\b/gi, ' ')
    .replace(/\bnot specified\b/gi, ' ')
    .replace(/\bnicht spezifiziert\b/gi, ' ')
    .replace(/\bsiehe details\b/gi, ' ')
    .replace(/\bsee details\b/gi, ' ')
    .replace(/\bsiehe website\b/gi, ' ')
    .replace(/\bsiehe coupons(?: in)?\b/gi, ' ')
    .replace(/\bsiehe mensa-?öffnungszeiten\b/gi, ' ')
    .replace(/\bsiehe mensa-?oeffnungszeiten\b/gi, ' ')
    .replace(/\bregular hours\b/gi, ' ')
    .replace(/\bw[aä]hrend [a-zäöüß ]*öffnungszeiten\b/gi, ' ')
    .replace(/\bvia neotaste\b/gi, ' ')
    .replace(/\bongoing\b/gi, ' ')
    .replace(/\blaufende? aktion\b/gi, ' ')
    .replace(/\blaufend\b/gi, ' ')
    .replace(/\bnicht angegeben\b/gi, ' ')
    .replace(/\bzeiten auf webseite prüfen\b/gi, ' ')
    .replace(/\blieferzeiten\b/gi, ' ')
    .replace(/\baktuelle termine auf webseite\b/gi, ' ')
    .replace(/\blaut quelle\b/gi, ' ')
    .replace(/laut\s+j[öo]/gi, ' ')
    .replace(/\bsiehe webseite\b/gi, ' ')
    .replace(/\bkurzfristig\s*\/?\s*siehe\s+(?:tiktok|instagram|post)\b/gi, ' ')
    .replace(/\bimmer\b/gi, ' ')
    .replace(/\bpermanent nach vereinbarung\b/gi, ' ')
    .replace(/\bfrühjahr 20\d{2}\b/gi, ' ')
    .replace(/\bfruehjahr 20\d{2}\b/gi, ' ')
    .replace(/\bseason opening 20\d{2}\b/gi, ' ')
    .replace(/\bjeden\s+(montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)\s+\1\b/gi, 'jeden $1')
    .replace(/\(neotaste deal\)/gi, ' ')
    .replace(/\(7 days rolling\)/gi, ' ')
    .replace(/\bw\+\s*weeks\b/gi, ' ')
    .replace(/\bgültig 2 tage vor oder nach dem geburtstag\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[,.:;\/\-–\s]+|[,.:;\/\-–\s]+$/g, '')
    .trim();

  if (/^[.\/:;\-–\s]*$/.test(text)) return '';
  if (/^\d{4}$/.test(text)) return '';
  if (!text || /^(regelm[aä]ßig|t[aä]glich|jeden sonntag|jeden dienstag|monatlich)$/i.test(text)) return '';
  if (/^(mo|di|mi|do|fr|sa|so|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)/i.test(text)) return '';
  if (/\b(vormittag|nachmittag|abend|morgens|mittags|abends)\b/i.test(text)) return '';
  return text;
}

function isExpiredDealRecord(deal = {}, now = new Date()) {
  const expires = cleanText(deal.expires || '');
  if (!expires) return false;
  const parsed = Date.parse(expires);
  if (!Number.isNaN(parsed)) return parsed < now.getTime();
  return false;
}

function isFalsePositiveFreeDeal(deal = {}) {
  const signal = normalizeAscii([deal.title, deal.description, deal.brand].filter(Boolean).join(' '));
  const category = cleanUiNoiseText(deal.category || '').toLowerCase();
  if (/eintritt kostenpflichtig/.test(signal)) return true;
  if (/kinder bis 12 gratis/.test(signal)) return true;
  if (/\b(museum|museen|ausstellung|vernissage|galerie|fuehrung|fuhrung|tour)\b/.test(signal)) return true;
  if (/\beintritt\b/.test(signal) && !/\b(gottesdienst|kirche|gemeinde)\b/.test(signal)) return true;
  if (/(kultur|events?|gratis|wien)/.test(category) && /\b(fuehrung|fuhrung|tour|museum|ausstellung)\b/.test(signal)) return true;
  return false;
}

function normalizeDealRecord(deal = {}) {
  deal = sanitizePublicDealText(deal);
  const editedFields = new Set(Array.isArray(deal.liveEditedFields) ? deal.liveEditedFields : []);
  // A product or offer subject requires both the title and the reviewed description.
  // Removing the latter as redundant severs the confirmation at publication.
  const protectedPhotoCopy = [7,8,9,10].includes(deal.approvedDealImage?.selectionVersion)
    && deal.approvedDealImage.status === 'locked' && deal.photoUrl
    && deal.photoUrl === deal.approvedDealImage.photoUrl
    && deal.pipelineLifecycle?.manualDecision === 'approved';
  const descriptionIsProtected = protectedPhotoCopy || editedFields.has('description') || (deal.slackEditedFields || []).includes('description');
  let title = cleanTitleForDisplay(deal.title || '');
  let description = cleanUiNoiseText(deal.description || '');
  if (!editedFields.has('title') && isPromotionalIntro(title)) {
    title = concreteFoodOfferTitle(description) || title;
  }
  const originalTitle = cleanTitleForDisplay(deal.title || '');
  const polishedTitle = editedFields.has('title') ? title : polishOfferTitle(title, description);
  const titleWasPolished = polishedTitle !== title;
  title = polishedTitle;
  const auxiliaryEvidenceSignal = cleanUiNoiseText([
    deal.viennaEvidence?.detail,
    deal.evidence?.textSample,
    deal.metaGraphCaption,
  ].filter(Boolean).join(' '));
  const explicitBrand = cleanUiNoiseText(deal.brand || '');
  // A centre verifies its tenant's exact trading name. Replacing it with
  // a chain alias after photo approval would invalidate the reviewed subject.
  // Never write a new approval or rewrite the stored image binding here.
  const centreTenant = /^benefit-centre-/.test(deal.id || '') && explicitBrand
    && deal.evidence?.type === 'official-centre-offer' && deal.evidence.sourceUrl === deal.url
    && Boolean(deal.url) && /^[a-f0-9]{64}$/.test(deal.evidence.contentHash || '')
    && deal.approvedDealImage?.status === 'locked' && deal.photoUrl
    && deal.photoUrl === deal.approvedDealImage.photoUrl
    && deal.pipelineLifecycle?.manualDecision === 'approved';
  const brand = editedFields.has('brand') || centreTenant ? cleanText(deal.brand) : inferPreferredBrand({ ...deal, title, description });
  title = polishKnownDealTitle(title, brand, [title, description, auxiliaryEvidenceSignal].filter(Boolean).join(' '));
  const type = editedFields.has('type') ? deal.type : inferPreferredType({ ...deal, title, description, brand });
  const known = findBrandRule([brand, title, description, deal.distance, deal.url, deal.post_url].filter(Boolean).join(' '));
  const currentCategory = cleanUiNoiseText(deal.category || '').toLowerCase();
  const categorySignal = [brand, title, description, auxiliaryEvidenceSignal, deal.distance, deal.url, deal.post_url, currentCategory].filter(Boolean).join(' ');
  const hasTravelSignal = TRAVEL_SIGNAL_PATTERN.test(normalizeAscii(categorySignal));
  const brandWasCorrected = explicitBrand && brand && !sameBrandText(explicitBrand, brand);
  let category = known?.category && (brandWasCorrected || GENERIC_CATEGORIES.has(currentCategory) || (currentCategory === 'shopping' && known.category !== 'shopping'))
    ? known.category
    : currentCategory;

  if ((currentCategory === 'freizeit' || GENERIC_CATEGORIES.has(currentCategory)) && hasTravelSignal) {
    category = 'reisen';
  }

  category = normalizeCategoryForScraper(category || currentCategory, [
    brand,
    title,
    description,
    deal.distance,
    deal.url,
    deal.post_url,
    type,
    deal.source,
    deal.originSource,
  ], deal);

  if (known?.name === 'Dyson' && /\b(?:hair\s+styled|haare?\s+stylen|haarstyling|styling\s+tour|styling\s+pop[- ]?up)\b/i.test(categorySignal)) {
    category = 'beauty';
  }
  if (known?.name === 'Afterfive') category = 'kultur';

  const categoryAsciiSignal = normalizeAscii(categorySignal);
  if (/\bomv\b/.test(categoryAsciiSignal)) {
    if (hasSignalTerm(categoryAsciiSignal, 'kaffee|coffee|espresso|latte|matcha|cappuccino|drink|getraenk|getrank|tonic|sunset|orange|strawberry|coconut')) {
      category = 'kaffee';
    } else if (hasSignalTerm(categoryAsciiSignal, 'sandwich|sandwiches|meal|snack')) {
      category = 'essen';
    }
  }

  const sanitizedExpires = sanitizeExpiryText(deal.expires);
  // Issuer -> venue changes only the display identity, not membership conditions.
  if (brandWasCorrected && !cinemaRedemptionBrand(deal, explicitBrand)) {
    title = replaceBrandMention(title, explicitBrand, brand);
    description = replaceBrandMention(description, explicitBrand, brand);
  }
  description = descriptionIsProtected
    ? String(deal.description || '') : cleanDescriptionForDisplay(description, {
    ...deal,
    brand,
    title,
    type,
    category,
  });

  // A short heading never discards conditions that existed only in the old title.
  if (titleWasPolished && !descriptionIsProtected && !description.includes(originalTitle)) {
    description = [description, originalTitle].filter(Boolean).join(' ');
  }

  if (!description) {
    description = '';
  }
  const normalized = {
    ...deal,
    title,
    description,
    brand: brand || cleanUiNoiseText(deal.brand || ''),
    type: type || cleanUiNoiseText(deal.type || '').toLowerCase(),
    category: category || currentCategory,
    expires: sanitizedExpires,
    expiresOriginal: sanitizeExpiryText(deal.expiresOriginal),
    expiryDisplayText: cardEditorialWhen(deal) || sanitizeExpiryText(deal.expiryDisplayText),
    distance: cleanLocationForDisplay(deal.distance || ''),
    location: cleanLocationForDisplay(deal.location || ''),
    logo: inferLogo({ ...deal, title, description, type, category }, brand),
    logoUrl: inferLogoUrl({ ...deal, title, description, type, category }, brand),
  };
  // Replayed Slack/source-reviewed edits remain authoritative in later logo and
  // normalization passes. Only explicitly edited content fields are protected.
  for (const field of ['brand', 'title', 'description', 'type', 'category', 'distance', 'location', 'address', 'pubDate', 'expires', 'expiresOriginal', 'expiryKind', 'validOn', 'validFrom', 'validUntil', 'expiryDisplayText']) {
    if (editedFields.has(field) && Object.hasOwn(deal, field)) normalized[field] = deal[field];
  }
  if (editedFields.has('logo') && deal.logo) normalized.logo = deal.logo;
  // Generic weekday headings are stripped by sanitizeExpiryText. Keep the
  // exact dates and hours when the complete schedule reconstructs from the
  // original caption. This is display-only, the writer still checks the receipt.
  const receipt = deal.approvedExpiryEvidence;
  const scheduled = receipt?.manualDecision === 'approved' && receipt.sourceText === deal.metaGraphCaption
    && receipt.period?.expiryDisplayText === deal.expiryDisplayText && matchingScheduledOffer(deal);
  if (hasReviewedOfferPeriod(deal) || scheduled) {
    for (const field of ['expiresOriginal', 'expiryDisplayText']) {
      if (Object.hasOwn(deal, field)) normalized[field] = cleanUiNoiseText(deal[field]);
    }
  }
  return sanitizePublicDealText(normalized);
}

export {
  buildFallbackDescription,
  cleanDescriptionForDisplay,
  cleanText,
  cleanUiNoiseText,
  inferPreferredBrand,
  inferLogo,
  inferLogoUrl,
  isSourceLikeBrand,
  isGenericJunkDeal,
  isExpiredDealRecord,
  isFalsePositiveFreeDeal,
  normalizeDealRecord,
  isLikelyGenericLocation,
  inferPreferredType,
  sanitizeExpiryText,
};
