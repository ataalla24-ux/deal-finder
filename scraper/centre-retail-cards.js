import { createHash } from 'node:crypto';
import { load } from 'cheerio';
import { discoveryRejection } from './deal-discovery-policy.js';
import {
  getEditorialRoundupPromotionReason, getInfrastructureOnlyPromotionReason,
  getLeadGenerationOnlyPromotionReason, getMembershipOnlyPromotionReason,
  getNonGuaranteedPromotionReason, getNonOfferContentReason,
} from './promotion-quality-utils.js';

const filters = [getEditorialRoundupPromotionReason, getInfrastructureOnlyPromotionReason,
  getLeadGenerationOnlyPromotionReason, getMembershipOnlyPromotionReason,
  getNonGuaranteedPromotionReason, getNonOfferContentReason];
const cards = 'article,.offer,.offer-card,.promotion,.promotion-card,.deal-card,.aktion,.product-card';
const hidden = 'template,script,style,noscript,svg,dialog,details:not([open]),[hidden],[inert],[aria-hidden=true i],.hidden,.d-none,.sr-only,.visually-hidden,'
  + '.expired,.inactive,.sold-out,.disabled,[aria-disabled=true i],[data-status=expired i],[data-status=inactive i],[data-status=sold-out i]';
const invisible = /(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)|opacity\s*:\s*0(?:\s|;|!|$)|font-size\s*:\s*0(?:px|em|rem|;|$))/i;
const excluded = /club|mitglied|member|kund(?:en)?karte|treue|bonus|loyalty|registrier|newsletter|online|webshop|versand|coupon|gutschein|gewinn|verlos|raffle|ausgenomm|ausgeschlossen|ausverkauft|abgelaufen|vergriffen|beendet|ausnahme|\b(?:app|nur mit|except|nicht|kein\w*|außer|ohne|bis zu|solange|ab einem)\b|[*†‡¹²³…]/i;
const product = /\b(?:[a-zäöüß-]*(?:schuhe?|stiefel|jacken?|mäntel|hosen?|shirts?|pullover|kleider|socken|taschen?|rucksäcke|sneakers?|brillen?|uhren|schmuck|ringe|ketten|bücher|büchern|spielzeug|parfums?|düfte|cremes?|shampoos?|nagellacke?|kopfhörer|fernseher|smartphones?|notebooks?|tablets?|lautsprecher|kameras?|möbel|lampen?)|lego[ -]sets?)$/iu;
const heading = /^[-–−]?\s*[1-9]\d?\s*%\s+(?:Rabatt\s+)?auf\s+([\p{L}\d][\p{L}\d -]{2,75})$/iu;
const local = /^(?:nur |auch )?(?:gültig |erhältlich |einlösbar )?(?:in (?:der |unserer )?filiale |im (?:store|shop) )?im (?:westfield )?donau[ -]?zentrum(?:,? (?:1220 )?wien)?[.!]?$/i;
const date = String.raw`\d{1,2}\.\d{1,2}\.20\d\d`;
const period = new RegExp(String.raw`\b(?:gültig\s+)?(?:(?:vom |von )?(${date})\s*(?:bis|[–—-])\s*|(bis|am)\s+)(${date})(?![\d.]+\d)`, 'ig');
const calendar = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna' });
const clean = s => s.normalize('NFC').replace(/\s+/gu, ' ').trim();

