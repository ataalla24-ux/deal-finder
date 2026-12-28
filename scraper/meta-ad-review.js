import { hasFreshActiveAdEvidence } from './meta-ad-library-coverage.js';

// A new ad ID must not re-submit a complete, location-specific original
// already delivered as a Reel. No fuzzy matches, short titles or old campaigns.
function copy(value) {
  const text=typeof value==='string'?value.normalize('NFC').replace(/\s+/gu,' ').trim()
    .replace(/\s+(?:www\.)?(?:instagram|facebook)\.com\/?$/iu,''):'';
  return text.length>=120 && text.length<4000
    && /\d+[a-z]?,?\s+1(?:0[1-9]|1\d|2[0-3])0\s+(?:Wien|Vienna)\b/iu.test(text) ? text : '';
}

function comparison(d) {
  const body=copy(d.description), page=d.evidence?.pageId;
  if(!body || !/^\d+$/.test(page||'') || (body.match(/%/g)||[]).length!==1)return null;
  const rate=body.match(/\b([1-9]\d?)\s*%\s*(?:off|rabatt|auf)\b/iu);
  if(!rate)return null;
  return {key:JSON.stringify([page,d.brand,body.replace(rate[0],'<rate>'),d.validFrom||'',
    d.expirySource==='short-review-ttl'?'':d.validUntil||'']),rate:rate[1]};
}

// Holds are recomputed from fresh evidence, never persisted as human decisions.
export function screenFoodAds(deals,prior,now) {
  const counts={alreadyDelivered:0,inconsistentRate:0,giftCardWithoutBenefit:0};
  const sourceCopies=new Map(),rates=new Map(),ads=new Set();
  for(const d of prior){
    if(!d?.slackTs || !d.id || d.originSource==='Meta Ad Library API')continue;
    const date=Date.parse(d.sourcePublishedAt||d.pubDate);
    const liveThrough=Date.parse(d.validUntil||'');
    if(!(date<=+now&&(date>=+now-14*86400000 || (d.approvedAt&&liveThrough>=+now))))continue;
    for(const text of [d.metaGraphCaption,d.caption,d.description]){
      const key=copy(text);
      if(!key)continue;
      if(!sourceCopies.has(key))sourceCopies.set(key,[]);
      sourceCopies.get(key).push(date);
    }
  }
  for(const d of deals){
    if(d?.originSource!=='Meta Ad Library API'||d.evidence?.foodBenefitRequired!==true
      ||d.submissionId||d.isBusinessAdvertisement||d.slackTs||!hasFreshActiveAdEvidence(d,now))continue;
    ads.add(d);
    const item=comparison(d);
    if(!item)continue;
    if(!rates.has(item.key))rates.set(item.key,new Set());
    rates.get(item.key).add(item.rate);
  }
  return {counts,deals:deals.filter(d=>{
    if(!ads.has(d))return true;
    const item=comparison(d);
    if(item&&rates.get(item.key)?.size>1){counts.inconsistentRate++;return false;}
    if(sourceCopies.get(copy(d.description))?.some(date=>Math.abs(date-Date.parse(d.pubDate))<=7*86400000)){
      counts.alreadyDelivered++;return false;
    }
    const text=String(d.description||'');
    if(/gutschein|gift card/iu.test(text)&&!/gratis|kostenlos|free\b|rabatt|\d\s*%|preisvorteil|statt\s*\d|1\s*\+\s*1|bonus|geschenkt/iu.test(text)){
      counts.giftCardWithoutBenefit++;return false;
    }
    return true;
  })};
}

