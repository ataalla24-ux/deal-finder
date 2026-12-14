// Only select media URLs explicitly returned by the library. APIs that
// supply a player or share page alone remain on the public caption path.
import {createHash} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {fetchTikTokMedia,isTikTokMediaUrl} from './tiktok-official-media-fetch.js';
import {assessOfferEvidence,originalOfferPeriod} from './tiktok-official-offer.js';
import {canonicalSocialPostKey,semanticCrossPlatformOfferKey} from './deal-evidence-utils.js';
import {moderationReasonForDeal} from './deal-moderation-utils.js';

const day=86400000;
export const maxClips=24;
const hash=value=>createHash('sha256').update(value).digest('hex').slice(0,32);
const dated=ms=>Number.isSafeInteger(ms) && ms>0;
const canonical=/^https:\/\/www\.tiktok\.com\/@[\w.-]{2,40}\/video\/[1-9]\d{15,21}$/;
const adLink=/^https:\/\/library\.tiktok\.com\/ads\/detail\/\?ad_id=[1-9]\d{0,21}$/;
const excluded=/vorteilsclub|freefinder/i;
const safeLabel=s=>typeof s==='string' && !/[<>@|\\\p{C}]|www\.|https?:/iu.test(s) && s.trim().length<=100 ? s.trim() : '';

function firstShown(value) {
  const text=String(value);
  const match=/^(20\d\d)(\d\d)(\d\d)$/.exec(text) || /^(20\d\d)-(\d\d)-(\d\d)$/.exec(text);
  if(!match)return;
  const date=match.slice(1).join('-');
  const ms=Date.parse(date+'T00:00:00Z');
  if (Number.isFinite(ms) && new Date(ms).toISOString().slice(0,10)===date) return ms;
}

// These are ranking signals only. Neither labels nor a search term may be
// appended to the OCR/transcript, or satisfy the Vienna offer check.
const labelWords=value=>typeof value==='string' ? value.normalize('NFKC').toLowerCase()
  .replace(/[^\p{L}\d]+/gu,' ').trim() : '';
const otherCity=/wiener\s*(?:neu\s*stadt|wald|sdorf)|vienna\s*(?:virginia|va\b)|baden\s*bei\s*wien|\b(?:graz|salzburg|linz|klagenfurt|villach|innsbruck|schwechat|vösendorf|st p[öo]lten|berlin|hamburg|münchen|munich|zürich|prag|bratislava|virginia|usa|germany|deutschland)\b/iu;
const cityExcluded=/\b(?:ausgenommen|außer|ausser|nicht|except|excluding|not)\b.{0,32}\b(?:wien|vienna)\b|\b(?:wien|vienna) (?:ist |is )?(?:ausgenommen|excluded|nicht dabei)\b/iu;
const outside=value=>otherCity.test(value)||cityExcluded.test(value);
const district=/\b(?:1(?:0[1-9]|1\d|2[0-3])0|innere stadt|leopoldstadt|landstra(?:ße|sse)|wieden|margareten|mariahilf|josefstadt|alsergrund|meidling|hietzing|penzing|rudolfsheim|ottakring|hernals|währing|waehring|döbling|doebling|brigittenau|floridsdorf|donaustadt|liesing)\b|\bin (?:neubau|favoriten)\b/iu;
const cityName=/(?:wien|vienna)(?:\b|\d|food|eats|deal|kaffee|cafe|coffee|gratis|gutschein|rabatt|aktion|angebot|events?|tipps?|guide|restaurant|brunch|pizza|burger|liebe|blog|local|life|city|spots?|tourism|tourist|univ)/iu;
const city=value=>cityName.test(value)||district.test(value);
const offerTopic=/gratis|kostenlos|rabatt|aktion|gutschein|angebot|deals?|eintritt|food|essen|restaurant|burger|cafe|café|kaffee|coffee|brunch|pizza|kebab|bäckerei|bakery|sushi|bubble\s*tea|event|festival|museum/i;

