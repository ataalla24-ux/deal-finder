// Review-only Slack delivery for the encrypted TikTok outbox. No integration
// with approval, publication, public candidate files or media previews.
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { canonicalSocialPostKey, semanticCrossPlatformOfferKey } from './deal-evidence-utils.js';
import { validCatalogue } from './tiktok-official-clips.js';
import { moderationReasonForDeal } from './deal-moderation-utils.js';
import { automaticSlackOfferAssessment } from './deal-discovery-policy.js';

const day = 86400000;
const viennaDay = new Intl.DateTimeFormat('sv-SE', {
  timeZone:'Europe/Vienna', year:'numeric', month:'2-digit', day:'2-digit',
});
const video = /^https:\/\/www\.tiktok\.com\/@[\w.-]{2,40}\/video\/[1-9]\d{15,21}$/;
const ad = /^https:\/\/library\.tiktok\.com\/ads\/detail\/\?ad_id=[1-9]\d{0,21}$/;
const timestamp = value => typeof value === 'string' && /^\d{10}\.\d{6}$/.test(value);
const isoDay = value => typeof value === 'string' && /^20\d\d-\d\d-\d\d$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value;
const instant = value => typeof value === 'string' && /^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value.replace(/(\d\d:\d\d:\d\d)Z$/, '$1.000Z');
const hash = text => createHash('sha256').update(text).digest('hex');
const postKey = url => canonicalSocialPostKey(url) || (typeof url === 'string' ? url.replace('/detail/?','/detail?') : '');
const keyList = d => [d.id && 'id:'+d.id, postKey(d.url), semanticCrossPlatformOfferKey(d)].filter(Boolean);
const visible = value => typeof value === 'string' && Boolean(value.trim());
const clean = value => value.normalize('NFKC').replace(/[\p{Cf}\p{Cc}]/gu,' ').replace(/\s+/g,' ').trim();
const unsafe = text => /(?:https?:|www\.|:\/\/|[<>@]|(?:^|\s)\w[\w.-]*\.[a-z]{2,}(?:\/|\b)|(?:token|signature|secret)=|deal-id\s*:|freefinder wien)/i.test(text);

function validNow(deal, now) {
  const {sourcePublishedAt, validUntil, validFrom, expires} = deal;
  const today = viennaDay.format(now);
  if (!instant(sourcePublishedAt) || Date.parse(sourcePublishedAt) > +now || +now-Date.parse(sourcePublishedAt) >= 7*day
      || !isoDay(validUntil) || validUntil < today || (validFrom && (!isoDay(validFrom) || validFrom > today))) return false;
  return expires === validUntil || (instant(expires) && Date.parse(expires) > +now && viennaDay.format(new Date(expires)) === validUntil);
}

function cardFor(deal, now, moderation) {
  const assessment = automaticSlackOfferAssessment(deal);
  if (assessment.status === 'exclude' || assessment.status === 'hold') return;
  const {url, id, collectionMode, title, mediaEvidence} = deal;
  const catalogue=validCatalogue(deal);
  const merchant = deal.merchantName || deal.merchant || deal.brand;
  const location = deal.location || deal.distance || deal.city;
  if (collectionMode !== 'official-api' || !visible(id) || !(catalogue || (visible(url) && (video.test(url) || ad.test(url))))
      || !validNow(deal,now) || ![title,merchant,location].every(visible)
      || !/\b(wien|vienna|1(?:0[1-9]|1\d|2[0-3])0)\b/i.test(location) || moderationReasonForDeal(deal,moderation)
      || ((catalogue || ad.test(url)) && mediaEvidence?.ocr !== true && mediaEvidence?.speech !== true)) return;
  const fields = [title,merchant,location].map(clean);
  if (fields.some(value=>!value || value.length > 300 || unsafe(value))) return;
  const evidence = [mediaEvidence?.ocr === true && 'Videobild', mediaEvidence?.speech === true && 'Ton'].filter(Boolean).join(' und ') || 'Beitragstext';
  const date = deal.validUntil.split('-').reverse().join('.');
  const time = instant(deal.expires) ? ', '+new Date(deal.expires).toLocaleTimeString('de-AT',{timeZone:'Europe/Vienna',hour:'2-digit',minute:'2-digit'})+' Uhr' : '';
  const destination=catalogue ? 'https://library.tiktok.com/' : url;
  const digest = hash('freefinder-tiktok-review-v1:'+(catalogue ? id : postKey(url)));
  const marker = 'TT2-'+digest.slice(0,24);
  const client_msg_id = [digest.slice(0,8),digest.slice(8,12),'5'+digest.slice(13,16),'a'+digest.slice(17,20),digest.slice(20,32)].join('-');
  // Untrusted content appears only in plain text. The one linked string is a
  // validated original or the library landing page with exact lookup fields.
  // Never forward a signed URL, caption or transcript.
  const text = 'TikTok 2 · Wiener Angebot prüfen · '+marker+'\n'+destination;
  const blocks = [
    { type:'header', text:{type:'plain_text',text:'TikTok 2 · Wiener Angebot prüfen'} },
    { type:'section', text:{type:'plain_text',text:fields.join('\n')+'\nGültig bis '+date+time+'\nQuelle: '+evidence} },
    ...(assessment.question ? [{type:'section',text:{type:'plain_text',text:assessment.question}}] : []),
    ...(catalogue ? [{type:'section',text:{type:'plain_text',text:'Andere kommerzielle Inhalte · Creator '+deal.library.creator+
      ' · '+deal.sourcePublishedAt.slice(0,10)+' · ID '+deal.library.contentId}}] : []),
    { type:'context', elements:[{type:'mrkdwn',text:'<'+destination+'|'+(catalogue?'In TikToks Bibliothek suchen':'Original öffnen')+'> · Nur zur Prüfung · '+marker}] },
  ];
  return {marker, payload:{client_msg_id,text,blocks,unfurl_links:false,unfurl_media:false,link_names:false}};
}

