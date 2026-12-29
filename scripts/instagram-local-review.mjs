// Local, read-only triage. The account directory is a lead, never branch proof.
// No private submission imports, raw post text, API calls or moderation changes.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { editorialSignal, MIN_EDITORIAL_DISCOUNT } from '../scraper/editorial-priority.js';
import { locationConflictReason } from '../scraper/deal-factual-guards.js';
import { hasOriginalViennaExclusion } from '../scraper/vienna-hashtag-evidence.js';

const HOUR = 3600000;
const labels = {
  pair: '1+1', free: 'Gratis-Hinweis', conditional: 'Gratis mit Bedingung', discount: 'Hoher Rabatt'
};
const handle = value => typeof value === 'string' && /^@?[\w.]{1,30}$/u.test(value)
  ? value.toLowerCase().replace(/^@/u, '') : '';

function original(url) {
  // Do not echo tracking parameters or follow redirects. Shortcodes are case sensitive.
  const match = typeof url === 'string' && /^https:\/\/(?:www\.|m\.)?instagram\.com\/(p|reels?|tv)\/([\w-]{5,32})\/?(?:[?#]\S*)?$/u.exec(url);
  return match && { key: 'instagram:' + match[2], url: 'https://www.instagram.com/' + match[1] + '/' + match[2] + '/' };
}

function timestamp(value) {
  if (typeof value !== 'string' || !/^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/u.test(value)) return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0,19) === value.slice(0,19) ? ms : NaN;
}

function locationConflict(value) {
  const prose = value.normalize('NFKC').replace(/https?:\/\/\S+/giu,' ').replace(/\s+/gu,' ');
  if (hasOriginalViennaExclusion(prose) || locationConflictReason({ description:prose })) return true;
  return /\b(?:(?:nicht|außer|ausser|ausgenommen|not|except|excluding)\s+(?:(?:gültig|valid)\s+)?(?:(?:in|für|for)\s+)?(?:Wien|Vienna|Österreich|Austria)|(?:Wien|Vienna|Österreich|Austria)\s+(?:ausgenommen|excluded|nicht dabei))\b/iu.test(prose)
    || /\b(?:at|in)\s+(?:participating\s+)?(?:restaurants?|shops?|stores?|outlets?|locations?)\s+in\s+(?:the\s+)?(?:U\.?S\.?A?|United States|UK|Germany|Canada)\b/iu.test(prose)
    || /\b(?:U\.?S\.?A?\.?|UK|Canadian|British|German)\s+(?:participating\s+)?(?:restaurants?|shops?|stores?|outlets?|locations?|only)\b/iu.test(prose)
    || /\b(?:nur|ausschließlich|ausschliesslich|exklusiv|only)\s+(?:gültig\s+|valid\s+)?(?:(?:in|für|for|at)\s+)?(?:the\s+|der\s+|den\s+)?(?:USA?|U\.S\.|United States|UK|Schweiz|Deutschland|Germany|deutschen?|England|Kanada|Canada|Switzerland|Berlin|Graz)\b/iu.test(prose)
    || /\b(?:Deutschland|Germany|U\.?S\.?A?\.?|United States|UK|Canada|Switzerland)\s+only\b|\b(?:deutschlandweit|schweizweit)\b|\b(?:teilnehmenden?\s+)?(?:deutschen?|schweizer)\s+(?:Filialen|Restaurants|Stores|Standorten)\b/iu.test(prose);
}

function knownPosts(rows) {
  const keys = new Set(), media = new Set();
  for (const row of rows) {
    if (row?.postKey) keys.add(row.postKey);
    const link = original(row?.url);
    if (link) keys.add(link.key);
    for (const id of [row?.metaGraphMediaId,row?.id?.toString().match(/^meta-ig-(\d+)$/u)?.[1],
      row?.dealId?.toString().match(/^meta-ig-(\d+)$/u)?.[1]]) {
      if (typeof id === 'string' && id) media.add(id);
    }
  }
  return post => keys.has(post.postKey) || media.has(post.mediaId);
}

export function buildInstagramLocalReview({ evidence, directory, feedback, pending, live }, now = new Date()) {
  const sets = [evidence?.posts,directory?.accounts,feedback?.events,pending?.deals,live?.deals];
  if (!sets.every(list => Array.isArray(list) && list.every(item => item && typeof item === 'object' && !Array.isArray(item)))
      || !Number.isFinite(now.getTime())) throw new Error('Unvollständige Eingaben für die Instagram-Ortsprüfung.');
  const accounts = new Set(directory.accounts.filter(row => row.accountType === 'merchant')
    .map(row => handle(row.username)).filter(Boolean));
  const known = knownPosts([...feedback.events,...pending.deals,...live.deals]);
  const counts = { posts:evidence.posts.length, missingVienna:0, localMerchant:0, known:0,
    invalid:0, marketConflict:0, olderThanWeek:0, weakOrConflicting:0, review:0 };
  const multiplicity = new Map();
  for (const {postKey} of evidence.posts) multiplicity.set(postKey,(multiplicity.get(postKey) || 0)+1);
  const rows = [];
  for (const post of evidence.posts) {
    if (post.graphAccepted !== false || post.graphRejection !== 'missing-vienna-evidence') continue;
    counts.missingVienna++;
    if (post.sourceAccountType !== 'merchant' || !accounts.has(handle(post.ownerUsername))) continue;
    counts.localMerchant++;
    if (known(post)) { counts.known++; continue; }
    const link = original(post.url), published = timestamp(post.sourcePublishedAt), verified = timestamp(post.verifiedAt);
    if (!link || link.key !== post.postKey || multiplicity.get(post.postKey) !== 1
        || post.isRepost !== false || post.blockingReason || post.sourcePublishedAtSource !== 'instagram-graph-timestamp'
        || !(published <= verified && verified <= +now)) { counts.invalid++; continue; }
    const caption = typeof post.caption === 'string' ? post.caption : '';
    const ocr = typeof post.ocrText === 'string' ? post.ocrText : '';
    if (locationConflict(caption) || locationConflict(ocr)) { counts.marketConflict++; continue; }
    const age = (+now - published) / HOUR;
    if (age > 7*24) { counts.olderThanWeek++; continue; }
    // Never splice a product in one field onto a price or a benefit in the other.
    const signal = editorialSignal({ caption,description:ocr });
    if (!Object.hasOwn(labels,signal.kind)
        || (signal.kind === 'discount' && signal.discount < MIN_EDITORIAL_DISCOUNT)) {
      counts.weakOrConflicting++; continue;
    }
    rows.push({ url:link.url, kind:signal.kind, publishedAt:new Date(published).toISOString(),
      ageHours:Math.floor(age), requiresFreshProof:age >= 72 });
  }
  rows.sort((a,b) => Number(a.requiresFreshProof)-Number(b.requiresFreshProof)
    || b.publishedAt.localeCompare(a.publishedAt) || a.url.localeCompare(b.url));
  counts.review = rows.length;
  return { generatedAt:now.toISOString(), counts, rows };
}

export function formatInstagramLocalReview({ counts:c,rows }) {
  return [
    '### Instagram · Wiener Teilnahme offen',
    '',
    c.posts+' Beiträge im Bestand, davon '+c.missingVienna+' ohne Wien-Beleg. '+c.localMerchant
      +' von Händlern im Verzeichnis, davon '+c.review+' zur Ortsprüfung.',
    'Übrige Händlerfälle mit bekanntem Vorgang ('+c.known+'), Ortswiderspruch ('+c.marketConflict
      +'), unklarem Original ('+c.invalid+'), Alter über sieben Tagen ('+c.olderThanWeek
      +') oder schwachem bzw. widersprüchlichem Vorteil ('+c.weakOrConflicting+').',
    '',
    'Die Liste erteilt keine Freigabe. Im Original Zeitraum, Kaufpflicht und Einlösung prüfen. '
      +'Aktionsbedingungen und Teilnahme einer konkreten Wiener Filiale separat belegen. '
      +'Das Alter bezieht sich auf den Beitrag. Ab 72 Stunden ist ein aktueller Nachweis besonders wichtig.',
    '',
    ...rows.map(row => '- '+labels[row.kind]+' · '+row.ageHours+' h'+(row.requiresFreshProof ? ' · neu belegen' : '')
      +' · [Original](<'+row.url+'>)'),
    ''
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const read = name => JSON.parse(readFileSync(new URL('../docs/'+name+'.json',import.meta.url),'utf8'));
  try {
    const report = buildInstagramLocalReview({
      evidence:read('instagram-graph-post-evidence'), directory:read('vienna-discovery-accounts'),
      feedback:read('deal-review-feedback'), pending:read('deals-pending-all'), live:read('deals')
    });
    console.log(process.argv.includes('--json') ? JSON.stringify(report,null,2) : formatInstagramLocalReview(report));
  } catch {
    // JSON parser diagnostics can expose raw data from malformed files in CI.
    console.error('Instagram-Ortsprüfung nicht verfügbar. Lokale Eingabedateien prüfen.');
    process.exitCode = 1;
  }
}
