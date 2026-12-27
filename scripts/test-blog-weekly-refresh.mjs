import assert from 'node:assert/strict';
import test from 'node:test';
import { refreshedVisitorGuides } from './blog-weekly-refresh.mjs';
import { restaurantGuides } from './restaurant-guides.mjs';
import { savingsGuides } from './savings-guides.mjs';
import { seasonalGuides } from './seasonal-guides.mjs';

// Use the original editorial examples even after the first real weekly update.
const originals = [...restaurantGuides, ...savingsGuides, ...seasonalGuides];
const guide = slug => originals.find(g => g.slug === slug);
const handelskai = guide('haikky-eroeffnung-gratis-essen-wien-1-november');
const zushi = guide('zushi-market-babenbergerstrasse-eroeffnung-wien');
const mokka = guide('mokka-millennium-city-eroeffnung-wien');
const remise = guide('adventmarkt-remise-wien-gratis');
const furniture = guide('filmsommer-moebelmuseum-wien-gratis');
const mak = guide('x-mak-wintermarkt-wien-gratis');
const bipa = guide('bipa-therme-wien-wohlfuehlpaket');
const ikea = guide('ikea-kindermenue-gratis-family-wien');
const lutz = guide('xxxlutz-schnitzel-happy-hour-wien');

const menu = (location, a, b, c, d) => `${location} Angebot & Preise MO-DO Erwachsene pro Person € ${a} Kinder bis 10 Jahren € ${b}
  FR-SO & FEIERTAGE Erwachsene pro Person € ${c} Kinder bis 10 Jahren € ${d} Kinder bis 3 Jahren gratis ALLE STANDORTE`;
const mocks = [
  [handelskai, 4, menu('Millennium City Running Zushi Restaurant Handelskai 94-96, 1200 Wien', '16,90', '9,90', '18,90', '10,90')],
  [handelskai, 5, menu('Millennium City Buffet Restaurant Handelskai 94-96, 1200 Wien', '20,90', '11,90', '23,90', '12,90')],
  [zushi, 0, menu('1010 WIEN: Zushi Market All You Can Drink & Eat Babenbergerstraße Babenbergerstraße 5 Mo-So 11:00–22:00 +436765532889', '20,90', '11,90', '23,90', '12,90')],
  [mokka, 0, 'Öffnungszeiten Montag bis Freitag 09:00 - 20:00 Samstag 09:00 - 18:00 Kontakt +43 699 17096510 MOKKA – Patisserie EG | 127'],
  [mokka, 2, 'Cineplexx öffnet immer 30 Minuten … MOKKA – Patisserie Montag – Freitag 09:00 – 20:00 Samstag 09:00 – 18:00'],
  [remise, 1, `keinen Timeslot … Eintrittspreise Verkehrsmuseum Remise Erwachsene Einmaliger Eintritt für Personen ab dem 19. Geburtstag EUR 12,00 Kinder
    unter 7 Jahre Vor dem 7. Geburtstag besuchen Kinder das Verkehrsmuseum kostenlos.
    Kinder 7 bis 15 Jahre Einmaliger Eintritt für Personen ab dem 7. bis zum 16. Geburtstag EUR 2,00 Jugendliche
    … Ermäßigter Eintritt Erwachsene Ermäßigter Eintritt für Personen ab dem 19. Geburtstag. EUR 11,00 Ermäßigter …
    Besitzer*innen einer Jahreskarte der Wiener Linien`],
  [furniture, 4, 'Standortticket Möbelmuseum Wien … Ticketpreise* inkl. Audioguide Erwachsene: € 20,00 Kinder und Jugendliche'],
  [mak, 1, 'Eintrittspreise und TicketsRegulär online€ 18vor Ort€ 19Ermäßigt … Di 18–21 Uhr online€ 8,50 vor Ort€ 9,50Eintritt freiKinder und Jugendliche unter 19,'],
  [bipa, 0, `Stundenkarte (bis zu 3 Stunden) mit Kästchen€ 31,00 mit Kabine € 35,00
    jede weitere Minute bis zu 6 Stunden – Erwachsene 5 Cent, …
    Tageskarte (ab 6 Stunden) mit Kästchen€ 40,00 mit Kabine € 44,00
    Aufpreis Sauna € 15,00 Relax! … Tiefgarage für Gäste bis 3,5 Std.€ 6,50 jede weitere Stunde
    Preise gültig ab 1. September 2026.`],
];

const run = (guides, edit = text => text, day = '2026-12-27') => refreshedVisitorGuides({
  guides, day, readSource: async url => {
    const [g, index, text] = mocks.find(([article, i]) => article.sources[i][1] === url);
    return edit(text, g, index);
  },
});

test('unchanged published facts leave prose and dates untouched', async () => {
  const before = structuredClone(originals);
  const result = await run(originals);
  assert.deepEqual(result.updates, []);
  assert.deepEqual(result.held, []);
  assert.equal(new Set(result.checked).size, 7);
  assert.deepEqual(originals, before);
});

test('separate menus recalculate family totals in cents and keep the two Handelskai restaurants distinct', async () => {
  const prices = (s, g) => g === zushi ? s.replace('20,90', '21,95').replace('12,90', '13,65')
    : s.replace('16,90', '17,90').replace('23,90', '24,90');
  const { updates: [first, second], held } = await run([zushi, handelskai], prices);
  assert.deepEqual(held, []);
  assert.match(first.intro, /43,90 €.*47,80 €/);
  assert.match(first.sections[2].body, /21,95 €.*13,65 €.*55,80 €.*61,45 €/);
  assert.match(second.sections[3].body, /17,90 €.*20,90 €.*18,90 €.*24,90 €/);
  assert.equal(second.intro, undefined);
  const replay = await run([{ ...zushi, ...first }, { ...handelskai, ...second }], prices);
  assert.deepEqual(replay.updates, []);
  assert.deepEqual(replay.held, []);
  const childOnly = await run([{ ...zushi, ...first }], s => prices(s, zushi).replace('13,65', '13,95'));
  assert.equal(childOnly.updates[0].intro, first.intro);
  assert.match(childOnly.updates[0].sections[2].body, /61,75 €/);
});

