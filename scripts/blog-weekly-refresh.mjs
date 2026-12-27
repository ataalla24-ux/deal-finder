import { restaurantGuides } from './restaurant-guides.mjs';
import { seasonalGuides } from './seasonal-guides.mjs';
import { savingsGuides } from './savings-guides.mjs';

const originals = new Map([...restaurantGuides, ...seasonalGuides, ...savingsGuides].map(g => [g.slug, g]));
const zushi = 'zushi-market-babenbergerstrasse-eroeffnung-wien';
const handelskai = 'haikky-eroeffnung-gratis-essen-wien-1-november';
const mokka = 'mokka-millennium-city-eroeffnung-wien';
const bipa = 'bipa-therme-wien-wohlfuehlpaket';
const ikea = 'ikea-kindermenue-gratis-family-wien';
const lutz = 'xxxlutz-schnitzel-happy-hour-wien';

function requireFact(condition, reason = 'source-format-changed') {
  if (!condition) throw new Error(reason);
}

// Require a unique, labelled rate table. Never copy provider prose into public HTML.
function one(text, pattern) {
  const rows = [...text.matchAll(new RegExp(pattern.source, 'giu'))];
  requireFact(rows.length === 1);
  return rows[0].slice(1);
}

function cents(value) {
  requireFact(/^\d{1,3}(?:,\d{2})?$/.test(value));
  const [whole, fraction = '00'] = value.split(',');
  return Number(whole) * 100 + Number(fraction);
}

function euros(amount) {
  return (amount / 100).toFixed(amount % 100 ? 2 : 0).replace('.', ',') + ' €';
}

// Keep the editorial wording. If the paragraph or its price order has been
// edited by hand, ask for a new mapping rather than guessing which price moved.
function reprice(guide, field, amounts) {
  const original = originals.get(guide.slug);
  const current = field === 'intro' ? guide.intro : guide.sections[field].body;
  const expected = field === 'intro' ? original.intro : original.sections[field].body;
  const prices = /(?<![\d,])\d{1,3}(?:,\d{2})? €/g;
  requireFact(current.replace(prices, '€') === expected.replace(prices, '€'), 'editorial-text-changed');
  let index = 0;
  const result = current.replace(prices, old => {
    const value = amounts[index++], previous = cents(old.slice(0, -2));
    requireFact(value >= previous * 0.7 && value <= previous * 1.3, 'price-change-needs-review');
    return value === previous ? old : euros(value);
  });
  requireFact(index === amounts.length, 'editorial-price-count');
  if (field === 'intro') guide.intro = result;
  else guide.sections[field].body = result;
}

function zushiRates(text, location) {
  const before = text.split('Angebot & Preise');
  requireFact(before.length === 2 && location.test(before[0]));
  const prices = one(text, /Angebot & Preise MO-DO Erwachsene pro Person €\s*(\d{1,2},\d{2}) Kinder bis 10 Jahren €\s*(\d{1,2},\d{2}) FR-SO & FEIERTAGE Erwachsene pro Person €\s*(\d{1,2},\d{2}) Kinder bis 10 Jahren €\s*(\d{1,2},\d{2})(?: Kinder bis 3 Jahren gratis)? ALLE STANDORTE/).map(cents);
  const [weekday, child, weekend, weekendChild] = prices;
  requireFact(child > 0 && child < weekday && weekendChild < weekend && weekday <= weekend && child <= weekendChild);
  return prices;
}