function pinned(url, website, offerUrl) {
  try {
    if (!website || !url || (url !== website && url !== offerUrl)) return false;
    const site = new URL(website), page = new URL(url);
    return page.origin === site.origin && page.href === url && site.href === website
      && [site,page].every(u => u.protocol === 'https:' && !u.port && !u.username && !u.password
        && !/[?#]/.test(u.href) && !/(^|\.)(westfield|instagram)\.com$/.test(u.hostname));
  } catch { return false; }
}

function iso(raw) {
  const [day, month, year] = raw.split('.').map(Number);
  const actual = new Date(Date.UTC(year, month - 1, day));
  return actual.getUTCDate() === day && actual.getUTCMonth() === month - 1
    ? actual.toISOString().slice(0, 10) : '';
}

// Accept only an entire, self-contained local clause plus one explicit validity window.
// Never read a store locator, navigation, sibling card or metadata for missing terms.
function inspectTerms(body, today) {
  const hits = [...body.matchAll(period)];
  if (hits.length !== 1) return {};
  const [matched, start, unit, end] = hits[0];
  const validUntil = iso(end);
  const validFrom = start ? iso(start) : unit?.toLowerCase() === 'am' ? validUntil : '';
  if (!validUntil || (start && !validFrom) || validUntil < today || validFrom > today) return null;
  const before = body.slice(0, hits[0].index).trim().replace(/[:.,!]$/, '');
  const after = body.slice(hits[0].index + matched.length).trim().replace(/^[.,!]\s*/, '');
  if ((before && after) || !local.test(before || after)) return {};
  return { validUntil, ...(validFrom ? { validFrom } : {}) };
}

export function extractCentreRetailCards(html, {url, name, centres, website, offerUrl} = {}, now = new Date(), review = []) {
  const deals = [];
  let hints = 0;
  if (!pinned(url, website, offerUrl) || !Array.isArray(centres) || !centres.length
      || typeof name !== 'string' || !name.trim() || typeof html !== 'string'
      || !(now instanceof Date) || !Number.isFinite(+now)) return {deals, hints};
  const today = calendar.format(now), checkedAt = now.toISOString();
  const $ = load(html), seen = new Set();
  // parse5 represents template contents as a separate document fragment.
  // Its descendants do not see the template through closest().
  $('template').remove();
  for (const el of $(cards).toArray()) {
    const card = $(el);
    if (card.parents(cards).length || card.find(cards).length || card.closest(hidden).length || card.find(hidden).length
        || card.parents().addBack().add(card.find('[style]')).toArray().some(n => invisible.test($(n).attr('style') || ''))) continue;
    const titles = card.find('h1,h2,h3,h4,h5,h6,.offer-title,.product-title');
    if (titles.length !== 1) continue;
    const action = clean(titles.text());
    const item = heading.exec(action)?.[1];
    if (!item || !product.test(item) || /\b(?:und|oder|plus|mit|ab|für|nur|bei|gratis|zusätzlich|statt)\b/i.test(item)) continue;
    const copy = card.clone();
    copy.find('br,p,li,div,h1,h2,h3,h4,h5,h6,time,.offer-title,.product-title').before(' ').after(' ');
    const text = clean(copy.text());
    if (!text.startsWith(action + ' ') && text !== action) continue;
    if (seen.has(text) || text.length > 420 || text.lastIndexOf('%') !== action.indexOf('%') || excluded.test(text) || filters.some(fn => fn(text))) continue;
    seen.add(text);
    const dates = inspectTerms(text.slice(action.length).trim(), today);
    if (!dates || discoveryRejection({title:action, description:text, brand:name, url})) continue;
    if (!dates.validUntil || !centres.includes('donauzentrum')) {
      // Keep actionable leads in the internal report only. No promotion text
      // from another card or centre directory may supply missing evidence.
      hints++;
      if (review.length < 5) review.push({ title: action, sourceUrl: url, checkedAt,
        scope: /\bSCS\b|Shopping City S[üu]d|V[öo]sendorf/i.test(text) ? 'scs-mentioned' : 'unconfirmed' });
      continue;
    }

    const contentHash = createHash('sha256').update(JSON.stringify([url,name,text])).digest('hex');
    const deal = {
      id: 'centre-retail-' + contentHash.slice(0, 20), brand:name, title:name + ': ' + action,
      description:text, category:'shopping', type:'rabatt', url, source:'Offizielle Händler-Website',
      originSource:'centre-retail-website', ...dates, expires:dates.validUntil,
      city:'Wien', distance:'Donau Zentrum, Wien', votes:0, hot:false, isNew:true,
      priority:2, qualityScore:65, needsReview:true, reviewRequired:true,
      discoveredAt:checkedAt, lastCheckedAt:checkedAt,
      evidence:{source:'official-merchant-page', sourceUrl:url, checkedAt, contentHash,
        textSample:text, extractionMethod:'centre-retail-card', locationScope:'offer-text', locationEvidenceUrl:url},
    };
    if (!discoveryRejection(deal)) deals.push(deal);
  }
  return {deals, hints};
}
