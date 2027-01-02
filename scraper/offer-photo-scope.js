import {createHash} from 'node:crypto';
import {ENRICHMENT_MODE,MAP_INPUT_FIELDS} from './deal-enrichment-state.js';

export const DECEMBER_CAMPAIGN_PHOTOS = Object.freeze([
  {key:'raw-grey-mullet',subject:'Frische Meeräsche auf Eis'},
  {key:'fish-seelachs',subject:'Zwei gebackene Alaska-Seelachsfilets mit Beilage'},
  {key:'fish-grilled-salmon',subject:'Gegrilltes Lachsfilet mit Beilage und kleinem Softdrink'},
  {key:'seafood-shrimp-box',subject:'Garnelen in einer Snackbox'},
]);

const social = {
  'meta-ig-18196229761414721': {
    key:'raw-grey-mullet', brand:'SERINA FRISCHMARKT 1120 WIEN', slug:'DhAo7Cwx_0r',
    caption:'1c5d5ba971a67fc92708b8f5161e38bd2732cef4f651c029baadea937707b87b',
    start:'2026-12-16', end:'2026-12-19', title:'Fischwoche bei Serina: 1 kg Meeräsche für 2,99 €',
  },
  'meta-ig-18162029128518334': {
    key:'salmon-maki', brand:'Helloworld', slug:'DhA6m1WFJUc',
    caption:'7f146699d1e84b0cf2ec51803e24e58d46668f58555ac30a6c6661acb4e13048',
    start:'2026-12-28', end:'2027-01-09', title:'Helloworld: 20 % auf Speisen & Getränke à la carte',
  },
};

const coupons = {
  'power-food-eca409ce31f3': {
    key:'fish-seelachs', title:'2 Alaska-Seelachsfilets gebacken & Beilage: 1+1 gratis',
    hash:'8657a2606df7a542820495c4eac7fa9dff1c5c1a500badebc4ae63920557d843',
    card:'878d82c152ec15430e9bfde4e44804ebd37a22fe28b6788d5b664f29e183a002',
  },
  'power-food-84e29363984e': {
    key:'fish-grilled-salmon', title:'Lachsfilet vom Grill & Beilage + 1 Softdrink 0,2 l: Mehr als 27 % Rabatt',
    hash:'b8e40cc066216241e66d0b7fd613bb1f8f1939a605d136747742e1979a66e30d',
    card:'f97add66bece976c86d9957c3189870976b9c5a62187589c2608f41e54bc5358',
  },
  'power-food-9b26ff9591c7': {
    key:'seafood-shrimp-box', title:'Garnelen-Box normal: Mehr als 19 % Rabatt',
    hash:'8b7148e5342a6b001fbc529662f213e24bbc030375125b6cb73314c922a46496',
    card:'d2269d6e62d9addfa42fdf6a4e1ade372bd93a00e59812e04d3c58ee6ceee6de',
  },
};

// This neutral editorial image illustrates check-in. The source generation
// and its approval are not transferable. Match this campaign independently,
// leaving current ad verification and the Slack reaction to the usual gates.
const hotelSymbol = {key:'hotel-reception-bell',subject:'Empfangsglocke und neutraler Schlüssel am Hoteltresen'};
function stayCampaign(d) {
  const ad = d.evidence;
  return d.id==='meta-ad-1179146878096387' && d.category==='reisen' && d.type==='rabatt'
    && d.brand==='Hotel Spittelberg' && d.source==='Meta Anzeige' && d.originSource==='Meta Ad Library API'
    && d.url==='https://www.facebook.com/ads/library/?id=1179146878096387'
    && ad?.metaAdId==='1179146878096387' && ad.pageId==='184022755643'
    && ad.activeAdStatus==='ACTIVE' && Number.isFinite(Date.parse(ad.activeAdCheckedAt))
    && Array.isArray(ad.platforms) && ad.platforms.includes('instagram')
    && d.viennaVerified===true && d.city==='Wien' && d.postalCode==='1070'
    && d.address==='Kirchberggasse 6, 1070 Wien' && d.location===d.address
    && d.title==='20 % auf Hotelaufenthalte 2027 in Wien' && typeof d.description==='string'
    && createHash('sha256').update(d.description).digest('hex')==='ca61e10cf4b75a7acd0293cf6bea9845e4c9fc4c3239e68ebd7767cf4d40f77a'
    && d.expirySource==='deal.caption.offer-window' && d.validUntil==='2027-01-31' && !d.validOn && !d.validFrom
    && (d.expires===d.validUntil || d.expires==='2027-01-31T23:59:59.999Z')
    && !d.isBusinessAdvertisement && !d.communitySingleApproval && !d.metaGraphCaption
    && d.pipelineLifecycle?.manualDecision==='approved';
}

