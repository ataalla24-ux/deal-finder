import {OFFER_SCOPE_ASSETS,offerPhotoScope} from './offer-photo-scope.js';
import {REVIEWED_PRODUCT_ASSETS,mentionsReviewedProduct,reviewedProductKey} from './reviewed-product-assets.js';
import {menuPhotoProductMatches} from './product-photo-evidence.js';
import {ownerGalleryOffer} from './owner-gallery-offers.js';
import {createHash} from 'node:crypto';

const clean = value => String(value || '').replace(/\s+/g, ' ').trim();
const normalized = value => clean(value).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/ß/g, 'ss');

// The allowlist contains owned, previously reviewed source images with at least
// 600 x 400 original pixels. New previews reuse these files without generation.
export const DEAL_IMAGE_ASSETS = [
  {
    "key": "kebab",
    "subject": "Döner im Fladenbrot"
  },
  {
    "key": "pizza",
    "subject": "Pizza Margherita"
  },
  {
    "key": "burger",
    "subject": "Burger"
  },
  {
    "key": "coffee",
    "subject": "Tasse Kaffee im Café"
  },
  {
    "key": "bowl",
    "subject": "Bunte Gemüse-Bowl"
  },
  {
    "key": "schnitzel",
    "subject": "Paniertes Schnitzel mit Zitrone"
  },
  {
    "key": "fish",
    "subject": "Fish and Chips"
  },
  {
    "key": "groceries",
    "subject": "Frisches Obst, Gemüse und Brot"
  },
  {
    "key": "fashion",
    "subject": "Kleidung und Schuhe"
  },
  {
    "key": "furniture",
    "subject": "Teppich im Wohnzimmer"
  },
  {
    "key": "cinema",
    "subject": "Kinosaal mit Popcorn"
  },
  {
    "key": "gift",
    "subject": "Geschenkbox mit Schleife"
  },
  {
    "key": "restaurant",
    "subject": "Gedeckter Restauranttisch"
  },
  {
    "key": "pizza-alternative",
    "subject": "Pizza mit Tomaten und Käse"
  },
  {
    "key": "crispy-chicken",
    "subject": "Knuspriger Chicken-Burger"
  },
  {
    "key": "latte",
    "subject": "Tasse Kaffee im Café"
  },
  {
    "key": "breakfast",
    "subject": "Frühstück mit Semmel, Butter und Ei"
  },
  {
    "key": "asian-restaurant",
    "subject": "Gedeckter Restauranttisch"
  },
  {
    "key": "indian-restaurant",
    "subject": "Gedeckter Restauranttisch"
  },
  {
    "key": "takeaway",
    "subject": "Unbeschriftete Essensboxen und Liefertasche"
  },
  {
    "key": "delivery",
    "subject": "Unbeschriftete Liefertasche und geschlossene Essensboxen"
  },
  {
    "key": "carwash",
    "subject": "Autowäsche mit Schaum"
  },
  {
    "key": "mattress",
    "subject": "Bett mit Matratze"
  },
  {
    "key": "riesenrad",
    "subject": "Riesenrad mit roten Kabinen"
  },
  {
    "key": "museum",
    "subject": "Ausstellungsraum mit Landschafts- und Blumenbildern"
  },
  {
    "key": "thermal",
    "subject": "Thermalbecken"
  },
  {
    "key": "cafe-breakfast",
    "subject": "Kaffee und Croissant im Café"
  },
  {
    "key": "auto-parts",
    "subject": "Autoteile"
  },
  {
    "key": "ibiza",
    "subject": "Passagierflugzeug am Flughafen"
  },
  {
    "key": "clothes-alternative",
    "subject": "Kleidung und Einkaufstasche"
  },
  {
    "key": "smartphone",
    "subject": "Smartphone auf einem Schreibtisch"
  },
  {
    "key": "wrap",
    "subject": "Gefüllter Tortilla-Wrap"
  },
  {
    "key": "city",
    "subject": "Stadtspaziergang zwischen historischen Gebäuden"
  },
  {
    "key": "birthday",
    "subject": "Geburtstagskuchen mit Kerzen"
  },
  {
    "key": "vegan-hotdog",
    "subject": "Veganer Hotdog"
  },
  {
    "key": "tuna-wrap",
    "subject": "Tortilla-Wrap mit Thunfisch"
  },
  {
    "key": "vegetable-kebab",
    "subject": "Kebab mit gegrilltem Gemüse"
  },
  {
    "key": "biang-noodles",
    "subject": "Breite Biang-Biang-Nudeln in einer Schale"
  },
  {
    "key": "cigkofte-wrap",
    "subject": "Wrap mit Ciğköfte-Füllung und Gemüse"
  },
  {
    "key": "krapfen",
    "subject": "Krapfen mit Staubzucker auf einem Teller"
  },
  {
    "key": "nuggets",
    "subject": "Panierte Chicken Nuggets auf einem Teller"
  },
  {
    "key": "bubble-tea",
    "subject": "Bubble Tea mit Tapiokaperlen"
  },
  {
    "key": "tiramisu",
    "subject": "Tiramisu auf einem Dessertteller"
  },
  {
    "key": "indian-meal",
    "subject": "Indisches Curry mit Reis und Fladenbrot"
  },
  {
    "key": "restaurant-buffet",
    "subject": "Restaurantbuffet mit unterschiedlichen Speisen"
  },
  {
    "key": "family-lunch",
    "subject": "Gemeinsames Familienessen mit drei Tellern"
  },
  {
    "key": "balkan-brunch",
    "subject": "Balkan-Frühstück mit Pita und Eierspeise"
  },
  {
    "key": "noodle-box",
    "subject": "Nudelbox mit Huhn, Gemüse und Getränk"
  },
  {
    "key": "vegetable-noodles",
    "subject": "Nudeln mit Gemüse"
  },
  {
    "key": "steak-kebab",
    "subject": "Steak-Döner im Brot"
  },
  {
    "key": "double-smashburger",
    "subject": "Doppel-Smashburger"
  },
  {
    "key": "bakery-snacks",
    "subject": "Herzhafte belegte Backwaren"
  },
  {
    "key": "cherry-latte",
    "subject": "Kirsch-Latte mit Sahne"
  },
  {
    "key": "ube-coconut-latte",
    "subject": "Ube-Kokos-Latte"
  },
  {
    "key": "caramel-latte",
    "subject": "Karamell-Latte"
  }
];

