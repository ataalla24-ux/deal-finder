// Scheduling only. Neither OCR from the preview nor the sampling decision
// proves a benefit, location, validity, or a full video review.
import {createHash} from 'node:crypto';
import {assessMediaText} from './instagram-media-triage.js';
import {storedItem} from './instagram-media-backlog.js';
import {isSocialRepost} from './social-food-signals.js';

const day=86400000;
const handle=value=>String(value || '').trim().replace(/^@/,'').toLowerCase();
const normalize=value=>String(value || '').normalize('NFKC').toLowerCase().replace(/\s+/gu,' ').trim();
const opening=/(?:ab\s*(?:heute|sofort|morgen)\s*(?:geöffnet|offen)|(?:jetzt|neu|erstmals)\s*(?:geöffnet|offen)|sperren\s*(?:wieder\s*)?auf|er[öo]ffn|eroeffn|öffnen.{0,30}(?:bald|neu|tür|filiale|standort)|neue[rsn]?\s*(?:filiale|standort|lokal|laden|shop|restaurant)|neu\s+in\s+wien|grand\s*opening|soft\s*opening|re-?opening|opening|open(?:ing)?\s+soon|new\s*(?:branch|location|store)|açılış|acilis|açıyoruz|otvorenje|otvaranje|inaugurazion|ouverture|inauguraci[oó]n|открыти|відкрит|افتتاح|开业|開幕)/iu;
const additional=/(?:\d\s*plus\s*\d|\d\s*[.,][-–]|(?:kaffee|döner|kebab|kebap|burger|shawarma|pizza)\s*\d|nurheute|zweifüreinen|\b(?:sale|off|statt|nur am|nur bis|beim kauf|bei abholung|zum mitnehmen für|solange der vorrat|jede[rn]? zweite|codewort|rabattcode|umsonst|reduziert|nachlass|prozent|upgrade|angebot|einlösen|bogo|on the house|half price|buy one|bedava)\b|\d\s*(?:eur\b|euro|[+x×:]\s*\d)|\d{1,2}\s*(?:shawarma|k[eé]ba[bp]|döner|pizza|burger|kaffee)|(?:shawarma|k[eé]ba[bp]|döner|pizza|burger|kaffee)\s*(?:=|für|nur|um)\s*\d|\b(?:eins|zwei)\s*(?:plus|für)\s*eins|gr[a4]t[i1l]s|aufs?\s*haus|verschenk|einlad[eu]|wir laden|freikaffee|freigetränk|flashsale|kazan|مجانا|مجاني|خصم|عرض|عروض|تخفيض)/iu;

// Historical success may only increase scrutiny, never merchant trust.
export function priorityReelAccounts(accounts,performance,now) {
  const names=new Set();
  for (const a of accounts || []) {
    const name=handle(a.username);
    if (!name) continue;
    const history=performance?.[name];
    const accepted=Date.parse(history?.lastNewAcceptedAt);
    const creator=['creator','discovery','blogger'].includes(a.accountType);
    if ([a.manualApprovedDeals,a.scoutManualApprovedDeals,a.scoutApprovedDeals].some(n=>n>0)
      || (creator && (a.approvedDeals>0 || (history?.newAccepted>0 && accepted<=+now && accepted>=+now-30*day)))
      || (a.openingSourceAt && Math.abs(+now-Date.parse(a.openingSourceAt))<=7*day)
      || (a.nextOpeningAt && Math.abs(+now-Date.parse(a.nextOpeningAt))<=7*day)) names.add(name);
  }
  return names;
}

export function standaloneReel(item) {
  if (!/^\d+$/.test(item?.id || '') || !['VIDEO','REELS'].includes(item.media_type)
      || item.children || isSocialRepost(item) || (item.media_product_type && item.media_product_type!=='REELS')) return false;
  if (item.thumbnail_url && !storedItem(item).thumbnail_url) return false;
  try {
    const url=new URL(item.permalink);
    return url.protocol==='https:' && !url.username && !url.password
      && /(^|\.)instagram\.com$/i.test(url.hostname) && /^\/reels?\/[\w-]+\/?$/.test(url.pathname);
  } catch {return false;}
}

