import { additionalViennaGuides } from './instagram-vienna-food-guides.js';
import { inferInstagramAccountRole } from './instagram-entity-resolution.js';

// Public editorial references checked 2026-12-14. These identify accounts
// covering Viennese food venues. They never verify merchant ownership, branch,
// sponsorship status, promotion terms, location or access through Graph.
// Source URLs are offline documentation only. Do not fetch them in the scanner.
// The two Instagram permalinks below were already in the saved Graph results
// for gastroinsidervienna (Zushi Market and the Falco sausage stand).
const viennaFood = 'https://influencers.feedspot.com/vienna_food_instagram_influencers/';
const accounts = [
  ['gastroinsidervienna', 'creator', 'Gastro Insider Vienna', [
    'https://looklive.at/2025/02/26/das-gastro-juwel-kleinod-am-ring-hat-endlich-eroeffnet/',
    'https://www.instagram.com/reel/Dgo6yUEs1YT/',
    'https://www.instagram.com/reel/DgcjY0jNW8p/',
  ]],
  ['derputtler', 'creator', 'Martin Puttler', [
    'https://derputtler.com/',
    'https://derputtler.com/ueber-mich',
  ]],
  ['vegan.harbour.vienna', 'creator', 'Vegan Harbour Vienna', [
    'https://www.vegan.at/christkindlmarkt',
    'https://wienerin.at/lifestyle/veganes-oesterreich/',
    viennaFood,
  ]],
  ['austrias.finest', 'discovery', 'Austrias Finest', [
    'https://afba.at/contest/einreichformular/submission/4517',
    viennaFood,
  ]],
  ['foodly_vienna', 'discovery', 'Foodly Vienna', [
    'https://www.herold.at/blog/heuriger-wien-top-10/',
    'https://www.urlaubstracker.de/beste-kaffeehaeuser-wien/',
  ]],
  ['viennasfoodfans', 'discovery', 'Viennas Food Fans', [
    viennaFood,
    'https://socialblade.com/instagram/user/viennasfoodfans',
  ]],
  ['gastrovienna_food', 'discovery', 'GastroVienna Food', [
    viennaFood,
    'https://socialauditor.io/profile/gastrovienna_food',
  ]],
  ['foodiliciousvienna', 'discovery', 'Foodilicious Vienna', [
    'https://www.herold.at/blog/indische-restaurants-wien/',
    'https://www.trip101.com/article/halal-restaurants-in-vienna',
  ]],
  ['fabfoodvienna', 'discovery', 'Fab Food Vienna', [
    'https://jolie.hr/gastro/jolie-apetite/nova-gastro-destinacija-u-becu-restoran-posvecen-delicijama-od-tosta/',
    viennaFood,
  ]],
  ['hungrygirlsvienna', 'discovery', 'Hungry Girls Vienna', [
    viennaFood,
    'https://socialveins.com/influencer/instagram/hungrygirlsvienna',
  ]],
  ['viennainsider', 'discovery', 'Vienna Insider', [
    'https://adribluenova.com/wien-influencer-instagram/',
    'https://viennainsider.com/must-visit-traditional-viennese-cafes-pastry-shops/',
  ]],
  ['1000thingsinvienna', 'discovery', '1000things to do in Vienna', [
    'https://1000thingsmediahouse.com/uploads/1000things-MEDIAKIT-2025_2026_english-version.pdf#page=17',
    'https://www.1000thingsmagazine.com/de/a/147602/neue-restaurants-in-wien/',
  ]],
  ['viennafoodguide', 'discovery', 'Wien Foodguide', [
    'https://hiveinfluence.io/top-influencers/instagram/food/austria',
    'https://www.scrumball.com/ranking/top-food-influencers-on-instagram-in-austria',
  ]],
  ['gastro.news_', 'discovery', 'Gastro.News', [
    'https://gastro.news/wp-content/uploads/2026/11/Mediadaten-2026-2027.pdf#page=3',
    'https://gastro.news/',
  ]],
];

// Do not inherit a previous caller's classification, priority or approval.
export function foodBloggerSeeds() {
  return accounts.map(([username, accountType, name, sources]) => ({
    username, accountType, name, category:'food', sources:[...sources],
  }));
}

export function reviewedFoodGuides() {
  return [...foodBloggerSeeds(), ...additionalViennaGuides()];
}

export const DAILY_GUIDE_GOAL = 100;
// This list only defines the reporting and scheduling cohort. The original
// watchlist/registry entries still have to pass the normal source filters.
const guideNames = new Set([
  'foodiewien','tastyfood.vienna','eatinvienna_','behalal.official','vienna.coffee',
  'viennaafterclass','viennaeats','viennafoodstories','viennarestaurants',
  'viennawurstelstand','lisa.maria.b','shaysfoodblog',
  ...reviewedFoodGuides().map(seed => seed.username),
]);

export function isViennaFoodGuide(account) {
  return !account?.blockedByModeration && guideNames.has(account?.username)
    && ['creator','discovery'].includes(inferInstagramAccountRole(account));
}

// Many editorial seeds do not yet have a registry row. Apply the same
// provider blocks to them directly, including explicit profile URL blocks.
export function moderatedFoodBloggers(moderation) {
  return moderatedInstagramSeeds(reviewedFoodGuides(), moderation);
}

export function moderatedInstagramSeeds(seeds, moderation) {
  const field = (item,key) => typeof item === 'string' ? item : item?.[key] || item?.value;
  const providers = moderation?.blockedProviders;
  const urls = moderation?.blockedUrls;
  if (!Array.isArray(providers) || !Array.isArray(urls)) return [];
  const blocked = new Set();
  for (const entry of providers) {
    const raw = field(entry,'provider');
    if (typeof raw !== 'string' || !raw.trim()) return [];
    blocked.add(raw.trim().toLowerCase().replace(/^@/,''));
  }
  for (const entry of urls) {
    const raw = field(entry,'url');
    if (typeof raw !== 'string' || !raw.trim()) return [];
    try {
      const url = new URL(raw, 'https://www.instagram.com/');
      if (!/^(?:www\.|m\.)?instagram\.com$/i.test(url.hostname)) continue;
      const path = decodeURIComponent(url.pathname).toLowerCase();
      const match = path.match(/^\/(?:_u\/)?@?([a-z0-9._]+)\/?$/);
      if (match) blocked.add(match[1]);
    } catch { return []; }
  }
  return seeds.filter(({username}) => ![...blocked].some(provider =>
    username === provider || username.startsWith(provider + '.') || username.startsWith(provider + '_')));
}
