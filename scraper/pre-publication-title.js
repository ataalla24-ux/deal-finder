import { polishOfferTitle, publicationTitleIssue } from './offer-title-utils.js';

const clean = value => String(value || '').replace(/\s+/g, ' ').trim();

function protectedTitle(deal, existingIds) {
  const fields = [...(deal.liveEditedFields || []), ...(deal.slackEditedFields || [])];
  return existingIds.has(deal.id) || fields.includes('title')
    || deal.editedInSlack === true || Boolean(deal.slackEditedAt || deal.slackFormEditTs)
    || Boolean(deal.liveEditedAt) || deal.isBusiness === true || Boolean(deal.campaignId);
}

function titleFacts(value) {
  const text = clean(value).toLowerCase();
  return {
    numbers: (text.match(/\d+(?:[,.]\d+)?/g) || []).sort().join('|'),
    conditions: (text.match(/\b(?:ab|bis|ausgew\S*|neukund\S*|mitglied\S*|kund\S*|gutschein\S*|coupon\S*|code\S*|abholung|mitnahme|mindest\S*|kauf\S*|erst\S*|zweite\S*|dritte\S*)/gu) || []).sort().join('|'),
  };
}

function compactTitle(value) {
  return clean(value)
    .replace(/^(?:Jetzt\s+)?(?:Sichere? dir|Hol dir|Genieße)\s+(?=\d)/iu, '')
    .replace(/^(?:Große|Grosse|Tolle|Mega) Aktion\s*:\s*/iu, '')
    .replace(/\bzum Aktionspreis von\s+/giu, 'für ')
    .replace(/\bfür nur\s+/giu, 'für ')
    .replace(/\b(\d+(?:[,.]\d+)?)\s*Prozent(?: Rabatt)?\s+auf\b/giu, '$1 % auf')
    .replace(/(\d+(?:[,.]\d+)?)\s*%\s+Rabatt auf\b/giu, '$1 % auf')
    .replace(/\b(\d+(?:[,.]\d+)?)\s+Euro\b/giu, '$1 €')
    .replace(/\bGRATIS\b/gu, (word, offset, text) => offset === 0 || text[offset + word.length] === '-' ? 'Gratis' : 'gratis')
    .replace(/\bRABATT\b/gu, 'Rabatt');
}

// Shorten only the wording of an overlong input. Keep all product, price,
// quantity, timing and eligibility clauses, including the original in the
// description. Neither a title-bound photo nor existing live copy is edited.
function compactApprovalTitle(deal, title) {
  if (publicationTitleIssue({ ...deal, title }) !== 'title-too-long'
    || deal.publishedAt || deal.approvedAt || deal.pipelineLifecycle?.publishedAt
    || deal.communitySingleApproval || deal.approvedDealImage || deal.photoUrl
    || deal.pendingDealImage || deal.generatedDealImage || deal.imageApprovalContextHash
    || deal.isBusinessAdvertisement || deal.forceKeep || deal.liveForceKeep) return title;
  // Some merchant cards repeat their 3+1 headline in the body. Require
  // both quantities to agree and the full stock condition in the terms.
  const repeated = title.match(/^([2-9])\+1 Gratis Aktion (?:Handgemachte )?([\p{L}-]+ und [\p{L}-]+): \1\+1 gratis auf ausgewählte Produkte\. Nur solange der Vorrat reicht!$/u);
  if (repeated && deal.originSource === 'vienna-merchant-website' && title === deal.evidence?.textSample
    && title === deal.description && deal.evidence.sourceUrl === deal.url && deal.evidence.source === 'official-merchant-page') {
    const offer = repeated[1] + '+1 gratis auf ausgewählte ' + repeated[2];
    if (!publicationTitleIssue({ ...deal, title: offer })) return offer;
  }
  const brand = clean(deal.brand);
  const shorter = title
    .replace(/\bzum Preis von\b/giu, 'für')
    .replace(/\b(?:inklusive|einschließlich)\b/giu, 'inkl.')
    .replace(/\bpersonen\b/giu, 'Pers.')
    .replace(/\bStück\b/gu, 'Stk.')
    .replace(/\s+und\s+/gu, ' & ')
    .replace(/(\d)\s+%/gu, '$1%');
  // The exact merchant remains in its own field and the unabridged text.
  const candidate = shorter.length > 60 && brand && shorter.startsWith(brand + ': ')
    && !/\b(?:nur|gegen|schüler|schülerinnen|studenten|studierende|kinder|follower|familien|als|ab|bis|bei|mit|für|ohne|statt|wenn|außer|vorrat|solange)\b/iu.test(brand)
    ? shorter.slice(brand.length + 2) : shorter;
  if (candidate.length >= title.length || publicationTitleIssue({ ...deal, title: candidate })
    || JSON.stringify(titleFacts(candidate)) !== JSON.stringify(titleFacts(title))) return title;
  return candidate;
}