// Consistent across retries, source contexts, midnight and renewed signatures.
export function sampleReel(id) {
  return createHash('sha256').update('ig-reel-control-v1:'+id).digest().readUInt32BE(0) < 0x100000000/10;
}

export function reelRoute(entry,ocrText,accounts,now) {
  const item=entry.item;
  const author=handle(item.username), account=handle(entry.context?.account?.username);
  if (accounts?.has(author) || accounts?.has(account) || (author && account && author!==account)) return 'priority';
  const caption=normalize(item.caption), preview=normalize(ocrText);
  const text=caption+' '+preview;
  const compact=text.replace(/[\s._\u200b-\u200d-]/gu,'');
  const signal=assessMediaText(entry,{ocrText:preview},now);
  if (['possible-offer','offer-hint'].includes(signal) || opening.test(text) || opening.test(compact)
      || additional.test(text) || additional.test(compact)
      || caption.length>=3000 || preview.length>=3000) return 'signals';
  // If neither source provides meaningful text, keep the full review.
  if (!/[\p{L}]{3}/u.test(text)) return 'priority';
  return sampleReel(item.id) ? 'sampled' : 'filtered';
}

export function cleanPreview(p) {
  return p?.imageCount===1 && p.videoFrameCount===0 && p.assetCount===1 && p.availableAssetCount===1
    && typeof p.ocrText==='string' && Array.isArray(p.errors) && p.errors.length===0
    && Array.isArray(p.warnings) && p.warnings.length===0 && !p.truncatedText && !p.partialOriginal
    && !p.mediaRetryAt && !p.retryableFailure && !p.aiError && !p.aiPending && !p.aiFailure
    && !p.awaitingVerification && !p.segments && !p.panels && !p.runtimeDeferred;
}

// A saved video-less preview is usable solely for the local routing decision.
// A negative model response alone cannot establish that the video was read.
export function savedReelRoute(entry,p,{now,accounts,config,contentKey,contextKey}) {
  if (!cleanPreview(p) || p.contentKey!==contentKey || p.contextKey!==contextKey) return null;
  const at=Date.parse(p.ocrAnalyzedAt || p.analyzedAt);
  if (!(at>0 && at<=Date.parse(p.analyzedAt) && Date.parse(p.analyzedAt)<=+now)) return null;
  if (p.reelFiltered===true) {
    if (at<+now-day || p.reelScreenVersion!==1 || p.ai || p.reviewGap || p.localDecision || typeof p.previewText!=='string') return null;
    return reelRoute(entry,p.previewText,accounts,now);
  }
  if (entry.item.media_url || !entry.item.thumbnail_url || p.reviewGap!=='missing-original'
      || p.ai?.isDeal!==false || !(p.ai.confidence>=config.mediaLlmMinConfidence && p.ai.confidence<=1)
      || !['generic-content','giveaway','job','property','free-shipping-only','personal-compensation'].includes(p.ai.exclusion)
      || p.ai.offerText?.trim() || p.visionImageCount!==1) return null;
  const route=reelRoute(entry,p.ocrText,accounts,now);
  // A legacy empty OCR string is not proof of a successful tool run.
  // Refresh only the preview and keep the provider's original age gates.
  if (at<+now-day || !p.ocrText.trim()) return route==='filtered' ? 'renew' : null;
  return route;
}

export function previewDecision(p) {
  // Intentionally omit model outputs, approval evidence, and original coverage.
  // Keep the text in the private checkpoint only, outside normal deal OCR.
  return {reelFiltered:true,reelScreenVersion:1,previewText:p.previewText ?? p.ocrText,
    analyzedAt:p.analyzedAt,ocrAnalyzedAt:p.ocrAnalyzedAt||p.analyzedAt,
    contentKey:p.contentKey,contextKey:p.contextKey,ocrText:'',assetCount:1,
    availableAssetCount:1,imageCount:1,videoFrameCount:0,visionImageCount:0,errors:[],warnings:[]};
}