// Historic catalogue definitions and selectors stay frozen: delivered previews
// and approved receipts must keep their original interpretation.
export const FOOD_FOCUSED_DEAL_IMAGE_ASSETS = [
  {key:'hot-wings',subject:'Sechs knusprige Hot Wings'},
];
export const PRODUCT_FOCUSED_DEAL_IMAGE_ASSETS = [
  {key:'salmon-maki',subject:'Sechs Lachsmaki'},
  {key:'children-winter-boots',subject:'Ein Paar Kinder-Winterstiefel'},
  {key:'mcflurry-tree-ornament',subject:'McFlurry-Baumschmuck mit roter Schleife'},
  {key:'fruit-punch',subject:'Heißer alkoholfreier Punsch im Becher'},
];
const SPECIFIC_DISH_ASSETS = [
  {key:'schnitzel-box-fries',subject:'Schnitzelbox mit Pommes'},
  {key:'spare-ribs',subject:'Gebratene Spareribs'},
  {key:'clubhouse-beef',subject:'Clubhouse-Rindfleischburger mit Käse, Tomate und Salat'},
  {key:'pizza-marinara',subject:'Pizza Marinara mit Tomatensauce ohne Käse'},
  {key:'pizza-salami',subject:'Pizza mit Salami und Käse'},
  {key:'schnitzel-bowl-fries',subject:'Schnitzel-Bowl mit Pommes, Käse, Sauce, Gurken und Zwiebeln'},
];
const OWNER_GALLERY_ASSETS = [
  {key:'nascheck-bubble-waffle',subject:'Bubble Waffel mit Eis, Erdbeeren und Schokoladensauce'},
  {key:'topfen-nougat-baellchen',subject:'Kleine Topfen- und Nougatbällchen'},
];
export const ALL_DEAL_IMAGE_ASSETS = [...DEAL_IMAGE_ASSETS,...FOOD_FOCUSED_DEAL_IMAGE_ASSETS,...PRODUCT_FOCUSED_DEAL_IMAGE_ASSETS,...OWNER_GALLERY_ASSETS,...SPECIFIC_DISH_ASSETS,...OFFER_SCOPE_ASSETS,...REVIEWED_PRODUCT_ASSETS];
const assetKeys = new Set(ALL_DEAL_IMAGE_ASSETS.map(asset => asset.key));