export function clipSource({kind,hit,item,searchTerm},now,diagnostics={},focusHandles=new Set()) {
  const ad=kind==='ads';
  const tally=category=>{diagnostics[category]=(diagnostics[category]||0)+1;};
  const id=hit.id;
  if (!['ads','commercial'].includes(kind) || !/^[a-zA-Z0-9_-]{1,128}$/.test(id) || String(item.id)!==id)
    return tally('invalidIdentity');
  if (ad && !/^[1-9]\d{0,21}$/.test(id))return tally('nonNumericAdId');
  if (ad && String(item.status).toLowerCase()!=='active')return tally(item.status==null?'missingStatus':'inactive');
  const first=ad ? firstShown(item.first_shown_date) : hit.createTime*1000;
  if(!dated(first)||first>+now)return tally('invalidDate');
  const last=ad && item.last_shown_date!=null ? firstShown(item.last_shown_date) : first;
  if(!dated(last)||last>+now||last<first)return tally('invalidLastShown');
  if(+now-last>7*day)return tally('old');
  // An active, recently delivered ad may have started before this week.
  // Never infer its offer period or original upload time from delivery.
  if(ad && +now-first>7*day)tally('olderFirstDelivery');
  const at=last;
  const videos=Array.isArray(item.videos)?item.videos:[item.video];
  const direct=videos.find(v=>isTikTokMediaUrl(v?.url) && (v.status==null||String(v.status).toLowerCase()==='active'));
  if(!direct)return tally(videos.some(v=>v?.url)?'unsupportedMedia':'noVideo');
  const merchant=safeLabel(hit.advertiser);
  const handle=item.creator?.username;
  const creator=typeof handle==='string' && /^[a-zA-Z0-9._-]{2,40}$/.test(handle) &&
    !handle.endsWith('.') && !handle.includes('..') ? handle : '';
  const provider=labelWords(merchant), owner=labelWords(creator), term=labelWords(searchTerm);
  if([hit.advertiser,handle,hit.url].some(v=>excluded.test(labelWords(v).replaceAll(' ',''))))return tally('excluded');
  if(outside(provider)||outside(owner))return tally('outside');
  const priorityBasis=creator && (focusHandles.has(creator.toLowerCase()) || city(owner)) ? 'creator'
    : city(provider) ? 'merchant' : ad && city(term) && !outside(term) ? 'ad-search' : 'austria';
  const relevantTopic=offerTopic.test(provider)||offerTopic.test(owner);
  // Do not turn a library content identifier into a made-up public video.
  // An unrelated share URL alongside a CDN video is not a match either.
  const link=hit.url && canonical.test(hit.url) && hit.url.endsWith('/'+direct.id) ? hit.url : '';
  const url=ad?'https://library.tiktok.com/ads/detail/?ad_id='+id:link;
  const library=!ad && !url && creator ? {creator,contentId:id} : null;
  tally(url?'permalink':library?'catalogue':'noReference');
  return {kind,key:hash(kind+':'+id),url,at,merchant,media:direct.url,priorityBasis,relevantTopic,
    ...(library && {library}),...(ad && {first})};
}

export function clipHistory(previous,now) {
  const prior=previous?.mediaChecks ?? {};
  if(typeof prior!=='object'||Array.isArray(prior)||Object.keys(prior).length>500)throw Error('invalid-media-state');
  const checks={};
  for(const [key,value] of Object.entries(prior)) {
    if(!/^[a-f0-9]{32}$/.test(key)||!dated(value)||value>+now)throw Error('invalid-media-history');
    if(+now-value<7*day)checks[key]=value;
  }
  return checks;
}
function selectionTier(clip) {
  if (['creator','merchant'].includes(clip.priorityBasis)) return 0;
  if (clip.kind==='ads' && clip.priorityBasis==='ad-search') return 1;
  return 2;
}

