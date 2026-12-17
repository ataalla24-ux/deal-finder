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
