const viennaDay = new Intl.DateTimeFormat('de-AT', {
  timeZone: 'Europe/Vienna', day: 'numeric', month: 'long', year: 'numeric',
});

function seasonalTerms(month, day) {
  if (month === 'november' || (month === 'dezember' && day <= 24)) {
    return ['advent gratis', 'adventkalender angebote', 'gratis eislaufen', 'winter sale', 'weihnachtsmarkt kostenlos'];
  }
  if (['dezember', 'jänner', 'januar', 'februar'].includes(month)) {
    return ['winter gratis', 'winter angebote', 'gratis eislaufen', 'winter sale', 'ferien kostenlos'];
  }
  if (['märz', 'april', 'mai'].includes(month)) {
    return ['frühling gratis', 'frühlingsangebote', 'gratis radfahren', 'frühling sale', 'frühlingsfest kostenlos'];
  }
  if (['juni', 'juli', 'august'].includes(month)) {
    return ['sommer gratis', 'ferien angebote', 'gratis schwimmen', 'sommer sale', 'open air kostenlos'];
  }
  return ['herbst gratis', 'schulstart angebote', 'gratis wandern', 'herbst sale', 'herbstfest kostenlos'];
}

function rotate(terms, cursor) {
  const offset = cursor % terms.length;
  return [...terms.slice(offset), ...terms.slice(0, offset)];
}

// The 14 Dec 2026 Chrome run used these 48 searches in this order. Only
// calendar terms vary. Rotate within each group so a short run still starts
// with specific deal searches while the first category changes across runs.
export function previewKeywords(now = new Date(), cursor = 0) {
  const parts = Object.fromEntries(viennaDay.formatToParts(now).map(({ type, value }) => [type, value]));
  const month = parts.month.toLowerCase();
  const period = `${month} ${parts.year}`;
  const [season, offers, sport, sale, events] = seasonalTerms(month, Number(parts.day));
  const priority = [
    `wien 1+1 aktion ${period}`,
    `wien gratis essen ${period}`,
    'wien gratis kaffee',
    'wien restaurant rabatt',
    'wien gratis döner',
    `wien kostenlos ${period}`,
    'wien 1+1 bubble tea',
  ];
  const other = [
    'wien gratis pizza',
    'wien neueröffnung essen',
    'wien gratis eintritt',
    'wien supermarkt angebote',
    'wien gratis burger',
    `wien ${season}`,
    `wien angebote ${month}`,
    'wien gratis sushi',
    'wien beauty aktion',
    'wien gratis probieren',
    'wien kostenlos museum',
    'wien erste 100 gratis',
    'wien studentenrabatt',
    'wien aktion kebab',
    'vienna free food',
    `wien ${offers}`,
    'wien gratis frühstück',
    'wien eröffnung 1 euro',
    'wien gratis sport',
    'wien gratis kinder',
    'wien gratis geschenke',
    'wien 50 prozent rabatt',
    `wien ${sport}`,
    'wien gratis kultur',
    'wien buffet aktion',
    `wien ${sale}`,
    'wien gratis getränke',
    `wien ${events}`,
    'wien gratis konzerte',
    'wien eröffnung bäckerei',
    'wien gratis kino',
    'wien gratis workshops',
    'wien gratis eintritt heute',
    'wien neueröffnung café',
    'wien eröffnung gratis kaffee',
    'wien gratis proben',
    'wien eröffnung fitness',
    'wien gratis tickets',
    'wien günstiges mittagessen',
    'wien abverkauf',
    'wien free events',
  ];
  const offset = Number.isSafeInteger(cursor) && cursor >= 0 ? cursor : 0;
  return [...rotate(priority, offset), ...rotate(other, offset)];
}