const refresh = {
  async [zushi](g, read) {
    const text = await read(0);
    requireFact(/Mo-So 11:00-22:00.*436765532889.*Kinder bis 3 Jahren gratis/i.test(text));
    const [adult, child, weekend, weekendChild] = zushiRates(text, /1010 Wien: Zushi Market All You Can Drink & Eat Babenbergerstraße Babenbergerstraße 5/i);
    reprice(g, 'intro', [2 * adult, 2 * weekend]);
    reprice(g, 2, [adult, child, weekend, weekendChild, 2 * adult + child, 2 * weekend + weekendChild]);
  },
  async [handelskai](g, read) {
    const [running, , friday] = zushiRates(await read(4), /Millennium City Running Zushi Restaurant Handelskai 94-96, 1200 Wien/i);
    const [buffet, , fridayBuffet] = zushiRates(await read(5), /Millennium City Buffet Restaurant Handelskai 94-96, 1200 Wien/i);
    reprice(g, 3, [running, buffet, friday, fridayBuffet]);
  },
  async 'adventmarkt-remise-wien-gratis'(g, read) {
    const text = await read(1);
    requireFact(/Kinder unter 7 Jahre Vor dem 7\. Geburtstag besuchen Kinder das Verkehrsmuseum kostenlos/.test(text));
    requireFact(/Besitzer\*innen einer Jahreskarte der Wiener Linien/.test(text) && /keinen Timeslot/.test(text));
    const [adult] = one(text, /Eintrittspreise Verkehrsmuseum Remise Erwachsene Einmaliger Eintritt für Personen ab dem 19\. Geburtstag EUR (\d{1,2},\d{2}) Kinder/).map(cents);
    const [child] = one(text, /Kinder 7 bis 15 Jahre Einmaliger Eintritt für Personen ab dem 7\. bis zum 16\. Geburtstag EUR (\d{1,2},\d{2}) Jugendliche/).map(cents);
    const [reduced] = one(text, /Ermäßigter Eintritt Erwachsene Ermäßigter Eintritt für Personen ab dem 19\. Geburtstag\. EUR (\d{1,2},\d{2}) Ermäßigter/).map(cents);
    requireFact(child < reduced && reduced < adult);
    reprice(g, 2, [adult, 2 * adult + child, child, reduced]);
  },
  async 'filmsommer-moebelmuseum-wien-gratis'(g, read) {
    const text = await read(4);
    requireFact(text.includes('Standortticket Möbelmuseum Wien'));
    const [adult] = one(text, /Ticketpreise\* inkl\. Audioguide\s*Erwachsene:\s*€\s*(\d{1,2},\d{2})\s*Kinder und Jugendliche/).map(cents);
    reprice(g, 3, [adult]);
  },
  async 'x-mak-wintermarkt-wien-gratis'(g, read) {
    const text = await read(1);
    const [online, desk] = one(text, /Eintrittspreise und Tickets\s*Regulär online\s*€\s*(\d{1,2}(?:,\d{2})?)\s*vor Ort\s*€\s*(\d{1,2}(?:,\d{2})?)\s*Ermäßigt/).map(cents);
    const [nightOnline, nightDesk] = one(text, /Di 18-21 Uhr online\s*€\s*(\d{1,2}(?:,\d{2})?)\s*vor Ort\s*€\s*(\d{1,2}(?:,\d{2})?)\s*Eintritt frei\s*Kinder und Jugendliche unter 19,/).map(cents);
    requireFact(nightOnline < online && nightDesk < desk && online <= desk && nightOnline <= nightDesk);
    reprice(g, 2, [online, desk, nightOnline, nightDesk]);
  },
  async [bipa](g, read, day) {
    const text = await read(0);
    const [date, month, year] = one(text, /Preise gültig ab (\d{1,2})\. (\p{L}+) (20\d\d)\./);
    const number = 'Jänner Februar März April Mai Juni Juli August September Oktober November Dezember'.split(' ').indexOf(month) + 1;
    const effective = [year, String(number).padStart(2, '0'), date.padStart(2, '0')].join('-');
    requireFact(validDay(effective) && effective >= '2026-09-01' && effective <= day, 'tariff-date-needs-review');
    const [three] = one(text, /Stundenkarte \(bis zu 3 Stunden\) mit Kästchen\s*€\s*(\d{2},\d{2}) mit Kabine/).map(cents);
    const [rate] = one(text, /jede weitere Minute bis zu 6 Stunden - Erwachsene (\d{1,2}) Cent,/).map(Number);
    const [six] = one(text, /Tageskarte \(ab 6 Stunden\) mit Kästchen\s*€\s*(\d{2},\d{2}) mit Kabine/).map(cents);
    const [sauna] = one(text, /Aufpreis Sauna\s*€\s*(\d{2},\d{2}) Relax!/).map(cents);
    const [parking] = one(text, /Tiefgarage für Gäste bis 3,5 Std\.\s*€\s*(\d{1,2},\d{2}) jede weitere Stunde/).map(cents);
    requireFact(rate >= 3 && rate <= 8 && three >= 2500 && three <= 4500 && six === three + 180 * rate, 'inconsistent-thermal-tariffs');
    requireFact(g.intro.startsWith('Für zwei Erwachsene mit je einem Kästchen') && g.sections[1].heading === 'Was eine zusätzliche Stunde kostet', 'editorial-text-changed');
    const [, oldAdmission] = g.intro.match(/zusammen (\d+(?:,\d{2})?) €\./) ?? [];
    if (cents(oldAdmission) !== 2 * three) {
      const end = g.sections[0].validThrough ? 'Wer schon einen Bon hat, sollte zuerst den Besuchstag prüfen.' : 'Die Einlösefrist für den Bon endete am 31. Mai 2027.';
      g.intro = `Für zwei Erwachsene mit je einem Kästchen kosten drei Stunden in der Therme Wien zusammen ${euros(2 * three)}. Das frühere BIPA-Wohlfühlpaket um 64 € deckte einen ganzen Tag ab. ${end}`;
    }
    const previous = [...g.sections[1].body.matchAll(/(\d+(?:,\d{2})?) €/g)].map(m => cents(m[1]));
    const totals = [60 * rate, 2 * (three + 60 * rate), 2 * (three + 120 * rate), 2 * six];
    requireFact(previous.length === totals.length && g.sections[1].body.startsWith('Nach der dritten Stunde'), 'editorial-text-changed');
    if (totals.some((v, i) => previous[i] !== v)) {
      const [half, four, five, full] = totals.map(euros);
      g.sections[1].body = `Nach der dritten Stunde verrechnet die Therme laut Preisliste ab ${month} ${year} pro Erwachsenen ${rate} Cent je Minute. Zu zweit kostet eine halbe Stunde extra also ${half}. Mit getrennten Kästchen ergeben vier Stunden ${four}, fünf Stunden ${five} und sechs Stunden den Tagespreis von ${full}.`;
    }
    reprice(g, 2, [2 * sauna, parking]);
  },
  async [mokka](g, read) {
    const shop = await read(0), center = await read(2);
    const hours = one(shop, /Öffnungszeiten Montag bis Freitag (\d\d:\d\d) - (\d\d:\d\d) Samstag (\d\d:\d\d) - (\d\d:\d\d) Kontakt \+43 699 17096510/);
    const second = one(center, /MOKKA - Patisserie Montag - Freitag (\d\d:\d\d) - (\d\d:\d\d) Samstag (\d\d:\d\d) - (\d\d:\d\d)(?! Sonntag)/);
    requireFact(hours.join() === second.join(), 'conflicting-opening-hours');
    requireFact(shop.includes('MOKKA - Patisserie') && shop.includes('EG | 127') && center.includes('Cineplexx öffnet immer 30 Minuten'));
    const [start, end, satStart, satEnd] = hours;
    requireFact(hours.every(v => /^(?:0[6-9]|1\d|2[0-2]):[0-5]\d$/.test(v)) && start < end && satStart < satEnd);
    const original = originals.get(mokka);
    requireFact((g.intro === original.intro || g.intro.startsWith('MOKKA in der Millennium City öffnet laut Center'))
      && (g.sections[2].body === original.sections[2].body || g.sections[2].body.startsWith('Am Samstag endet der Cafébesuch spätestens')), 'editorial-text-changed');
    const time = v => v.replace(/^0/, '').replace(':00', '').replace(':', '.') + ' Uhr';
    const defaults = hours.join() === '09:00,20:00,09:00,18:00';
    g.intro = defaults ? original.intro : `MOKKA in der Millennium City öffnet laut Center Montag bis Freitag von ${time(start)} bis ${time(end)} und am Samstag von ${time(satStart)} bis ${time(satEnd)}. Plane für Kaffee und Törtchen vor dem Kino auch den Weg vom Erdgeschoß zum Saal ein.`;
    g.sections[2].body = defaults ? original.sections[2].body : `Am Samstag endet der Cafébesuch spätestens um ${time(satEnd)}. Vergleiche diese Zeit mit dem Filmbeginn und plane genügend Zeit für den Einlass ein. Das Cineplexx öffnet laut Center eine halbe Stunde vor der ersten Vorstellung des Tages.`;
  },
};

