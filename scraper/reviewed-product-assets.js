// Append only, via scripts/extend-product-photo-catalog.mjs. Literal data keeps
// unreviewed download directories and private review receipts off the read path.
const rows = /* reviewed-products-v1 */[];
export const REVIEWED_PRODUCT_ASSETS = Object.freeze(rows.map(row => Object.freeze(row)));

const normalize = text => typeof text === 'string'
  ? text.normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('de-AT') : '';
const products = new Map(rows.map(row => [normalize(row.product), row]));

// Isolate an explicitly named product. Allow only tight price/benefit wrappers.
// A substitution, accessory, exclusion or second dish cannot be discarded as
// harmless context. Source validity and per-card approval remain independent.
function standalone(text) {
  const clean = normalize(text).replace(/[.!]$/, '');
  if (!clean || clean.length > 200) return null;
  const match = clean.match(/^(?:(gratis|kostenlos|1\s*\+\s*1|(?:[1-9]\d?|100) ?% (?:rabatt )?auf) )?([\p{L} -]+?)(?: (gratis|kostenlos|(?:für|um) (?:0|[1-9]\d{0,3})(?:,\d{2})? ?(?:€|eur)))?$/u);
  if (!match) return null;
  const [,prefix = '',product,suffix = ''] = match;
  const benefit = prefix.replace(/\s|rabatt|auf/g,'').replace('kostenlos','gratis');
  const end = suffix.replace(/^(?:für|um) /,'').replace(/\s/g,'').replace('eur','€').replace('kostenlos','gratis');
  if (benefit && end && !(benefit === '1+1' && end === 'gratis')) return null;
  return {product,benefit:benefit || end};
}

const folded = text => normalize(text).normalize('NFD').replace(/\p{Mark}|[\s\p{Pd}]/gu,'').replace(/ß/g,'ss');
const mentions = [...products.keys()].map(folded);

// Even an excluded variant must not fall through to a generic legacy asset.
export function mentionsReviewedProduct(deal) {
  if (!products.size) return false;
  const text = [deal?.title, deal?.description, deal?.metaGraphCaption].map(folded).join('\n');
  return mentions.some(product => text.includes(product));
}

export function reviewedProductKey(deal) {
  if (!products.size) return '';
  const fields = [deal?.title, deal?.description];
  if (deal?.metaGraphCaption) fields.push(deal.metaGraphCaption);
  const parts = fields.map(standalone);
  const row = products.get(parts[0]?.product);
  if (!row || row.category !== deal?.category || parts.some(p => p?.product !== parts[0].product)) return '';
  return new Set(parts.map(p => p.benefit).filter(Boolean)).size <= 1 ? row.key : '';
}
