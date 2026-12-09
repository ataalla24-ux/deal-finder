// Reviewed, explicitly owner-delegated substitutions. Source and product are
// part of the durable lock; editorial copy and its enrichment notice are not.
const grants = new Map([
  ['g2-105k1g7', { brand:'Haveli Express', url:'https://www.haveli-express.at/', card:'1796505349.082189',
    thread:'1796505346.048339', key:'indian-meal', hash:'63665721b622245ad180762fb68855d9ab82043d2eb0a02ae0a22f79b3cc1cf2',
    day:'2026-12-31', terms:[/20\s*%/,/abhol/i] }],
  ['meta-ig-17985483531004896', { brand:'Freiherz', url:'https://www.instagram.com/p/DgfikGWMXMf/', card:'1796319007.657359',
    thread:'1796319007.495139', key:'family-lunch', hash:'04a6c4ef8dd866ed815f2cadf6cb5f85b8cb34b1b37716eeb3fd371b51373d1b',
    day:'2026-12-31', terms:[/kind/i,/sonntag/i,/(?:12|zwölf)/i] }],
  ['meta-ig-18102211919690934', { brand:'Nascheck', url:'https://www.instagram.com/reel/DgqUWy8uXL2/', card:'1796689175.564789',
    thread:'1796689175.450799', key:'nascheck-bubble-waffle', hash:'9f3f206079b57f0ad54ebe3f6cce4eb7a68297dcff468e2970a1a7dfcbb4196b',
    day:'2026-12-11', terms:[/waffel/i,/3\s*(?:€|euro)/i] }],
  ['instagram-ai-611b93513908', { brand:'Bäckerei DerMann', url:'https://www.instagram.com/reel/Dgkzm5FifCv/', card:'1796515707.464979',
    thread:'1796515707.387669', key:'topfen-nougat-baellchen', hash:'defa15f8c97ee5a50af1aa69f87a0855a2b061925fab4607598e8ed8c64994aa',
    day:'2026-12-18', terms:[/topfen/i,/nougat/i,/4\s*\+\s*1|vier\s+bällchen/i] }],
  ['community:0bc825e3-86b3-462b-ac42-3fe02fd74ef3', { brand:'INTERSPAR-Restaurant huma eleven',
    url:'https://www.interspar.at/gastronomie/genusszeit', card:'1796486889.717309', thread:'1796486889.591779',
    key:'restaurant-buffet', hash:'5f6c06c06b9cd2508efb5add3a4c5323cac209df45ceeeb53eaad64850eb3239',
    start:'2026-12-09', day:'2026-12-12', earliest:'2026-12-09T00:00:00Z', latest:'2026-12-12T16:30:00Z',
    retryAt:'2026-12-09T07:45:00Z',
    terms:[/genusszeit/i,/ab\s+16\s*uhr/i,/huma eleven/i] }],
  ['community:c359a875-171a-4284-935b-232e4071fa9b', { brand:'Topf & Deckel', url:'https://topfdeckel.at/standorte/fleischmarkt',
    card:'1796331439.490999', thread:'1796331439.370779', key:'bowl',
    hash:'1fb15c24bbc2565d03ad383efd04761e83f44ca5e28e3685bff57089071f7f78',
    start:'2026-12-09', day:'2026-12-18', retryAt:'2026-12-09T10:00:00Z', earliest:'2026-12-09T10:00:00Z',
    terms:[/suppe\s+oder\s+(?:ein\s+)?getränk/i,/hauptspeise/i,/fleischmarkt/i] }],
]);

export function ownerGalleryOffer(deal) {
  const grant = grants.get(deal?.id);
  if (!grant || grant.url !== deal.url || grant.brand !== deal.brand || deal.category !== 'essen'
    || !grant.terms.every(term=>term.test(`${deal.title} ${deal.description}`))) return null;
  return grant;
}

// Reserve retry capacity for an unchanged card with a newly available gallery
// choice. This only affects scan order; it cannot represent a Slack approval.
export function needsOwnerGalleryRetry(deal, now) {
  const grant = ownerGalleryOffer(deal);
  const checkedAt = Date.parse(deal?.approvalBlock?.checkedAt || '');
  const retryAt = Date.parse(grant?.retryAt || '2026-12-08T19:14:00Z');
  const correctedGenusszeit = deal?.id === 'community:0bc825e3-86b3-462b-ac42-3fe02fd74ef3';
  const dateAvailable = (deal.validUntil || deal.validOn) === grant?.day || correctedGenusszeit && genusszeitNoDate(deal);
  return Boolean(grant && deal.slackTs === grant.card && deal.slackThreadTs === grant.thread
    && Number(deal.slackFormEditTs || 0) <= Number(grant.card)
    && deal.imageApprovalRequired === true && !deal.pendingDealImage && !deal.approvedDealImage && !deal.photoUrl
    && dateAvailable
    && deal.approvalBlock?.reasons?.some(reason => /^Bildfreigabe ausstehend:/i.test(reason)
      || correctedGenusszeit && /^Community-Aktionszeitraum unklar: kein Ablaufdatum angegeben/i.test(reason))
    && checkedAt < retryAt
    && +now >= retryAt && +now < Date.parse(grant.latest || grant.day+'T23:00:00Z'));
}