// Draft only when the text gives the inclusion, paid ticket and weekend hours
// together. Retain the full original and do not infer a redemption end date.
export function ticketDrinkTitle(text) {
  const match=String(text||'').trim().match(
    /^(?:[^€%@\n]{0,180}[.?!]\s*)?[^€%@\n]{0,108}\bund Kaffee oder Tee im Dome gibt['’]s gratis dazu\. Winterticket ([1-9]\d?) €, Sa und So von 10 bis 17 Uhr\. 📍 [\p{L} .-]+ \d+, 1(?:0[1-9]|1\d|2[0-3])0 Wien Winterticket: Unlimited Minigolf um \1 € Kaffee oder Tee im Dome inklusive (?:www\.)?[a-z\d.-]+$/iu);
  if (!match || /\b(?:kein\w*|nur|nicht|ausgenommen|mindest\w*|abgelaufen|beendet|verlosung|gewinnspiel)\b/iu.test(text))return '';
  return 'Kaffee oder Tee gratis zum '+match[1]+'-€-Winterticket (Sa/So)';
}

// Use the advertised stay, not the incidental restaurant credit, for routing.
// The food-only intake, redemption evidence and expiry checks still apply.
export function hotelStayAd(text) {
  return /\b\d{1,2}\s*%\s*(?:off (?:Vienna |hotel )?stays|auf (?:den |deinen |Ihren )?(?:Hotelaufenthalt\w*|Übernachtung\w*))\b/iu.test(text)
    && /\b(?:buchen|Direktbuchung|Übernachtung\w*|book direct|hotels?)\b/iu.test(text);
}

// The two previously delivered cards predate the routing fix. Match every
// creative fragment, the exact page and booking deadline. Addresses verified
// at https://www.miirohotels.com/{spittelberg,palaisrudolf}/offers/your-year-well-spent
// No revised price, extra benefit amount, date or replacement approval.
const stays = new Map([
  ['1179146878096387',['184022755643','Hotel Spittelberg','Spittelberg','Kirchberggasse 6, 1070 Wien']],
  ['1211412704780665',['86675789039','Palais Rudolf','Palais Rudolf','Rudolfsplatz 11, 1010 Wien']],
]);
export function reviewedStay(d,now) {
  const match=stays.get(d.evidence?.metaAdId);
  if (!match || !hasFreshActiveAdEvidence(d,now)) return null;
  const [page,brand,name,address]=match;
  if (d.evidence.pageId!==page || d.brand!==brand || d.category!=='essen' || d.type!=='rabatt'
      || d.source!=='Meta Anzeige' || d.url!=='https://www.facebook.com/ads/library/?id='+d.evidence.metaAdId
      || d.title!=='20 % auf Ihre Auszeit in Wien im Jahr 2027' || !d.viennaVerified || d.city!=='Wien'
      || d.expirySource!=='deal.caption.offer-window' || d.expires!=='2027-01-31' || d.validUntil!==d.expires
      || d.validOn || d.validFrom || d.address || d.postalCode || d.liveEditedAt || d.liveEditedFields?.length
      || d.slackFormEditTs || d.editedInSlack || d.lastSlackEditTs || d.slackEditedFields?.length || d.slackEditedAt
      || d.pendingDealImage || d.approvedDealImage || d.photoUrl || d.generatedDealImage || d.submissionId
      || d.isBusiness || d.isBusinessAdvertisement || d.forceKeep || d.liveForceKeep || d.publishedAt
      || d.imagePreparationState!=='product-image-missing' || d.pipelineLifecycle?.manualDecision!=='approved'
      || !(now.getTime()<Date.parse('2027-02-01T00:00:00+01:00'))) return null;
  let rest=String(d.description).replace(/\s+/gu,' ').trim();
  for (const fragment of ['Ein Jahr, das sich lohnt. Buchen Sie bis zum 31. Januar und sparen Sie 20 % auf Ihre Auszeit in Wien im Jahr 2027. Bei Direktbuchung erhalten Sie zusätzlich ein Guthaben für unser Restaurant. Ihr zukünftiges Ich wird es Ihnen danken. Jetzt buchen.',
    '20% Off Vienna Stays','Miiro '+name]) {
    if (!rest.startsWith(fragment+' ')) return null;
    do {
      rest=rest.slice(fragment.length+1);
      if (fragment==='20% Off Vienna Stays') rest=rest.replace(/^(?:Your Year Well Spent )+/u,'');
    } while (rest.startsWith(fragment+' '));
  }
  if (rest!=='miirohotels.com') return null;
  return {...d,category:'reisen',logo:'🏨',address,location:address,postalCode:address.match(/\d{4}/u)[0],
    title:'20 % auf Hotelaufenthalte 2027 in Wien',
    description:'Bis 31. Januar 2027 buchen und 20 % auf Hotelaufenthalte in Wien im Jahr 2027 sparen. Bei Direktbuchung gibt es zusätzlich ein Guthaben für das Restaurant.'};
}
