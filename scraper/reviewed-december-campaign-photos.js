import {createHash} from 'node:crypto';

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

// Exact source-bound illustrations, not authority to publish or extend a campaign.
export function decemberCampaignPhoto(deal) {
  if (!deal || deal.category!=='essen' || deal.submissionId || deal.isBusiness
    || deal.pipelineLifecycle?.manualDecision==='rejected') return null;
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
  if (key==='salmon-maki') return 'Symbolbild: Beispiel aus der À-la-carte-Speisekarte. Das Angebot ist nicht auf dieses Gericht beschränkt.';
  if (DECEMBER_CAMPAIGN_PHOTOS.some(row=>row.key===key))
    return 'Produktbezogenes Symbolbild. Maßgeblich sind Angebotstext und Originalquelle.';
  return '';
}
