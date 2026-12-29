// A source URL can be a whole menu. Only specific, independently reviewable
// offers can split it. Never return an earlier submission to a public caller.
export function communitySourceKey(value) {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) {
      if (/^(?:utm_.*|fbclid|gclid|igsh|igshid)$/i.test(key)) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    return url.href;
  } catch { return ''; }
}

function words(value) {
  return String(value || '').normalize('NFKC').toLowerCase().replace(/ß/gu,'ss')
    .replace(/https?:\/\/\S+|[#@][\p{L}\d_.]+/gu, ' ')
    .replace(/\b(?:1\s*[+&]\s*1|2\s*(?:für|fuer|for)\s*1(?![.,]\d|\s*(?:€|eur))|buy one get one)\b/gu,' bogo ')
    .replace(/\b(?:kostenlos|kostenfrei|geschenkt|free)\b/gu,'gratis')
    .replace(/€|\beuro?\b/gu,' euro ').replace(/%/gu,' prozent ')
    .replace(/(\d)[.,](\d)/gu,'$1x$2')
    .replace(/[^\p{L}\d]+/gu,' ').trim();
}

function period(value) {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})(?:T.*)?$|^(\d\d?)\.(\d\d?)\.(\d{4})$/);
  if (!match) return '';
  const [,y,m,d,day,month,year] = match;
  const date = y ? [y,m,d] : [year,month.padStart(2,'0'),day.padStart(2,'0')];
  const iso = date.join('-');
  return Number.isFinite(Date.parse(iso)) && new Date(iso).toISOString().startsWith(iso) ? iso : '';
}

export function communityOfferIdentity(row) {
  const title = words(row.title).replace(/\b(?:aktion|tipp|jetzt|neu|deal|angebot|nur|heute|super|schnell|sichern)\b/gu,' ')
    .replace(/\s+/g,' ').trim();
  const address = words(row.distance);
  if (!words(row.brand) || !address || !/\p{L}{3}/u.test(title)
      || !/[a-zäöüß]{3}/u.test(title.replace(/\b(?:bogo|gratis|rabatt|prozent|euro|statt|coupon|gutschein|instagram|facebook|tiktok|geteilt)\b/gu,''))
      || !/\b(?:bogo|gratis|rabatt|prozent|euro|statt|coupon|gutschein|aufs haus|freier eintritt)\b/u.test(title+' '+words(row.description))) return null;
  const detail = words(row.description);
  const conditions = detail.match(/\b(?:nur (?:vor ort|bei abholung|bei lieferung)|(?:ab|mindestbestellwert|mindesteinkauf|mindestumsatz) \d+(?:x\d+)?(?: euro)?|(?:couponcode|aktionscode|gutscheincode|code) [a-z0-9]{3,24}|neukunden|mitglieder|mit app|ohne app|bogo|gratis|\d+(?:x\d+)? prozent)\b/gu) || [];
  return {
    title,
    branch: /^(?:wien|vienna|österreich|bitte prüfen|wien standort folgt)$/u.test(address) ? '' : address,
    end: period(row.expires),
    conditions: [...new Set(conditions)].sort().join('|'),
  };
}

export function sameCommunityOffer(incoming, saved) {
  // A second bare share is still a retry. A complete coupon may follow a bare
  // link, but arbitrary edits to the description, logo or submitter never split it.
  if (!incoming) return true;
  if (!saved || incoming.title !== saved.title) return false;
  return !['branch','end','conditions'].some(k => incoming[k] && saved[k] && incoming[k] !== saved[k]);
}
