// Display text only. Eligibility, price verification, proximity and the tap
// target are determined upstream. Never copy a description or profile field.
const themes = [
  [/döner|keba[bp]|dürüm|falafel|shawarma/i, '🥙', 'Lust auf einen Snack?', 'Fancy a bite?'],
  [/pizza|pizzen/i, '🍕', 'Lust auf Pizza?', 'Pizza time?'],
  [/burger/i, '🍔', 'Lust auf Burger?', 'Fancy a burger?'],
  [/kaffee|cappuccino|coffee|\blatte\b|espresso/i, '☕', 'Kaffeepause?', 'Coffee break?'],
  [/frühstück|brunch|croissant|breakfast/i, '🥐', 'Zeit fürs Frühstück?', 'Breakfast plans?'],
  [/sushi|maki\b|nigiri/i, '🍣', 'Lust auf Sushi?', 'Fancy sushi?'],
  [/pasta|spaghetti/i, '🍝', 'Lust auf Pasta?', 'Pasta time?'],
  [/garnelen|shrimp/i, '🍤', 'Lust auf Garnelen?', 'Fancy shrimp?'],
  [/fisch|fish|lachs|forelle|meeräsche/i, '🐟', 'Lust auf Fisch?', 'Fancy fish?'],
  [/schnitzel/i, '🍽️', 'Lust auf Schnitzel?', 'Fancy schnitzel?'],
  [/huhn|chicken/i, '🍗', 'Lust auf Hendl?', 'Fancy chicken?'],
  [/baguette|gebäck/i, '🥖', 'Frisch vom Bäcker?', 'Bakery break?'],
  [/donut|doughnut/i, '🍩', 'Lust auf einen Donut?', 'Fancy a doughnut?'],
  [/süß|kuchen|torte|tiramisu/i, '🍰', 'Lust auf Süßes?', 'Something sweet?'],
  [/kino|cinema/i, '🎬', 'Lust auf Kino?', 'Movie night?'],
  [/konzert|concert|livemusik/i, '🎶', 'Lust auf Musik?', 'Live music?'],
  [/eintritt|ticket/i, '🎟️', 'Dein Event-Tipp', 'Your event pick'],
];
const defaults = {
  events: ['🎟️', 'Dein Event-Tipp', 'Your event pick'],
  shopping: ['🛍️', 'Dein Einkaufstipp', 'Your shopping pick'],
  travel: ['🧳', 'Dein Reisetipp', 'Your travel pick'],
  food: ['🍽️', 'Was gibt’s heute?', 'What’s on the menu?'],
};

function theme(campaign, text) {
  const match = themes.find(([re]) => re.test(text));
  if (match) return match.slice(1);
  const category = campaign.category || campaign.deal.category;
  if (['events','event','kultur','freizeit'].includes(category)) return defaults.events;
  if (['travel','reisen','flüge'].includes(category)) return defaults.travel;
  if (['shopping','technik','supermarkt','beauty'].includes(category)) return defaults.shopping;
  if (['fitness','sport'].includes(category)) return ['🏃', 'Lust auf Bewegung?', 'Ready to move?'];
  return defaults.food;
}

function offer(deal) {
  const text = deal.title.trim().replace(/\s+/gu, ' ');
  const merchant = String(deal.brand || '').trim().replace(/\s+/gu, ' ');
  const brand = merchant.length <= 60 && !text.toLowerCase().includes(merchant.toLowerCase()) ? merchant : '';
  return { text, brand };
}

function digest(campaign, english, icon) {
  const recap = campaign.type === 'weekly_digest' || campaign.kind === 'recap';
  const heading = recap ? (english ? 'Your weekly highlights' : 'Deine Wochen-Highlights')
    : (english ? 'New deals in Vienna' : 'Neue Tipps für Wien');
  const offers = (campaign.deals || [campaign.deal]).map(d => {
    const { text, brand } = offer(d);
    return brand ? text + ' (' + brand + ')' : text;
  });
  // Keep the tap target first. Never cut a price qualifier or a condition.
  let body = (recap ? (english ? 'Still available: ' : 'Noch nutzbar: ') : '') + offers[0];
  for (const other of offers.slice(1)) {
    if (Array.from(body + ' · ' + other).length > 220) break;
    body += ' · ' + other;
  }
  return { title: icon + ' ' + heading, body };
}

const joined = (...parts) => parts.filter(Boolean).join(' · ');
const validDay = d => /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d))
  && new Date(d).toISOString().startsWith(d);