export function exactOwnerGalleryCard(deal) {
  const grant = ownerGalleryOffer(deal);
  if (!grant || deal.slackTs !== grant.card || deal.slackThreadTs !== grant.thread
    || Number(deal.slackFormEditTs || 0) > Number(grant.card)
    || deal.pipelineLifecycle?.stage !== 'manually-approved' || deal.pipelineLifecycle.manualDecision !== 'approved'
    || deal.pipelineLifecycle.manualDecisionUser !== 'U0AF1SYRBQD') return null;
  return grant;
}

// The bakery's original reel and its first-party event page establish the
// exact day. Retain the advertised 16:00 start in the existing description;
// the day boundary is not a promise that the bakery serves until midnight.
export function reviewedBakeryCalendarDay(deal) {
  if (deal?.id !== 'instagram-ai-611b93513908' || !exactOwnerGalleryCard(deal)
    || deal.validFrom !== '2026-12-18' || deal.validUntil && deal.validUntil !== '2026-12-18') return deal;
  return {...deal,validOn:'2026-12-18',validUntil:'2026-12-18',expiryKind:'single',
    expires:'2026-12-18T22:59:59.999Z',expiryDisplayText:'18.12.2026',expiresOriginal:'18.12.2026',
    address:'Perfektastraße 100, 1230 Wien'};
}

// This one dated weekly plan resolves the missing expiry on the original
// checked card. Do not perpetuate it into the next weekly plan.
function genusszeitNoDate(deal) {
  return ['validFrom','validUntil','validOn','expires','expiresOriginal','expiryDisplayText','end_date']
    .every(field=>/^(?:|k\.?\s*a\.?|unbekannt)$/i.test(String(deal[field]||'').trim()));
}
export function reviewedGenusszeitCalendar(deal,now) {
  if (deal?.id !== 'community:0bc825e3-86b3-462b-ac42-3fe02fd74ef3') return deal;
  const grant = exactOwnerGalleryCard(deal);
  if (!grant || !Number.isFinite(+now) || +now < Date.parse(grant.earliest) || +now >= Date.parse(grant.latest)
    || deal.originSource !== 'community-submission' || deal.id !== 'community:'+deal.submissionId
    || !/landwehrstra(?:ß|ss)e\s+6\b/i.test([deal.address,deal.distance,deal.location,deal.description].filter(v=>typeof v==='string').join(' '))
    || !genusszeitNoDate(deal)) return deal;
  const literal='09.12.2026 bis 12.12.2026';
  return {...deal, validFrom:grant.start, validUntil:grant.day, validOn:'', expires:grant.day,
    expiryKind:'range', expiresOriginal:literal, expiryDisplayText:literal,
    description:'Genusszeit: ausgewählte Gerichte zum Sonderpreis im INTERSPAR-Restaurant huma eleven, Landwehrstraße 6, 1110 Wien: Vom 9. bis 12. Dezember ab 16 Uhr, Mi–Fr bis 18:30 Uhr, Sa bis 17:30 Uhr. Laut INTERSPAR-Wochenplan gibt es die vegetarische Tagesempfehlung für 5,40 € und die klassische für 6,40 €. Vor Ort oder zum Mitnehmen, solange der Vorrat reicht.'};
}

// Apply the first-party launch date correction only to the same approved
// branch and exact original promotion. Existing approval checks still run.
export function reviewedFleischmarktOpening(deal,now) {
  if (deal?.id !== 'community:c359a875-171a-4284-935b-232e4071fa9b') return deal;
  const grant = exactOwnerGalleryCard(deal);
  if (!grant || !Number.isFinite(+now) || +now < Date.parse(grant.earliest)
    || +now >= Date.parse(grant.day+'T23:00:00Z')
    || deal.originSource !== 'community-submission' || deal.id !== 'community:'+deal.submissionId
    || deal.validFrom && deal.validFrom !== '2026-12-07'
    || (deal.validUntil || String(deal.expires || '').slice(0,10)) !== grant.day
    || !/fleischmarkt\s+28\b/i.test([deal.address,deal.distance,deal.location].filter(a=>typeof a === 'string').join(' '))) return deal;
  const literal='09.12.2026 bis 18.12.2026';
  return {...deal, validFrom:grant.start, validUntil:grant.day, validOn:'', expires:grant.day,
    expiryKind:'range', expiresOriginal:literal, expiryDisplayText:literal,
    description:'Nur am Fleischmarkt 28, 1010 Wien: Vom 9. bis einschließlich 18. Dezember 2026 gibt es montags bis freitags von 11 bis 15 Uhr beim Kauf einer Hauptspeise wahlweise eine Suppe oder ein Getränk dazu. Die Einlösung bei Onlinebestellung ist nicht bestätigt.'};
}
