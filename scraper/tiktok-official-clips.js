// Only select media URLs explicitly returned by the library. APIs that
// supply a player or share page alone remain on the public caption path.
import {createHash} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {fetchTikTokMedia,isTikTokMediaUrl} from './tiktok-official-media-fetch.js';
import {assessOfferEvidence,originalOfferPeriod} from './tiktok-official-offer.js';
import {canonicalSocialPostKey,semanticCrossPlatformOfferKey} from './deal-evidence-utils.js';
import {moderationReasonForDeal} from './deal-moderation-utils.js';

const day=86400000;
const maxClips=6;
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

export function clipSource({kind,hit,item},now,diagnostics={}) {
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
  if(excluded.test([merchant,item.creator?.username,hit.url].join(' ').replace(/[._ -]/g,'')))return tally('excluded');
  // Do not turn a library content identifier into a made-up public video.
  // An unrelated share URL alongside a CDN video is not a match either.
  const link=hit.url && canonical.test(hit.url) && hit.url.endsWith('/'+direct.id) ? hit.url : '';
  const url=ad?'https://library.tiktok.com/ads/detail/?ad_id='+id:link;
  const handle=item.creator?.username;
  const library=!ad && !url && typeof handle==='string' && /^[a-zA-Z0-9._-]{2,40}$/.test(handle) &&
    !handle.endsWith('.') && !handle.includes('..') ? {creator:handle,contentId:id} : null;
  tally(url?'permalink':library?'catalogue':'noReference');
  return {kind,key:hash(kind+':'+id),url,at,merchant,media:direct.url,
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
export function selectClips(clips,checks,known,moderation,attempts={}) {
  const unique=new Set(), candidates={ads:[],commercial:[]};
  for (const clip of clips) {
    if(!clip||checks[clip.key]||unique.has(clip.key)||(clip.url && known.has(clip.url))||known.has('tt-media-'+clip.key)||
      (clip.url && moderationReasonForDeal({url:clip.url,brand:clip.merchant},moderation)))continue;
    unique.add(clip.key);
    candidates[clip.kind].push(clip);
  }
  // A large, truncated or temporarily inaccessible video must not occupy
  // a slot ahead of every untried clip in each consecutive collection.
  const prioritize=(a,b)=>(attempts[a.key]||0)-(attempts[b.key]||0) || Number(/wien|vienna/i.test(b.merchant))-Number(/wien|vienna/i.test(a.merchant))
    ||Number(Boolean(b.url || b.library))-Number(Boolean(a.url || a.library)) || b.at-a.at;
  const ads=candidates.ads.sort(prioritize), other=candidates.commercial.sort(prioritize);
  // Finish the final five unseen local ad results together when possible.
  // Never give a repeated failed transfer priority over an unseen creator.
  const untried=ads.filter(clip=>!attempts[clip.key]).length;
  const n=untried===5 ? 5 : 4;
  return [...ads.slice(0,n),...other.slice(0,maxClips-n),...ads.slice(n),...other.slice(maxClips-n)]
    .sort((a,b)=>Number(!!attempts[a.key])-Number(!!attempts[b.key])).slice(0,maxClips);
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
  const add=kind=>{stats.outcomes[kind]=(stats.outcomes[kind]||0)+1;};
  const deals=[],until=clock()+270000;
  let hold=null;
  for(const source of clips.slice(0,maxClips)) {
    if(clock()>=until){stats.status='partial';break;}
    if(stats.attempted)await wait(1500);
    stats.attempted++;
    if (Object.keys(attempts).length<500) attempts[source.key]=+now;
    const response=await fetchMedia(source.media);
    if(response.holdUntil){
      hold=response.holdUntil;
      stats.status='paused';
      add(response.status);
      checkpoint({stats,hold,checks,attempts});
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
    } else stats.complete++;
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