// An approved product-only preview may survive a purely editorial reduction.
// Recheck the *same* delivered image against both versions. Title-bound,
// generated, edited and already published offers remain outside this rule.
export function compactApprovedPickupTitle(deal, { now, existingIds = new Set(), preview }) {
  const life = deal?.pipelineLifecycle, image = deal?.pendingDealImage;
  if (!deal || life?.stage !== 'manually-approved' || life.manualDecision !== 'approved'
    || !life.manualDecisionUser || life.publishedAt || deal.publishedAt
    || protectedTitle(deal, existingIds) || deal.lastSlackEditTs || deal.slackEditedFields?.length
    || deal.liveEditedFields?.length || deal.forceKeep || deal.liveForceKeep || deal.isBusinessAdvertisement
    || deal.submissionId || deal.communitySingleApproval || deal.communityPhotoRefresh
    || deal.approvedDealImage || deal.photoUrl || deal.generatedDealImage || deal.imageApprovalContextHash
    || deal.imageApprovalRequired !== true || image?.sourceKind !== 'owned-catalog'
    || image.version !== 2 || image.catalogVersion !== 2 || image.selectionVersion !== 4
    || image.slackMessageTs !== deal.slackTs || !deal.slackTs || !deal.slackThreadTs
    || !(Date.parse(image.preparedAt) <= Date.parse(image.sentAt)
      && Date.parse(image.sentAt) <= Date.parse(life.manualDecisionAt) && Date.parse(life.manualDecisionAt) <= +now)
    || deal.originSource !== 'Meta Instagram Business Discovery' || deal.category !== 'essen'
    || deal.sourceAccountType !== 'merchant' || deal.evidence?.sourceType !== 'account'
    || deal.expiryKind !== 'end' || !/^\d{4}-\d{2}-\d{2}$/.test(deal.validUntil)
    || deal.expires !== deal.validUntil || deal.validUntil < new Intl.DateTimeFormat('sv-SE', { timeZone:'Europe/Vienna' }).format(now)
    || deal.metaGraphVerified !== true || deal.metaGraphAccepted !== true || deal.metaGraphRejection
    || deal.metaGraphBlockingReason || deal.metaGraphIsRepost || !deal.ownerUsername
    || deal.ownerUsername !== deal.evidence?.username || deal.ownerUsername !== deal.merchantUsername
    || !/^\d+$/.test(deal.metaGraphMediaId) || deal.id !== 'meta-ig-' + deal.metaGraphMediaId
    || deal.evidence.mediaId !== deal.metaGraphMediaId
    || !(Date.parse(deal.metaGraphVerifiedAt) >= +now - 86400000 && Date.parse(deal.metaGraphVerifiedAt) <= +now)
    || publicationTitleIssue(deal) !== 'title-too-long') return deal;

  const originalTitle = clean(deal.title);
  const match = originalTitle.match(/^Pizza-Aktion – ([1-9]\d) cm zum Preis von ([1-9]\d) cm \((Mo|Di|Mi|Do|Fr|Sa|So)–(Mo|Di|Mi|Do|Fr|Sa|So)\) – nur bei Abholung$/u);
  const caption = clean(deal.metaGraphCaption);
  if (!match || caption !== clean(deal.caption) || caption !== clean(deal.description)
    || /\b(?:nicht|kein\w*|statt|außer|ausgenommen|abgelaufen|vorbei|beendet)\b/iu.test(caption)) return deal;
  const [, large, small, first, last] = match;
  const days = {Mo:'Montag',Di:'Dienstag',Mi:'Mittwoch',Do:'Donnerstag',Fr:'Freitag',Sa:'Samstag',So:'Sonntag'};
  if (+large <= +small || !caption.includes(`jede Pizza in ${large} cm zum Preis der ${small}er.`)
    || !caption.includes('Gilt nur bei Abholung ') || !caption.includes(`${days[first]} bis ${days[last]}.`)
    || !preview(deal, { enabled: true, now })) return deal;
  const title = `Pizza-Aktion – ${large} cm zum Preis von ${small} cm, ${first}–${last} nur Abholung`;
  const result = { ...deal, title, prePublicationTitleEdit: {
    version: 1, method: 'verified-pickup-size', originalTitle, title,
  } };
  return !publicationTitleIssue(result) && preview(result, { enabled: true, now }) ? result : deal;
}

