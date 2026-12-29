import { createHash } from 'node:crypto';
import { isBenefitOnlyTitle, isConditionOnlyOfferTitle } from './offer-title-utils.js';
import { discoveryRejection } from './deal-discovery-policy.js';
import { internalReviewDeadline, readDate } from './editorial-priority.js';

const text = value => String(value || '').replace(/\s+/g, ' ').trim();

// This shared inspection is advisory. Source verification and human approval
// remain independent gates; a good-looking title is not proof of a real offer.
export function inspectSourceBackedQuality(deal, { mapReview, today = '', evidenceTexts = [] } = {}) {
  const issues = [];
  const add = (code, label) => issues.push({code, label});
  const exclusion=discoveryRejection(deal);
  if(exclusion)add('excluded-offer', `Angebot durch gemeinsame Discovery-Regeln ausgeschlossen: ${exclusion}.`);
  if (!text(deal.title) || /^(?:Instagram[- ]Deal geteilt|Community[- ]Deal|Geteilter Deal-Link)/i.test(deal.title)) add('missing-offer', 'Konkretes Produkt und Vorteil fehlen.');
  else if (isConditionOnlyOfferTitle(deal.title)) add('condition-only-title', 'Titel nennt nur eine Einlösebedingung. Angebot und Vorteil anhand der Quelle prüfen.');
  else if (isBenefitOnlyTitle(deal.title)) add('product-unspecified', 'Titel nennt nur den Vorteil, nicht das konkrete Produkt oder die Leistung.');
  else if (text(deal.title).length > 60) add('long-title', 'Titel lang; Bedingungen erhalten, nicht abschneiden.');
  if (!text(deal.description).replace(/https?:\/\/\S+/g, '')) add('missing-conditions', 'Beschreibung und Einloesebedingungen fehlen.');
  if (!text(deal.brand) || /^(?:Instagram|TikTok|Community Fund)$/i.test(deal.brand)) add('missing-merchant', 'Tatsaechlichen Anbieter bestaetigen.');
  else if (/(?:straße|strasse|gasse|platz|weg|allee|gürtel|guertel)\s+\d+[\w/-]*(?:\s*,.*)?$/iu.test(text(deal.brand))) add('merchant-looks-like-address', 'Als Anbieter ist offenbar eine Adresse eingetragen; Identitaet pruefen.');
  const dates = ['validOn','validFrom','validUntil'].filter(key => deal[key]);
  const day = Object.fromEntries(dates.map(key => [key, readDate(deal[key])]));
  if (dates.some(key => !day[key])) add('invalid-date', 'Datumsfeld ungueltig; nicht automatisch raten.');
  if (!dates.length || internalReviewDeadline(deal) || deal.expiryEstimated === true) {
    add('period-unconfirmed', 'Aktionszeitraum oder dauerhafte Gueltigkeit pruefen.');
  } else {
    const { validOn, validFrom, validUntil } = day;
    if ((validFrom && validUntil && (validFrom > validUntil ||
        (deal.validFrom.includes('T') && deal.validUntil.includes('T') && Date.parse(deal.validFrom) > Date.parse(deal.validUntil)))) ||
        (validOn && ((validFrom && validFrom !== validOn) || (validUntil && validUntil !== validOn))))
      add('conflicting-period', 'Datumsangaben widersprechen sich.');
    const end = validUntil || validOn;
    if (today && end && end < today) add('stored-end-past', 'Gespeichertes Ende liegt zurueck; Quelle vor Entfernung pruefen.');
  }
  if (deal.approvalBlock || deal.metaGraphBlockingReason || deal.validity?.status === 'blocked') add('source-blocked', 'Bestehende Quellensperre bleibt wirksam.');
  if (deal.validity?.reasons?.length || deal.validity?.warnings?.length) add('upstream-validity-review', 'Vorhandene Validierungshinweise vor Freigabe erneut pruefen.');
  if (deal.evidence?.media && process.env.COUPON_TOOLS_AVAILABLE === '0') add('media-deferred', 'Bild/PDF-Pruefung wartet auf OCR-Werkzeuge.');
  if (mapReview && !['mapped','online-only'].includes(mapReview.status)) add('map-incomplete', 'Einloesestandorte sind noch nicht vollstaendig bestaetigt.');
  const raw = [deal.metaGraphCaption, deal.metaGraphOcrText, deal.caption, deal.evidence?.textSample,
    deal.evidence?.offerTiming?.matchedText, ...evidenceTexts].map(text).filter(Boolean);
  if (!raw.length) add('evidence-missing', 'Kein gespeicherter Originaltext fuer automatische Korrektur.');
  return { id:deal.id, issues, requiresReview:issues.length > 0,
    publicationMode:'human-approval', automaticPublicationAllowed:false,
    fingerprint:createHash('sha256').update(JSON.stringify([deal.title,deal.description,deal.brand,dates.map(k=>[k,deal[k]]),raw,mapReview?.status,mapReview?.locationIds])).digest('hex') };
}

export function sourceQualitySlackText(deal) {
  const result = inspectSourceBackedQuality(deal);
  const actionable = result.issues.filter(issue => !['period-unconfirmed','evidence-missing'].includes(issue.code));
  return actionable.length ? `INTERN Qualitaet: ${actionable.map(issue=>issue.label).join(' ')} Keine automatische Freigabe.` : '';
}