const skatingSymbol={key:'schoenbrunn-ice-skating',subject:'Eislaufen auf einem winterlichen Freiluftplatz'};
function skatingLocation(d) {
  if (d.distance==='Schloss Schönbrunn, 1130 Wien') return true;
  // projectEnrichmentDeal masks the map fields before the live edit replay.
  // Retain only the exact, already locked illustration for that public view.
  // An unapproved preview must still show the verified venue.
  const lock=d.approvedDealImage;
  if (d.approvalPublicationMode!==ENRICHMENT_MODE || !Array.isArray(d.enrichmentFields)) return false;
  const pending=d.distance==='Wien · Standort folgt' && d.enrichmentPending===true
    && d.enrichmentFields.length===1 && d.enrichmentFields[0]==='map'
    && MAP_INPUT_FIELDS.every(k=>k==='distance' || d[k]===undefined || d[k]==='');
  // Only reconcileMapEnrichment supplies this completed single-site view.
  // This neither supplies map coordinates nor approves a particular pin.
  const mapped=d.enrichmentPending===false && !d.enrichmentFields.length
    && d.location===d.brand && d.address===d.distance && typeof d.address==='string'
    && d.city==='Wien' && d.postalCode==='1130' && d.address==='Eislaufplatz Schönbrunn, 1130 Wien'
    && Number.isFinite(d.latitude) && d.latitude>=48.10 && d.latitude<=48.35
    && Number.isFinite(d.longitude) && d.longitude>=16.15 && d.longitude<=16.60;
  return (pending || mapped)
    && d.pipelineLifecycle?.stage==='published' && d.pipelineLifecycle.manualDecision==='approved'
    && lock?.status==='locked' && lock.version===1 && lock.catalogVersion===2 && lock.selectionVersion===8
    && lock.assetKey===skatingSymbol.key && lock.kind==='editorial-illustration'
    && lock.sha256==='931fc3af6a2495523e75a1c3800443892dde25668f0014c0f647f6899f446fc0'
    && lock.photoUrl===d.photoUrl && d.photoUrl==='https://freefinder.at/assets/approved-deal-photos/e5aae26f9af7da1e-'+lock.sha256+'.jpg';
}
function skatingCampaign(d) {
  const proof=d.evidence, venue=d.merchantLocationEvidence, lock=d.approvedDealImage;
  if (d.id!=='benefit-drei-plus-bc9830c4ee323086' || d.category!=='kultur' || d.type!=='rabatt'
    || d.brand!=='Eislaufplatz Schönbrunn' || d.source!=='Drei Plus' || d.originSource!=='member-benefits-scraper'
    || d.url!=='https://www.drei.at/de/dreiplus/ersparnisse/eislaufplatz-schoenbrunn/'
    || d.carrierProvider!=='drei-plus' || d.membershipRequired!=='Drei Kund:innen; angebotsspezifische Tarifvoraussetzungen'
    || proof?.type!=='official-carrier-benefit' || proof.provider!==d.carrierProvider || proof.sourceUrl!==d.url
    || proof.contentHash!=='a94da306cf6ef6a9c66d47724cfa90d5721f685d37b1eabef6b943cdcec3bdd9'
    || !Number.isFinite(Date.parse(proof.checkedAt)) || typeof proof.textSample!=='string'
    || createHash('sha256').update(proof.textSample).digest('hex')!=='8434d2bc56c6d967828a1c92e8177dcc15de760c07b17002fdf18afa91de1aaa'
    || d.viennaVerified!==true || !skatingLocation(d)
    || venue?.url!=='https://www.weihnachtsmarkt-schoenbrunn.at/wissenswertes'
    || venue.text!=='Eislaufen am Weihnachtsmarkt Schloss Schönbrunn. Adresse: Schloss Schönbrunn, 1130 Wien, Österreich.'
    || d.title!=='Drei: 50 % auf zwei Eislauftickets in Schönbrunn' || typeof d.description!=='string'
    || createHash('sha256').update(d.description).digest('hex')!=='445366de415798073a2feead8a9289f6861aae1826d251ebe046e1727f187e5c'
    || d.expirySource!=='deal.structured' || d.validUntil!=='2027-01-06' || d.validFrom || d.validOn
    || ![d.validUntil,'2027-01-06T23:59:59.999Z'].includes(d.expires)
    || d.isBusinessAdvertisement || d.communitySingleApproval || d.metaGraphCaption || d.rejectedAt || d.hidden
    || d.validity?.status==='expired' || d.validity?.status==='invalid'
    || d.manualDecision==='rejected' || d.pipelineLifecycle?.stage==='manually-rejected') return false;
  // Keep the original receipt verifiable after expiry. Only a fresh preview
  // can replace the old gift card, and only during the Vienna offer window.
  if (d.pendingDealImage && (d.pendingDealImage.key!==skatingSymbol.key || d.pendingDealImage.selectionVersion!==8)) return false;
  if (lock && (lock.status!=='locked' || lock.assetKey!==skatingSymbol.key || lock.selectionVersion!==8)) return false;
  if (!lock && (d.publishedAt || d.pipelineLifecycle?.publishedAt || d.pipelineLifecycle?.stage==='published')) return false;
  const at=lock ? Date.parse(lock.approvedAt) : Date.now();
  return at>=Date.parse('2026-11-06T00:00:00+01:00') && at<Date.parse('2027-01-07T00:00:00+01:00');
}

