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
