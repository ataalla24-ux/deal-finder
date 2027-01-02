import { createHash } from 'node:crypto';
import { load } from 'cheerio';
import { isHumanReviewedCommunity } from './community-identity-utils.js';

// Only previously reviewed, terms-specific offers. Receipts do not confer
// approval. The normal human decision, validation, photo and map checks run.
// A change, even to unrelated visible copy, requires fresh editorial review.
const reviewed = new Map([
  ['https://www.starbucks.at/de/faq-refer-a-friend', {
    contentHash: '6b607cc0c77aef3f384caa105446cb1da952a7db537bfed4063b53f04b49d17d',
    displayedHash: 'c793f5a631961f5dfc65adbf9da2bf154616c2cd571e2b2302c6d4871a80e179',
    cardHash: '97d2997da41c3aedf93be3e0c7d4b581ec37cd2a73523674adb9189c895a7d7a',
    headline: 'Gratis Getränk für beide mit Einladungscode und Erstkauf',
    sections: [
      ['main', 'Empfehlungscode bei der Registrierung angeben', '500 Sterne innerhalb von 24 Stunden',
        'In-App-QR-Code im Coffee House gescannt', 'maximal 24 geworbene Freunde pro Kalenderjahr',
        'Aktuell hat das «Freunde werben»-Programm kein Enddatum'],
    ],
  }],
  ['https://martinibackerei.online/', {
    headline: 'Ab 20 Uhr 50 % auf Gebäck, Sandwiches und Burek',
    contentHash: 'a2715dfe3608b4fd7176ea7b956c96e9c57cb120e77abcdbf10fedabc3635a36',
    cardHash: 'a021eab35faea9cfb5ce139ed808fb1d580f0e946cde92873d3e67bc294bf8b0',
    sections: [
      ['main#inhalt aside#abendrabatt', '50 % Rabatt: Heute ab 20 Uhr', 'Gebäck, Burek, warme Speisen, Suppen und Sandwiches', 'Weihnachtskekse ausgenommen', '1050 Wiedner · bis 23 Uhr'],
      ['main#inhalt .burek-matrix', 'Burek Füllung Klein Groß', '4,00 €'],
      ['main#inhalt nav.orte', '1050 Wiedner Hauptstr. 116'],
    ],
  }],
  ['https://www.vapiano.at/vapiano-lovers-austria-app/', {
    headline: 'Gratis Espresso nach der ersten VAPIANO-App-Bestellung',
    contentHash: 'af16afbd0b1b543a1c4b93db2b88a6e37fd1fb457a12d589aa47ce25727401db',
    displayedHash: 'ce844a92c3de2225bcb7aa0b7de82040ce5afd446469e0d5e3f32e1bc0835154',
    cardHash: 'eb3bbe40ea912cce50ff3edef171c3326f5bc69f6a748706a20de3919ea25168',
    sections: [
      ['main#content', 'VAPIANO LOVERS APP', 'erste Bestellung 250 Punkte zusätzlich', 'direkt für einen gratis Espresso'],
    ],
  }],
  ['https://www.fightness.at/probetraining/', {
    contentHash: '1179dfcecb862c83fcd46967b50867d578d83ce70a6c9940f068ee86c3d724b0',
    cardHash: 'ed5f829f477921fd90b3c163e432650015f6cf9e4d26e94d54c27cb478820986',
    sections: [
      ['main#main', 'jederzeit ein unverbindliches und kostenloses Probetraining', 'Trainingssachen', 'einen Ausweis', 'ein einmaliges Angebot'],
    ],
  }],
]);

const method = 'reviewed-community-page-v1';
const clean = value => String(value ?? '').replace(/\s+/gu, ' ').trim();
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fields = ['id', 'submissionId', 'url', 'slackTs', 'slackThreadTs', 'brand', 'title', 'description', 'distance', 'category', 'type'];
const periodFields = ['expires', 'expiresOriginal', 'expiryDisplayText', 'validFrom', 'validUntil', 'validOn', 'end_date', 'validity_date'];