export function dealImageAssetKey(deal) {
  const title = normalized(deal?.title);
  const text = normalized(`${deal?.title || ''} ${deal?.description || ''}`);
  const category = normalized(deal?.category);
  const brand = normalized(deal?.brand);
  const vegetarian = /\b(?:vegan\w*|vegetar\w*|plant based|gemuse)\b/.test(text);
  if (category === 'fluge' || category === 'fluege' || category === 'flug' || deal?.flightDestination || /\b(?:hin und ruckflug|flug|fluge|flugtickets?)\b/.test(title)) return 'ibiza';
  if (/cherry.*latte|latte.*cherry/.test(title)) return 'cherry-latte';
  if (/(?:ube|coconut|kokos).*latte|latte.*(?:ube|coconut|kokos)/.test(title)) return 'ube-coconut-latte';
  if (/(?:caramel|karamell).*latte|latte.*(?:caramel|karamell)/.test(title)) return 'caramel-latte';
  if (/\b(?:kaffee|coffee)\b/.test(title) && /\bcroissants?\b/.test(title)) return 'cafe-breakfast';
  if (/\b(?:bubble[ -]?tea|boba)\b/.test(title)) return 'bubble-tea';
  if (/\b(?:matcha|tee|tea|kakao|heisse schokolade)\b/.test(title)) return 'restaurant';
  if (/\blatte\b/.test(title)) return 'latte';
  if (/\b(?:kaffee|coffee|espresso|cappuccino|melange|heissgetranke?)\b/.test(title)) return 'coffee';
  if (/\b(?:biang|biangbiang)\b/.test(title)) return 'biang-noodles';
  if (/\b(?:cigkofte|cig kofte)\b/.test(title)) return 'cigkofte-wrap';
  if (/\b(?:thunfisch|tuna)\b/.test(title) && /\bwraps?\b/.test(title)) return 'tuna-wrap';
  if (/\b(?:steak|steakfleisch)\b/.test(title) && /\b(?:doner|doener|kebab|kebap)\b/.test(title)) return 'steak-kebab';
  if (/\b(?:doner|doener|kebab|kebap)\b/.test(title)) return vegetarian ? 'vegetable-kebab' : 'kebab';
  if (/\b(?:hot[ -]?dog|hut[ -]?dog)\b/.test(title)) return /loving hut/.test(brand) || vegetarian ? 'vegan-hotdog' : 'restaurant';
  if (/\b(?:nudelbox|noodle[ -]?box)\b/.test(title)) return vegetarian ? 'vegetable-noodles' : 'noodle-box';
  if (/\b(?:nudeln|ramen|pasta)\b/.test(title)) return vegetarian ? 'vegetable-noodles' : 'restaurant';
  if (/\b(?:mcnuggets|chicken nuggets|nuggets)\b/.test(title)) return vegetarian ? 'restaurant' : 'nuggets';
  if (/\b(?:crispy chicken|chicken burger|chicken sandwich)\b/.test(title)) return vegetarian ? 'restaurant' : 'crispy-chicken';
  if (/\b(?:doppel[ -]?smashburger|double[ -]?smashburger)\b/.test(title)) return vegetarian ? 'restaurant' : 'double-smashburger';
  if (/\b(?:fish[ -]?burger|fisch[ -]?burger|fisch.*burger|fish.*burger)\b/.test(title)) return 'restaurant';
  if (/\b(?:burger|hamburger|cheeseburger|smashburger)\b/.test(title)) return vegetarian ? 'restaurant' : 'burger';
  if (/\b(?:pizza|pizzen)\b/.test(title)) return /\bmargherita\b/.test(title) && !/\b(?:salami|prosciutto|schinken|thunfisch|vegan\w*|pepperoni|diavola|calzone|funghi)\b/.test(text) ? 'pizza' : 'restaurant';
  if (/\b(?:balkan|pita|burek)\b/.test(title) && /\b(?:brunch|fruhstuck)\b/.test(title)) return 'balkan-brunch';
  if (/\b(?:brunch|fruhstuck|breakfast)\b/.test(title)) return 'breakfast';
  if (/\bschnitzel\b/.test(title)) return vegetarian ? 'restaurant' : 'schnitzel';
  if (/\b(?:bowls?|poke|salat)\b/.test(title)) return 'bowl';
  if (/\b(?:fish and chips|fisch|fish)\b/.test(title)) return 'fish';
  if (/\b(?:wraps?|durum|tortilla)\b/.test(title)) return 'wrap';
  if (/\b(?:krapfen|berliner)\b/.test(title)) return 'krapfen';
  if (/\btiramisu\b/.test(title)) return 'tiramisu';
  if (/\b(?:snacks?|baguettes?|semmel|geback|sandwich)\b/.test(title)) return 'bakery-snacks';
  if (/\b(?:curry|thali|indisch)\b/.test(title) || /ganesha/.test(brand)) return 'indian-meal';
  if (/\bbuffet\b/.test(title)) return 'restaurant-buffet';
  if (/\b(?:geburtstag|birthday)\b/.test(title)) return 'birthday';
  if (/\b(?:therme|thermalbad|schwimmbad)\b/.test(title)) return 'thermal';
  if (/\briesenrad\b/.test(title)) return 'riesenrad';
  if (/\b(?:museum|ausstellung|tussauds)\b/.test(title)) return 'museum';
  if (/\b(?:kino|kinotickets?|cinema)\b/.test(title)) return 'cinema';
  if (/\b(?:autowasche|topwash)\b/.test(text)) return 'carwash';
  if (/\b(?:autoteile|reifen|autozubehor)\b/.test(title)) return 'auto-parts';
  if (/\b(?:matratze|matratzen|bett)\b/.test(title)) return 'mattress';
  if (/\b(?:teppich|mobel|sofa|einrichtung)\b/.test(title)) return 'furniture';
  if (/\b(?:kleidung|fashion|mode|jeans|schuhe)\b/.test(title)) return 'fashion';
  if (/\b(?:handy|smartphone|mobilfunk)\b/.test(title)) return 'smartphone';
  if (category === 'kaffee') return 'coffee';
  if (category === 'essen' || category === 'food') return 'restaurant';
  if (/\b(?:lebensmittel|foodsharing|einkauf)\b/.test(title)) return 'groceries';
  if (category === 'freizeit' || /\b(?:stadtfuhrung|spaziergang|reise)\b/.test(title)) return 'city';
  if (category === 'shopping') return 'clothes-alternative';
  return 'gift';
}