function archiveOffer(guide, day) {
  const original = originals.get(guide.slug);
  const offers = original.sections.filter(s => s.validThrough);
  if (!offers.length || !offers.every(s => day > s.validThrough.slice(0, 10))) return false;
  const pending = guide.sections.filter(s => s.validThrough);
  if (!pending.length) return false;
  requireFact(pending.length === offers.length && pending.every((s, i) => s.validThrough === offers[i].validThrough && s.body === offers[i].body), 'offer-changed');
  if (guide.slug === ikea) {
    requireFact(guide.intro === original.intro, 'editorial-text-changed');
    guide.intro = 'Die IKEA Family Winteraktion endete am 9. Jänner 2027. Wenn Kinder bei einer späteren Aktion mitessen, zählen die Altersgrenze, der Preis des Hauptgerichts und die Zahl der berechtigten Erwachsenen.';
    pending[0].heading = 'Welche Bestellung zählte im Winter 2026/27?';
    pending[0].body = 'Vom 18. Dezember 2026 bis 9. Jänner 2027 gab es im Schwedischen Restaurant einen Kinderteller für ein Kind bis zwölf Jahre gratis. Dafür musste ein erwachsenes IKEA Family Mitglied ein warmes Hauptgericht um mindestens 4,99 € bestellen.';
    pending[1].body = 'Bei einem Mitglied und zwei Kindern blieb der zweite Kinderteller kostenpflichtig. Zwei erwachsene Mitglieder mit je einem passenden Hauptgericht konnten zwei Kinder einladen. Im damaligen Beispiel kosteten zwei Portionen Fleischbällchen zu je 7,99 € mit zwei Kindertellern zusammen 15,98 € vor Getränken.';
  } else if (guide.slug === lutz) {
    pending[0].body = 'Die Winterkarte bis 5. Jänner 2027 führte das Butterschnitzel „Jäger Art“ um 11,90 € und das Wiener Kalbsschnitzel um 14,90 €. Beide zusammen kosteten damals 26,80 € vor Getränken, zwei Kalbsschnitzel 29,80 €. Einen neuen Preis findest du auf der Saisonkarte, Restaurantgutscheine im Prospekt und im Preisepass.';
  } else if (guide.slug === bipa) {
    requireFact(guide.intro.endsWith('Wer schon einen Bon hat, sollte zuerst den Besuchstag prüfen.'), 'editorial-text-changed');
    guide.intro = guide.intro.replace('Wer schon einen Bon hat, sollte zuerst den Besuchstag prüfen.', 'Die Einlösefrist für den Bon endete am 31. Mai 2027.');
    pending[0].heading = 'Welche Leistungen waren im BIPA-Bon enthalten?';
    pending[0].body = 'Der Verkauf endete am 2. November 2026, die Einlösefrist am 31. Mai 2027. Das Paket enthielt zwei Tageseintritte und zwei Gastronomiegutscheine zu je 5 €. Für den Vergleich mit regulären Karten zählt der volle Wert der Gutscheine nur, wenn ihr ohnehin beide in der Therme essen wolltet.';
  } else return false;
  for (const section of pending) delete section.validThrough;
  return true;
}

