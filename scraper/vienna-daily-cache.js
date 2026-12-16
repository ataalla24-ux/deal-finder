import { createHash } from 'node:crypto';
import { load } from 'cheerio';
import { merchantCoverageWebsite, merchantCoverageProfile, sameResearchProof } from './vienna-merchant-discovery.js';
import { merchantPageObservation } from './merchant-offer-discovery.js';

// Only the daily worker's static negatives are eligible. Bump when extraction,
// identity, URL or admission rules change. A receipt is a consistency check,
// not authority to fetch, publish or skip robots / moderation.
const parserVersion = 2;
const day = 86400000;
const sha = value => createHash('sha256').update(value,'utf8').digest('hex');
const digest = value => sha(JSON.stringify(value,(_,v) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return v;
  return Object.fromEntries(Object.keys(v).sort().map(key=>[key,v[key]]));
}));
const cleanUrl = url => Boolean(url && merchantCoverageWebsite(url) === url);
const fresh = (at, now, days) => typeof at === 'string' && Number.isFinite(Date.parse(at))
  && new Date(at).toISOString() === at && Date.parse(at) <= +now && +now-Date.parse(at) < days*day;
const empty = array => Array.isArray(array) && !array.length;
const list = (array,n,valid) => Array.isArray(array) && array.length<=n && array.every(valid);

function context(task,supplement,now) {
  if (!task || task.linkPath || task.lookup || task.asPdf || !cleanUrl(task.url) || !(now instanceof Date) || !Number.isFinite(+now)) return;
  const { checkedAt, dueAt, ...source } = task;
  const home = !task.merchant;
  const merchant = task.merchant || task.homepageMerchant || task.centre;
  if (!merchant?.name || !cleanUrl(merchant.website) || new URL(task.url).origin !== new URL(merchant.website).origin
    || (home && task.url !== merchant.website) || (task.centre && task.centre.website !== merchant.website)
    || (merchant.observedAt && !fresh(merchant.observedAt,now,45))) return;
  if (!task.centre && !task.curated && (!cleanUrl(merchant.sourceUrl) || !fresh(merchant.observedAt,now,45))) return;
  // The Akakiko campaign switches cards by Vienna weekday. Never carry an
  // empty slot forward into a different weekday or happy-hour window.
  if (task.url==='https://akakiko.at/angebot' || ['happy-hour','lunch'].includes(task.benefitKind)
    || /(?:happy[-_ ]?hour|mittag|lunch)/i.test(decodeURIComponent(new URL(task.url).pathname))) return;
  if ((merchant.researchSource && !supplement) || (supplement && (!supplement.researchSource
    || digest(merchant)!==digest(supplement) || !fresh(supplement.observedAt,now,45)))) return;
  return { url:task.url, home, centre:task.centre?.kind, supplement,
    key:digest([parserVersion,source,supplement||null]) };
}

function validLinks(row,ctx,now) {
  const links=row.coverageLinkEvidence;
  if (row.socialLinks || row.policyVersion!==2 || links?.basis!=='same-merchant-host-response' || links.pageUrl!==ctx.url
    || !fresh(links.observedAt,now,45) || links.observedAt>row.lastSuccessfulAt) return false;
  const handle = s => typeof s==='string' && /^[a-z0-9._]{1,30}$/.test(s)
    && !!merchantCoverageProfile('https://www.instagram.com/'+s+'/','instagram');
  const offer = s => cleanUrl(s) && new URL(s).origin===new URL(ctx.url).origin;
  if (!list(row.handles,15,handle) || !list(row.offerUrls,10,offer)
    || JSON.stringify(row.handles)!==JSON.stringify(links.handles)
    || JSON.stringify(row.offerUrls)!==JSON.stringify(links.offerUrls)) return false;
  return links.socialLinks && !Array.isArray(links.socialLinks) && typeof links.socialLinks==='object'
    && Object.entries(links.socialLinks).every(([platform,urls])=>['instagram','facebook','tiktok'].includes(platform)
      && list(urls,10,value=>typeof value==='string' && merchantCoverageProfile(value,platform)===value));
}