// Exact source-bound illustrations, not authority to publish or extend a campaign.
export function decemberCampaignPhoto(deal) {
  if (!deal || deal.submissionId || deal.isBusiness || deal.pipelineLifecycle?.manualDecision==='rejected') return null;
  if (stayCampaign(deal)) return {type:'reviewed-campaign',key:hotelSymbol.key};
  if (skatingCampaign(deal)) return {type:'reviewed-campaign',key:skatingSymbol.key};
  if (deal.category!=='essen') return null;
  const row=Object.hasOwn(social,deal.id) ? social[deal.id] : null;
  if (row && deal.brand===row.brand && deal.title===row.title
    && deal.url===`https://www.instagram.com/p/${row.slug}/` && deal.metaGraphVerified===true
    && deal.validFrom===row.start && deal.validUntil===row.end
    && createHash('sha256').update(deal.metaGraphCaption || '').digest('hex')===row.caption)
    return {type:'reviewed-campaign',key:row.key};
  const coupon=Object.hasOwn(coupons,deal.id) ? coupons[deal.id] : null;
  if (coupon && deal.title===coupon.title && deal.brand==='NORDSEE' && deal.source==='NORDSEE'
    && deal.originSource==='power-official-food' && deal.url==='https://www.nordsee.com/at/coupons'
    && deal.validUntil==='2027-01-05' && deal.evidence?.contentHash===coupon.hash
    && deal.evidence?.media?.cardSha256===coupon.card)
    return {type:'reviewed-campaign',key:coupon.key};
  return null;
}

export function decemberCampaignNote(key) {
  if (key==='gym-equipment') return 'Symbolbild für ein Probetraining. Es zeigt beispielhafte Fitnessgeräte.';
  if (key===skatingSymbol.key) return 'Symbolbild zum Eislaufen. Der abgebildete Platz ist ein Beispiel.';
  if (key===hotelSymbol.key) return 'Symbolbild für den Hotelaufenthalt. Die Aufnahme zeigt eine neutrale Rezeption.';
  if (key==='salmon-maki') return 'Symbolbild: Beispiel aus der À-la-carte-Speisekarte. Das Angebot ist nicht auf dieses Gericht beschränkt.';
  if (DECEMBER_CAMPAIGN_PHOTOS.some(row=>row.key===key))
    return 'Produktbezogenes Symbolbild. Maßgeblich sind Angebotstext und Originalquelle.';
  return '';
}