// This local stage runs before approval validation, not after publication.
// Ambiguous copy stays untouched; neither a model call nor a hard truncation is allowed.
export function preparePublicationTitle(deal, { existingIds = new Set(), approval = false } = {}) {
  if (!deal || protectedTitle(deal, existingIds)) return deal;
  const original = clean(deal.title);
  if (!original) return deal;
  // Do not select a different sentence from a long caption after human approval.
  // Source-based extraction stays upstream; this boundary only rewrites the given title.
  let title = polishOfferTitle(original);
  if (JSON.stringify(titleFacts(title)) !== JSON.stringify(titleFacts(original))) title = original;
  title = compactTitle(title);
  if (approval) title = compactApprovalTitle(deal, title);
  if (!title || title === original || /\b(?:und|oder|mit|für|ab|bis|bei)$/iu.test(title)) return deal;
  const description = clean(deal.description);
  if ((deal.liveEditedFields || []).includes('description') && !description.includes(original)) return deal;
  return {
    ...deal,
    title,
    description: description.includes(original) ? description : [description, original].filter(Boolean).join(' '),
    prePublicationTitleEdit: {
      version: 1,
      method: 'local-evidence-rules',
      originalTitle: deal.prePublicationTitleEdit?.originalTitle || original,
      title,
    },
  };
}

// An explicit list of eligible products on a reverified merchant campaign
// must not become a shorter, broader promise about the entire range.
export function verifiedSelectionList(deal, original, now) {
  const title = clean(deal.title);
  if (deal.originSource !== 'power-official-food' || deal.officialFoodReverifiedAt !== now.toISOString()
    || !deal.url || original?.title !== title || title.length > 96 || deal.evidence?.sourceUrl !== deal.url
    || deal.evidence.source !== 'official-merchant-page') return false;
  const list = title.match(/^\d\+\d ([\p{L} -]+(?:, [\p{L} -]+){2,5} oder [\p{L} -]+) über ([\p{L}]+)$/u);
  const proof = clean(deal.evidence.textSample);
  return Boolean(list && proof.includes(list[1]) && proof.includes(list[2]));
}