function negative(row,ctx,now) {
  if (row?.status!=='ok' || !fresh(row.checkedAt,now,7) || row.lastSuccessfulAt!==row.checkedAt
    || row.retryAt || row.reason || row.failureKind || row.blocked || (row.httpStatus && row.httpStatus!==200)
    || !empty(ctx.home ? row.homepageDeals : row.deals)
    || ['deals','homepageDeals','retailDeals','retailReview'].some(k=>Object.hasOwn(row,k) && !empty(row[k]))
    || (Object.hasOwn(row,'retailHints') && row.retailHints!==0) || row.centrePage!==ctx.centre
    || (ctx.centre==='retail' && !(empty(row.retailDeals) && empty(row.retailReview) && row.retailHints===0))) return false;
  if (ctx.home ? !validLinks(row,ctx,now) : row.coverageLinkEvidence || row.socialLinks || row.handles || row.offerUrls) return false;
  if (ctx.supplement ? !sameResearchProof(ctx.supplement,row) : row.researchReference || row.researchLabel || row.researchWebsite) return false;
  return row.offerHash===merchantPageObservation(row).offerHash;
}

const tag = value => typeof value==='string' && /^(?:W\/)?"[\x21\x23-\x7e]{1,240}"$/.test(value);
const modified = (value,now) => typeof value==='string' && value.length===29 && Date.parse(value)<=+now
  && new Date(value).toUTCString()===value;
function validators(headers,url,now) {
  const fields={};
  if (tag(headers.etag)) fields.etag=headers.etag;
  if (modified(headers['last-modified'],now)) fields.lastModified=headers['last-modified'];
  return fields.etag || fields.lastModified ? {...fields,validatorUrl:url} : fields;
}

function cacheable(page,ctx) {
  const h=page?.headers;
  if (page?.url!==ctx.url || !h || h['content-range'] || h.location || h['set-cookie']
    || /(?:private|no-store)/i.test(h['cache-control']||'') || /\*/.test(h.vary||'')
    || /noarchive|nosnippet|nofollow|none/i.test(h['x-robots-tag']||'') || h['retry-after']
    || (h['content-encoding'] && !/^identity$/i.test(h['content-encoding']))) return false;
  if (page.status===304) return (page.body===undefined || page.body==='')
    && (!h['content-type'] || /^text\/html(?:\s*;|$)/i.test(h['content-type']));
  return page.status===200 && /^text\/html(?:\s*;|$)/i.test(h['content-type']||'')
    && typeof page.body==='string' && page.body.isWellFormed() && !/[\0\ufffd]/.test(page.body)
    && Buffer.byteLength(page.body)<=2500000
    && (h['content-length']===undefined || String(Buffer.byteLength(page.body))===String(h['content-length']));
}

// Negative today does not mean negative tomorrow. Treat even partial temporal
// or promotional terms as needing full extraction, also when hidden by markup.
const blocked = /access (?:denied|restricted|blocked)|zugriff (?:verweigert|gesperrt)|captcha|cf-chl-|challenge-platform|just a moment|verify (?:that )?you are human|checking your browser|attention required|too many requests|temporarily unavailable|service unavailable|request blocked|not found|seite (?:wurde )?nicht gefunden|forbidden|unauthorized|robot check|enable javascript|under construction|domain (?:is )?for sale|(?:error|fehler|http)\s*[45]\d\d|wartungsarbeiten|maintenance mode|rate limit|robot verification|bad gateway/i;
const benefit = /aktion|angebot|deal|rabatt|ersparnis|sparen|gutschein|gewinnspiel|gratis|kostenlos|geschenkt|statt\b|preis|billiger|g[üu]e?nstiger|prozent|discount|special|coupon|bonus|promotion|offer|voucher|happy[ -]*hour|vappy[ -]*hour|free\b|sale\b|lunch|mittag|kaffeejause|bäckerjause|verkostung|kostprobe|cashback|€|\beur(?:o)?\b|\d\s*(?:%|\+\s*\d|(?:f[üu]e?r|for)\s*\d)/i;
const calendar = /heute|morgen|gestern|heuer|aktuell|demnächst|ab sofort|jetzt|today|tomorrow|yesterday|gültig|gueltig|valid (?:from|until)|täglich|taeglich|jeden|jeweils|woche|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag|week|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d\s*(?:uhr|[.:/-]\s*\d)|\b(?:mo|di|mi|do|fr|sa|so)\.?\s*(?:-|bis)\s*(?:mo|di|mi|do|fr|sa|so)\b/i;
const namedDate = /(?:\d\.?\s*(?:jan|jän|feb|mär|mae|mar|apr|mai|may|jun|jul|aug|sep|okt|oct|nov|dez|dec)|\b(?:jan|jän|feb|mär|mae|mar|apr|mai|may|jun|jul|aug|sep|okt|oct|nov|dez|dec)\w*\.?\s+\d)/i;
function staticHtml(body) {
  if (blocked.test(body)) return false;
  const $=load(body);
  if ($('time,[datetime],[data-date],[data-start],[data-end],meta[http-equiv="refresh" i]').length) return false;
  $('style,script:not([type*="json" i])').remove();
  const raw=$.root().text();
  const attributes=$('[alt],[title],[aria-label],meta[name=description i],meta[property="og:title"],meta[property="og:description"]').toArray().map(el=>
    [el.attribs.alt,el.attribs.title,el.attribs['aria-label'],el.attribs.content].join(' ')).join(' ');
  const text=(raw+' '+attributes).normalize('NFKC').replace(/[\u00ad\p{Cf}]/gu,'').replace(/[‐–—−]/g,'-').replace(/\s+/g,' ');
  return /\p{L}{3}/u.test($('body').text()) && !blocked.test(text) && !benefit.test(text) && !calendar.test(text) && !namedDate.test(text);
}

