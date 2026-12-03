export const CITY = 'https://vorteilsclub.wien.at';
export const VENUE = 'https://www.westfield.com';
export const IKEA = 'https://www.ikea.com';
export const IKEA_WIEN_NORD = IKEA+'/at/de/stores/wien-nord/ikea-wien-nord-aktuelles-pubf2fe139e/';
export const SITE_IDS = [
  'https://www.westfield.com/en/austria/donauzentrum/restaurants/offers/daily-specials-15percent-auf-ausgewahlte-speisen/207161',
  'https://www.westfield.com/de/austria/donauzentrum/restaurants/offers/westfield-club-10percent-auf-das-kaffee-kuchen-angebot/205270',
  'https://www.westfield.com/de/austria/donauzentrum/restaurants/offers/westfield-club-10-percent-auf-kaffee-mehlspeise/131429',
];
export const CATALOG = `${VENUE}/de/austria/donauzentrum/restaurants`;
export const cityIndex = page => `${CITY}/meine-vorteile?kategorien=essen-trinken${page > 1 ? '&p='+page : ''}`;

export function allowedPublicUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { return false; }
  if (u.protocol!=='https:' || u.username || u.password || u.port || u.hash) return false;
  if (u.pathname==='/robots.txt' && !u.search) return [CITY,VENUE,IKEA].includes(u.origin);
  if (u.origin===IKEA) return u.href===IKEA_WIEN_NORD;
  if (u.origin===CITY) {
    if (/^\/meine-vorteile\/[a-z\d_-]+\/?$/.test(u.pathname) && !u.search) return true;
    return u.pathname==='/meine-vorteile' && /^\?kategorien=essen-trinken(?:&p=[23456])?$/.test(u.search);
  }
  return u.origin===VENUE && !u.search &&
    /^\/(?:de|en)\/austria\/donauzentrum\/restaurants(?:\/(?:offers\/)?[a-z\d-]+\/\d+)?\/?$/.test(u.pathname);
}