export function readReviewedCommunityPage(html, requestedUrl, finalUrl) {
  const match = reviewed.get(requestedUrl);
  if (!match || requestedUrl !== finalUrl || typeof html !== 'string' || !html) return null;
  const $ = load(html);
  // The Starbucks site renders the canonical and og:url in the page body.
  const reference = $('link[rel="canonical"]');
  if (reference.length !== 1 || reference.attr('href') !== requestedUrl
    || (requestedUrl === 'https://www.starbucks.at/de/faq-refer-a-friend'
      ? $('meta[property="og:url"]').length !== 1 || $('meta[property="og:url"]').attr('content') !== requestedUrl
      : reference.parent('head').length !== 1)
    || $('meta[http-equiv="refresh" i]').length) return null;
  $('script,style,noscript,svg,template,[hidden],[aria-hidden=true],.hidden,.visually-hidden,.d-none').remove();
  $('[style]').filter((_, node) => /(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test($(node).attr('style'))).remove();
  // The bakery renders a countdown to the end of lunch, outside the
  // separately verified evening discount. Only a numeric timer may vary.
  if (requestedUrl === 'https://martinibackerei.online/') {
    const timer = $('p#tagesband-rest.tagesband__rest');
    if (timer.length !== 1 || timer.closest('aside#abendrabatt').length || timer.children().length
      || !/^Läuft noch (?:[0-9]+ Std\. )?[0-9]+ Min\.$/u.test(clean(timer.text()))) return null;
    timer.remove();
  }
  for (const [selector, ...terms] of match.sections) {
    const section = $(selector);
    if (section.length !== 1 || !terms.every(term => clean(section.text()).includes(term))) return null;
  }
  const contentHash = digest([clean($('title').text()), clean($('body').text()),
    $('main a[href]').map((_, a) => $(a).attr('href')).get()]);
  if (contentHash !== match.contentHash) return null;
  return { method, sourceUrl: requestedUrl, contentHash };
}

export function reviewedCommunityPageChecks(deal, health, now) {
  const row = reviewed.get(deal?.url);
  if (!row) return null;
  const proof = health?.communityCurrentOffer;
  const decision = deal.pipelineLifecycle;
  const decisionTime = Date.parse(decision?.manualDecisionAt);
  return {
    humanReview: isHumanReviewedCommunity(deal) && decision.stage === 'manually-approved'
      && decisionTime >= Number(deal.slackTs) * 1000 && decisionTime <= +now,
    identity: deal.id === 'community:' + deal.submissionId
      // The submitted coffee benefits say freebie. The delivered Slack
      // cards classify the same purchase-dependent benefits as rabatt.
      && [row.cardHash, row.displayedHash].includes(digest([...fields.map(key => deal[key]), decision?.manualDecisionUser])),
    unmodified: !deal.publishedAt && !deal.approvedDealImage && !deal.pendingDealImage && !deal.photoUrl
      && !deal.communitySingleApproval && !deal.communityPhotoRefresh && !deal.rejectedAt && !deal.editedInSlack && !deal.liveEditedAt && !deal.slackFormEditTs
      && !deal.lastSlackEditTs && !deal.slackEditedFields?.length && !deal.liveEditedFields?.length,
    openPeriod: periodFields.every(key => !clean(deal[key])),
    http: health?.status === 200 && !health.invalid && !health.transientError && !health.blockedByProtection,
    destination: health?.finalUrl === deal.url,
    fresh: now instanceof Date && Number.isFinite(+now) && health?.checkedAt === now.toISOString(),
    source: proof?.method === method && proof.sourceUrl === deal.url && proof.contentHash === row.contentHash,
  };
}

// Only project a reviewed headline after checking the exact original submission.
// Keep the original in the decision record. Never edit Slack or a locked preview.
export function reviewedCommunityHeadline(deal, proof) {
  const page = reviewed.get(deal.url);
  if (!page?.headline || proof?.method !== method || proof.sourceUrl !== deal.url
    || proof.contentHash !== page.contentHash || deal.prePublicationTitleEdit) return deal;
  return { ...deal, title: page.headline, prePublicationTitleEdit: {
    version: 1, method, originalTitle: deal.title, title: page.headline,
  } };
}