function validDay(day) {
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day;
}

export async function refreshedVisitorGuides({ guides, readSource, day }) {
  if (!validDay(day)) throw Error('Invalid Vienna date');
  const updates = [], checked = [], held = [];
  for (const current of guides) {
    const { slug } = current;
    if (!originals.has(slug)) continue;
    const guide = structuredClone(current);
    const read = async index => {
      const url = originals.get(slug).sources[index][1];
      requireFact(guide.sources.some(s => s[1] === url), 'missing-public-source');
      let raw;
      try { raw = await readSource(url); } catch { throw Error('source-unavailable'); }
      requireFact(typeof raw === 'string' && raw.length > 0, 'source-empty');
      return raw.normalize('NFC').replace(/\s+/gu, ' ').replace(/[–—−]/g, '-').trim();
    };
    try {
      const original = originals.get(slug);
      if (!Object.hasOwn(refresh, slug) && !original.sections.some(s => s.validThrough)) continue;
      requireFact(current.title === original.title && current.description === original.description, 'editorial-metadata-changed');
      if (!archiveOffer(guide, day)) {
        if (!Object.hasOwn(refresh, slug)) continue;
        await refresh[slug](guide, read, day);
      }
      checked.push(slug);
      const introChanged = current.intro !== guide.intro;
      if (introChanged || JSON.stringify(current.sections) !== JSON.stringify(guide.sections)) {
        // A later price change in just one paragraph must retain a previously updated intro.
        const keepIntro = introChanged || guide.intro !== original.intro;
        updates.push({ slug, sections: guide.sections, ...(keepIntro && { intro: guide.intro }) });
      }
    } catch (error) {
      held.push({ slug, reason: error.message });
    }
  }
  return { updates, checked, held };
}
