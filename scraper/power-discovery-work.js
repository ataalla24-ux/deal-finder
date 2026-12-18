import {openCollectorState} from './discovery-collector-state.js';
import {discoveryCandidateHash} from './discovery-work-handoff.js';
import {isAllowedFoodUrl} from './power-food-sources.js';
import {extractFoodOffers} from './power-food-extraction.js';

const calendar=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Vienna'});
function persisted(operation) {
  try{return operation();}catch(error){error.code='DISCOVERY_STATE_PERSISTENCE';throw error;}
}
export function replayPowerObservation(row,source,{now=new Date(),extractHtml}={}) {
  const item=row?.item,readAt=Date.parse(item?.readAt);
  if(!item||!Number.isFinite(readAt)||readAt>+now||+now-readAt>=86400000||item.httpStatus!==200)
    return {status:'needs-current-source',deals:[]};
  if(source.cashbackCampaigns&&item.finalUrl!==item.url) return {status:'foreign-redirect',deals:[]};
  if(source.officialFood?!isAllowedFoodUrl(item.finalUrl,source):item.url!==source.url)
    return {status:'foreign-redirect',deals:[]};
  if(item.truncated) return {status:'html-incomplete',deals:[]};
  if(row.reason==='needs-browser'||(source.render===true&&!item.rendered)||(/enable javascript|javascript.{0,20}(?:required|aktivieren)/i.test(item.html)&&item.html.length<30000))
    return {status:'needs-browser',deals:[]};
  if(source.couponMedia) return {status:'media-incomplete',deals:[]};
  const observedAt=new Date(readAt);
  const deals=source.officialFood?extractFoodOffers(item.html,source,{now:observedAt,pageUrl:item.finalUrl}).deals
    :extractHtml(item.html,source,item.finalUrl,observedAt,{processAllCollected:true});
  return {status:'parsed',deals};
}

export function powerDiscoveryWork(options={}) {
  const state=options.state||openCollectorState('power',options);
  const observedPages=new Set();
  function received({url,source,response,replaces}) {
    observedPages.add(url);
    const item={url,sourceName:source.name,finalUrl:response.finalUrl||url,html:response.html,
      readAt:new Date(options.now||Date.now()).toISOString(),httpStatus:Number(response.status)||0,
      rendered:response.browserFallback===true,truncated:response.truncated===true,
      bytes:response.bytes||Buffer.byteLength(response.html)};
    const row=state.receive(url,item,{source:source.name,finalUrl:item.finalUrl,html:item.html,truncated:item.truncated,parserVersion:'complete-2',
      // External coupon assets can change while their landing HTML stays the same.
      ...(source.couponMedia?{assetObservationAt:item.readAt}:{}),
      ...(/\b(?:heute|morgen|today|tomorrow)\b/i.test(item.html)?{interpretationDay:calendar.format(new Date(item.readAt))}:{})});
    if(replaces&&row&&replaces.version!==row.version) state.close(replaces,'rendered-replacement',true);
    persisted(()=>state.checkpoint());return row;
  }
  function processed({observation,status,deals=[]}) {
    if(!observation) return;
    const unique=[...new Map(deals.map(d=>[discoveryCandidateHash(d),d])).values()];
    for(const deal of unique) {
      const {html,...snapshot}=observation.item;
      const child=state.receive(observation.key+'#offer-'+discoveryCandidateHash(deal),{deal,snapshot,parserVersion:'complete-2'},
        {version:'complete-2',dealHash:discoveryCandidateHash(deal)});
      if(child){child.parent={key:observation.key,version:observation.version};state.stage(child,deal);}
    }
    if(status!=='parsed') state.defer(observation,status);
    else state.close(observation,unique.length?'parsed-into-offers':'parsed-no-concrete-offer',Boolean(unique.length));
    persisted(()=>state.checkpoint());
  }
  function recover(sources,now=new Date(),{blockedSources=new Set()}={}) {
    return state.outgoing().flatMap(row=>{
      const snapshot=row.item?.snapshot;
      const source=sources.find(s=>s.name===snapshot?.sourceName);
      const readAt=Date.parse(snapshot?.readAt);
      if(!source||source.cashbackCampaigns||blockedSources.has(source.name)||observedPages.has(snapshot.url)
        ||row.item.parserVersion!=='complete-2'||snapshot.httpStatus!==200||snapshot.truncated
        ||!Number.isFinite(readAt)||readAt>+now||+now-readAt>=86400000
        ||(source.cashbackCampaigns&&snapshot.finalUrl!==snapshot.url)
        ||(source.officialFood?!isAllowedFoodUrl(snapshot.finalUrl,source):snapshot.url!==source.url)) return [];
      const {_discoveryWork,...deal}=row.deal;
      // These are candidates only. Their original clocks and source evidence
      // stay exact; Central must still apply its current normal source gates.
      return [deal];
    });
  }
  return {received,processed,state,unread:()=>state.pending().filter(r=>r.item?.html&&!r.children),
    canReplay:(row,{blockedSources=new Set()}={})=>!observedPages.has(row.item?.url)&&!blockedSources.has(row.item?.sourceName),
    recover,finish:()=>persisted(()=>state.checkpoint())};
}

export function powerRecoveryBlocks(results,now=new Date()) {
  return new Set(results.filter(row=>row.status!=='ok'||['degraded','rate-limited','partial','paused'].includes(row.operationalStatus)
    ||row.pages?.some(page=>page.status!=='ok')
    ||Object.values(row.pageCooldowns||{}).some(pause=>Date.parse(pause.nextRetryAt)>+now)
    ||Date.parse(row.cooldown?.nextRetryAt)>+now).map(row=>row.source));
}