// A headline for review, not a change to the card. Never treat a shortened
// headline or an old menu as confirmation of eligibility or current prices.
// Require the full commercial terms in the description, with no omitted rider.
export function menuTitleReview(deal, existingIds = new Set()) {
  if (!deal || deal.category !== 'essen' || deal.type !== 'rabatt'
    || !/^Firecrawl Gastro #\d+$/.test(deal.originSource) || deal.pipelineLifecycle?.manualDecision !== 'approved'
    || protectedTitle(deal, existingIds) || deal.lastSlackEditTs || deal.slackEditedFields?.length
    || deal.liveEditedFields?.length || deal.approvedDealImage || deal.photoUrl || deal.submissionId
    || deal.isBusinessAdvertisement || deal.publishedAt || deal.pipelineLifecycle?.publishedAt
    || deal.communitySingleApproval || deal.forceKeep || deal.liveForceKeep
    || publicationTitleIssue(deal) !== 'title-too-long') return null;
  const title = clean(deal.title);
  const description = clean(deal.description);
  const terms = title.replace(/^(\d+ %) Rabatt auf /, '$1 auf ');
  if (!deal.distance || description.replace(/^(\d+ %) Rabatt auf /, '$1 auf ') !== terms+' – '+clean(deal.distance)) return null;
  const proposed = (title,question) => publicationTitleIssue({...deal,title}) ? null : { title, question };
  // Delimit labels before checking their spelling. Do not copy arbitrary
  // captions, conditions, customer groups, links or account IDs to a title.
  const label = name => typeof name==='string' && name.length<=36
    && /^[\p{L}][\p{L}’'-]*(?: [\p{L}][\p{L}’'-]*){0,4}$/u.test(name)
    && !/\b(?:ab|bis|nur|bei|für|mit|ohne|statt|gilt|nicht|oder|kein\w*|kauf\w*|gratis|mindest\w*|neukund\w*|mitglied\w*|coupon\w*|code|alkohol|bier|wein|cocktail\w*)\b/iu.test(name);
  if (terms.length>350) return null;
  if (/^https:\/\/www\.westfield\.com\/(?:de|en)\/austria\/(?:donauzentrum|scs)\/restaurants\/offers\/[a-z\d-]+\/\d+$/.test(deal.url)) {
    const club=terms.match(/^WESTFIELD CLUB-Angebot: (.+) \(bis zu ([1-9]\d?) % Rabatt\)$/u);
    const choices=club?.[1].split(' oder ') || [];
    const menu = entry => {
      const offer=entry.match(/^(?:[1-9] )?(.+) um ([1-9]\d{0,2},\d{2}) €$/u);
      const parts=offer?.[1].split(' + ') || [];
      return parts.length===3 && parts.every(label);
    };
    return choices.length===2 && choices.every(menu) && choices[0]!==choices[1]
      ? proposed('Westfield Club – bis zu '+club[2]+' % auf ausgewählte Menüs',
        'Bestätigt ein aktueller Club-Beleg beide Menüpreise für diese Filiale?') : null;
  }
  if (!/^https:\/\/www\.lieferando\.at\/(?:speisekarte|en\/menu)\/[a-z\d-]+(?:\?c_id=[\da-f-]{36})?$/.test(deal.url)) return null;
  const amount = text => Number(text.replace(',',''));
  const selection=terms.match(/^([1-9]\d?) % auf ausgewählte Produkte, z\. B\. (.+)$/u);
  if (selection) {
    const prices=selection[2].split(' sowie ').map(item=>{
      const pair=item.match(/^(.+) (\d{1,3},\d{2}) € statt (\d{1,3},\d{2}) €$/u);
      const products=pair?.[1].split(' + ') || [];
      if (!products.length || products.length>2 || !products.every(label)) return null;
      const priceCents=amount(pair[2]), regularPriceCents=amount(pair[3]), percent=Number(selection[1]);
      return priceCents>0 && priceCents*100===regularPriceCents*(100-percent)
        ? {product:pair[1],priceCents,regularPriceCents,percent} : null;
    });
    if (prices.length!==2 || prices.some(x=>!x) || prices[0].product===prices[1].product) return null;
    const draft=proposed(selection[1]+' % auf ausgewählte Produkte wie '+prices[0].product,
      'Bestätigt das aktuelle Liefermenü beide Angebote samt Aktions- und Vergleichspreisen?');
    return draft && {...draft,prices};
  }
  const bundle=terms.match(/^(.+) Bundle \((.+), (.+) und (.+) nach Wahl\) um (\d{1,3},\d{2}) € statt (\d{1,3},\d{2}) € – ([1-9]\d?) % Rabatt; laut Seite bis zu ([1-9]\d?) % mit Lieferando\+\.$/u);
  // A rounded discount is only a plausibility check. The draft repeats
  // both amounts and does not advertise an exact percentage or a Plus rate.
  if (bundle && bundle[1]===bundle[2] && bundle.slice(1,5).every(label)
    && amount(bundle[5])>0 && amount(bundle[6])>amount(bundle[5]) && Number(bundle[8])>Number(bundle[7])
    && Math.round((amount(bundle[6])-amount(bundle[5]))*100/amount(bundle[6]))===Number(bundle[7]))
    return proposed(bundle[1]+'-Bundle für '+bundle[5]+' € statt '+bundle[6]+' €',
      'Bestätigt das aktuelle Liefermenü den Bundle-Preis ohne Mitgliedschaft und den gesonderten Lieferando+-Rabatt?');
  return null;
}
