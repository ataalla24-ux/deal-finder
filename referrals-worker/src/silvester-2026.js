// One editorial pick inside the ordinary v5 tip. This file does not create
// a send, change registration, or grant access to any deal.
export const SILVESTER_DAY = '2026-12-31';
export const SILVESTER_DEAL = 'instagram-ai-b0aed63a60c8';

export function reviewedSilvester(deal, day) {
  return day === SILVESTER_DAY && deal?.id === SILVESTER_DEAL &&
    deal.category === 'events' && deal.type === 'gratis' && deal.brand === 'Silvesterpfad' &&
    deal.validOn === day && deal.validUntil === day && deal.expiryKind === 'single' &&
    deal.dateConfidence === 'high' && !deal.redemptionConditions &&
    deal.url === 'https://www.instagram.com/reel/DhfSwWURhEq/' &&
    deal.title === 'Gratis zum Wiener Silvesterpfad am 31. Dezember' &&
    deal.description === 'Freier Eintritt an acht Orten in der Wiener Innenstadt und im Prater. Das Programm beginnt am 31.12.2026 um 14 Uhr und endet am 1.1.2027 um 2 Uhr früh. Ab 14 Uhr kannst du am Graben gratis Walzer lernen. Am Riesenradplatz beginnt das Bühnenprogramm um 18 Uhr, am Rathausplatz um 22 Uhr. Speisen und Getränke kosten extra.';
}

// Do not replace an explicitly chosen Pro offer, profile or first meal.
// A district preference with an available local match also keeps priority.
export function silvesterChoices(choices, device, ordinary, day, hour, timing) {
  if (day !== SILVESTER_DAY || !ordinary || device.personalAlerts || device.policyVersion !== 5 ||
      !device.enabled || device.marketingEnabled !== true || device.consentVersion !== 3 ||
      (timing ? (device.adaptiveTiming !== true || ![510, 630].includes(timing.start) ||
        timing.day !== day) : (device.adaptiveTiming || hour !== 9))) return null;
  if (ordinary.deal.id === choices.dailyId || [choices.dailyId, choices.cachedId].includes(SILVESTER_DEAL)) return null;
  const event = choices.rows.find(row => row.category === 'events' && reviewedSilvester(row.deal, day));
  if (!event) return null;
  const local = row => row.points.some(point => point.district === device.highlightDistrict);
  if (device.highlightDistrict && !local(event) &&
      choices.rows.some(row => row.deal.id === ordinary.deal.id && local(row))) return null;
  // The earlier breakfast pass can defer this pick, never send it. The
  // dispatcher runs normal chooseAlert, tipDue and the shared claim again.
  return { ...choices, rows: [event] };
}

export function silvesterCopy(language) {
  return language === 'en'
    ? { title: 'Vienna dances for free today', body: 'Waltz on Graben from 2 pm and party at Rathausplatz from 10 pm. Explore all eight stops on Vienna’s New Year’s Eve Trail.' }
    : { title: 'Wien tanzt heute gratis', body: 'Ab 14 Uhr Walzer am Graben, ab 22 Uhr Party am Rathausplatz. Entdecke den Wiener Silvesterpfad an acht Orten.' };
}