export function selectClips(clips,checks,known,moderation,attempts={},limit=maxClips) {
  if(!Number.isSafeInteger(limit)||limit<=0)return [];
  limit=Math.min(limit,maxClips);
  const unique=new Set(), candidates=[];
  for(const clip of clips) {
    if(!clip||!['ads','commercial'].includes(clip.kind)||!clip.key||checks[clip.key]||unique.has(clip.key))continue;
    const id='tt-media-'+clip.key, creator=clip.library?.creator;
    if((clip.url && known.has(clip.url)) || known.has(id) ||
      moderationReasonForDeal({id,url:clip.url,brand:clip.merchant,source:'TikTok'},moderation) ||
      (creator && moderationReasonForDeal({url:'https://www.tiktok.com/@'+creator,brand:creator},moderation)))continue;
    unique.add(clip.key);
    candidates.push(clip);
  }
  const prioritize=(a,b)=>(attempts[a.key]||0)-(attempts[b.key]||0)
    ||Number(Boolean(b.url || b.library))-Number(Boolean(a.url || a.library))
    ||Number(!!b.relevantTopic)-Number(!!a.relevantTopic)||b.at-a.at;
  const targeted=candidates.filter(clip=>selectionTier(clip)<2).length;
  // Normally reserve at most three exploratory places. If targeted supply
  // is low, let a half-batch explore AT, still labeled as unconfirmed.
  const genericLimit=Math.max(3,Math.ceil(limit/2)-targeted);
  let generic=0;
  const selected=[];
  for(const retry of [false,true]) {
    for(const tier of [0,1,2]) {
      const room=Math.min(limit-selected.length,tier===2 ? genericLimit-generic : limit);
      if(!room)continue;
      const bucket=candidates.filter(c=>selectionTier(c)===tier && !!attempts[c.key]===retry);
      const ads=bucket.filter(c=>c.kind==='ads').sort(prioritize);
      const creators=bucket.filter(c=>c.kind==='commercial').sort(prioritize);
      // Within an equal priority tier allow both sources a share. A smaller
      // ad batch can finish in full without displacing all creators.
      const n=ads.length<room ? ads.length : Math.ceil(2*room/3);
      const chosen=[...ads.slice(0,n),...creators,...ads.slice(n)].slice(0,room);
      selected.push(...chosen);
      if(tier===2)generic+=chosen.length;
    }
  }
  return selected;
}

const numbers=new Map(Object.entries({zehn:10,fünfzehn:15,zwanzig:20,fünfundzwanzig:25,dreißig:30,
  dreissig:30,vierzig:40,fünfzig:50,sechzig:60,siebzig:70,achtzig:80,neunzig:90,hundert:100}));