test('admission rates and concession eligibility are specific to their museum', async () => {
  const { updates: [family, adult, tuesday], held } = await run([remise, furniture, mak], (s, g) => {
    if (g === remise) return s.replace('EUR 12,00', 'EUR 13,50').replace('EUR 2,00', 'EUR 2,50');
    if (g === furniture) return s.replace('€ 20,00', '€ 21,00');
    return s.replace('€ 19', '€ 20').replace('€ 8,50', '€ 8,75');
  });
  assert.deepEqual(held, []);
  assert.match(family.sections[2].body, /13,50 €.*29,50 €.*2,50 €.*11 €/);
  assert.match(adult.sections[3].body, /21 € inklusive Audioguide/);
  assert.match(tuesday.sections[2].body, /18 € online oder 20 €.*8,75 € online oder 9,50 €/);
  const blocked = await run([mak], s => s.replace('unter 19', 'unter 16'));
  assert.equal(blocked.held.length, 1);
  assert.deepEqual(blocked.updates, []);
});

test('the thermal pool tariff changes the introduction, minute totals, sauna and parking together', async () => {
  const tariff = s => s.replace('31,00', '32,00').replace('40,00', '42,80').replace('5 Cent', '6 Cent')
    .replace('15,00', '16,00').replace('6,50', '7,00').replace('September 2026', 'Dezember 2026');
  const { updates: [guide], held } = await run([bipa], tariff);
  assert.deepEqual(held, []);
  assert.match(guide.intro, /zusammen 64 €/);
  assert.doesNotMatch(guide.intro, /zwei Euro darüber/);
  assert.match(guide.sections[1].body, /Dezember 2026.*6 Cent.*3,60 €.*71,20 €.*78,40 €.*85,60 €/);
  assert.match(guide.sections[2].body, /32 €.*7 €/);
  assert.deepEqual(guide.sections[0], bipa.sections[0]);
  assert.deepEqual((await run([{ ...bipa, ...guide }], tariff)).updates, []);
  for (const edit of [s => s.replace('31,00', '35,00'), s => tariff(s).replace('Dezember 2026', 'Jänner 2027')]) {
    const result = await run([bipa], edit);
    assert.equal(result.held.length, 1);
    assert.deepEqual(result.updates, []);
  }
});

test('a change to café hours must match both center listings and remove the previous cinema example', async () => {
  const late = s => s.replace('18:00', '19:30');
  const { updates: [guide] } = await run([mokka], late);
  assert.match(guide.intro, /19\.30 Uhr/);
  assert.match(guide.sections[2].body, /19\.30 Uhr/);
  assert.doesNotMatch(guide.sections[2].body, /eine Stunde davor/);
  const conflict = await run([mokka], (s, g, i) => i === 0 ? late(s) : s);
  assert.deepEqual(conflict.updates, []);
  assert.equal(conflict.held[0].reason, 'conflicting-opening-hours');
});

test('an outage, replaced outlet, ambiguous rate, implausible price or manual edit holds only that article', async () => {
  const edited = structuredClone(zushi);
  edited.sections[2].body += ' Redaktionelle Ergänzung.';
  const result = await run([handelskai, mak, remise, edited, bipa, furniture], (s, g, i) => {
    if (g === handelskai && i === 5) throw Error('private-error-detail');
    if (g === mak) return s + ' ' + s;
    if (g === remise) return s.replace('EUR 12,00', 'EUR 87,00');
    if (g === zushi) return s.replace('20,90', '21,90');
    if (g === bipa) return '';
    return s.replace('20,00', '22,00');
  });
  assert.deepEqual(result.checked, [furniture.slug]);
  assert.deepEqual(result.updates.map(u => u.slug), [furniture.slug]);
  assert.equal(result.held.length, 5);
  assert.doesNotMatch(JSON.stringify(result), /private-error-detail/);
  const wrong = await run([zushi], s => s.replace('Babenbergerstraße 5', 'Schottengasse 9'));
  assert.deepEqual(wrong.updates, []);
  assert.equal(wrong.held.length, 1);
});

test('local end dates are inclusive, then only the applicable dated sections become historical once', async () => {
  for (const [g, last, next, date] of [[ikea, '2027-01-09', '2027-01-10', '9. Jänner 2027'],
    [lutz, '2027-01-05', '2027-01-06', '5. Jänner 2027'], [bipa, '2027-05-31', '2027-06-01', '31. Mai 2027']]) {
    assert.deepEqual((await run([g], undefined, last)).updates, []);
    const result = await run([g], undefined, next);
    assert.equal(result.updates.length, 1);
    const revised = { ...g, ...result.updates[0] };
    assert.equal(revised.sections.some(s => s.validThrough), false);
    assert.ok(revised.sections.some(s => s.body.includes(date)));
    assert.deepEqual(revised.sections.at(-1), g.sections.at(-1));
    assert.deepEqual((await run([revised], undefined, next)).updates, []);
  }
  await assert.rejects(run([ikea], undefined, '2027-02-29'), /Invalid Vienna date/);
});
