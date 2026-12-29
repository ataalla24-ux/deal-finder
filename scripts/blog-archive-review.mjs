import fs from 'node:fs';
import { seasonalGuides } from './seasonal-guides.mjs';
import { savingsGuides } from './savings-guides.mjs';
import { restaurantGuides } from './restaurant-guides.mjs';

// The editorial decision applies to a URL across all historical content batches.
// Keep the original publication day, even for articles that started outside the generator.
export const archiveReview = JSON.parse(fs.readFileSync(new URL('./blog-archive-20261227.json', import.meta.url), 'utf8'));
export const reviewDay = '2026-12-27';

export const originalGuides = [
  ...restaurantGuides, ...seasonalGuides, ...savingsGuides,
  {
    slug: 'dancing-noodles-20-euro-gutschein-wien',
    title: 'Dancing Noodles Wien – Mittagskarte und Küchenzeiten',
    description: 'Wann die Küche von Dancing Noodles in Margareten offen ist, wie du die Mittagskarte findest und worauf es bei alten Gutscheinen ankommt.',
    category: 'Mittagessen in Margareten',
    intro: 'Wer in der Schönbrunner Straße 40 handgezogene Nudeln essen will, sollte die Küchenpause einplanen. Unter der Woche kannst du dort um 14 Uhr noch bestellen, um 15 Uhr ist das Lokal schon geschlossen. Dienstag ist Ruhetag.',
    sections: [
      { heading: 'Wann kann ich noch bestellen?', body: 'Montag sowie Mittwoch bis Freitag öffnet Dancing Noodles von 11 bis 15 Uhr und von 17 bis 22.30 Uhr. Die Küche schließt laut Restaurant jeweils eine halbe Stunde früher. Plane die letzte Bestellung also vor 14.30 Uhr oder vor 22 Uhr ein. Für Samstag, Sonntag und Feiertage nennt das Lokal durchgehend 11 bis 22.30 Uhr.' },
      { heading: 'Die richtige Karte für die Mittagspause', body: 'Auf der Restaurantseite gibt es eigene Links für Speisen und Mittagsmenü. Die Mittagskarte trägt einen Gültigkeitszeitraum. Die Ausgabe für September bis Dezember 2026 taugt deshalb nur für Besuche bis Jahresende als Preisvergleich. An einem Feiertag kann das Lokal geöffnet sein, obwohl der Mittagspreis aus der Wochenkarte nicht gilt.' },
      { heading: 'Du hast noch einen 20-Euro-Gutschein?', body: 'Die Ausgabe endete am 13. Dezember 2026. Die damaligen 100 Euro Konsum waren die Voraussetzung, um den Gutschein zu erhalten. Für einen späteren Besuch zählen die Einlösebedingungen auf deinem Bon. Frag bei der Reservierung unter 01 545 38 81 nach dem letzten Einlösetag und ob der Gutschein auch für das Mittagsmenü gilt.' },
    ],
    sources: [['Dancing Noodles – Speisekarten, Öffnungszeiten und Reservierung', 'https://www.dancingnoodles.at/public/'], ['Ankündigung der Gutscheinausgabe im Dezember', 'https://www.instagram.com/p/Dfm29sfOd1X/']],
  },
  {
    slug: 'magenta-black-week-20-prozent-handytarife-oesterreich',
    title: 'Magenta Black Week – so prüfst du den Tarifrabatt',
    category: 'Mobilfunk in Österreich',
    description: 'Was von 20 Prozent Rabatt auf die Magenta-Grundgebühr übrig bleibt und warum die erste Rechnung höher ausfallen kann. Mit Beispiel für 24 Monate.',
    intro: 'Die Black Week 2026 ist vorbei. Wenn du damals einen Tarif abgeschlossen hast, kannst du den Rabatt mit deiner Vertragsübersicht und einer Monatsrechnung prüfen. Bei einem neuen Angebot hilft derselbe Vergleich.',
    sections: [
      { heading: 'Welche Zahl muss ich vergleichen?', body: 'Im damaligen Beispiel für Mobile Unlimited M sank die monatliche Grundgebühr für 24 Monate von 39,90 € auf 31,92 €. Das ergibt 7,98 € Ersparnis pro Monat und bei unveränderter Gebühr 191,52 € über zwei Jahre. Die Aktion endete am 30. November 2026. Für die Zeit nach dem Rabatt findest du den vereinbarten Preis in deinen Vertragsunterlagen.' },
      { heading: 'Warum die erste Rechnung höher sein kann', body: 'Öffne in Mein Magenta die PDF-Rechnung und prüfe den Abrechnungszeitraum. Magenta verrechnet am Anfang anteilig die Tage ab der Anmeldung und die Grundgebühr für den folgenden Abrechnungsmonat im Voraus. Am einfachsten vergleichst du einen vollen Folgemonat mit deiner Vertragsübersicht.' },
      { heading: 'Handy und Tarif getrennt durchrechnen', body: 'Addiere für beide Varianten die Grundgebühren über dieselbe Laufzeit, die Anzahlung, alle Geräteraten und einmalige Kosten. Kostet das Gerät im rabattierten Tarif insgesamt 200 € mehr als beim Vergleichsangebot, wird aus 191,52 € Tarifersparnis ein Mehrpreis von 8,48 €. Prüfe bei der nächsten Black Week auch, ob ein bestehender Familienrabatt entfällt.' },
    ],
    sources: [['Mein Magenta – Rechnungen als PDF', 'https://www.magenta.at/hilfe-service/mein-magenta'], ['Wie Magenta die Grundgebühr verrechnet', 'https://www.magenta.at/faq/entry/~vertrag%26rechnung~mobilfunk-rechnung~rechnungserklaerung/~Verrechnung_Grundgebuehr_Mobil~master'], ['Aktionsseite von Magenta Österreich mit wechselnden Angeboten', 'https://www.magenta.at/allgemein/blackfriday']],
  },
  {
    slug: 'paramount-plus-black-friday-75-prozent-oesterreich',
    title: 'Paramount+ Österreich – Black-Friday-Abos vergleichen',
    category: 'Streaming in Österreich',
    description: 'Zwei Monate Rabatt oder gleich ein Jahresabo? So berechnest du den Gesamtpreis bei Paramount+ und findest heraus, wer das Abo abrechnet.',
    intro: '75 Prozent Nachlass für zwei Monate entsprechen über ein ganzes Jahr nur 12,5 Prozent Ersparnis, wenn der reguläre Monatspreis gleich bleibt. Die österreichische Black-Friday-Aktion vom November 2026 ist beendet.',
    sections: [
      { heading: 'Was kostet das Abo ab dem dritten Monat?', body: 'Das damalige Angebot galt für ausgewählte Monatsabos. Für die ersten beiden Monate fiel jeweils ein Viertel des regulären Preises an. Danach war der volle Beitrag fällig. Bei einem angenommenen Preis von 8 € wären das zuerst zweimal 2 €, danach jeweils 8 €. Drei Monate hätten zusammen 12 € gekostet.' },
      { heading: 'Wann wäre ein Jahresabo günstiger?', body: 'Für zwölf Monate ergibt das Beispiel 4 € plus zehnmal 8 €, insgesamt 84 €. Ein Jahrespreis unter 84 € wäre günstiger, sofern du den Dienst wirklich zwölf Monate nutzt. Vergleiche dieselbe Abo-Stufe, insbesondere bei Werbung und der Anzahl gleichzeitig möglicher Streams. Für einen Serienmarathon von drei Monaten zählt dagegen der Vergleich mit den 12 €.' },
      { heading: 'Wo finde ich den nächsten Zahlungstermin?', body: 'Sieh zuerst in die Bestellbestätigung. Bei direkter Buchung findest du die Abodaten in deinem Paramount+-Konto. Hast du über Apple, Google Play oder Amazon gebucht, prüfe die Abos beim jeweiligen Anbieter. Vergleiche den nächsten Abbuchungsbetrag und das Datum mit dem Ende des vereinbarten Aktionszeitraums.' },
    ],
    sources: [['Paramount+ für Österreich', 'https://www.paramountplus.com/at/'], ['Paramount+ über die Abrechnung bei Direktbuchung und Drittanbietern', 'https://support.paramountplus.com/s/article/PI-How-do-I-pay-for-Paramount?language=en_US']],
  },
];

// Store only the public text and verification metadata for finished work.
// The weekly runner and full historical rebuild must use identical source data.
export const weeklyState = JSON.parse(fs.readFileSync(new URL('../reviews/blog-weekly-state.json', import.meta.url), 'utf8'));
if (weeklyState.version !== 1 || !weeklyState.articles || !weeklyState.updates) throw Error('Invalid weekly blog state');
export const revisedGuides = originalGuides.map(guide => ({ ...guide, ...weeklyState.updates[guide.slug] }));
export const modifiedDay = slug => revisedGuides.find(guide => guide.slug === slug)?.modified || reviewDay;
const kept = Object.keys(archiveReview).filter(slug => !archiveReview[slug].remove);
if (kept.length !== revisedGuides.length || kept.some(slug => !revisedGuides.some(guide => guide.slug === slug))) {
  throw new Error('Every retained archive URL needs exactly one updated guide');
}