// Use a date only when it is explicit, verified and close. A countdown or
// a "last chance" cannot be inferred from the notification TTL.
function deadline({ day, deal }, english) {
  const end = deal.validUntil || deal.validOn;
  if (deal.dateConfidence !== 'high' || !validDay(day) || !validDay(end)
    || end <= day || Date.parse(end) - Date.parse(day) > 7 * 86400000) return '';
  const date = new Intl.DateTimeFormat(english ? 'en-GB' : 'de-AT', {
    day: 'numeric', month: 'long', timeZone: 'Europe/Vienna',
  }).format(new Date(end + 'T12:00Z'));
  return (english ? 'Until ' : 'Bis ') + date;
}

export function dealPushCopy(campaign, language, hours) {
  const english = language === 'en';
  const { deal, kind, day, redeemDay } = campaign;
  const { text, brand } = offer(deal);
  const [icon, de, en] = theme(campaign, text);
  const range = String(deal.expiryDisplayText || '').replace(/\s+/gu, ' ').match(hours)?.[0];
  const schedule = range && !text.includes(range) ? range : '';
  const message = (heading, body) => ({ title: icon + ' ' + heading, body });
  const full = joined(text, brand, schedule);

  if (kind === 'weekly') {
    const later = redeemDay > day && validDay(redeemDay);
    const label = later ? new Intl.DateTimeFormat(english ? 'en-GB' : 'de-AT', { weekday: 'long', timeZone: 'Europe/Vienna' })
      .format(new Date(redeemDay + 'T12:00Z')) : (english ? 'Today' : 'Heute');
    return message(english ? 'Your deal of the week' : 'Dein Deal der Woche', joined(label, full));
  }
  if (kind === 'recap' || ['weekly_digest','discovery_digest'].includes(campaign.type)) {
    return digest(campaign, english, icon);
  }
  if (kind === 'ending' && validDay(day) && deal.dateConfidence === 'high' && (deal.validUntil || deal.validOn) === day) {
    return message(english ? 'Ends today' : 'Heute letzter Tag', full);
  }

  const personal = Boolean(campaign.profileId);
  const nearby = personal && campaign.nearby === true;
  const daily = campaign.type === 'daily_deal' && kind !== 'first_meal';
  const label = nearby ? (english ? 'Nearby today' : 'Heute in der Nähe')
    : daily ? (english ? 'Your deal of the day' : 'Dein Deal des Tages') : (english ? 'Today' : 'Heute');
  const limit = personal ? 22 : 36;
  const fits = s => icon.length + 1 + s.length <= limit;

  // Only split an exact, complete bundle into product + choice. Even one
  // extra word (coupon, membership, "ab", etc.) keeps the full original.
  const combo = /^Steak- oder Hühnerdöner \+ Ayran (?:für|um) (\d{1,3},\d{2}) €!?$/i.exec(text);
  if (combo && !personal) {
    const price = combo[1];
    const heading = english ? 'Kebab + ayran for €' + price.replace(',', '.') : 'Döner + Ayran um ' + price + ' €';
    const question = english ? 'Steak or chicken?' : 'Steak oder Huhn?';
    const at = brand ? (english ? ' At ' : ' Bei ') + brand : '';
    return message(heading, joined(question + at, schedule, deadline(campaign, english)));
  }

  // The feed contains German offers. For other locales keep the original
  // intact in the body with an English headline. No partial translations.
  if (!english && fits(text) && !/\p{Extended_Pictographic}/u.test(text)) {
    const where = brand && !daily && !nearby ? 'Heute bei ' + brand : joined(label, brand);
    const details = joined(where, schedule, deadline(campaign, false));
    return message(text, details === 'Heute' ? 'So löst du das Angebot ein' : details);
  }
  // Promote the exact, self-contained price line of a long bundle without
  // cutting off a minimum spend, coupon, quantity or other qualification.
  const bundle = /^([^:]+): (1\+1 gratis|[Mm]ehr als \d{1,2} ?% Rabatt)$/.exec(text);
  if (!english && !nearby && bundle && fits(bundle[2]) && !/\b(?:kein|nicht|ohne)\b/i.test(bundle[1])) {
    return message(bundle[2], joined(bundle[1], brand, schedule));
  }
  const hook = english ? en : de;
  const heading = nearby ? (english ? 'Nearby today' : 'Heute in der Nähe')
    : fits(hook) ? hook : (english ? 'Your Vienna pick' : 'Dein Wien-Tipp');
  return message(heading, daily ? joined(label, full) : full);
}