// New catalogue choices are versioned so older delivered/approved photos keep
// their original subject identity when the selection rules improve.
export function unlabelledDealImageAssetKey(deal) {
  const title = normalized(deal?.title);
  const description = normalized(deal?.description);
  const category = normalized(deal?.category);
  if (deal?.flight?.destination?.airportCode && deal?.flight?.outbound?.departureDate
    || category === 'reisen' && /\b(?:hin\s*(?:&|und)\s*zuruck|roundtrip|ruckflug)\b/.test(`${title} ${description}`)) return 'ibiza';
  if (/\bbuffet\b/.test(title)
    || /\b(?:all you can eat|buffet)\b/.test(description)
      && /\b(?:1\s*\+\s*1|zwei|zweite|2)\b/.test(`${title} ${description}`)
      && /\b(?:isst|essen|eat|speisen)\b/.test(description)) return 'restaurant-buffet';
  return dealImageAssetKey(deal);
}

export const EMPTY_FOOD_SCENE_KEYS = new Set(['restaurant','asian-restaurant','indian-restaurant','takeaway','delivery']);
export const GENERIC_PRODUCT_SCENE_KEYS = new Set([...EMPTY_FOOD_SCENE_KEYS,'clothes-alternative','fashion']);

// Version 3 applies only to newly prepared catalogue previews. The offered
// product in the title wins over incidental menu/merchant words in the caption.
export function foodFocusedDealImageAssetKey(deal) {
  // Imported captions sometimes prefix the account handle. A handle such as
  // only.pizza.vienna is not evidence that the actual offer is for pizza.
  const title = normalized(deal?.title).replace(/^@?[\w.-]+:\s+/, '');
  const description = normalized(deal?.description);
  const text = `${title} ${description}`;
  const legacy = unlabelledDealImageAssetKey(deal);
  if (legacy === 'ibiza') return legacy;
  const vegetarian = /\b(?:vegan\w*|vegetar\w*|plant[ -]based|fleischlos\w*)\b/.test(text);
  if (/\b(?:hot[ -]?wings?|chicken[ -]?wings?|huhnerflugel|hahnchenflugel)\b/.test(title)) {
    const count = title.match(/\b(\d+)(?:er)?\s+(?:(?:hot|chicken)[ -]?)?wings?\b/)
      || title.match(/\bwings?\s*(?:\(\s*)?(\d+)\s*(?:stuck|pieces?|pcs)\b/);
    // The available photograph depicts six breaded wings, not grilled wings
    // or a different expressly advertised portion. Keep prior selection then.
    if (vegetarian || /\b(?:ohne panade|unpaniert\w*|unbreaded|grill\w*|natur)\b/.test(text)
      || count && Number(count[1]) !== 6) return legacy;
    return 'hot-wings';
  }
  if (/\b(?:pizza|pizzen)\b/.test(title)) {
    if (/\b(?:vegan\w*|calzone|salami|prosciutto|schinken|thunfisch|tuna|pepperoni|diavola|funghi|pilze|hawaii|ananas|capricciosa|quattro|burrata|ricotta|salsiccia|truffel|meeresfruchte|seafood)\b/.test(text)) return legacy;
    return /\bmargherita\b/.test(title) ? 'pizza' : 'pizza-alternative';
  }
  if (!EMPTY_FOOD_SCENE_KEYS.has(legacy)) return legacy;
  if (/\b(?:mittagsbuffets?|abendbuffets?|fruhstucksbuffets?)\b/.test(title)) return 'restaurant-buffet';
  if (/\bkrapfen(?:genuss|aktion(?:en)?|angebot(?:e)?)\b/.test(title)) return 'krapfen';
  if (/\b(?:doner|doener|kebab|kebap)(?:aktion(?:en)?|angebot(?:e)?)\b/.test(title)) return vegetarian ? 'vegetable-kebab' : 'kebab';
  // An unmatched food keeps its historical selection. A food category alone
  // cannot justify a random meal photo or a new publication hold.
  return legacy;
}

// Version 4 never substitutes an empty dining scene or generic shopping scene
// for an unidentified product. Historical policies above remain immutable.
export function productFocusedDealImageAssetKey(deal) {
  const title = normalized(deal?.title).replace(/^@?[\w.-]+:\s+/, '');
  const description = normalized(deal?.description);
  const legacy = foodFocusedDealImageAssetKey(deal);
  if (legacy === 'ibiza') return legacy;
  if (/\balkoholfreie[rns]? punsch\b/.test(title)
    && !/\b(?:rum|eis|krapfen|kuchen|sirup|konzentrat|flasche)\b/.test(title)) return 'fruit-punch';
  if (GENERIC_PRODUCT_SCENE_KEYS.has(legacy)
    && /\bmcflurry[\s\u002d\u2010-\u2014]+baumschmuck\b/.test(title)) return 'mcflurry-tree-ornament';
  if (/\b(?:kinder[ -]?(?:winter[ -]?)?stiefel|winterstiefel fur kinder)\b/.test(title)
    && !/\b(?:gummi|regen|reit|ski|snowboard|leder|barfuss|sneaker)/.test(title)) return 'children-winter-boots';
  if (/\b(?:lachs[ -]?maki|salmon[ -]?maki|sake[ -]?maki)\b/.test(title)
    && !/\b(?:vegan\w*|vegetar\w*|avocado|gurke|cucumber|frischkase|cream cheese|frittiert\w*|gebacken\w*|crispy)\b/.test(title)) {
    const portions = [...title.matchAll(/\b(\d+)\s*(?:stuck|pieces?|pcs)\b/g)].map(match=>Number(match[1]));
    if (!portions.length || portions.includes(6)) return 'salmon-maki';
  }
  if (EMPTY_FOOD_SCENE_KEYS.has(legacy)) {
    // A truncated social caption or a generic 1+1 headline can omit the product.
    // Require a pizza offer in the caption, not an account name or menu mention.
    const genericTitle = /\b(?:1\s*\+\s*1|one\s*\+\s*one|1[ -]for[ -]1|2[ -]for[ -]1)\b/.test(title)
      && !/\b(?:drinks?|getranke?|kaffee|coffee|maki|sushi|burger|doner|kebab|kebap|buffet|nudeln|pasta|ramen|matcha|tee|tea|wings?)\b/.test(title);
    const pizzaOffer = /\b(?:order|bestell\w*)\b[^.!?\n]{0,80}\bpizza\b[^.!?\n]{0,150}\b(?:second|zweite\w*)\b[^.!?\n]{0,80}\b(?:free|gratis|kostenlos)\b/.test(description)
      || /\b(?:1\s*\+\s*1|2\s*(?:fur|for)\s*1)\s+(?:neapolitan\w*\s+)?pizz(?:a|en)\b/.test(description);
    if (genericTitle && pizzaOffer) {
      const selected = foodFocusedDealImageAssetKey({...deal,title:'1+1 Pizza',description});
      if (!EMPTY_FOOD_SCENE_KEYS.has(selected)) return selected;
    }
    return '';
  }
  return GENERIC_PRODUCT_SCENE_KEYS.has(legacy) ? '' : legacy;
}

// Version 6 is used only for new previews that have no matching v4 asset.
// Compound German names such as Steakdöner lack the word boundary that
// the older kebab selector required. A plain chicken or other variant cannot
// borrow the steak illustration. Require an explicit, corroborated choice.
function compoundProductImage(deal) {
  const title = normalized(deal?.title);
  const detail = normalized(deal?.description);
  const text = [title, detail, normalized(deal?.metaGraphCaption)].join(' ');
  if (!['essen','food','gastronomie'].includes(normalized(deal?.category))
    || /\b(?:vegan\w*|vegetar\w*|fleischlos\w*|plant[ -]based|durum|box|teller|wrap|kein\w*|ohne|statt|ausser|ausgenommen|ausverkauft|nicht)\b/.test(text)) return '';
  const steak = /\bsteak(?:doner|doener|kebap|kebab)\b/;
  if ((steak.test(title) || /\bsteak- (?:oder|und) (?:huhner|hahnchen)(?:doner|doener|kebab|kebap)\b/.test(title))
    && steak.test(detail) && (!deal.metaGraphCaption || steak.test(normalized(deal.metaGraphCaption)))) return 'steak-kebab';
  return '';
}

// Version 7. A menu category, a restaurant name or an order-wide percentage
// cannot identify a dish. Keep older review receipts on their original rules.
const specificDish = /\b(?:schnitzel[ -]?(?:box|bowl)|clubhouse[ -]king|spare[ -]?ribs|pizza (?:marinara|salami)|salami[ -]?pizza)\b/g;
function namedProductPhoto(deal) {
  if (!['essen','food','gastronomie'].includes(normalized(deal?.category))) return '';
  const texts = [deal.title,deal.description,...(deal.metaGraphCaption ? [deal.metaGraphCaption] : [])]
    .map(t=>normalized(t).replace(/[\u2010-\u2015]/g,'-'));
  const all = texts.join(' ');
  // Ignore a negation about the absence of an *end date*, never a product exclusion.
  const relevant = all.replace(/die seite nennt keine einzelne filiale\.?/g,'').replace(/ein eigener gultigkeitszeitraum fur das angebot ist nicht angegeben\.?/g,'');
  if (/\b(?:keine?[rnms]?|ohne|statt|nicht|ausser|ausgenommen|exklusive|ausverkauft|nur mit reis|vegan\w*|vegetar\w*|fleischlos\w*|plant[ -]based|fleischersatz|glutenfrei\w*|ersatz\w*|abgelaufen)\b/.test(relevant)) return '';
  const has = pattern => texts.every(text=>pattern.test(text));
  const subjects = new Set([...all.matchAll(specificDish)].map(m=>m[0].replace(/[ -]/g,'')));
  if (subjects.size !== 1) return '';
  if (has(/\bschnitzel[ -]?box\b/) && has(/\bpommes\b/)
    && !/\b(?:cordon|unpanier\w*|natur\w*|wrap|semmel|burger|kartoffelsalat|sweet potato|susskartoffel\w*)\b/.test(all)
    && (!/\breis\b/.test(all) || texts.every(t=>!/\breis\b/.test(t) || /\b(?:reis oder pommes|pommes oder reis|zwischen reis und pommes|zwischen pommes und reis)\b/.test(t)))
    && (!/\bperi[ -]peri\b/.test(all) || /\b(?:peri[ -]peri oder classic|classic oder peri[ -]peri)\b/.test(all)))
    return 'schnitzel-box-fries';
  if (has(/\bspare[ -]?ribs\b/) && !/\b(?:beef|rind\w*|lamm\w*|geflugel\w*|chicken|kalb\w*|halal|burger|wrap|pizza|sandwich|chips|marinade|sauce|gewurz\w*)\b/.test(all))
    return 'spare-ribs';
  if (normalized(deal.brand).replace(/®/g,'') === 'burger king' && has(/\bclubhouse[ -]king\b/)
    && !/\b(?:chicken|huhn\w*|hahnchen\w*|bacon|speck|double|doppel\w*|triple|extra|xxl|long|jr|junior|spicy|jalapeno\w*|mini)\b/.test(all))
    return 'clubhouse-beef';
  if (has(/\bpizza marinara\b/) && !/\b(?:meeresfruchte\w*|seafood|kase\w*|mozzarella|muschel\w*|fisch|thunfisch|sardellen|garnelen)\b/.test(all))
    return 'pizza-marinara';
  if (has(/\b(?:pizza salami|salami[ -]?pizza)\b/) && !/\b(?:scharf\w*|pikant\w*|funghi|pilz\w*|pepperoni|peperoni|spicy|zwiebel\w*|gemuse|mais|oliven|diavola|calzone)\b/.test(all))
    return 'pizza-salami';
  if (has(/\bschnitzel[ -]?bowl\b/) && has(/\bpommes\b/) && !/\breis\b/.test(all)
    && [/kase/,/sauce/,/gurke/,/zwiebel/].every(re=>re.test(texts[1]))) return 'schnitzel-bowl-fries';
  return '';
}

// A narrow veto for documented mismatches. Keep v4 resolution intact
// for historical receipts and use the ordinary text review for fresh offers.
// This is neither a source verification nor a substitute image approval.
export const NO_MATCHING_PREVIEW_VERSION = 12;
function mismatchedStockScene(deal, key) {
  if (!['gift','city','museum'].includes(key) || deal?.pendingDealImage || deal?.approvedDealImage
    || deal?.generatedDealImage || deal?.photoUrl || deal?.imageApprovalContextHash
    || deal?.imagePreparationState && deal.imagePreparationState !== 'product-image-missing') return false;
  const title = normalized(deal?.title);
  const description = normalized(deal?.description);
  if (/\b(?:geschenk\w*|verlosung|gewinnspiel|gutscheinbox)\b/.test(title)) return false;
  if (deal?.originSource === 'vienna-official-culture' && deal.category === 'kultur' && deal.type === 'gratis'
    && deal.evidence?.extractionMethod === 'vienna-official-monthly-admission'
    && deal.evidence.sourceUrl === deal.url && deal.evidence.recurrence?.heading === deal.brand
    && /\beintritt frei am\b/.test(title) && /\beintritt frei\b/.test(description)) {
    // A landscape painting gallery is not the military history museum,
    // and a free exhibition day at the Kunsthalle is not a gift box.
    return key === 'museum' && deal.brand === 'Heeresgeschichtliches Museum'
        && deal.url === 'https://www.hgm.at/besuch/heeresgeschichtliches-museum/oeffnungszeiten-und-preise'
      || key === 'gift' && deal.brand === 'Kunsthalle Wien'
        && deal.url === 'https://kunsthallewien.at/besuch/eintrittspreise';
  }
  if (key === 'museum') {
    return /^https:\/\/www\.technischesmuseum\.at\/event\/winterexpress\/?(?:\?[^#\s]*)?$/.test(deal?.url)
      && /\bwinterexpress\b/.test(title) && /\bwinterexpress\b/.test(description)
      && /\b(?:fahrt|bahn|mini[ -]?zug)\b/.test(description);
  }
  if (deal?.url === 'https://www.drei.at/de/dreiplus/ersparnisse/eislaufplatz-schoenbrunn/'
    && deal.evidence?.type === 'official-carrier-benefit' && deal.evidence.sourceUrl === deal.url) {
    return /\beislauf(?:en|platz|tickets?)?\b/.test(title)
      && /\beislaufplatz schonbrunn\b/.test(description) && /\b2 tickets\b/.test(description);
  }
  const icedTea = /\bdidi[ -]eistee\b/;
  return key === 'gift' && deal?.originSource === 'Meta Instagram Business Discovery'
    && /^https:\/\/www\.instagram\.com\/(?:p|reel)\/[\w-]+\/?$/.test(deal.url)
    && icedTea.test(title) && icedTea.test(description) && /(?<![.,])\b1 ?(?:liter|l)\b/.test(description)
    && icedTea.test(normalized(deal.metaGraphCaption));
}

export function previewSelectionVersion(deal) {
  // Version 11 has no stock lookup. Never illustrate a stay with a gift
  // parcel or a restaurant. Historical locked selectors remain immutable.
  if (deal?.category==='reisen' && /\b(?:hotelaufenthalt\w*|ubernachtung\w*|hotel stays?|vienna stays?)\b/.test(
    normalized([deal.title,deal.description].join(' ')))) {
    return offerPhotoScope(deal)?.key==='hotel-reception-bell' ? 8 : 11;
  }
  // A named variation must not silently fall back to a plain pizza, plate or burger.
  if (normalized(deal?.title).match(specificDish)) return 7;
  if (mentionsReviewedProduct(deal)) return 9;
  if (offerPhotoScope(deal)) return 8;
  const key = productFocusedDealImageAssetKey(deal);
  if (mismatchedStockScene(deal,key)) return NO_MATCHING_PREVIEW_VERSION;
  return !key && compoundProductImage(deal) ? 6 : 4;
}

export function missingPhotoGuidance(deal) {
  const title = normalized(deal?.title);
  if (/\b(?:ausgewahlte\w* (?:produkte|artikel|gerichte)|auf die bestellung|auf alles|bis zu \d+\s*%)/.test(title)) {
    return 'Bitte ein teilnehmendes Produkt mit der Originalquelle belegen. Ein allgemeiner Rabatt reicht für ein Produktfoto nicht aus.';
  }
  if (/\b(?:schnitzel|garnelen)[ -]?box\b/.test(title))
    return 'Bitte ein freigegebenes Motiv der angebotenen Box verwenden. Ein Tellergericht wäre irreführend.';
  if (/\bspare[ -]?ribs\b/.test(title)) return 'Bitte ein freigegebenes Foto der angebotenen Spareribs ergänzen.';
  return 'Bitte Produkt und Variante mit der Originalquelle abgleichen. Das Bild benötigt eine eigene Freigabe.';
}

export function dealImageAssetKeyForSelection(deal,{catalogVersion,selectionVersion,productProof}={}) {
  if (selectionVersion !== undefined) {
    if (catalogVersion !== 2) return '';
    if (selectionVersion === 11 || selectionVersion === NO_MATCHING_PREVIEW_VERSION) return '';
    if (selectionVersion === 10) return menuPhotoProductMatches(deal,productProof) ? productProof.key : '';
    if (selectionVersion === 9) return reviewedProductKey(deal);
    if (selectionVersion === 8) return offerPhotoScope(deal)?.key || '';
    return selectionVersion === 7 ? namedProductPhoto(deal)
      : selectionVersion === 6 ? compoundProductImage(deal)
      : selectionVersion === 5 ? (ownerGalleryOffer(deal)?.key || '')
      : selectionVersion === 4 ? productFocusedDealImageAssetKey(deal)
      : selectionVersion === 3 ? foodFocusedDealImageAssetKey(deal) : '';
  }
  return catalogVersion === 2 ? unlabelledDealImageAssetKey(deal)
    : catalogVersion === undefined || catalogVersion === 1 ? dealImageAssetKey(deal) : '';
}

export function dealImageSubjectHash(deal, assetKey = dealImageAssetKey(deal)) {
  if (!assetKeys.has(assetKey)) return '';
  return createHash('sha256').update(JSON.stringify(['approved-photo-product-v2',
    ...['id', 'url', 'brand', 'category'].map(field => clean(deal?.[field])), assetKey,
  ])).digest('hex');
}

// Existing receipts remain byte-stable. New cards must also retain the exact
// offer terms the reviewer saw, even when two promotions have the same photo.
export function reviewedPhotoHash(deal,key,policy) {
  const subject=dealImageSubjectHash(deal,key);
  if (!subject || ![8,9,10].includes(policy?.selectionVersion)) return subject;
  return createHash('sha256').update(JSON.stringify(['offer-photo-v1',subject,policy.selectionVersion,
    clean(deal.title),clean(deal.description).replace(/^Details werden ergänzt\. /u,''),policy.productProof?.binding || ''])).digest('hex');
}
