import {createHash} from 'node:crypto';
import {DECEMBER_CAMPAIGN_PHOTOS,decemberCampaignNote,decemberCampaignPhoto} from './reviewed-december-campaign-photos.js';

// These photographs illustrate the *bundle* or the ordering service. No food,
// price, brand or model is visible. Never convert a named item into a bundle.
export const OFFER_SCOPE_ASSETS = [
  {key:'shoe-selection',subject:'Schuhkartons mit Einkaufstasche'},
  {key:'delivery-selection',subject:'Auswahl geschlossener Lieferboxen'},
  {key:'delivery-bowls',subject:'Geschlossene Lieferboxen mit runden Schalen'},
  {key:'delivery-parcels',subject:'Geschlossene Lieferkartons auf einer Holztheke'},
  {key:'delivery-cartons',subject:'Verschlossene Essenskartons mit Serviette'},
  ...DECEMBER_CAMPAIGN_PHOTOS,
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
  if (base.replace(/% Rabatt auf /i,'% auf ')!==title.replace(/% Rabatt auf /i,'% auf ')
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