function retryHold(raw, now) {
  if (raw == null) return new Date(+now+60000).toISOString();
  const text = String(raw).trim();
  const date = Date.parse(text);
  const at = /^\d+$/.test(text) ? +now+Number(text)*1000 :
    Number.isFinite(date) && new Date(date).toUTCString() === text ? date : NaN;
  if (!Number.isSafeInteger(at) || at > 8640000000000000) return 'review';
  return new Date(Math.max(+now+60000,at)).toISOString();
}

function checkHistory(messages, bot, deal, card) {
  const key = postKey(deal.url);
  let duplicate = false;
  for (const msg of messages) {
    const marker = msg.text.includes(card.marker) || msg.client_msg_id === card.payload.client_msg_id;
    const links = msg.text.match(/https:\/\/(?:(?:www\.|m\.)?tiktok\.com\/@[\w.-]{2,40}\/video\/[1-9]\d{15,21}|library\.tiktok\.com\/ads\/detail\/?\?ad_id=[1-9]\d{0,21})(?!\d)/g) || [];
    if (!marker) {
      if (links.some(link=>postKey(link)===key)) duplicate = true;
      continue;
    }
    const matches=validCatalogue(deal) ? /https:\/\/library\.tiktok\.com\/(?:[>\s]|$)/.test(msg.text) : links.includes(deal.url);
    if (!matches || (msg.user !== bot.user_id && msg.bot_id !== bot.bot_id)
        || (msg.user && msg.user !== bot.user_id) || (msg.bot_id && msg.bot_id !== bot.bot_id)) return 'uncertain';
    return msg.ts;
  }
  return duplicate ? 'duplicate' : '';
}