function clean(value) {
  if(typeof value!=='string'|| !value.isWellFormed())return '';
  return value.normalize('NFKC').replace(/\p{C}/gu,' ').replace(/\s+/g,' ').trim()
    .replace(/\b(?:eins|1)\s+plus\s+(?:eins|1)\b/gi,'1+1')
    .replace(/\b(?:zwei|2)\s+für\s+(?:eins|1)\b/gi,'2 für 1')
    .replace(/(?<![\p{L}\d.,])([\p{L}]+|\d+)\s+prozent\b/giu,(s,n)=> {
      const amount=numbers.get(n.toLowerCase())||(/^\d{1,3}$/.test(n)&&+n<=100?n:null);
      return amount ? amount+' %' : s;
    });
}
export function validCatalogue(source) {
  const record=source?.library;
  if(!record || source.url!=='' || typeof record.contentId!=='string' || typeof record.creator!=='string' ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(record.contentId) || !/^[a-zA-Z0-9._-]{2,40}$/.test(record.creator) ||
      record.creator.includes('..') || record.creator.endsWith('.') || excluded.test(record.creator.replace(/[._-]/g,'')))return false;
  const key=hash('commercial:'+record.contentId);
  return source.key===key || source.id==='tt-media-'+key;
}
export function assessClip(source,result,now) {
  const ocr=clean(result.ocr),speech=clean(result.speech);
  const caption=[...new Set([ocr,speech].filter(Boolean))].join('\n');
  const seconds=source.at/1000;
  if (!caption || caption.length>1800 || excluded.test(caption.replace(/[._ -]/g,'')))return {status:'unusable'};
  const amounts=new Set([...caption.matchAll(/\b(\d{1,3}(?:[,.]\d+)?)\s*(%|€|euro\b|eur\b)/gi)]
    .map(m=>m[1].replace(',','.')+(m[2]==='%'?'%':'€')));
  if (amounts.size>1 || /\b(?:ungültig|abgelaufen|ausverkauft|abgesagt|vorbei|nicht mehr|gibt es nicht|stimmt nicht|gilt nicht|kein angebot|fake|sold out|cancelled|expired)\b/i.test(caption))
    return {status:'conflict'};
  let assessed=assessOfferEvidence(caption,seconds,now);
  let period=originalOfferPeriod(caption,seconds,now);
  // Two independently complete matching dates are corroboration. Do not
  // turn a conflicting date, caveat or negative city signal into eligibility.
  if (!period && assessed.status==='unconfirmed' && ocr && speech) {
    const a=originalOfferPeriod(ocr,seconds,now), b=originalOfferPeriod(speech,seconds,now);
    if(a && b && JSON.stringify(a)===JSON.stringify(b)){
      period=a;
      assessed={...assessed,status:'eligible',validity:'current'};
    }
  }
  if(assessed.status!=='eligible')return assessed;
  // Ad delivery can begin long after filming. Never anchor relative language
  // to the first display day, or reuse an ad's run dates for offer expiry.
  const ad=source.kind==='ads';
  if(ad && /\b(?:heute|morgen|today|tomorrow)\b/i.test(caption))return {...assessed,status:'unconfirmed'};
  if((!(ad?adLink:canonical).test(source.url) && !validCatalogue(source))||!safeLabel(source.merchant))return {...assessed,status:'unlinked'};
  if(!period)return {...assessed,status:'unconfirmed'};
  const proof=[ocr,speech].find(line=>line && assessOfferEvidence(line,seconds,now).offer);
  if (!proof)return {...assessed,status:'unusable'};
  const section=proof.split(/[!?;]|\.(?:\s+|$)/u).find(line=>
    assessOfferEvidence(line.trim(),seconds,now).offer)?.trim();
  if(!section||section.length>190||/(?:https?:|www\.|[<>@|]|\d{7,})/i.test(section))return {...assessed,status:'unusable'};
  const {url,merchant}=source;
  const deal={id:'tt-media-'+source.key,source:'TikTok',url,brand:merchant,merchantName:merchant,merchant,
    title:section,description:section,location:'Wien',collectionMode:'official-api',
    mediaEvidence:{ocr:!!ocr,speech:!!speech},sourcePublishedAt:new Date(source.at).toISOString(),
    ...(source.library && {library:source.library}),
    sourcePublishedAtSource:ad ? (source.first===source.at?'ad-first-shown-day':'ad-last-shown-day') : 'tiktok-timestamp',
    validFrom:period.validFrom||'',validUntil:period.validUntil,expires:period.expires||period.validUntil,
    expirySource:'tiktok-media',dateConfidence:'review-required'};
  return {...assessed,deal};
}