function strip(row) {
  const { dailyCache, validatorUrl, etag, lastModified, ...clean } = row;
  return clean;
}
function seal(row,ctx,at,html) {
  const receipt={version:parserVersion,at,html};
  return {...row,dailyCache:{...receipt,binding:digest([ctx.key,row,receipt])}};
}
function admitted(row,ctx,now) {
  const stamp=row?.dailyCache;
  if (!stamp || stamp.version!==parserVersion || !fresh(stamp.at,now,7) || stamp.at>row.checkedAt
    || !/^[a-f0-9]{64}$/.test(stamp.html) || !negative(row,ctx,now)) return false;
  const {dailyCache,...saved}=row;
  return seal(saved,ctx,stamp.at,stamp.html).dailyCache.binding===stamp.binding;
}

export function dailyCache({task,supplement,previous,now}) {
  let ctx, usable=false;
  try {
    ctx=context(task,supplement,now);
    usable=Boolean(ctx && admitted(previous,ctx,now));
  } catch { /* A malformed cache entry cannot authorize a conditional request. */ }
  const headers={};
  if (usable && previous.validatorUrl===ctx.url) {
    if (tag(previous.etag)) headers['if-none-match']=previous.etag;
    else if (modified(previous.lastModified,now)) headers['if-modified-since']=previous.lastModified;
  }
  return {
    validators:{...headers},
    reuse(page) {
      try {
        if (!usable || !cacheable(page,ctx) || !admitted(previous,ctx,now)) return null;
        const stamp=previous.dailyCache;
        if (page.status===304) {
          if (!Object.keys(headers).length || (page.headers.etag && page.headers.etag!==previous.etag)
            || (page.headers['last-modified'] && page.headers['last-modified']!==previous.lastModified)) return null;
        } else if (sha(page.body)!==stamp.html) return null;
        const row=structuredClone(previous);
        delete row.dailyCache;
        row.checkedAt=row.lastSuccessfulAt=now.toISOString();
        if (page.status===200) {
          // A real, byte-identical response renews link observation. A 304
          // only renews access and cannot extend the full parse deadline.
          if (ctx.home) row.coverageLinkEvidence.observedAt=row.checkedAt;
          delete row.validatorUrl;
          delete row.etag;
          delete row.lastModified;
          Object.assign(row,validators(page.headers,ctx.url,now));
        }
        Object.assign(row,merchantPageObservation(row,previous));
        return seal(row,ctx,stamp.at,stamp.html);
      } catch { return null; }
    },
    record(page,row) {
      const clean=strip(row);
      try {
        if (ctx && page?.status===200 && cacheable(page,ctx) && clean.checkedAt===now.toISOString()
          && (!ctx.home || clean.coverageLinkEvidence?.observedAt===clean.checkedAt)
          && negative(clean,ctx,now) && staticHtml(page.body)) {
          Object.assign(clean,validators(page.headers,ctx.url,now));
          return seal(clean,ctx,clean.checkedAt,sha(page.body));
        }
      } catch { /* Uncacheable data must not prevent ordinary extraction. */ }
      return clean;
    },
  };
}