// Receipts stay on the encrypted deal. If a runner dies before its final
// write, recover the bot's matching message from a complete, bounded history.
// Never infer absence from an incomplete read, or replay an ambiguous POST.
export async function deliverTikTokSlack({
  deals, knownDeals = [], seenPostKeys = [], moderation = {}, token, channel, hold = null,
  now, clock = () => now || new Date(), wait = sleep, fetchImpl = fetch, probe = false,
}) {
  if (![deals,knownDeals,seenPostKeys].every(Array.isArray) || deals.length > 120 || !moderation || typeof moderation !== 'object'
      || Array.isArray(moderation) || !Number.isFinite(+clock())) throw Error('invalid-slack-input');
  const rows = deals.map(deal=>({...deal}));
  const known = new Set(seenPostKeys.map(postKey));
  for (const deal of [...knownDeals,...rows.filter(d=>d.slackReview?.state==='sent')]) {
    for (const key of keyList(deal)) known.add(key);
  }
  const counts = {status:'idle', sent:0, recovered:0, suppressed:0, deferred:0, reads:0, attempts:0, writeScope:'unknown'};
  const pending = [];
  for (const deal of rows) {
    const keys = keyList(deal);
    const card = cardFor(deal,clock(),moderation);
    if (!card || keys.some(k=>known.has(k))) { counts.suppressed++; continue; }
    for (const key of keys) known.add(key);
    pending.push({deal,card});
  }
  const finish = status => {
    counts.status = status;
    counts.deferred = rows.length-counts.suppressed-counts.sent-counts.recovered;
    return {deals:rows, hold, counts};
  };
  if (hold != null && (!instant(hold) || Date.parse(hold)>+clock())) {
    if (!instant(hold)) hold='review';
    return finish('paused');
  }
  hold = null;
  if (!pending.length && !probe) return finish('idle');
  if (typeof channel!=='string' || !/^[CG][A-Z0-9]{8,19}$/.test(channel)
      || !visible(token) || /[\s\x00-\x1f]/.test(token)) return finish('not-configured');

  // Never send provider diagnostics or untrusted message content to stdout.
  let failure='unavailable', rejected=false;
  async function slack(method, query = {}, body) {
    const target = new URL('https://slack.com/api/'+method);
    target.search = new URLSearchParams(query);
    if (body) counts.attempts++;
    else counts.reads++;
    const response = await fetchImpl(target, {
      method:body ? 'POST':'GET', redirect:'manual', credentials:'omit', signal:AbortSignal.timeout(12000),
      headers:{ Authorization:'Bearer '+token,...(body && {'Content-Type':'application/json; charset=utf-8'}) },
      ...(body && {body:JSON.stringify(body)}),
    });
    const retry = response.headers.get('retry-after');
    if (retry !== null || response.status===429) {
      rejected = response.status===429;
      hold=retryHold(retry,clock());
      failure='paused';
      throw Error();
    }
    if (!response.ok || response.status!==200 || response.redirected || (response.url && response.url!==target.href)) throw Error();
    const data = await response.json();
    if (data?.error === 'ratelimited') {
      rejected = data.ok===false;
      hold=retryHold(data.retry_after,clock());
      failure='paused';
      throw Error();
    }
    if (data?.ok!==true) {
      if (data?.error==='missing_scope') failure='missing-scope';
      throw Error();
    }
    if (method==='auth.test') {
      const scopes = response.headers.get('x-oauth-scopes');
      if (scopes) counts.writeScope = scopes.split(',').map(s=>s.trim()).includes('chat:write') ? 'present':'missing';
      data.canReadChannel = /(?:^|,)\s*(?:channels|groups):read\s*(?:,|$)/.test(scopes||'');
    }
    return data;
  }

  try {
    const bot = await slack('auth.test');
    if (!visible(bot.user_id) || !visible(bot.bot_id)) return finish('identity-unverified');
    if (counts.writeScope==='missing') return finish('missing-scope');
    if (bot.canReadChannel) {
      const {channel:info} = await slack('conversations.info',{channel});
      if (info?.id!==channel || info.is_ext_shared!==false || info.is_archived || info.is_im || info.is_mpim)
        return finish('channel-unverified');
    }

    const messages = [];
    const oldest = pending.length ? Math.min(...pending.map(item=>Date.parse(item.deal.sourcePublishedAt))) : +clock()-day;
    const query = {channel, limit:pending.length?'100':'1', oldest:String(Math.floor(oldest/1000)-1)};
    const cursors = new Set();
    for (let page=0;page<6;page++) {
      if (page) await wait(1100);
      const data = await slack('conversations.history',query);
      if (!Array.isArray(data.messages) || data.messages.length>100 || data.messages.some(msg=>!timestamp(msg?.ts) || typeof msg.text!=='string'))
        return finish('history-incomplete');
      if (!pending.length) return finish('ready');
      messages.push(...data.messages);
      const cursor = data.response_metadata?.next_cursor ?? '';
      if (cursor==='' && data.has_more===false) break;
      if (!visible(cursor) || cursors.has(cursor) || page===5) return finish('history-incomplete');
      cursors.add(cursor);
      query.cursor=cursor;
    }

    for (const {deal,card} of pending) {
      const proof = checkHistory(messages,bot,deal,card);
      if (timestamp(proof)) {
        deal.slackReview={state:'sent',ts:proof};
        counts.recovered++;
      } else if (proof==='duplicate') {
        counts.suppressed++;
      } else if (proof || deal.slackReview) {
        deal.slackReview={state:'uncertain'};
      } else if (counts.attempts<6) {
        if (counts.attempts) await wait(1100);
        if (!validNow(deal,clock())) { counts.suppressed++; continue; }
        deal.slackReview={state:'uncertain'};
        let data;
        try {
          data = await slack('chat.postMessage',{}, {channel,...card.payload});
        } catch {
          // A definite rate rejection may be retried after the hold. A lost
          // response or a nonstandard 2xx with Retry-After needs a receipt.
          if (rejected) delete deal.slackReview;
          return finish(failure==='unavailable' ? 'uncertain' : failure);
        }
        if (data.channel!==channel || !timestamp(data.ts)) return finish('uncertain');
        deal.slackReview={state:'sent',ts:data.ts};
        counts.sent++;
      }
    }
    return finish(counts.sent+counts.recovered+counts.suppressed===rows.length?'completed':'partial');
  } catch {
    return finish(failure);
  }
}