export async function inspectClips({clips,checks,attempts={},analyze,now,fetchMedia=fetchTikTokMedia,
    wait=sleep,clock=()=>Date.now(),checkpoint=()=>{}}) {
  const stats={status:'completed',selected:clips.length,attempted:0,downloaded:0,analyzed:0,frames:0,ocr:0,speech:0,
    ads:0,commercial:0,benefits:0,vienna:0,qualified:0,complete:0,partial:0,warnings:{},outcomes:{}};
  stats.priority={};
  const countBasis=(clip,event)=>{
    const basis=['creator','merchant','ad-search'].includes(clip.priorityBasis)?clip.priorityBasis:'austria';
    stats.priority[basis]??={selected:0,attempted:0,analyzed:0,complete:0};
    stats.priority[basis][event]++;
  };
  for (const clip of clips.slice(0,maxClips)) countBasis(clip,'selected');
  const add=kind=>{stats.outcomes[kind]=(stats.outcomes[kind]||0)+1;};
  const deals=[],until=clock()+660000;
  let hold=null;
  for(const source of clips.slice(0,maxClips)) {
    if(clock()>=until){stats.status='partial';break;}
    if(stats.attempted)await wait(1500);
    if(clock()>=until){stats.status='partial';break;}
    stats.attempted++;
    countBasis(source,'attempted');
    if (Object.keys(attempts).length<500) attempts[source.key]=+now;
    const response=await fetchMedia(source.media);
    if(response.holdUntil){
      hold=response.holdUntil;
      stats.status='paused';
      add(response.status);
      checkpoint({stats,hold,checks,attempts,deals});
      break;
    }
    if(response.status!=='ok'){
      add(response.status);stats.status='partial';
      if(['timeout','transport-error','http-error','redirect'].includes(response.status))break;
      continue;
    }
    stats.downloaded++;
    let output;
    try{output=await analyze(response.bytes);}
    catch{output={status:'failed'};}
    finally{response.bytes.fill(0);}
    if (!['completed','partial'].includes(output?.status)){add('decoder-failed');stats.status='partial';break;}
    if (output.status==='partial') {
      stats.status='partial';
      stats.partial++;
      // Keep arbitrary text, native diagnostics and provider data out of reports.
      for (const reason of ['speech-failed','ocr-failed','video-decode-failed','duration-truncated','text-overflow']) {
        if(output.warnings?.includes(reason))stats.warnings[reason]=(stats.warnings[reason]||0)+1;
      }
    } else {
      stats.complete++;
      countBasis(source,'complete');
    }
    countBasis(source,'analyzed');
    stats.analyzed++;
    stats[source.kind]++;
    stats.frames+=Number.isSafeInteger(output.frames)?output.frames:0;
    if(output.ocr?.trim())stats.ocr++;
    if(output.speech?.trim())stats.speech++;
    const evaluated=assessClip(source,output,now);
    add(evaluated.status);
    if(evaluated.offer)stats.benefits++;
    if(['city','district','address'].includes(evaluated.location))stats.vienna++;
    if(evaluated.deal && output.status==='completed'){stats.qualified++;deals.push(evaluated.deal);}
    else if(evaluated.deal)stats.incomplete=(stats.incomplete||0)+1;
    if(output.status==='completed' && !evaluated.deal && evaluated.status!=='future' && Object.keys(checks).length<500)checks[source.key]=+now;
    // A long batch can outlive the runner step. Keep completed evidence in
    // the private handoff before marking IDs checked in the public counters.
    checkpoint({stats:{...stats,status:'pending'},hold,checks,attempts,deals});
  }
  return {stats,hold,deals,checks,attempts};
}

export function addClipDeals(reviewed,clips,options) {
  const all=[...options.knownDeals,...reviewed.deals];
  const urls=new Set(all.map(row=>row.url).filter(Boolean));
  const ids=new Set(all.map(row=>row.id));
  const keys=new Set([...options.seenPostKeys,...all.map(row=>canonicalSocialPostKey(row.url))].filter(Boolean));
  const offers=new Set(all.map(row=>semanticCrossPlatformOfferKey(row)).filter(Boolean));
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Vienna'}).format(options.now);
  for(const deal of clips) {
    reviewed.counts.received++;
    if(!deal?.mediaEvidence || (!canonical.test(deal.url) && !adLink.test(deal.url) && !validCatalogue(deal)) ||
       !deal.validUntil || deal.validUntil<today || (deal.validFrom && deal.validFrom>today) ||
       (deal.expires.includes('T') && Date.parse(deal.expires)<=+options.now) ||
       moderationReasonForDeal(deal,options.moderation)){reviewed.counts.rejected++;continue;}
    const offer=semanticCrossPlatformOfferKey(deal),post=canonicalSocialPostKey(deal.url);
    if(ids.has(deal.id)||(deal.url && urls.has(deal.url))||(offer&&offers.has(offer))||(post&&keys.has(post))) {
      reviewed.counts.duplicate++;continue;
    }
    if(reviewed.deals.length>=120){reviewed.counts.capacity++;continue;}
    ids.add(deal.id);if(deal.url)urls.add(deal.url);offers.add(offer);keys.add(post);
    reviewed.added.push(deal);reviewed.deals.push(deal);reviewed.counts.accepted++;
  }
}