// These photographs illustrate the *bundle* or the ordering service. No food,
// price, brand or model is visible. Never convert a named item into a bundle.
export const OFFER_SCOPE_ASSETS = [
  {key:'gym-equipment',subject:'Fitnessstudio mit Geräten und Hanteln'},
  {key:'shoe-selection',subject:'Schuhkartons mit Einkaufstasche'},
  {key:'delivery-selection',subject:'Auswahl geschlossener Lieferboxen'},
  {key:'delivery-bowls',subject:'Geschlossene Lieferboxen mit runden Schalen'},
  {key:'delivery-parcels',subject:'Geschlossene Lieferkartons auf einer Holztheke'},
  {key:'delivery-cartons',subject:'Verschlossene Essenskartons mit Serviette'},
  ...DECEMBER_CAMPAIGN_PHOTOS, hotelSymbol, skatingSymbol,
];
const shipmentKeys=['delivery-selection','delivery-bowls','delivery-parcels','delivery-cartons'];
const clean = v => typeof v==='string' ? v.normalize('NFC').replace(/\s+/gu,' ').trim() : '';
const foodSite = /^https:\/\/(?:www\.lieferando\.at\/(?:speisekarte|en\/menu)|wolt\.com\/(?:de-at|de|en)\/aut\/vienna\/restaurant)\/([a-z0-9]+(?:-[a-z0-9]+)*)$/;
const slug = v => clean(v).normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/ß/g,'ss').replace(/[^a-z0-9]+/g,'');
const brandSlug = v => slug(clean(v).toLowerCase().replace(/ä/g,'ae').replace(/ö/g,'oe').replace(/ü/g,'ue'));
const pct = /^(?:[1-9]\d?) % (?:Rabatt )?auf (die Bestellung|ausgewählte (?:Produkte|Gerichte|Artikel))(?=$|[;,])/i;
const price = '(?:0|[1-9]\\d{0,3})(?:,\\d{2})? €';
const orderTerms = new RegExp('^(?:, maximal '+price+')?(?:, ab (?:einem Bestellwert von |einem Mindestbestellwert von )?'+price+')?$','i');
const prices = /^; mehrere Super-Deal-Gerichte sind z\. B\. mit (\d{1,4}),(\d\d) € statt (\d{1,4}),(\d\d) € ausgewiesen$/i;
const mixed = /^; Super Deals zeigen (\d{1,2}) % für alle bzw\. (\d{1,2}) % mit Lieferando\+; gratis Produkt ab [1-9]\d{0,3}(?:,\d{2})? € Mindestbestellwert bei ausgewählten Bestellungen$/i;
const amount = (euros,cents)=>Number(euros)*100+Number(cents);
function verifiedTerms(rest,rate,order) {
  if (order) return orderTerms.test(rest);
  if (!rest || /^; im Super-Deals-Bereich sind rabattierte Artikel ab \d{1,4},\d\d € ausgewiesen$/i.test(rest)) return true;
  const pair=prices.exec(rest);
  if (pair) return amount(pair[1],pair[2])>0 && amount(pair[1],pair[2])*100===amount(pair[3],pair[4])*(100-rate);
  const conditions=mixed.exec(rest);
  return Boolean(conditions && rate===Number(conditions[1]) && Number(conditions[2])>rate);
}
function shoes(d,title,text) {
  const match=title.match(/^Deichmann: bis zu ([1-9]\d?) %$/i);
  if (!match || d.brand!=='Deichmann' || d.category!=='shopping' || d.originSource!=='member-benefits-scraper'
    || d.source!=='Wien Mitte The Mall' || !/^https:\/\/wienmitte-themall\.at\/angebot\/[a-z0-9-]+\/$/.test(d.url)
    || d.evidence?.type!=='official-centre-offer' || d.evidence.sourceUrl!==d.url
    || !/^[a-f0-9]{64}$/.test(d.evidence.contentHash) || !Number.isFinite(Date.parse(d.evidence.checkedAt))
    || !/Deichmann in WIEN MITTE The Mall/i.test(text) || !/^(?:Wien Mitte The Mall, Wien|Wien · Standort folgt)$/i.test(d.distance)
    || !new RegExp('Auswahl mit bis zu -?'+match[1]+' ?% reduziert','i').test(text)
    || (text.match(/\d+\s*%/g)||[]).length!==1
    || /\b(?:nur auf|ausgenommen|keine? (?!Verantwortung)|statt |nicht auf|Zubehör|Accessoires|Taschen|Gutscheine?|online.only|abgelaufen)\b/i.test(text)) return null;
  return {type:'assortment',key:'shoe-selection'};
}
export function offerPhotoScope(d) {
  if (d?.id === 'community:dcb6ac0e-eaed-4ae0-a955-f6df7c079938'
    && d.url === 'https://www.fightness.at/probetraining/' && d.brand === 'FIGHTNESS'
    && d.type === 'gratis' && d.category === 'fitness' && d.title === 'Einmal gratis trainieren ohne Voranmeldung'
    && typeof d.description === 'string'
    && createHash('sha256').update(d.description).digest('hex') === '300acdb51ab49f50897d92a2d6d2cd691cf8f53973091686b1146f0714cb6f7d')
    return {type:'reviewed-campaign', key:'gym-equipment'};
  const campaign=decemberCampaignPhoto(d);
  if (campaign) return campaign;
  if (!d?.id || !d.url || !d.brand || d.submissionId || d.isBusiness || d.communitySingleApproval
    || d.originSource==='community-submission' || d.source==='community-submission' || d.metaGraphCaption
    || d.pipelineLifecycle?.manualDecision==='rejected') return null;
  const title=clean(d.title), text=clean(d.description).replace(/^Details werden ergänzt\. /u,'');
  if (d.category==='shopping') return shoes(d,title,text);
  const site=foodSite.exec(d.url);
  if (d.category!=='essen' || !site || !/^Firecrawl Gastro #\d+$/.test(d.originSource||d.source)
    || !/^((?:fc4g|g2)-[a-z0-9]+)$/.test(d.id) || slug(d.brand).length<3
    || ![slug(d.brand),brandSlug(d.brand)].some(s=>slug(site[1]).startsWith(s)) || !/(?:^|\s)Wien\b/i.test(clean(d.distance))
    || /\b(?:bei|nahe) Wien\b/i.test(d.distance)) return null;
  const prefix=pct.exec(title);
  if (!prefix) return null;
  const order=prefix[1].toLowerCase()==='die bestellung';
  const base=text.endsWith(' – '+clean(d.distance)) ? text.slice(0,-(' – '+clean(d.distance)).length) : text;
  // A shorter minimum-spend clause must reproduce the exact amount, cap,
  // percentage and order scope. Check the full original terms as well.
  const source=base.replace(/% Rabatt auf /i,'% auf ');
  const headline=title.replace(/% Rabatt auf /i,'% auf ');
  const compactOrder=order && source.replace(', ab einem Bestellwert von ', ', ab ')===headline
    && verifiedTerms(source.slice(prefix[0].length),parseInt(title,10),true);
  if ((!compactOrder && source!==headline)
    || !verifiedTerms(title.slice(prefix[0].length),parseInt(title,10),order)) return null;
  if (order) return {type:'order',key:'delivery'};
  // Stable choice among equivalent sealed containers. This list is frozen
  // for selection v8 so future catalog growth cannot change a reviewed card.
  const variant=createHash('sha256').update(d.url).digest()[8]%shipmentKeys.length;
  return {type:'assortment',key:shipmentKeys[variant]};
}

export function previewScopeNote(row) {
  if (row?.selectionVersion===10 && row.productProof)
    return 'Produktvorschau · '+row.productProof.product+' aus dem geprüften Aktionsmenü. Die Darstellung ist ein Symbolbild.';
  if (row?.selectionVersion!==8) return '';
  const campaignNote=decemberCampaignNote(row.key);
  if (campaignNote) return campaignNote;
  if (row.key==='delivery') return 'Symbolbild für den Bestellrabatt. Es zeigt keine einzelnen Aktionsprodukte.';
  return row.key==='shoe-selection' ? 'Symbolbild für die Sortimentsaktion. Es ist kein bestimmtes Schuhmodell zugesagt.'
    : 'Symbolbild für eine Auswahl im Liefermenü. Es ist kein bestimmtes Gericht zugesagt.';
}
