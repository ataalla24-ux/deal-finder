#!/usr/bin/env node
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { load } from 'cheerio';
import { polishHtml } from './polish-website.mjs';
import { backfillGuides } from './blog-backfill-20261018.mjs';
import { catchupGuides } from './blog-backfill-20261030.mjs';
import { novemberGuides, heldRecheckGuides } from './blog-backfill-20261105.mjs';
import { november20Guides } from './blog-backfill-20261120.mjs';
import { districtReviewDay, newDistrictGuides } from './blog-district-guides.mjs';
import { archiveReview, revisedGuides, reviewDay, weeklyState } from './blog-archive-review.mjs';
import { blogVisual, visualPicture, polishBlogVisuals } from './blog-visuals.mjs';
import { applyBlogPublication, applyBlogIndexPublication, updateBlogSitemap } from './server-blog-content.mjs';

const birthdayFinder = `
        <section class="birthday-finder" aria-labelledby="finder-title">
          <h2 id="finder-title">Was möchtest du am Geburtstag machen?</h2>
          <div class="finder-controls" hidden>
            <label>Bereich <select><option value="">Alle Vorteile</option><option>Essen</option><option>Getränke</option><option>Freizeit</option><option>Shopping</option></select></label>
            <label><input type="checkbox"> Ohne Kaufpflicht</label>
          </div>
          <ul>
            <li data-category="Freizeit" data-free><a href="#donauturm-ticketkauf">Donauturm · 1220</a>Eintritt und eine Rutschenfahrt gratis mit Ausweis, bis zwei Tage davor oder danach.</li>
            <li data-category="Freizeit" data-free><a href="#madame-tussauds">Madame Tussauds · 1020</a>Gratis hinein am Geburtstag mit amtlichem Lichtbildausweis.</li>
            <li data-category="Freizeit" data-free><a href="#picart">3D PicArt Museum · 1010</a>Am Geburtstag ist dein Ticket gratis. Erwachsene Begleitung: 14 € oder 16 €.</li>
            <li data-category="Essen" data-free><a href="#geier">Geier · Kinder unter 12</a>Gratis Riesen-Salzstangerl vorbestellen und am Geburtstag abholen.</li>
            <li data-category="Essen"><a href="#watertuin-kosten">Watertuin · 1110</a>Buffet gratis mit Reservierung und einem voll zahlenden Erwachsenen.</li>
            <li data-category="Getränke"><a href="#starbucks">Starbucks</a>Ein Getränk gratis mit aktivem Gold-Status. Neuanmeldung allein reicht nicht.</li>
            <li data-category="Essen"><a href="#vietsoup">Viet Soup · 1150</a>20 € weniger ab 50 € Rechnung. Termin vorab mit dem Restaurant klären.</li>
            <li data-category="Shopping"><a href="#geburtstagsgutscheine-shops">Marionnaud Privilege</a>Je nach Mitgliedsstatus 15, 20 oder 25 € Rabatt ab 50 € Einkauf.</li>
          </ul>
          <p role="status"></p>
          <a href="#terminplaner">Meine Einlösetage berechnen</a> · <a href="#zu-zweit">Kosten zu zweit</a> · <a href="#adressen">Alle zwölf Adressen</a>
        </section>
`;

function decemberGuide(data) {
  const visual = blogVisual(data.slug);
  return {
    ...data, headline: data.title, dealPage: true,
    jump: [data.sections[0][0], data.topic === 'ratgeber' ? 'Reisetermine vergleichen' : 'Details ansehen'],
    published: '2026-12-16', publishedLabel: '16. Dezember 2026',
    modified: '2026-12-16', modifiedLabel: '16. Dezember 2026',
    image: visual.src, imageWidth: visual.width, imageHeight: visual.height, imageAlt: visual.alt,
    related: [...data.related, ['Aktuelle Angebote in Wien', '/angebote-wien-heute.html']],
  };
}

// Preserve the reviewed itinerary, not a volatile fare or a future feed snapshot.
const winterFlights = [
  ['LIS', 'Lissabon', '2027-01-09', '2027-01-15'],
  ['CRL', 'Charleroi', '2027-01-11', '2027-01-16'],
  ['MLA', 'Malta', '2027-01-11', '2027-01-15'],
  ['FCO', 'Rom Fiumicino', '2027-01-14', '2027-01-16'],
  ['ALC', 'Alicante', '2027-01-14', '2027-01-16'],
  ['KRK', 'Krakau', '2027-01-15', '2027-01-18'],
  ['EIN', 'Eindhoven', '2027-01-25', '2027-01-27'],
  ['EDI', 'Edinburgh', '2027-01-25', '2027-01-30'],
  ['MXP', 'Mailand Malpensa', '2027-01-27', '2027-02-01'],
  ['SKG', 'Thessaloniki', '2027-01-28', '2027-01-31'],
  ['DUB', 'Dublin', '2027-02-03', '2027-02-05'],
  ['PFO', 'Paphos', '2027-02-04', '2027-02-08'],
  ['BCN', 'Barcelona', '2027-02-06', '2027-02-10'],
  ['LCA', 'Larnaka', '2027-02-07', '2027-02-12'],
  ['MAD', 'Madrid', '2027-02-10', '2027-02-16'],
];
function winterFlightTable(month) {
  const date = value => value.slice(5).split('-').reverse().join('.') + '.';
  const rows = winterFlights.filter(([, , out]) => out.startsWith(month)).map(([code, city, out, back]) => {
    const url = new URL('https://www.ryanair.com/gb/en/trip/flights/select');
    url.search = new URLSearchParams({ adults: '1', teens: '0', children: '0', infants: '0',
      originIata: 'VIE', destinationIata: code, dateOut: out, dateIn: back, isReturn: 'true', discount: '0', promoCode: '' });
    const nights = (Date.parse(back) - Date.parse(out)) / 86400000;
    return `<tr data-valid-through="${out}T00:00:00+01:00"><th scope="row"><a href="${escapeHtml(url.href)}" rel="noopener" data-track="deal_outbound">${escapeHtml(city)} (${code})</a></th><td>${date(out)}</td><td>${date(back)}</td><td>${nights}</td></tr>`;
  });
  return `<div class="table-scroll" role="region" aria-label="Ryanair ab Wien, ${month === '2027-01' ? 'Jänner' : 'Februar'} 2027" tabindex="0"><table><thead><tr><th scope="col">Ziel ab Wien</th><th scope="col">Hin</th><th scope="col">Zurück</th><th scope="col">Nächte</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}

const dailyGuides = [
  {
  "ids": [
    "meta-ig-17971980297233407"
  ],
  "slug": "da-luigi-pizza-abholung-33-cm-wien",
  "topic": "essen",
  "title": "Da Luigi Wien: 33-cm-Pizza zum Preis der kleinen abholen",
  "meta": "Da Luigi in 1090 Wien: 33 cm Pizza zum Preis von 26 cm, Montag bis Donnerstag nur zur Abholung. Kartenpreisvergleich, Bestellweg und Ende im Jänner.",
  "eyebrow": "1090 Wien · Pizza zur Abholung · Montag bis Donnerstag",
  "headline": "Da Luigi Wien: 33 cm Pizza zum Preis von 26 cm",
  "intro": "Bei Da Luigi in der Liechtensteinstraße bekommst du während der angekündigten Aktion die große Pizza zum Preis der kleinen: 33 statt 26 Zentimeter, Montag bis Donnerstag und ausschließlich zur Abholung. Hier findest du die Bedingungen, nachgerechnete Preisbeispiele und den letzten passenden Wochentag im Jänner.",
  "published": "2026-12-22",
  "publishedLabel": "22. Dezember 2026",
  "modified": "2026-12-22",
  "modifiedLabel": "22. Dezember 2026",
  "dealPage": true,
  "expires": "2027-01-29T23:59:59+01:00",
  "image": "/assets/blog/photos/pizza.jpg",
  "imageWidth": 1200,
  "imageHeight": 630,
  "imageAlt": "Symbolfoto: Pizza mit Tomaten und Käse",
  "dealSummary": {
    "price": "33-cm-Pizza zum Preis derselben Sorte in 26 cm; Beispiele aus der veröffentlichten Karte unten.",
    "branches": [
      [
        "Da Luigi",
        "Liechtensteinstraße 8, 1090 Wien"
      ]
    ],
    "conditions": "Montag bis Donnerstag, nur Abholung. Angekündigt für 7. Dezember bis 29. Jänner; letzter regulärer Aktionstag Donnerstag, 28.01.2027. Feiertagsbetrieb und Endpreis bestätigen.",
    "checkedOn": "2026-12-22",
    "sourceUrl": "https://www.instagram.com/p/Dg-je5Wg8zB/"
  },
  "sections": [
    [
      "angebot",
      "Welche Pizza fällt unter die Abholaktion?",
      "<p>Der <a href=\"https://www.instagram.com/p/Dg-je5Wg8zB/\" rel=\"noopener\" data-track=\"deal_outbound\">offizielle Da-Luigi-Beitrag</a> kündigt <strong>jede Pizza in 33 cm zum Preis der 26-cm-Version</strong> an. Du bestellst also eine große Pizza und bezahlst den veröffentlichten Preis der kleinen Pizza derselben Sorte. Das Angebot gilt <strong>Montag bis Donnerstag und nur bei Abholung</strong> in der Liechtensteinstraße.</p><p>Bestelle die gewünschte Größe ausdrücklich und erwähne die Aktion. Ein allgemeines Lieferangebot des Restaurants erweitert diese Bedingung nicht: Für Lieferung oder Essen am Tisch ist der Größenvorteil im Beitrag nicht zugesagt. Zusatzbeläge sind in der Speisekarte mit „auf Anfrage“ angeführt; ihren Preis und ihre Teilnahme musst du vorab klären.</p>"
    ],
    [
      "preise",
      "Kartenvergleich: Margherita rechnerisch 8,90 statt 11,90 Euro",
      "<p>Die am 22. Dezember gelesene <a href=\"https://www.da-luigi.at/speisekarte.html\" rel=\"noopener\">offizielle Speisekarte</a> trägt selbst den Stand <strong>September 2026</strong>. Sie zeigt getrennte Preise für 26 und 33 Zentimeter. Daraus ergeben sich diese Aktionsbeispiele; es sind Berechnungen aus der veröffentlichten Karte, keine dokumentierten Kassenpreise:</p><div class=\"table-scroll\" role=\"region\" aria-labelledby=\"preise\" tabindex=\"0\"><table style=\"table-layout:fixed\"><thead><tr><th scope=\"col\">Pizza</th><th scope=\"col\">33 cm regulär</th><th scope=\"col\">33 cm mit Aktion</th></tr></thead><tbody><tr><th scope=\"row\">Marinara</th><td>10,90 €</td><td>7,90 €</td></tr><tr><th scope=\"row\">Margherita</th><td>11,90 €</td><td>8,90 €</td></tr><tr><th scope=\"row\">Diavola</th><td>13,90 €</td><td>9,90 €</td></tr></tbody></table></div><p><small>Tabelle bei Bedarf seitlich verschieben.</small></p><p>Bei Marinara und Margherita beträgt der Unterschied zum regulären 33-cm-Preis jeweils 3 Euro, bei Diavola 4 Euro. Eine große Margherita plus eine große Diavola ergeben rechnerisch <strong>18,80 statt 25,80 Euro</strong>, also 7 Euro weniger für dieselben beiden großen Pizzen. Getränke, Extras und weitere Bestellungen sind darin nicht enthalten. Lass dir die aktuell verwendeten Kartenpreise und den Gesamtbetrag beim Bestellen bestätigen.</p><p>Die sieben Zentimeter beziehen sich auf den Durchmesser. Daraus folgt kein bestätigtes Mehrgewicht und keine garantierte Portionenzahl. Auch ein anderer Aktionspreis oder ein Mittagsmenü ist kein sinnvoller Vergleichspreis für genau dieselbe große Pizza.</p>"
    ],
    [
      "termine",
      "Bis 29. Jänner angekündigt: Welcher Tag passt wirklich?",
      "<p>Die Ankündigung nennt den Zeitraum <strong>7. Dezember bis 29. Jänner</strong>. Der Beitrag stammt vom Dezember 2026; der anschließende Jänner ist damit Jänner 2027. Die Wochentagsregel bleibt zusätzlich maßgeblich: <strong>Der 29. Jänner 2027 ist ein Freitag.</strong> Der letzte regulär passende Tag innerhalb dieses Zeitraums ist deshalb <strong>Donnerstag, der 28. Jänner 2027</strong>.</p><p>Plane den Besuch für einen Montag, Dienstag, Mittwoch oder Donnerstag und bestätige gerade zu Weihnachten und zum Jahreswechsel den Betrieb. Ein Datum innerhalb des Gesamtzeitraums genügt an einem Freitag, Samstag oder Sonntag nicht. Eine Verlängerung oder eine Ausnahme für den letzten Freitag ist im Beitrag nicht angekündigt.</p>"
    ],
    [
      "abholen",
      "Telefonisch bestellen und in 1090 Wien abholen",
      "<ol><li>Auf der Speisekarte Sorte und 33-cm-Größe auswählen.</li><li>Unter <a href=\"tel:+4313101930\">01 310 19 30</a> vorbestellen. Die Aktion „33 cm zum Preis von 26 cm“ ansprechen und den Gesamtpreis einschließlich gewünschter Extras bestätigen lassen.</li><li>Abholzeit für einen passenden Wochentag vereinbaren. Nachfragen, falls dein Termin auf einen Feiertag fällt.</li><li>Die Bestellung in der <strong>Liechtensteinstraße 8, 1090 Wien</strong>, selbst abholen und die Rechnung prüfen.</li></ol><p>Die <a href=\"https://www.da-luigi.at/\" rel=\"noopener\">Restaurantwebsite</a> nennt regulär täglich sowie an Feiertagen 10 bis 23 Uhr. Eine gesonderte Zusage für Weihnachten oder den Jahreswechsel ist damit nicht überprüft. Der Originalpost empfiehlt die telefonische Vorbestellung; die automatische Anwendung im Online-Bestellportal haben wir nicht bestätigt.</p><p>Auf der Website steht außerdem ein eigenes Pizza-Lunch-Angebot mit einer 26-cm-Pizza und einem Getränk. Dieses Paket ist ein anderer Deal. Dass sich seine Leistungen mit der Größenaktion kombinieren lassen, ist nicht belegt. Weitere Angebote im Neunten findest du im <a href=\"alsergrund-1090-wien-angebote.html\">Alsergrund-Guide</a>.</p>"
    ],
    [
      "quelle",
      "Quellenstand und Bildhinweis",
      "<p>Am <time datetime=\"2026-12-22\">22. Dezember 2026</time> den Originalpost samt eingebettetem Text sowie Restaurantwebsite und Speisekarte frisch gelesen. Die Website verlinkt das Instagramprofil des Restaurants und bestätigt Adresse und Telefonnummer. Das genannte Aktionsende ist der 29. Jänner 2027; die zusätzliche Montag-bis-Donnerstag-Regel ist zu beachten.</p><p>Wir haben keine Bestellung oder Einlösung durchgeführt. Das vorhandene FreeFinder-Pizzafoto ist ein <strong>Symbolbild</strong> und zeigt kein dokumentiertes Da-Luigi-Gericht.</p>"
    ]
  ],
  "faqs": [
    [
      "Gilt die Da-Luigi-Pizzaaktion auch bei Lieferung?",
      "Nein, der offizielle Beitrag nennt ausschließlich Abholung. Die 33-cm-Pizza zum Preis der 26-cm-Version ist für Montag bis Donnerstag angekündigt."
    ],
    [
      "Wie viel kostet eine große Margherita mit der Aktion?",
      "Aus der veröffentlichten Karte mit Stand September 2026 ergeben sich 8,90 € statt regulär 11,90 € für 33 cm. Den aktuell verwendeten Preis beim Vorbestellen bestätigen lassen."
    ],
    [
      "Ist Freitag, der 29. Jänner 2027, noch ein Aktionstag?",
      "Der Zeitraum endet laut Ankündigung am 29. Jänner, die Aktion gilt aber nur Montag bis Donnerstag. Damit ist Donnerstag, der 28. Jänner 2027, der letzte regulär passende Wochentag."
    ],
    [
      "Wo hole ich die Pizza ab und wie bestelle ich vor?",
      "In der Liechtensteinstraße 8, 1090 Wien. Der Originalpost nennt 01 310 19 30 für die telefonische Vorbestellung. Aktion, Endpreis und Abholzeit vorab bestätigen."
    ]
  ],
  "related": [
    [
      "Alsergrund: lokale Angebote",
      "alsergrund-1090-wien-angebote.html"
    ],
    [
      "Günstig essen nach Wiener Bezirk",
      "guenstig-essen-wien.html"
    ],
    [
      "Restaurant-Gutscheine in Wien",
      "restaurant-gutscheine-wien.html"
    ]
  ]
},
  {
  "ids": [
    "meta-ig-18162029128518334"
  ],
  "slug": "helloworld-wien-20-prozent-online-reservierung",
  "topic": "essen",
  "title": "Helloworld Wien: 20 % Rabatt mit Online-Reservierung",
  "meta": "Helloworld in 1090 Wien: 20 % auf Speisen und Getränke à la carte bei Online-Reservierung für 28.12.–9.1. Mittagsmenüs ausgenommen. Preise und Ablauf.",
  "eyebrow": "1090 Wien · Reservieren für 28. Dezember bis 9. Jänner",
  "headline": "Helloworld Wien: 20 % auf Speisen und Getränke",
  "intro": "Asiatisch essen im Alsergrund und dabei 20 Prozent sparen: Helloworld kündigt den Rabatt für Besuche vom 28. Dezember 2026 bis 9. Jänner 2027 mit Online-Reservierung an. Hier findest du den Buchungsweg, die ausgeschlossenen Mittagsmenüs und nachgerechnete Beispiele aus der offiziellen Karte.",
  "published": "2026-12-17",
  "publishedLabel": "17. Dezember 2026",
  "modified": "2026-12-17",
  "modifiedLabel": "17. Dezember 2026",
  "dealPage": true,
  "expires": "2027-01-09T23:59:59+01:00",
  "image": "/assets/blog/photos/bowl.jpg",
  "imageWidth": 1200,
  "imageHeight": 630,
  "imageAlt": "Symbolfoto: Bunte Gemüse-Bowl",
  "dealSummary": {
    "price": "20 % auf Speisen und Getränke à la carte; reguläre Kartenpreise und berechnete Beispiele unten.",
    "branches": [
      [
        "Helloworld",
        "Spitalgasse 1A, 1090 Wien"
      ]
    ],
    "conditions": "Online über die Restaurantwebsite reservieren, für einen Besuch vom 28.12.2026 bis 09.01.2027. Mittagsmenüs ausgeschlossen; tatsächliche Öffnung und freien Tisch bestätigen.",
    "checkedOn": "2026-12-17",
    "sourceUrl": "https://www.instagram.com/p/DhA6m1WFJUc/"
  },
  "sections": [
    [
      "angebot",
      "Für welche Bestellungen gelten die 20 Prozent?",
      "<p>Der <a href=\"https://www.instagram.com/p/DhA6m1WFJUc/\" rel=\"noopener\" data-track=\"deal_outbound\">Originalbeitrag von Helloworld</a> nennt <strong>20 % auf Speisen und Getränke à la carte</strong>. Voraussetzung ist eine Online-Reservierung über die Restaurantwebsite für den angekündigten Besuchszeitraum. <strong>Mittagsmenüs sind ausgenommen.</strong> Der angekündigte Besuchszeitraum beginnt am 28. Dezember 2026.</p><p>Entscheidend ist die Auswahl von der regulären Karte. Wenn du mittags kommst, frage ausdrücklich nach à la carte und nach der Teilnahme deiner Bestellung. Ein Mittagsmenü erhält den Rabatt durch die Reservierung nicht automatisch. Die Ankündigung enthält auch keinen entsprechenden Nachlass für Lieferdienste oder eine Onlinebestellung zum Mitnehmen.</p>"
    ],
    [
      "preise",
      "Zwei Reisbowls: 19,04 Euro statt 23,80 Euro berechnet",
      "<p>In der am 17. Dezember geprüften <a href=\"https://www.helloworld-restaurant.at/menu\" rel=\"noopener\">offiziellen Speisekarte</a> stehen diese regulären Preise. Die rabattierten Beträge sind daraus berechnet, keine erprobten Kassenpreise:</p><div class=\"table-scroll\" role=\"region\" aria-labelledby=\"preise\" tabindex=\"0\"><table style=\"table-layout:fixed\"><thead><tr><th scope=\"col\">Gericht à la carte</th><th scope=\"col\">Kartenpreis</th><th scope=\"col\">Mit 20 % berechnet</th></tr></thead><tbody><tr><th scope=\"row\">Tofu &amp; Veggies Reisbowl</th><td>9,90 €</td><td>7,92 €</td></tr><tr><th scope=\"row\">Bulgogi Reisbowl</th><td>13,90 €</td><td>11,12 €</td></tr></tbody></table></div><p><small>Tabelle bei Bedarf seitlich verschieben.</small></p><p>Bestellt ihr zu zweit je eine dieser Bowls, ergeben sich aus 23,80 Euro zusammen <strong>19,04 Euro</strong>. Die Ersparnis für dieselbe Auswahl beträgt 4,76 Euro. Das ist kein eigenes Zweiermenü. Getränke und weitere Bestellungen sind in dieser Rechnung nicht enthalten; rabattfähige Getränke kosten rechnerisch ebenfalls 80 Prozent des regulären Preises.</p><p>Achte beim Bestellen auf die genaue Bezeichnung: Die Bulgogi-Reisbowl ist ein anderes Kartengericht als der ebenfalls angebotene Bulgogi-Rind-Teller mit einer Beilage zur Wahl. Die Tofu-&amp;-Veggies-Bowl ist auf der Karte als vegetarisch markiert. Zutaten, Allergene und gewünschte Änderungen direkt beim Restaurant klären. Vor dem Besuch die dann gültigen Kartenpreise erneut vergleichen.</p>"
    ],
    [
      "reservieren",
      "So reservierst du über die offizielle Website",
      "<ol><li><a href=\"https://www.helloworld-restaurant.at/\" rel=\"noopener\">Helloworld-Website</a> öffnen und „Tisch reservieren“ wählen. Der Link führt zum <a href=\"https://www.helloworld-restaurant.at/reservations\" rel=\"noopener\">Reservierungsformular des Restaurants</a>.</li><li>Personenzahl, Datum und Uhrzeit für einen Besuch zwischen 28. Dezember 2026 und 9. Jänner 2027 auswählen. Nur angebotene freie Zeiten verwenden.</li><li>Die Reservierung abschließen und die Bestätigung aufbewahren. Vor dem Termin klären, dass die angekündigte Aktion für eure Buchung gilt.</li><li>Beim Bestellen à la carte wählen, den Rabatt ansprechen und vor dem Bezahlen den Endbetrag prüfen.</li></ol><p>Eine telefonische Buchung ist in der Rabattankündigung nicht als gleichwertiger Einlöseweg bestätigt. Ein Tisch, eine bestimmte Vorlaufzeit oder die Kombination mit anderen Gutscheinen ist ebenfalls nicht zugesagt. Falls das Formular deinen Termin nicht anbietet, frage beim Lokal nach, bevor du mit dem Rabatt planst.</p>"
    ],
    [
      "besuch",
      "Spitalgasse 1A: Öffnungszeiten zum Jahreswechsel prüfen",
      "<p>Das Restaurant liegt in der <strong>Spitalgasse 1A, 1090 Wien</strong>. Die Website nennt regulär <strong>Montag bis Samstag, 11 bis 22 Uhr</strong>, sowie die Telefonnummer <a href=\"tel:+4319251857\">01 9251857</a>. Für Sonntag ist in dieser regulären Angabe keine Öffnung ausgewiesen.</p><p>Der Aktionszeitraum schließt Silvester, Neujahr und den Feiertag am 6. Jänner ein. Daraus folgt keine bestätigte Feiertagsöffnung. Prüfe für deinen konkreten Tag den angebotenen Reservierungstermin und mögliche Sonderzeiten. Auch das Ende am 9. Jänner bedeutet keine Öffnung bis Mitternacht. Weitere lokale Alternativen findest du im <a href=\"alsergrund-1090-wien-angebote.html\">Guide für den Alsergrund</a>.</p>"
    ],
    [
      "quelle",
      "Offizielle Quellen und Stand",
      "<p>Am <time datetime=\"2026-12-17\">17. Dezember 2026</time> den offiziellen Helloworld-Instagrambeitrag samt eingebettetem Text sowie Restaurantwebsite, Reservierungsseite und Speisekarte frisch geprüft. Das von der Website verlinkte Profil bestätigt die Zuordnung zum Lokal. Kein Tisch wurde reserviert, keine Bestellung oder Einlösung durchgeführt.</p><p>Der Rabatt ist bis einschließlich <strong>9. Jänner 2027</strong> angekündigt. Die tatsächliche Verfügbarkeit des Tisches und der Speisen bleibt vorab zu prüfen. Das vorhandene FreeFinder-Bowlfoto ist ein Symbolbild und zeigt kein dokumentiertes Helloworld-Gericht.</p>"
    ]
  ],
  "faqs": [
    [
      "Wann gilt der Helloworld-Rabatt in Wien?",
      "Für Besuche vom 28. Dezember 2026 bis einschließlich 9. Jänner 2027 mit Online-Reservierung über die Restaurantwebsite. Die tatsächliche Öffnung und freie Termine vorher prüfen."
    ],
    [
      "Gibt es die 20 Prozent auch auf Getränke?",
      "Ja, der offizielle Beitrag nennt Speisen und Getränke à la carte. Mittagsmenüs sind ausdrücklich ausgenommen."
    ],
    [
      "Wie viel kosten die beiden Beispiel-Bowls mit Rabatt?",
      "Tofu & Veggies Reisbowl um regulär 9,90 € und Bulgogi Reisbowl um 13,90 € ergeben mit 20 % rechnerisch zusammen 19,04 €. Aktuelle Kartenpreise und Teilnahme beim Bestellen bestätigen."
    ],
    [
      "Gilt eine telefonische Reservierung für die Aktion?",
      "Der Beitrag verlangt Online-Reservierungen über helloworld-restaurant.at. Eine telefonische Reservierung ist darin nicht als gleichwertiger Rabattnachweis bestätigt."
    ]
  ],
  "related": [
    [
      "Alsergrund: lokale Angebote",
      "alsergrund-1090-wien-angebote.html"
    ],
    [
      "Günstig essen nach Wiener Bezirk",
      "guenstig-essen-wien.html"
    ],
    [
      "Restaurant-Gutscheine in Wien",
      "restaurant-gutscheine-wien.html"
    ]
  ]
},
  decemberGuide({
    slug: 'dermann-coca-cola-weihnachtstruck-wien-liesing', topic: 'freizeit', expires: '2026-12-18T23:59:59+01:00',
    title: 'Coca-Cola Weihnachtstruck Wien: DerMann am 18.12.',
    meta: 'Der Coca-Cola Weihnachtstruck kommt am 18. Dezember 2026 ab 16 Uhr zu DerMann in Wien-Liesing. Adresse, 4+1 auf Bällchen und Tipps für Familien.',
    eyebrow: '1230 Wien · Freitag, 18. Dezember',
    intro: 'Am Freitag hält der Coca-Cola Weihnachtstruck bei DerMann in der Perfektastraße 100. Wer den Ausflug mit einer Jause verbinden möchte, bekommt beim Kauf von vier Topfen- oder Nougatbällchen ein fünftes dazu.',
    sections: [
      ['angebot', 'Wann und wo steht der Weihnachtstruck in Wien?', '<p>In der <strong>Perfektastraße 100, 1230 Wien</strong>, ist der Truck am 18. Dezember 2026 ab 16 Uhr angekündigt. Plane den Besuch für diesen Standort und nicht für eine andere DerMann-Filiale. Eine gesonderte Ankunftszeit oder eine verlässliche Endzeit nennt die Bäckerei im Beitrag nicht. Für einen späten Abstecher frag deshalb am besten vorher nach.</p>'],
      ['bedingungen', 'Fünf Bällchen kaufen und vier bezahlen', '<p>Zur Wahl stehen Topfen- und Nougatbällchen. Bei fünf gleich teuren Stück sparst du mit der Aktion ein Fünftel gegenüber dem Kauf von fünf einzelnen. Wenn ihr verschiedene Sorten wollt, fragt zuerst, ob ihr die vier gekauften Stück mischen dürft. Ein Europreis steht in der Ankündigung nicht.</p><p>Auch Punsch und Zimtschnecken sind angekündigt, gehören aber nicht zum 4+1-Angebot. Die Ankündigung knüpft nur das fünfte Bällchen an den Einkauf.</p>'],
      ['quelle', 'Quelle und Stand', '<p><a href="https://www.instagram.com/reel/Dgkzm5FifCv/" rel="noopener" data-track="deal_outbound">Ankündigung von DerMann</a>. Die Angaben zur Jause stammen aus dem gespeicherten Beitrag vom 5. Dezember. <a href="https://www.coca-cola.com/at/de/legal/teilnahmebedingungen-dermann" rel="noopener">Coca-Cola Österreich</a> bestätigt Datum und Adresse des Stopps. Das dort beschriebene Gewinnspiel ist eine eigene Aktion.</p>'],
    ],
    faqs: [
      ['Gilt 4+1 in allen Filialen?', 'Der Hinweis bezieht sich auf den Truck-Stopp in Liesing. Für andere Filialen ist die Aktion damit nicht belegt.'],
      ['Gibt es den Punsch gratis?', 'Ein Gratisgetränk wird in der Ankündigung nicht zugesagt.'],
    ],
    related: [['Liesing entdecken', 'liesing-1230-wien-angebote.html'], ['Gratis-Tipps fürs Wochenende', 'gratis-wien-wochenende.html']],
  }),
  decemberGuide({
    slug: 'topf-deckel-fleischmarkt-gratis-suppe-wien', topic: 'essen', expires: '2026-12-18T15:00:00+01:00',
    title: 'Topf & Deckel Wien: gratis Suppe oder Getränk zum Lunch',
    meta: 'Lunch am Fleischmarkt 28, 1010 Wien: Bei Topf & Deckel gibt es zur Hauptspeise bis 18. Dezember eine Suppe oder ein Getränk gratis. Zeiten und Bedingungen.',
    eyebrow: '1010 Wien · Mittagspause',
    intro: 'Bei Topf & Deckel am Fleischmarkt bekommst du zu deiner Hauptspeise eine Suppe oder ein Getränk dazu. Die Eröffnungsaktion gilt nur in dieser Filiale und endet mit dem Mittagsgeschäft am Freitag, 18. Dezember 2026.',
    sections: [
      ['angebot', 'Lunch zwischen Schwedenplatz und Stubentor', '<p>Die neue Filiale liegt am <strong>Fleischmarkt 28, 1010 Wien</strong>. Vom Schwedenplatz sind es laut Betreiber rund drei Gehminuten. Geöffnet ist für das Mittagessen von Montag bis Freitag, 11 bis 15 Uhr. Am Donnerstag, 17. Dezember, und Freitag, 18. Dezember, kannst du die Aktion noch nutzen.</p>'],
      ['bedingungen', 'Was du an der Theke bestellst', '<p>Wähle zuerst ein Hauptgericht von der wechselnden Tageskarte. Sag beim Bestellen, welche Zugabe du möchtest. Für eine warme Vorspeise nimmst du die Suppe, für ein schnelles Essen zum Mitnehmen bietet sich das Getränk an. Prüfe vor dem Bezahlen, dass nur das Hauptgericht und deine weiteren Extras berechnet werden.</p><p>Der Preis hängt von deiner Hauptspeise ab. Es gibt keinen pauschalen Menüpreis für die Eröffnung und keine Zusage, dass du beide Extras kostenlos erhältst. Welche Getränke dazugehören, fragst du am besten direkt an der Ausgabe.</p>'],
      ['quelle', 'Quelle und Stand', '<p><a href="https://topfdeckel.at/standorte/fleischmarkt" rel="noopener" data-track="deal_outbound">Filialseite von Topf &amp; Deckel</a>. Adresse, Öffnungszeiten, Zugabe und letzter Aktionstag stehen auf der Seite des Standorts. Der Newsletter-Vorteil ist davon getrennt.</p>'],
    ],
    faqs: [
      ['Gilt die Aktion auch in der Schottengasse?', 'Nein. Die Eröffnungsaktion gilt ausdrücklich nur am Fleischmarkt.'],
      ['Kann ich die Gratis-Suppe online auswählen?', 'Onlinebestellung ist möglich. Ob die Zugabe bei Abholung oder Lieferung automatisch enthalten ist, bestätigt die Filialseite nicht.'],
    ],
    related: [['Mehr Angebote im 1. Bezirk', 'innere-stadt-1010-wien-angebote.html'], ['Mittagessen unter 10 €', 'guenstig-essen-wien.html']],
  }),
  decemberGuide({
    slug: 'nuje-mittagsmenue-espresso-1-euro-wien', topic: 'kaffee', expires: '2026-12-18T14:00:00+01:00',
    title: 'Nuje Wien: Espresso um 1 € zum Mittagsmenü in Penzing',
    meta: 'Nuje in 1140 Wien: Mittagsmenü vom 14. bis 18. Dezember 2026 ab 11,90 € plus Espresso um 1 €. Preise für Donnerstag und Freitag, Uhrzeit und Adresse.',
    eyebrow: '1140 Wien · Italienische Mittagspause',
    intro: 'Beim italienischen Mittagessen in der Märzstraße kostet der Espresso diese Woche einen Euro zusätzlich. Wer am Freitag kommt, zahlt für das Menü mehr als am Donnerstag. Hier sind die Gesamtpreise für beide Tage.',
    sections: [
      ['angebot', 'Wo und wann läuft das Mittagsmenü?', '<p>Nuje nennt die <strong>Märzstraße 138, 1140 Wien</strong>, und ein Zeitfenster von 11:30 bis 14 Uhr. Die Wochenkarte gilt von Montag, 14. Dezember, bis Freitag, 18. Dezember 2026. Für das Wochenende oder die Woche darauf lässt sich daraus kein Preis ableiten.</p>'],
      ['bedingungen', 'Menü mit Kaffee: 12,90 € oder 13,90 €', '<p><strong>Montag bis Donnerstag:</strong> 11,90 € für das Menü plus 1 € für den Espresso ergeben 12,90 €. <strong>Freitag:</strong> 12,90 € für das Menü und 1 € für den Kaffee ergeben 13,90 €. Der Freitagsaufschlag betrifft das Essen, nicht den Espresso.</p><p>Die kleine hausgemachte Limonade steht mit 1,90 € in der Ankündigung. Nimmst du beides zum Essen, kommst du am Donnerstag auf 14,80 € und am Freitag auf 15,80 €. Schau vor der Bestellung nach, welches Gericht heute auf der Wochenkarte steht.</p>'],
      ['quelle', 'Quelle und Stand', '<p><a href="https://www.instagram.com/p/Dg5uXzcCKkG/" rel="noopener" data-track="deal_outbound">Wochenmenü von Nuje</a>. Grundlage ist die bei FreeFinder gespeicherte Wochenankündigung vom 13. Dezember. Die Summen sind aus den dort genannten Einzelpreisen berechnet.</p>'],
    ],
    faqs: [
      ['Kostet ein Espresso allein ebenfalls 1 €?', 'Die Preisangabe steht beim Wochenmenü. Ein eigener Ein-Euro-Tarif außerhalb der Mittagszeit ist nicht bestätigt.'],
      ['Was kostet das Essen am Freitag ohne Kaffee?', 'Für Freitag, 18. Dezember, ist das Mittagsmenü mit 12,90 € angekündigt.'],
    ],
    related: [['Mehr in Penzing', 'penzing-1140-wien-angebote.html'], ['Gratis Kaffee in Wien', 'gratis-kaffee-wien.html']],
  }),
  decemberGuide({
    slug: 'freiherz-wien-kinder-essen-gratis-sonntag', topic: 'essen', expires: '2026-12-27T17:00:00+01:00',
    title: 'Freiherz Wien: Kinder essen sonntags gratis am Campus',
    meta: 'Kinder bis 12 essen im Freiherz am Uni-Campus Wien am 20. und 27. Dezember von 12 bis 17 Uhr gratis mit. Was Begleitpersonen bestellen müssen.',
    eyebrow: '1090 Wien · Familienessen',
    intro: 'Am 20. und 27. Dezember 2026 gibt es im Freiherz am Wiener Uni-Campus eine Kinderspeise pro Kind bis zwölf Jahre kostenlos. Die Begleitpersonen müssen ebenfalls etwas zu essen bestellen.',
    sections: [
      ['angebot', 'Die beiden Sonntage im Dezember', '<p>Das Freiherz liegt im <strong>Hof 1 am Campus der Universität Wien, Alser Straße 4, 1090 Wien</strong>. Das Zeitfenster für den Familientag ist jeweils von 12 bis 17 Uhr. Für den 20. Dezember bietet sich ein Mittagessen vor dem Adventspaziergang an. Der 27. Dezember liegt bereits nach Weihnachten, aber noch im angekündigten Zeitraum bis Monatsende. Kläre für die Feiertagswoche vorab, ob das Lokal regulär geöffnet hat.</p>'],
      ['bedingungen', 'Was zählt als kostenlose Kinderspeise?', '<p>Die Ankündigung spricht von einer Kinderspeise pro Kind, nicht von einem beliebigen Gericht der Erwachsenenkarte. Lass dir beim Bestellen zeigen, welche Gerichte dazugehören. Getränke und Nachspeisen sind nicht ausdrücklich eingeschlossen.</p><p>Bei zwei Kindern im passenden Alter sieht die Ankündigung je eine Kinderspeise vor. Wie viele erwachsene Begleitpersonen bei größeren Gruppen mitbestellen müssen, ist nicht näher beschrieben. Frag deshalb bei der Reservierung nach und gib die Zahl der Kinder gleich an.</p>'],
      ['quelle', 'Quelle und Stand', '<p><a href="https://www.instagram.com/p/DgfikGWMXMf/" rel="noopener" data-track="deal_outbound">Familientag im Freiherz</a>. Grundlage ist die gespeicherte Ankündigung des Lokals vom 3. Dezember. Sie nennt alle Sonntage bis Ende Dezember, keine Verlängerung für Jänner.</p>'],
    ],
    faqs: [
      ['Reicht ein Kaffee für die Begleitung?', 'Nein. Laut Ankündigung sollen die Begleitpersonen ebenfalls Speisen bestellen.'],
      ['Gilt das auch für Zwölfjährige?', 'Angekündigt ist die Aktion für Kinder bis einschließlich zwölf Jahre.'],
    ],
    related: [['Alsergrund mit Kindern', 'alsergrund-1090-wien-angebote.html'], ['Kindergerichte in Kagran', 'napoleon-kinder-happy-hour-wien.html']],
  }),
  decemberGuide({
    slug: 'vamos-doener-wien-20-prozent-schwedenplatz', topic: 'essen', expires: '2027-01-31T23:59:59+01:00',
    title: 'Vamos Döner Wien: 20 % Rabatt am Franz-Josefs-Kai',
    meta: '20 % bei Vamos Döner nahe Schwedenplatz in 1010 Wien bis Ende Jänner 2027: Adresse, Rechenbeispiele und was vor der Bestellung zu klären ist.',
    eyebrow: '1010 Wien · Döner am Schwedenplatz',
    intro: 'Bei Vamos Döner am Franz-Josefs-Kai 27 sind bis Ende Jänner 20 Prozent Rabatt angekündigt. Anders als bei einem Schülerangebot richtet sich die Aktion laut Beitrag auch an Gäste ohne Ausweis für Schule oder Uni.',
    sections: [
      ['angebot', 'Wer bekommt die 20 Prozent?', '<p>Die Ankündigung nennt Mitarbeitende, Studierende und Gäste ausdrücklich. Sie bezieht sich auf den Besuch bei <strong>Vamos Döner, Franz-Josefs-Kai 27, 1010 Wien</strong>. Wer am Schwedenplatz unterwegs ist, kann vor Ort nach dem Rabatt fragen. Ein Code oder eine bestimmte Uhrzeit steht nicht im Beitrag.</p>'],
      ['bedingungen', 'So rechnest du den Preis an der Theke nach', '<p>Teile den regulären Betrag durch fünf: Das ist deine Ersparnis. Bei einer rabattfähigen Bestellung um 7,50 € sind das 1,50 € weniger, du zahlst also 6 €. Bei 10 € wären es 8 €. Das sind Rechenbeispiele, keine abgelesenen Menüpreise.</p><p>Bestellst du zusätzlich ein Getränk oder ein Menü, kläre vorher, welche Positionen zählen. Ein Abschlag auf den Besuch ist keine Bestätigung für die Preise bei einem Lieferdienst. Wenn du zwischen zwei Angeboten wählst, vergleiche den Endpreis für dieselbe Bestellung.</p>'],
      ['quelle', 'Quelle und Stand', '<p><a href="https://www.instagram.com/reel/DgiRNpSR4SP/" rel="noopener" data-track="deal_outbound">Ankündigung zu Vamos Döner</a>. Adresse, Prozentsatz und Zeitraum stammen aus dem bei FreeFinder gespeicherten Beitrag vom 4. Dezember 2026. Die genaue Produktauswahl wurde nicht vor Ort geprüft.</p>'],
    ],
    faqs: [
      ['Brauche ich einen Studierendenausweis?', 'Die Ankündigung schließt ausdrücklich auch andere Gäste ein.'],
      ['Bis wann ist der Rabatt angekündigt?', 'Im Dezember-Beitrag steht Ende Jänner, also der 31. Jänner 2027. Eine Verlängerung ist nicht bestätigt.'],
    ],
    related: [['Günstiger Döner in Wien', 'guenstig-doener-wien.html'], ['Weitere Angebote in 1010', 'innere-stadt-1010-wien-angebote.html']],
  }),
  decemberGuide({
    slug: 'schueler-doener-waehringer-strasse-1090-wien', topic: 'essen',
    title: 'Schüler-Döner in 1090 Wien: 4,95 € ab 14 Uhr',
    meta: 'Währinger Straße 9: Hühner-Döner um 4,95 € oder Steak-Döner um 5,95 € für Schüler, die dem Account folgen. Uhrzeit und Bedingungen der Weihnachtsaktion.',
    eyebrow: '1090 Wien · Weihnachtsaktion',
    intro: 'Nach der Schule noch einen Döner holen? In der Währinger Straße 9 sind ab 14 Uhr zwei Schülerpreise angekündigt. Dafür reicht es nicht, zur richtigen Uhrzeit vorbeizukommen: Du musst auch dem Account der Aktion folgen.',
    sections: [
      ['angebot', 'Zwei Dönerpreise in der Währinger Straße', '<p><strong>Hühner-Döner: 4,95 €. Steak-Döner: 5,95 €.</strong> Für einen Euro Aufpreis kannst du also die Steak-Variante nehmen. Wenn ihr zu zweit je einen unterschiedlichen Döner bestellt und beide die Voraussetzungen erfüllt, zahlt ihr zusammen 10,90 €. Ein Getränk ist nicht als Teil des Preises genannt.</p>'],
      ['bedingungen', 'Was du vor dem Besuch prüfen solltest', '<p>Öffne den verlinkten Originalbeitrag und prüfe, ob der Anbieter die Weihnachtsaktion noch anbietet. Ein letzter Aktionstag und die genauen Wochentage fehlen. Die Adresse lautet <strong>Währinger Straße 9, 1090 Wien</strong>. Die Uhrzeit ab 14 Uhr ist der Beginn des Schülerpreises, keine Angabe zur Öffnungszeit des Lokals.</p><p>Halte das Profil und vorsichtshalber deinen Schülerausweis bereit. Welche Form des Nachweises verlangt wird, geht aus der Ankündigung nicht hervor. Kläre vor dem Bestellen, ob du den Preis bekommst.</p>'],
      ['quelle', 'Quelle und Stand', '<p><a href="https://www.instagram.com/reel/DhAdRYdN02-/" rel="noopener" data-track="deal_outbound">Originalbeitrag zur Schüleraktion</a>. Bei FreeFinder liegt die Ankündigung vom 16. Dezember 2026 vor. Die Weihnachtsaktion hat kein bestätigtes Enddatum. Frag vor einem längeren Anfahrtsweg nach, ob sie noch läuft.</p>'],
    ],
    faqs: [
      ['Gilt der Dönerpreis auch für Studierende?', 'Genannt sind Schülerinnen und Schüler. Eine Ausweitung auf Studierende ist nicht bestätigt.'],
      ['Muss ich dem Account folgen?', 'Ja, die Ankündigung nennt das Folgen ausdrücklich als Voraussetzung.'],
    ],
    related: [['Dönerpreise in Wien vergleichen', 'guenstig-doener-wien.html'], ['Weitere Schülerangebote bei Smash King', 'smash-king-schueler-dueruem-wien-favoriten.html']],
  }),
  decemberGuide({
    slug: 'griessinger-wien-griessbrei-mini-bowls', topic: 'essen',
    title: 'Grießinger Wien: 3 Mini-Bowls Grießbrei um 9,90 €',
    meta: 'Grießbrei in der Heinestraße 3 in Wien-Leopoldstadt: drei Mini-Bowls um 9,90 € oder eine um 3,50 € im Schülerangebot. Was sich für wen lohnt.',
    eyebrow: '1020 Wien · Süßes in der Leopoldstadt',
    intro: 'Wer bei Grießinger erstmals verschiedene kleine Portionen Grießbrei probieren will, findet in einer Wiener Gastro-Empfehlung zwei Preisangaben. Das Dreierset kostet demnach 9,90 €, die einzelne Mini-Bowl für Schülerinnen und Schüler 3,50 €.',
    sections: [
      ['angebot', 'Einzeln probieren oder das Dreierset nehmen?', '<p>Die Adresse aus dem Beitrag ist <strong>Heinestraße 3, 1020 Wien</strong>. Beim Tasting verteilen sich die 9,90 € auf drei Mini-Bowls. Das macht 3,30 € pro Portion. Ob ihr die Sorten frei zusammenstellen oder das Set teilen könnt, solltet ihr vor der Bestellung fragen.</p>'],
      ['bedingungen', 'Wann die Schüleraktion günstiger ist', '<p>Wer nur eine Portion möchte und für den Schülerpreis infrage kommt, zahlt 3,50 € und gibt damit 6,40 € weniger aus als für das Set. Drei einzelne Schülerportionen würden rechnerisch 10,50 € kosten. Für dieselbe Zahl an Portionen liegt der Unterschied also bei 60 Cent.</p><p>Der Vergleich gilt für Mini-Bowls. Für eine große Schüssel, besondere Toppings oder Getränke sind keine Preise belegt. Frag an der Theke nach der heutigen Auswahl und danach, welcher Nachweis für die Schüleraktion zählt.</p>'],
      ['quelle', 'Quelle und Stand', '<p><a href="https://www.instagram.com/reel/DhAZ9L8okCH/" rel="noopener" data-track="deal_outbound">Gastro-Empfehlung zu Grießinger</a>. Quelle ist eine gespeicherte Empfehlung vom 16. Dezember 2026, keine offizielle Preisliste. Es gibt keine bestätigte Laufzeit. Der Beitrag nennt das Profil griessinger.official.</p>'],
    ],
    faqs: [
      ['Sind 9,90 € der Preis pro Bowl?', 'Nein, die Empfehlung nennt 9,90 € für drei Mini-Bowls zusammen.'],
      ['Ist das ein dauerhafter Menüpreis?', 'Dazu fehlt eine Bestätigung des Lokals. Prüfe vor dem Besuch die aktuelle Karte.'],
    ],
    related: [['Leopoldstadt entdecken', 'leopoldstadt-1020-wien-angebote.html'], ['Frühstück in Wien', 'guenstig-fruehstuecken-wien.html']],
  }),
  decemberGuide({
    slug: 'hitomi-naschmarkt-1plus1-lachsmaki-wien', topic: 'essen', expires: '2026-12-31T23:59:59+01:00',
    title: 'Hitomi Naschmarkt Wien: 1+1 Lachsmaki im Dezember',
    meta: 'Sushi in 1040 Wien: 1+1 auf Lachsmaki bei Hitomi am Naschmarkt und 20 % auf drei weitere Gerichte. Welche Portionen im Dezember angekündigt sind.',
    eyebrow: '1040 Wien · Sushi am Naschmarkt',
    intro: 'Bei Hitomi am Naschmarkt sind im Dezember 2026 zwei unterschiedliche Aktionen angekündigt: ein zweites Lachsmaki-Set dazu oder 20 Prozent Rabatt auf ausgewählte andere Gerichte. Entscheidend ist, was du bestellst.',
    sections: [
      ['angebot', 'Lachsmaki: sechs oder zwölf Stück?', '<p>Der Beitrag nennt für die 1+1-Aktion die Größen <strong>sechs und zwölf Stück</strong>. Bei zwei gleich großen Sechserportionen wären es insgesamt zwölf Maki. Bei zwei Zwölferportionen wären es 24. Ob unterschiedliche Portionen kombiniert werden dürfen, ist nicht angegeben. Frag daher vor dem Bestellen nach der zweiten Portion und dem Gesamtpreis.</p>'],
      ['bedingungen', 'Drei Gerichte mit 20 Prozent Rabatt', '<p>Die Ankündigung nennt die Peking-Enten-Rolle, die Crispy Salmon Rolle und Chili Chicken. Bei einem regulären Preis von beispielsweise 10 € würdest du mit 20 % Rabatt 8 € zahlen. Die 10 € sind nur ein Rechenbeispiel. Ein Rabatt auf das gesamte Sushi-Sortiment ist nicht angekündigt.</p><p>Geh zur <strong>Rechten Wienzeile 1B, 1040 Wien</strong>. Diese Aktion am Naschmarkt ist nicht der Gutschein für das andere Hitomi-Lokal am Julius-Tandler-Platz. Für eine Lieferung oder eine Kombination beider Aktionen liegt keine Zusage vor.</p>'],
      ['quelle', 'Quelle und Stand', '<p><a href="https://www.instagram.com/reel/Dgc9X7EIA5Q/" rel="noopener" data-track="deal_outbound">Dezember-Beitrag zu Hitomi Naschmarkt</a>. Grundlage ist die bei FreeFinder gespeicherte Gastro-Empfehlung vom 2. Dezember. Konkrete Feiertagsöffnungszeiten und Preise der Speisekarte sind nicht bestätigt.</p>'],
    ],
    faqs: [
      ['Gilt 1+1 auch für die Crispy Salmon Rolle?', 'Für die Rolle nennt der Beitrag 20 Prozent. Die 1+1-Angabe bezieht sich auf Lachsmaki.'],
      ['Brauche ich einen Rabattcode?', 'Im Beitrag ist keiner angegeben. Frag vor dem Bestellen nach den Dezemberangeboten.'],
    ],
    related: [['Weitere 1+1-Angebote', 'eins-plus-eins-wien.html'], ['Mehr in Wieden', 'wieden-1040-wien-angebote.html']],
  }),
  decemberGuide({
    slug: 'schmankerl-braeu-backhuhn-990-wien-simmering', topic: 'essen',
    title: 'Backhuhn um 9,90 € im Schmankerl-Bräu Wien Simmering',
    meta: 'Ein halbes Backhuhn mit Salat um 9,90 € im HUMA ELEVEN, 1110 Wien. Wann die Aktion im Schmankerl-Bräu beginnt und wann die Küche schließt.',
    eyebrow: '1110 Wien · Abendessen unter zehn Euro',
    intro: 'Im Schmankerl-Bräu im HUMA ELEVEN kostet ein halbes Backhuhn mit Salat 9,90 €. Das Angebot beginnt von Montag bis Samstag um 16 Uhr. Wie spät du noch bestellen kannst, hängt vom Wochentag ab.',
    sections: [
      ['angebot', 'Wann gibt es das halbe Backhuhn?', '<p><strong>Montag bis Freitag:</strong> Das Lokal nennt 21 Uhr als Sperrstunde. Die Küche schließt eine Stunde früher, also um 20 Uhr. <strong>Am Samstag</strong> endet der Restaurantbetrieb um 20 Uhr und die Küche um 19 Uhr. Komm mit etwas Vorlauf, damit du noch in Ruhe bestellen kannst. Für Sonntag ist kein Aktionspreis angekündigt.</p>'],
      ['bedingungen', 'Was kostet das Essen für zwei?', '<p>Die Adresse ist <strong>Landwehrstraße 6, 1110 Wien</strong>. Wer hier nach dem Einkaufen im HUMA ELEVEN zu zweit je eine Aktionsportion bestellt, kommt auf 19,80 €. Der Salat ist dabei. Getränke oder eine zusätzliche Beilage sind in dieser Rechnung nicht enthalten.</p><p>Auf der Aktionsseite steht kein Gutscheincode. Bestell ausdrücklich das halbe Backhuhn zum Abendpreis. Das Lokal bewirbt daneben einen Menüpass. Ob eine Backhuhn-Bestellung dafür zählt, solltest du separat erfragen.</p>'],
      ['quelle', 'Quelle und Stand', '<p><a href="https://schmankerlbraeu.at/pages/himmlisch-guat_aktionen.html" rel="noopener" data-track="deal_outbound">Aktionsseite des Schmankerl-Bräu</a>. Preis, Salat, Wochentage und Küchenschluss stehen auf der Restaurantseite. Ein Enddatum ist dort nicht angegeben. An Feiertagen vorher die Öffnung prüfen.</p>'],
    ],
    faqs: [
      ['Gilt der Preis schon zu Mittag?', 'Nein. Die Aktion beginnt laut Restaurant um 16 Uhr.'],
      ['Kann ich am Samstag um 19:30 Uhr noch bestellen?', 'Laut den veröffentlichten Zeiten schließt die Küche samstags schon um 19 Uhr.'],
    ],
    related: [['Mehr Tipps in Simmering', 'simmering-1110-wien-angebote.html'], ['Günstig essen in Wien', 'guenstig-essen-wien.html']],
  }),
  decemberGuide({
    slug: 'napoleon-gratis-kaffee-querfeld-bonusclub-wien', topic: 'kaffee',
    title: 'Gratis Kaffee im Napoleon Wien? So geht der Bonusclub',
    meta: 'Gratis Kaffee in Kagran: Was Napoleon zum Querfeld Bonusclub sagt, wie viele Punkte Kaffee kostet und wie du vor der Bestellung deinen Vorteil prüfst.',
    eyebrow: '1220 Wien · Querfeld Bonusclub',
    intro: 'Das Gasthaus Napoleon wirbt für einen Gratiskaffee mit der Querfeld-App. Wer dafür extra zum Kagraner Platz fährt, sollte vorher in der App nachsehen: Auf der Bonusclub-Seite stehen auch reguläre Kaffeeprämien, für die du Punkte brauchst.',
    sections: [
      ['angebot', 'Welche Kaffeeprämien gibt es in Kagran?', '<p>Im <strong>Gasthaus Napoleon, Kagraner Platz 33, 1220 Wien</strong>, kannst du die digitale Kundenkarte des Querfeld Bonusclubs nutzen. Für einen Standardkaffee nennt der Club 180 Punkte. Für einen Spezialkaffee stehen 270 Punkte in der Übersicht. Der Unterschied beträgt also 90 Punkte. Welche konkrete Kaffeesorte in welche Kategorie fällt, klärst du am besten vor der Bestellung.</p>'],
      ['bedingungen', 'Erst die App prüfen, dann bestellen', '<p>Öffne in der App deine persönliche Vorteilsübersicht. Ist dort ein Gratiskaffee mit eigenen Bedingungen zu sehen, prüfe zuerst Gültigkeitsfrist und teilnehmende Standorte. Findest du nur die Punkteprämien, vergleiche sie mit deinem Guthaben. Ein bloßer Download belegt noch keinen einlösbaren Gutschein.</p><p>Zeig die digitale Karte vor dem Bezahlen und sag dazu, welchen Vorteil du nutzen möchtest. Falls du einen Kaffee mit einem Essen kombinierst, frag vorher, ob weitere Aktionen gleichzeitig gelten.</p>'],
      ['quelle', 'Quelle und Stand', '<p><a href="https://www.napoleon.wien/" rel="noopener" data-track="deal_outbound">Gasthaus Napoleon</a>. Die Startseite bewirbt den Kaffee. Auf der <a href="https://www.napoleon.wien/der-querfeld-bonusclub/" rel="noopener">Bonusclub-Seite</a> sind die beiden Punktestufen veröffentlicht. Ein persönliches Konto wurde nicht getestet.</p>'],
    ],
    faqs: [
      ['Ist der erste Kaffee automatisch kostenlos?', 'Das ist nicht eindeutig bestätigt. Verlass dich auf den konkreten Vorteil in deinem Konto oder die Auskunft des Lokals.'],
      ['Kann ich Punkte auch in anderen Lokalen sammeln?', 'Die Familie Querfeld beschreibt den Bonusclub als gemeinsames Programm ihrer Betriebe. Für einzelne Prämien gelten die Angaben in der App.'],
    ],
    related: [['Kostenloser Kaffee in Wien', 'gratis-kaffee-wien.html'], ['Kindergerichte im Napoleon', 'napoleon-kinder-happy-hour-wien.html']],
  }),
  decemberGuide({
    slug: 'noodle-king-magenta-moments-fruehlingsrollen-wien', topic: 'essen', expires: '2027-01-31T23:59:59+01:00',
    title: 'Noodle King Wien: 6 Mini-Frühlingsrollen mit Magenta',
    meta: 'Magenta Moments bei Noodle King: Sechs Mini-Frühlingsrollen gratis ab 10 € laut Community-Hinweis. So prüfst du Gutschein, Filiale und Einlösung vor Ort.',
    eyebrow: 'Wien · Magenta Moments',
    intro: 'Bei Noodle King soll es mit einem Magenta-Moments-Gutschein sechs Mini-Frühlingsrollen zu einer Bestellung ab 10 € geben. Der Hinweis kommt aus der Community. Entscheidend ist, ob der passende Gutschein in deinem Konto tatsächlich verfügbar ist.',
    sections: [
      ['angebot', 'Wo findest du den Gutschein?', '<p>Öffne vor dem Losgehen Magenta Moments in der Mein-Magenta-App und suche nach Noodle King. Vergleiche den Namen, den Mindestbestellwert und die Liste der teilnehmenden Standorte mit deiner Filiale in Wien. Ist der Gutschein bei dir nicht sichtbar, plane die Gratisbeilage nicht ein. Ein Screenshot des Community-Beitrags ersetzt den Gutschein nicht.</p>'],
      ['bedingungen', 'Wann du den Mindestbestellwert erreichst', '<p>Laut Aktionshinweis liegt die Grenze bei <strong>10 €</strong>. Eine Bestellung um 9,90 € bleibt zehn Cent darunter. Frag vor dem Kauf, ob zum Beispiel Getränke oder andere Aktionen zum Mindestwert zählen. Zeige den Gutschein vor dem Bezahlen und beachte die Hinweise zur Aktivierung an der Kassa.</p><p>Die sechs kleinen Rollen sind eine Zugabe zum Einkauf. Es gibt keinen Abzug von zehn Euro auf die Rechnung. Eine zusätzliche Bestellung nur für die Beilage lohnt sich vor allem dann, wenn du das Extra ohnehin möchtest.</p>'],
      ['quelle', 'Quelle und Stand', '<p><a href="https://www.preisjaeger.at/deals/noodle-king-magentakunden-371850" rel="noopener" data-track="deal_outbound">Community-Hinweis bei Preisjäger</a>. Der Eintrag beschreibt die Vor-Ort-Einlösung. Eine öffentliche Bestätigung für jede Wiener Filiale liegt nicht vor. Das Angebot ist keine allgemeine Aktion für alle Gäste. <a href="https://www.magenta.at/magenta-moments" rel="noopener">Magenta</a> erklärt den Weg zur persönlichen Gutscheinübersicht.</p>'],
    ],
    faqs: [
      ['Gilt der Gutschein bei Lieferung?', 'Der veröffentlichte Hinweis nennt ausschließlich die Einlösung vor Ort.'],
      ['Wie lange gilt die Aktion?', 'Der Preisjäger-Eintrag nennt den 31. Jänner 2027. Die persönliche Gültigkeit und Verfügbarkeit in der App können abweichen.'],
    ],
    related: [['App-Gutscheine in Wien', 'app-gutscheine-wien.html'], ['Gratis Essen in Wien', 'gratis-essen-wien.html']],
  }),
  decemberGuide({
    slug: 'ryanair-fluege-ab-wien-jaenner-februar-2027', topic: 'ratgeber', expires: '2027-02-10T00:00:00+01:00',
    title: 'Ryanair ab Wien: 15 Reiseideen für Jänner und Februar 2027',
    meta: 'Flüge ab Wien für zwei bis sechs Nächte im Winter 2027. Vergleiche 15 Hin- und Rückflugtermine von Rom bis Barcelona direkt bei Ryanair.',
    eyebrow: 'Reiseplanung · Abflug Wien-Schwechat',
    intro: 'Zwei Nächte in Rom oder sechs in Madrid? Hier findest du 15 Datumspaare aus der FreeFinder-Flugsuche. Die Links führen zur Preisabfrage für eine erwachsene Person ab Wien. Es sind Reiseideen, keine bestätigten Flugpreise.',
    sections: [
      ['jaenner', 'Kurztrips ab Wien im Jänner 2027', '<p>Für zwei Nächte bieten sich Rom und Alicante vom 14. bis 16. Jänner an. Wer lieber Freitag bis Montag verreist, kann für Krakau den 15. bis 18. Jänner prüfen. Die Rückreise aus Mailand fällt schon in den Februar.</p>' + winterFlightTable('2027-01')],
      ['februar', 'Flugtermine für Februar 2027', '<p>Dublin ist mit zwei Nächten der kürzeste Vorschlag. Für Zypern stehen zwei unterschiedliche Flughäfen zur Wahl: Paphos mit vier und Larnaka mit fünf Nächten. Vergleiche die Fahrtzeit zur Unterkunft vor der Buchung.</p>' + winterFlightTable('2027-02')],
      ['kosten', 'Wie viel kostet der Kurztrip tatsächlich?', '<p>Wähle in der Tabelle dein Ziel und kontrolliere beide Flughäfen, Daten und Flugzeiten. Öffnet sich nur die allgemeine Suche, trage die Daten von Hand ein. Addiere zum Preis für Hin- und Rückflug dein Gepäck, die Transfers an beiden Enden und die Übernachtungen. Bei zwei Nächten kann eine späte Ankunft und ein früher Rückflug einen ganzen Tag vor Ort kosten.</p><p>Quelle: FreeFinder-Flugtipps vom 16. Dezember 2026. Die verlinkten Suchen bei <a href="https://www.ryanair.com/" rel="noopener">Ryanair</a> sind keine Reservierungen. Die zuvor angezeigten Tarife ließen sich nicht als aktuelle Buchungspreise bestätigen.</p>'],
    ],
    faqs: [
      ['Wo starte ich?', 'Alle Suchen beginnen in Wien-Schwechat (VIE) und enthalten einen Rückflug nach Wien.'],
      ['Sind die Flugplätze verfügbar?', 'Die Verfügbarkeit siehst du erst bei der jeweiligen Abfrage. Buchbare Plätze und Preise können sich jederzeit ändern.'],
    ],
    related: [['Kostenlose Freizeitangebote in Wien', 'kostenlose-freizeitangebote-wien.html'], ['Gutscheine in Wien', 'gutscheine-wien.html']],
  }),
  {
    slug: 'adventmarkt-remise-wien-gratis', topic: 'freizeit',
    title: 'Adventmarkt Remise Wien: 18.–20. Dezember gratis',
    meta: 'Adventmarkt in der Remise, 1030 Wien: letzter Termin vom 18. bis 20. Dezember 2026. Zeiten, Gratis-Rätselrallye, Werkstatt und Anfahrt.',
    eyebrow: 'Advent · 18.–20. Dezember 2026 · 1030 Wien',
    headline: 'Adventmarkt Remise Wien: Gratis-Tipps fürs letzte Wochenende',
    intro: 'Zwischen alten Wiener Straßenbahnen gibt es vom 18. bis 20. Dezember die letzte Gelegenheit für den Adventmarkt 2026 in der Remise. Der Marktbesuch ist kostenlos. Für Familien gibt es eine Rätselrallye und am Samstag eine kostenlose Öffi-Werkstatt.',
    published: '2026-12-16', publishedLabel: '16. Dezember 2026', modified: '2026-12-16', modifiedLabel: '16. Dezember 2026',
    expires: '2026-12-20T21:00:00+01:00', cardLinkLabel: 'Programm und Gratis-Angebote lesen',
    image: '/assets/blog/photos/remise-wien.jpg', imageWidth: 1200, imageHeight: 630,
    imageAlt: 'Historische Straßenbahn im Außengelände des Verkehrsmuseums Remise in Wien',
    sections: [
      ['oeffnungszeiten', 'Öffnungszeiten und Anfahrt zur Remise', `<p><strong>Freitag, 18., bis Sonntag, 20. Dezember 2026, jeweils 14:00 bis 21:00 Uhr.</strong> Der Adventmarkt liegt beim Verkehrsmuseum Remise in der <strong>Fruethstraße 2, 1030 Wien</strong>. Mit der U3 oder Straßenbahn 18 fährst du bis Schlachthausgasse. Die Busse 77A und 80A halten am Ludwig-Koeßler-Platz. Der Markt hat freien Eintritt; wer auch ins Museum will, prüft dessen eigene Öffnungszeiten und Tickets.</p><p><a href="https://museum.wienerlinien.at/web/remise/adventmarkt" rel="noopener">Programm der Wiener Linien</a> · <a href="https://www.meinbezirk.at/event/landstrasse/c-markt-basar/von-fahrplaenen-bis-strassenbahnschilder-adventmarkt-in-der-remise_e4030403" rel="noopener">Termine und freier Markteintritt im Bezirkskalender</a>.</p>`],
      ['programm', 'Was lohnt sich an welchem Tag?', `<ul><li><strong>Freitag, 18. Dezember:</strong> Um 15:30 Uhr ist eine Märchenstunde für Kinder angesetzt, danach spielen von 16:30 bis 17:30 Uhr die U-Bahn-Stars.</li><li><strong>Samstag, 19. Dezember:</strong> Von 14:00 bis 18:00 Uhr können Kinder in der kostenlosen Öffi-Denkwerkstatt zeichnen und gestalten. Einstieg während der Öffnungszeit, ohne feste Altersgrenze laut Programm. Live-Musik ist ab 16:30 Uhr angesetzt.</li><li><strong>Sonntag, 20. Dezember:</strong> Die U-Bahn-Stars sind nochmals von 16:30 bis 17:30 Uhr angekündigt. Am Abend endet der Adventmarkt um 21:00 Uhr.</li></ul>`],
      ['gratis', 'Gratis mit Kindern: Rätselrallye und Weihnachtspost', `<p>Den Bogen für die <strong>kostenlose Kinder-Rätselrallye</strong> bekommst du bei der Infohütte. Die Aufgaben sind auf dem Marktgelände verteilt. Beim Wiener Linien Weihnachtspostamt nennt der Veranstalter auch kostenlose Weihnachtsgrüße. Für einen Besuch ohne Einkauf sind Rallye und Samstagswerkstatt die klarsten Optionen.</p>`],
      ['kosten', 'Was kostet extra oder ist schon ausverkauft?', `<p>Die <strong>Bimbert-Bastelsets kosten 6,50 €</strong> bei der Infohütte. Sie sind nicht die kostenlose Öffi-Denkwerkstatt. Für die Spezialführung und den Museumsbesuch gelten getrennte Bedingungen. Auf der Marktseite stehen widersprüchliche Angaben dazu, was bei der Führung im Preis enthalten ist. Frag im Remiseshop nach dem Endpreis oder prüfe die <a href="https://museum.wienerlinien.at/tickets" rel="noopener">regulären Museumstickets</a>. Für Eisstockschießen ist eine Buchung vorgesehen; es zählt hier nicht als Gratis-Tipp.</p><p>Der <strong>Remise-Flohmarkt ist laut Wiener Linien bereits ausverkauft</strong>. Plane deinen Besuch daher wegen Markt, Musik und Familienprogramm, nicht wegen der Flohmarktartikel.</p>`],
      ['quelle', 'Prüfdatum und Bildnachweis', `<p>Programm, Adresse und Hinweise zu kostenpflichtigen Extras am <time datetime="2026-12-16">16. Dezember 2026</time> geprüft. Das Archivfoto zeigt das Außengelände der Remise, nicht den diesjährigen Markt. <a href="https://commons.wikimedia.org/wiki/File:Wien-Landstra%C3%9Fe,_Verkehrsmuseum_Remise,_Au%C3%9Fengel%C3%A4nde-1.JPG" rel="noopener">Foto: Dguendel</a>, <a href="https://creativecommons.org/licenses/by/3.0/" rel="license">CC BY 3.0</a>, zugeschnitten und verkleinert.</p>`],
    ],
    faqs: [
      ['Wann ist der Adventmarkt Remise 2026 das letzte Mal geöffnet?', 'Vom 18. bis 20. Dezember 2026 jeweils von 14:00 bis 21:00 Uhr, Fruethstraße 2, 1030 Wien.'],
      ['Welche Kinderangebote sind gratis?', 'Die Rätselrallye ist gratis. Am Samstag, 19. Dezember, ist auch die Öffi-Denkwerkstatt von 14:00 bis 18:00 Uhr kostenlos. Das Bimbert-Bastelset kostet separat 6,50 €.'],
      ['Ist der Remise-Flohmarkt noch offen?', 'Die Wiener Linien kennzeichnen den Flohmarkt als ausverkauft. Der Adventmarkt und das übrige veröffentlichte Programm laufen davon getrennt.'],
    ],
    related: [['Weitere Gratis-Tipps am Wochenende', 'gratis-wien-wochenende.html'], ['X-MAK Wintermarkt mit Gratis-Werkstätten', 'x-mak-wintermarkt-wien-gratis.html'], ['Modellbahn am Mexikoplatz', 'modellbahn-mexikoplatz-wien-gratis.html']],
  },
  {
    slug: 'pizzeria-conte-pizza-2plus1-wien', topic: 'essen',
    title: 'Pizzeria Conte Wien: 2+1 Pizza gratis bei Abholung',
    meta: 'Pizzeria Conte in 1140 Wien: Samstag und Sonntag bis 18 Uhr drei Pizzen abholen und die günstigste gratis bekommen. Adresse und Bedingungen.',
    eyebrow: '2+1 Pizza · Samstag und Sonntag · 1140 Wien',
    headline: 'Pizzeria Conte in Wien: 2+1 Pizza bei Abholung',
    intro: 'Bei Pizzeria Conte in Penzing gibt es am Wochenende die günstigste von drei Pizzen gratis. Das Angebot gilt Samstag und Sonntag bis 18:00 Uhr und nur bei Abholung in der Linzer Straße 95. Für Lieferung gilt der Rabatt nicht.',
    published: '2026-12-16', publishedLabel: '16. Dezember 2026', modified: '2026-12-16', modifiedLabel: '16. Dezember 2026',
    dealPage: true, cardLinkLabel: 'Abholung und Bedingungen lesen',
    image: '/assets/blog/photos/pizza-alternative.jpg', imageWidth: 1200, imageHeight: 630,
    imageAlt: 'Symbolfoto: Pizza mit Tomaten und Käse',
    sections: [
      ['angebot', 'Wie funktioniert die 2+1-Pizza-Aktion?', `<p>Du holst drei Pizzen ab und zahlst laut <a href="https://conte.pizza/" rel="noopener">Pizzeria Conte</a> nur die beiden teureren. Die Aktion macht nicht den gesamten Einkauf kostenlos. Bei unterschiedlich teuren Pizzen ist für die Ersparnis der Preis der günstigsten entscheidend. Ein fixer Paketpreis ist nicht veröffentlicht.</p><p><strong>Rechenbeispiel, keine Menüpreise:</strong> Wenn drei Pizzen 10 €, 12 € und 14 € kosten, entfallen die 10 € der günstigsten. Du würdest 26 € statt 36 € zahlen. Lass dir für deine tatsächliche Auswahl den Endpreis bestätigen.</p>`],
      ['abholung', 'Wo und wann kann ich die Pizzen abholen?', `<p><strong>Linzer Straße 95, 1140 Wien.</strong> Conte veröffentlicht für Samstag und Sonntag regulär 11:30–22:00 Uhr. Der 2+1-Vorteil endet aber schon <strong>um 18:00 Uhr</strong>. Richte dich für den Deal nach der Abholzeit, nicht nur nach der Uhrzeit der Bestellung. Bei Feiertagen die Öffnungszeiten separat prüfen.</p><ol><li>Wähle drei Pizzen aus und nenne das Angebot beim Vorbestellen. Conte nennt dafür <a href="tel:+436704005246">+43 670 400 52 46</a>.</li><li>Bestätige die Abholung bis 18:00 Uhr und den Abzug für deine Auswahl.</li><li>Prüfe den Endpreis: Die günstigste der drei Pizzen soll abgezogen sein.</li></ol>`],
      ['bedingungen', 'Gilt der Deal auch für Lieferung oder online?', `<p><strong>Nicht für Lieferung.</strong> Die Website trennt ihren Lieferservice ausdrücklich vom Abholangebot. Conte ermöglicht generell Online-Bestellungen, nennt aber keinen öffentlichen Gutscheincode und bestätigt nicht, dass der Shop den Rabatt automatisch abzieht. Ruf vor dem Bezahlen an, wenn du den Abzug nicht siehst. Kombinationen mit anderen Aktionen oder Bedingungen für mehrere 2+1-Gruppen sind nicht veröffentlicht.</p>`],
      ['quelle', 'Prüfstand und weitere Tipps im 14. Bezirk', `<p>Adresse, Zeiten und Abholbedingungen am <time datetime="2026-12-16">16. Dezember 2026</time> auf der <a href="https://conte.pizza/" rel="noopener">offiziellen Website</a> geprüft. Sie nennt kein festes Enddatum für das Wochenendangebot. Es wurde keine Bestellung aufgegeben. Das Foto ist ein Symbolbild und zeigt keine konkrete Conte-Pizza.</p>`],
    ],
    faqs: [
      ['Welche Pizza ist bei Pizzeria Conte gratis?', 'Die günstigste von drei Pizzen. Das Angebot setzt zwei bezahlte Pizzen und Abholung voraus.'],
      ['Bis wann gilt die 2+1-Pizza am Wochenende?', 'Samstag und Sonntag bis 18:00 Uhr bei Abholung in der Linzer Straße 95, 1140 Wien. Die reguläre Öffnungszeit reicht länger, der Rabatt aber nicht.'],
      ['Gibt es einen Conte-Gutscheincode für Lieferung?', 'Nein, das 2+1-Angebot gilt ausdrücklich nicht für Lieferung. Für die Abholung nennt Conte keinen öffentlichen Code.'],
    ],
    related: [['Deals und Gratis-Tipps in 1140 Wien', 'penzing-1140-wien-angebote.html'], ['Pizza und weitere Angebote in Wien', '/angebote-wien-heute.html'], ['1+1-Aktionen in Wien vergleichen', 'eins-plus-eins-wien.html']],
  },
  {
    slug: 'x-mak-wintermarkt-wien-gratis', topic: 'freizeit',
    title: 'X-MAK Wintermarkt Wien: Eintritt frei vom 18. bis 20. Dezember',
    meta: 'Der X-MAK Wintermarkt im MAK-Garten ist vom 18. bis 20. Dezember 2026 gratis. Öffnungszeiten, Eingang und kostenlose Workshops am Wochenende.',
    eyebrow: 'Designmarkt · 18.–20. Dezember 2026 · 1010 Wien',
    headline: 'X-MAK Wintermarkt Wien: gratis in den MAK-Garten',
    intro: 'Design im MAK-Garten und zwei offene Werkstätten für Familien: Beim X-MAK Wintermarkt ist der Eintritt frei. Hier steht, wann du kommen kannst, welcher Eingang zum Markt führt und warum der Ausstellungseintritt davon getrennt ist.',
    published: '2026-12-14', publishedLabel: '14. Dezember 2026', modified: '2026-12-14', modifiedLabel: '14. Dezember 2026',
    expires: '2026-12-20T20:00:00+01:00', cardLinkLabel: 'Öffnungszeiten und Werkstätten ansehen',
    image: '/assets/blog/photos/mak-stubenring.jpg', imageWidth: 1200, imageHeight: 630,
    imageAlt: 'Außenansicht des MAK am Stubenring; der Wintermarkt findet im Garten statt',
    sections: [
      ['markt', 'Wann und wo ist der Wintermarkt im MAK?', `<p><strong>Freitag, 18., bis Sonntag, 20. Dezember 2026, jeweils 13:00–20:00 Uhr. Eintritt: 0 €.</strong> Zum Markt gehst du über die <strong>Fritz-Wotruba-Promenade</strong> in den MAK-Garten im 1. Bezirk. Die Postadresse des Museums ist Stubenring 5, 1010 Wien. Ein Einkauf ist für den Marktbesuch nicht erforderlich. Designobjekte, Essen und Getränke werden separat verkauft. <a href="https://www.mak.at/veranstaltung/x-mak_winter_markt_2026_2026-12-20_1300" rel="noopener">Zeiten und Eingang beim MAK</a>.</p>`],
      ['familie', 'Gratis mit Kindern: Mini MAK Adventures am Samstag und Sonntag', `<p><strong>19. und 20. Dezember, jeweils 14:00–17:00 Uhr:</strong> Laut MAK sind die offene Architekturbaustelle in der DIREKTION FÜR ALLE! und die Schmuckbaustelle in der Säulenhalle ohne Teilnahmegebühr und ohne Anmeldung zugänglich. Wer Schmuck umgestalten will, bringt alten Modeschmuck mit. Die Plätze vor Ort können begrenzt sein. <a href="https://www.mak.at/vermittlung/mini_mak_adventures_offene_schmuckbaustelle__2026-12-20_1400" rel="noopener">Details zur Schmuckwerkstatt</a>.</p>`],
      ['museum', 'Brauche ich ein Museumsticket?', `<p><strong>Für den Markt und die genannten Werkstätten nicht. Für die regulären Ausstellungen ist ein Ticket erforderlich.</strong> Das MAK nennt den Haupteingang am Stubenring 5 als barrierefreien Museumseingang. Der Weg zum Garten folgt der eigenen Veranstaltungsbeschilderung. Anders am <strong>Sonntag, 27. Dezember, 10:00–18:00 Uhr:</strong> Das MAK kündigt an diesem separaten Termin freien Eintritt zu den Ausstellungen an. Für die Führungen gibt es eigene Gratistickets. <a href="https://www.mak.at/besuch" rel="noopener">Besuch und Anfahrt</a> · <a href="https://www.mak.at/veranstaltung/eintritt_frei_supported_by_porsche_2026-12-27_1000" rel="noopener">Gratis-Museumstag am 27. Dezember</a>.</p>`],
      ['quelle', 'Prüfstand und Bildnachweis', `<p>Termine, Eintritt und Werkstätten am <time datetime="2026-12-14">14. Dezember 2026</time> beim MAK geprüft. Das Bild zeigt die Fassade, nicht den diesjährigen Markt. <a href="https://commons.wikimedia.org/wiki/File:MAK_Au%C3%9Fenansicht_Stubenring.jpg" rel="noopener">Foto: MAK/Christian Mendez</a>, <a href="https://creativecommons.org/licenses/by-sa/4.0/" rel="license">CC BY-SA 4.0</a>, zugeschnitten und verkleinert.</p>`],
    ],
    faqs: [
      ['Ist der X-MAK Wintermarkt gratis?', 'Ja. Der Gartenmarkt ist vom 18. bis 20. Dezember 2026 jeweils von 13 bis 20 Uhr kostenlos zugänglich. Einkäufe und Gastronomie kosten extra.'],
      ['Muss ich für Mini MAK Adventures reservieren?', 'Für die beiden offenen Werkstätten am 19. und 20. Dezember nennt das MAK keine Anmeldepflicht und keine Teilnahmegebühr. Für die Schmuckwerkstatt alten Modeschmuck mitbringen.'],
    ],
    related: [['Kostenlose mdw-Adventkonzerte in Wien', 'mdw-pop-up-adventkalender-wien-gratis.html'], ['Weihnachtsmärkte und Gratis-Tipps', 'weihnachtsmaerkte-wien.html'], ['Modellbahn-Fahrtage mit freiem Eintritt', 'modellbahn-mexikoplatz-wien-gratis.html']],
  },
  {
    slug: 'mdw-pop-up-adventkalender-wien-gratis', topic: 'freizeit',
    title: 'mdw Adventkalender Wien: Vocalodie, Jazz und Showchor',
    meta: 'Winterweise mit Vocalodie am 21.12., Freedom Square und Voices4u am 22.12.: das mdw-Programm in Wien Nord mit freiem Eintritt. Handelskai abgesagt.',
    eyebrow: 'mdw Adventkalender · Programm 2026',
    headline: 'mdw Pop-up-Adventkalender: Wer spielt in Wien Nord?',
    intro: 'Für mehrstimmigen Gesang ist der 21. Dezember bei carla Nord der richtige Termin. Am 22. Dezember treffen bei IKEA Wien Nord Jazzrock und eine Bühnenshow aufeinander. Der Auftritt am Handelskai am 20. Dezember ist abgesagt.',
    published: '2026-12-14', publishedLabel: '14. Dezember 2026', modified: '2026-12-20', modifiedLabel: '20. Dezember 2026',
    expires: '2026-12-22T23:59:59+01:00', cardLinkLabel: 'Programm und Absage ansehen',
    image: '/assets/blog/photos/kutschkermarkt.jpg', imageWidth: 1200, imageHeight: 630,
    imageAlt: 'Archivfoto des Kutschkermarkts in der Kutschkergasse, Wien-Währing',
    sections: [
      ['termine', 'mdw-Programm vom 18. bis 22. Dezember', `
        <p>Für die Auftritte bei carla Nord und IKEA Wien Nord nennt die mdw <strong>freien Eintritt und keine Anmeldung oder Reservierung</strong>. Die Zeiten geben den Beginn an; eine feste Veranstaltungsdauer übernehmen wir nicht.</p>
        <div class="table-scroll" role="region" aria-labelledby="termine" tabindex="0"><table><thead><tr><th scope="col">Beginn</th><th scope="col">Ort und Programm</th></tr></thead><tbody>
          <tr data-valid-through="2026-12-21T23:59:59+01:00"><th scope="row">Mo, 21.12., 16:00</th><td>carla Nord, Steinheilgasse 3A, 1210 Wien: <a href="https://www.mdw.ac.at/veranstaltung/?g=88826&amp;v=119215" rel="noopener">Winterweise</a></td></tr>
          <tr data-valid-through="2026-12-22T23:59:59+01:00"><th scope="row">Di, 22.12., 16:00</th><td>IKEA Wien Nord, Sverigestraße 1A, 1220 Wien: <a href="https://www.mdw.ac.at/veranstaltung/?g=88826&amp;v=119216" rel="noopener">Freedom Square &amp; Voices4u</a></td></tr>
          <tr><th scope="row">Abgesagt: 20.12.</th><td>Vorplatz der U-Bahn-Station Handelskai, Maria-Restituta-Platz, 1200 Wien: <a href="https://www.mdw.ac.at/veranstaltung/?g=88826&amp;v=119214" rel="noopener">Bring on the Loop abgesagt</a></td></tr>
          <tr><th scope="row">Vorbei: Fr, 18.12., 16:00</th><td>Kutschkermarkt, Kutschkergasse, 1180 Wien: <a href="https://www.mdw.ac.at/veranstaltung/?g=88826&amp;v=119212" rel="noopener">Stille Acht</a></td></tr>
          <tr><th scope="row">Vorbei: Sa, 19.12., 10:30</th><td>Q19, Grinzinger Straße 112, 1190 Wien: <a href="https://www.mdw.ac.at/veranstaltung/?g=88826&amp;v=119213" rel="noopener">Sunnseitn &amp; Unchained Memories</a></td></tr>
        </tbody></table></div>`],
      ['auswahl', 'Welcher Termin passt zu deinem Adventausflug?', `<p><strong>Montag, 21. Dezember:</strong> Bei „Winterweise“ singt das Vokalensemble Vocalodie unter anderem Musik von Beamish und Holst. Wer Chormusik mag, ist in der Steinheilgasse 3A richtig.</p><p><strong>Dienstag, 22. Dezember:</strong> Freedom Square spielt eigene Stücke mit E-Gitarre, Bass, Schlagzeug und E-Piano. Dazu kommt Voices4u mit Gesang und Choreografien. Achte auf die Adresse Sverigestraße 1A: Das Konzert findet nicht bei IKEA am Westbahnhof statt.</p><p>Diese Termine gehören zur Pop-up-Reihe mit der Stadt Wien. Der 23. Dezember steht im mdw-Kalender als geschlossene Veranstaltung, am 24. Dezember ist eine ORF-Liveübertragung angekündigt. Beides ist hier kein öffentliches Konzert zum Hingehen.</p>`],
      ['quelle', 'Originaltermine und Bildnachweis', `<p>Der <a href="https://www.mdw.ac.at/advent/" rel="noopener">mdw-Adventkalender</a> und die Einzeltermine wurden am <time datetime="2026-12-20">20. Dezember 2026</time> geprüft. Vor der Abfahrt bei der mdw nach möglichen Programmänderungen schauen. <a href="https://commons.wikimedia.org/wiki/File:Wien_Kutschkermarkt_2007-07-20_4.JPG" rel="noopener">Archivfoto Kutschkermarkt: Der gelehrte hermes / Wikimedia Commons</a>, gemeinfrei, zugeschnitten und verkleinert.</p>`],
    ],
    faqs: [
      ['Kostet ein mdw Pop-up-Adventkonzert Eintritt?', 'Für beide Auftritte am 21. und 22. Dezember nennt die mdw freien Eintritt und keine Anmeldung.'],
      ['Kann ich am 23. oder 24. Dezember zum Konzert kommen?', 'Nein. Am 23. Dezember ist die Veranstaltung geschlossen. Für den 24. Dezember ist eine Liveübertragung im ORF angekündigt.'],
    ],
    related: [['Adventkonzerte: Treffpunkte und Anfahrt', 'gratis-adventkonzerte-wien.html'], ['X-MAK Wintermarkt und Gratis-Werkstätten', 'x-mak-wintermarkt-wien-gratis.html'], ['Weihnachtsmärkte in Wien', 'weihnachtsmaerkte-wien.html']],
  },
  {
    slug: 'modellbahn-mexikoplatz-wien-gratis', topic: 'freizeit',
    title: 'Modellbahn Wien gratis: 3 Fahrtage am Mexikoplatz im Dezember',
    meta: 'Gratis-Modellbahn in 1020 Wien am 20., 24. und 27. Dezember 2026. Fahrtage mit Railjets und S-Bahn im MBV Mexikoplatz: Zeiten, Eingang und Anfahrt.',
    eyebrow: 'Modelleisenbahn · 20., 24. und 27. Dezember 2026 · 1020 Wien',
    headline: 'Modellbahn am Mexikoplatz: drei Fahrtage mit freiem Eintritt',
    intro: 'Miniaturzüge schauen statt auf den nächsten Zug warten: Der Modellbauverein Mexikoplatz öffnet seine Anlage am letzten Adventsonntag, an Heiligabend und am 27. Dezember. Der Verein nennt freien Eintritt für die Fahrtage.',
    published: '2026-12-14', publishedLabel: '14. Dezember 2026', modified: '2026-12-14', modifiedLabel: '14. Dezember 2026',
    expires: '2026-12-27T18:00:00+01:00', cardLinkLabel: 'Fahrtage und Eingang ansehen',
    image: '/assets/blog/photos/modellbahn-blauer-blitz.jpg', imageWidth: 1200, imageHeight: 630,
    imageAlt: 'Symbolfoto eines österreichischen H0-Modelltriebwagens, nicht vom Fahrtag',
    sections: [
      ['fahrtage', 'Wann fährt die Modellbahn am Mexikoplatz?', `<p>Der <a href="https://www.mbv-mexikoplatz.com/fahrtage" rel="noopener">Fahrtagskalender des Vereins</a> nennt für diese Besuche <strong>Eintritt frei</strong>:</p><ul>
        <li><strong>Sonntag, 20. Dezember, 14:00–18:00 Uhr:</strong> letzter Weihnachtsfahrtag im Advent mit vorbildgerechtem Zugbetrieb auf der H0-Anlage.</li>
        <li><strong>Donnerstag, 24. Dezember, 10:00–15:00 Uhr:</strong> „Warten aufs Christkind“ mit Modellbahnbetrieb am Vormittag und frühen Nachmittag.</li>
        <li><strong>Sonntag, 27. Dezember, 10:00–18:00 Uhr:</strong> Themenfahrtag mit Railjets und S-Bahn. Die <a href="https://basiskultur.at/bk-events/s-bahn-und-railjet-im-modellbahnverein-mbv-mexikoplatz-27-12-2026/" rel="noopener">Veranstaltungsseite von Basis.Kultur</a> nennt außerdem die Möglichkeit, am nachgebauten Stellwerk mitzumachen. Vor Ort fragen, wann das möglich ist.</li>
      </ul><p>Gezeigt wird Modellbahnbetrieb im Maßstab 1:87, keine Zugfahrt für Besucher:innen. Punsch wird beim Verein erwähnt; der freie Eintritt ist keine Zusage für kostenlose Getränke.</p>`],
      ['anfahrt', 'Wo ist der Eingang zur Modelleisenbahn?', `<p><strong>Mexikoplatz 1, 1020 Wien, Leopoldstadt.</strong> Laut Verein liegt der Eingang auf der Rosenpark-Seite an der Engerthstraße. Die Anreisehinweise nennen <strong>U1 Vorgartenstraße</strong> oder die Bushaltestelle Walcherstraße. Für die genannten öffentlichen Fahrtage ist keine Reservierung angegeben. Bei Fragen zu Zugang, Kinderwagen oder größeren Gruppen frag vorab direkt beim <a href="https://www.mbv-mexikoplatz.com/blank" rel="noopener">Modellbauverein</a> nach.</p>`],
      ['quelle', 'Prüfstand und Bildnachweis', `<p>Kalender, Anreise und der Termin bei Basis.Kultur wurden am <time datetime="2026-12-14">14. Dezember 2026</time> geprüft. Das Foto zeigt ein H0-Modell als Beispiel, nicht die Anlage des Vereins. <a href="https://commons.wikimedia.org/wiki/File:Kleinbahn_H0_scale_model_railway_%C3%96BB_Railcar_5045_Blauer_Blitz.jpg" rel="noopener">Foto: Nr. 13465 / Wikimedia Commons</a>, <a href="https://creativecommons.org/licenses/by-sa/3.0/" rel="license">CC BY-SA 3.0</a>, zugeschnitten und verkleinert.</p>`],
    ],
    faqs: [
      ['Wie viel kostet die Modellbahn am Mexikoplatz im Dezember?', 'Bei den genannten Fahrtagen am 20., 24. und 27. Dezember 2026 ist der Eintritt laut Verein frei.'],
      ['Hat die Modellbahn am 24. Dezember geöffnet?', 'Ja. Der Verein kündigt am 24. Dezember 2026 den Fahrtag „Warten aufs Christkind“ von 10 bis 15 Uhr an.'],
    ],
    related: [['Gratis-Ausflüge am 24., 25. und 26. Dezember', 'weihnachtsmaerkte-wien.html#weihnachten-gratis'], ['X-MAK Wintermarkt und Museumseintritt', 'x-mak-wintermarkt-wien-gratis.html'], ['Gratis-Tipps in der Leopoldstadt', 'leopoldstadt-1020-wien-angebote.html']],
  },
  {
  "ids": [
    "community:21c5859c-3c61-40c7-9dce-20d7c6c64610"
  ],
  "slug": "stroeck-newsletter-kaffee-1-euro-wien",
  "topic": "kaffee",
  "title": "Ströck Kaffee um 1 € in Wien: Newsletter-Gutschein",
  "meta": "Ströck: kleiner Kaffee um 1 € bei erster Newsletter-Anmeldung. So kommen Bestätigung und persönlicher Gutschein an; Einlösung und Wiener Filialwahl erklärt.",
  "eyebrow": "Kaffee um 1 Euro · Newsletter-Erstanmeldung",
  "headline": "Ströck: So bekommst du den Kaffee um 1 Euro",
  "intro": "Wer sich erstmals zum Ströck-Newsletter anmeldet, bekommt einen persönlichen Gutschein für ein kleines Kaffeegetränk um 1 Euro. Hier erfährst du, welche E-Mail du an der Kassa brauchst und was du vor dem Weg in eine Wiener Filiale prüfen solltest.",
  "published": "2026-12-14",
  "publishedLabel": "14. Dezember 2026",
  "modified": "2026-12-14",
  "modifiedLabel": "14. Dezember 2026",
  "dealPage": true,
  "expires": "",
  "image": "/assets/blog/photos/coffee.jpg",
  "imageWidth": 1200,
  "imageHeight": 630,
  "imageAlt": "Symbolfoto: Tasse Kaffee im Café, kein dokumentiertes Ströck-Aktionsgetränk",
  "sections": [
    [
      "angebot",
      "Welcher Kaffee kostet mit dem Gutschein 1 Euro?",
      "<p>Die <a href=\"https://stroeck.at/neuigkeiten/newsletter-abonnentinnen/\" rel=\"noopener\" data-track=\"deal_outbound\">offizielle Ströck-Ankündigung</a> nennt ein <strong>kleines Kaffeegetränk um 1 Euro</strong>. Als Beispiele stehen dort Melange, Verlängerter und Espresso Macchiato. Der Gutschein macht den Kaffee günstiger; er ist keine Gutschrift über einen Euro.</p><p>Ein großes Getränk, Gebäck oder ein ganzes Frühstück sind damit nicht zugesagt. Wenn du noch eine Semmel oder ein Croissant möchtest, rechne den bestätigten Einzelpreis dazu.</p>"
    ],
    [
      "anmelden",
      "Von der Anmeldung zum persönlichen Gutscheincode",
      "<p>Auf der <a href=\"https://stroeck.at/newsletter/\" rel=\"noopener\">offiziellen Newsletter-Seite</a> sind Vorname, Nachname, E-Mail und die Zustimmung zum Newsletter als Pflichtfelder markiert. Der Newsletter ist kostenlos. Du stimmst dabei Werbe-E-Mails und der dort beschriebenen personalisierten Datenverwendung zu; lies den Text vor dem Absenden.</p><ol><li><strong>Erstmals anmelden:</strong> Verwende das Ströck-Formular und eine E-Mail-Adresse, auf deren Postfach du zugreifen kannst.</li><li><strong>Bestätigung öffnen:</strong> Schließe die Anmeldung über die Bestätigungsmail ab. Diese Nachricht ist noch nicht der Kaffee-Gutschein.</li><li><strong>Willkommensmail abwarten:</strong> Ströck beschreibt eine weitere E-Mail mit deinem persönlichen Gutschein. Halte den darin enthaltenen Code bereit.</li></ol><p>Wenn nur die erste Nachricht da ist, sieh auch im Spam- oder Werbeordner nach. Für eine bestimmte Zustellzeit gibt die Ankündigung keine Zusage. Melde dich deshalb mit etwas Vorlauf an, statt erst an der Kassa auf die Nachricht zu warten. Ströck nennt eine jederzeitige Abmeldung mit einem Klick; was danach mit einem noch offenen Gutschein geschieht, ist öffentlich nicht erläutert.</p>"
    ],
    [
      "einloesen",
      "An der Kassa: E-Mail oder PDF mit Code vorzeigen",
      "<p>Du kannst den Gutschein laut Ströck direkt in der E-Mail am Handy oder als PDF vorzeigen. Das Team scannt den Code an der Kassa. Ein allgemeiner Rabattcode zum Abtippen wird nicht veröffentlicht.</p><p>Öffne vor der Bestellung die vollständige Gutscheinnachricht und prüfe eine eventuell darin genannte persönliche Frist. Zeige den Code rechtzeitig vor dem Bezahlen und lass bestätigen, welches kleine Getränk damit 1 Euro kostet. Bei Extras oder einer größeren Variante zählt der für deine Auswahl bestätigte Gesamtbetrag.</p><p>Die Aktion richtet sich an <strong>Erstanmeldungen</strong>. Für bestehende Abonnenten ist kein neuer Willkommensgutschein zugesagt. Auch ein Anspruch auf einen täglichen Kaffee oder auf weitere Gutscheine nach Ab- und Wiederanmeldung ist nicht belegt.</p>"
    ],
    [
      "wien",
      "Wiener Filiale und Besuchszeit auswählen",
      "<p>Nutze für deinen Weg den <a href=\"https://stroeck.at/filialfinder/\" rel=\"noopener\">offiziellen Ströck-Filialfinder</a>: Suche die gewünschte Wiener Adresse und kontrolliere deren Öffnungszeit. Die öffentliche Kaffeeankündigung enthält keine ausdrückliche Liste teilnehmender Filialen. Prüfe deshalb zusätzlich die Hinweise in deinem Gutschein und frage bei unklarer Teilnahme vor der Bestellung nach.</p><p>Für Weihnachten und Neujahr hat Ströck am 14. Dezember eine eigene <a href=\"https://stroeck.at/neuigkeiten/unsere-feiertagsoeffnungzeiten-zu-weihnachten-neujahr/\" rel=\"noopener\">Feiertagsübersicht</a> veröffentlicht. Eine reguläre Öffnungszeit ist keine Feiertagszusage. Ohne konkrete Filialprüfung empfiehlt dieser Guide keine bestimmte geöffnete Adresse.</p><p>Falls du auch essen möchtest, findest du im <a href=\"guenstig-fruehstuecken-wien.html\">Wiener Frühstücksvergleich</a> kleine Kombis und Hinweise zu Getränkekosten. Der Ströck-Kaffee ist ein eigenständiger Anmeldevorteil, kein zusätzlicher Rabatt auf diese Frühstücke.</p>"
    ],
    [
      "quelle",
      "Quellenstand, Gültigkeit und Bild",
      "<p>Offizielle Ströck-Aktionsseite, Anmeldeformular und Feiertagshinweis am <time datetime=\"2026-12-14\">14. Dezember 2026</time> gelesen. Die öffentlichen Seiten nennen <strong>kein festes Kalenderende</strong> für den Willkommenskaffee. Eine Frist im persönlichen Gutschein und die aktuellen Händlerbedingungen bleiben maßgeblich.</p><p>Es wurde kein Newsletter abonniert und kein Kaffee eingelöst. Das vorhandene FreeFinder-Kaffeefoto ist ein Symbolbild; es zeigt weder eine bestätigte Ströck-Tasse noch eine verbindliche Portionsgröße.</p>"
    ]
  ],
  "faqs": [
    [
      "Wie bekomme ich bei Ströck einen Kaffee um 1 Euro?",
      "Bei der ersten Newsletter-Anmeldung: Formular ausfüllen, Bestätigungsmail öffnen und die Anmeldung abschließen. Danach kommt laut Ströck eine Willkommensmail mit persönlichem Gutschein."
    ],
    [
      "Welche Kaffeegetränke nennt Ströck für den Gutschein?",
      "Ein kleines Kaffeegetränk; als Beispiele nennt Ströck Melange, Verlängerter und Espresso Macchiato. Größere Getränke oder Extras sind damit nicht automatisch eingeschlossen."
    ],
    [
      "Muss ich den Ströck-Gutschein ausdrucken?",
      "Ströck beschreibt das Vorzeigen am Handy direkt in der E-Mail oder als PDF. Der persönliche Code wird an der Kassa gescannt."
    ],
    [
      "Bis wann gilt der Ströck-Newsletter-Gutschein?",
      "Die am 14. Dezember 2026 gelesenen öffentlichen Seiten nennen kein festes Kalenderende. Prüfe die persönliche Frist und weitere Bedingungen in deiner Gutscheinnachricht."
    ]
  ],
  "related": [
    [
      "Günstig frühstücken in Wien",
      "guenstig-fruehstuecken-wien.html"
    ],
    [
      "Kaffeevorteile in Wien",
      "gratis-kaffee-wien.html"
    ],
    [
      "Gutscheine in Wien prüfen",
      "gutscheine-wien.html"
    ]
  ]
},
  {
  "ids": [
    "community:c13e41d8-4eef-4ee2-9213-6e91b68e9c94"
  ],
  "slug": "burgerista-westfield-club-menue-wien-donauzentrum",
  "topic": "essen",
  "title": "BURGERISTA Donau Zentrum: Clubmenü ab 14,40 €",
  "meta": "BURGERISTA im Donau Zentrum: zwei Cheeseburger, Steak-Pommes und ein Getränk um 14,40 € mit Westfield Club bis 31.12.2026. Einlösung und Menüvergleich.",
  "eyebrow": "Westfield-Clubmenüs · 1220 Wien · bis 31. Dezember 2026",
  "headline": "BURGERISTA Donau Zentrum: Was steckt im 14,40-€-Clubmenü?",
  "intro": "Zwei Cheeseburger mit einer Portion Steak-Pommes und einem Getränk: Dieses Paket bewirbt Westfield für BURGERISTA im Donau Zentrum um 14,40 Euro. Hier vergleichst du es mit der Lord-Bacon-Alternative und bereitest deinen digitalen Clubnachweis vor.",
  "published": "2026-12-13",
  "publishedLabel": "13. Dezember 2026",
  "modified": "2026-12-13",
  "modifiedLabel": "13. Dezember 2026",
  "dealPage": true,
  "expires": "2026-12-31T23:59:59+01:00",
  "image": "/assets/blog/photos/burger.jpg",
  "imageWidth": 1200,
  "imageHeight": 630,
  "imageAlt": "Symbolfoto: Burger als Illustration, kein dokumentiertes BURGERISTA-Clubmenü",
  "sections": [
    [
      "menues",
      "Zwei Cheeseburger oder Lord Bacon: die Clubpreise",
      "<p>Die <a href=\"https://www.westfield.com/de/austria/donauzentrum/restaurants/offers/westfield-club-bis-40percent/174849\" rel=\"noopener\" data-track=\"deal_outbound\">offizielle Westfield-Angebotsseite für BURGERISTA</a> nennt zwei konkrete Pakete. Beide setzen eine Westfield-Clubmitgliedschaft voraus:</p><div class=\"table-scroll\" role=\"region\" aria-labelledby=\"menues\" tabindex=\"0\"><table style=\"table-layout:fixed\"><thead><tr><th scope=\"col\" style=\"width:148px\">Paket</th><th scope=\"col\">Enthalten</th><th scope=\"col\">Clubpreis</th></tr></thead><tbody><tr><th scope=\"row\">Cheeseburger-Menü (A4)</th><td>2 Cheeseburger’ista, Steak-Pommes, 1 Getränk</td><td>14,40 €</td></tr><tr><th scope=\"row\">Lord-Bacon-Menü</th><td>1 Lord Bacon, Steak-Pommes, 1 Getränk</td><td>14,90 €</td></tr></tbody></table></div><p><small>Tabelle bei Bedarf seitlich verschieben.</small></p><p>Beim A4-Paket sind zwei Burger enthalten, aber nur <strong>ein Getränk und eine Portion Pommes</strong>. Wer es teilt, hat damit keine zwei vollständigen Menüs mit jeweils eigener Beilage und eigenem Getränk. Die Lord-Bacon-Kombination kostet 0,50 Euro mehr und enthält einen anderen Burger.</p><p>Getränkegröße, verfügbare Sorten und mögliche Aufpreise für Änderungen nennt die Angebotsbeschreibung nicht. Frage vor der Bestellung nach deiner gewünschten Auswahl. Die Überschrift „bis −40 %“ belegt keinen pauschalen Rabatt auf jede Bestellung; für die Planung sind die veröffentlichten Paketpreise maßgeblich.</p>"
    ],
    [
      "club",
      "Den digitalen Westfield-Clubnachweis vorbereiten",
      "<p>Für den Zugang zu Angeboten beschreibt die <a href=\"https://www.westfield.com/de/austria/donauzentrum/club\" rel=\"noopener\">offizielle Clubseite des Donau Zentrums</a> eine digitale Mitgliedskarte. Du findest sie entweder in der Westfield App oder nach dem Einloggen im Online-Profil. Eine frühere physische Clubkarte ist laut Westfield nicht mehr gültig.</p><ol><li><strong>Vor der Anfahrt einloggen:</strong> Prüfe, ob du auf dein Clubkonto zugreifen und den Barcode öffnen kannst. Falls du noch kein Mitglied bist, lies die Registrierungsbedingungen direkt bei Westfield.</li><li><strong>Nachweis bereithalten:</strong> Öffne die digitale Karte in der App oder über das Kontosymbol auf der Westfield-Website. Die App ist damit nicht der einzige beschriebene Zugangsweg.</li><li><strong>Vor dem Bezahlen vorzeigen:</strong> Westfield erklärt das Scannen oder Vorzeigen des Barcodes an teilnehmenden Stellen. Sprich bei BURGERISTA ausdrücklich das gewünschte Clubmenü an und lass den Preis bestätigen.</li></ol><p>Eine gespeicherte Angebotsseite ersetzt keine nachweisbare Mitgliedschaft. Wenn dein Login nicht funktioniert, kläre die Anerkennung vor dem Bestellen.</p>"
    ],
    [
      "bestellen",
      "Gesamtbetrag prüfen und andere Gutscheine abgrenzen",
      "<p>Die Aktion ist <strong>nicht mit anderen Gutscheinen und Aktionen kombinierbar</strong>. Wähle deshalb zuerst, welchen Vorteil du verwenden möchtest. Auf ein Clubmenü kommt nicht automatisch noch ein weiterer Couponrabatt.</p><p>Für deine Budgetplanung: Zwei separat bestätigte A4-Pakete ergeben rechnerisch 28,80 Euro. Daraus folgt kein Anspruch auf mehrere Pakete je Mitglied; die Angebotsseite nennt keine Mengenregel. Frag danach, falls du für mehrere Personen bestellst. Zusätzliche Getränke oder Beilagen kommen zu ihrem jeweils bestätigten Preis hinzu.</p><p>Die BURGERISTA-Standortseite verlinkt Lieferdienste. Das belegt keine Teilnahme von foodora oder Wolt an diesem Westfield-Vorteil. Vergleiche bei einer Lieferbestellung den tatsächlich dort angebotenen Gesamtpreis inklusive Gebühren. Einen allgemeinen Ablauf zum Prüfen verschiedener Coupons findest du im <a href=\"restaurant-gutscheine-wien.html\">Wiener Restaurant-Gutscheinratgeber</a>.</p>"
    ],
    [
      "standort",
      "Wagramer Straße 79: Standort und Besuchszeit prüfen",
      "<p>Die <a href=\"https://www.burgerista.com/wien-donauzentrum/\" rel=\"noopener\">offizielle BURGERISTA-Standortseite</a> nennt <strong>Wagramer Straße 79, 1220 Wien</strong>. Im <a href=\"https://www.westfield.com/de/austria/donauzentrum/geschafte/burgerista/72311\" rel=\"noopener\">Westfield-Restaurantverzeichnis</a> ist BURGERISTA auf Level 1 eingetragen. Orientiere dich am konkreten Restaurant und nicht allein an den allgemeinen Centerzeiten.</p><p>BURGERISTA führt regulär Montag bis Donnerstag und Sonntag 11:00–22:30 Uhr sowie Freitag und Samstag 11:00–23:00 Uhr an. Die daneben veröffentlichten Weihnachts- und Silvesterzeiten haben keine Jahresangabe. Kläre deinen Feiertagsbesuch deshalb vorab; diese nicht datierte Sonderzeitenliste ist keine sichere Zusage für Weihnachten 2026.</p><p>Auch das Aktionsende am 31. Dezember bedeutet keine Öffnung bis Mitternacht. Plane die Einlösung innerhalb der tatsächlich bestätigten Restaurantzeiten. Für weitere lokale Alternativen nutze den <a href=\"guenstig-essen-wien.html#1220\">Bezirksguide für günstiges Essen in der Donaustadt</a>.</p>"
    ],
    [
      "quelle",
      "Offizielle Quellen, Frist und Bildhinweis",
      "<p>Am <time datetime=\"2026-12-13\">13. Dezember 2026</time> anhand der Westfield-Angebots- und Clubseite sowie der offiziellen Restaurantverzeichnisse geprüft. Die Angebotsseite nennt <strong>31. Dezember 2026</strong> als Enddatum. Es wurde keine Bestellung oder Einlösung durchgeführt; Verfügbarkeit und konkrete Auswahl vor Ort bestätigen.</p><p>Das vorhandene FreeFinder-Burgerfoto ist ein Symbolbild. Es zeigt weder die bestätigte Portion noch die beiden Cheeseburger des A4-Pakets.</p>"
    ]
  ],
  "faqs": [
    [
      "Was ist im BURGERISTA-Clubmenü um 14,40 Euro enthalten?",
      "Zwei Cheeseburger’ista, eine Portion Steak-Pommes und ein Getränk. Das Angebot ist auf der Westfield-Seite als A4 bezeichnet und gilt nur für Westfield-Clubmitglieder."
    ],
    [
      "Brauche ich die Westfield App für den Clubnachweis?",
      "Westfield beschreibt die digitale Clubkarte sowohl in der App als auch im Online-Profil. Die frühere physische Clubkarte ist nicht mehr gültig."
    ],
    [
      "Kann ich das Clubmenü mit einem anderen Gutschein kombinieren?",
      "Nein. Die Westfield-Angebotsseite schließt die Kombination mit anderen Gutscheinen und Aktionen ausdrücklich aus."
    ],
    [
      "Bis wann gibt es die BURGERISTA-Clubmenüs im Donau Zentrum?",
      "Die am 13. Dezember 2026 geprüfte Westfield-Seite nennt den 31. Dezember 2026 als Enddatum. Die tatsächlichen Restaurantzeiten und Feiertagsöffnung vorher bestätigen."
    ]
  ],
  "related": [
    [
      "Günstig essen in 1220 Wien",
      "guenstig-essen-wien.html#1220"
    ],
    [
      "Donaustadt: lokale Angebote",
      "donaustadt-1220-wien-angebote.html"
    ],
    [
      "Restaurant-Gutscheine in Wien",
      "restaurant-gutscheine-wien.html"
    ]
  ]
},
  {
    ids: ['g2-105k1g7'], slug: 'haveli-express-20-prozent-abholung-wien-floridsdorf', topic: 'essen',
    title: 'Haveli Express Wien: 20 % auf Speisen bei Abholung',
    meta: 'Haveli Express in 1210 Wien: 20 % Abholrabatt bis 31. Dezember 2026. Mit Preisbeispielen, Telefon, Abholzeiten und Ausnahmen für Mittagsaktionen.',
    eyebrow: 'Indisch zum Abholen · 1210 Wien · bis 31. Dezember 2026',
    headline: 'Haveli Express: 20 % Abholrabatt in Wien-Floridsdorf',
    intro: 'Indisches Essen direkt beim Restaurant bestellen und selbst abholen: Haveli Express verlängert den Rabatt auf Speisen bis 31. Dezember 2026. Hier siehst du, wie sich der Nachlass berechnet, welche Angebote ausgenommen sind und wann du zur Brünner Straße fahren kannst.',
    published: '2026-12-11', publishedLabel: '11. Dezember 2026', modified: '2026-12-11', modifiedLabel: '11. Dezember 2026',
    dealPage: true, expires: '2026-12-31T23:59:59+01:00',
    image: '/assets/blog/photos/indian-meal.jpg', imageWidth: 1200, imageHeight: 630,
    imageAlt: 'Symbolfoto: Indisches Curry mit Reis und Fladenbrot',
    sections: [
      ['rabatt', 'Worauf gibt es bei Haveli Express 20 Prozent?', `<p>Die <a href="https://www.haveli-express.at/" rel="noopener" data-track="deal_outbound">offizielle Restaurantwebsite</a> nennt <strong>20 % Rabatt bei Abholung bis 31. Dezember 2026</strong>. Der Nachlass gilt nur für <strong>Speisen</strong>. Mittagsaktionen und andere Angebote sind ausdrücklich ausgeschlossen. Ein Getränk wird dadurch nicht automatisch günstiger.</p><p>Das betrifft die Art des Angebots: Eine Mittagsaktion ist ausgeschlossen; daraus folgt kein allgemeiner Ausschluss aller regulären Speisen während der Mittagsöffnungszeit. Lass dir für deine Auswahl den Abholpreis bestätigen. Auch die separat beworbene Winter-Box solltest du nicht eigenständig mit weiteren 20 % herunterrechnen.</p>`],
      ['preise', 'Butter Chicken oder Channa Masala: berechnete Abholpreise', `<p>Die am 11. Dezember über die Restaurantwebsite verlinkte <a href="https://3b693161-12d2-447b-b2d0-7094a53364d5.usrfiles.com/ugd/3b6931_d31e3dab0fa746869c1533ec1928b112.pdf" rel="noopener">offizielle Speisekarte als PDF</a> enthält diese regulären Preise. Die letzte Spalte ist unsere Rechnung mit 20 % Nachlass, kein dokumentierter Kassenbon:</p><div class="table-scroll" role="region" aria-labelledby="preise" tabindex="0"><table style="table-layout:fixed"><thead><tr><th scope="col" style="width:148px">Reguläre Speise</th><th scope="col">Kartenpreis</th><th scope="col">Mit 20 % berechnet</th></tr></thead><tbody><tr><th scope="row">Butter Chicken mit Reis</th><td>13,90 €</td><td>11,12 €</td></tr><tr><th scope="row">Channa Masala mit Reis, als vegan gekennzeichnet</th><td>10,90 €</td><td>8,72 €</td></tr><tr><th scope="row">Naan</th><td>3,00 €</td><td>2,40 €</td></tr></tbody></table></div><p><small>Tabelle bei Bedarf seitlich verschieben.</small></p><p>Die Karte führt Reis bei beiden Hauptgerichten als enthalten an. Butter Chicken und ein Naan ergeben zusammen regulär 16,90 € und rechnerisch <strong>13,52 €</strong> nach Rabatt. Die Ersparnis beträgt 3,38 €. Voraussetzung ist, dass diese regulären Speisen bei deiner Bestellung zur Aktion gehören und die Kartenpreise noch gelten. Für die Kombination ist kein zusätzlicher Menüpreis veröffentlicht.</p>`],
      ['bestellen', 'Direkt bestellen und den Gesamtpreis bestätigen', `<ol><li><strong>Auswahl treffen:</strong> Reguläre Speisen von der Karte wählen und gewünschte Beilagen nennen. Bei Allergien direkt nach Zutaten und Zubereitung fragen.</li><li><strong>Abholung vereinbaren:</strong> Unter <a href="tel:+4368184308874">0681 84308874</a> anrufen oder vor Ort bestellen. Beides nennt das Restaurant ausdrücklich als Möglichkeit.</li><li><strong>Aktion ansprechen:</strong> Nach den 20 % Abholrabatt fragen. Bestätigen lassen, welche Positionen teilnehmen und ob für die gewählte Bestellung weitere Bedingungen gelten.</li><li><strong>Endbetrag und Zeit abgleichen:</strong> Getränke und mögliche zusätzliche Kosten getrennt berücksichtigen, Abholzeit bestätigen lassen und den Betrag vor dem Bezahlen kontrollieren.</li></ol><p>Die Website verlinkt auch foodora und Lieferando. Diese Bestellwege können eigene Preise und Bedingungen haben; die direkte Abholaktion belegt keinen 20-%-Rabatt auf einer Lieferplattform. Vergleiche bei Bedarf den tatsächlich bestätigten Gesamtbetrag für dieselbe Auswahl. Mehr dazu im <a href="app-gutscheine-wien.html#lieferservice-vergleich">Vergleich der Lieferdienste</a>.</p>`],
      ['zeiten', 'Brünner Straße 76/3: Abholzeiten und Dienstag-Ruhetag', `<p>Haveli Express nennt <strong>Brünnerstrasse 76/3, 1210 Wien</strong> als Adresse. Das ist der aktuelle Standort in Floridsdorf. Der Hinweis auf den früheren 22. Bezirk auf der Website ist keine zweite Abholadresse.</p><ul><li><strong>Montag, Mittwoch, Donnerstag und Freitag:</strong> regulär 11:00–14:30 und 17:00–21:00 Uhr.</li><li><strong>Dienstag:</strong> Ruhetag.</li><li><strong>Samstag, Sonntag und Feiertage:</strong> laut Website 12:00–21:00 Uhr.</li></ul><p>Bestelle im jeweiligen Öffnungsfenster und lass die Abholzeit bestätigen; eine Annahme kurz vor Schluss ist nicht zugesagt. Für Weihnachten, Silvester oder einen Feiertag am Dienstag kläre die tatsächliche Öffnung vorher. Das Aktionsende am 31. Dezember verspricht keine Öffnung bis Mitternacht. Weitere lokale Tipps stehen im <a href="guenstig-essen-wien.html#1210">Bezirksguide für günstiges Essen in Floridsdorf</a>.</p>`],
      ['quelle', 'Offizielle Quellen und Gültigkeit', `<p>Am <time datetime="2026-12-11">11. Dezember 2026</time> anhand der Restaurantwebsite und der dort verlinkten Speisekarte geprüft. Die Abholaktion ist <strong>bis einschließlich 31. Dezember 2026</strong> angekündigt. Die Mittagsaktion besitzt einen eigenen Zeitraum und ist davon ausgeschlossen; ihr Datum ist nicht das Ende des Abholrabatts.</p><p>Es wurde keine Bestellung oder Einlösung durchgeführt. Preise und Teilnahme vor dem Bestellen erneut abgleichen. Das vorhandene FreeFinder-Symbolfoto illustriert indisches Essen und zeigt kein dokumentiertes Haveli-Gericht.</p>`],
    ],
    faqs: [
      ['Gibt es die 20 Prozent auch auf die Haveli-Mittagsaktion?', 'Nein. Die Restaurantwebsite schließt Mittagsaktionen und andere Angebote ausdrücklich aus. Der Abholrabatt gilt nur auf Speisen.'],
      ['Wie viel kostet Butter Chicken mit Abholrabatt?', 'Aus dem regulären Kartenpreis von 13,90 € inklusive Reis ergeben sich mit 20 % Rabatt rechnerisch 11,12 €. Den aktuellen Preis und die Teilnahme dieser Speise vor der Bestellung bestätigen lassen.'],
      ['Wie bestelle ich bei Haveli Express zur Abholung?', 'Laut Restaurant telefonisch unter 0681 84308874 oder vor Ort in der Brünnerstrasse 76/3, 1210 Wien. Abholzeit und Rabatt vorab absprechen; Dienstag ist Ruhetag.'],
      ['Bis wann gilt der Haveli-Abholrabatt?', 'Laut der am 11. Dezember 2026 geprüften Website bis einschließlich 31. Dezember 2026. Die tatsächlichen Öffnungszeiten an Feiertagen und Silvester vorher bestätigen lassen.'],
    ],
    related: [['Günstig essen nach Wiener Bezirk', 'guenstig-essen-wien.html#1210'], ['Floridsdorf: lokale Angebote und Adressen', 'floridsdorf-1210-wien-angebote.html'], ['Restaurant-Gutscheine in Wien', 'restaurant-gutscheine-wien.html']],
  },
  {
    ids: ['meta-ig-18144035935652051'], slug: 'mokka-millennium-city-eroeffnung-wien', topic: 'kaffee',
    archiveSummary: 'Mokka am Handelskai: Wo die Patisserie im Center liegt und warum die Sonntagsöffnung offenblieb.',
    title: 'Mokka Millennium City: Kaffee & Mini-Törtchen um 4,90 €',
    meta: 'Mokka in der Millennium City: Am 5.–6. Dezember Kaffee und Mini-Törtchen um 4,90 €. Samstag 9–18 Uhr laut Center; Sonntagsöffnung nicht bestätigt.',
    eyebrow: 'Eröffnungsangebote · 3.–6. Dezember 2026 · 1200 Wien',
    headline: 'Mokka Millennium City: Kaffee & Mini-Törtchen um 4,90 €',
    intro: 'Die Eröffnungsangebote am Handelskai endeten am 6. Dezember 2026. Für einen Besuch bleiben die Lage im Center und die Frage nach den Sonntagszeiten wichtig.',
    published: '2026-12-03', publishedLabel: '3. Dezember 2026', modified: '2026-12-20', modifiedLabel: '20. Dezember 2026',
    dealPage: true, expires: '2026-12-06T23:59:59+01:00',
    cardLinkLabel: 'Preise und Standort ansehen',
    image: '/assets/blog/photos/cafe-breakfast.jpg', imageWidth: 1200, imageHeight: 630, imageAlt: 'Symbolfoto: Kaffee und Buttercroissant',
    sections: [
      ['preise', 'Die beiden Eröffnungspreise im Vergleich', `
        <p>Der <a href="https://www.instagram.com/p/DgcjRUoiKxl/embed/captioned/" rel="noopener">Originalbeitrag von Mokka</a> nennt Donnerstag, 3. Dezember 2026, um <strong>10:00 Uhr</strong> als Eröffnungszeit. Die angekündigten Preise gelten jeweils für die Kombination aus Kaffee und dem Gebäck des Tages:</p>
        <div class="table-scroll" role="region" aria-labelledby="preise" tabindex="0"><table><thead><tr><th scope="col">Datum 2026</th><th scope="col">Angebot</th><th scope="col">Preis</th></tr></thead><tbody>
        <tr><th scope="row">Do, 3. und Fr, 4. Dezember</th><td>Kaffee mit Buttercroissant</td><td>2,50 €</td></tr>
        <tr><th scope="row">Sa, 5. und So, 6. Dezember</th><td>Kaffee mit Mini-Törtchen</td><td>4,90 €</td></tr>
        </tbody></table></div>
        <p>Beide Preise galten für Kaffee mit Gebäck. Einen Einzelpreis für Kaffee nannte die Ankündigung nicht.</p>`],
      ['standort', 'Wo ist Mokka in der Millennium City am Handelskai?', `
        <p>Die Adresse des Centers ist <strong>Handelskai 94–96, 1200 Wien</strong>. Mokka nennt die <strong>Kinoebene</strong>; die <a href="https://millennium-city.at/shop/mokka-patisserie/" rel="noopener">Centerseite zu Mokka</a> führt die Einheit als <strong>EG | 127</strong>. Frag beim Infopunkt nach Mokka – Patisserie, wenn die Beschilderung vor Ort nicht eindeutig ist. Mit der U6 fährst du bis Handelskai. <a href="https://millennium-city.at/anreise/" rel="noopener">Anfahrt und Centeradresse</a>.</p>
        <p><a href="brigittenau-1200-wien-angebote.html">Kino, Minigolf und Spaziergänge am Handelskai</a></p>`],
      ['besuch', 'Samstag und Sonntag am Handelskai', `
        <p>Laut <a href="https://millennium-city.at/shop/mokka-patisserie/" rel="noopener">Centerseite zu Mokka</a> waren für Samstag 9 bis 18 Uhr angegeben. Für den angekündigten Sonntag fehlten Öffnungszeiten. Vor einem Sonntagsbesuch bitte bei Mokka nachfragen: <a href="tel:+4369917096510">+43 699 17096510</a>.</p>
        <p>Für andere Cafés: <a href="guenstig-fruehstuecken-wien.html">Frühstück nach Bezirk und Preis</a>.</p>`],
      ['quelle', 'Quellen und Prüfstand', `<p>Am <time datetime="2026-12-05">5. Dezember 2026</time> Angebot und Zeiten anhand des Originalposts von @mokkabaeckerei und der offiziellen Centerseite geprüft. Das sind angekündigte Eröffnungspreise; Öffnung und Bestand wurden nicht vor Ort kontrolliert. Das Kaffee- und Croissantfoto dient als Illustration.</p>`],
    ],
    faqs: [['Galten die Kombipreise in allen Mokka-Filialen?', 'Nein. Die Ankündigung nannte nur die Patisserie in der Millennium City.']],
    related: [['Günstig frühstücken in Wien', 'guenstig-fruehstuecken-wien.html'], ['Kaffee-Angebote in Wien', 'gratis-kaffee-wien.html'], ['Aktuelle Angebote in 1200 und ganz Wien', '/angebote-wien-heute.html']],
  },
  {
    slug: 'weihnachtspostamt-wien-stadthalle', topic: 'freizeit',
    title: 'Weihnachtspostamt Wien 2026: Eintritt, Zeiten und Preise',
    meta: 'Weihnachtspostamt in der Wiener Stadthalle bis 23. Dezember 2026: Eintritt frei. Öffnungszeiten, Anfahrt und Preise für Wunschbriefe und Weihnachtspost.',
    eyebrow: 'Advent mit Kindern · Eintritt frei · 1150 Wien',
    headline: 'Weihnachtspostamt Wien 2026: Was ist gratis, was kostet ein Brief?',
    intro: 'Im Studio F der Wiener Stadthalle kannst du das Weihnachtspostamt bis 23. Dezember kostenlos besuchen. Wer einen Wunschbrief ans Christkind oder Weihnachtsgrüße verschicken möchte, bezahlt ein Briefpaket. Hier findest du die aktuellen Öffnungszeiten, die Preise und die Anreise.',
    published: '2026-12-03', publishedLabel: '3. Dezember 2026', modified: '2026-12-03', modifiedLabel: '3. Dezember 2026',
    expires: '2026-12-23T19:00:00+01:00', cardLinkLabel: 'Öffnungszeiten und Briefpreise ansehen',
    image: '/assets/blog/photos/gift.jpg', imageWidth: 1200, imageHeight: 630, imageAlt: 'Symbolfoto: Geschenkbox mit Schleife',
    sections: [
      ['zeiten', 'Wann hat das Weihnachtspostamt in Wien geöffnet?', `
        <p><strong>12. November bis 23. Dezember 2026 · Studio F, Wiener Stadthalle, Roland-Rainer-Platz 1, 1150 Wien.</strong> Auf der aktuellen Seite des Veranstalters und im Besuchshinweis der Stadthalle stehen dieselben regulären Zeiten:</p>
        <ul><li><strong>Montag bis Freitag: 15:00–19:00 Uhr.</strong></li><li><strong>Samstag und Sonntag: 10:00–19:00 Uhr.</strong></li><li><strong>Gruppen nach Voranmeldung: ab 08:00 Uhr möglich.</strong> Das ist keine allgemeine Öffnungszeit für Familien.</li></ul>
        <p>Ältere Ankündigungen und die Uhrzeit bei einzelnen Termin-Kacheln weichen davon ab. Für einen Besuch am Vormittag oder am Feiertag, 8. Dezember, prüfe die aktuellen Angaben beim <a href="https://www.weihnachtspostamt.at/" rel="noopener">Weihnachtspostamt</a> und bei der <a href="https://www.stadthalle.com/de/events/alle-events/51574/Das-Weihnachtspostamt" rel="noopener">Wiener Stadthalle</a>. Für den regulären Besuch ist laut Veranstalter kein Eintrittsticket nötig.</p>`],
      ['preise', 'Was kostet ein Wunschbrief ans Christkind?', `
        <p><strong>0 € kostet das Hineingehen.</strong> Schreiben, Gestalten und Verschicken über das Weihnachtspostamt sind dagegen Teil eines kostenpflichtigen Briefpakets. Die <a href="https://press.sisteract.at/news-briefe-schreiben-freude-schenken?id=251027&amp;l=deutsch&amp;menueid=34993" rel="noopener">Preisübersicht des Veranstalters</a> nennt unter anderem:</p>
        <div class="table-scroll" role="region" aria-labelledby="preise" tabindex="0"><table><thead><tr><th scope="col">Veröffentlichte Option</th><th scope="col">Preis</th></tr></thead><tbody>
        <tr><th scope="row">Eigenen fertigen Brief mitbringen und verschicken</th><td>4,50 €</td></tr>
        <tr><th scope="row">Kleine Weihnachtspost mit Postkartenmotiv</th><td>6,50 €</td></tr>
        <tr><th scope="row">Wunschbrief ans Christkind mit Briefpapier, Stickern und Kuvert</th><td>7,50 €</td></tr>
        <tr><th scope="row">Briefpaket „Von Herzen“</th><td>9,50 €</td></tr>
        <tr><th scope="row">Paket „Das Weihnachtssiegel“</th><td>14,50 €</td></tr>
        </tbody></table></div>
        <p>Der Versand gehört laut Preisübersicht zum jeweiligen Paket. Zum Christkind-Paket erklärt der Veranstalter, dass das Original an die Eltern zurückgeschickt wird; eine persönliche Antwort des Christkinds wird nicht zugesagt. Je verkauftem Briefpaket geht 1 € an Licht ins Dunkel. Das ist keine zusätzliche Pflichtspende zum Eintritt. Vor Ort ist laut Veranstalter nur Kartenzahlung möglich; aktuelle Paketwahl und Preise vor dem Kauf prüfen.</p>`],
      ['familie', 'So planst du den Adventausflug mit Kindern', `
        <p><strong>Nur schauen:</strong> Für einen Besuch der Weihnachtskulisse braucht ihr kein Briefpaket. <strong>Mit Wunschzettel:</strong> Wer den Brief verschicken möchte, kann vorher entscheiden, ob er das fertige Schreiben mitbringt oder sich Papier und Material vor Ort aussucht. Zwei Christkind-Pakete kosten zum angekündigten Preis zusammen 15,00 €. Verfügbarkeit wurde nicht im Bestellprozess getestet.</p>
        <p>Mit der <strong>U6 bis Burggasse-Stadthalle</strong>, Ausgang Urban-Loritz-Platz, erreichst du das Gelände zu Fuß. Folge vor Ort der Beschilderung zum Studio F. Der Veranstalter nennt einen barrierefreien Zugang. <a href="https://www.stadthalle.com/de-de/information/anreise" rel="noopener">Anreise der Wiener Stadthalle</a>. Wer noch etwas draußen machen möchte, findet weitere <a href="weihnachtsmaerkte-wien.html#mit-kindern">Gratis-Tipps mit Kindern im Advent</a>.</p>`],
      ['quelle', 'Quellen und Stand', `<p>Geprüft am <time datetime="2026-12-03">3. Dezember 2026</time> auf der Veranstalterseite, der aktuellen Veranstaltungsseite der Stadthalle und in der veröffentlichten Paketübersicht. Das Geschenkfoto ist ein Symbolfoto und zeigt nicht das Studio F. Es wurde kein Briefpaket gekauft.</p>`],
    ],
    faqs: [
      ['Ist das Weihnachtspostamt Wien gratis?', 'Ja, der Besuch im Studio F ist kostenlos und laut Veranstalter ohne Eintrittsticket möglich. Briefpakete und Versand eines eigenen Briefes sind kostenpflichtig.'],
      ['Wie lange ist das Weihnachtspostamt in der Wiener Stadthalle offen?', 'Bis einschließlich 23. Dezember 2026. Regulär Montag bis Freitag 15:00 bis 19:00 Uhr, Samstag und Sonntag 10:00 bis 19:00 Uhr.'],
      ['Was kostet der Brief ans Christkind?', 'Das angekündigte Christkind-Paket kostet 7,50 €. Der Versand eines eigenen fertigen Briefes ist in der Preisübersicht mit 4,50 € ausgewiesen.'],
    ],
    related: [['Weihnachtsmärkte und Gratis-Ausflüge in Wien', 'weihnachtsmaerkte-wien.html'], ['Gratis-Adventkonzerte in Wien', 'gratis-adventkonzerte-wien.html'], ['Gratis in Wien am Wochenende', 'gratis-wien-wochenende.html']],
  },
  {
    slug: 'gratis-adventkonzerte-wien', topic: 'freizeit',
    title: 'Gratis-Konzerte Wien: Wintermarkt im Prater 2026/27',
    meta: 'Sechs Gratis-Konzerte am Riesenradplatz vom 27. Dezember bis 6. Jänner. Termine, Uhrzeit und Öffi-Anfahrt zum Wintermarkt im Wiener Prater.',
    jump: ['termine', 'Termine und Anfahrt'],
    eyebrow: 'Live-Musik · Leopoldstadt',
    headline: 'Gratis-Konzerte im Wiener Prater: 27. Dezember bis 6. Jänner',
    intro: 'Live-Musik bei freiem Eintritt am Riesenradplatz in 1020 Wien. Zwischen 27. Dezember 2026 und 6. Jänner 2027 nennt der Veranstalter sechs Abendkonzerte von 19 bis 20:30 Uhr.',
    published: '2026-12-03', publishedLabel: '3. Dezember 2026', modified: '2026-12-26', modifiedLabel: '26. Dezember 2026',
    expires: '2027-01-06T20:30:00+01:00', cardLinkLabel: 'Termine und Anfahrt ansehen', refreshCard: true,
    image: '/assets/blog/photos/riesenrad.jpg', imageWidth: 1200, imageHeight: 630,
    imageAlt: 'Symbolbild: Wiener Riesenrad mit roten Kabinen',
    sections: [
      ['termine', 'Wann spielen die Bands am Riesenradplatz?', `
        <p>Alle sechs Termine beginnen um <strong>19 Uhr</strong>; das Programm nennt jeweils <strong>20:30 Uhr</strong> als Ende.</p>
        <div class="table-scroll" role="region" aria-labelledby="termine" tabindex="0"><table class="guide-compare"><thead><tr><th scope="col">Datum</th><th scope="col">Live auf der Bühne</th></tr></thead><tbody>
          <tr data-valid-through="2026-12-27T20:30:00+01:00"><th scope="row"><time datetime="2026-12-27">So, 27.12.2026</time></th><td>Johnny Favourit</td></tr>
          <tr data-valid-through="2026-12-30T20:30:00+01:00"><th scope="row"><time datetime="2026-12-30">Mi, 30.12.2026</time></th><td>FreeMenSingers</td></tr>
          <tr data-valid-through="2027-01-01T20:30:00+01:00"><th scope="row"><time datetime="2027-01-01">Fr, 1.1.2027</time></th><td>Maalo</td></tr>
          <tr data-valid-through="2027-01-02T20:30:00+01:00"><th scope="row"><time datetime="2027-01-02">Sa, 2.1.2027</time></th><td>MisSiss &amp; the Soulistics</td></tr>
          <tr data-valid-through="2027-01-03T20:30:00+01:00"><th scope="row"><time datetime="2027-01-03">So, 3.1.2027</time></th><td>Mini &amp; Claus</td></tr>
          <tr data-valid-through="2027-01-06T20:30:00+01:00"><th scope="row"><time datetime="2027-01-06">Mi, 6.1.2027</time></th><td>Max Shelly &amp; Band</td></tr>
        </tbody></table></div>
        <p>Am 1. Jänner ist Maalo das Abendkonzert. Das Public Viewing des Neujahrskonzerts am Vormittag ist ein eigener Programmpunkt.</p>`],
      ['karmelitermarkt', 'Anfahrt zum Riesenradplatz in 1020 Wien', `
        <p>Fahr mit U1, U2 oder der S-Bahn bis <strong>Praterstern</strong>. Von dort gehst du zu Fuß Richtung Riesenrad; die Bühne steht am Wintermarkt am Riesenradplatz. <a href="https://www.google.com/maps/dir/?api=1&amp;destination=Riesenradplatz+1+1020+Wien&amp;travelmode=transit" rel="noopener">Route mit Öffis ansehen</a>.</p>
        <p>Wintermarkt und Konzerte sind gratis zugänglich. Essen, Getränke und die Fahrt mit dem Riesenrad sind nicht im freien Eintritt enthalten. Bei Wetterumschwung oder auf dem Weg von weiter weg vorab beim Veranstalter nachsehen.</p>`],
      ['zaehlkarten', 'Archiv: Adventkonzerte vor Weihnachten', `
        <p>Die Adventtermine am 21. Dezember bei carla Nord und am 22. Dezember bei IKEA Wien Nord sind vorbei. Der Termin am Handelskai am 20. Dezember wurde <a href="https://www.mdw.ac.at/veranstaltung/?g=88826&amp;v=119214" rel="noopener">von der mdw abgesagt</a>. Die Details stehen im <a href="mdw-pop-up-adventkalender-wien-gratis.html">Besuchsratgeber zum Pop-up-Adventkalender</a>.</p><p>Auch der <a href="x-mak-wintermarkt-wien-gratis.html">X-MAK Wintermarkt</a> ist beendet. Ein anderer Gratis-Tipp in der Leopoldstadt: der <a href="modellbahn-mexikoplatz-wien-gratis.html">Modellbahnclub am Mexikoplatz</a> mit veröffentlichten Fahrtagen.</p>`],
      ['quelle', 'Programm und Prüfstand', `<p>Am <time datetime="2026-12-26">26. Dezember 2026</time> mit dem <a href="https://www.wintermarkt.at/fileadmin/user_upload/Wintermarkt/Dokumente/20261012_Wintermarkt_am_Riesenradplatz_Prater_So_gro%C3%9F_wie_nie_.pdf#page=3" rel="noopener">offiziellen Wintermarkt-Programm</a> und den <a href="https://www.wintermarkt.at/faq/" rel="noopener">Infos zu Eintritt und Anfahrt</a> abgeglichen. Der Veranstalter kann das Programm ändern.</p>`],
    ],
    faqs: [
      ['Sind die Konzerte im Prater gratis?', 'Ja. Der Veranstalter nennt freien Eintritt zum Wintermarkt und zu den Konzerten am Riesenradplatz. Essen, Getränke und Fahrgeschäfte sind nicht enthalten.'],
      ['Wann findet das letzte Wintermarkt-Konzert statt?', 'Laut Programm spielt Max Shelly & Band am 6. Jänner 2027 von 19 bis 20:30 Uhr am Riesenradplatz.'],
    ],
    related: [['Weihnachtsmärkte Wien 2026', 'weihnachtsmaerkte-wien.html'], ['Silvester in Wien gratis feiern', 'silvester-wien-gratis.html'], ['Weitere kostenlose Freizeitangebote', 'kostenlose-freizeitangebote-wien.html']],
  },
  {
  "ids": [
    "instagram-ai-d0f02774b0df"
  ],
  "slug": "dcip-bistro-pizza-1plus1-wien-favoriten",
  "topic": "essen",
  "title": "DCIP Bistro Wien: Pizza 1+1 zur Abholung in Favoriten",
  "meta": "Zwei Pizzen, die günstigere gratis: DCIP Bistro in 1100 Wien bietet 1+1 zur Abholung bis 31. Jänner 2027. Mit Telefon, Adresse, Zeiten und Bestellcheck.",
  "eyebrow": "Pizza zur Abholung · 1100 Wien",
  "headline": "DCIP Bistro: Pizza 1+1 zur Abholung in Wien-Favoriten",
  "intro": "Zwei neapolitanische Pizzen abholen und nur die teurere bezahlen: DCIP Bistro kündigt bis 31. Jänner 2027 eine 1+1-Aktion in der Hintschiggasse an. So bestellst du telefonisch, prüfst den Gesamtpreis und planst die Abholung.",
  "published": "2026-12-03",
  "publishedLabel": "3. Dezember 2026",
  "modified": "2026-12-03",
  "modifiedLabel": "3. Dezember 2026",
  "dealPage": true,
  "expires": "2027-01-31T23:59:59+01:00",
  "image": "/assets/blog/photos/pizza.jpg",
  "imageWidth": 1200,
  "imageHeight": 630,
  "imageAlt": "Symbolfoto: Pizza Margherita",
  "sections": [
    [
      "angebot",
      "Welche Pizza ist bei DCIP gratis?",
      "<p>Beim Kauf einer neapolitanischen Pizza bekommst du laut <a href=\"https://www.instagram.com/p/DgaaIoeiAls/\" rel=\"noopener\" data-track=\"deal_outbound\">Originalankündigung von DCIP Bistro</a> eine zweite <strong>mit gleichem oder niedrigerem Wert gratis</strong>. Die Aktion gilt ausschließlich für <strong>Abholung</strong>. Für das Essen im Restaurant oder eine Zustellung ist dieser Vorteil nicht angekündigt. Andere Angebote oder Rabatte sind nicht kombinierbar.</p><p>Die Auswahl ist im Beitrag als neapolitanische Pizza beschrieben. Eine einzelne Sortenliste und feste Europreise stehen dort nicht. Lass dir deshalb bei deiner Bestellung die beiden gewünschten Pizzen und den zu zahlenden Betrag bestätigen. Getränke oder Beilagen sind nicht als Teil der Aktion genannt.</p>"
    ],
    [
      "preisvergleich",
      "1+1 vergleichen: Wann entspricht das dem halben Preis?",
      "<p>Bei <strong>zwei gleich teuren Pizzen</strong> entspricht die kostenlose zweite rechnerisch 50 Prozent des gemeinsamen regulären Pizzapreises. Teilt ihr euch die Rechnung zu zweit, zahlt jede Person die Hälfte des Preises einer Pizza. Das ist eine Rechnung zur beworbenen Regel, kein zusätzliches Menüangebot.</p><p>Wählst du zwei unterschiedlich teure Pizzen, entfällt der Preis der günstigeren. Die Ersparnis am regulären Gesamtbetrag liegt dann unter 50 Prozent. Vergleiche deshalb den Betrag für eure tatsächlich gewünschten Sorten. Nur eine größere Pizza zu bestellen oder zusätzliche Speisen zu kaufen ist eine andere Zusammenstellung; daraus folgt kein weiterer Gratisanspruch.</p><p>Ein fixer Preis pro Person lässt sich ohne aktuelle Karte nicht seriös nennen. Für den Vergleich mit einer Liefer-App zählen außerdem deren eigener Artikelpreis und sämtliche Gebühren. Übertrage die Abholaktion nicht automatisch auf einen Online-Warenkorb.</p>"
    ],
    [
      "bestellen",
      "Telefonisch bestellen: drei Schritte vor der Abholung",
      "<ol><li><strong>Anrufen:</strong> Unter <a href=\"tel:+436765912424\">+43 676 5912424</a> die 1+1-Abholaktion nennen und nach der aktuellen Auswahl fragen.</li><li><strong>Bestellung abgleichen:</strong> Beide Pizzen, mögliche Aufpreise und den Gesamtbetrag bestätigen lassen. Falls du einen anderen Rabatt hast, vorab vergleichen: Kombinieren ist ausgeschlossen.</li><li><strong>Abholzeit vereinbaren:</strong> Erst mit bestätigter Bestellung zur Hintschiggasse fahren und vor dem Bezahlen kontrollieren, dass die zweite Pizza korrekt berücksichtigt wurde.</li></ol><p>Die telefonische Bestellmöglichkeit stammt aus der Ankündigung. Eine bestimmte Wartezeit oder freie Abholzeit ist damit nicht zugesagt. Wenn du für mehrere Personen bestellst, kläre direkt, wie viele Aktionspaare der Betrieb für deine Bestellung annimmt. Eine unbegrenzte Mehrfachnutzung ist nicht veröffentlicht.</p>"
    ],
    [
      "adresse",
      "Hintschiggasse 1: Standort und Abendzeiten",
      "<p>Die Abholadresse lautet <strong>Hintschiggasse 1, 1100 Wien</strong>. Der Beitrag nennt <strong>Montag bis Sonntag von 18:00 bis 22:30 Uhr</strong> als Öffnungszeiten. Plane die Bestellung innerhalb dieses Abendfensters; die Annahme eines Auftrags kurz vor Schluss ist damit nicht garantiert.</p><p>Die Aktion ist an diese im Original genannte Adresse gebunden. Andere Lokale mit ähnlichem Namen sind dadurch nicht einbezogen. Für einen Besuch an Feiertagen oder zum Jahreswechsel bestätige die tatsächlichen Zeiten beim Bestellen. Weitere konkrete Adressen findest du im <a href=\"guenstig-essen-wien.html#1100\">Bezirksguide für günstiges Essen in Favoriten</a>.</p>"
    ],
    [
      "quelle",
      "Gültigkeit und offizielle Quelle",
      "<p>Geprüft am <time datetime=\"2026-12-03\">3. Dezember 2026</time>: der <a href=\"https://www.instagram.com/p/DgaaIoeiAls/embed/captioned/\" rel=\"noopener\">öffentlich lesbare Originalbeitrag</a> des <a href=\"https://www.instagram.com/dcip.bistro/\" rel=\"noopener\">Händleraccounts @dcip.bistro</a>. Die angekündigte Aktion läuft <strong>bis einschließlich 31. Jänner 2027</strong>.</p><p>Es wurde keine Bestellung oder persönliche Einlösung durchgeführt. Das Pizza-Symbolfoto stammt aus dem vorhandenen FreeFinder-Bestand und zeigt kein dokumentiertes DCIP-Produkt.</p>"
    ]
  ],
  "faqs": [
    [
      "Gilt die DCIP-Pizzaaktion auch für Lieferung?",
      "Nein. Die Händlerankündigung beschränkt die 1+1-Aktion auf Abholung in der Hintschiggasse 1, 1100 Wien."
    ],
    [
      "Welche der zwei Pizzen ist gratis?",
      "Die zweite Pizza muss gleich viel oder weniger kosten. Bei unterschiedlichen Preisen ist die günstigere gratis. Andere Rabatte sind nicht kombinierbar."
    ],
    [
      "Bis wann gilt Pizza 1+1 bei DCIP Bistro?",
      "Laut dem am 3. Dezember 2026 geprüften Originalbeitrag bis einschließlich 31. Jänner 2027. Bestellt wird telefonisch unter +43 676 5912424; als Öffnungszeiten nennt der Beitrag täglich 18:00–22:30 Uhr."
    ]
  ],
  "related": [
    [
      "Günstig essen in Favoriten",
      "guenstig-essen-wien.html#1100"
    ],
    [
      "1+1-Angebote in Wien vergleichen",
      "eins-plus-eins-wien.html"
    ],
    [
      "Weitere Restaurant-Gutscheine",
      "restaurant-gutscheine-wien.html"
    ]
  ]
},
  {
    slug: 'gratis-museen-wien-erster-sonntag', topic: 'freizeit',
    title: 'Gratis Museen in Wien am ersten Sonntag: vier Standorte',
    meta: 'Vier Standorte des Wien Museums am ersten Sonntag gratis: Öffnungszeiten, Adressen und Zugang. Der erste Termin 2027 ist Sonntag, 3. Jänner.',
    eyebrow: 'Eintritt frei · Wien Museum',
    headline: 'Vier Museen in Wien mit freiem Eintritt am ersten Sonntag',
    intro: 'Am ersten Sonntag im Monat sind Dauer- und Sonderausstellungen an den geöffneten Standorten des Wien Museums gratis. Hier findest du vier Adressen mit Sonntagszeiten und erfährst, welche Häuser du mit Rollstuhl oder bei Winterpausen besser anders einplanst.',
    published: '2026-12-02', publishedLabel: '2. Dezember 2026', modified: '2026-12-26', modifiedLabel: '26. Dezember 2026', dealPage: true, refreshCard: true,
    jump: ['oeffnungszeiten', 'Öffnungszeiten und Zugang'],
    cardLinkLabel: 'Gratis-Museen und Zeiten ansehen',
    image: '/assets/blog/photos/museum.jpg', imageWidth: 1200, imageHeight: 630, imageAlt: 'Symbolfoto: Ausstellungsraum mit Gemälden',
    sections: [
      ['oeffnungszeiten', 'Welche Häuser öffnen am ersten Sonntag gratis?', `
        <p><strong>Quellenstand: <time datetime="2026-12-26">26. Dezember 2026</time>.</strong> Die <a href="https://www.wienmuseum.at/besucherinformation" rel="noopener">Regel des Wien Museums</a> betrifft Dauer- und Sonderausstellungen an seinen geöffneten Standorten. Sie gilt nicht automatisch für andere Wiener Museen oder für gebuchte Führungen.</p>
        <p data-valid-through="2027-01-03T18:00:00+01:00"><strong>Erster Sonntag 2027: 3. Jänner.</strong> Für die vier Häuser unten gelten nach aktuellem Stand die veröffentlichten Sonntagszeiten. Die Schließung aller Standorte am Neujahrstag, 1. Jänner, ist davon getrennt.</p>
        <h3>Wien Museum am Karlsplatz</h3><p><strong>10:00–18:00 Uhr · Karlsplatz 8, 1040 Wien.</strong> Die Dauerausstellung zur Wiener Stadtgeschichte ist ohnehin kostenlos. Am ersten Sonntag kommen die geöffneten Sonderausstellungen hinzu. Ab zehn Personen ist eine Terminreservierung nötig. Für einen Besuch ohne Stufen ist das Haupthaus die Alternative zu den drei unten genannten Standorten. <a href="https://www.wienmuseum.at/wien_museum" rel="noopener">Öffnungszeiten am Karlsplatz</a> · <a href="https://www.wienmuseum.at/eintrittspreise" rel="noopener">Eintritt und Gruppenregel</a>.</p>
        <h3>Römermuseum am Hohen Markt</h3><p><strong>10:00–17:00 Uhr · Hoher Markt 3, 1010 Wien.</strong> Das Museum zeigt Funde aus dem römischen Vindobona und Reste antiker Bauten. Der Treppenlift wird laut Museum saniert; derzeit nicht mit Rollstuhl zugänglich. Ein separat gebuchtes Programm ist nicht automatisch gratis. <a href="https://www.wienmuseum.at/roemermuseum" rel="noopener">Sonntagszeiten und Eintritt</a>.</p>
        <h3>Uhrenmuseum in der Innenstadt</h3><p><strong>10:00–17:00 Uhr · Schulhof 2, 1010 Wien.</strong> Die Sammlung reicht von historischen Taschen- und Wanduhren bis zu einem großen Turmuhrwerk. Die Ausstellungsräume erreichst du nur über eine Wendeltreppe. Für einen stufenlosen Besuch geh stattdessen zum Karlsplatz. <a href="https://www.wienmuseum.at/uhrenmuseum" rel="noopener">Zeiten, Eintritt und Zugang</a>.</p>
        <h3>Beethoven Museum in Heiligenstadt</h3><p><strong>10:00–13:00 und 14:00–17:00 Uhr · Probusgasse 6, 1190 Wien.</strong> Das Museum erzählt anhand von Dokumenten und Hörbeispielen von Beethovens Zeit in Heiligenstadt. Zwischen 13:00 und 14:00 Uhr ist es geschlossen. Die Räume sind nur über Stufen und Treppen erreichbar. <a href="https://www.wienmuseum.at/beethoven_museum" rel="noopener">Sonntagszeiten, Mittagspause und Eintritt</a>.</p>`],
      ['planung', 'So planst du den Gratis-Museumssonntag', `
        <p><strong>Für zwei Stationen in der Innenstadt:</strong> Kombiniere Römermuseum und Uhrenmuseum. Beide öffnen von 10 bis 17 Uhr. Plane für den Einlass etwas Spielraum ein. <strong>Mit Kindern bei Regen:</strong> Das Wien Museum am Karlsplatz ist eine Option, wenn ihr lieber an einem Ort bleibt. Gruppen ab zehn planen den Termin im Voraus.</p>
        <p>Gratis ist der beschriebene Ausstellungseintritt. Verkehrsmittel, Cafébesuch, Führungen und Sonderveranstaltungen können separat kosten. Prüfe für ein konkretes Programm, ob ein Ticket oder eine Anmeldung nötig ist. Für diesen Guide wurden keine Plätze reserviert.</p>`],
      ['geschlossen', 'Winterpausen und vorübergehend geschlossene Häuser', `
        <ul><li><a href="https://www.wienmuseum.at/pratermuseum" rel="noopener">Pratermuseum</a>: laut Betreiber Winterpause vom 1. November bis 14. März.</li>
        <li><a href="https://www.wienmuseum.at/hermesvilla" rel="noopener">Hermesvilla</a>: laut Betreiber Winterpause vom 1. Oktober bis 1. Mai.</li>
        <li><a href="https://www.wienmuseum.at/virgilkapelle" rel="noopener">Virgilkapelle</a>: vorübergehend wegen Restaurierungsarbeiten geschlossen.</li></ul>
        <p>Die Eintrittsregel öffnet keine geschlossenen Standorte. Nutze die verlinkte Standortseite, wenn du den Guide für einen anderen ersten Sonntag liest.</p>`],
    ],
    faqs: [
      ['Was ist am ersten Sonntag im Wien Museum gratis?', 'An den geöffneten Standorten des Wien Museums ist am ersten Sonntag der Eintritt zu Dauer- und Sonderausstellungen frei. Führungen und eigene Veranstaltungen haben separate Bedingungen.'],
      ['Ist das Wien Museum am Karlsplatz nur am ersten Sonntag gratis?', 'Nein. Die Dauerausstellung „Wien. Meine Geschichte“ ist auch an anderen geöffneten Tagen kostenlos.'],
      ['Hat das Pratermuseum am 3. Jänner offen?', 'Nein. Der Standort ist laut Wien Museum in der Winterpause.'],
    ],
    related: [['Wien. Meine Geschichte: kostenloser Eintritt', 'wien-meine-geschichte-gratis-eintritt.html'], ['Kostenlose Freizeit in Wien', 'kostenlose-freizeitangebote-wien.html']],
  },
  {
    slug: 'silvester-wien-gratis', topic: 'freizeit', refreshCard: true,
    title: 'Silvester Wien 2026 & Neujahr 2027: Gratis feiern im Prater',
    meta: 'Silvester in Wien gratis: Silvesterpfad, Walzer und Prater mit Uhrzeiten. Am 1. Jänner 2027 das Neujahrskonzert an zwei Plätzen sehen und abends Maalo hören.',
    eyebrow: 'Eintritt frei · Silvester 2026 und Neujahr 2027',
    headline: 'Silvester und Neujahr in Wien: Gratis-Programm für 2026/27',
    jump: ['neujahr', 'Zum 1. Jänner'],
    intro: 'Silvester beginnt in Wien auf Wunsch schon im Museum. Danach kannst du am Graben Walzer tanzen oder im Prater bis 2 Uhr feiern. Am Neujahrstag gibt es zwei Plätze für die Konzertübertragung und am Abend ein Gratis-Konzert am Riesenrad.',
    published: '2026-12-02', publishedLabel: '2. Dezember 2026', modified: '2026-12-20', modifiedLabel: '20. Dezember 2026',
    expires: '2027-01-01T23:59:59+01:00', cardLinkLabel: 'Silvester und Neujahr planen',
    image: '/assets/blog/photos/riesenrad.jpg', imageWidth: 1200, imageHeight: 630,
    imageAlt: 'Symbolbild: Riesenrad mit roten Kabinen',
    sections: [
      ['vergleich', '31. Dezember: Wie viel Zeit hast du?', `
        <p><a href="#vormittag">Vormittag im Museum</a> · <a href="#silvesterpfad">Nachmittag in der Innenstadt</a> · <a href="#prater">Abend am Riesenradplatz</a> · <a href="#neujahr">Programm zu Neujahr</a></p>
        <h3 id="vormittag">Noch vor dem Trubel: zwei Museen mit verkürzter Öffnung</h3>
        <ul>
          <li data-valid-through="2026-12-31T12:00:00+01:00"><strong>09:00 bis 12:00 Uhr:</strong> Im <a href="https://www.wien.gv.at/zusammenleben/feuerwehr-museum" rel="noopener">Feuerwehrmuseum</a>, Am Hof 7, 1010 Wien, kannst du historische Ausrüstung anschauen. Von hier sind es nur wenige Schritte zum Graben.</li>
          <li data-valid-through="2026-12-31T14:00:00+01:00"><strong>10:00 bis 14:00 Uhr:</strong> Im <a href="https://www.wienmuseum.at/wien_museum" rel="noopener">Wien Museum</a>, Karlsplatz 8, 1040 Wien, ist die Dauerausstellung „Wien. Meine Geschichte“ gratis. Sonderausstellungen kosten extra. <a href="https://www.wienmuseum.at/eintrittspreise" rel="noopener">Gruppen ab zehn Personen müssen reservieren</a>.</li>
        </ul>`],
      ['silvesterpfad', 'Wiener Silvesterpfad in der Innenstadt: 14:00 bis 02:00 Uhr', `
        <p><strong>Quellenstand: <time datetime="2026-12-20">20. Dezember 2026</time>.</strong> Der Silvesterpfad findet <strong>am Donnerstag, 31. Dezember 2026, von 14:00 bis 02:00 Uhr am 1. Jänner</strong> statt. Der Eintritt ist frei. Für einen Spaziergang im 1. Bezirk bietet sich die Strecke ab Freyung über Am Hof und Graben zum Stephansplatz an. Mit Kärntner Straße, Neuem Markt, Rathausplatz und dem Riesenradplatz im Prater sind es insgesamt acht Schauplätze.</p>
        <p><strong>Mit Kindern oder zum Tanzen:</strong> Für den Nachmittag sind Kinderprogramm und Walzerkurse am Graben angekündigt. Schau vor dem Aufbruch ins <a href="https://wienersilvesterpfad.at/" rel="noopener">Programm des Silvesterpfads</a>, wenn du bei einem Tanzkurs mitmachen möchtest. Die Bühnen beginnen nicht alle gleichzeitig. <a href="https://www.wien.info/de/aktuell/veranstaltungen/wiener-silvesterpfad-2024-1046670" rel="noopener">Zeiten und Eintritt bei WienTourismus</a>.</p>`],
      ['prater', 'Silvester am Riesenradplatz: Wintermarkt ab 12:00 Uhr', `
        <p><strong>Riesenradplatz 2, 1020 Wien.</strong> Der Wintermarkt öffnet am 31. Dezember um <strong>12:00 Uhr</strong>. Das Bühnenprogramm läuft laut Prater Wien von <strong>18:00 bis 02:00 Uhr</strong> mit DJs und Live-Musik. Eintritt und Bühnenprogramm sind kostenlos. Fahrgeschäfte, Essen und Getränke sind nicht enthalten.</p>
        <p><strong>Musik am 31. Dezember:</strong> Von 18 bis 20 Uhr läuft die Radio Arabella DJ Night. Danach legt DJ Simon bis 22 Uhr auf. Wer zum Live-Auftritt von Sam Brisbe &amp; Friends kommt, plant für 22 bis 2 Uhr.</p>
        <p><strong>Ab 18:00 Uhr:</strong> An den Zugängen gibt es Kontrollen; Fahrräder und Kinderwagen dürfen dann laut Veranstalter nicht auf den Platz. Wer mit Kinderwagen kommt, plant besser einen Marktbesuch am Nachmittag oder prüft den ausgewiesenen Abstellbereich vorab. <a href="https://www.wintermarkt.at/silvester/neujahr/" rel="noopener">Programm, Einlass und Regeln des Wintermarkts</a>.</p>`],
      ['neujahr', 'Neujahr in Wien: Was ist am 1. Jänner 2027 gratis?', `
        <p data-valid-through="2027-01-01T14:00:00+01:00"><strong>Freitag, 1. Jänner: Riesenradplatz und Stephansplatz.</strong> Am <a href="https://www.wintermarkt.at/silvester/neujahr/" rel="noopener">Riesenradplatz 2 in 1020 Wien</a> startet das Public Viewing um <strong>11:00 Uhr</strong>. Das <a href="https://www.wienerphilharmoniker.at/de/konzerte/neujahrskonzert/10876/" rel="noopener">Neujahrskonzert im Musikverein</a> selbst beginnt um <strong>11:15 Uhr</strong>. Ab dann zeigt auch der Stephansplatz in 1010 Wien das Konzert. Die <a href="https://www.wien.info/de/aktuell/weihnachten/silvester-358870" rel="noopener">Übertragungen unter freiem Himmel</a> sind kostenlos, der Eintritt in den Musikverein ist nicht inbegriffen.</p>
        <h3>Nachmittags ins Grüne statt vor verschlossene Türen</h3>
        <p>Das Wien Museum am Karlsplatz und das Feuerwehrmuseum bleiben am 1. Jänner geschlossen. Im zweiten Bezirk bietet sich stattdessen der <a href="https://www.bundesgaerten.at/augarten/oeffnungszeiten.html" rel="noopener">Augarten</a> für einen Spaziergang bis 17:30 Uhr an. Im Westen ist der <a href="https://www.schoenbrunn.at/besucher-informationen/oeffnungszeiten/" rel="noopener">Schönbrunner Schlosspark</a> von 06:30 bis 17:30 Uhr frei zugänglich. Schloss und Tiergarten kosten separat.</p>
        <h3>Abends Livemusik im Prater</h3>
        <p data-valid-through="2027-01-01T20:30:00+01:00"><strong>19:00 bis 20:30 Uhr:</strong> Maalo spielt am Riesenradplatz. Auch wer die Übertragung am Vormittag verpasst hat, kann für dieses <a href="https://www.wintermarkt.at/fileadmin/user_upload/Wintermarkt/Dokumente/20261012_Wintermarkt_am_Riesenradplatz_Prater_So_gro%C3%9F_wie_nie_.pdf#page=3" rel="noopener">Gratis-Konzert am Neujahrsabend (Programm, S. 3)</a> vorbeikommen. Speisen und Getränke kosten extra.</p>
        <p>Am 3. Jänner ist der Eintritt ins Römermuseum frei. Wegen der Treppenlift-Sanierung ist es laut Museum aktuell nicht mit Rollstuhl zugänglich. Die <a href="weihnachtsmaerkte-wien.html#museumssonntag">stufenlose Alternative am Karlsplatz</a> ist ein Gratis-Atelier für Familien ab 6 Jahren. <a href="weihnachtsmaerkte-wien.html#jaenner">Tipps bis Dreikönig</a> · <a href="/assets/FreeFinder-Weihnachtsferien-Wien-2026-27.pdf">Ferienplan mit Alter und Zugang (PDF)</a>.</p>`],
      ['planung', 'So planst du einen Silvesterabend ohne Eintritt', `
        <p><strong>Mit Kindern am 31. Dezember:</strong> Das <a href="https://www.rauchfangkehrermuseum.at/event/6/" rel="noopener">Rauchfangkehrermuseum</a> in der Klagbaumgasse 4, 1040 Wien, öffnet von 14:00 bis 17:00 Uhr bei freiem Eintritt. Laut <a href="https://wienxtra.at/kinderinfo/silvester" rel="noopener">WIENXTRA-Kinderinfo</a> ist keine Anmeldung nötig. Eine Altersgrenze ist dort nicht angegeben.</p>
        <p><strong>Mit Kinderwagen:</strong> Für einen Marktbesuch am Riesenradplatz bleibt die Zeit zwischen 12 und 18 Uhr. Danach sind Kinderwagen auf dem Platz nicht mehr erlaubt. <strong>Zum Feiern am Abend:</strong> Such dir einen der beiden Bereiche aus und prüfe vor dem Aufbruch die Rückfahrt mit <a href="https://www.wienerlinien.at/wienmobil-app" rel="noopener">WienMobil</a>. Der Guide setzt keinen Sonderfahrplan voraus.</p>
        <p>Wer vor dem Jahreswechsel auf einen Markt will, findet im <a href="weihnachtsmaerkte-wien.html#nach-weihnachten">Weihnachtsmarkt-Guide</a> die Stände, die nach Weihnachten noch offen sind.</p>`],
    ],
    faqs: [
      ['Kostet der Wiener Silvesterpfad 2026 Eintritt?', 'Nein. Das Straßenprogramm ist kostenlos; Essen und Getränke bezahlst du separat.'],
      ['Wann beginnt Silvester im Prater?', 'Der Wintermarkt am Riesenradplatz öffnet am 31. Dezember um 12:00 Uhr. Das Bühnenprogramm und die Zugangskontrollen beginnen um 18:00 Uhr.'],
      ['Wo sehe ich das Neujahrskonzert 2027 ohne Ticket für den Musikverein?', 'Am Riesenradplatz beginnt das Public Viewing um 11:00 Uhr. Um 11:15 Uhr startet das Konzert, das auch am Stephansplatz zu sehen ist.'],
    ],
    related: [['Offene Weihnachtsmärkte nach Weihnachten', 'weihnachtsmaerkte-wien.html#nach-weihnachten'], ['Gratis-Tipps fürs Wochenende', 'gratis-wien-wochenende.html'], ['Kostenlose Freizeit in Wien', 'kostenlose-freizeitangebote-wien.html']],
  },
  {
    slug: 'guenstig-doener-wien', topic: 'essen',
    title: 'Günstiger Döner in Wien: 4 Adressen und Preise',
    meta: 'Günstigen Döner in Wien finden: vier Adressen in Leopoldstadt, Margareten, Simmering und Rudolfsheim. Preise im Lokal und online klar getrennt.',
    eyebrow: 'Döner-Preisvergleich · 4 Wiener Bezirke',
    headline: 'Günstiger Döner in Wien: Was kostet ein Kebap?',
    intro: 'Vier Wiener Adressen, vier veröffentlichte Preise: vom Hühner-Kebap im Onlineshop bis zum Kebab mit Getränk in der Leopoldstadt. Bei der Auswahl zählt auch, ob du vor Ort kaufst oder bestellst.',
    published: '2026-12-02', publishedLabel: '2. Dezember 2026', modified: '2026-12-02', modifiedLabel: '2. Dezember 2026',
    cardLinkLabel: 'Döner-Preise nach Bezirk vergleichen',
    image: '/assets/blog/photos/kebab.jpg', imageWidth: 1200, imageHeight: 630, imageAlt: 'Symbolfoto: Döner im Fladenbrot',
    sections: [
      ['preise', 'Döner und Kebap: vier veröffentlichte Preise', `
        <p><strong>Quellenstand: <time datetime="2026-12-02">2. Dezember 2026</time>.</strong> Die Preise stehen in Händlerankündigungen und Onlinekarten. Bei Onlinebestellungen sind sie Artikelpreise vor möglichen Gebühren. Die Auswahl ist keine Rangliste und keine Aussage über den günstigsten Döner in ganz Wien.</p>
        <div class="table-scroll" role="region" aria-labelledby="preise" tabindex="0"><table><thead><tr><th scope="col">Lokal und Adresse</th><th scope="col">Preis und Bestellart</th></tr></thead><tbody>
        <tr><th scope="row">Nur Kebap · 1050<br>Wiedner Hauptstraße 144</th><td><strong>4,50 €</strong> regulärer Online-Artikelpreis fürs Hühner-Kebap-Sandwich; Kalb stand bei <strong>4,90 €</strong>. Das Menü mit Hühner-Kebap und Getränk kostet regulär <strong>5,50 €</strong> online. <a href="https://nur-kebap05.at/" rel="noopener">Onlineshop des Lokals</a> · <a href="https://nur-kebap05.at/nur-kebap/delivery" rel="noopener">Kebap-Karte</a>.</td></tr>
        <tr><th scope="row">Abra Kebapra · 1020<br>Vorgartenstraße 144</th><td><strong>5,00 €</strong> für Kebab nach Wahl plus Pepsi oder Ayran laut aktueller Händlerankündigung für den Standort bei der U1 Vorgartenstraße. Kein fixes Ende veröffentlicht. <a href="https://www.instagram.com/p/DgVZeXSoixf/embed/captioned/" rel="noopener">Originalangebot</a>.</td></tr>
        <tr><th scope="row">Shirin’s · 1110<br>Geiselbergstraße 27–31/6/R01</th><td><strong>6,50 €</strong> für das Hühner-Sandwich mit Kebapfleisch, ohne Getränk. Das Rind-Sandwich kostet dort <strong>6,90 €</strong>. <a href="https://wolt.com/de-at/aut/vienna/restaurant/shirins-bowls-sandwichs-wraps" rel="noopener">Menüpreis bei Wolt</a>.</td></tr>
        <tr><th scope="row">Arya Kebap-Pizza · 1150<br>Ullmannstraße 56</th><td><strong>6,90 €</strong> für das Hühner-Kebab-Sandwich, ohne Getränk. Der Hühner-Dürüm kostet <strong>7,50 €</strong>. <a href="https://wolt.com/de-at/aut/vienna/restaurant/arya-kebap-pizza" rel="noopener">Menüpreis bei Wolt</a>.</td></tr>
        </tbody></table></div>`],
      ['budget', 'Wie bleibst du beim Döner wirklich im Budget?', `
        <p><strong>Mit 5 € und Durst:</strong> Die Abra-Kombi ist ein vor Ort angekündigtes Angebot mit Getränk. Frag vor dem Kauf kurz nach, ob sie noch gilt. Bei Nur Kebap reicht das Budget für den regulären Online-Artikelpreis des Hühner-Sandwichs, nicht automatisch für ein Getränk oder die Zustellung. Kurzfristige Online-Rabatte rechnen wir nicht als Standardpreis ein.</p>
        <p><strong>Beim Bestellen:</strong> Prüfe den Gesamtpreis für deine Adresse, nicht nur den Preis neben dem Sandwich. Versand, Servicegebühren, Mindestbestellwert und Aufpreise für Extras können die Auswahl ändern. Ist der Gesamtpreis zu hoch, vergleiche Abholung oder frag direkt nach dem Preis an der Theke. Die <a href="app-gutscheine-wien.html#lieferservice-vergleich">Lieferservice-Übersicht</a> erklärt den Unterschied anhand von Warenkörben.</p>
        <p><strong>Sandwich oder Dürüm:</strong> Vergleiche dieselbe Fleischsorte und Zubereitung. Ein Getränk ist nur dort enthalten, wo es ausdrücklich dabeisteht. Sonderpreise bei Eröffnungen und Schülertarife zählen hier nicht als normaler Preis. Es wurden keine Testbestellungen durchgeführt.</p>`],
    ],
    faqs: [
      ['Wo gibt es Döner um 5 € in Wien?', 'Abra Kebapra nennt für die Vorgartenstraße 144 einen Kebab mit Pepsi oder Ayran um 5 €. Der aktuelle Aushang entscheidet. Nur Kebap listet ein Hühner-Kebap-Sandwich online zum regulären Artikelpreis von 4,50 € vor möglichen Gebühren.'],
      ['Kostet ein Döner per Lieferung genauso viel wie an der Theke?', 'Nicht unbedingt. Die Wolt- und Onlinepreise hier sind Artikelpreise. Bei Zustellung können Gebühren dazukommen und für Direktkauf können andere Preise gelten.'],
    ],
    related: [['Abra Kebapra: Angebot und Bedingungen', 'abra-kebapra-kebab-getraenk-5-euro-wien.html'], ['Mittagessen unter 10 € in Wien', 'guenstig-essen-wien.html#mittagessen-unter-10'], ['Kleines Frühstück in Wien', 'guenstig-fruehstuecken-wien.html']],
  },
  {
    slug: 'guenstig-fruehstuecken-wien', topic: 'kaffee',
    title: 'Günstig frühstücken in Wien: 4 Adressen von 1 bis 6,20 €',
    meta: 'Vier kleine Frühstücke in Wien: IKEA ab 1 €, Kaffee und Croissant beim Ronacher, Frühstück am Hauptbahnhof und im Alsergrund. Mit Zeiten und Preisen.',
    eyebrow: 'Kleines Frühstück · 4 Wiener Bezirke',
    headline: 'Günstig frühstücken in Wien: 4 Adressen bis 6,20 €',
    intro: 'Ob Kaffee und Croissant zum Mitnehmen oder ein kleines Frühstück zum Hinsetzen: Diese vier Wiener Adressen nennen konkrete Preise. Der Vergleich zeigt dir auch, wo Kaffee extra kostet und wann du dort frühstücken kannst.',
    published: '2026-12-02', publishedLabel: '2. Dezember 2026', modified: '2026-12-02', modifiedLabel: '2. Dezember 2026',
    cardLinkLabel: 'Frühstückspreise und Uhrzeiten ansehen',
    image: '/assets/blog/photos/cafe-breakfast.jpg', imageWidth: 1200, imageHeight: 630, imageAlt: 'Symbolfoto: Kaffee und Croissant im Café',
    sections: [
      ['preise', 'Vier kleine Frühstücke: Preis, Adresse und Uhrzeit', `
        <p><strong>Quellenstand: <time datetime="2026-12-02">2. Dezember 2026</time>.</strong> Die Preise stammen aus den Speisekarten, der Händlerankündigung und der offiziellen IKEA-Standortseite. Es geht um kleine Portionen und Kombis, nicht um Brunchbuffets.</p>
        <div class="table-scroll" role="region" aria-labelledby="preise" tabindex="0"><table><thead><tr><th scope="col">Lokal und Adresse</th><th scope="col">Frühstück, Preis und Zeiten</th></tr></thead><tbody>
        <tr><th scope="row">IKEA Wien Nord · 1220<br>Sverigestraße 1A</th><td><strong>1 €</strong> statt 2,99 € im Schwedischen Restaurant, bis <strong>2. Jänner 2027</strong>, solange der Vorrat reicht. Fr 09:00–10:30, Sa 08:30–10:30. Am 25. und 26. Dezember sowie 1. Jänner geschlossen; nicht mit anderen Aktionen kombinierbar. Ein Kaffee ist im Angebotstext nicht als Bestandteil ausgewiesen. <a href="https://www.ikea.com/at/de/stores/wien-nord/" rel="noopener">Angebot und Zeiten bei IKEA</a>.</td></tr>
        <tr><th scope="row">PANDA EIS · 1010<br>Seilerstätte 16</th><td><strong>4,90 €</strong> für Kaffee und Croissant zum Mitnehmen von <strong>07:30 bis 10:00 Uhr</strong>. In der Ankündigung stehen kein fixes Ende und keine einzelnen Wochentage; bei einem Wochenendbesuch vorher nachfragen. <a href="https://www.instagram.com/reel/DgLlgHFBEHY/embed/captioned/" rel="noopener">Originalankündigung</a>.</td></tr>
        <tr><th scope="row">Pergola · 1100<br>Sonnwendgasse 15</th><td><strong>5,20 €</strong> für zwei kleine Croissants mit Butter und Marmelade oder Bircher-Müsli mit Beeren. Jeweils ohne Getränk. Frühstück laut Karte täglich <strong>07:00–12:00 Uhr</strong>; Eingang über die Lobby des Hotels Zeitgeist beim Hauptbahnhof. <a href="https://www.zeitgeist-vienna.com/restaurants/speisekarte/" rel="noopener">Speisekarte der Pergola</a>.</td></tr>
        <tr><th scope="row">Café Naschsalon · 1090<br>Liechtensteinstraße 38A</th><td><strong>6,20 €</strong> für das Guten-Morgen-Frühstück mit Kaffee, Brioche und Marillenmarmelade. Größere Getränke wie Caffè latte kosten laut Karte 1 € extra. Frühstück Mo–Fr 08:00–11:00, Sa 09:00–14:00, So 09:00–17:00; feiertags geschlossen. <a href="https://www.naschsalon.at/speisekarte/" rel="noopener">Aktuelle Karte</a> · <a href="https://www.naschsalon.at/fruehstueck/" rel="noopener">Adresse und Zeiten</a>.</td></tr>
        </tbody></table></div>`],
      ['auswahl', 'Welches günstige Frühstück passt zu deinem Morgen?', `
        <p><strong>Kaffee und Gebäck unter 5 €:</strong> PANDA EIS ist die Option zum Mitnehmen in der Innenstadt. Wer länger sitzen oder erst am späten Sonntagvormittag frühstücken will, findet beim Naschsalon eine Kombi mit Kaffee. Das Angebot bei PANDA EIS endet schon um 10 Uhr.</p>
        <p><strong>Vor einer Zugfahrt:</strong> In der Pergola gibt es auch früh etwas Kleines; rechne ein Getränk separat. <strong>Für den Samstagseinkauf:</strong> Der 1-Euro-Preis bei IKEA ist eine befristete Aktion und gilt nur bis 10:30 Uhr. Nach dem 2. Jänner zuerst auf der Filialseite nachsehen, statt vom Aktionspreis auszugehen.</p>
        <p>Kontrolliere bei Feiertagen und geänderten Karten die verlinkte Originalquelle. Die Preise sind online nachgelesen; es wurden keine Testbestellungen durchgeführt.</p>`],
    ],
    faqs: [
      ['Wo gibt es Kaffee mit Croissant unter 5 € in Wien?', 'PANDA EIS in der Seilerstätte 16 nennt 4,90 € für Kaffee und Croissant zum Mitnehmen von 07:30 bis 10:00 Uhr. Ein fixes Ende ist nicht angegeben.'],
      ['Gibt es sonntags günstiges Frühstück in Wien?', 'Die Pergola nennt täglich Frühstück von 07:00 bis 12:00 Uhr. Das Café Naschsalon nennt Sonntag von 09:00 bis 17:00 Uhr, ausgenommen Feiertage. Das 1-Euro-Angebot bei IKEA Wien Nord ist nicht für Sonntag vorgesehen.'],
    ],
    related: [['Ströck: kleiner Kaffee um 1 Euro nach Newsletter-Anmeldung', 'stroeck-newsletter-kaffee-1-euro-wien.html'], ['Frühstück bei PANDA EIS am Ronacher', 'panda-eis-fruehstueck-kaffee-wien-ronacher.html'], ['IKEA Wien Nord: 1-Euro-Frühstück', 'ikea-1-euro-fruehstueck-wien.html'], ['Mittagessen unter 10 € in Wien', 'guenstig-essen-wien.html#mittagessen-unter-10']],
  },
  {
  "ids": [
    "meta-ig-18135640468834453"
  ],
  "slug": "abra-kebapra-kebab-getraenk-5-euro-wien",
  "topic": "essen",
  "title": "Abra Kebapra Wien: Kebab + Getränk um 5 € in 1020",
  "meta": "Abra Kebapra in 1020 Wien kündigt Kebab mit Pepsi oder Ayran um 5 € an. Adresse an der U1 Vorgartenstraße, Öffnungszeiten und Bedingungen vor dem Besuch.",
  "eyebrow": "Kebab mit Getränk · 1020 Wien",
  "headline": "Abra Kebapra: Kebab und Getränk um 5 € in 1020 Wien",
  "intro": "Kebab plus Pepsi oder Ayran um insgesamt 5 Euro: Das kündigt Abra Kebapra direkt bei der U1 Vorgartenstraße an. Hier findest du die Adresse in der Leopoldstadt, die regulären Öffnungszeiten und die Punkte, die du vor der Bestellung klären solltest. Ein festes Enddatum nennt der Händler nicht.",
  "published": "2026-12-01",
  "publishedLabel": "1. Dezember 2026",
  "modified": "2026-12-01",
  "modifiedLabel": "1. Dezember 2026",
  "dealPage": true,
  "expires": "",
  "image": "/assets/blog/photos/kebab.jpg",
  "imageWidth": 1200,
  "imageHeight": 630,
  "imageAlt": "Symbolfoto: Döner im Fladenbrot",
  "sections": [
    [
      "angebot",
      "Was bekommst du für 5 Euro?",
      "<p>Abra Kebapra kündigt auf seinem <a href=\"https://www.instagram.com/p/DgVZeXSoixf/\" rel=\"noopener\" data-track=\"deal_outbound\">eigenen Instagram-Account</a> eine Kombination aus <strong>einem Kebab nach Wahl und einem Getränk um insgesamt 5 Euro</strong> an. Beim Getränk wählst du zwischen Pepsi und Ayran. Es sind nicht beide Getränke enthalten. Der Beitrag nennt weder die Getränkegröße noch eine separate Pommesbeilage.</p><p>Welche Fleischsorten, Brotvarianten und Änderungen unter die angebotene Auswahl fallen, ist nicht einzeln aufgelistet. Frage bei Sonderwünschen vor dem Bestellen nach einem möglichen Aufpreis. Aus dem Wort Kebab folgt kein bestätigter Aktionspreis für Dürüm, Teller oder eine vegetarische Alternative. Ein Gutscheincode, eine Mitgliedschaft oder eine Follow-Pflicht wird in dieser Ankündigung nicht verlangt.</p>"
    ],
    [
      "budget",
      "Essen und Getränk unter 6 Euro: so planst du den Betrag",
      "<p>Für eine angebotene Kombination sind <strong>5 Euro</strong> angekündigt. Bestellt ihr zwei solcher Kombinationen zum unveränderten Aktionspreis, ergibt das rechnerisch <strong>10 Euro für zwei Kebab und zwei Getränke</strong>. Das ist eine Budgetrechnung, kein zusätzlich beworbenes Zweiermenü oder Gruppenrabatt. Extras und Anfahrt sind darin nicht enthalten.</p><p>Ein regulärer Einzelpreis für Kebab und Getränk steht nicht im Beitrag. Deshalb lässt sich daraus keine belegte Ersparnis in Euro oder Prozent berechnen. Für deinen Vergleich zählt, ob du genau diese Kombination möchtest: Ein günstiger Einzelkebab ohne Getränk kann für einen anderen Bedarf sinnvoller sein. Die 5 Euro gelten nicht als allgemeiner Preis für die gesamte Speisekarte.</p>"
    ],
    [
      "adresse",
      "Vorgartenstraße 144: Adresse und reguläre Öffnungszeiten",
      "<p>Die Händlerankündigung nennt <strong>Vorgartenstraße 144, 1020 Wien</strong>, direkt beim U1-Aufgang. Auch das <a href=\"https://www.instagram.com/abrakebapra/\" rel=\"noopener\">Profil von Abra Kebapra</a> nennt die Station Vorgartenstraße und dieselbe Hausnummer. Das Angebot ist damit konkret der Leopoldstadt zugeordnet; eine Teilnahme anderer gleichnamiger Lokale wird nicht behauptet.</p><p>Im Profil stehen regulär <strong>Montag bis Sonntag, 10:00–23:00 Uhr</strong>. Das sind Öffnungszeiten, keine gesondert bestätigten Aktionszeiten oder Feiertagszusage. Prüfe vor einer längeren Anfahrt die aktuellen Hinweise des Lokals. Für Lieferung oder einen fremden Bestellshop ist der 5-Euro-Preis nicht bestätigt.</p>"
    ],
    [
      "bestellen",
      "Vor der Bestellung diese drei Punkte klären",
      "<ol><li><strong>Aktuellen Preis bestätigen:</strong> Gibt es die Kombination heute noch um 5 Euro?</li><li><strong>Auswahl nennen:</strong> Den gewünschten Kebab und entweder Pepsi oder Ayran bestellen; Getränkegröße und eventuelle Extras klären.</li><li><strong>Gesamtbetrag prüfen:</strong> Vor dem Bezahlen bestätigen lassen, welche Bestandteile zum Angebot gehören.</li></ol><p>Ein festes Enddatum ist nicht veröffentlicht. Der am 1. Dezember lesbare Beitrag belegt die Ankündigung, garantiert aber weder sieben weitere Tage noch einen bestimmten Tagesbestand. Das Angebot deshalb vor Ort bestätigen, bevor du bestellst.</p>"
    ],
    [
      "quelle",
      "Offizielle Quelle und Prüfdatum",
      "<p>Geprüft am <time datetime=\"2026-12-01\">1. Dezember 2026</time>: <a href=\"https://www.instagram.com/p/DgVZeXSoixf/embed/captioned/\" rel=\"noopener\">öffentlich lesbarer Originalbeitrag von @abrakebapra</a> und <a href=\"https://www.instagram.com/abrakebapra/\" rel=\"noopener\">Händlerprofil mit Adresse und Öffnungszeiten</a>. Kein Kauf und keine persönliche Einlösung durchgeführt. Das verwendete Dönerfoto stammt aus dem FreeFinder-Bestand und zeigt kein dokumentiertes Produkt von Abra Kebapra.</p>"
    ]
  ],
  "faqs": [
    [
      "Welche Getränke sind beim Kebab um 5 Euro dabei?",
      "Du wählst laut Händler zwischen Pepsi und Ayran. Eine Getränkegröße oder zwei Getränke zugleich sind nicht zugesagt."
    ],
    [
      "Wo ist Abra Kebapra in Wien?",
      "In der Vorgartenstraße 144, 1020 Wien, laut Händler direkt beim U1-Aufgang der Station Vorgartenstraße. Das Profil nennt regulär täglich 10:00–23:00 Uhr."
    ],
    [
      "Wie lange gilt das Kebab-Angebot?",
      "Der am 1. Dezember 2026 geprüfte Händlerbeitrag nennt kein festes Enddatum. Den aktuellen Preis und die Verfügbarkeit vor der Bestellung bestätigen."
    ]
  ],
  "related": [
    [
      "Günstig essen in Wien nach Bezirk",
      "guenstig-essen-wien.html#1020"
    ],
    [
      "Restaurant-Gutscheine in Wien",
      "restaurant-gutscheine-wien.html"
    ],
    [
      "Aktuelle Wien-Deals",
      "/angebote-wien-heute.html"
    ]
  ]
},
  {
    ids: ['meta-ig-18059054681584811'], slug: 'panda-eis-fruehstueck-kaffee-wien-ronacher', topic: 'kaffee',
    title: 'PANDA EIS Wien: Frühstück ab 4,90 € beim Ronacher',
    meta: 'PANDA EIS in 1010 Wien nennt Kaffee mit Croissant um 4,90 €, Espresso um 2 € und Frühstück von 07:30 bis 10:00 Uhr. Preise und Adresse.',
    eyebrow: 'Frühstück zum Mitnehmen · 1010 Wien',
    headline: 'PANDA EIS: Kaffee und Croissant um 4,90 € in Wien',
    intro: 'Ein Frühstück zum Mitnehmen unter fünf Euro: PANDA EIS nennt Kaffee und Croissant um 4,90 € in der Seilerstätte 16. Ein Espresso kostet laut Lokal 2 €. Die Frühstückskombis werden von 07:30 bis 10:00 Uhr angeboten.',
    published: '2026-11-30', publishedLabel: '30. November 2026', modified: '2026-11-30', modifiedLabel: '30. November 2026', dealPage: true,
    image: '/assets/blog/photos/cafe-breakfast.jpg', imageWidth: 1200, imageHeight: 630, imageAlt: 'Symbolfoto: Kaffee und Croissant im Café',
    sections: [
      ['preise', 'Was kostet das Frühstück bei PANDA EIS?', `<p>Der <a href="https://www.instagram.com/reel/DgLlgHFBEHY/" rel="noopener" data-track="deal_outbound">Originalbeitrag von PANDA EIS</a> nennt für die Frühstückszeit von <strong>07:30 bis 10:00 Uhr</strong> zwei Kombinationen: Kaffee mit Croissant für <strong>4,90 €</strong> und Panda-Müslibowl mit Kaffee für <strong>7,50 €</strong>. Der Beitrag nennt keine besonderen Gutscheine oder Mitgliedschaften für diese Preise.</p><p>Separat listet das Lokal einen Espresso für 2 €, einen Smash Toast für 4,90 € und einen Crêpe für 5 €. Die 2 € stehen für den Espresso allein. Ein einzeln bestellter Espresso und ein Smash Toast ergeben anhand dieser Preise zusammen 6,90 €; das ist kein zusätzlich beworbenes Menü. Für andere Kaffeegrößen, Milchalternativen und Extras vorher nach dem Preis fragen.</p>`],
      ['adresse', 'Adresse beim Ronacher und Frühstück zum Mitnehmen', `<p>Die angegebene Adresse ist <strong>Seilerstätte 16, 1010 Wien</strong>, in der Nähe des Ronacher. Der Beitrag bietet alle genannten Speisen und Getränke zum Mitnehmen an. Das Frühstückszeitfenster ist keine Aussage über die gesamten Öffnungszeiten; die konkreten Tage stehen im Beitrag nicht. Gerade am Wochenende oder an Feiertagen vor dem Weg kurz beim Lokal nachsehen.</p><p>Lieferung wird für den 1., 3. und 4. Bezirk ab 20 € Bestellwert genannt. Daraus folgt weder Gratislieferung noch ein Lieferanspruch für eine einzelne Frühstückskombi. Für eine einzelne Bestellung unter 5 € ist die Abholung die naheliegende Variante.</p>`],
      ['quelle', 'Preisstand und Quelle', `<p>Den <a href="https://www.instagram.com/reel/DgLlgHFBEHY/embed/captioned/" rel="noopener">öffentlich lesbaren Beitrag des Lokals</a> vom 25. November am 30. November 2026 nachgelesen. Kein festes Ende angegeben und keine Bestellung durchgeführt. Das Foto ist ein Symbolbild.</p>`],
    ],
    faqs: [['Wann gibt es das Frühstück um 4,90 €?', 'Laut Lokal von 07:30 bis 10:00 Uhr. Vor einem Wochenend- oder Feiertagsbesuch den Öffnungstag bestätigen.'], ['Was kostet ein Espresso beim Ronacher?', 'PANDA EIS nennt 2 € für einen Espresso in der Seilerstätte 16. Das ist kein Frühstücksmenü.']],
    related: [['Günstig essen in Wien', 'guenstig-essen-wien.html'], ['Gratis Kaffee in Wien', 'gratis-kaffee-wien.html'], ['Aktuelle Wien-Deals', '/angebote-wien-heute.html']],
  },
  {
    ids: ['fc4g-lz0vhn'], slug: 'koefteci-wien-gratis-suppe-sandwich', topic: 'essen',
    title: 'Köfteci Wien: Gratis Suppe zu einem gekauften Sandwich',
    meta: 'Köfteci in Wien kündigt eine Gratis-Suppe zum Sandwich an. Was der Kauf voraussetzt und warum du Teilnahme und Angebotstag beim Lokal prüfen solltest.',
    eyebrow: 'Gratis-Beilage bei Kauf · Wien',
    headline: 'Köfteci Wien: Suppe gratis zum Sandwich angekündigt',
    intro: 'Köfteci kündigt eine Gratis-Suppe zu jedem Sandwich an. Das Sandwich bezahlst du. Welche Suppe serviert wird, wie lange die Aktion läuft und an welcher Adresse sie eingelöst werden kann, steht nicht im Angebotstext.',
    published: '2026-11-30', publishedLabel: '30. November 2026', modified: '2026-11-30', modifiedLabel: '30. November 2026', dealPage: true,
    image: '/assets/blog/photos/family-lunch.jpg', imageWidth: 1200, imageHeight: 630, imageAlt: 'Symbolfoto: Gemeinsames Essen',
    sections: [
      ['angebot', 'Was ist bei Köfteci gratis?', `<p>Im <a href="https://www.instagram.com/p/DgNO4wARLUX/" rel="noopener" data-track="deal_outbound">Originalbeitrag von Köfteci</a> ist die Suppe eine kostenlose Beilage zum gekauften Sandwich. Ein Gratis-Essen ohne Kauf verspricht das Lokal nicht. Der Beitrag nennt weder den Preis der Sandwiches noch eine Suppensorte; daher lässt sich auch keine konkrete Ersparnis in Euro ableiten.</p><p>Wenn du für zwei bestellst, enthält die Formulierung „zu jedem Sandwich“ keinen Hinweis, dass man für die Beilage einen zweiten Kauf braucht. Ein Mengenlimit oder Ausnahmen für einzelne Sorten stehen aber nicht dabei.</p>`],
      ['standort', 'Wo kannst du die Aktion in Wien prüfen?', `<p>Die <a href="https://wiens-favoriten.at/favo-map/" rel="noopener">FAVO-Map für Favoriten</a> führt Köfteci in der <strong>Leibnizgasse 9, 1100 Wien</strong>. Das ist ein gelisteter Standort, keine separate Bestätigung seiner Teilnahme: Der Beitrag nennt keine Filiale. Vor einer längeren Anfahrt direkt beim Lokal nachfragen, ob dort die Suppe bei deiner Bestellung dabei ist.</p>`],
      ['bestellung', 'Was solltest du vor dem Bezahlen klären?', `<ul><li>Gilt die Suppe am Besuchstag und für das gewünschte Sandwich?</li><li>Wie viel kostet das Sandwich, welche Suppe ist dabei und ist sie noch verfügbar?</li><li>Gilt das Angebot auch zum Mitnehmen? Auf Lieferbestellungen ist es nicht öffentlich bestätigt.</li></ul>`],
      ['quelle', 'Wann wurde das gelesen?', `<p>Die <a href="https://www.instagram.com/p/DgNO4wARLUX/embed/captioned/" rel="noopener">Händlerankündigung vom 26. November</a> war am 30. November 2026 öffentlich lesbar. Ohne genanntes Enddatum, ohne Testbestellung. Das Foto zeigt kein Gericht des Lokals.</p>`],
    ],
    faqs: [['Bekomme ich die Suppe ohne Sandwich gratis?', 'Nein, die Ankündigung knüpft die Gratis-Suppe an den Sandwichkauf.'], ['Ist die Leibnizgasse als Aktionsfiliale bestätigt?', 'Die Adresse ist als Köfteci-Standort gelistet. Die Händlerankündigung nennt aber keine Filiale; vor dem Besuch direkt bestätigen.']],
    related: [['Gratis Essen in Wien', 'gratis-essen-wien.html'], ['Essen unter 10 € in Wien', 'guenstig-essen-wien.html#mittagessen-unter-10'], ['Aktuelle Wien-Deals', '/angebote-wien-heute.html']],
  },
  {
    ids: ['meta-ig-17951877888349508'], slug: 'smash-king-schueler-dueruem-wien-favoriten', topic: 'essen',
    title: 'Smash King Wien: Schüler-Dürüm um 4 € in Favoriten',
    meta: 'Smash King teilt ein Schüler-Mittagessen um 4 € am Viktor-Adler-Markt in Wien. Zutaten, Stand 53/54 und offene Einlösebedingungen.',
    eyebrow: 'Schüler-Mittagessen · 1100 Wien',
    headline: 'Smash King: 4-Euro-Schüler-Dürüm am Viktor-Adler-Markt',
    intro: 'Smash King und eatinvienna_ zeigen einen Smash Dürüm um 4 € als Schüler-Mittagessen. Der Stand liegt am Viktor-Adler-Markt in Favoriten. Der Beitrag nennt keine genaue Mittagszeit und keinen Preis für Gäste ohne Schülerberechtigung.',
    published: '2026-11-30', publishedLabel: '30. November 2026', modified: '2026-11-30', modifiedLabel: '30. November 2026', dealPage: true,
    image: '/assets/blog/photos/kebab.jpg', imageWidth: 1200, imageHeight: 630, imageAlt: 'Symbolfoto: Döner im Fladenbrot',
    sections: [
      ['menue', 'Was steckt im Smash Dürüm für 4 €?', `<p>Der <a href="https://www.instagram.com/reel/DgKmJdGRDXY/" rel="noopener" data-track="deal_outbound">gemeinsame Instagram-Beitrag</a> nennt zerdrücktes Rindfleisch, Salat, Soße und Pommes im arabischen Brot. Die Pommes sind als Teil des Dürüms beschrieben, nicht als zusätzliche Portion. Ein Getränk wird nicht als Teil des 4-Euro-Angebots genannt.</p><p>Die 4 € beziehen sich auf das beworbene Schüler-Mittagessen. Der Beitrag verspricht nicht denselben Betrag für einen regulären Burger oder für alle Besucher. Frag vor dem Bestellen, ob du einen Schülerausweis brauchst, wann der Mittagstarif gilt und ob der Dürüm noch verfügbar ist.</p>`],
      ['stand', 'Wo ist Smash King am Viktor-Adler-Markt?', `<p><strong>Viktor-Adler-Markt, Stand 53/54, 1100 Wien.</strong> Die Adresse steht sowohl im gemeinsamen Beitrag als auch im <a href="https://www.lieferando.at/speisekarte/smash-king" rel="noopener">Impressum der Lieferkarte von Smash King</a>. Die Lieferkarte bestätigt nicht den 4-Euro-Tarif. Geh nicht davon aus, dass er im Lieferdienst gilt. Zur Orientierung am Markt hilft die <a href="https://www.wien.gv.at/freizeit/viktor-adler-markt-1100" rel="noopener">Übersicht der Stadt Wien</a>; Marktzeiten sind keine Garantie für die Aktionsuhrzeit des Stands.</p>`],
      ['quelle', 'Was wurde am 30. November geprüft?', `<p>Das <a href="https://www.instagram.com/reel/DgKmJdGRDXY/embed/captioned/" rel="noopener">öffentliche Original mit Preis und Produkt</a> vom 25. November zeigt Smash King neben eatinvienna_ als Mitautor. Es nennt kein festes Enddatum, keine Ausweisregel und keine exakten Mittagszeiten. Kein Kauf oder Schulnachweis getestet. Das Foto ist ein Symbolbild.</p>`],
    ],
    faqs: [['Gilt der Preis von 4 € für alle?', 'Der Beitrag nennt ein Schüler-Mittagessen. Ob ein Ausweis verlangt wird und für wen der Preis gilt, klärst du am Stand.'], ['Kann ich den Schüler-Dürüm um 4 € bestellen lassen?', 'Der 4-Euro-Preis wurde im Liefermenü nicht bestätigt. Frag beim Stand nach dem Mittagstarif.']],
    related: [['Mittagessen unter 10 € in Wien', 'guenstig-essen-wien.html#mittagessen-unter-10'], ['Wiener Restaurant-Gutscheine', 'restaurant-gutscheine-wien.html'], ['Aktuelle Wien-Deals', '/angebote-wien-heute.html']],
  },
  {
    ids: ['fc4g-4p4aom'], slug: 'merkez-huehner-doener-getraenk-wien-favoriten', topic: 'essen',
    title: 'Merkez Wien: Hühner-Döner mit Getränk um 3,99 €',
    meta: 'Merkez kündigte Hühner-Döner mit Sariyer Cola oder Ayran um 3,99 € an. Adresse in Wien-Favoriten, Prüfdatum und was vor der Anfahrt offen ist.',
    eyebrow: 'Händlerankündigung · 1100 Wien',
    headline: 'Merkez in Wien-Favoriten: Hühner-Döner und Getränk für 3,99 € angekündigt',
    intro: 'Merkez Restaurant kündigte Hühner-Döner im Pide-Brot mit Sariyer Cola oder Ayran um 3,99 € an. Die Ankündigung ist noch öffentlich lesbar, nennt aber kein Enddatum. Frage vor der Anfahrt nach, ob der Preis am Besuchstag noch gilt.',
    published: '2026-11-30', publishedLabel: '30. November 2026', modified: '2026-11-30', modifiedLabel: '30. November 2026', dealPage: true,
    image: '/assets/blog/photos/kebab.jpg', imageWidth: 1200, imageHeight: 630, imageAlt: 'Symbolfoto: Döner im Fladenbrot',
    sections: [
      ['kombination', 'Was gehört zum 3,99-Euro-Angebot?', `<p>Im <a href="https://www.instagram.com/reel/DfciuQAuPmd/" rel="noopener" data-track="deal_outbound">Beitrag von Merkez Restaurant</a> steht <strong>ein Hühner-Döner plus wahlweise Sariyer Cola oder Ayran</strong> für insgesamt 3,99 €. Beworben wird das Hühnerfleisch im Pide-Brot, nicht ein Kalbs-Döner oder eine Änderung zum Dürüm. Pommes und ein zweites Getränk sind nicht als Teil dieser Kombination genannt.</p><p>Für zwei bestätigte Kombinationen wäre die Rechnung 7,98 €, sofern der Preis pro Kombination noch gilt und keine Extras dazukommen. Das ist eine Beispielrechnung, kein eigenes Angebot für zwei Personen.</p>`],
      ['besuch', 'Wo ist Merkez Restaurant in Wien?', `<p>Das <a href="https://www.instagram.com/merkezrestaurant.at/" rel="noopener">offizielle Restaurantprofil</a> nennt in weiteren eigenen Beiträgen <strong>Gudrunstraße 189, 1100 Wien</strong>. Der Preisbeitrag nennt keine bestimmte Uhrzeit. Frag beim Lokal, ob es noch gilt, ob nur vor Ort oder auch zum Mitnehmen, und ob eines der Getränke ausverkauft ist. Für Lieferbestellungen ist der Preis nicht bestätigt.</p>`],
      ['quelle', 'Ist der Dönerpreis aktuell bestätigt?', `<p>Den <a href="https://www.instagram.com/reel/DfciuQAuPmd/embed/captioned/" rel="noopener">Originaltext vom 7. November</a> und das Restaurantprofil am 30. November 2026 abgeglichen. Bestätigt ist die veröffentlichte Ankündigung, keine heutige Einlösung. Das Foto zeigt einen Döner als Symbolbild.</p>`],
    ],
    faqs: [['Sind Cola und Ayran beide enthalten?', 'Nein. Laut Beitrag ist ein Getränk enthalten: Sariyer Cola oder Ayran.'], ['Gilt der 3,99-Euro-Preis noch?', 'Der gelesene Beitrag nennt kein Enddatum. Ob das Restaurant ihn heute anbietet, bitte vor dem Besuch bestätigen.']],
    related: [['Mittagessen unter 10 € in Wien', 'guenstig-essen-wien.html#mittagessen-unter-10'], ['Schüler-Dürüm in Favoriten', 'smash-king-schueler-dueruem-wien-favoriten.html'], ['Aktuelle Wien-Deals', '/angebote-wien-heute.html']],
  },
  {
    ids: ['meta-ig-18140009089632190'], slug: 'burger-brothers-gamer-menue-wien-brigittenau', topic: 'essen',
    title: 'Burger Brothers Wien: Gamer-Menü ab 21,90 €',
    meta: 'Burger Brothers in 1200 Wien kündigt eine Gamer-Box ab 21,90 € an: Burger, Pommes, acht Snacks und ein Getränk. Lieferpreis richtig prüfen.',
    eyebrow: 'Burger-Box · 1200 Wien',
    headline: 'Burger Brothers: Gamer-Box in Wien-Brigittenau',
    intro: 'Burger Brothers bewirbt in der Jägerstraße 40 eine Gamer-Box ab 21,90 € mit Burger, Pommes, acht Stück Fingerfood und einem Getränk. Der Preis ist der beworbene Einstiegspreis für die Box, kein garantierter Liefer-Endpreis.',
    published: '2026-11-30', publishedLabel: '30. November 2026', modified: '2026-11-30', modifiedLabel: '30. November 2026', dealPage: true,
    image: '/assets/blog/photos/burger.jpg', imageWidth: 1200, imageHeight: 630, imageAlt: 'Symbolfoto: Burger',
    sections: [
      ['box', 'Was steckt in der Gamer-Box?', `<p>Der <a href="https://www.instagram.com/reel/Df9Ve88trp-/" rel="noopener" data-track="deal_outbound">Originalbeitrag von Burger Brothers</a> nennt <strong>einen Burger, eine Portion Pommes, acht Stück Fingerfood und ein Getränk mit 0,33 l</strong>. Acht Stück bedeutet nicht acht Portionen. Eine bestimmte Auswahl an Snacks oder Burgern und ein exakter Preis für jede Variante sind dort nicht genannt.</p><p>Die Box beginnt laut Ankündigung bei 21,90 €. Einen regulären Vergleichspreis nennt der Beitrag nicht; daraus lässt sich keine Prozentersparnis ableiten. Wenn du nur einen Burger willst, vergleiche stattdessen das passende Einzelgericht.</p>`],
      ['lieferung', 'Wien 1200: Wo findest du den richtigen Bestellpreis?', `<p>Die <a href="https://www.burgerbrotherswien.at/contact" rel="noopener">Kontaktseite des Lokals</a> nennt <strong>Jägerstraße 40, 1200 Wien</strong>. Im Beitrag stehen die eigene App, Lieferando, Wolt und foodora als Bestellkanäle. Die öffentlich lesbare Wolt-Karte bestätigte beim Check nicht dieselbe Box zu 21,90 €. Verlass dich daher nicht darauf, dass jede App dieselbe Auswahl oder denselben Betrag zeigt.</p><ol><li>Lieferadresse und Standort Jägerstraße auswählen.</li><li>Die genaue Box und ihren Inhalt abgleichen, bevor du ähnliche Burger-Menüs vergleichst.</li><li>Liefergebühr, weitere Zuschläge und gegebenenfalls Getränkepfand zum Endpreis rechnen.</li></ol>`],
      ['quelle', 'Prüfdatum und Verfügbarkeit', `<p>Die <a href="https://www.instagram.com/reel/Df9Ve88trp-/embed/captioned/" rel="noopener">Händlerankündigung vom 20. November</a> und die Standortseite am 30. November 2026 gelesen. Kein Enddatum genannt; keine Testbestellung und keine Zusage für einen bestimmten Lieferkanal. Das Foto ist ein Symbolbild.</p>`],
    ],
    faqs: [['Kostet die Box immer 21,90 €?', 'Das Lokal wirbt mit einem Einstiegspreis ab 21,90 €. Auswahl und Liefer-Endpreis musst du in der Bestellansicht prüfen.'], ['Gehören acht Portionen Fingerfood dazu?', 'Nein. Im Originalbeitrag stehen acht Stück Fingerfood, nicht acht Portionen.']],
    related: [['Burgermanufaktur: Drei Hamburger in Hernals', 'burgermanufaktur-3-hamburger-wien-hernals.html'], ['1+1-Aktionen in Wien', 'eins-plus-eins-wien.html'], ['Aktuelle Wien-Deals', '/angebote-wien-heute.html']],
  },
  {
    slug: 'weihnachtsmaerkte-wien', topic: 'freizeit', refreshCard: true,
    title: 'Weihnachtsmärkte Wien 2026 & 14 Gratis-Tipps für die Ferien',
    meta: 'Weihnachtsferien in Wien mit Kindern: 14 Gratis-Tipps mit Alter, Anmeldung und Zugang als PDF. Dazu Öffnungszeiten und Punschpreise der Weihnachtsmärkte.',
    eyebrow: 'Advent in Wien · Saison 2026/27',
    headline: 'Weihnachtsmärkte und Weihnachtsferien in Wien 2026',
    jump: ['weihnachtsferien', 'Zum Ferienplan mit Alter'],
    intro: 'Welche Märkte haben nach Weihnachten noch offen? Vergleiche sechs Wiener Weihnachtsmärkte, ihre Öffnungszeiten und Punschpreise. Der Ferienplan für Familien zeigt für jeden Tag einen kostenlosen Ausflug mit Hinweisen zu Alter, Anmeldung und Zugang.',
    published: '2026-11-27', publishedLabel: '27. November 2026', modified: '2026-12-20', modifiedLabel: '20. Dezember 2026',
    expires: '2027-01-06T22:00:00+01:00', cardLinkLabel: 'Märkte und Ferienplan ansehen',
    image: '/assets/blog/photos/christkindlmarkt-rathausplatz.jpg', imageWidth: 1200, imageHeight: 630,
    imageAlt: 'Beleuchteter Christkindlmarkt am Wiener Rathausplatz im Dezember 2023',
    sections: [
      ['maerkte', 'Sechs Weihnachtsmärkte im Überblick', `
        <p><small>Archivfoto: <a href="https://commons.wikimedia.org/wiki/File:Rathausplatz_Christkindlmarkt_0.jpg" rel="noopener">Geolina163 / Wikimedia Commons</a>, Dezember 2023, <a href="https://creativecommons.org/licenses/by-sa/4.0/" rel="license">CC BY-SA 4.0</a>. Für die Website zugeschnitten und verkleinert.</small></p>
        <p><strong>Marktübersicht geprüft am <time datetime="2026-11-27">27. November 2026</time>.</strong> <a href="#weihnachten-gratis">Gratis am 24., 25. und 26. Dezember</a> · <a href="#heute">Heute geöffnet</a> · <a href="#punschpreise">Punschpreise und Pfand</a> · <a href="#mit-kindern">Mit Kindern</a> · <a href="#nach-weihnachten">Nach Weihnachten</a></p>
        <h3 id="rathausplatz">1010 · Christkindlmarkt am Rathausplatz</h3>
        <p><strong>13. November bis 26. Dezember:</strong> täglich 10:00–22:00 Uhr. <strong>24. Dezember:</strong> 10:00–18:30 Uhr. Rathausplatz, 1010 Wien; U2 Rathaus oder Straßenbahn 2 bis Parlament. Das <a href="#adventsingen">Adventsingen im Festsaal</a> kostet keinen Eintritt; der Eistraum hat eigene Tarife und Zeiten. <a href="https://www.christkindlmarkt.at/besuch/" rel="noopener">Zeiten und Anfahrt beim Veranstalter</a>.</p>
        <h3 id="prater">1020 · Wintermarkt am Riesenradplatz</h3>
        <p><strong>20. November bis 6. Jänner 2027:</strong> Mo–Fr 12:00–22:00 Uhr, Sa/So/Feiertag 11:00–22:00 Uhr. <strong>24. Dezember:</strong> 11:00–17:00 Uhr. <strong>31. Dezember:</strong> 12:00–02:00 Uhr am Neujahrstag. Riesenradplatz, 1020 Wien; Praterstern. Der Eintritt ist frei, Fahrgeschäfte kosten extra. <a href="https://www.wintermarkt.at/faq/" rel="noopener">Marktzeiten und Eintritt beim Veranstalter</a>.</p>
        <h3 id="spittelberg">1070 · Weihnachtsmarkt am Spittelberg</h3>
        <p><strong>13. November bis 23. Dezember:</strong> Mo–Fr 14:00–21:30 Uhr, Sa/So und am 8. Dezember 11:00–21:30 Uhr. Spittelberggasse und umliegende Gassen, 1070 Wien; U2/U3 Volkstheater oder Straßenbahn 49 bis Stiftgasse. Eintritt frei. <a href="https://www.spittelberg.at/anreise-zum-weihnachtsmarkt/" rel="noopener">Marktzeiten und Eingänge</a>.</p>
        <h3 id="favoriten">1100 · Adventmarkt Favoriten</h3>
        <p><strong>6. November bis 24. Dezember:</strong> täglich 09:00–20:00 Uhr. <strong>24. Dezember:</strong> 09:00–17:00 Uhr. Fußgängerzone Favoritenstraße, 1100 Wien; U1 Richtung Reumannplatz. Ein Grätzl-Markt für den kurzen Besuch. Für einzelne Stände ist kein Rabatt bestätigt. <a href="https://vzfm.at/" rel="noopener">Termine beim Veranstalter</a> · <a href="https://www.wien.gv.at/freizeit/weihnachtsmaerkte" rel="noopener">Sonderzeiten bei der Stadt Wien</a>.</p>
        <h3 id="schoenbrunn">1130 · Weihnachtsmarkt Schloss Schönbrunn</h3>
        <p><strong>6. November bis 23. Dezember:</strong> täglich 10:00–21:00 Uhr. <strong>24. Dezember:</strong> 10:00–16:00 Uhr. <strong>25. Dezember bis 6. Jänner 2027:</strong> täglich 10:00–19:00 Uhr. Ehrenhof von Schloss Schönbrunn, 1130 Wien; U4 Schönbrunn oder Hietzing. Der Marktbesuch ist gratis; Schlossbesuch und Attraktionen haben eigene Tarife. <a href="https://www.weihnachtsmarkt-schoenbrunn.at/wissenswertes" rel="noopener">Zeiten, Lage und Eintritt</a>.</p>
        <h3 id="hirschstetten">1220 · Adventmarkt und Weihnachtsausstellung Hirschstetten</h3>
        <p><strong>12. November bis 20. Dezember:</strong> Do–So 10:00–20:00 Uhr. Zusätzlich <strong>7. und 8. Dezember</strong> von 10:00 bis 20:00 Uhr. Südeingang Quadenstraße 15, 1220 Wien; 95A oder 95B bis Blumengärten Hirschstetten. Der Eintritt zu den Blumengärten ist frei. <a href="https://www.wien.gv.at/freizeit/blumengaerten-hirschstetten-besucherinformationen" rel="noopener">Zeiten, Eintritt und Anfahrt bei der Stadt Wien</a>.</p>`],
      ['heute', 'Welcher Weihnachtsmarkt in Wien hat heute offen?', `
        <p>Bei einem spontanen Besuch im Advent zählen Wochentag und Saisonende. In der gemeinsamen Marktzeit vom <strong>20. November bis 20. Dezember 2026</strong> helfen diese drei Regeln bei der Auswahl:</p>
        <ul>
          <li><strong>Montag bis Mittwoch:</strong> Rathausplatz, Prater, Spittelberg, Favoriten und Schönbrunn sind regulär geöffnet. Hirschstetten ist an diesen Wochentagen zu, außer am 7. und 8. Dezember.</li>
          <li><strong>Donnerstag bis Sonntag:</strong> Alle sechs Märkte öffnen während der gemeinsamen Saison. Am Wochenende beginnen Spittelberg und Prater schon um 11:00 Uhr; in Favoriten kannst du ab 09:00 Uhr vorbeischauen.</li>
          <li><strong>Nach der Arbeit:</strong> Rathausplatz und Riesenradplatz haben im normalen Adventbetrieb bis 22:00 Uhr geöffnet. Am Spittelberg schließen die Stände regulär um 21:30 Uhr. Für Bühne, Eislaufen und andere Attraktionen gelten eigene Zeiten.</li>
        </ul>
        <p>Die Übersicht basiert auf den Betreiberzeiten und ist keine Live-Anzeige. Bei kurzfristigen Änderungen gilt der jeweils <a href="#maerkte">verlinkte Veranstalter</a>. Für den Weg hin und zurück hilft der <a href="https://www.wienmobil.at/" rel="noopener">WienMobil-Routenplaner</a>.</p>`],
      ['punschpreise', 'Punschpreise auf Wiener Weihnachtsmärkten: Getränk und Häferlpfand', `
        <p>Ein günstigerer Punsch kostet an der Kassa nicht immer weniger: Zum Getränk kommt oft das Häferlpfand. Fünf Preisbeispiele aus der <a href="https://durchblicker.at/punschpreis-vergleich" rel="noopener">Preiserhebung von durchblicker</a> zeigen den Unterschied. Die Redaktion hat bei den Märkten angerufen oder vor Ort nachgesehen. FreeFinder hat die veröffentlichte Erhebung geprüft, aber keine eigene Preisabfrage an den Ständen durchgeführt.</p>
        <ul>
          <li><strong>Spittelberg:</strong> ab 4,80 € für Punsch plus 3,00 € Pfand. Zusammen ab <strong>7,80 € an der Kassa</strong> (erhoben am 17. November).</li>
          <li><strong>Favoritenstraße:</strong> 5,00 € für Punsch plus 2,00 € Pfand. Zusammen <strong>7,00 € an der Kassa</strong> (20. November).</li>
          <li><strong>Schönbrunn:</strong> ab 5,00 € für Punsch plus 5,00 € Pfand. Zusammen ab <strong>10,00 € an der Kassa</strong> (17. November).</li>
          <li><strong>Rathausplatz:</strong> ab 5,50 € für Punsch plus 5,00 € Pfand. Zusammen ab <strong>10,50 € an der Kassa</strong> (19. November).</li>
          <li><strong>Riesenradplatz:</strong> ab 5,80 € für Punsch plus 5,00 € Pfand. Zusammen ab <strong>10,80 € an der Kassa</strong> (17. November).</li>
        </ul>
        <p>Das sind Stichproben aus November 2026, keine Einheitspreise oder heutigen Preiszusagen. Für Hirschstetten liegt in dieser Erhebung kein Preis vor. Frag vor dem Bestellen, wie viel Pfand anfällt und wo du das Häferl zurückgeben kannst. Wenn du es behältst, zählt der Pfandbetrag zu deinen Ausgaben. Am Spittelberg gilt laut <a href="https://www.spittelberg.at/presse/" rel="noopener">Veranstalter</a> auch bei Speisen ein Pfandsystem.</p>
        <p><strong>Rechenbeispiel für zwei:</strong> Mit den erhobenen Spittelberg-Einstiegspreisen zahlt ihr zuerst 15,60 € für zwei Punsch. Nach der Rückgabe beider Häferl bleiben 9,60 € Getränkekosten.</p>`],
      ['gratis', 'Gratis im Advent: Musik, Theater und Lichter', `
        <h3 id="adventsingen">Adventsingen im Rathaus</h3><p data-valid-through="2026-12-20T19:00:00+01:00"><strong>0 € Eintritt, 27. November bis 20. Dezember, Fr–So 15:30–19:00 Uhr.</strong> Eingang Lichtenfelsgasse 2 zum Festsaal. Freie Sitzplatzwahl; die vorgeschriebene Garderobe ist kostenlos. <a href="https://www.christkindlmarkt.at/adventsingen/" rel="noopener">Offizielles Chorprogramm</a>.</p>
        <h3>Lichterpfad und Weihnachtsausstellung in Hirschstetten</h3><p>Die Blumengärten bieten im Advent beleuchtete Wege und eine Weihnachtsausstellung. Für den Zugang musst du nichts konsumieren; an Marktständen zahlst du separat. <a href="https://www.wien.gv.at/veranstaltungen/blumengaerten-weihnachten" rel="noopener">Ausstellung und Programm der Stadt Wien</a>.</p>
        <h3>Live-Musik am Riesenradplatz</h3><p>Die Live-Konzerte sind laut Wintermarkt regulär <strong>Mi–So, 19:00–20:30 Uhr</strong>. Am <strong>24. Dezember</strong> ist ein Konzert von 13:00 bis 15:00 Uhr angekündigt. Kein Markteintritt, aber Speisen, Getränke und Fahrten kosten extra. <a href="https://www.wintermarkt.at/veranstaltungen/" rel="noopener">Aktueller Konzertkalender</a>.</p>`],
      ['deals', 'Echte Weihnachtsmarkt-Deals und Preisvorteile', `
        <h3>Schönbrunn: Kinder-Eislaufen vor 14 Uhr gratis</h3>
        <p><strong>Bis 14 Uhr kostet der Zugang zur Eisfläche für Kinder bis 14 Jahre 0 €.</strong> Leihschlittschuhe für diese Altersgruppe kosten 4 € pro Paar. Ab 14 Uhr kostet der Eintritt für Kinder 3 €, ab 15 Jahren 6 €. Für Gruppen bittet der Veranstalter um eine Anmeldung; verfügbare Plätze und die Zeiten der Eisfläche vor dem Besuch separat prüfen. <a href="https://www.weihnachtsmarkt-schoenbrunn.at/highlights" rel="noopener" data-track="deal_outbound">Eislaufpreise beim Veranstalter</a>.</p>
        <h3>Adventkino am Spittelberg: gratis für Kinder und Jugendliche</h3>
        <p>Bei den angekündigten Adventkino-Vorstellungen im Filmhaus, Spittelberggasse 3, ist der Eintritt laut Veranstalter <strong>für Kinder und Jugendliche bis 18 Jahre frei</strong>; Erwachsene zahlen <strong>9 €</strong>. Termin, Altersfreigabe und freie Plätze im Filmhaus prüfen. Reservierungen werden dort ungefähr eine Woche vor der jeweiligen Vorstellung freigeschaltet. <a href="https://www.filmhaus.at/special/adventkino/" rel="noopener" data-track="deal_outbound">Filme und Reservierung</a> · <a href="https://www.spittelberg.at/programm/" rel="noopener">Preis und Bedingungen beim Markt</a>.</p>`],
      ['mit-kindern', 'Weihnachtsmarkt in Wien mit Kindern: drei Ausflüge für kleines Budget', `
        <h3>Schönbrunn am Vormittag: Eislaufen vor dem Marktbesuch</h3>
        <p>Beim <a href="#schoenbrunn">Schönbrunner Weihnachtsmarkt</a> zahlen zwei Kinder bis 14 Jahre vor 14:00 Uhr mit eigenen passenden Schlittschuhen 0 € Eintritt zur Eisfläche. Mit zwei Leihpaaren sind es zusammen <strong>8 € für die Schuhe</strong>, wenn verfügbar. Ein Fahrgeschäft, Einkäufe und die Anfahrt sind nicht mitgerechnet. Das <a href="https://www.weihnachtsmarkt-schoenbrunn.at/highlights" rel="noopener">Eislaufprogramm</a> vor der Abfahrt separat prüfen.</p>
        <h3>Spittelberg am Nachmittag: Adventkino</h3>
        <p>Für einen Kinobesuch mit Kindern lohnt sich der Blick ins <a href="#deals">Filmhaus-Programm</a>. Für ein Kind und eine erwachsene Begleitperson kostet der Eintritt bei den genannten Vorstellungen zusammen 9 €. Prüfe, ob es für den gewünschten Film noch Plätze gibt.</p>
        <h3>Hirschstetten am späten Nachmittag: Lichter ohne Eintritt</h3>
        <p>Wer ohne Fixtermin losziehen möchte, kann den <a href="#hirschstetten">Lichterpfad in den Blumengärten</a> und die Ausstellung verbinden. Für den Zugang fällt kein Eintritt an. Die Stadt nennt außerdem die <a href="https://www.wien.gv.at/veranstaltungen/blumengaerten-weihnachten" rel="noopener">Weihnachtsbastelstation im Glashaus 2</a> für Kinder ab fünf Jahren während der Öffnungszeiten. Prüft das Programm vor der Fahrt; Getränke und Einkäufe sind unabhängig davon kostenpflichtig.</p>
        <p>Für einen Abend zwischen den Feiertagen: <a href="gratis-adventkonzerte-wien.html#termine">Gratis-Konzerte am Riesenradplatz vom 27. Dezember bis 6. Jänner</a>.</p>`],
      ['heiligabend', 'Welche Weihnachtsmärkte haben am 24. Dezember offen?', `
        <ul><li><a href="#favoriten">Favoriten</a>: 09:00–17:00 Uhr.</li><li><a href="#schoenbrunn">Schönbrunn</a>: 10:00–16:00 Uhr.</li><li><a href="#rathausplatz">Rathausplatz</a>: 10:00–18:30 Uhr.</li><li><a href="#prater">Riesenradplatz</a>: 11:00–17:00 Uhr.</li></ul>
        <p><strong>Spittelberg und Hirschstetten</strong> sind an Heiligabend bereits beendet. Schau für ein konkretes Konzert oder eine Eisfläche zusätzlich in den jeweiligen Programmkalender. Für tagesaktuelle Gratis-Tipps siehe auch den <a href="gratis-wien-wochenende.html">Wiener Wochenendguide</a>.</p>`],
      ['weihnachten-gratis', 'Was ist am 24., 25. und 26. Dezember in Wien gratis?', `
        <p><strong>Geprüft am <time datetime="2026-12-20">20. Dezember 2026</time>.</strong> Bei diesen vier Zielen kostet der hier beschriebene Besuch 0 €. Ein Museumsbesuch, ein Parkspaziergang und ein Markt haben an Weihnachten unterschiedliche Zeiten. Essen, Getränke, Eislaufen und Sonderausstellungen sind keine Gratis-Zugaben.</p>
        <div class="table-scroll" role="region" aria-labelledby="weihnachten-gratis" tabindex="0"><table><thead><tr><th scope="col">Ziel und Adresse</th><th scope="col">Do., 24.12.</th><th scope="col">Fr., 25.12.</th><th scope="col">Sa., 26.12.</th></tr></thead><tbody>
          <tr><th scope="row">Feuerwehrmuseum<br>Am Hof 7, 1010 Wien</th><td>09:00–12:00</td><td>Geschlossen</td><td>Geschlossen</td></tr>
          <tr><th scope="row">Wien Museum: Dauerausstellung<br>Karlsplatz 8, 1040 Wien</th><td>10:00–14:00</td><td>Geschlossen</td><td>10:00–18:00</td></tr>
          <tr><th scope="row">Schönbrunner Schlosspark<br>Schönbrunner Schloßstraße 47, 1130 Wien</th><td>06:30–17:30</td><td>06:30–17:30</td><td>06:30–17:30</td></tr>
          <tr><th scope="row">Christkindlmarkt<br>Rathausplatz, 1010 Wien</th><td>10:00–18:30</td><td>10:00–22:00</td><td>10:00–22:00</td></tr>
        </tbody></table></div>
        <ul>
          <li><strong>Heiligabend:</strong> Für Kinder, die sich für historische Feuerwehruniformen und Geräte interessieren, ist das Feuerwehrmuseum ein kurzer Vormittagsbesuch. Außerhalb der Öffnungszeiten sind Führungen für Gruppen gesondert anzufragen. <a href="https://www.wien.gv.at/zusammenleben/feuerwehr-museum" rel="noopener">Feiertagszeiten der Stadt Wien</a>.</li>
          <li><strong>Christtag:</strong> Der Schlosspark ist auch am 25. Dezember kostenlos zugänglich; Schlossführung, Zoo und Sondergärten sind nicht eingeschlossen. Im Park sind keine Hunde erlaubt. Für den Abend kannst du zum Rathausplatz wechseln. <a href="https://www.schoenbrunn.at/besucher-informationen/oeffnungszeiten/" rel="noopener">Schlosspark</a> · <a href="https://www.christkindlmarkt.at/besuch/" rel="noopener">Christkindlmarkt</a>.</li>
          <li><strong>Stefanitag:</strong> Die Dauerausstellung „Wien. Meine Geschichte“ ist am Samstag ohne Eintrittskarte zugänglich. Für Gruppen ab zehn Personen gilt eine Reservierungspflicht. <a href="https://www.wienmuseum.at/wien_museum" rel="noopener">Standort und Öffnungszeiten</a> · <a href="https://www.wienmuseum.at/eintrittspreise" rel="noopener">Eintrittsregeln</a>.</li>
        </ul>`],
      ['weihnachtsferien', 'Weihnachtsferien in Wien mit Kindern: 14 Gratis-Tipps', `
        <p><strong><a href="/assets/FreeFinder-Weihnachtsferien-Wien-2026-27.pdf">Familienplan mit Alter, Uhrzeiten und Zugang ausdrucken (PDF, 1 Seite)</a></strong></p>
        <p>Vom <a href="https://www.bmb.gv.at/Themen/schule/schulpraxis/termine/ferientermine_26_27.html" rel="noopener">24. Dezember 2026 bis 6. Jänner 2027</a> kostet jeder Tagesausflug hier <strong>0 € Eintritt</strong>. Anfahrt, Essen, Getränke und Fahrgeschäfte sind nicht enthalten. Die Altersangaben stammen von den Veranstaltern und gelten für die jeweilige Aktivität, nicht für das ganze Haus. „Allgemein“ kennzeichnet Ausflüge ohne ausgewiesenes Kinderprogramm. Stand: <time datetime="2026-12-20">20. Dezember 2026</time>.</p>
        <p><strong>Ohne Anmeldung:</strong> Am 29. Dezember gibt es Brettspiele für 3 bis 13 Jahre. Im Rathaus gibt es vom 4. bis 6. Jänner einen Kleinkindbereich, die Puppenbühne spielt ab 2 Jahren. Bei begrenzter Kapazität ist kein Platz garantiert.</p>
        <p><a href="#weihnachtstage">24. bis 27. Dezember</a> · <a href="#zwischen-den-jahren">28. bis 31. Dezember</a> · <a href="#jaenner">1. bis 6. Jänner</a> · <a href="#museumssonntag">Zugang am Museumssonntag</a></p>
        <h3 id="ferienspiel">Vorab anmelden: Geldmuseum und Rathaus</h3>
        <p data-valid-through="2026-12-23T23:59:59+01:00"><strong>Telefonische Anmeldung bis 23. Dezember</strong> für „Antike Münzgeschichten“ unter <a href="tel:+431404209222">01 40420 9222</a>. Beim <a href="https://wienxtra.at/kinder/event/8777/" rel="noopener">Ferienspiel im Geldmuseum</a> können Kinder von 6 bis 10 Jahren am 29. oder 30. Dezember von 10:00 bis 11:00 Uhr mitmachen. Für beide Vormittage nennt WIENXTRA 14:00 Uhr als Anmeldeschluss. Für den Zusatztermin am 29. Dezember von 14:00 bis 15:00 Uhr ist der 23. Dezember ohne Uhrzeit angegeben. Plätze direkt erfragen.</p>
        <p data-valid-through="2027-01-04T11:00:00+01:00">Auch für die <a href="#zwischen-den-jahren">Rätselrallye im Rathaus</a> ist eine Anmeldung erforderlich. Wer spontan los möchte, kann stattdessen die <a href="#jaenner">Rätselrallye durchs MuseumsQuartier</a> ab 7 Jahren mit dem ausgedruckten Rätselblatt machen.</p>
        <h3 id="weihnachtstage">24. bis 27. Dezember: Weihnachten und erstes Wochenende</h3>
        <ul>
          <li data-valid-through="2026-12-24T12:00:00+01:00"><strong><time datetime="2026-12-24">Do, 24.12.</time> · 09:00–12:00 Uhr · Allgemeines Angebot</strong><br><a href="https://www.wien.gv.at/zusammenleben/feuerwehr-museum" rel="noopener">Feuerwehrmuseum</a>, Am Hof 7, 1010 Wien. Historische Geräte und Uniformen. Laut Stadt Wien ist das gesamte Museum barrierefrei zugänglich.</li>
          <li data-valid-through="2026-12-25T17:30:00+01:00"><strong><time datetime="2026-12-25">Fr, 25.12.</time> · 06:30–17:30 Uhr · Allgemeines Angebot</strong><br><a href="https://www.schoenbrunn.at/besucher-informationen/oeffnungszeiten/" rel="noopener">Schlosspark Schönbrunn</a>, Schönbrunner Schloßstraße 47, 1130 Wien. Ein Spaziergang im Freien. Schloss, Tiergarten und Sonderattraktionen sind nicht inbegriffen.</li>
          <li data-valid-through="2026-12-26T16:00:00+01:00"><strong><time datetime="2026-12-26">Sa, 26.12.</time> · 11:00–16:00 Uhr · ab 8 Jahren</strong><br><a href="https://www.wienmuseum.at/event/3445" rel="noopener">Musterwerkstatt</a>, Wien Museum, Karlsplatz 8, 1040 Wien. Mit erwachsener Begleitung Stoff bedrucken. Ohne Anmeldung, nach Platz. Im 3. Stock beim Atelier etwa fünf Minuten vorher warten. Einlass stündlich, letzter Einlass laut Museum 15:30 Uhr. Die Lifte am <a href="https://www.wienmuseum.at/wien_museum" rel="noopener">Karlsplatz</a> sind mit Rollstuhl und Kinderwagen nutzbar. Kinderwagen dürfen je nach Platz mit in die Ausstellung oder können im Eingangspavillon abgestellt werden.</li>
          <li data-valid-through="2026-12-27T20:30:00+01:00"><strong><time datetime="2026-12-27">So, 27.12.</time> · 19:00–20:30 Uhr · Allgemeines Angebot</strong><br><a href="https://www.wintermarkt.at/fileadmin/user_upload/Wintermarkt/Dokumente/20261012_Wintermarkt_am_Riesenradplatz_Prater_So_gro%C3%9F_wie_nie_.pdf#page=3" rel="noopener">Johnny Favourit (PDF)</a>, Riesenradplatz 2, 1020 Wien. 50er-Jahre-Musik im Freien, kein eigenes Kinderprogramm. Wer lieber vormittags loszieht: Das <a href="https://www.wien.gv.at/zusammenleben/feuerwehr-museum" rel="noopener">Feuerwehrmuseum</a>, Am Hof 7, ist auch heute von 09:00 bis 12:00 Uhr geöffnet.</li>
        </ul>
        <p>Das Atelier ist voll? Am 26. Dezember ist auch die <a href="https://www.wienmuseum.at/wien_museum" rel="noopener">Dauerausstellung am Karlsplatz</a> von 10:00 bis 18:00 Uhr gratis. Ab zehn Personen ist eine Reservierung nötig. Weitere Ideen: <a href="https://wienxtra.at/kinderinfo/weihnachten" rel="noopener">Weihnachten mit Kindern bei WIENXTRA</a>.</p>
        <h3 id="zwischen-den-jahren">28. bis 31. Dezember: Rätsel, Spiele und Silvester</h3>
        <ul>
          <li data-valid-through="2026-12-28T11:00:00+01:00"><strong><time datetime="2026-12-28">Mo, 28.12.</time> · 09:30–11:00 Uhr · 8–13 Jahre</strong><br><a href="https://wienxtra.at/kinder/event/8576/" rel="noopener">Rätselrallye im Rathaus</a>, Friedrich-Schmidt-Platz 1, 1010 Wien. Genau eine erwachsene Begleitperson ist erforderlich. Vorher bei der Stadtinformation anmelden und pünktlich kommen. Rampe, Lift und barrierefreies WC vorhanden. Anmeldung: <a href="tel:+43140004005">01 4000 4005</a>, werktags Mo–Fr 07:30–17:00 Uhr. Weitere Termine am 29. Dezember und 4. Jänner, ebenfalls 09:30–11:00 Uhr. Bitte vorab nach freien Plätzen fragen.</li>
          <li data-valid-through="2026-12-29T18:00:00+01:00"><strong><time datetime="2026-12-29">Di, 29.12.</time> · 14:00–18:00 Uhr · 3–13 Jahre</strong><br><a href="https://wienxtra.at/kinder/event/8640/" rel="noopener">Winter-Spielenachmittag</a>, Spielebox, Albertgasse 35/II im Hof, 1080 Wien. Neue Brettspiele ausprobieren. Mit Begleitperson, ohne Anmeldung. Lift ins Tiefparterre und barrierefreies WC vorhanden. Kinderwagen müssen im Foyer bleiben.</li>
          <li data-valid-through="2026-12-30T11:00:00+01:00"><strong><time datetime="2026-12-30">Mi, 30.12.</time> · 10:00–11:00 Uhr · 6–10 Jahre</strong><br><a href="https://wienxtra.at/kinder/event/8777/" rel="noopener">Antike Münzgeschichten</a>, Geldmuseum, Otto-Wagner-Platz 3, 1090 Wien. Nur für Kinder. Aus Münzmotiven entsteht ein Spiel zum Mitnehmen. Zugang mit Rollstuhl und Kinderwagen möglich, barrierefreies WC vorhanden. <strong>Voranmeldung bis 23. Dezember, 14 Uhr.</strong> <a href="#ferienspiel">Telefonnummer und Termine am 29. Dezember</a>.</li>
          <li data-valid-through="2026-12-31T17:00:00+01:00"><strong><time datetime="2026-12-31">Do, 31.12.</time> · 14:00–17:00 Uhr · Familien, ohne Altersangabe</strong><br><a href="https://www.rauchfangkehrermuseum.at/event/6/" rel="noopener">Rauchfangkehrermuseum</a>, Klagbaumgasse 4, 1040 Wien. Sonderöffnung mit einer Schokofigur für Kinder. Laut WIENXTRA für die ganze Familie und ohne Anmeldung. Keine konkrete Altersangabe. Zum <a href="https://wienxtra.at/kinderinfo/silvester" rel="noopener">Familienprogramm an Silvester</a> gehört auch der Silvesterpfad. Wichtig: Am Riesenradplatz dürfen ab 18:00 Uhr keine Kinderwagen auf den Platz. <a href="silvester-wien-gratis.html#prater">Einlass und Abstellbereich</a>.</li>
        </ul>
        <p data-valid-through="2027-01-01T02:00:00+01:00"><strong>Silvesterpfad:</strong> Am 31. Dezember läuft das <a href="https://wienersilvesterpfad.at/" rel="noopener">Straßenprogramm</a> von 14:00 bis 02:00 Uhr am 1. Jänner. Für Familien empfiehlt sich der Nachmittag am Graben. <a href="silvester-wien-gratis.html#vormittag">Zwei kostenlose Museen am Vormittag</a>.</p>
        <h3 id="jaenner">1. bis 6. Jänner: Neujahr bis Dreikönig</h3>
        <ul>
          <li data-valid-through="2027-01-01T14:00:00+01:00"><strong><time datetime="2027-01-01">Fr, 01.01.</time> · ab 11:00 Uhr · Allgemeines Angebot</strong><br><a href="https://www.wintermarkt.at/silvester/neujahr/" rel="noopener">Neujahrskonzert auf der Leinwand</a>, Riesenradplatz 2, 1020 Wien. Öffentliche Übertragung im Freien. Das Konzert beginnt um 11:15 Uhr, auch am Stephansplatz. Kein eigenes Kinderprogramm ausgewiesen. <a href="silvester-wien-gratis.html#neujahr">Weitere Neujahrstipps und Maalo am Abend</a>.</li>
          <li data-valid-through="2027-01-02T23:59:00+01:00"><strong><time datetime="2027-01-02">Sa, 02.01.</time> · ca. 30 Min. · ab 7 Jahren</strong><br><a href="https://wienxtra.at/fileadmin/WIENXTRA/Einrichtungen/Kinderinfo/PDFs/raetselrallye_26_web.pdf" rel="noopener">Rätselrallye durchs MQ (PDF)</a>, MuseumsQuartier, Museumsplatz 1, 1070 Wien. Selbstständig durch die Höfe rätseln, ohne Anmeldung. Das Rätselblatt vorab ausdrucken und einen Stift einpacken. Keine fixe Startzeit. <a href="https://wienxtra.at/informationen/infos-a-z/info/raetselrallye-schnitzeljagd-und-stadtfuehrung/" rel="noopener">WIENXTRA</a> nennt sieben Jahre als Einstiegsalter. Die <a href="https://www.mqw.at/de/besuch/barrierefreiheit/" rel="noopener">Hauptwege im MQ</a> sind großteils barrierefrei, einzelne Abschnitte können davon abweichen.</li>
          <li data-valid-through="2027-01-03T16:00:00+01:00"><strong><time datetime="2027-01-03">So, 03.01.</time> · 10:00–16:00 Uhr · ab 6 Jahren</strong><br><a href="https://www.wienmuseum.at/event/3749" rel="noopener">Papierstadtcollage</a>, Wien Museum, Karlsplatz 8, 1040 Wien. Mit erwachsener Begleitung eine Stadt aus Papier gestalten. Einlass stündlich von 10 bis 15 Uhr, ohne Anmeldung und nur nach Platz. Dauer rund 45 Minuten. Treffpunkt im 3. Stock. <a href="https://www.wienmuseum.at/wien_museum" rel="noopener">Stufenlos mit Lift erreichbar</a>. Kinderwagen können im Eingangsbereich abgestellt werden.</li>
          <li data-valid-through="2027-01-04T19:00:00+01:00"><strong><time datetime="2027-01-04">Mo, 04.01.</time> · 14:00–19:00 Uhr · bis 13 Jahre</strong><br><a href="https://wienxtra.at/event/8849/" rel="noopener">Ramba Zamba</a>, Rathaus, Lichtenfelsgasse, 1010 Wien. Familienfest mit Spielbereich für Kleinkinder, Basteln und Experimenten. Keine Anmeldung. Einlass ab 13:45 Uhr. Jause und Wasser mitbringen, vor Ort gibt es nichts zu kaufen. Der Zugang ist für Kinderwagen und Rollstühle geeignet, ein barrierefreies WC ist vorhanden.</li>
          <li data-valid-through="2027-01-05T16:45:00+01:00"><strong><time datetime="2027-01-05">Di, 05.01.</time> · 16:10 Uhr · ab 2 Jahren</strong><br><a href="https://wienxtra.at/kinderaktiv/rambazamba/" rel="noopener">Kasperlinchen im Rathaus</a>, Rathaus, 1. Stock, Lichtenfelsgasse, 1010 Wien. Puppentheater beim Familienfest im 1. Stock. Die Vorstellung um 16:10 Uhr wird in Österreichische Gebärdensprache übersetzt. Einlass etwa 20 Minuten vorher. Bei Andrang höchstens eine erwachsene Person pro Kindergruppe. Ohne Anmeldung, nach Platz. Weitere Vorstellungen um 15:00 und 17:15 Uhr. Das <a href="https://wienxtra.at/event/8849/" rel="noopener">Rathausfest</a> ist mit Kinderwagen und Rollstuhl zugänglich.</li>
          <li data-valid-through="2027-01-06T19:00:00+01:00"><strong><time datetime="2027-01-06">Mi, 06.01.</time> · 14:00–19:00 Uhr · bis 13 Jahre</strong><br><a href="https://wienxtra.at/event/8849/" rel="noopener">Ramba Zamba</a>, Rathaus, Lichtenfelsgasse, 1010 Wien. Letzter Festtag für Familien, ohne Anmeldung. Der Zugang ist für Kinderwagen und Rollstühle geeignet. Es gibt ein barrierefreies WC. Die Puppenbühne ab zwei Jahren spielt um 15:00, 16:10 und 17:15 Uhr. Für die <a href="https://wienxtra.at/kinderaktiv/rambazamba/" rel="noopener">Vorstellung um 16:10 Uhr</a> gibt es eine Übersetzung in Österreichische Gebärdensprache.</li>
        </ul>
        <h3 id="museumssonntag">3. Jänner: Museumssonntag mit Kinderwagen oder Rollstuhl</h3>
        <p>Im <a href="https://www.wienmuseum.at/roemermuseum" rel="noopener">Römermuseum</a>, Hoher Markt 3, 1010 Wien, ist der Eintritt am ersten Sonntag von 10:00 bis 17:00 Uhr frei. Eine Reservierung ist nicht möglich. <strong>Der Treppenlift wird laut Museum derzeit saniert. Ein Besuch mit Rollstuhl ist aktuell nicht möglich.</strong> Mit Kinderwagen ist nur das Erdgeschoss zugänglich. Bitte vor der Fahrt den aktuellen Stand prüfen. Die stufenlos erreichbare Alternative ist die <a href="https://www.wienmuseum.at/event/3749" rel="noopener">Papierstadtcollage ab 6 Jahren</a> am Karlsplatz.</p>
        <p>Auch im <a href="https://www.wienmuseum.at/beethoven_museum" rel="noopener">Beethoven Museum</a> in der Probusgasse 6, 1190 Wien, gilt der <a href="https://www.wienmuseum.at/eintrittspreise" rel="noopener">freie erste Sonntag</a>. Für den Besuch gibt es zwei Zeitfenster: 10:00 bis 13:00 und 14:00 bis 17:00 Uhr.</p>
        <h3>Weitere Ausflüge und Musik ohne ausgewiesenes Kinderprogramm</h3>
        <p><strong>28. und 29. Dezember:</strong> Am 28. zeigt die <a href="https://www.wienbibliothek.at/veranstaltungen-ausstellungen/ausstellungen/weine-jetzt-nicht" rel="noopener">Wienbibliothek</a> von 09:00 bis 17:00 Uhr Briefe und Fotos von Wiener Kindern nach 1945. Rathaus, Eingang Felderstraße, Stiege 6, 1. Stock. Am 29. hat der <a href="https://www.weihnachtsmarkt-schoenbrunn.at/wissenswertes" rel="noopener">Markt im Ehrenhof von Schönbrunn</a> von 10:00 bis 19:00 Uhr geöffnet. Der Markt ist barrierefrei, ein barrierefreies WC ist vorhanden. Auch das <a href="https://www.wien.gv.at/zusammenleben/feuerwehr-museum" rel="noopener">Feuerwehrmuseum</a> öffnet am 29. von 14:00 bis 17:00 Uhr.</p>
        <p><strong>4. und 5. Jänner:</strong> Am Montag, 4. Jänner, ist der <a href="https://www.bundesgaerten.at/augarten/oeffnungszeiten.html" rel="noopener">Augarten</a> in 1020 Wien von 07:00 bis 17:30 Uhr offen, bei Schneefall spätestens ab 08:00 Uhr. Am Dienstag, 5. Jänner, ist im <a href="https://www.oenb.at/die-oenb/geldmuseum.html" rel="noopener">Geldmuseum</a> von 09:00 bis 17:00 Uhr die Ausstellung gratis. Das ist kein Termin für den Münzworkshop.</p>
        <p><strong>Konzerte im Prater, Riesenradplatz 2:</strong> Jeweils von 19:00 bis 20:30 Uhr spielen am 27. Dezember Johnny Favourit, am 30. Dezember FreeMenSingers, am 1. Jänner Maalo, am 2. Jänner MisSiss &amp; the Soulistics und am 6. Jänner Max Shelly &amp; Band. <a href="https://www.wintermarkt.at/fileadmin/user_upload/Wintermarkt/Dokumente/20261012_Wintermarkt_am_Riesenradplatz_Prater_So_gro%C3%9F_wie_nie_.pdf#page=3" rel="noopener">Programm des Wintermarkts (PDF, S. 3)</a> · <a href="https://www.wintermarkt.at/faq/" rel="noopener">Eintritt frei</a> · <a href="https://www.wintermarkt.at/veranstaltungen/" rel="noopener">Aktueller Kalender</a>.</p>`],
      ['nach-weihnachten', 'Welche Weihnachtsmärkte in Wien bleiben nach Weihnachten offen?', `
        <p><strong>Am 25. und 26. Dezember</strong> bleiben von diesen sechs Märkten drei offen: Rathausplatz von 10:00 bis 22:00 Uhr, Schönbrunn von 10:00 bis 19:00 Uhr und Riesenradplatz von 11:00 bis 22:00 Uhr. Favoriten, Spittelberg und Hirschstetten sind dann bereits beendet.</p>
        <p><strong>Ab 27. Dezember bis 6. Jänner 2027:</strong> Für einen Marktbesuch kommen in dieser Auswahl nur noch <a href="#schoenbrunn">Schönbrunn</a> und der <a href="#prater">Wintermarkt im Prater</a> infrage. Der Eistraum am Rathaus ist eine eigene Veranstaltung: Er läuft länger als der Christkindlmarkt, ist aber am 31. Dezember geschlossen. <a href="https://www.christkindlmarkt.at/eislaufen/" rel="noopener">Eislaufzeiten am Rathausplatz</a>.</p>
        <p><strong>Silvester und Neujahr im Prater:</strong> Am 31. Dezember startet der Markt um 12:00 Uhr, das Bühnenprogramm um 18:00 Uhr. Am 1. Jänner nennt der Veranstalter 11:00 Uhr für das Public Viewing am Riesenradplatz; das Neujahrskonzert im Musikverein beginnt um 11:15 Uhr. <a href="silvester-wien-gratis.html">Gratis-Silvesterprogramm mit Zutrittsregeln und Neujahrskonzert</a> · <a href="silvester-wien-gratis.html#neujahr">Zwei Übertragungsorte und Livemusik zu Neujahr</a> · <a href="https://www.wintermarkt.at/silvester/neujahr/" rel="noopener">Programm des Wintermarkts</a>.</p>`],
      ['8-dezember', 'Archiv: fünf Gratis-Termine vom 8. Dezember 2026', `
        <p>Am <strong>Dienstag, 8. Dezember 2026 (Mariä Empfängnis)</strong>, gab es in Ottakring gratis Punsch und Gebäck. Bei den anderen vier Tipps war der Eintritt frei; Essen, Getränke und Zusatzangebote sind nicht enthalten.</p>
        <h3 id="punschabend-ottakring">Ottakring: gratis Winterpunsch und Gebäck</h3>
        <p><strong>18:00–22:00 Uhr · Grätzloase, Kirchstetterngasse, 1160 Wien (laut Flyer auf Höhe 45–48).</strong> Es gibt Winterpunsch mit und ohne Alkohol und Gebäck, ohne Kauf oder Anmeldung. Der ursprüngliche Eintrag zu diesem vergangenen Termin ist nicht mehr erreichbar. <a href="https://la21.wien/termine/" rel="noopener">Aktuelle Termine der LA21</a>.</p>
        <h3>Weihnachtsausstellung und Lichterpfad in Hirschstetten</h3>
        <p><strong>10:00 bis 20:00 Uhr, Lichterpfad ab 16:00 Uhr · Quadenstraße 15, 1220 Wien (Südeingang).</strong> Die Blumengärten sind an diesem Dienstag extra geöffnet. Für einen Ausflug mit Kindern kannst du zuerst die Ausstellung besuchen und später den beleuchteten Weg gehen. Auf dem Gelände gilt Hundeverbot mit Ausnahme von Assistenzhunden. <a href="https://www.wien.gv.at/veranstaltungen/blumengaerten-weihnachten" rel="noopener">Feiertagsprogramm</a> · <a href="https://www.wien.gv.at/freizeit/blumengaerten-hirschstetten-besucherinformationen" rel="noopener">Freier Eintritt und Anfahrt</a>.</p>
        <h3>Art Advent: Kunsthandwerk am Karlsplatz</h3>
        <p><strong>12:00 bis 20:00 Uhr · Resselpark am Karlsplatz, 1040 Wien.</strong> Der Zugang zum Kunsthandwerksmarkt ist frei; Fahrgeschäfte und Workshops bitte separat prüfen. Plane den Besuch für die Stände und die Atmosphäre, nicht für ein bestimmtes Gratis-Kinderangebot. <a href="https://www.wien.gv.at/veranstaltungen/art-advent-karlsplatz" rel="noopener">Eintritt laut Stadt Wien</a> · <a href="https://divinaart.at/verein/bewerbung_ausstellerinnen/" rel="noopener">Saison und Marktzeiten beim Veranstalter</a>.</p>
        <h3>Adventbummel am Spittelberg</h3>
        <p><strong>11:00 bis 21:30 Uhr · rund um die Spittelberggasse, 1070 Wien.</strong> Am Feiertag beginnt der Markt früher als an einem gewöhnlichen Dienstag. Der Eintritt in die Marktgassen ist frei. Das im Guide erwähnte Puppentheater am 9. Dezember ist ein eigener Termin und findet nicht an diesem Dienstag statt. <a href="https://www.spittelberg.at/anreise-zum-weihnachtsmarkt/" rel="noopener">Feiertagszeiten und Eingänge</a>.</p>
        <h3>Adventkonzert in Hietzing</h3>
        <p><strong>Ab 19:30 Uhr · Pfarre Maria Hietzing, Am Platz 1, 1130 Wien.</strong> Die Stadt Wien listete das Konzert mit dem Vokalensemble Musica Poetica Wien damals als gratis. Über Reservierung und freie Plätze machte der Eintrag keine Zusage. Der ursprüngliche Stadteintrag zu diesem vergangenen Konzert ist nicht mehr erreichbar. <a href="https://www.wien.gv.at/veranstaltungen/" rel="noopener">Aktueller Veranstaltungskalender der Stadt Wien</a>.</p>
        <p>Auch die kostenlosen Puppentheater-Vorstellungen am 2. und 9. Dezember im Amerlinghaus sind bereits vorbei. <a href="https://www.spittelberg.at/programm/" rel="noopener">Kinderprogramm am Spittelberg</a>.</p>`],
    ],
    faqs: [
      ['Was ist in Wien in den Weihnachtsferien mit Kindern gratis?', 'Am 26. Dezember gibt es im Wien Museum die Musterwerkstatt ab 8 Jahren. Am 29. Dezember ist der Spielenachmittag für 3 bis 13 Jahre gratis. Vom 4. bis 6. Jänner ist Ramba Zamba im Rathaus für Familien mit Kindern bis 13 Jahre geöffnet. Alle drei Angebote sind ohne Anmeldung und nach Maßgabe freier Plätze zugänglich.'],
      ['Welche Weihnachtsmärkte in Wien öffnen am 24. Dezember 2026?', 'Unter den sechs verglichenen Märkten öffnen Favoriten von 09:00 bis 17:00 Uhr, Schönbrunn von 10:00 bis 16:00 Uhr, der Rathausplatz von 10:00 bis 18:30 Uhr und der Wintermarkt im Prater von 11:00 bis 17:00 Uhr.'],
      ['Welche Adventmärkte haben nach Weihnachten geöffnet?', 'In der Auswahl bleibt der Christkindlmarkt am Rathausplatz bis 26. Dezember offen. Schönbrunn und der Wintermarkt am Riesenradplatz bleiben bis 6. Jänner 2027 geöffnet.'],
      ['Was kann man am 25. Dezember 2026 in Wien kostenlos machen?', 'Der Schönbrunner Schlosspark ist von 06:30 bis 17:30 Uhr frei zugänglich. Der Christkindlmarkt am Rathausplatz ist von 10:00 bis 22:00 Uhr offen. Das Wien Museum am Karlsplatz und das Feuerwehrmuseum bleiben am 25. Dezember geschlossen.'],
      ['Was kostet Punsch am Weihnachtsmarkt inklusive Häferlpfand?', 'In einer Erhebung vom November 2026 lag der erste Zahlbetrag bei 7,00 € in der Favoritenstraße und ab 7,80 € am Spittelberg. Das darin enthaltene Pfand sind 2,00 € beziehungsweise 3,00 €. Einzelne Stände können andere Preise verlangen.'],
      ['Welcher Weihnachtsmarkt in Wien eignet sich mit Kindern?', 'Schönbrunn bietet vor 14 Uhr kostenlosen Eisflächen-Zugang für Kinder bis 14 Jahre; Leihschlittschuhe kosten extra. Für einen Ausflug ohne Eintritt sind die beleuchteten Wege in Hirschstetten eine Alternative.'],
    ],
    related: [['Gratis in Wien dieses Wochenende', 'gratis-wien-wochenende.html'], ['Mittagessen unter 10 € in Wien', 'guenstig-essen-wien.html#mittagessen-unter-10'], ['Aktuelle Wien-Deals', '/angebote-wien-heute.html']],
  },
  {
    ids: ['meta-ig-18107511371456022', 'meta-ig-17998595205020247'],
    slug: 'dahab-doener-1plus1-wien-floridsdorf', topic: 'essen',
    archiveSummary: 'Dahab in der Rußbergstraße: Die 1+1-Tagesaktion in Floridsdorf galt getrennt vom Novemberangebot für drei Döner.',
    title: 'Dahab Döner Wien: 1+1 am 28. November in Floridsdorf',
    meta: 'Dahab Döner in 1210 Wien kündigt am 28. November 2026 einen zweiten Döner gratis zum Kauf eines Döners an. Adresse und Bedingungen.',
    eyebrow: 'Nur am 28. November 2026 · 1210 Wien',
    headline: 'Dahab Döner: 1+1 in Wien-Floridsdorf',
    intro: 'Am 28. November 2026 war die Rußbergstraße die einzige genannte Filiale für das 1+1. Das Tagesangebot ist vorbei.',
    published: '2026-11-27', publishedLabel: '27. November 2026', modified: '2026-12-20', modifiedLabel: '20. Dezember 2026',
    dealPage: true, expires: '2026-11-28T23:59:59+01:00',
    image: '/assets/blog/photos/kebab.jpg', imageWidth: 1200, imageHeight: 630, imageAlt: 'Symbolfoto: Döner im Fladenbrot',
    sections: [
      ['konditionen', 'Die Aktion am Samstag', `<p>Der <a href="https://www.instagram.com/reel/DgK6XAHt9jY/" rel="noopener" data-track="deal_outbound">ursprüngliche Beitrag von Dahab Döner</a> nennt alle Dönersorten und den gesamten Samstag. Die <a href="https://www.instagram.com/reel/DgQIUvqNQm-/" rel="noopener">Erinnerung vom Freitag</a> bestätigt den 28. November und dieselbe Filiale. Welcher Döner bei zwei unterschiedlichen Preisen gratis ist, steht dort nicht. Für Lieferbestellungen war der Vorteil nicht bestätigt.</p>`],
      ['filiale', 'Nur in der Rußbergstraße in 1210 Wien', `<p><strong>Rußbergstraße 9, 1210 Wien.</strong> Die <a href="https://dahabdoener.at/" rel="noopener">offizielle Standortseite</a> bestätigt die Adresse in Floridsdorf und nennt regulär samstags 11:00 bis 00:00 Uhr. Die spätere <a href="dahab-doener-1plus1-wien-margareten.html">Aktion in Margareten</a> am 5. Dezember betraf eine andere Filiale.</p>`],
      ['quelle', 'Quellen und Prüfstand', `<p>Am <time datetime="2026-11-27">27. November 2026</time> die für den FreeFinder-Feed erfassten Originalankündigungen des Händlers mit seiner Standortseite abgeglichen. Keine Testbestellung. Das Foto ist ein Symbolbild.</p>`],
    ],
    faqs: [['Warum findet man für Floridsdorf auch „3 für 2“?', 'Das war die länger laufende Novemberaktion für zwei Standorte. Die Tagesankündigung bezog sich ausdrücklich auf das 1+1 in der Rußbergstraße.']],
    related: [['3 für 2 im November', 'dahab-doener-1plus1-wien.html'], ['Döner-Eröffnung um 2,99 € in Ottakring', 'aura-doener-eroeffnung-299-wien-ottakring.html'], ['1+1-Aktionen in Wien', 'eins-plus-eins-wien.html'], ['Gratis-Tipps fürs Wochenende', 'gratis-wien-wochenende.html']],
  },
  {
    ids: ['meta-ig-18615478525066668'],
    slug: 'aura-doener-eroeffnung-299-wien-ottakring', topic: 'essen',
    archiveSummary: 'Aura Döner in der Koppstraße: Die Eröffnungspreise für Huhn, Kalb, Pizzaschnitte und Getränke im Vergleich.',
    title: 'Aura Döner Wien: Hühnerdöner um 2,99 € zur Eröffnung',
    meta: 'Aura Döner eröffnet in Ottakring: Am 28. November 2026 kostet Hühnerdöner 2,99 €, Kalbsdöner 3,99 €. Aktion von 12 bis 22 Uhr, Koppstraße 68.',
    eyebrow: 'Eröffnungsangebot am 28. November · 1160 Wien',
    headline: 'Aura Döner in Ottakring: Hühnerdöner um 2,99 €',
    intro: 'Die Eröffnungspreise in der Koppstraße galten am 28. November 2026. Bei Aura kostete der Hühnerdöner damals einen Euro weniger als der Kalbsdöner.',
    published: '2026-11-27', publishedLabel: '27. November 2026', modified: '2026-12-20', modifiedLabel: '20. Dezember 2026',
    dealPage: true, expires: '2026-11-28T22:00:00+01:00',
    image: '/assets/blog/photos/kebab.jpg', imageWidth: 1200, imageHeight: 630, imageAlt: 'Symbolfoto: Döner im Fladenbrot',
    sections: [
      ['preise', 'Welche Preise hat Aura Döner angekündigt?', `<ul><li>Hühnerdöner: <strong>2,99 €</strong></li><li>Kalbsdöner: <strong>3,99 €</strong></li><li>Pizzaschnitte in Standardsorten: <strong>1 €</strong></li><li>Pepsi oder Ayran: <strong>je 1 €</strong></li></ul><p>Hühnerdöner plus Ayran kosten nach diesen Einzelpreisen zusammen 3,99 €. Das ist eine Rechnung anhand der Ankündigung, kein separates Menüangebot.</p>`],
      ['besuch', 'Eröffnung an der Koppstraße', `<p><strong>Samstag, 28. November 2026, von 12:00 bis 22:00 Uhr · Koppstraße 68, 1160 Wien.</strong> Im <a href="https://www.instagram.com/p/DgLOMffAF7w/" rel="noopener" data-track="deal_outbound">Eröffnungsbeitrag des Lokals</a> sind kein Gutscheincode und keine weiteren Aktionstage genannt. Mengenlimits und Lieferung sind nicht bestätigt.</p>`],
      ['quelle', 'Quelle und Prüfstand', `<p>Am <time datetime="2026-11-27">27. November 2026</time> anhand des gespeicherten Originaltexts von @auradoener.wien geprüft. Keine Testbestellung; das Bild ist ein Symbolfoto.</p>`],
    ],
    faqs: [['Was kostete das Getränk zusätzlich?', 'Pepsi und Ayran waren jeweils mit 1 € extra angegeben. Ein Getränk war im Dönerpreis nicht enthalten.']],
    related: [['Dahab Döner 1+1 in Floridsdorf', 'dahab-doener-1plus1-wien-floridsdorf.html'], ['Günstig essen in Wien', 'guenstig-essen-wien.html']],
  },
  {
    ids: ['meta-ig-18170121955486731', 'meta-ig-18112419914357572'],
    slug: 'zushi-market-babenbergerstrasse-eroeffnung-wien', topic: 'essen',
    archiveSummary: 'Zushi Market in der Babenbergerstraße: reguläre Buffetpreise beim Quellencheck und Unterschied zur 1-€-Bowl.',
    title: 'Zushi Market Wien: 1-€-Bowl und 1+1-Buffet zur Eröffnung',
    meta: 'Zushi Market in der Babenbergerstraße 5: 1+1-Buffet vom 6. bis 8. Dezember und Bowls um 1 € am 7. Dezember 2026. Zeiten und Instagram-Folgepflicht.',
    eyebrow: 'Eröffnungsaktionen vom 6. bis 8. Dezember · 1010 Wien',
    headline: 'Zushi Market Wien: 1-€-Bowl und 1+1-Buffet',
    intro: 'Die Eröffnung in der Babenbergerstraße ist vorbei. Der Euro galt nur für eine Bowl zum Mitnehmen. Beim Buffet gab es für zwei Gäste eine andere Aktion.',
    published: '2026-11-27', publishedLabel: '27. November 2026', modified: '2026-12-20', modifiedLabel: '20. Dezember 2026',
    dealPage: true, expires: '2026-12-08T22:00:00+01:00',
    appDeals: {
      bowl: { id: 'meta-ig-18112419914357572', label: '1-€-Bowl', brand: 'Zushi Market', expires: '2026-12-07T23:59:59.999+01:00' },
      buffet: { id: 'meta-ig-18170121955486731', label: '1+1-Buffet', brand: 'Zushi Market', expires: '2026-12-08T22:00:00+01:00' },
    },
    image: '/assets/blog/photos/bowl.jpg', imageWidth: 1200, imageHeight: 630, imageAlt: 'Symbolfoto: Bunte Bowl mit Gemüse',
    sections: [
      ['bowl', '1-€-Bowl am Montag, 7. Dezember: nur für die ersten 500', `<p><strong>Ab 13:00 Uhr am 7. Dezember 2026</strong> gab es eine Zushi Bowl <strong>in Größe M zum Mitnehmen</strong> mit einem Topping nach Wahl für 1 €. Laut <a href="https://www.instagram.com/reel/DgaHhnzItII/" rel="noopener" data-track="deal_outbound">Eröffnungsreel</a> und <a href="https://www.instagram.com/p/DgfOcVPIsAl/" rel="noopener" data-track="deal_outbound">Bowl-Ankündigung von Zushi Market</a> galt die Aktion <strong>ab 16 Jahren</strong> und für die ersten <strong>500 Gäste</strong>, solange der Vorrat reichte. Ein Instagram-Follow war an der Kassa nachzuweisen.</p>`],
      ['buffet', '1+1 beim Buffet von Sonntag bis Dienstag', `<p>Von <strong>6. bis einschließlich 8. Dezember 2026</strong> hieß es beim All You Can Eat &amp; Drink laut <a href="https://www.instagram.com/reel/DgPilcRIgTc/" rel="noopener" data-track="deal_outbound">Buffet-Ankündigung des Anbieters</a>: zu zweit kommen, Instagram-Follow zeigen, eine Person zahlt, die andere isst und trinkt gratis. Angekündigte Uhrzeit: <strong>11:00 bis 22:00 Uhr</strong> an allen drei Tagen. Laut <a href="https://www.instagram.com/p/DgfOkcCotBZ/" rel="noopener" data-track="deal_outbound">ergänzter Buffet-Ankündigung</a> waren alkoholfreie Getränke inklusive. <strong>An den Aktionstagen waren keine Reservierungen möglich.</strong></p>`],
      ['filiale', 'Adresse und reguläre Preise', `<p><strong>Babenbergerstraße 5, 1010 Wien.</strong> Die <a href="https://zushi-market.at/unsere_standorte/1010-wien-zushi-market-all-you-can-drink-eat-babenbergerstrasse/" rel="noopener">offizielle Filialseite</a> nannte beim Quellencheck für Erwachsene regulär 20,90 € Montag bis Donnerstag und 23,90 € Freitag bis Sonntag sowie an Feiertagen. Für einen Besuch nach der Eröffnung zählt die Preisliste der Filiale am Besuchstag. <a href="innere-stadt-1010-wien-angebote.html">Weitere Tipps für die Innere Stadt</a>.</p>`],
      ['quelle', 'Quellen und Prüfstand', `<p>Am <time datetime="2026-12-04">4. Dezember 2026</time> die Angaben anhand neuer Beiträge des Händleraccounts ergänzt. Die regulären Preise stammen von der offiziellen Filialseite. Keine Verfügbarkeitszusage. Das Foto ist ein Symbolbild.</p>`],
    ],
    faqs: [['Wie viel kostete das Buffet regulär für zwei Erwachsene?', 'Nach der damaligen Preisliste zusammen 41,80 € von Montag bis Donnerstag oder 47,80 € von Freitag bis Sonntag und an Feiertagen. Den heutigen Tarif findest du auf der Filialseite.']],
    related: [['Wiener 1+1-Angebote', 'eins-plus-eins-wien.html'], ['Günstig essen in Wien', 'guenstig-essen-wien.html']],
  },
  {
    ids: ['meta-ig-18379885654240780', 'social-food-review-vmehme'],
    slug: 'm2-la-romana-pizza-ab-850-wien-meidling', topic: 'essen',
    title: 'M2 La Romana Wien: Pizza ab 8,50 € in Meidling',
    meta: 'M2 La Romana in 1120 Wien kündigt klassische Pizza ab 8,50 € und Spezialpizzen um 11,50 € für Dezember 2026 an. Direktkarte und Adresse prüfen.',
    eyebrow: 'Pizza-Angebot für Dezember · 1120 Wien',
    headline: 'M2 La Romana: Pizza ab 8,50 € in Meidling',
    intro: 'Die Pizzeria M2 La Romana in der Hetzendorfer Straße 80 kündigt an, ihre November-Aktion im Dezember 2026 fortzusetzen: klassische Pizzen ab 8,50 € und Spezialpizzen um 11,50 €. Die Preise auf Lieferplattformen können abweichen.',
    published: '2026-11-27', publishedLabel: '27. November 2026', modified: '2026-11-27', modifiedLabel: '27. November 2026',
    dealPage: true, expires: '2026-12-31T23:59:59+01:00',
    image: '/assets/blog/photos/pizza-alternative.jpg', imageWidth: 1200, imageHeight: 630, imageAlt: 'Symbolfoto: Pizza',
    sections: [
      ['preis', 'Was bedeutet Pizza ab 8,50 €?', `<p>Die <a href="https://m2laromana.at/" rel="noopener">Direktkarte der Pizzeria</a> nennt für die Margherita 8,50 €, für die Napoli 10,50 €. Der <a href="https://www.instagram.com/p/DgMwmvoOI77/" rel="noopener" data-track="deal_outbound">Händlerbeitrag vom 26. November</a> kündigt 11,50 € für Spezialpizzen an. Das ist kein einheitlicher Preis für die gesamte Karte. Auswahl, Extras und den Preis der gewünschten Pizza vor der Bestellung prüfen.</p>`],
      ['adresse', 'Direkt bestellen oder in Meidling vorbeikommen', `<p><strong>Hetzendorfer Straße 80, 1120 Wien.</strong> Der Betrieb nennt auf seiner Website täglich ab 11:00 Uhr. Nutze für den Preisvergleich die Direktkarte des Betriebs und frag bei Lieferung nach dem Endbetrag inklusive möglicher Gebühren. Der Händlerbeitrag bestätigt keine identischen Preise auf Lieferplattformen.</p>`],
      ['quelle', 'Quellen und Prüfstand', `<p>Am <time datetime="2026-11-27">27. November 2026</time> die Direktkarte und die gespeicherte Händlerankündigung abgeglichen. Der Dezember ist genannt, eine Fortsetzung im Jänner nicht. Das Foto ist ein Symbolbild.</p>`],
    ],
    faqs: [['Kostet jede klassische Pizza 8,50 €?', 'Nein. Die Pizzeria nennt für klassische Pizzen einen Einstiegspreis ab 8,50 €.'], ['Wo liegt M2 La Romana?', 'In der Hetzendorfer Straße 80 in 1120 Wien.']],
    related: [['Mehr günstiges Essen nach Bezirk', 'guenstig-essen-wien.html'], ['Pizza-Aktion in der Donaustadt', 'schinakl-pizza-rabatt-wien-alte-donau.html']],
  },
  {
    ids: ['power-food-186f5a20e785'],
    slug: 'stroeck-bio-wiederweckerl-112-wien', topic: 'essen',
    title: 'Ströck Wien: 1,12-€-Wiederweckerl-Aktion beendet',
    meta: 'Die Ströck-Aktion für Bio-Wiederweckerl um 1,12 € je Stück endete am 15. Dezember 2026. So unterscheidest du sie von den neuen Brotangeboten.',
    eyebrow: 'Bäckerei-Aktion bis 15. Dezember 2026 · Wien',
    headline: 'Die Ströck-Aktion für Bio-Wiederweckerl um 1,12 € ist beendet',
    intro: 'Der Weckerl-Preis galt vom 25. November bis 15. Dezember 2026. Das Angebot ist beendet. Ströck führt auf derselben Aktionsseite inzwischen andere Backwaren; daraus lässt sich kein aktueller Wiederweckerl-Preis ableiten.',
    published: '2026-11-27', publishedLabel: '27. November 2026', modified: '2026-12-26', modifiedLabel: '26. Dezember 2026',
    dealPage: true, expires: '2026-12-15T23:59:59+01:00',
    archiveSummary: 'Der 1,12-€-Preis galt nur bis 15. Dezember 2026 ab zwei Stück. Ströck zeigt inzwischen andere Festtagsangebote.',
    image: '/assets/blog/photos/bakery-snacks.jpg', imageWidth: 1200, imageHeight: 444, imageAlt: 'Symbolfoto: Herzhafte belegte Backwaren',
    sections: [
      ['preis', 'Was kosteten zwei oder drei Weckerl damals?', `<p>Damals kostete jedes Bio-Wiederweckerl 1,12 €, wenn du mindestens zwei gekauft hast: 2,24 € für zwei oder 3,36 € für drei. Ein einzelnes Stück war nicht zu diesem Preis angekündigt.</p>`],
      ['bedingungen', 'Welche Filialen und Tage waren ausgenommen?', `<p>Die damalige Aktion galt vom <strong>25. November bis 15. Dezember 2026</strong>, solange der Vorrat reicht. <strong>Sonn- und Feiertage sowie Feierabend-Bäckereien</strong> waren ausgenommen. Der Preis galt daher auch am 8. Dezember in geöffneten Filialen nicht. Prüfe im <a href="https://stroeck.at/filialfinder/" rel="noopener">Ströck-Filialfinder</a> die Öffnungszeiten deiner Wiener Filiale.</p>`],
      ['quelle', 'Quelle und Prüfstand', `<p>Preis, Zeitraum und Ausnahmen am <time datetime="2026-11-27">27. November 2026</time> bei Ströck nachgelesen. Keine Verfügbarkeitsprüfung für einzelne Filialen. Das Gebäckfoto ist ein Symbolbild. Am <time datetime="2026-12-26">26. Dezember 2026</time> zeigte die <a href="https://stroeck.at/neuigkeiten/aktion/" rel="noopener">aktuelle Ströck-Aktionsseite</a> stattdessen eine Festtagsaktion mit Brot und Baguettes. Der Link dient zum Prüfen aktueller Aktionen, nicht als Quelle für einen heute gültigen 1,12-€-Preis.</p>`],
    ],
    faqs: [['Gilt der Stückpreis von 1,12 € noch?', 'Nein. Die Aktion endete am 15. Dezember 2026. Der Betrag war ab zwei Stück gültig, nicht bei einem einzelnen Weckerl.']],
    related: [['Günstig essen in Wien', 'guenstig-essen-wien.html'], ['Aktuelle Angebote in Wien', '/angebote-wien-heute.html']],
  },
  {
    ids: ['gs-608818'],
    slug: 'magenta-black-week-20-prozent-handytarife-oesterreich', topic: 'shopping',
    archiveSummary: 'Magenta Black Week: So viel machte der Rabatt bei Mobile Unlimited M über 24 Monate aus. Grundgebühr und Zusatzkosten getrennt.',
    title: 'Magenta Black Week: 20 % auf Handytarife in Österreich',
    meta: 'Magenta Black Week bis 30. November 2026: 20 % weniger Grundgebühr für 24 Monate auf ausgewählte Smartphone-Tarife. Beispiele und Ausnahmen.',
    eyebrow: 'Black Week bis 30. November 2026 · Österreich',
    headline: 'Magenta Black Week: 20 % weniger Grundgebühr',
    intro: 'Die Black Week endete am 30. November 2026. Wer damals einen Tarif abgeschlossen hat, kann den Nachlass mit der eigenen Monatsrechnung vergleichen.',
    published: '2026-11-27', publishedLabel: '27. November 2026', modified: '2026-12-20', modifiedLabel: '20. Dezember 2026',
    dealPage: true, expires: '2026-11-30T23:59:59+01:00',
    image: '/assets/blog/photos/smartphone.jpg', imageWidth: 1200, imageHeight: 630, imageAlt: 'Symbolfoto: Smartphone',
    sections: [
      ['preis', 'Rechenbeispiel: Mobile Unlimited M', `<p>Die <a href="https://www.magenta.at/allgemein/blackfriday" rel="noopener" data-track="deal_outbound">Aktionsbedingungen von Magenta</a> nennen als Beispiel <strong>31,92 € statt 39,90 € monatliche Grundgebühr</strong> für 24 Monate. Das sind rechnerisch 7,98 € weniger pro Monat für die Grundgebühr. Ab dem 25. Monat gilt die bei Anmeldung festgelegte reguläre Grundgebühr. Gerätepreise, Zusatzleistungen und einmalige Kosten sind in diesem Vergleich nicht enthalten.</p>`],
      ['bedingungen', 'Ausgeschlossene Tarife und weitere Boni', `<p>Magenta nahm <strong>Mobile Basis, SIM Only, Mobile Young, Klax und Kids-Watch</strong> aus. Family- oder Plus-Rabatt sind laut Bedingungen nicht kombinierbar. Der separate Onlinebonus ist als Ausnahme genannt, hat aber eigene Regeln für Neuanmeldungen. Auf der Aktionsseite steht der Code <strong>BLACKWEEK</strong>. Für bestehende Verträge zählt die eigene Vertragsübersicht.</p>`],
      ['quelle', 'Quelle und Prüfstand', `<p>Am <time datetime="2026-11-27">27. November 2026</time> auf der österreichischen Magenta-Seite nachgelesen. Kein Tarif abgeschlossen. Das Smartphonefoto ist ein Symbolbild.</p>`],
    ],
    faqs: [['Wie viel machte der Rabatt über 24 Monate aus?', 'Bei unveränderter Grundgebühr im Anbieterbeispiel ergeben 24 mal 7,98 € insgesamt 191,52 €. Ein Handy oder zusätzliche Leistungen sind dabei nicht eingerechnet.']],
    related: [['Gutscheine und Rabatte', 'gutscheine-wien.html']],
  },
  {
    ids: ['gs-609269'],
    slug: 'paramount-plus-black-friday-75-prozent-oesterreich', topic: 'shopping',
    archiveSummary: 'Paramount+ Österreich: Was der Rabatt für zwei Monate im Jahresvergleich bedeutete und wann der reguläre Preis begann.',
    title: 'Paramount+ Black Friday: 75 % Rabatt in Österreich',
    meta: 'Paramount+ Black Friday in Österreich: 75 % auf ausgewählte Monatsabos für zwei Monate. Regulärer Preis danach und Fristen im Vergleich.',
    eyebrow: 'Black-Friday-Aboaktion · Österreich',
    headline: 'Paramount+: 75 % Rabatt für zwei Monate',
    intro: 'Das Black-Friday-Angebot ist beendet. Wer damals ein Monatsabo abgeschlossen hat, sollte vor allem auf den Preis ab dem dritten Monat achten.',
    published: '2026-11-27', publishedLabel: '27. November 2026', modified: '2026-12-20', modifiedLabel: '20. Dezember 2026',
    dealPage: true, expires: '2026-11-30T23:59:59+01:00',
    image: '/assets/blog/photos/cinema.jpg', imageWidth: 1200, imageHeight: 630, imageAlt: 'Symbolfoto: Kinosaal',
    sections: [
      ['angebot', 'Monatspreis nach dem Aktionszeitraum', `<p>Auf der <a href="https://www.paramountplus.com/at/" rel="noopener" data-track="deal_outbound">österreichischen Paramount+-Seite</a> steht: 75 % weniger für zwei Monate bei ausgewählten Monatsabos, danach regulärer Preis. Ein Jahresabo oder ein bestehendes Konto sind damit nicht pauschal für den Vorteil bestätigt.</p>`],
      ['fristen', '29. oder 30. November: Warum stehen zwei Termine da?', `<p>Die <a href="https://www.gutscheine.at/paramount" rel="noopener">Gutscheinübersicht</a> listet den Vorteil bis <strong>29. November 2026</strong>. Paramount+ nennt auf der eigenen österreichischen Seite <strong>30. November 2026</strong>. Beide Fristen sind verstrichen.</p>`],
      ['quelle', 'Quellen und Prüfstand', `<p>Beide Angaben am <time datetime="2026-11-27">27. November 2026</time> verglichen. Kein Probeabschluss und keine Aussage zur Berechtigung einzelner Konten. Das Kinofoto ist ein Symbolbild; die Aktion betrifft Streaming.</p>`],
    ],
    faqs: [['Wie viel sparte man über ein ganzes Jahr?', 'Bei unverändertem Monatspreis entsprechen zwei Monate mit 75 % Rabatt zusammen 1,5 Monatsbeiträgen. Über zwölf Monate gerechnet wären das 12,5 %.']],
    related: [['Gutscheine und Rabatte', 'gutscheine-wien.html']],
  },
  {
    ids: ['meta-ig-18121024280323002'],
    slug: 'aida-pink-weeks-gutschein-wien', topic: 'kaffee',
    archiveSummary: 'AÏDA Pink Weeks: Drei Mindestbeträge, der ausgeschlossene Flughafen und die Rechnung hinter dem 20-€-Gutschein.',
    title: 'AÏDA Pink Weeks: Gutschein bis 20 € in Wien',
    meta: 'AÏDA Pink Weeks bis 30. November 2026: 5 € ab 20 €, 10 € ab 40 € oder 20 € ab 80 € Konsumation. Originalgutschein, Filialen und Bedingungen.',
    eyebrow: 'Gutschein bis 30. November 2026 · Wien und Niederösterreich',
    headline: 'AÏDA Pink Weeks: bis zu 20 € mit Gutschein sparen',
    intro: 'Die AÏDA Pink Weeks endeten am 30. November 2026. Der größte Gutschein setzte eine Rechnung von mindestens 80 € voraus.',
    published: '2026-11-27', publishedLabel: '27. November 2026', modified: '2026-12-20', modifiedLabel: '20. Dezember 2026',
    dealPage: true, expires: '2026-11-30T23:59:59+01:00',
    image: '/assets/blog/photos/cafe-breakfast.jpg', imageWidth: 1200, imageHeight: 630, imageAlt: 'Symbolfoto: Kaffee und Croissant im Café',
    sections: [
      ['rabatt', 'Die drei Mindestbeträge', `<ul><li><strong>5 € Rabatt</strong> ab 20 € Konsumation.</li><li><strong>10 € Rabatt</strong> ab 40 € Konsumation.</li><li><strong>20 € Rabatt</strong> ab 80 € Konsumation.</li></ul><p>Bei 40 € Konsumation zahlte man mit dem passenden 10-€-Gutschein rechnerisch 30 €. Bei 39 € ist die Schwelle für 10 € nicht erreicht. Es gilt höchstens ein Gutschein pro Rechnung.</p>`],
      ['einloesung', 'Wo die ausgedruckten Gutscheine galten', `<p>Der passende Gutschein aus dem <a href="https://aida.at/wp-content/uploads/Aida-Gutscheinaktion_29_10_26.pdf" rel="noopener" data-track="deal_outbound">Original-PDF von AÏDA</a> musste ausgedruckt, ausgeschnitten und <strong>vor der Bestellung</strong> vorgezeigt werden. Die Gutscheine galten laut PDF an AÏDA-Standorten in Wien und Niederösterreich, <strong>nicht am Flughafen Wien</strong>. Öffnungszeiten stehen in der <a href="https://aida.at/filialen/" rel="noopener">offiziellen Filialübersicht</a>. Andere Aktionen und die Stammkundenkarte sind nicht kombinierbar. Der Kauf von Geschenkgutscheinen zählt nicht.</p>`],
      ['quelle', 'Quellen und Prüfstand', `<p>Am <time datetime="2026-11-27">27. November 2026</time> alle drei Gutscheine im Original-PDF und die Standortliste geprüft. Keine Einlösung getestet. Das Foto ist ein Symbolbild.</p>`],
    ],
    faqs: [['Warum waren 20 € Rabatt nicht immer 25 %?', 'Bei genau 80 € entsprachen 20 € einem Viertel der Rechnung. Bei 100 € waren es mit demselben Gutschein nur noch 20 %.']],
    related: [['Wiener Kaffee-Angebote', 'gratis-kaffee-wien.html'], ['Restaurant-Gutscheine in Wien', 'restaurant-gutscheine-wien.html']],
  },
  {
    ids: ['meta-ig-17983655247129007'],
    slug: 'bombshell-beauty-eroeffnungsrabatt-wien', topic: 'shopping',
    archiveSummary: 'Bombshell Beauty in der Nußdorfer Straße: welche Leistungen zu 30 % und welche zu 50 % angekündigt waren.',
    title: 'Bombshell Beauty Wien: 30–50 % Eröffnungsrabatt',
    meta: 'Bombshell Beauty in 1090 Wien: 30–50 % Eröffnungsrabatt bis 30. November 2026. Welche Leistungen das Studio nennt und was du beim Termin prüfen solltest.',
    eyebrow: 'Eröffnungsaktion bis 30. November 2026 · 1090 Wien',
    headline: 'Bombshell Beauty: 30–50 % Eröffnungsrabatt in Wien',
    intro: 'Die Eröffnungspreise in der Nußdorfer Straße endeten am 30. November 2026. Die beiden Prozentsätze galten für unterschiedliche Behandlungen.',
    published: '2026-11-27', publishedLabel: '27. November 2026', modified: '2026-12-20', modifiedLabel: '20. Dezember 2026',
    dealPage: true, expires: '2026-11-30T23:59:59+01:00',
    image: '/assets/blog/photos/city.jpg', imageWidth: 1200, imageHeight: 630, imageAlt: 'Symbolfoto: Wiener Stadtansicht',
    sections: [
      ['preise', 'Für welche Leistungen galten 30 oder 50 Prozent?', `<p>Angekündigt waren <strong>50 %</strong> auf Laser-Haarentfernung, HIFU und angebotene Gesichtsbehandlungen sowie <strong>30 %</strong> auf Head Spa, Wimpern, Nageldesign und Permanent Make-up. In der <a href="https://bombshellbeauty.at/preise/" rel="noopener" data-track="deal_outbound">offiziellen Aktionspreisliste</a> nennt das Studio beispielsweise 19,50 € statt 39 € für eine Laser-Sitzung an der Oberlippe. Das ist ein Preisbeispiel pro Sitzung, kein Paketpreis.</p>`],
      ['termin', 'Buchungsdatum oder Behandlungstag?', `<p><strong>Nußdorfer Straße 3, 1090 Wien.</strong> Auf der <a href="https://bombshellbeauty.at/" rel="noopener">Studio-Website</a> stehen der Aktionszeitraum vom 2. bis 30. November und die Kontaktmöglichkeiten. Der Rabatt ist laut Ankündigung nicht mit anderen Aktionen kombinierbar. Ob eine Buchung bis 30. November genügte oder auch der Termin in den Zeitraum fallen musste, blieb offen.</p>`],
      ['quelle', 'Quellen und Prüfstand', `<p>Am <time datetime="2026-11-27">27. November 2026</time> Betreiberseite und Preisliste mit dem gespeicherten <a href="https://www.instagram.com/reel/DgGlT_CuELj/" rel="noopener">Beitrag des Studios</a> abgeglichen. Kein Termin gebucht. Das Stadtfoto zeigt nicht das Studio.</p>`],
    ],
    faqs: [['Was war bei einem gebuchten Termin entscheidend?', 'Für die Abrechnung zählt, welche Leistung und welcher Preis bei der Terminvereinbarung bestätigt wurden. Die alte Anzeige belegt keinen heutigen Tarif.']],
    related: [['Rabatte in Wien', 'rabatte-wien.html']],
  },
  {
  "ids": [
    "fc4g-13jty2q"
  ],
  "slug": "schinakl-pizza-rabatt-wien-alte-donau",
  "topic": "essen",
  "title": "Schinakl Wien: Pizza ab 1. Dezember 3,60 € günstiger",
  "meta": "Schinakl in 1220 Wien: Ab 1. Dezember 2026 jede Pizza 3,60 € günstiger, mindestens bis Jahresende. Preisbeispiele, Küchenzeiten und Planung an der Alten Donau.",
  "eyebrow": "Pizza-Aktion ab Dezember · 1220 Wien",
  "headline": "Schinakl Wien: ab 1. Dezember 3,60 € weniger pro Pizza",
  "intro": "Das Restaurant Zum Schinakl an der Alten Donau kündigt ab 1. Dezember 2026 einen festen Preisnachlass auf alle Pizzen an: 3,60 Euro je Pizza, mindestens bis Ende des Jahres. Hier findest du den Unterschied zum Prozentnachlass, nachvollziehbare Rechenbeispiele und die Zeiten für einen Besuch in der Donaustadt.",
  "published": "2026-11-25",
  "publishedLabel": "25. November 2026",
  "modified": "2026-11-25",
  "modifiedLabel": "25. November 2026",
  "dealPage": true,
  "expires": "",
  "image": "/assets/blog/photos/pizza.jpg",
  "imageWidth": 1200,
  "imageHeight": 630,
  "imageAlt": "Symbolfoto: Pizza mit Tomaten und Käse",
  "sections": [
    [
      "angebot",
      "3,60 Euro je Pizza sparen: was angekündigt ist",
      "<p>Im <a href=\"https://www.instagram.com/p/DgFPlPJoqt-/\" rel=\"noopener\" data-track=\"deal_outbound\">aktuellen Beitrag des Restaurantaccounts dasschinakl_restaurant</a> steht eine Reduktion um <strong>3,60 Euro auf jede einzelne Pizza ab 1. Dezember</strong>. Der Novemberbeitrag bezieht sich auf den kommenden Dezember 2026. Am Prüfdatum dieses Artikels, dem 25. November, hat die angekündigte Aktion also noch nicht begonnen.</p><p>Der Nachlass ist ein fester Geldbetrag. Aus einer Pizza um 15 Euro würden bei unverändertem Ausgangspreis rechnerisch 11,40 Euro. Ein Rabatt von 3,6 Prozent wäre dagegen nur 54 Cent. Die im Beitrag erwähnte Inflationszahl ist keine zweite Rabattstufe und kein zusätzlicher Nachlass.</p><p>Für zwei teilnehmende Pizzen ergibt die angekündigte Reduktion zusammen 7,20 Euro. Getränke, Vorspeisen, Desserts oder eine ganze Tischrechnung sind damit nicht pauschal rabattiert. Das Foto oben ist ein FreeFinder-Symbolbild und zeigt keine zugesicherte Schinakl-Pizza.</p>"
    ],
    [
      "preise",
      "Pizza-Preise: drei Rechenbeispiele zur Planung",
      "<p>Die am 25. November auf der <a href=\"https://www.schinakl.com/\" rel=\"noopener\">Restaurantwebsite</a> verlinkte <a href=\"https://www.schinakl.com/wp-content/uploads/2026/10/PIZZAKARTE-2026-NEU-OHNE-PAUSE-1.pdf\" rel=\"noopener\">offizielle Pizzakarte</a> enthält diese regulären Preise. Die rechte Spalte zieht jeweils die angekündigten 3,60 Euro ab.</p><div class=\"table-scroll\" role=\"region\" aria-label=\"Rechnerischer Pizza-Preisvergleich\" tabindex=\"0\"><table><thead><tr><th scope=\"col\">Pizza</th><th scope=\"col\">Heute veröffentlichter Kartenpreis</th><th scope=\"col\">Rechnerisch minus 3,60 €</th></tr></thead><tbody><tr><th scope=\"row\">Marinara</th><td>11,90 €</td><td>8,30 €</td></tr><tr><th scope=\"row\">Margherita</th><td>13,90 €</td><td>10,30 €</td></tr><tr><th scope=\"row\">Salami</th><td>17,00 €</td><td>13,40 €</td></tr></tbody></table></div><p><strong>Das sind berechnete Planungswerte, keine bestätigten künftigen Endpreise.</strong> Die Karte trägt keinen gesonderten Aktionspreisstand für Dezember. Lass dir bei der Bestellung den dann geltenden Preis und den Abzug bestätigen; Extras kommen gegebenenfalls dazu. Eine Pizza kostet durch diese Ankündigung nicht insgesamt 3,60 Euro.</p>"
    ],
    [
      "zeitraum",
      "Ab 1. Dezember, mindestens bis Ende 2026",
      "<p>Der Restaurantbeitrag sagt ausdrücklich <strong>mindestens bis Ende des Jahres</strong>. Damit ist der Zeitraum vom 1. bis einschließlich 31. Dezember 2026 angekündigt. Der 31. Dezember ist kein bestätigtes endgültiges Aktionsende. Eine Fortsetzung im Jänner ist ebenso wenig konkret zugesagt.</p><p>Für einen Besuch im Dezember bietet diese Ankündigung mehr Vorlauf als ein einzelner Aktionstag. Für spätere Termine solltest du zuerst eine neue Bestätigung des Restaurants suchen. Aus der Kampagnenlaufzeit folgen auch keine besonderen Öffnungszeiten am 8. Dezember, zu Weihnachten oder zu Silvester.</p>"
    ],
    [
      "besuch",
      "Adresse und Küchenzeiten an der Alten Donau",
      "<p>Das <a href=\"https://www.schinakl.com/\" rel=\"noopener\">Restaurant Zum Schinakl</a> liegt am <strong>Laberlweg 19, 1220 Wien</strong>. Die Website nennt regulär <strong>Montag bis Samstag 11:00–22:00 Uhr</strong> und <strong>Sonntag 11:00–20:00 Uhr</strong>. Speisen werden bis eine Stunde vor der Schließung zubereitet: regulär also bis 21:00 beziehungsweise 19:00 Uhr.</p><p>Der Betrieb weist darauf hin, dass er je nach Reservierungslage früher schließen kann, und bittet um rechtzeitige Reservierung. Gerade vor einer längeren Anfahrt oder einem Feiertagsbesuch solltest du daher Tisch, Küchenzeit und Pizza-Aktion über <a href=\"tel:+4312633656\">01 263 36 56</a> oder die offizielle Website bestätigen. Reguläre Öffnungszeiten sind keine Zusage für jeden einzelnen Feiertag.</p><ol><li>Termin ab dem 1. Dezember wählen und die aktuelle Händlerankündigung erneut öffnen.</li><li>Bei der Reservierung nach Aktion, Küchenzeit und dem gewünschten Bestellweg fragen.</li><li>Vor der Bestellung den konkreten Pizza-Endpreis sowie Extras klären.</li><li>Auf der Rechnung den festen Nachlass je berechtigter Pizza kontrollieren.</li></ol>"
    ],
    [
      "bedingungen",
      "Was vor der Bestellung noch zu klären ist",
      "<p>Die Ankündigung nennt alle Pizzen, aber keinen öffentlichen Gutscheincode und keine vollständige Liste weiterer Einlösebedingungen. Ob die Reduktion auch für Abholung oder Lieferung gilt und mit anderen Vorteilen kombinierbar ist, wird daraus nicht eindeutig ersichtlich. Plane den Restaurantbesuch daher anhand der bestätigten Auskunft; übertrage den Nachlass nicht ungeprüft in eine Liefer-App.</p><p>Ob Registrierung oder Mindestumsatz verlangt werden, geht aus dem Beitrag nicht hervor. Eine Kombination mit anderen Vorteilen ist nicht zugesagt. Wenn du einen dieser Punkte für deine Planung brauchst, frag vorab beim Betrieb nach. Weitere lokale Möglichkeiten findest du im <a href=\"guenstig-essen-wien.html#1220\">Wiener Food-Guide für den 22. Bezirk</a>.</p>"
    ],
    [
      "quelle",
      "Offizielle Quellen und Prüfstand",
      "<p>Geprüft am <time datetime=\"2026-11-25\">25. November 2026</time>: <a href=\"https://www.instagram.com/p/DgFPlPJoqt-/\" rel=\"noopener\">Originalankündigung des Restaurantaccounts</a>, <a href=\"https://www.schinakl.com/\" rel=\"noopener\">Restaurantwebsite mit Adresse und Öffnungszeiten</a> sowie die dort verlinkte <a href=\"https://www.schinakl.com/wp-content/uploads/2026/10/PIZZAKARTE-2026-NEU-OHNE-PAUSE-1.pdf\" rel=\"noopener\">Pizzakarte</a>. Der Beitrag wurde aktuell gelesen, die Karte mit der Ankündigung abgeglichen. Keine persönliche Einlösung oder Testbestellung durchgeführt.</p>"
    ]
  ],
  "faqs": [
    [
      "Kostet eine Pizza beim Schinakl nur 3,60 Euro?",
      "Nein. Angekündigt sind 3,60 Euro weniger je Pizza, kein Gesamtpreis von 3,60 Euro und kein Rabatt von 3,6 Prozent."
    ],
    [
      "Wann beginnt die Schinakl-Pizza-Aktion?",
      "Am 1. Dezember 2026. Der Händler kündigt sie mindestens bis Ende 2026 an; ein endgültiges Enddatum ist nicht bestätigt."
    ],
    [
      "Gilt die Reduktion auch für Lieferung oder Abholung?",
      "Das ist in der Ankündigung nicht eindeutig geregelt. Den gewünschten Bestellweg und den Endpreis vorab beim Restaurant bestätigen lassen."
    ],
    [
      "Wo liegt das Restaurant und wann schließt die Küche?",
      "Laberlweg 19, 1220 Wien. Regulär endet die Küche eine Stunde vor Lokalschluss, also Montag bis Samstag um 21 Uhr und Sonntag um 19 Uhr. Frühere Schließung ist laut Betrieb möglich."
    ]
  ],
  "related": [
    [
      "Günstig essen in Wien nach Bezirk",
      "guenstig-essen-wien.html"
    ],
    [
      "Restaurant-Gutscheine in Wien",
      "restaurant-gutscheine-wien.html"
    ],
    [
      "Angebote in Wien heute",
      "/angebote-wien-heute.html"
    ]
  ]
},
  {
    ids: ['meta-ig-18657113116042005'], slug: 'burgermanufaktur-3-hamburger-wien-hernals', topic: 'essen',
    title: 'Burgermanufaktur Wien: 3 Hamburger um 17,34 €',
    meta: 'Burgermanufaktur in 1170 Wien: drei Hamburger um 17,34 € bei Online-Zahlung. Abholung, Liefergebühr, Preisvergleich und Adresse in Hernals.',
    eyebrow: 'Burger-Angebot · 1170 Wien',
    headline: 'Burgermanufaktur Wien: drei Hamburger um 17,34 €',
    intro: 'Die Burgermanufaktur in Hernals bietet drei Hamburger als gemeinsames Aktionsprodukt um 17,34 Euro an. Das ergibt 5,78 Euro je Burger vor Lieferkosten und Extras. Hier erfährst du, welche Zahlungsart zum Shoppreis gehört, was die Lieferung kostet und wie du die Bestellung zur Abholung planst.',
    published: '2026-11-24', publishedLabel: '24. November 2026', modified: '2026-11-24', modifiedLabel: '24. November 2026',
    dealPage: true, expires: '',
    image: '/assets/blog/photos/burger.jpg', imageWidth: 1200, imageHeight: 630,
    imageAlt: 'Symbolfoto: Burger mit Pommes',
    sections: [
      ['angebot', 'Was steckt im Angebot mit drei Hamburgern?', `<p>Im <a href="https://www.burgermanufaktur.at/" rel="noopener" data-track="deal_outbound">offiziellen Shop der Burgermanufaktur</a> steht in der Rubrik Sparmenü das Aktionsprodukt <strong>„Kauf 3, zahl 2! Hamburger“ um 17,34 Euro</strong>. Auch der <a href="https://www.instagram.com/reel/DgFPuNaRrFg/" rel="noopener">verlinkte Händleraccount auf Instagram</a> kündigt genau dieses Dreierangebot für Abholung oder Lieferung an.</p><p>Wähle im Shop dieses gemeinsame Produkt. Die Ankündigung bestätigt keine freie Mischung aus Cheeseburgern, Chickenburgern oder veganen Varianten. Welche Hamburgergröße zum Paket gehört und welche Änderungen möglich sind, solltest du bei Bedarf vor der Bestellung erfragen. Pommes und Getränke sind in der Beschreibung dieses Angebots nicht als enthalten genannt. Andere Menüs auf derselben Seite haben eigene Bestandteile und Preise.</p><p>Für drei Personen, die jeweils einen Hamburger möchten, lässt sich der reine Speisenpreis gleichmäßig aufteilen. Ob die Menge für euch reicht, hängt von eurem Bedarf ab. Das verwendete Foto ist ein Symbolbild aus dem FreeFinder-Bestand und belegt keine Beilagen.</p>`],
      ['preisvergleich', '5,78 Euro pro Burger: so vergleichst du den Preis', `<ul><li><strong>Ein Dreierpaket:</strong> 17,34 € für die drei angebotenen Hamburger.</li><li><strong>Rechnerisch je Hamburger:</strong> 17,34 € ÷ 3 = 5,78 €.</li><li><strong>Mit 1,99 € Liefergebühr:</strong> 19,33 € insgesamt, sofern diese Gebühr für deine Adresse anfällt und keine Extras dazukommen.</li></ul><p>Der Shop zeigt neben dem Paketpreis einen durchgestrichenen Vergleichspreis von <strong>28,15 Euro</strong>. Die Differenz beträgt 10,81 Euro, rechnerisch rund 38,4 Prozent dieses Vergleichspreises. Der Händler rundet seine Werbung auf 38 Prozent. Das ist kein pauschaler Rabatt auf jede Bestellung.</p><p>Für einen fairen Einzelvergleich ist die genaue Variante entscheidend: Auf derselben Karte stehen ein Classic Hamburger um 6,94 Euro und ein Hamburger XL um 8,57 Euro. Der Dreierartikel benennt seine Größe nicht eindeutig. Deshalb lässt sich sein durchgestrichener Preis nicht einfach als Summe von drei aktuell angebotenen Einzelburgern bestätigen. Vergleiche vor allem den endgültigen Paketpreis und die tatsächlich enthaltenen Burger, statt aus dem Werbespruch einen zusätzlichen Abzug zu berechnen.</p><p>Wenn du allein nur einen Burger brauchst, ist der Gesamtbetrag für einen Einzelburger niedriger als für das Dreierpaket. Ein günstigerer Stückpreis lohnt sich vor allem, wenn ihr die zusätzliche Menge ohnehin bestellen möchtet.</p>`],
      ['zahlung', 'Online-Zahlung gehört zum angegebenen Shoppreis', `<p>Die <a href="https://www.burgermanufaktur.at/terms" rel="noopener">offiziellen Bestellbedingungen</a> erklären, dass die Preise im Online-Shop bei <strong>Online-Zahlung</strong> gelten. Bei Zahlung bei Lieferung oder Abholung verweist der Betrieb auf die Preise seiner gedruckten Speisekarte und einen im Checkout angezeigten Barzahlungsrabatt. Der Betrag für diese Zahlungsart ist hier nicht gesondert bestätigt. Kontrolliere deshalb nach der Auswahl der Zahlungsart den Gesamtpreis.</p><p>Laut Bedingungen kannst du auch <strong>als Gast ohne Kundenkonto</strong> bestellen. Pro Bestellung ist ein Gutschein einlösbar; Gutscheine und Aktionen sind nicht kombinierbar. Rechne beim Dreierangebot daher nicht mit einem zusätzlichen Gutscheincode. Alle angegebenen Shoppreise sind laut Anbieter inklusive Umsatzsteuer.</p>`],
      ['lieferung', 'Abholung in Hernals oder Lieferung in fünf Bezirke', `<p>Die Abholadresse ist <strong>Hernalser Hauptstraße 149, 1170 Wien</strong>. Der Betrieb nennt <strong>Montag bis Sonntag 11:30–22:30 Uhr</strong> als Öffnungszeiten. Für die Abholung brauchst du laut Bedingungen deine Bestellnummer. Die Abholung selbst kostet keine zusätzliche Gebühr.</p><p>Das veröffentlichte Liefergebiet umfasst die Postleitzahlen <strong>1080, 1160, 1170, 1180 und 1190</strong>. Als reguläre Liefergebühr stehen 1,99 Euro in den Bedingungen. Im Nahbereich bis ungefähr 1,5 Kilometer ist ab 12 Euro Bestellwert nach Gutschein eine kostenlose Lieferung vorgesehen. Ob deine konkrete Adresse darunter fällt, zeigt erst der Checkout; die Postleitzahl allein bestätigt keine Gratislieferung.</p><p>Plane bei einem gemeinsamen Essen mit etwas Spielraum und orientiere dich an der Zeit deiner konkreten Bestellung. Wenn du außerhalb der genannten Bezirke wohnst, bleibt laut Anbieter die Abholung möglich. Weitere lokale Alternativen findest du im <a href="guenstig-essen-wien.html#1170">Bezirksguide für günstiges Essen in Hernals</a>.</p>`],
      ['bestellen', 'Vor dem Absenden: vier kurze Bestellschritte', `<ol><li>Im offiziellen Shop das Dreierangebot öffnen und Menge sowie mögliche Änderungen kontrollieren. Für Allergene oder unklare Bestandteile den Betrieb unter <a href="tel:+4367764804049">0677 64804049</a> fragen.</li><li>Abholung oder Lieferung wählen. Bei Lieferung die vollständige Adresse eingeben und die dafür angezeigte Gebühr prüfen.</li><li>Zahlungsart auswählen und nachsehen, ob das Dreierpaket weiterhin mit 17,34 Euro ausgewiesen ist. Getränke, Beilagen und Extras getrennt mitrechnen.</li><li>Gesamtbetrag und voraussichtliche Zeit lesen, bevor du die Bestellung verbindlich abschickst. Für die Abholung die Bestellnummer bereithalten.</li></ol><p>Es wurde keine Bestellung oder persönliche Einlösung durchgeführt. Die aktuelle Verfügbarkeit und der tatsächliche Gesamtbetrag werden vor dem Absenden beim Anbieter angezeigt.</p>`],
      ['quelle', 'Prüfstand und Laufzeit des Burger-Angebots', `<p>Shop, Händlerankündigung und Bestellbedingungen wurden am <time datetime="2026-11-24">24. November 2026</time> gelesen. Für dieses Dreierangebot ist <strong>kein festes Kalenderende</strong> veröffentlicht. Eine Verfügbarkeit für mindestens sieben weitere Tage ist damit nicht bestätigt. Prüfe das Produkt vor einer späteren Bestellung erneut.</p><p>Mehr Hinweise zum Vergleichen von Mengenaktionen findest du im <a href="eins-plus-eins-wien.html">Guide zu 1+1-Angeboten in Wien</a>. Andere aktuelle Restaurantaktionen stehen im <a href="index.html">FreeFinder-Blog</a>.</p>`],
    ],
    faqs: [
      ['Was kosten drei Hamburger bei der Burgermanufaktur in Wien?', 'Das gemeinsame Aktionsprodukt kostet laut Prüfung vom 24. November 2026 im Online-Shop 17,34 Euro bei Online-Zahlung. Das sind rechnerisch 5,78 Euro je Hamburger vor Lieferung und Extras.'],
      ['Sind beim Dreierangebot Pommes und Getränke dabei?', 'Die Produktbeschreibung bestätigt drei Hamburger. Pommes und Getränke sind dort nicht als enthalten genannt. Auch eine freie Mischung anderer Burgervarianten ist nicht bestätigt.'],
      ['Wohin liefert die Burgermanufaktur?', 'Laut Bestellbedingungen in die Wiener Postleitzahlen 1080, 1160, 1170, 1180 und 1190. Regulär fallen 1,99 Euro Liefergebühr an; eine mögliche kostenlose Lieferung im Nahbereich zeigt der Checkout.'],
      ['Wie lange gilt das Burgermanufaktur-Angebot?', 'Am 24. November 2026 war kein festes Kalenderende veröffentlicht. Prüfe das Dreierprodukt und den Gesamtpreis vor einer späteren Bestellung erneut im offiziellen Shop.'],
    ],
    related: [['Günstig essen in Hernals', 'guenstig-essen-wien.html#1170'], ['Mengenaktionen vergleichen', 'eins-plus-eins-wien.html'], ['Restaurant-Gutscheine in Wien', 'restaurant-gutscheine-wien.html']],
  },

  {
    ids: ['merchant-web-ffa1ce705e966323ca5d'], slug: 'vienna-sweets-3plus1-wien-neuer-markt', topic: 'essen',
    title: 'Vienna Sweets Wien: 3+1 Süßwaren am Neuer Markt',
    meta: 'Vienna Sweets & Gifts: 3+1 auf ausgewählte Süßwaren am Neuer Markt 8a, 1010 Wien. Dazu tägliche Kostproben, Öffnungszeiten und Preisvergleich.',
    eyebrow: 'Süße Mitbringsel · 1010 Wien',
    headline: 'Vienna Sweets Wien: 3+1 am Neuer Markt',
    intro: 'Vier ausgewählte Süßwaren mitnehmen, drei bezahlen: Vienna Sweets & Gifts bewirbt eine 3+1-Aktion am Neuer Markt. Hier erfährst du, was vor dem Kauf zu klären ist, wie du den Stückpreis vergleichst und wann das Geschäft in der Inneren Stadt geöffnet ist.',
    published: '2026-11-23', publishedLabel: '23. November 2026', modified: '2026-11-23', modifiedLabel: '23. November 2026',
    dealPage: true, expires: '',
    image: '/assets/blog/photos/gift.jpg', imageWidth: 1200, imageHeight: 630,
    imageAlt: 'Symbolfoto: Geschenkbox mit Schleife',
    sections: [
      ['aktion', 'Welche Süßwaren gehören zur 3+1-Aktion?', `<p>Auf der <a href="https://viennasweets.com/de/offers" rel="noopener" data-track="deal_outbound">offiziellen Angebotsseite von Vienna Sweets &amp; Gifts</a> stehen <strong>3+1 gratis auf ausgewählte Produkte</strong> und der Hinweis <strong>nur solange der Vorrat reicht</strong>. Genannt werden handgemachte Mozartkugeln, Trüffel, karamellisierte Mandeln, fruchtige Gelees und Salzkaramell. Welche konkreten Sorten und Verkaufseinheiten gerade dazugehören, klärst du im Geschäft.</p><p>Für mehrere kleine Mitbringsel kann die Aktion passen: Lege zuerst fest, für wie viele Personen du etwas brauchst. Lass dir dann die teilnehmende Auswahl zeigen und rechne erst danach mit der vierten Gratis-Einheit. Die allgemeine Produktübersicht des Geschäfts ist keine vollständige Liste der Aktionsware.</p>`],
      ['rechnen', 'Wann entspricht 3+1 einer Ersparnis von 25 Prozent?', `<p><strong>Bei vier gleich teuren, teilnehmenden Einheiten</strong> zahlst du rechnerisch drei Viertel ihres regulären Gesamtpreises. Der Stückpreis sinkt dadurch um 25 Prozent. Das ist eine Rechenhilfe für genau diesen Fall, kein pauschaler Rabatt auf deinen Einkauf.</p><p>Bei unterschiedlichen Preisen solltest du vor dem Kauf fragen, welche Einheit kostenlos wird. Auch ob Sorten gemischt werden dürfen und ob die Aktion für lose Stücke, Beutel oder andere Packungen gilt, ist auf der Angebotsseite nicht vollständig erklärt. Vergleiche gleiche Mengen: Vier kleine Packungen können trotz Gratiszugabe einen anderen Preis pro 100 Gramm haben als eine große Packung.</p><p>Wenn du nur ein kleines Geschenk brauchst, vergleiche außerdem den Gesamtbetrag für deine tatsächlich benötigte Menge. Eine zusätzliche Gratis-Einheit macht einen größeren Einkauf nicht automatisch günstiger als den ursprünglich geplanten Einzelkauf.</p>`],
      ['beutelpreis', 'Separates Mozartkugel-Angebot: sechs Beutel um 17,50 Euro', `<p>Die Angebotsseite nennt außerdem <strong>Austria Mozartkugeln um 2,99 Euro pro Beutel oder sechs Beutel um 17,50 Euro</strong>. Dieses Angebot ist separat ausgewiesen. Eine Kombination mit der 3+1-Aktion ist nicht bestätigt.</p><ul><li>Sechs einzelne Beutel zum angegebenen Einzelpreis: <strong>6 × 2,99 € = 17,94 €</strong>.</li><li>Beworbener Preis für sechs Beutel: <strong>17,50 €</strong>.</li><li>Rechnerischer Unterschied: <strong>0,44 € insgesamt</strong>; rund 2,92 € je Beutel im Sechserangebot.</li></ul><p>Für deinen Vergleich zählt auch das Beutelgewicht. Die Angebotsseite nennt dafür keine Grammzahl. Lass dir Inhalt und Gesamtpreis zeigen, statt die Sechserpackung mit einer anderen Mozartkugel-Variante gleichzusetzen. Es ist keine zusätzliche kostenlose siebte Packung zugesagt.</p>`],
      ['besuch', 'Adresse, Öffnungszeiten und kostenlose Kostproben', `<p>Das Geschäft liegt am <strong>Neuer Markt 8a, 1010 Wien</strong>, direkt gegenüber der Kaisergruft. Laut <a href="https://viennasweets.com/de/contact" rel="noopener">offizieller Kontaktseite</a> ist es <strong>täglich von 10:30 bis 21:00 Uhr</strong> geöffnet, ausdrücklich auch an Sonn- und Feiertagen. Prüfe die Seite erneut, wenn du einen Besuch eigens für die Aktion planst.</p><p>Auf der Angebotsseite werden zudem tägliche kostenlose Kostproben angekündigt. Frag bei deinem Besuch nach der aktuellen Verkostung und bei Unverträglichkeiten nach Zutaten und Allergenen. Eine bestimmte Probengröße, Sorte oder unbegrenzte Ausgabe ist nicht zugesagt. Die Kostprobe und der Kauf von vier Aktionsprodukten sind getrennte Punkte; für die Probe wird öffentlich kein Kaufzwang genannt.</p><p>Weitere Hinweise zum Prüfen von Verkostungen findest du im <a href="produktproben-wien.html">Guide für kostenlose Produktproben in Wien</a>. Für ein anschließendes Essen hilft der <a href="guenstig-essen-wien.html#1010">Bezirksguide für die Innere Stadt</a>.</p>`],
      ['einkauf', 'Drei Fragen vor dem Bezahlen', `<ol><li><strong>Was zählt als Einheit?</strong> Zeige die gewünschten Sorten und lass bestätigen, welche vier Artikel zur Aktion gehören.</li><li><strong>Was wird gratis?</strong> Kläre bei gemischten Preisen den Abzug und den Gesamtbetrag. Frag bei mehreren Vierergruppen nach, ob der Vorteil mehrfach gilt.</li><li><strong>Was gehört noch dazu?</strong> Lass dir bei Geschenkverpackung oder weiteren Extras mögliche Zusatzkosten nennen und kontrolliere den Bon.</li></ol><p>So kannst du verschiedene Geschenke zusammenstellen, ohne aus dem Werbespruch eine nicht bestätigte Misch- oder Kombinationsregel abzuleiten. Es wurde keine Bestellung oder persönliche Einlösung durchgeführt.</p>`],
      ['quelle', 'Wie lange gilt das Angebot?', `<p>Die offiziellen Angebots- und Kontaktseiten wurden am <time datetime="2026-11-23">23. November 2026</time> gelesen. Für 3+1 ist <strong>kein festes Kalenderende</strong> veröffentlicht; genannt ist der Vorratsvorbehalt. Bestätige bei einem späteren Besuch die Fortführung und die aktuelle Auswahl.</p><p>Das verwendete Geschenk-Symbolfoto stammt aus dem bestehenden FreeFinder-Bildbestand. Es zeigt weder Händlerware noch eine zugesagte Verpackung. Mehr lokale Aktionen stehen im <a href="index.html">FreeFinder-Blog</a>.</p>`],
    ],
    faqs: [
      ['Wo gibt es die Vienna-Sweets-3+1-Aktion in Wien?', 'Bei Vienna Sweets & Gifts am Neuer Markt 8a, 1010 Wien, gegenüber der Kaisergruft. Laut offizieller Kontaktseite ist täglich von 10:30 bis 21:00 Uhr geöffnet, auch an Sonn- und Feiertagen.'],
      ['Sind bei Vienna Sweets alle Produkte in der 3+1-Aktion?', 'Nein. Die Aktion gilt nur für ausgewählte Produkte und solange der Vorrat reicht. Konkrete Sorten, Packungen und die Regel bei unterschiedlichen Preisen vor dem Kauf bestätigen.'],
      ['Sind 3+1 automatisch 25 Prozent Rabatt?', 'Bei vier gleich teuren, teilnehmenden Einheiten entspricht eine kostenlose Einheit rechnerisch 25 Prozent Ersparnis. Für gemischte Preise und andere Waren ist kein pauschaler Rabatt bestätigt.'],
      ['Bis wann läuft die Vienna-Sweets-Aktion?', 'Am 23. November 2026 war kein festes Kalenderende veröffentlicht. Es gilt der Vorratsvorbehalt; für einen späteren Besuch die Fortführung beim Geschäft bestätigen.'],
    ],
    related: [['Günstig essen in der Inneren Stadt', 'guenstig-essen-wien.html#1010'], ['Produktproben in Wien', 'produktproben-wien.html'], ['Gutscheine in Wien prüfen', 'gutscheine-wien.html']],
  },
  {
    ids: ['g2-13q9t1x'], slug: 'xxxlutz-schnitzel-happy-hour-wien', topic: 'essen',
    title: 'XXXLutz Wien: Schnitzel-Aktion und Küchenzeiten',
    meta: 'Die 2-für-8-€-Aktion endete am 8. Dezember 2026. Hier findest du die Küchenzeiten von vier Wiener XXXLutz-Restaurants und den Weg zu neuen Gutscheinen.',
    eyebrow: 'Restaurantaktion · 17. November bis 8. Dezember 2026',
    headline: 'XXXLutz Wien: Ist die Schnitzel-Happy-Hour noch gültig?',
    intro: 'Nein, die Aktion mit zwei Schweinsschnitzeln um 8 € endete am 8. Dezember 2026. Für diesen Preis ab 16 Uhr ist keine Verlängerung bestätigt. Hier findest du die regulären Küchenzeiten und die Gutscheinseiten von XXXLutz.',
    published: '2026-11-22', publishedLabel: '22. November 2026', modified: '2026-12-20', modifiedLabel: '20. Dezember 2026',
    dealPage: true, refreshCard: true, cardLinkLabel: 'Archiv und Küchenzeiten ansehen', expires: '2026-12-08T23:59:59+01:00',
    image: '/assets/blog/photos/schnitzel.jpg', imageWidth: 1200, imageHeight: 630,
    imageAlt: 'Symbolfoto: Paniertes Schnitzel mit Zitrone',
    sections: [
      ['preise', 'Was kosteten die Schnitzel im alten Prospekt?', `<p>Der <a href="https://catalog.xxxlutz.at/frontend/catalogs/1420952/1/pdf/complete.pdf" rel="noopener">Restaurantprospekt vom 17. November bis 8. Dezember 2026</a> nannte ab 16 Uhr <strong>Abholpreise</strong>. Sie sind abgelaufen und gelten nicht als Preisauskunft für einen Restaurantbesuch.</p><div class="table-scroll" role="region" aria-labelledby="preise" tabindex="0"><table><thead><tr><th scope="col">Frühere Aktion</th><th scope="col">Eine Portion</th><th scope="col">Zwei Portionen</th></tr></thead><tbody><tr><th scope="row">Schweinsschnitzel</th><td>4 €</td><td>8 €</td></tr><tr><th scope="row">Grillteller</th><td>6 €</td><td>12 €</td></tr></tbody></table></div><p>Das Schnitzel im damaligen Angebot war vom Schwein. Das Wiener Kalbsschnitzel auf der Winterkarte ist ein anderes Gericht. Ein Foto des alten Flugblatts reicht für eine Bestellung zum Aktionspreis nicht aus.</p>`],
      ['zeiten', 'Bis wann gibt es in Wien warme Küche?', `<p>Bei den vier unten genannten Standorten endet die warme Küche laut <a href="https://www.xxxlutz.at/c/restaurant" rel="noopener">XXXLutz-Restaurant-FAQ</a> eine halbe Stunde vor Schluss. Für einen Besuch nach der Arbeit macht das einen Unterschied: Um 18:40 Uhr ist das Restaurant unter der Woche regulär noch offen, die warme Küche aber schon geschlossen.</p><div class="table-scroll" role="region" aria-labelledby="zeiten" tabindex="0"><table><thead><tr><th scope="col">Tag</th><th scope="col">Restaurant</th><th scope="col">Küchenschluss</th></tr></thead><tbody><tr><th scope="row">Mo–Fr</th><td>9:30–19 Uhr</td><td>18:30 Uhr</td></tr><tr><th scope="row">Samstag</th><td>9–18 Uhr</td><td>17:30 Uhr</td></tr><tr><th scope="row">Sonntag</th><td colspan="2">geschlossen</td></tr></tbody></table></div><p>Das sind reguläre Zeiten, keine Zusage für Weihnachten oder Silvester. Öffne vor der Fahrt die Standortseite, insbesondere am 24. und 31. Dezember.</p>`],
      ['restaurants', 'Vier XXXLutz-Restaurants in Wien für deinen Standortcheck', `<p>Die Links führen direkt zur jeweiligen Restaurantseite mit Öffnungszeiten und Routenplaner.</p><ul><li><a href="https://www.xxxlutz.at/restaurant/xxxlutz-wien-3/08" rel="noopener"><strong>1030 Landstraße:</strong> Kelsenstraße 9</a>.</li><li><a href="https://www.xxxlutz.at/restaurant/xxxlutz-wien-15/11" rel="noopener"><strong>1150 Rudolfsheim-Fünfhaus:</strong> Hütteldorfer Straße 23</a>.</li><li><a href="https://www.xxxlutz.at/restaurant/xxxlutz-wien-21/09" rel="noopener"><strong>1210 Floridsdorf:</strong> Brünnerstraße 57a</a>.</li><li><a href="https://www.xxxlutz.at/restaurant/xxxlutz-wien-22/WD" rel="noopener"><strong>1220 Donaustadt:</strong> Wagramer Straße 248</a>.</li></ul><p>Das Restaurant auf der Mariahilfer Straße hat einen eigenen Auftritt und eine eigene Karte. Die Tabelle oben bezieht sich nicht auf diesen Standort. Weitere Essensideen in deinem Bezirk findest du im <a href="guenstig-essen-wien.html">Wiener Guide für günstiges Essen</a>.</p>`],
      ['besuch', 'Wo gibt es neue XXXLutz-Restaurantgutscheine?', `<p><strong>Ohne Kundenkarte:</strong> Auf der <a href="https://www.xxxlutz.at/c/unsere-prospekte" rel="noopener">Prospektseite</a> die Rubrik „Restaurant“ wählen. Entscheidend ist die Laufzeit auf dem Gutschein für das Gericht, nicht das Datum eines Möbelprospekts.</p><p><strong>Mit Preisepass:</strong> Die <a href="https://www.xxxlutz.at/c/restaurant" rel="noopener">Restaurantseite</a> verweist auf monatliche Gutscheine. Prüfe in „Meine Gutscheine“, welche Filiale und welches Gericht dein Coupon nennt. Der <a href="geburtstag-gratis-wien.html#xxxlutz">Geburtstagsgutschein</a> ist ein eigener Vorteil.</p>`],
      ['quelle', 'Quellen und Stand', `<p>Am <time datetime="2026-12-20">20. Dezember 2026</time> haben wir die vier verlinkten Standortseiten, die Restaurant-FAQ und die Prospektübersicht geprüft. Die historischen Preise stammen aus dem damaligen Aktionsblatt. Eine neue 2-für-8-€-Aktion haben wir nicht bestätigt.</p><p>Für ein Essen zu zweit in Wien: <a href="eins-plus-eins-wien.html">1+1-Angebote mit Bedingungen</a> oder <a href="restaurant-gutscheine-wien.html">Restaurantgutscheine im Vergleich</a>.</p>`],
    ],
    faqs: [
      ['Gibt es noch zwei Schnitzel um 8 € bei XXXLutz in Wien?', 'Der dafür veröffentlichte Aktionszeitraum endete am 8. Dezember 2026. Der alte Abholpreis ist nicht als aktueller Preis bestätigt.'],
      ['Ist die warme Küche so lange offen wie das Restaurant?', 'Nein, die warme Küche schließt 30 Minuten früher. Bei regulären Öffnungszeiten ist das montags bis freitags um 18:30 Uhr und samstags um 17:30 Uhr.'],
      ['Sind die Wiener Restaurants sonntags geöffnet?', 'Die vier hier aufgeführten Standorte in 1030, 1150, 1210 und 1220 Wien sind sonntags regulär geschlossen.'],
      ['Ist die Happy Hour dasselbe wie ein Preisepass-Gutschein?', 'Nein, das damalige Prospektangebot und die persönlichen Preisepass-Gutscheine haben getrennte Bedingungen.'],
    ],
    related: [['Günstig essen in Wien nach Bezirk', 'guenstig-essen-wien.html'], ['Restaurant-Gutscheine in Wien', 'restaurant-gutscheine-wien.html'], ['Aktuelle Angebote in Wien', '/angebote-wien-heute.html']],
  },
  {
    ids: ['meta-ig-18101671448672416'],
    slug: 'napoleon-kinder-happy-hour-wien', topic: 'essen',
    title: 'Napoleon Wien: 50 % auf Kindergerichte in Kagran',
    meta: 'Kinder-Happy-Hour im Gasthaus Napoleon in 1220 Wien: 50 % auf Kindergerichte bis 12 Jahre, Mo–Fr 15:30–17:30 Uhr laut Aktionsseite. Preise und Anfahrt.',
    eyebrow: 'Familienessen in Kagran · 1220 Wien',
    headline: 'Napoleon Wien: Kindergerichte zum halben Preis',
    intro: 'Im Gasthaus Napoleon in der Donaustadt gibt es laut Aktionsseite montags bis freitags von 15:30 bis 17:30 Uhr Kindergerichte zum halben Preis. So planst du das Essen ab der U1-Station Kagraner Platz und rechnest den Rabatt für eure Bestellung aus.',
    published: '2026-11-14', publishedLabel: '14. November 2026',
    modified: '2026-11-14', modifiedLabel: '14. November 2026',
    dealPage: true,
    image: '/assets/blog/photos/family-lunch.jpg', imageWidth: 1200, imageHeight: 630,
    imageAlt: 'Symbolfoto: Gemeinsames Familienessen mit drei Tellern',
    sections: [
      ['zeiten', 'Wann gilt die Kinder-Happy-Hour?', `<p>Die <a href="https://www.napoleon.wien/2026/11/05/napoleon-kinder-happy-hour-50-auf-kindergerichte/" rel="noopener" data-track="deal_outbound">offizielle Aktionsseite des Gasthauses Napoleon</a> nennt <strong>50 % auf Kindergerichte für Kinder bis 12 Jahre</strong>, montags bis freitags von 15:30 bis 17:30 Uhr. Der Rabatt richtet sich nach dem Kindergericht. Rechne Speisen von der regulären Karte und Getränke zum jeweiligen Kartenpreis ein.</p><div class="article-note"><strong>Für die Planung gilt das gemeinsame Zeitfenster</strong>Die Aktionsseite und die Startseite nennen 17:30 Uhr, die verlinkte Kinderkarte 18:00 Uhr. Frag beim Gasthaus nach, wenn ihr erst ab 17:30 Uhr bestellen möchtet oder an einem Feiertag kommt. Das Gasthaus veröffentlicht kein festes Kalenderende.</div>`],
      ['preise', 'Was kosten Schnitzerl, Eiernockerl und Backhendl-Salat?', `<p>Mit den Preisen aus der am 14. November 2026 geprüften <a href="https://www.napoleon.wien/karte/kinder-karte/" rel="noopener">offiziellen Kinderkarte</a> ergibt sich für ausgewählte Hauptspeisen folgende Rechnung, wenn der Rabatt angewendet wird:</p><ul><li>Mini-Schnitzerl mit Pommes und Ketchup: 8,90 € → <strong>4,45 €</strong>.</li><li>Hausgemachte Eiernockerl: 5,50 € → <strong>2,75 €</strong>.</li><li>Backhendl-Salat: 6,50 € → <strong>3,25 €</strong>.</li></ul><p>Ein Mini-Schnitzerl und eine Portion Eiernockerl kosten für zwei berechtigte Kinder rechnerisch <strong>7,20 € statt 14,40 €</strong>. Dazu kommen die übrigen Bestellungen der Familie. Bestätige vor dem Bestellen die aktuellen Kartenpreise und frag bei Extras oder Änderungen am Gericht nach.</p>`],
      ['besuch', 'Reservierung, Spielecke und Anfahrt zum Kagraner Platz', `<p>Das Gasthaus liegt am <strong>Kagraner Platz 33, 1220 Wien</strong>. Für die Anreise fährst du mit der <a href="https://museum.wienerlinien.at/de/web/guest/barrierefreiheit/stationen-mit-mittelbahnsteig" rel="noopener">U1 bis Kagraner Platz</a>. Die <a href="https://www.napoleon.wien/kontakt/" rel="noopener">Anfahrtsseite des Gasthauses</a> nennt die weiteren Verbindungen.</p><ol><li>Plane den Besuch so, dass ihr innerhalb des veröffentlichten Zeitfensters bestellen könnt. Wenn es zeitlich knapp wird, ruf unter <a href="tel:+43124100420">01 241 00 420</a> an.</li><li>Das Gasthaus empfiehlt laut <a href="https://www.napoleon.wien/faq/" rel="noopener">Restaurant-FAQ</a> eine Tischreservierung besonders ab vier Personen. Frag bei der Reservierung bei Bedarf nach einem Hochstuhl oder nach einem passenden Zugang für den Kinderwagen. Der Eingang hat laut FAQ Stufen.</li><li>Nenne die Kinder-Happy-Hour vor dem Bestellen und sieh auf der Rechnung nach, ob die Kindergerichte zum halben Preis erfasst wurden.</li></ol><p>Drinnen nennt Napoleon eine Spielecke, draußen einen Spielplatz im Gastgarten. Für nasses Wetter lässt sich der Besuch mit der Spielecke planen. Frag vor Ort, welcher Bereich gerade zugänglich ist.</p>`],
      ['quelle', 'Quelle und Gültigkeit', `<p>FreeFinder hat die <a href="https://www.napoleon.wien/" rel="noopener" data-track="deal_outbound">Website des Gasthauses Napoleon</a>, die Aktionsseite und die verlinkte Kinderkarte am <time datetime="2026-11-14">14. November 2026</time> geprüft. Die Kinder-Happy-Hour ist als wiederkehrende Aktion ohne veröffentlichtes Enddatum angekündigt. Die Aktionsseite beschreibt den Restaurantbesuch. Die Anwendbarkeit bei Mitnahme oder Lieferung bitte beim Gasthaus erfragen.</p>`],
    ],
    faqs: [
      ['Wie lange dauert die Kinder-Happy-Hour im Gasthaus Napoleon?', 'Montags bis freitags von 15:30 bis 17:30 Uhr laut Aktionsseite. Auf der Kinderkarte steht 18:00 Uhr. Für Bestellungen ab 17:30 Uhr frag direkt beim Gasthaus nach. Ein festes Kalenderende ist nicht veröffentlicht.'],
      ['Für welches Alter gilt der Rabatt?', 'Napoleon gibt die Altersgrenze mit „bis 12 Jahre“ an. Frag beim Gasthaus nach, falls euer Kind zwölf ist und ihr die genaue Altersgrenze vor dem Besuch klären möchtet.'],
      ['Wo ist das Gasthaus Napoleon in Wien?', 'Am Kagraner Platz 33 in 1220 Wien. Die U1 hält an der Station Kagraner Platz.'],
      ['Muss ich für die Kinder-Happy-Hour reservieren?', 'Die Aktionsseite nennt keine Reservierungspflicht. Laut Restaurant-FAQ sind spontane Besuche möglich. Besonders ab vier Personen empfiehlt das Gasthaus eine Tischreservierung unter 01 241 00 420.'],
    ],
    related: [['Günstig essen in Wien nach Bezirk', 'guenstig-essen-wien.html#1220'], ['Restaurant-Gutscheine in Wien', 'restaurant-gutscheine-wien.html'], ['Aktuelle Angebote in Wien', '/angebote-wien-heute.html']],
  },
  {
    slug: 'gratis-wien-wochenende',
    topic: 'freizeit', refreshCard: true,
    title: 'Gratis in Wien am Neujahrswochenende: 1. bis 3. Jänner 2027',
    meta: 'Drei Gratis-Tipps für Wien vom 1. bis 3. Jänner 2027: Neujahrskonzert am Riesenradplatz, Weihnachtsmarkt in Schönbrunn und Römermuseum.',
    eyebrow: 'Vorschau · 1. bis 3. Jänner 2027',
    headline: 'Gratis in Wien am Neujahrswochenende: 1. bis 3. Jänner 2027',
    intro: 'Am Neujahrstag kannst du das Konzert im Prater im Freien mitverfolgen. Am Samstag lohnt sich ein Spaziergang über den Markt im Schönbrunner Ehrenhof, am Sonntag ist der Eintritt ins Römermuseum frei. Hier stehen die Zeiten, Adressen und Dinge, die extra kosten.',
    published: '2026-11-13', publishedLabel: '13. November 2026',
    modified: '2026-12-27', modifiedLabel: '27. Dezember 2026',
    expires: '2027-01-03T23:59:59+01:00',
    image: '/assets/blog/photos/riesenrad.jpg', imageWidth: 1200, imageHeight: 630,
    imageAlt: 'Symbolfoto: Riesenrad mit roten Kabinen',
    sections: [
      ['freitag', 'Freitag, 1. Jänner: Neujahrskonzert am Riesenradplatz', `<p><strong>0 € Eintritt · Beginn um 11:00 Uhr · Riesenradplatz, 1020 Wien.</strong> Der Wintermarkt zeigt das Neujahrskonzert der Wiener Philharmoniker live auf einer großen Leinwand. Es ist eine Übertragung im Freien, kein Eintritt in den Musikverein. Essen, Getränke und Fahrgeschäfte sind nicht Teil des Gratisangebots.</p><p><a href="https://www.wintermarkt.at/silvester/neujahr/" rel="noopener">Programm des Wintermarkts</a> · <a href="silvester-wien-gratis.html#neujahr">Weitere Tipps für Neujahr in Wien</a>.</p>`],
      ['samstag', 'Samstag, 2. Jänner: Weihnachtsmarkt in Schönbrunn', `<p><strong>0 € Markteintritt · 10:00 bis 19:00 Uhr · Ehrenhof von Schloss Schönbrunn, 1130 Wien.</strong> Für den Markt im Ehrenhof brauchst du kein Ticket. Der Markteintritt umfasst weder eine Schlossbesichtigung noch den Lichtergarten im Schlosspark. Mit der U4 kannst du bis Schönbrunn oder Hietzing fahren.</p><p><a href="https://www.weihnachtsmarkt-schoenbrunn.at/wissenswertes" rel="noopener">Zeiten, Eintritt und Anfahrt beim Veranstalter</a> · <a href="weihnachtsmaerkte-wien.html">Welche Wiener Märkte nach Weihnachten offen sind</a>.</p>`],
      ['sonntag', 'Sonntag, 3. Jänner: Römermuseum am Hohen Markt', `<p><strong>0 € Ausstellungseintritt · 10:00 bis 17:00 Uhr · Hoher Markt 3, 1010 Wien.</strong> Der 3. Jänner ist der erste Sonntag im Monat. Das Römermuseum zeigt Fundstücke aus der Zeit von Vindobona und Reste römischer Häuser. Der Treppenlift wird laut Museum saniert. Wer einen stufenlosen Zugang braucht, kann stattdessen zum Wien Museum am Karlsplatz, das von 10:00 bis 18:00 Uhr geöffnet ist.</p><p><a href="https://www.wienmuseum.at/roemermuseum" rel="noopener">Zeiten, Eintritt und Zugang beim Wien Museum</a> · <a href="gratis-museen-wien-erster-sonntag.html#oeffnungszeiten">Vier Gratis-Museen am ersten Sonntag</a>.</p>`],
      ['quelle', 'Prüfstand und mögliche Änderungen', `<p>Geprüft am <time datetime="2026-12-27">27. Dezember 2026</time> anhand der veröffentlichten Programme für den 1. bis 3. Jänner. Prüfe für das Freiluftprogramm kurz vor der Abfahrt, ob der Veranstalter wetterbedingt Änderungen meldet.</p>`],
    ],
    faqs: [
      ['Wo kann ich das Neujahrskonzert 2027 gratis sehen?', 'Am Freitag, 1. Jänner, zeigt der Wintermarkt das Konzert ab 11:00 Uhr auf einer Leinwand am Riesenradplatz. Der Eintritt ist frei.'],
      ['Ist der Weihnachtsmarkt in Schönbrunn am 2. Jänner offen?', 'Ja. Der Markt im Ehrenhof öffnet am Samstag von 10:00 bis 19:00 Uhr bei freiem Markteintritt. Schlossbesichtigung und Lichtergarten sind nicht inbegriffen.'],
      ['Wann ist das Römermuseum im Jänner kostenlos?', 'Am ersten Sonntag, dem 3. Jänner 2027, von 10:00 bis 17:00 Uhr. Für den kostenlosen Eintritt gilt die Monatsregel des Wien Museums.'],
    ],
    related: [['Weitere kostenlose Ausflüge in Wien', 'kostenlose-freizeitangebote-wien.html'], ['Aktuelle Angebote in Wien', '/angebote-wien-heute.html']],
  },
  {
    ids: ['meta-ig-17985475356121180'],
    slug: 'dancing-noodles-20-euro-gutschein-wien', topic: 'essen',
    title: 'Dancing Noodles Wien: Ausgabe des 20-€-Gutscheins beendet',
    meta: 'Dancing Noodles gab bis 13. Dezember ab 100 € Konsum einen 20-€-Gutschein aus. Die Ausgabe endete; für erhaltene Gutscheine zählt die Einlösebedingung.',
    eyebrow: '1.–13. Dezember 2026 · 1050 Wien',
    headline: 'Dancing Noodles: Die Gutscheinausgabe ist beendet',
    intro: 'Die Gutschein-Ausgabe bei Dancing Noodles in Margareten ist beendet: Die Ankündigung galt vom 1. bis 13. Dezember 2026 für einen 20-€-Gutschein ab 100 € Konsum. Wer damals einen Gutschein erhalten hat, prüft die Angaben darauf oder fragt beim Restaurant nach. Das Ende der Ausgabe sagt nichts über die Einlösefrist aus.',
    published: '2026-11-13', publishedLabel: '13. November 2026', modified: '2026-12-26', modifiedLabel: '26. Dezember 2026',
    dealPage: true, expires: '2026-12-13T23:59:59+01:00',
    archiveSummary: 'Seit 14. Dezember ist keine weitere Ausgabe angekündigt. Wer einen Gutschein hat, klärt dessen Bedingungen direkt beim Restaurant.',
    image: '/assets/blog/photos/vegetable-noodles.jpg', imageWidth: 1200, imageHeight: 444,
    imageAlt: 'Symbolfoto: Nudeln mit Gemüse',
    sections: [
      ['aktion', 'Wann wurde der Gutschein ausgegeben?', `<p>Im <a href="https://www.instagram.com/p/Dfm29sfOd1X/" rel="noopener" data-track="deal_outbound">Originalbeitrag vom 11. November 2026</a> kündigt Dancing Noodles die Gutscheinausgabe für <strong>1. bis 13. Dezember 2026</strong> an. Die Schwelle liegt bei <strong>100 Euro Konsum im Restaurant</strong>, der Gutscheinwert bei <strong>20 Euro</strong>. Die Ankündigung bezieht sich auf den Besuch im Lokal in der Schönbrunner Straße 40 in 1050 Wien.</p><div class="article-note"><strong>Ausgabe beendet, Einlösefrist nicht veröffentlicht</strong>Eine neue Ausgabe ist nicht bestätigt. Hast du noch einen Gutschein, prüfe das Datum darauf und frag vor der Reservierung nach, falls die Frist oder der Mindestumsatz unklar sind.</div>`],
      ['gruppenrechnung', 'Was bedeuteten die 100 Euro für die damalige Ausgabe?', `<p>Viermal 25 € ergeben rechnerisch 100 €. Die Ankündigung verriet aber nicht, ob getrennte Rechnungen zusammengezählt wurden. Aus der damaligen 100-€-Schwelle für die Ausgabe lässt sich kein Mindestumsatz für die Einlösung ableiten.</p><p>Der angekündigte Gutscheinwert war kein bestätigter Sofortabzug von der ursprünglichen Rechnung.</p>`],
      ['reservierung', 'So klärst du die Bedingungen bei der Tischreservierung', `<p>Das Restaurant liegt in der <strong>Schönbrunner Straße 40, 1050 Wien</strong>. Für die Tischreservierung nennt Dancing Noodles <a href="tel:+4315453881">01 545 38 81</a>. Auf der <a href="https://www.dancingnoodles.at/public/" rel="noopener">offiziellen Restaurantwebsite</a> gibt es auch ein Reservierungsformular.</p><ol><li>Frag nach dem Gültigkeitsdatum deines bereits erhaltenen Gutscheins.</li><li>Kläre, ob ein Mindestumsatz gilt oder Getränke beziehungsweise ein Mittagsmenü ausgenommen sind.</li><li>Frag, ob ihr mehrere Gutscheine pro Tisch einlösen könnt und ob sich das mit anderen Aktionen kombinieren lässt.</li></ol><p>Für neue Reservierungen gelten die Öffnungszeiten auf der Restaurantwebsite. Die Gutscheinaktion bestätigt weder einen Feiertagsbetrieb noch einen aktuellen Rabatt.</p>`],
      ['mittagsmenue', 'Mittagsmenü ohne den früheren Gutschein', `<p>Die <a href="https://dancingnoodles.at/public/upload/portal/20260910/f4c2d6b6700514688cbcf987ecd6d53b.pdf" rel="noopener">offizielle Mittagskarte für 10. September bis 31. Dezember 2026</a> nennt zum Beispiel gebratene hausgemachte Kürbisnudeln mit Wokgemüse um <strong>10,80 Euro</strong> und Wantan-Nudelsuppe um <strong>11,80 Euro</strong>. Das PDF nennt Montag bis Freitag von 11:30 bis 15:00 Uhr und nimmt Feiertage aus. Der auf der Website genannte Dienstagsruhetag ist bei der Terminwahl zu berücksichtigen.</p><p>Die Preise stammen aus der datierten Karte und gelten nicht als Zusage für Jänner. Prüfe für einen späteren Besuch die dann veröffentlichte Karte. Den alten Gutschein nicht in den Preis einrechnen, solange das Restaurant die Einlösung nicht bestätigt.</p>`],
      ['quelle', 'Quellen und Prüfstand', `<p>FreeFinder hat den <a href="https://www.instagram.com/p/Dfm29sfOd1X/embed/captioned/" rel="noopener" data-track="deal_outbound">öffentlich lesbaren Originaltext des Restaurants</a>, die Restaurantwebsite und die Mittagskarte am <strong>13. November 2026</strong> geprüft. Die Bedingungen auf dem ausgegebenen Gutschein und die Tischverfügbarkeit waren öffentlich nicht einsehbar. Am <time datetime="2026-12-26">26. Dezember 2026</time> wurde die Restaurantwebsite erneut geprüft. Eine Verlängerung der Ausgabe haben wir nicht bestätigt. Das Symbolfoto zeigt Nudeln mit Gemüse.</p>`],
    ],
    faqs: [
      ['Gibt Dancing Noodles den 20-€-Gutschein noch aus?', 'Eine neue Ausgabe ist nicht bestätigt. Die angekündigte Ausgabe lief vom 1. bis einschließlich 13. Dezember 2026.'],
      ['Kann ich den 20-€-Gutschein sofort von der Rechnung abziehen lassen?', 'Die Ankündigung bestätigt die Ausgabe des Gutscheins. Ob er sofort oder erst bei einem weiteren Besuch einlösbar ist, steht dort nicht. Frag vor der Bestellung nach.'],
      ['Wie lange ist der ausgegebene Gutschein gültig?', 'Die Einlösefrist ist öffentlich nicht angegeben. Der 13. Dezember 2026 ist der letzte angekündigte Tag der Ausgabe.'],
      ['Gilt der Gutschein auch bei einer Lieferung?', 'Die angekündigte Ausgabe gilt für Konsum im Restaurant. Eine Ausgabe oder Einlösung bei Lieferung ist öffentlich nicht bestätigt.'],
    ],
    related: [['Günstig essen in Wien nach Bezirk', 'guenstig-essen-wien.html'], ['Restaurant-Gutscheine in Wien prüfen', 'restaurant-gutscheine-wien.html'], ['Angebote in Wien heute', '/angebote-wien-heute.html']],
  },
  {
    ids: ['joe-omv-current-5044fa7c7e98-299871f8c80c', 'joe-omv-current-5044fa7c7e98-60064851e04f', 'joe-omv-current-5044fa7c7e98-e11d8dffaa96'],
    slug: 'gratis-omv-kaffee', topic: 'kaffee',
    title: 'Gratis OMV Kaffee: 3 VIVA Winterdrinks mit jö',
    meta: 'OMV VIVA: Cherry Cream, Ube Coconut und Double Caramel je einmal gratis mit jö App bis 31. Jänner 2027. Einlösung und Stationswahl für Wien prüfen.',
    eyebrow: 'Winteraktion · OMV VIVA',
    headline: 'Gratis OMV Kaffee: drei VIVA Winterdrinks mit der jö App',
    intro: 'OMV kündigt für jö-Mitglieder drei kostenlose Probiergetränke an: Cherry Cream Latte, Ube Coconut Latte und Double Caramel Latte gibt es mit der jö App jeweils einmal gratis. Die Winteraktion läuft vom 2. November 2026 bis 31. Jänner 2027. Für einen Besuch in Wien prüfst du zuerst deinen App-Vorteil und die gewünschte Station.',
    published: '2026-08-17', publishedLabel: '17. August 2026', modified: '2026-11-05', modifiedLabel: '5. November 2026',
    dealPage: true, expires: '2027-01-31T23:59:59+01:00',
    image: '/assets/blog/photos/coffee.jpg', imageWidth: 1200, imageHeight: 630,
    imageAlt: 'Symbolfoto: Tasse Kaffee im Café',
    sections: [
      ['angebot', 'Welche drei VIVA Winterdrinks sind gratis?', `<p>Die <a href="https://presse.ikp.at/news-wintergenuss-bei-omv-viva-drei-neue-kaffee-kreationen-fuer-die-kalte-jahreszeit?id=251130&amp;menueid=33632&amp;l=deutsch" rel="noopener" data-track="deal_outbound">OMV-Pressemitteilung vom 2. November 2026</a> nennt drei Sorten: <strong>Cherry Cream Latte, Ube Coconut Latte und Double Caramel Latte</strong>. jö-Mitglieder können jede Sorte im Aktionszeitraum einmal kostenlos mit der jö App testen. Es geht um diese drei Wintergetränke, nicht um beliebig viele Kaffees oder das gesamte VIVA-Sortiment.</p><p>Cherry Cream steht für eine Kaffeevariante mit Kirsche, Ube Coconut für die Kombination aus Ube und Kokos, Double Caramel für eine karamellige Variante. Wenn Zutaten oder Unverträglichkeiten für dich entscheidend sind, frage vor der Bestellung nach der konkreten Zubereitung und den Allergeninformationen. Aus einem Sortennamen allein lässt sich keine passende Ernährungseignung ableiten.</p>`],
      ['einloesen', 'So bereitest du die Einlösung mit der jö App vor', `<ol><li><strong>App prüfen:</strong> Öffne deine jö App und suche nach dem Vorteil für die gewünschte VIVA-Wintersorte. Lies die dort angezeigten Bedingungen, bevor du eigens zur Station fährst.</li><li><strong>Getränk festlegen:</strong> Notiere dir den vollständigen Sortennamen. Ein normaler Latte oder eine andere saisonale Variante ist nicht automatisch dasselbe Aktionsprodukt.</li><li><strong>Vor dem Bestellen fragen:</strong> Kläre an der Station, ob dein angezeigter Vorteil dort für das gewünschte Getränk eingelöst werden kann.</li><li><strong>App bereithalten:</strong> Folge der tatsächlichen Einlöseanleitung in deiner App und den Hinweisen an der Kassa. Prüfe den Endbetrag, bevor du einen kostenpflichtigen Kauf abschließt.</li></ol><p>Die Pressemitteilung bestätigt die jö App als Zugang. Sie beschreibt jedoch keinen vollständigen Kassenablauf. Ob und wann du etwas aktivieren oder vorzeigen musst, entnimmst du daher dem tatsächlich verfügbaren Vorteil. Dieser Guide ersetzt keine persönlichen App-Bedingungen.</p>`],
      ['wien', 'OMV-Station in Wien auswählen: Standort ist keine Teilnahmezusage', `<p>Mit dem <a href="https://www.omv.at/de/mobilitaet/kraftstoffe/tankstelle-finden" rel="noopener">offiziellen OMV-Tankstellenfinder</a> kannst du nach einem passenden Standort für deinen Weg durch Wien suchen. Prüfe dabei Adresse, Öffnungszeiten und das Gastroangebot. Ein Eintrag im Finder belegt den Standort; er bestätigt für sich allein noch nicht die Einlösung dieser Winteraktion.</p><p>Die Ankündigung enthält keine Liste aller teilnehmenden Wiener Stationen. Deshalb nennt dieser Guide keine einzelne Adresse als garantierte Ausgabestelle. Wenn du einen Umweg vermeiden möchtest, kläre die gewünschte Sorte und die Annahme deines App-Vorteils vor der Anfahrt direkt mit der Station. Eine vorhandene Kaffeemaschine allein ist noch keine Bestätigung für genau dieses Getränk.</p>`],
      ['zeitraum', 'Bis wann läuft die Winteraktion?', `<p>OMV nennt ausdrücklich <strong>2. November 2026 bis 31. Jänner 2027</strong>. Das ist die veröffentlichte Laufzeit dieser Winteraktion, kein aus einem App-Speicherzeitpunkt geschätztes Ende. Die Quelle wurde für diesen Guide am <strong>5. November 2026</strong> erneut gelesen.</p><p>Die drei Sorten dürfen nicht mit den früheren VIVA-Eiskaffees verwechselt werden: Die alte Sommeraktion ist beendet. Ein alter Screenshot oder gespeicherter Sommerbon belegt keinen Anspruch auf die Wintergetränke. Öffne für deinen Besuch den aktuell angezeigten Vorteil und kontrolliere Produkt und Frist erneut.</p>`],
      ['planung', 'Was „je einmal gratis“ für deine Planung bedeutet', `<p>Die Formulierung „je einmal“ begrenzt das Probieren auf einen kostenlosen Test pro genannter Sorte. Daraus folgt keine tägliche Gratisportion. Die Pressemitteilung klärt auch nicht, ob mehrere Sorten bei einem einzigen Besuch eingelöst werden können. Plane deshalb nicht allein aufgrund dieses Guides die Abholung aller drei Getränke auf einmal.</p><p>Zusätzliche Speisen, andere Getränke und individuelle Änderungen solltest du separat nach ihrem Preis beurteilen. Ebenso wenig ist die kurze Presseankündigung ein Beleg für eine bestimmte Tankmenge, einen Punkteabzug oder dessen Ausschluss. Wenn dir die App einen solchen Zusatz nennt oder der Vorteil nicht auffindbar ist, kläre das vor der Bestellung. Für allgemeine Prüfhinweise helfen <a href="app-gutscheine-wien.html">App-Gutscheine in Wien</a>; weitere Kaffeeideen stehen unter <a href="gratis-kaffee-wien.html">Gratis Kaffee in Wien</a>.</p>`],
      ['quelle', 'Quelle, Bild und Grenzen der Prüfung', `<p>Grundlage ist die am 5. November 2026 gelesene <a href="https://presse.ikp.at/news-wintergenuss-bei-omv-viva-drei-neue-kaffee-kreationen-fuer-die-kalte-jahreszeit?id=251130&amp;menueid=33632&amp;l=deutsch" rel="noopener">OMV-Mitteilung im betreuenden ikp-Pressebereich</a>. Sie bestätigt Sorten, App-Zugang und Zeitraum. FreeFinder hat keinen persönlichen Vorteil eingelöst und keine Wiener Station auf ihren Getränkevorrat getestet. Das verwendete Kaffee-Symbolfoto zeigt keines der beworbenen OMV-Produkte.</p>`],
    ],
    faqs: [
      ['Welche OMV-Kaffees kann ich mit jö gratis testen?', 'Cherry Cream Latte, Ube Coconut Latte und Double Caramel Latte: Laut OMV können jö-Mitglieder jede der drei Sorten einmal mit der jö App gratis testen.'],
      ['Bis wann gibt es die VIVA Winterdrinks gratis?', 'Die veröffentlichte Aktion läuft vom 2. November 2026 bis 31. Jänner 2027. Prüfe vor der Bestellung zusätzlich den tatsächlich angezeigten App-Vorteil.'],
      ['Kann ich alle drei Getränke bei einem Besuch abholen?', 'Die Mitteilung bestätigt jede Sorte einmal gratis, aber keinen gemeinsamen Einlösebesuch. Maßgeblich sind die App-Bedingungen und die Bestätigung der Station.'],
      ['Gilt die Aktion an jeder OMV-Station in Wien?', 'Eine vollständige Wiener Teilnahmeliste liegt diesem Guide nicht zugrunde. Wähle einen Standort über den offiziellen Finder und bestätige dort den App-Vorteil und die gewünschte Sorte vor der Bestellung.'],
    ],
    related: [['Gratis Kaffee in Wien', 'gratis-kaffee-wien.html'], ['App-Gutscheine in Wien', 'app-gutscheine-wien.html'], ['Gratis Essen in Wien', 'gratis-essen-wien.html'], ['Aktuelle Wien-Angebote', '/angebote-wien-heute.html']],
  },
  {
    ids: ['igap-jppeps'], slug: 'blumencafe-kaffee-kuchen-6-euro-wien', topic: 'essen',
    title: 'Blumencafé Wien: Kaffee und Kuchen für 6 Euro in 1180',
    meta: 'Kaffee und Kuchen für 6 statt 12 Euro im Blumencafé, Gersthofer Straße 30, 1180 Wien. Werktags angekündigt; Auswahl und Besuchstag vorher bestätigen.',
    eyebrow: 'Kaffeepause · 1180 Wien',
    headline: 'Kaffee und Kuchen für 6 Euro im Blumencafé Wien',
    intro: 'Das Blumencafé in Währing kündigt eine Kombination aus Kaffee und Kuchen für 6 statt 12 Euro an. Das Angebot ist auf Werktage beschränkt. Welche Auswahl dazugehört und ob dein Besuchstag darunter fällt, solltest du vor der Anfahrt bestätigen.',
    published: '2026-10-31', publishedLabel: '31. Oktober 2026', modified: '2026-10-31', modifiedLabel: '31. Oktober 2026',
    dealPage: true, expires: '',
    image: '/assets/blog/photos/coffee.jpg', imageWidth: 1200, imageHeight: 630,
    imageAlt: 'Symbolfoto: Tasse Kaffee im Café',
    sections: [
      ['angebot', 'Was bekommst du für 6 Euro?', `<p>Der am <strong>31. Oktober 2026</strong> gelesene <a href="https://www.instagram.com/p/DfHUvy6NQRn/" rel="noopener" data-track="deal_outbound">Originalbeitrag des Blumencafés</a> bewirbt <strong>Kaffee und Kuchen zusammen für 6 Euro</strong>. Als Vergleich nennt der Anbieter 12 Euro. Gemeint ist diese Kombination, kein pauschaler Nachlass auf die gesamte Speisekarte.</p><p>Eine bestimmte Kaffeegröße, ein Spezialkaffee oder eine Kuchensorte sind in der Ankündigung nicht festgelegt. Wähle deshalb erst nach der Bestätigung, welche Getränke und Kuchen zum Paket gehören. Extras und weitere Bestellungen haben eigene Preise.</p>`],
      ['zeitraum', 'Werktags angekündigt: Samstag und Feiertage vorher klären', `<p>Die Anbieter-Caption nennt <strong>Werktage</strong>, aber weder einzelne Wochentage noch ein tägliches Aktionszeitfenster. Daraus wird hier keine Zusage für Montag bis Freitag, Samstag oder Feiertage abgeleitet. Allgemeine Café-Öffnungszeiten bestätigen ebenfalls noch keine Teilnahme an der Aktion.</p><p>Für die Planung rund um dieses Veröffentlichungsdatum ist das besonders relevant: Der 31. Oktober 2026 ist ein Samstag; der folgende 1. November ist ein Sonntag. Frage für deinen konkreten Termin ausdrücklich, ob das 6-Euro-Paket angeboten wird, bevor du eigens deswegen hinfährst.</p><div class="article-note"><strong>Kein festes Aktionsende veröffentlicht</strong>Die frisch gelesene Ankündigung nennt kein Kalenderende. Das ist keine Zusage, dass der Preis noch sieben Tage oder dauerhaft gilt. Bestätige die Fortführung vor dem Besuch.</div>`],
      ['adresse', 'Wo ist das Blumencafé in Wien?', `<p>Die <a href="https://blumencafe.at/kontakt/" rel="noopener">offizielle Kontaktseite</a> nennt <strong>Gersthofer Straße 30, 1180 Wien</strong>. Die Website verlinkt denselben Instagram-Account, von dem die Angebotsankündigung stammt. Damit ist das Paket einem konkreten Café in Währing zugeordnet.</p><p>Die <a href="https://blumencafe.at/speisekarte/" rel="noopener">offizielle Speisekartenseite</a> hilft dir beim Überblick über das Café-Angebot. Sie ersetzt die Nachfrage zur teilnehmenden Aktionsauswahl nicht. Das Bild dieses Guides ist ein Symbolfoto, keine Aufnahme der angebotenen Kombination oder des Lokals.</p>`],
      ['budget', 'Was kostet die Kaffeepause allein oder zu zweit?', `<p>Wenn deine gewählte Kombination zur Aktion gehört, beträgt der beworbene Paketpreis <strong>6 Euro für eine Person</strong>. Zwei bestätigte Aktionskombinationen würden rechnerisch 12 Euro kosten. Diese einfache Budgetrechnung setzt voraus, dass beide Pakete tatsächlich erhältlich sind; sie ist kein gesondertes Zweipersonenangebot.</p><p>Gegenüber dem vom Café genannten Vergleichspreis von 12 Euro sind 6 Euro rechnerisch die Hälfte. Der Vergleich gilt für das beworbene Paket. Daraus folgt weder, dass jeder Kaffee einzeln halb so viel kostet, noch ein Rabatt auf zusätzliche Getränke.</p>`],
      ['bestellen', 'Drei Fragen vor der Bestellung', `<ol><li><strong>Tag und Uhrzeit:</strong> Gibt es das 6-Euro-Angebot bei diesem Besuch?</li><li><strong>Auswahl:</strong> Welcher Kaffee und welcher Kuchen sind enthalten; kosten Änderungen extra?</li><li><strong>Endbetrag:</strong> Werden für die bestätigte Kombination genau 6 Euro berechnet?</li></ol><p>Die öffentliche Ankündigung nennt keinen Gutscheincode und keine verpflichtende App-Anmeldung. Weitere Bedingungen sind damit nicht ausgeschlossen. Lass dir den Paketpreis vor der Bestellung bestätigen und kontrolliere ihn auf der Rechnung.</p>`],
      ['quelle', 'Offizielle Quellen und Prüfstand', `<p><a href="https://www.instagram.com/p/DfHUvy6NQRn/" rel="noopener" data-track="deal_outbound">Blumencafé: ursprüngliche Kaffee-und-Kuchen-Ankündigung</a>, öffentliche Caption und Händlerwebsite wurden am 31. Oktober 2026 abgeglichen. Die Website bestätigt Standort und Händleraccount. Keine Testeinlösung und keine Prüfung des aktuellen Kuchenvorrats.</p>`],
    ],
    faqs: [
      ['Wie viel kosten Kaffee und Kuchen im Blumencafé?', 'Die Anbieterankündigung nennt 6 Euro für die Kombination statt eines Vergleichspreises von 12 Euro. Die teilnehmende Auswahl vorher bestätigen.'],
      ['Gilt das Angebot auch samstags?', 'Die Caption nennt nur Werktage. Ob Samstag dazugehört und welche Uhrzeiten gelten, muss das Blumencafé für deinen Termin bestätigen.'],
      ['Wann endet das 6-Euro-Angebot?', 'Ein festes Kalenderende ist nicht veröffentlicht. Die Fortführung bitte vor dem Besuch beim Café prüfen.'],
    ],
    related: [['Günstig essen nach Wiener Bezirk', 'guenstig-essen-wien.html#1180'], ['Café Hummel: Kaffee am Morgen', 'cafe-hummel-kaffee-250-wien.html'], ['Aktuelle Wien-Angebote', '/angebote-wien-heute.html']],
  },
];

function districtGuide(district) {
  const { code, name, slug, focus, headings, intro, deals, free, route, faq, reviewedOn = districtReviewDay } = district;
  const place = `${code} Wien · ${name}`;
  const dates = new Intl.DateTimeFormat('de-AT', { dateStyle: 'long', timeZone: 'UTC' });
  const dateLabel = dates.format(new Date(reviewedOn));
  const freeReview = district.freeReviewedOn
    ? `<p>Besuchsinfos online geprüft am <time datetime="${district.freeReviewedOn}">${dates.format(new Date(district.freeReviewedOn))}</time>.</p>`
    : '';
  const card = ([title, address, description, source, related], kind) => `
      <section data-district-item="${kind}">
        <h3>${escapeHtml(title)}</h3>
        <p><strong>Wo:</strong> ${escapeHtml(address)}, ${code} Wien. ${escapeHtml(description)}</p>
        <p><a href="${escapeHtml(source)}" rel="noopener">${kind === 'deal' ? 'Angebot und Bedingungen' : 'Ort und Besuchsinfos'}</a>${related ? ` · <a href="${escapeHtml(related[0])}">${escapeHtml(related[1])}</a>` : ''}</p>
      </section>`;
  const visual = blogVisual(slug);
  return {
    slug,
    title: `${name} ${code}: ${focus}`,
    headline: focus,
    meta: intro,
    eyebrow: `Grätzl-Guide · ${place}`,
    intro,
    published: districtReviewDay, modified: district.modified || '2026-12-20', reviewedAt: reviewedOn,
    publishedLabel: '3. Dezember 2026', modifiedLabel: district.modifiedLabel || '20. Dezember 2026',
    topic: 'freizeit', cardLinkLabel: 'Grätzl-Guide lesen',
    image: visual.src, imageWidth: visual.width, imageHeight: visual.height, imageAlt: visual.alt,
    sections: [
      ['deals', headings[0], `<p>Quellenstand: <time datetime="${reviewedOn}">${dateLabel}</time>, sofern beim Angebot nicht anders angegeben. Online geprüft, nicht vor Ort eingelöst.</p>${deals.map(entry => card(entry, 'deal')).join('')}`],
      ...(district.extraSections || []),
      ['gratis', headings[1], freeReview + free.map(entry => card(entry, 'free')).join('')],
      ['route', headings[2], `<p>${escapeHtml(route)}</p>`],
    ],
    faqs: [faq],
    related: [
      ['Weitere Grätzl-Guides und Wien-Deals', '/angebote-wien-heute.html#graetzl'],
      ['Günstig essen in Wien', '/blog/guenstig-essen-wien.html'],
      ['Gratis in Wien am Wochenende', '/blog/gratis-wien-wochenende.html'],
    ],
  };
}

const editorialGuides = [...backfillGuides, ...catchupGuides, ...dailyGuides, ...novemberGuides, ...heldRecheckGuides, ...november20Guides, ...newDistrictGuides.map(districtGuide)]
  .filter(guide => !guide.retired);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BLOG_DIR = path.join(ROOT, 'docs', 'blog');
const dealGuides = JSON.parse(fs.readFileSync(path.join(ROOT, 'reviews/deal-guides.json'), 'utf8')).guides;
const now = process.env.SEO_NOW ? Date.parse(process.env.SEO_NOW) : Date.now();
if (!Number.isFinite(now)) throw new Error('SEO_NOW must be a valid timestamp.');
const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna' }).format(now);

function sitemapModifiedDay(existing, reviewed) {
  // Archive labels and other published maintenance can be newer than the last
  // source review. Replaying a template must not move that modification back.
  const validExisting = /^\d{4}-\d{2}-\d{2}$/.test(existing)
    && Number.isFinite(Date.parse(`${existing}T12:00:00Z`))
    && new Date(`${existing}T12:00:00Z`).toISOString().slice(0, 10) === existing
    && existing <= today;
  return validExisting && existing > reviewed ? existing : reviewed;
}

const timelyGuides = [
  {
    slug: 'lugner-city-50-prozent-gastronomie-5-oktober-2026',
    archiveSummary: 'Lugner City: Der halbe Preis betraf die Gastronomie an einem einzigen Tag. Weitere Ziele im 15. Bezirk.',
    title: 'Lugner City Wien: 50 Prozent Rabatt am 5. Oktober 2026',
    meta: 'Am 5. Oktober 2026: 50 Prozent Rabatt auf alles in den Gastronomielokalen der Lugner City Wien. Bedingungen, teilnehmende Lokale und Quelle prüfen.',
    eyebrow: '5. Oktober 2026 · Lugner City',
    headline: '50 Prozent Rabatt in der Lugner City am 5. Oktober 2026.',
    intro: 'Der halbe Preis in der Lugner City war für den 5. Oktober 2026 gemeldet. Die Meldung betraf die Gastronomie und keinen allgemeinen Einkaufsrabatt.',
    published: '2026-10-05', publishedLabel: '5. Oktober 2026', modified: '2026-12-20', modifiedLabel: '20. Dezember 2026',
    expires: '2026-10-05T23:59:59+02:00',
    image: '/assets/current-ios/deals-home.jpg', imageAvif: '/assets/current-ios/deals-home-400.avif 400w, /assets/current-ios/deals-home-736.avif 736w', imageWidth: 736, imageHeight: 414,
    imageAlt: 'FreeFinder App mit aktuellen Restaurant- und Rabattangeboten in Wien',
    sections: [
      ['deal', 'Restaurants und Cafés am Aktionstag', `<p>Die Ankündigung nannte 50 % auf die Gastronomie in der Lugner City. Für die Geschäfte des Einkaufszentrums war kein entsprechender Nachlass angegeben.</p>`],
      ['einloesen', 'Wie viel hätte das Essen gekostet?', `<p>Bei einer vollständig teilnehmenden Rechnung über 24 € wären 12 € geblieben. Das ist ein Rechenbeispiel, kein Menüpreis.</p>`],
      ['teilen', 'Weitere Ziele im 15. Bezirk', `<p><a href="rudolfsheim-fuenfhaus-1150-wien-angebote.html">Essen rund um den Westbahnhof und kostenlose Ziele im Bezirk</a></p>`],
      ['quelle', 'Quelle und Aktualität', `<p>Die Angaben stammen aus dem <a href="https://www.preisjaeger.at/gutschein/lugner-city-50-in-allen-gastronomielokalen-370071" rel="noopener">öffentlichen Dealbeitrag zur Lugner City</a>. Dort ist der 5. Oktober 2026 als Gültigkeitstag angegeben.</p>`],
    ],
    faqs: [['War jedes Restaurant einzeln bestätigt?', 'Nein. Der Portalbeitrag sprach von allen Gastronomielokalen. Eine Bestätigung jedes einzelnen Betriebs lag nicht vor.']],
    related: [['Aktuelle Wien-Deals', '/angebote-wien-heute.html'], ['Restaurant-Gutscheine in Wien', 'restaurant-gutscheine-wien.html'], ['Gratis Essen in Wien', 'gratis-essen-wien.html']],
  },
  {
    slug: 'papa-duck-bowl-wien-1plus1-gratis',
    title: 'Papa Duck Wien: 1+1 Bowl gratis nach dem Folgen',
    meta: 'Papa Duck in Wien: Eine Bowl bestellen und eine zweite Bowl gratis erhalten. TikTok-Account folgen, Barnabitengasse 1 in 1060 Wien und Bedingungen prüfen.',
    eyebrow: 'Gratis Bowl Wien',
    headline: 'Eine Bowl bestellen, eine Bowl gratis bei Papa Duck.',
    intro: 'Papa Duck bewirbt aktuell eine 1+1-Bowl-Aktion in Wien: Nach dem Folgen des Accounts gibt es beim Bestellen einer Bowl eine zweite Bowl gratis dazu. Die Bowls sollen frei kombinierbar sein.',
    published: '2026-10-05', publishedLabel: '5. Oktober 2026', modified: '2026-10-05', modifiedLabel: '5. Oktober 2026',
    image: '/assets/current-ios/deals-home.jpg', imageAvif: '/assets/current-ios/deals-home-400.avif 400w, /assets/current-ios/deals-home-736.avif 736w', imageWidth: 736, imageHeight: 414,
    imageAlt: 'FreeFinder App mit kostenlosen Food-Angeboten in Wien',
    sections: [
      ['angebot', 'Wie funktioniert die Papa-Duck-Bowl-Aktion?', `<p>Bei Papa Duck in Wien gilt laut dem aktuellen Beitrag: <strong>Eine Bowl bestellen, eine zweite Bowl gratis dazu erhalten</strong>. Die Bowls sind laut Dealtext <strong>frei kombinierbar</strong>.</p><p>Als Voraussetzung wird genannt, Papa Duck zu folgen. Da kein fixes Ablaufdatum angegeben ist, solltest du die Aktion vor der Bestellung direkt beim Lokal oder im Originalbeitrag bestätigen.</p>`],
      ['einloesen', 'So löst du die 1+1-Bowl ein', `<ol><li>Den <a href="https://www.tiktok.com/@papa.duck.at/video/7692719026811850006" rel="noopener">Originalbeitrag von Papa Duck</a> öffnen.</li><li>Dem angegebenen Papa-Duck-Account folgen.</li><li>Zu Papa Duck, Barnabitengasse 1, 1060 Wien gehen.</li><li>Eine Bowl bestellen und die 1+1-Aktion vor dem Bezahlen angeben.</li><li>Prüfen, ob die zweite Bowl tatsächlich mit 0 Euro berechnet wird.</li></ol><div class="article-note"><strong>Aktualität prüfen</strong>Der Beitrag nennt „nur für kurze Zeit“, aber kein konkretes Enddatum. Frage deshalb vor der Bestellung nach der aktuellen Gültigkeit.</div>`],
      ['bedingungen', 'Worauf solltest du achten?', `<p>Die Aktion ist kein allgemeiner Gutschein für jede Bestellung. Entscheidend ist, ob das Folgen des Accounts nachweisbar sein muss, welche Bowl-Größen eingeschlossen sind und ob die Aktion nur vor Ort gilt.</p><ul><li>Account vor der Bestellung folgen.</li><li>Frei kombinierbare Bowls bestätigen.</li><li>Teilnahme und mögliche Zeitfenster beim Personal prüfen.</li><li>Auf dem Bon kontrollieren, ob eine Bowl gratis ist.</li></ul>`],
      ['quelle', 'Originalquelle und Standort', `<p>Quelle ist der <a href="https://www.tiktok.com/@papa.duck.at/video/7692719026811850006" rel="noopener">TikTok-Beitrag von Papa Duck</a>. Der Feed nennt als Standort <strong>Barnabitengasse 1, 1060 Wien</strong>. Da der Beitrag „nur für kurze Zeit“ sagt, kann sich die Verfügbarkeit ohne Vorankündigung ändern.</p><p>Weitere Gratis- und 1+1-Food-Angebote findest du in der <a href="/angebote-wien-heute.html">aktuellen Wien-Deals-Übersicht</a>.</p>`],
    ],
    faqs: [
      ['Was ist bei Papa Duck gratis?', 'Beim Bestellen einer Bowl gibt es laut Dealquelle eine zweite Bowl gratis dazu.'],
      ['Muss ich Papa Duck folgen?', 'Ja, das Folgen des Accounts wird im Deal als Voraussetzung genannt.'],
      ['Wo ist Papa Duck?', 'Barnabitengasse 1, 1060 Wien.'],
      ['Wie lange gilt die Aktion?', 'Es ist kein fixes Enddatum angegeben; der Beitrag spricht von „nur für kurze Zeit“.'],
    ],
    related: [['Gratis Essen in Wien', 'gratis-essen-wien.html'], ['1+1-Aktionen in Wien', 'eins-plus-eins-wien.html'], ['Aktuelle Wien-Deals', '/angebote-wien-heute.html']],
  },
];

function makeRecentDealGuide({ slug, title, meta, eyebrow, headline, intro, modified, published, expires = '', imageAlt, offer, how, conditions, source, faqs, related, reviewedAt }) {
  return {
    slug, title, meta, eyebrow, headline, intro, reviewedAt,
    published, publishedLabel: '6. Oktober 2026', modified, modifiedLabel: '6. Oktober 2026', expires,
    image: '/assets/current-ios/deals-home.jpg', imageAvif: '/assets/current-ios/deals-home-400.avif 400w, /assets/current-ios/deals-home-736.avif 736w', imageWidth: 736, imageHeight: 414, imageAlt,
    sections: [
      ['angebot', 'Das aktuelle Angebot im Überblick', offer],
      ['einloesen', 'So löst du den Deal ein', how],
      ['bedingungen', 'Wichtige Bedingungen und Aktualität', conditions],
      ['quelle', 'Quelle und weitere Deals', `${source}<p>Weitere aktuelle Angebote findest du in der <a href="/angebote-wien-heute.html">FreeFinder-Übersicht für Wien</a>.</p>`],
    ],
    faqs,
    related,
  };
}

const recentDealGuides = [
  {
    slug: 'guess-shopping-week-20-prozent-wien', title: 'GUESS Shopping Week: 20 Prozent Rabatt', meta: 'GUESS Shopping Week: 20 Prozent Rabatt auf ausgewählte Styles bis 13. Oktober 2026. Gutschein, Gültigkeit und ausgewählte Produkte prüfen.', eyebrow: 'GUESS Rabatt Österreich', headline: '20 Prozent Rabatt auf ausgewählte GUESS-Styles.', intro: 'Die Shopping Week von GUESS endete laut Portal am 13. Oktober 2026. Die 20 % bezogen sich auf ausgewählte Styles.', published: '2026-10-06', publishedLabel: '6. Oktober 2026', modified: '2026-12-20', modifiedLabel: '20. Dezember 2026', expires: '2026-10-13T23:59:59+02:00', imageAlt: 'FreeFinder App mit aktuellen Shopping-Rabatten',
    archiveSummary: 'GUESS Shopping Week: Beispiel für die Auswirkung von 20 % auf ausgewählte Artikel in einer gemischten Bestellung.',
    image: '/assets/current-ios/deals-home.jpg', imageWidth: 736, imageHeight: 414,
    sections: [
      ['angebot', 'Welche Artikel waren dabei?', '<p>Der Portaleintrag nannte keine vollständige Artikelliste. Ein Rabatt für den gesamten Warenkorb war damit nicht belegt.</p>'],
      ['einloesen', 'Beispiel für einen gemischten Warenkorb', '<p id="bedingungen">Kostet ein teilnehmendes Stück 60 € und ein ausgenommenes 40 €, sinkt nur der erste Preis um 12 €. Zusammen wären das 88 € statt 100 €.</p>'],
      ['quelle', 'Quelle der Ankündigung', '<p><a href="https://www.gutscheine.at/guess" rel="noopener">GUESS-Übersicht bei Gutscheine.at</a>.</p>'],
    ],
    faqs: [['Galt der Preis in einem Wiener Shop?', 'Die Gutscheinübersicht belegt keine Teilnahme eines einzelnen Geschäfts.']],
    related: [['Rabatte in Wien', 'rabatte-wien.html'], ['Gutscheine in Wien', 'gutscheine-wien.html']],
  },
  {
    slug: 'ryanair-ibiza-ab-5598-wien-oktober-2026', title: 'Ryanair Wien nach Ibiza ab 55,98 Euro', meta: 'Ryanair-Flug Wien–Ibiza hin und zurück ab 55,98 Euro für 20. bis 22. Oktober 2026. Flugpreis, Gepäck und Verfügbarkeit prüfen.', eyebrow: 'Günstig reisen ab Wien', headline: 'Hin und zurück von Wien nach Ibiza ab 55,98 Euro.', intro: 'Die Reise von Wien nach Ibiza vom 20. bis 22. Oktober 2026 liegt in der Vergangenheit. 55,98 € war der damalige Einstiegspreis für Hin- und Rückflug.', published: '2026-10-06', publishedLabel: '6. Oktober 2026', modified: '2026-12-20', modifiedLabel: '20. Dezember 2026', expires: '2026-10-20T23:59:59+02:00', imageAlt: 'FreeFinder App mit günstigen Reiseangeboten ab Wien',
    archiveSummary: 'Ryanair Wien–Ibiza: Der damalige Preis bezog sich auf Hin- und Rückflug, nicht auf Extras oder neue Reisedaten.',
    image: '/assets/current-ios/deals-home.jpg', imageWidth: 736, imageHeight: 414,
    sections: [
      ['angebot', 'Welche Verbindung wurde verglichen?', '<p>Die Suche bezog sich auf eine erwachsene Person, Abflug in Wien am 20. Oktober und Rückflug von Ibiza am 22. Oktober.</p>'],
      ['einloesen', 'So lässt sich der Preis einordnen', '<p id="bedingungen">Rechnerisch waren das 27,99 € je Strecke. Der Durchschnitt sagt nichts darüber aus, wie viel ein einzelnes One-Way-Ticket kostete.</p>'],
      ['quelle', 'Quelle der Ankündigung', '<p><a href="https://www.ryanair.com/gb/en/trip/flights/select?adults=1&teens=0&children=0&infants=0&originIata=VIE&destinationIata=IBZ&dateOut=2026-10-20&dateIn=2026-10-22&isReturn=true&discount=0&promoCode=" rel="noopener">direkte Ryanair-Flugsuche</a>.</p>'],
    ],
    faqs: [['Waren Sitzplatzwahl und zusätzliches Gepäck enthalten?', 'Eine Buchung mit diesen Extras war zum Einstiegspreis nicht bestätigt.']],
    related: [['Rabatte in Wien', 'rabatte-wien.html'], ['Aktuelle Wien-Deals', '/angebote-wien-heute.html']],
  },
  {
    slug: 'pizza-rando-3-doener-zum-preis-von-2-wien', title: 'Pizza Rando Wien: 3 Döner zum Preis von 2', meta: 'Pizza Rando in Wien: Am 9. und 10. Oktober 2026 drei Döner zum Preis von zwei in der Dresdnerstraße 115, 1200 Wien.', eyebrow: 'Döner-Angebot Wien', headline: 'Drei Döner zum Preis von zwei bei Pizza Rando.', intro: 'Am 9. und 10. Oktober 2026 kündigte Pizza Rando drei Döner zum Preis von zwei an. Die Aktion in der Brigittenau ist beendet.', published: '2026-10-06', publishedLabel: '6. Oktober 2026', modified: '2026-12-20', modifiedLabel: '20. Dezember 2026', expires: '2026-10-10T23:59:59+02:00', imageAlt: 'FreeFinder App mit Döner-Angeboten in Wien',
    archiveSummary: 'Pizza Rando an der Dresdnerstraße: Wann sich die dritte Portion bei einem 3-für-2-Angebot rechnete.',
    image: '/assets/current-ios/deals-home.jpg', imageWidth: 736, imageHeight: 414,
    sections: [
      ['angebot', 'Wo lief die Aktion?', '<p>Genannt wurde die Dresdnerstraße 115 in 1200 Wien. Welche Dönersorten teilnahmen, blieb offen.</p>'],
      ['einloesen', 'Zu zweit oder zu dritt bestellen?', '<p id="bedingungen">Bei drei gleich teuren Portionen teilten sich drei Gäste den Preis von zwei. Wer ohnehin nur zwei brauchte, zahlte für die Bestellung genauso viel wie ohne Zugabe.</p>'],
      ['quelle', 'Quelle der Ankündigung', '<p><a href="https://www.tiktok.com/@pizzarando" rel="noopener">TikTok-Auftritt von Pizza Rando</a>.</p>'],
    ],
    faqs: [['Gibt es einen festen Preis pro Döner?', 'Aus der Ankündigung ergibt sich kein regulärer Einzelpreis.']],
    related: [['Gratis Essen in Wien', 'gratis-essen-wien.html'], ['1+1-Aktionen in Wien', 'eins-plus-eins-wien.html']],
  },
  {
    slug: 'anker-winterheissgetraenk-20-prozent-wien', topic: 'kaffee', refreshCard: true,
    title: 'ANKER Wien – gibt es noch 20 % auf Heißgetränke?',
    headline: 'Gibt es bei ANKER noch 20 % auf Wintergetränke?',
    meta: 'Für Wintergetränke ist der Rabatt derzeit unbestätigt. Wo du bei ANKER in der Wiener Innenstadt auch sonntags drinnen sitzen kannst.',
    eyebrow: 'Kaffee in Wien · 1010',
    intro: 'Auf der Angebotsseite von ANKER fehlen derzeit die 20 % auf heiße Wintergetränke. Die dort beworbenen 20 % beziehen sich auf ANKER-Boxen. Plane für einen Kaffee deshalb den regulären Preis ein.',
    published: '2026-10-06', modified: '2026-12-27', modifiedLabel: '27. Dezember 2026',
    image: '/assets/blog/photos/latte.jpg', imageWidth: 1200, imageHeight: 630, imageAlt: 'Symbolfoto eines Milchkaffees',
    sections: [
      ['angebot', 'Woran erkenne ich die richtige Aktion?', '<p>Vergleiche bei <a href="https://www.ankerbrot.at/aktionen" rel="noopener">ANKER unter Angebote</a> zuerst die Produktgruppe. Eine Box mit Gebäck und ein einzelnes Getränk haben unterschiedliche Aktionsbedingungen. Für den älteren Hinweis auf Wintergetränke konnten wir weder eine aktuelle Getränkeliste noch einen Einlösezeitraum finden.</p>'],
      ['einloesen', 'Ein warmer Sitzplatz am Sonntag im ersten Bezirk', '<p>Für eine Pause in der Innenstadt führt ANKER die Filiale <strong>Am Heidenschuß 3, 1010 Wien</strong> mit Sitzplätzen, WLAN sowie Sonntags- und Feiertagsöffnung. Die Tageszeiten stehen im <a href="https://www.ankerbrot.at/filialen" rel="noopener">Filialfinder</a>. Gib als Suchbegriff „Heidenschuß“ ein. Für einen anderen Bezirk kannst du „Sitzplätze“ mit „Sonntag“ kombinieren.</p>'],
      ['bedingungen', 'Was macht der Rabatt pro Tasse aus?', '<p>Bei einem angenommenen Preis von 4 € wären 20 % genau 80 Cent. Bei zwei Tassen würdest du 6,40 € statt 8 € zahlen. Das Beispiel hilft beim Vergleich mit einem Frühstück inklusive Kaffee. Es ist kein Filialpreis.</p>'],
      ['quelle', 'Stand der Prüfung', '<p>Am 27. Dezember 2026 haben wir die Angebotsübersicht und die Filialangaben verglichen. Eine lokale Aktion direkt an der Theke kann davon abweichen.</p>'],
    ],
    faqs: [['Bekomme ich ein Getränk mit dem Rabatt für ANKER-Boxen?', 'Für einzeln gekaufte Getränke ist damit kein Preisnachlass belegt.'], ['Wo sehe ich die Öffnungszeiten zu den Feiertagen?', 'Im Filialfinder kannst du nach Feiertagsöffnung filtern und die Tageszeiten der einzelnen Filiale aufrufen.']],
    cardLinkLabel: 'Filiale und Angebote prüfen',
    related: [['Gratis Kaffee in Wien', 'gratis-kaffee-wien.html'], ['Frühstück in Wien', 'guenstig-fruehstuecken-wien.html']],
  },
  {
    slug: 'moebelix-20-prozent-teppiche-wien', topic: 'shopping', refreshCard: true,
    title: 'Möbelix Teppiche – 25 % mit TEPPICH25 bis 11. Jänner',
    headline: '25 % auf einen Teppich bei Möbelix mit TEPPICH25',
    meta: 'Möbelix bietet bis 11. Jänner 2027 mit TEPPICH25 Rabatt auf einen teilnehmenden Teppich. So erkennst du Ausnahmen und wählst das günstigere Angebot.',
    eyebrow: 'Wohnen · Österreich',
    intro: 'Vom 21. Dezember 2026 bis 11. Jänner 2027 gibt es bei Möbelix 25 % auf einen teilnehmenden Teppich. Der Code lautet TEPPICH25. Der frühere Hinweis auf 20 % bezog sich auf eine andere Aktion.',
    published: '2026-10-06', modified: '2026-12-27', modifiedLabel: '27. Dezember 2026', expires: '2027-01-11T23:59:59+01:00',
    image: '/assets/blog/photos/furniture.jpg', imageWidth: 1200, imageHeight: 630, imageAlt: 'Symbolfoto einer Wohnungseinrichtung',
    sections: [
      ['angebot', 'Was kosten zwei Teppiche zusammen?', '<p>Bei zwei teilnehmenden Teppichen um 120 € und 60 € lohnt sich der Gutschein für das teurere Stück. Der Abzug beträgt 30 € statt 15 €. Zusammen bezahlst du dann <strong>150 € statt 180 €</strong> vor Lieferkosten. Mit einem einzigen Gutschein gibt es keinen doppelten Abzug.</p>'],
      ['einloesen', 'So überprüfst du den Abzug', '<ol><li>Suche den Teppich in der passenden Größe im <a href="https://www.moebelix.at/teppiche-C37C1" rel="noopener">Teppichsortiment</a> und prüfe den bisherigen Verkaufspreis.</li><li>Gib online <strong>TEPPICH25</strong> ein oder zeige den Gutschein in der Filiale vor dem Bezahlen vor. Pro Person und Einkauf ist ein Gutschein möglich.</li><li>Kontrolliere, bei welchem Artikel der Rabatt erscheint. Vergleiche den Endpreis inklusive Lieferung mit der Abholung.</li></ol>'],
      ['bedingungen', 'Wann gilt der Gutschein nicht?', '<p>Reduzierte Ware, Preishammer und Artikel aus laufenden oder in den vergangenen 30 Tagen gültigen Aktionsprospekten sind ausgeschlossen. Das gilt auch für bereits erteilte Aufträge, Gutscheinkäufe und Serviceleistungen. Weitere Gutscheine und Aktionen lassen sich damit nicht kombinieren.</p>'],
      ['quelle', 'Was Möbelix bestätigt', '<p>Die <a href="https://www.moebelix.at/c/aktionen" rel="noopener">Gutscheinübersicht von Möbelix</a> nennt TEPPICH25, die Filialen und den Onlineshop. Der Zeitraum steht bei Fußnote 3 zum Teppichsortiment. Am 27. Dezember 2026 im Angebot und in den Bedingungen nachgelesen. Wir haben keinen Testkauf durchgeführt.</p>'],
    ],
    faqs: [['Gilt TEPPICH25 auch im Möbelix-Markt?', 'Ja, Möbelix nennt die Filialen und den österreichischen Onlineshop.'], ['Bekomme ich den Rabatt auf einen bereits reduzierten Teppich?', 'Nein. Reduzierte Ware ist ausdrücklich ausgeschlossen.']],
    related: [['Rabatte in Wien', 'rabatte-wien.html'], ['Gutscheine in Wien', 'gutscheine-wien.html']],
  },
  {
    slug: 'autodoc-30-euro-gutschein', topic: 'shopping', refreshCard: true,
    title: 'AUTODOC Österreich – Gutschein oder Bonusguthaben?',
    headline: 'Gibt es bei AUTODOC noch einen 30-Euro-Gutschein?',
    meta: 'Ein allgemeiner 30-€-Code ist derzeit unbestätigt. So viel AUTODOC-Bonus kannst du in Österreich bei 80 €, 150 € und 300 € Warenwert einsetzen.',
    eyebrow: 'Autoteile · Österreich',
    intro: 'Einen allgemein gültigen Gutschein über 30 € konnten wir am 27. Dezember 2026 nicht bestätigen. AUTODOC beschreibt ein Treueprogramm, bei dem du bereits gesammeltes Guthaben für einen Teil der nächsten Bestellung einsetzen kannst.',
    published: '2026-10-06', modified: '2026-12-27', modifiedLabel: '27. Dezember 2026',
    image: '/assets/blog/photos/auto-parts.jpg', imageWidth: 1200, imageHeight: 630, imageAlt: 'Symbolfoto von Autoteilen',
    sections: [
      ['angebot', 'Wie viel kannst du tatsächlich abziehen?', '<p>Bei einem Einkauf ausschließlich mit berechtigten Teilen ist der Abzug auf 10 % begrenzt. Bei 80 € sind das höchstens 8 €, bei 150 € höchstens 15 € und erst bei 300 € bis zu 30 €. Du brauchst dafür jeweils genug Guthaben auf deinem Konto.</p>'],
      ['einloesen', 'So findest du das Guthaben', '<p>Öffne dein AUTODOC-Konto und schau nach dem verfügbaren Bonus. Beim Bestellen kannst du die Verwendung mit einem Häkchen aktivieren. Wenn bei 150 € Teilewert nur noch 6 € auf dem Konto liegen, zahlst du 144 € für die Teile. Versand und weitere Kosten kommen gegebenenfalls dazu.</p>'],
      ['bedingungen', 'Was ist ausgeschlossen?', '<p>Reifen sind ausgenommen. Mit den Punkten lassen sich außerdem Versand, Pfand und die Zusatzleistung Safe Order nicht bezahlen. AUTODOC nennt eine Gültigkeit von 60 Tagen ab Gutschrift. Prüfe deshalb bei mehreren Bestellungen die einzelnen Gutschriften.</p>'],
      ['quelle', 'Woher stammen die Angaben?', '<p>Am 27. Dezember 2026 haben wir das <a href="https://www.auto-doc.at/bonus-system" rel="noopener">österreichische AUTODOC-Treueprogramm</a> mit der <a href="https://www.gutscheine.at/autodoc" rel="noopener">Gutscheinübersicht bei Gutscheine.at</a> verglichen. Die Übersicht belegte den pauschalen 30-€-Abzug aus der früheren Meldung nicht.</p>'],
    ],
    faqs: [['Muss ich für das Bonusguthaben einen Gutscheincode eingeben?', 'Das Guthaben wird im Konto geführt. Du aktivierst es beim Bestellen.'], ['Spare ich bei 300 € Warenwert automatisch 30 €?', 'Nur wenn du mindestens 30 € gültiges Guthaben hast und der Warenwert für den Bonus vollständig zählt.']],
    cardLinkLabel: 'Bonus ausrechnen',
    related: [['Gutscheine in Wien', 'gutscheine-wien.html'], ['Rabatte in Wien', 'rabatte-wien.html']],
  },
  {
    slug: 'starbucks-5-euro-rabatt-kaffee5-wien', topic: 'kaffee', refreshCard: true,
    title: 'Starbucks Wien – gilt KAFFEE5 bei Lieferando noch?',
    headline: 'Gilt der 5-€-Code KAFFEE5 noch bei Starbucks Wien?',
    meta: 'Bei Starbucks in der Rotenturmstraße fehlt aktuell ein öffentlicher Hinweis auf KAFFEE5. So prüfst du den Code bei Lieferando vor der Bestellung.',
    eyebrow: 'Kaffee bestellen · 1010 Wien',
    intro: 'Für Starbucks in der Rotenturmstraße 22 konnten wir den früher beworbenen Code KAFFEE5 am 27. Dezember 2026 auf der öffentlichen Lieferando-Karte nicht mehr bestätigen. Plane die Bestellung zunächst zum vollen Preis.',
    published: '2026-10-06', modified: '2026-12-27', modifiedLabel: '27. Dezember 2026',
    image: '/assets/blog/photos/coffee.jpg', imageWidth: 1200, imageHeight: 630, imageAlt: 'Symbolfoto eines Kaffees',
    sections: [
      ['angebot', 'Wie viel würde die Bestellung kosten?', '<p>Die <a href="https://www.lieferando.at/speisekarte/starbucks-wien-rotenturmstrasse" rel="noopener">Karte der Filiale in der Rotenturmstraße</a> listet den Toffee Nut Latte ab 6,90 € und den Red Velvet Muffin um 4,20 €. Zusammen sind das mindestens <strong>11,10 €</strong> vor Gebühren. Erst wenn Lieferando tatsächlich 5 € abzieht, sinkt der Warenpreis im Beispiel auf 6,10 €.</p>'],
      ['einloesen', 'Wo gebe ich KAFFEE5 ein?', '<p>Wähle die Lieferadresse und prüfe, welche Filiale deine Bestellung übernimmt. Im Browser findest du unter den Zahlungsoptionen das Feld für Gutscheine. Gib den Code ein und tippe auf „Prüfen“. Am iPhone führt der Weg über die Bezahlmethoden, auf Android über die Frage nach einem Gutschein oder Coupon.</p>'],
      ['bedingungen', 'Wenn der Code nicht angenommen wird', '<p>Für KAFFEE5 liegen uns zurzeit keine verlässlichen Angaben zu einem Mindestbetrag, einer Kontobeschränkung oder einem Enddatum vor. Ein zusätzlicher Artikel im Warenkorb löst das Problem daher nicht unbedingt. Vergleiche vor dem Abschicken die Summe inklusive Service- und Lieferkosten.</p>'],
      ['quelle', 'So haben wir geprüft', '<p>Wir haben das öffentliche Menü mit der <a href="https://www.lieferando.at/kundenservice/artikel/wie-lose-ich-einen-gutschein-ein" rel="noopener">Einlöseanleitung von Lieferando</a> abgeglichen. Eine Bestellung mit persönlichem Kundenkonto haben wir nicht ausgelöst.</p>'],
    ],
    faqs: [['Kann ich KAFFEE5 an der Starbucks-Kassa vorzeigen?', 'Die frühere Aktion bezog sich auf Lieferando. Für die Kassa im Café liegt uns keine Bestätigung vor.'], ['Ist der Code sicher abgelaufen?', 'Das lässt sich aus einem fehlenden Hinweis im öffentlichen Menü nicht schließen. Entscheidend ist der ausgewiesene Abzug für deine Bestellung.']],
    cardLinkLabel: 'Kosten und Einlösung ansehen',
    related: [['Gratis Kaffee in Wien', 'gratis-kaffee-wien.html'], ['Lieferando-Gutscheine und Stempelkarten', 'lieferando-neu12-12-euro-gutschein-wien.html']],
  },
  {
    slug: 'loving-hut-dog-1plus1-wien', title: 'Loving Hut Wien: 1+1 Loving Hut-dog', meta: 'Loving Hut Neubau in Wien: Einen Loving Hut-dog oder ein Menü bestellen und einen zweiten gratis erhalten. Gültig bis 31. Oktober 2026.', eyebrow: 'Veganes 1+1-Angebot Wien', headline: '1+1 Loving Hut-dog bei Loving Hut Neubau.', intro: 'Die Herbstaktion bei Loving Hut Neubau endete am 31. Oktober 2026. Als Zugabe war ein einzelner Hotdog angekündigt, kein zweites Menü.', published: '2026-10-06', publishedLabel: '6. Oktober 2026', modified: '2026-12-20', modifiedLabel: '20. Dezember 2026', expires: '2026-10-31T23:59:59+02:00', imageAlt: 'FreeFinder App mit veganen 1+1-Angeboten in Wien',
    archiveSummary: 'Loving Hut am Neubaugürtel: Warum beim Kauf eines Menüs nur der zweite Hotdog als Zugabe angekündigt war.',
    image: '/assets/current-ios/deals-home.jpg', imageWidth: 736, imageHeight: 414,
    sections: [
      ['angebot', 'Was war am Neubaugürtel dabei?', '<p>Am Neubaugürtel 38/5, 1070 Wien, war die Zugabe an den Kauf eines Loving Hut-dogs oder eines Menüs gebunden.</p>'],
      ['einloesen', 'Welche Rolle spielten die Social-Media-Konten?', '<p id="bedingungen">In den Hinweisen zur Aktion wurde das Folgen auf Instagram und TikTok genannt. Eine Einlösung vor Ort wurde nicht getestet.</p>'],
      ['quelle', 'Quelle der Ankündigung', '<p><a href="https://www.tiktok.com/@lovinghut.neubau/video/7691608749642943796" rel="noopener">TikTok-Beitrag von Loving Hut Neubau</a>.</p>'],
    ],
    faqs: [['Waren Getränke oder Beilagen doppelt dabei?', 'Nein, als zweites Produkt wurde nur der Loving Hut-dog genannt.']],
    related: [['Gratis Essen in Wien', 'gratis-essen-wien.html'], ['1+1-Aktionen in Wien', 'eins-plus-eins-wien.html']],
  },
  makeRecentDealGuide({
    slug: 'ganesha-10-euro-gutschein-50-euro-wien', title: 'Ganesha Restaurant Wien: 10 Euro Rabatt ab 50 Euro', meta: 'Ganesha Restaurant Gutschein: 10 Euro Rabatt ab 50 Euro Konsumation in Wien. Gutscheinbedingungen und Enddatum 31. Dezember 2026 prüfen.', eyebrow: 'Restaurant-Gutschein Wien', headline: '10 Euro Rabatt im Ganesha Restaurant ab 50 Euro.', intro: 'Für das Ganesha Restaurant ist ein 10-Euro-Gutschein ab 50 Euro Konsumation gelistet. Der Deal ist aktuell bis 31. Dezember 2026 angegeben.', published: '2026-10-06', modified: '2026-10-06', expires: '2026-12-31T23:59:59+01:00', imageAlt: 'FreeFinder App mit Restaurant-Gutscheinen in Wien', reviewedAt: '2026-10-26',
    offer: `<p>Der Gutschein bietet <strong>10 Euro Rabatt ab 50 Euro Konsumation</strong>. Das entspricht rechnerisch 20 Prozent Ersparnis, wenn der Mindestbetrag genau erreicht wird.</p><p>Als Standort ist die Eschenbachgasse 4, 1010 Wien, gelistet.</p>`,
    how: `<p>Die Quelle widerspricht sich: Die Bedingungen nennen ausschließlich Konsumation im Restaurant, die Einlöseanleitung dagegen Lieferung und einen Code vom Lieferfahrer. Eine Lieferberechtigung oder ein eindeutig geklärter Ablauf im Lokal ist damit nicht bestätigt.</p><ol><li>Die <a href="https://www.gutschein.at/ganesha-restaurant/10-euro-gutschein" rel="noopener">Original-Gutscheinseite für Ganesha</a> am Smartphone öffnen.</li><li>Den widersprüchlichen Einlöseweg vor der Bestellung mit dem Restaurant klären.</li><li>Erst nach dieser Klärung die auf Gutschein.at verlangte Smartphone-Authentifizierung durchführen und den Original-Gutschein dem zuständigen Personal vorzeigen.</li><li>Erst beim Personal auf der Original-Gutscheinseite auf „Einlösen“ oder auf das Gutscheinbild tippen.</li><li>Den vom Personal genannten Einlösecode auf der Original-Gutscheinseite eingeben.</li><li>Die dort angezeigte grüne Bestätigung dem Personal vorzeigen und den Abzug auf dem Bon kontrollieren.</li></ol><p>Der Code vom Personal ist kein öffentlicher Rabattcode. Dieser Artikel und FreeFinder ersetzen den authentifizierten Original-Gutschein nicht.</p>`,
    conditions: `<p>Der Gutschein ist bis <strong>31. Dezember 2026</strong> für die Konsumation im Restaurant gelistet. Es gilt höchstens <strong>ein Gutschein je Person und Bestellung</strong>; keine Barauszahlung. Wegen der abweichenden Lieferanleitung muss der konkrete Einlöseweg vor einer Bestellung mit dem Lokal geklärt werden.</p>`,
    source: `<p>Quelle ist die <a href="https://www.gutschein.at/ganesha-restaurant/10-euro-gutschein" rel="noopener">Ganesha-Gutscheinseite bei Gutschein.at</a>. Bedingungen und widersprüchliche Einlöseanleitung am 26. Oktober 2026 abgeglichen. Keine Einlösung durchgeführt; der Widerspruch bleibt offen.</p>`,
    faqs: [['Wie viel Rabatt gibt es bei Ganesha?', '10 Euro ab 50 Euro Konsumation.'], ['Wo ist das Restaurant?', 'Eschenbachgasse 4, 1010 Wien.'], ['Wie lange gilt der Gutschein?', 'Bis 31. Dezember 2026 laut aktuellem Eintrag.']], related: [['Restaurant-Gutscheine in Wien', 'restaurant-gutscheine-wien.html'], ['Gutscheine in Wien', 'gutscheine-wien.html']],
  }),
];

function quickDeal(guide) {
  const reviewed = guide.quickFacts || dealGuides.find(item => item.slug === guide.slug);
  if (!reviewed?.what) return '';
  return `<section class="article-note" data-guide-reviewed="${escapeHtml(reviewed.reviewedAt)}" aria-label="Deal auf einen Blick">
    <h2>Dein Deal auf einen Blick</h2>
    <dl>${[['Was', reviewed.what], ['Wo', reviewed.where], ['Wann', reviewed.when], ['So geht es', reviewed.how]].map(([key, value]) => `<dt><strong>${key}</strong></dt><dd>${escapeHtml(value)}</dd>`).join('')}</dl>
    <p><a href="${escapeHtml(reviewed.sourceUrl)}" rel="noopener" data-track="deal_outbound">Angebot und Bedingungen bei IKEA öffnen →</a></p>
    <p>Quelle geprüft: ${escapeHtml(reviewed.reviewedAt)}. Verfügbarkeit vor dem Besuch beim Anbieter prüfen.</p>
  </section>`;
}
const PUBLISHED = '2026-08-17';
const PUBLISHED_LABEL = '17. August 2026';

const historicalGuides = [...editorialGuides, ...timelyGuides, ...recentDealGuides, ...[
  {
    slug: 'leopoldstadt-1020-wien-angebote', topic: 'freizeit', refreshCard: true,
    title: 'Leopoldstadt 1020: Prater zu zweit und Augarten gratis',
    meta: 'Deals und Gratis-Tipps in 1020 Wien: Riesenrad 1+1, Kebab mit Getränk um 5 € sowie kostenlos in den Prater und Augarten. Mit Bedingungen und Adressen.',
    eyebrow: 'Grätzl-Guide · 1020 Wien · Leopoldstadt',
    headline: 'Was kostet ein Tag zu zweit im Prater?',
    intro: 'Im Augarten schließt das Tor im Winter schon am späten Nachmittag. Am Riesenradplatz könnt ihr danach noch ohne Eintritt durch den Wurstelprater gehen.',
    published: '2026-12-03', publishedLabel: '3. Dezember 2026', modified: '2026-12-27', modifiedLabel: '27. Dezember 2026',
    cardLinkLabel: 'Prater-Gutscheine und Gratis-Tipps ansehen',
    image: '/assets/blog/photos/riesenrad.jpg', imageWidth: 1200, imageHeight: 630, imageAlt: 'Symbolfoto: Riesenrad mit roten Kabinen',
    sections: [
      ['deals', 'Gutscheine und günstiges Essen in 1020 Wien', `
        <h3>Wiener Riesenrad: 1+1 zum Vollpreis</h3>
        <p>Am <strong>Riesenradplatz 1, 1020 Wien</strong>, gilt der <a href="https://www.gutschein.at/wiener-riesenrad/1-plus-1-fahrt-gratis" rel="noopener">Smartphone-Gutschein fürs Riesenrad</a> laut Gutscheinseite bis <strong>30. September 2027</strong>. Eine Fahrt zum Vollpreis bezahlen, die zweite mit Gutschein dazubekommen. Nicht mit anderen Aktionen kombinierbar; pro Person kann nur ein Gutschein eingelöst werden. Zeig ihn vor dem Kauf an der Kassa. Die <a href="https://wienerriesenrad.com/" rel="noopener">betrieblichen Öffnungszeiten</a> für den gewünschten Tag prüfen.</p>
        <h3>Abra Kebapra: Kebab plus Getränk um 5 €</h3>
        <p>Direkt beim U1-Aufgang an der <strong>Vorgartenstraße 144, 1020 Wien</strong>, kündigt <a href="https://www.instagram.com/p/DgVZeXSoixf/embed/captioned/" rel="noopener">Abra Kebapra im Originalbeitrag</a> einen Kebab nach Wahl mit entweder Pepsi oder Ayran um insgesamt 5 € an. Kein festes Enddatum genannt: vor dem Kauf bestätigen lassen. Der Preis ist nicht für Lieferbestellungen belegt. Details stehen im <a href="abra-kebapra-kebab-getraenk-5-euro-wien.html">Kebab-Guide für die Vorgartenstraße</a>.</p>
        <h3>Burger King im Prater: Crispy Chicken 1+1</h3>
        <p>Für die Filiale <strong>Straße des 1. Mai 114, 1020 Wien</strong>, nennt <a href="https://www.gutschein.at/burger-king/1-plus-1-crispy-chicken-gratis" rel="noopener">Gutschein.at</a> zwei Crispy Chicken zum Preis von einem bis <strong>31. Dezember 2026</strong>. Gutschein am Smartphone vorzeigen; den Einlösecode erhältst du vom Personal. Keine Kombination mit anderen Aktionen. Beilage und Getränk sind nicht als Teil des Coupons ausgewiesen.</p>
        <p>Quellenstand: <time datetime="2026-12-03">3. Dezember 2026</time>. Die Angebote wurden online abgeglichen, nicht eingelöst.</p>`],
      ['gratis', 'Gratis in der Leopoldstadt: Prater und Augarten', `
        <p>Besuchsinfos online geprüft am <time datetime="2026-12-27">27. Dezember 2026</time>.</p>
        <h3>Wurstelprater ohne Fahrkarte</h3>
        <p>Der <a href="https://www.praterwien.com/faq/" rel="noopener">Eintritt ins Gelände des Wurstelpraters</a> ist kostenlos; das Areal ist rund um die Uhr zugänglich. Du kannst vom Riesenradplatz durch den Prater spazieren, ohne etwas zu kaufen. Vom 1. November bis 14. März hängt der Betrieb vieler Fahrgeschäfte vom Wetter ab. Das Riesenrad hat einen eigenen Fahrplan. Wenn ihr noch etwas anderes ausprobieren wollt, nehmt Bargeld mit. Am Riesenrad könnt ihr mit Karte zahlen, an vielen kleineren Fahrgeschäften nur bar.</p>
        <h3>Winterspaziergang im Augarten</h3>
        <p>Auch der Augarten ist ohne Eintritt zugänglich. Für November bis Februar nennen die <a href="https://www.bundesgaerten.at/augarten/oeffnungszeiten.html" rel="noopener">Österreichischen Bundesgärten</a> regulär <strong>7:00 bis 17:30 Uhr</strong>. Bei Schneefall kann sich die Öffnung bis 8 Uhr verschieben. Mit Hund bleibt ihr im Augarten auf den Wegen und führt ihn an der Leine. Auch im Wurstelprater gilt Leinenpflicht.</p>`],
      ['planen', 'Erst in den Augarten, dann zum Riesenrad', `
        <p>Wer beide Parks sehen will, beginnt vor 17:30 Uhr im Augarten. Im Prater kostet der Spaziergang nichts, die Fahrt zu zweit mit dem Gutschein einen Vollpreis. Zwei Kebab-Kombis an der Vorgartenstraße kosten zusammen 10 €, falls das Lokal die Aktion noch anbietet.</p>`],
    ],
    faqs: [
      ['Ist der Eintritt in den Wiener Prater gratis?', 'Ja, das Gelände des Wurstelpraters ist frei zugänglich. Fahrgeschäfte und andere Einzelleistungen kosten separat.'],
      ['Wie lange ist der 1+1-Gutschein für das Wiener Riesenrad gelistet?', 'Die Gutscheinseite nennt den 30. September 2027 als Ende. Er gilt auf den Vollpreis während der betrieblichen Öffnungszeiten, nicht zusammen mit anderen Aktionen.'],
    ],
    related: [['Weitere Deals nach Bezirk', '/angebote-wien-heute.html#angebote'], ['Detailguide zum Riesenrad-Gutschein', 'wiener-riesenrad-1plus1-gutschein.html'], ['Alte Donau und Angebote in 1220 Wien', 'donaustadt-1220-wien-angebote.html'], ['Gratis-Tipps fürs Wochenende', 'gratis-wien-wochenende.html']],
  },
  {
    slug: 'rudolfsheim-fuenfhaus-1150-wien-angebote', topic: 'essen', refreshCard: true,
    title: 'Rudolfsheim-Fünfhaus 1150: IKEA oder Viet Soup?',
    meta: '1150 Wien: IKEA-Gutschein am Westbahnhof, Geburtstagsrabatt bei Viet Soup und gratis ins Bezirksmuseum und in den Auer-Welsbach-Park.',
    eyebrow: 'Grätzl-Guide · 1150 Wien · Rudolfsheim-Fünfhaus',
    headline: 'Essen und Einkaufen in 1150: Was kosten beide Varianten?',
    intro: 'Zweimal taucht die Zahl 50 € auf. Bei IKEA zählt der Warenkorb nach dem Essen, bei Viet Soup die Rechnung beim Geburtstagsbesuch.',
    published: '2026-12-03', publishedLabel: '3. Dezember 2026', modified: '2026-12-27', modifiedLabel: '27. Dezember 2026',
    cardLinkLabel: 'Westbahnhof-Gutscheine und Gratis-Tipps ansehen',
    image: '/assets/blog/photos/restaurant.jpg', imageWidth: 1200, imageHeight: 630, imageAlt: 'Symbolfoto: Gedeckter Restauranttisch',
    sections: [
      ['deals', 'Gutscheine in 1150 Wien: Einkauf und Geburtstag', `
        <h3>IKEA Westbahnhof: 10 € Einkaufsgutschein nach dem Essen</h3>
        <p>Im Schwedischen Restaurant am <strong>Europaplatz 1, 1150 Wien</strong>, listet <a href="https://www.ikea.com/at/de/stores/wien-westbahnhof/ikea-wien-westbahnhof-angebote-pub1aba7a60/" rel="noopener">IKEA</a> bis <strong>31. Dezember 2026</strong> Montag bis Samstag einen 10-€-Gutschein ab 10 € Konsumation. Er gilt nur <strong>am selben Tag</strong> für einen Einkauf ab 50 € im Einrichtungshaus. Das ist ein Einkaufsgutschein, keine Barauszahlung und kein Gratisessen ohne Einkauf. Vor der Anfahrt die Sonderöffnungszeiten prüfen. Beispiele und Einlösung im <a href="ikea-westbahnhof-10-euro-gutschein-restaurant-wien.html">Westbahnhof-Gutschein-Guide</a>.</p>
        <h3>Viet Soup: 20 € Rabatt zur Geburtstagsfeier</h3>
        <p>Beim Viet Soup in der <strong>Märzstraße 108, 1150 Wien</strong>, nennt die <a href="https://vietsoup.at/" rel="noopener">offizielle Website</a> am <time datetime="2026-12-14">14. Dezember 2026</time> <strong>20 € Geburtstagsrabatt ab einer Rechnung von 50 €</strong>. Der Vorteil gilt im Restaurant; reserviere rechtzeitig einen Tisch. Ein genaues Zeitfenster rund um den Geburtstag, Nachweis und weitere Bedingungen sind dort nicht ausgewiesen und müssen bei der Reservierung bestätigt werden. Der <a href="geburtstag-gratis-wien.html#vietsoup">Geburtstagsguide</a> erklärt, wie du die tatsächlichen Kosten einordnest.</p>
        <p>Die IKEA-Angaben wurden am <time datetime="2026-12-03">3. Dezember 2026</time> geprüft, Viet Soup wurde am <time datetime="2026-12-14">14. Dezember 2026</time> aktualisiert. Die Rabatte setzen unterschiedliche Käufe voraus: Möbelhaus-Einkauf am selben Tag oder Restaurantrechnung zur Geburtstagsfeier.</p>`],
      ['gratis', 'Gratis in Rudolfsheim-Fünfhaus: Museum und Park', `
        <p>Besuchsinfos online geprüft am <time datetime="2026-12-27">27. Dezember 2026</time>.</p>
        <h3>Bezirksmuseum Rudolfsheim-Fünfhaus</h3>
        <p>Das <a href="https://www.bezirksmuseum.at/museum/rudolfsheim-fuenfhaus/" rel="noopener">Bezirksmuseum in der Rosinagasse 4</a> hat freien Eintritt. Regulär geöffnet am Montag <strong>17 bis 19 Uhr</strong> und Freitag <strong>15:30 bis 17:30 Uhr</strong>. In den Schulferien und an Feiertagen geschlossen. Über das Amtshaus kommt ihr barrierefrei ins Museum. Die Linien 52 und 60 halten an der Staglgasse. Weitere Wege und Schließtage findet ihr in der <a href="https://www.bezirksmuseum.at/besuchen/oeffnungszeiten-und-kontakt/" rel="noopener">offiziellen Übersicht</a>.</p>
        <p>Wer sich für den Arbeitsalltag im alten Fünfhaus interessiert, kann hier eine Stechuhr der Firma Bally und ein Gästebuch des Einküchenhauses entdecken. In der Bibliotheksecke zeigt die Galerie 15 wechselnde Foto- und Kunstausstellungen.</p>
        <h3>Auer-Welsbach-Park</h3>
        <p>Für eine kostenlose Runde im Grünen bietet sich der <a href="https://www.wien.gv.at/freizeit/auer-welsbach-park" rel="noopener">Auer-Welsbach-Park</a> im 15. Bezirk an. Sucht die beiden Tonfiguren „Sarah“ und „Johanna“ von Charlotte Seidl. Sie markieren die Stadtwildnis auf dem Gelände eines ehemaligen Kinderfreibads. Wer lieber spielt, kann Bocciakugeln oder Tischtennisschläger und einen Ball mitnehmen.</p>`],
      ['planen', 'Zwei Rechnungen, zwei verschiedene Ergebnisse', `
        <p><strong>Westbahnhof:</strong> 10 € fürs Essen plus 50 € für Möbel oder andere berechtigte Artikel minus 10 € Gutschein ergeben 50 € Gesamtausgabe.</p><p><strong>Märzstraße:</strong> Bei einer berechtigten Geburtstagsrechnung von 50 € zahlst du 30 €. Lass dir das Zeitfenster vor der Reservierung bestätigen.</p>`],
    ],
    faqs: [
      ['Kann ich den IKEA-Gutschein am Westbahnhof später verwenden?', 'Nein. Die veröffentlichte Aktion nennt denselben Tag und mindestens 50 € Einkaufswert im Einrichtungshaus. Den Gutschein erhältst du ab 10 € Konsumation im Schwedischen Restaurant.'],
      ['Was kann man in 1150 Wien kostenlos machen?', 'Der Auer-Welsbach-Park ist frei zugänglich. Das Bezirksmuseum in der Rosinagasse 4 hat zu seinen Öffnungszeiten freien Eintritt.'],
    ],
    related: [['Weitere Deals nach Bezirk', '/angebote-wien-heute.html#angebote'], ['Günstiger Döner in Wien nach Bezirk', 'guenstig-doener-wien.html'], ['Gratis und günstig in Neubau', 'neubau-1070-wien-gratis-guenstig.html'], ['Geburtstag gratis in Wien', 'geburtstag-gratis-wien.html#adressen']],
  },
  {
    slug: 'donaustadt-1220-wien-angebote', topic: 'essen', refreshCard: true,
    title: 'Donaustadt 1220: Frühstück in Kagran und Alte Donau',
    meta: 'Deals in 1220 Wien: 1+1-Schnitzel in Süßenbrunn, IKEA-Frühstück um 1 € und kostenlose Ziele an der Alten Donau und am Kagraner Platz.',
    eyebrow: 'Grätzl-Guide · 1220 Wien · Donaustadt',
    headline: 'Vom Frühstück in Kagran an die Alte Donau',
    intro: 'Das Frühstück bei IKEA Wien Nord endet an Aktionstagen um 10:30 Uhr. Danach bleibt Zeit für den Uferweg oder das Bezirksmuseum am Kagraner Platz.',
    published: '2026-12-03', publishedLabel: '3. Dezember 2026', modified: '2026-12-27', modifiedLabel: '27. Dezember 2026',
    cardLinkLabel: 'Donaustadt-Deals und Gratis-Ziele ansehen',
    image: '/assets/blog/photos/schnitzel.jpg', imageWidth: 1200, imageHeight: 630, imageAlt: 'Symbolfoto: Paniertes Schnitzel mit Zitrone',
    sections: [
      ['deals', 'Günstig und 1+1 essen in 1220 Wien', `
        <h3>Alleewirt in Süßenbrunn: Schnitzel 1+1</h3>
        <p>Beim Alleewirt in der <strong>Weingartenallee 22, 1220 Wien</strong>, gibt es mit dem <a href="https://www.gutschein.at/alleewirt/1-plus-1-schnitzel-gratis" rel="noopener">Smartphone-Gutschein</a> zwei Schnitzelportionen zum Preis von einer. Bis <strong>31. Dezember 2026</strong>, nur beim Essen im Restaurant, nicht mit anderen Aktionen. Zeig den Gutschein vor der Bestellung. Die Seite nennt warme Küche bis 19:30 Uhr, aber keinen festen Preis oder eine bestimmte Fleischsorte. Mehr zur Einlösung steht im <a href="alleewirt-schnitzel-1plus1-wien.html">Alleewirt-Guide</a>.</p>
        <h3>IKEA Wien Nord: Frühstück für 1 €</h3>
        <p>Im Restaurant an der <strong>Sverigestraße 1A, 1220 Wien</strong>, listet <a href="https://www.ikea.com/at/de/stores/wien-nord/" rel="noopener">IKEA Wien Nord</a> das Frühstück um 1 € statt 2,99 €, freitags und samstags von Restaurantöffnung bis <strong>10:30 Uhr</strong>. Verlängert bis <strong>2. Jänner 2027</strong>, solange der Vorrat reicht. Regulärer Start: Freitag 9:00 Uhr, Samstag 8:30 Uhr. An den laut Standortseite geschlossenen Tagen <strong>25. und 26. Dezember sowie 1. Jänner</strong> fällt die Aktion aus. Weitere Details im <a href="ikea-1-euro-fruehstueck-wien.html">IKEA-Frühstücksguide</a>.</p>
        <p>Die Angebotsbedingungen wurden am <time datetime="2026-12-03">3. Dezember 2026</time> bei IKEA und auf der Gutscheinseite nachgelesen. Preise für Extras und Verfügbarkeit vor dem Besuch abgleichen.</p>`],
      ['gratis', 'Gratis in der Donaustadt: Alte Donau und Kagran', `
        <p>Besuchsinfos online geprüft am <time datetime="2026-12-27">27. Dezember 2026</time>.</p>
        <h3>ArbeiterInnenstrand an der Alten Donau</h3>
        <p>Der <a href="https://www.wien.gv.at/freizeit/arbeiterinnenstrand" rel="noopener">ArbeiterInnenstrand</a> ist laut Stadt Wien kostenlos zugänglich. Von der U1-Station Alte Donau sind es etwa 13 Minuten zu Fuß. Für die Anreise im Winter ist der Fußweg von der U1 besonders praktisch. Die Stadt listet auch den Bus 20B, doch laut <a href="https://www.wienerlinien.at/de/fahrplaene" rel="noopener">Fahrplan der Wiener Linien</a> fährt er vom 14. September 2026 bis 14. Mai 2027 nicht. Die nächste von der Stadt genannte Alternative ist der 20A bis Wildbadgasse. Zwischen den Schilfflächen gibt es kleine Zugänge zum Wasser, an Land Holztische und Bänke. Das benachbarte Strandbad Alte Donau hat eine eigene Kassa.</p>
        <h3>Bezirksmuseum Donaustadt am Kagraner Platz</h3>
        <p>Im <a href="https://www.bezirksmuseum.at/museum/donaustadt/" rel="noopener">Bezirksmuseum</a>, <strong>Kagraner Platz 53–54, 1220 Wien</strong>, ist der Eintritt frei. Die <a href="https://www.bezirksmuseum.at/besuchen/oeffnungszeiten-und-kontakt/" rel="noopener">Besuchsübersicht</a> nennt Dienstag <strong>9 bis 12 Uhr</strong> und Freitag <strong>14 bis 16 Uhr</strong>. In den Schulferien sowie an Feier- und Fenstertagen bleibt das Museum geschlossen. Von der U1-Station Kagraner Platz geht es zum alten Spritzenhaus der Feuerwehr und zur ehemaligen Dampftramway-Station. Wer den Ausflug mit dem Alleewirt verbindet, kann hier die frühere Kirchenuhr von Süßenbrunn suchen.</p>`],
      ['planen', 'Zwischen Weihnachten und Neujahr: Wann lohnt sich der Weg?', `
        <p>Am 25. und 26. Dezember sowie am 1. Jänner fällt das Frühstück aus. Für diese Tage bietet sich der Spaziergang am ArbeiterInnenstrand an. Der letzte angekündigte Frühstückstermin ist Samstag, der 2. Jänner 2027, solange der Vorrat reicht.</p>`],
    ],
    faqs: [
      ['Wo gibt es 1+1-Schnitzel in der Donaustadt?', 'Beim Alleewirt in Süßenbrunn, Weingartenallee 22, mit Smartphone-Gutschein bis 31. Dezember 2026 und nur beim Essen im Restaurant.'],
      ['Wo kann man in 1220 Wien gratis etwas unternehmen?', 'Der ArbeiterInnenstrand an der Alten Donau ist kostenlos zugänglich. Das Bezirksmuseum am Kagraner Platz hat zu seinen Öffnungszeiten freien Eintritt.'],
    ],
    related: [['Weitere Deals nach Bezirk', '/angebote-wien-heute.html#angebote'], ['Frühstück unter 10 € in Wien', 'guenstig-fruehstuecken-wien.html'], ['Prater und Gratis-Tipps in der Leopoldstadt', 'leopoldstadt-1020-wien-angebote.html'], ['Gratis-Tipps fürs Wochenende', 'gratis-wien-wochenende.html']],
  },
  {
    slug: 'neubau-1070-wien-gratis-guenstig', topic: 'freizeit', refreshCard: true,
    title: 'Neubau 1070: Spittelberg und Mittagessen unter 7 €',
    meta: 'Vier Tipps für Wien-Neubau: gratis ins Bezirksmuseum und in die MQ-Höfe, Leberkäsweckerl um 4,50 € und Linsensuppe um 6,40 €. Mit Adressen und Zeiten.',
    eyebrow: 'Grätzl-Guide · 1070 Wien · Neubau',
    headline: 'Ein Samstag zwischen Spittelberg und Neubaugasse',
    intro: 'Im Amerlinghaus beginnt die Runde mit Bezirksgeschichte, im MuseumsQuartier geht es durch die Höfe. Für den Imbiss danach reichen pro Person sieben Euro.',
    published: '2026-12-03', publishedLabel: '3. Dezember 2026', modified: '2026-12-27', modifiedLabel: '27. Dezember 2026',
    cardLinkLabel: 'Adressen und Preise in Neubau ansehen',
    image: '/assets/blog/photos/city.jpg', imageWidth: 1200, imageHeight: 630, imageAlt: 'Symbolfoto: Stadtspaziergang zwischen historischen Gebäuden',
    sections: [
      ['gratis', 'Gratis in 1070 Wien: Spittelberg und MuseumsQuartier', `
        <p>Besuchsinfos online geprüft am <time datetime="2026-12-27">27. Dezember 2026</time>.</p>
        <h3>Bezirksmuseum Neubau: gratis im Amerlinghaus</h3>
        <p>In der <strong>Stiftgasse 8, 1070 Wien</strong>, erzählt das <a href="https://www.bezirksmuseum.at/museum/neubau/" rel="noopener">Bezirksmuseum Neubau</a> die Geschichte des Grätzls. Im dritten Raum steht die alte Verkaufstheke der Farbenhandlung Somogyi aus der Burggasse. Die Straßenbahn 49 hält an der Stiftgasse. Eintritt frei. Die <a href="https://www.bezirksmuseum.at/besuchen/oeffnungszeiten-und-kontakt/" rel="noopener">Bezirksmuseen</a> geben Mittwoch <strong>17 bis 19 Uhr</strong> und Samstag <strong>10 bis 13 Uhr</strong> an. In den Schulferien und an Feiertagen bleibt das Museum geschlossen. Der Zugang ist nicht barrierefrei.</p>
        <h3>MuseumsQuartier: kostenlos in die Höfe</h3>
        <p>Die Höfe am <strong>Museumsplatz 1, 1070 Wien</strong>, kannst du <a href="https://www.mqw.at/de/besuch/offnungszeiten/" rel="noopener">rund um die Uhr ohne Ticket</a> besuchen. Auch abends und an Feiertagen sind die Durchgänge und Sitzbereiche offen. Für die Aussichtsterrasse MQ Libelle gilt von November bis Februar eine Winterpause. Wenn ihr mit Kindern unterwegs seid, findet ihr neben der Buchhandlung Walther König ein öffentliches WC. Laut MQ ist es von 8 Uhr bis 2 Uhr nachts geöffnet. Für Ausstellungen und Veranstaltungen gelten eigene Einlassregeln.</p>`],
      ['essen', 'Günstig essen in Neubau: zwei Adressen unter 10 €', `
        <ul><li><strong>4,50 € für ein Leberkäsweckerl:</strong> Bei Leitenbauer, Neubaugasse 71, steht Leberkäs im Bürliweckerl auf der <a href="https://leitenbauer.wien/speisekarte/" rel="noopener">Speisekarte</a>. Die Adresse eignet sich für einen Imbiss am Nachmittag; laut Anbieter ist sonntags geschlossen.</li>
        <li><strong>6,40 € für eine rote Linsensuppe:</strong> Das caffè latte in der Neubaugasse 39 listet die vegane Suppe auf der <a href="https://caffelatte.at/speisekarte/" rel="noopener">Speisekarte</a> und bietet Speisen auch zum Mitnehmen an. Der Preis gilt für die Suppe, nicht für ein Menü mit Getränk.</li></ul>
        <p>Das sind regulär gelistete Kartenpreise, keine 1+1-Angebote. Preise und Feiertagszeiten vor dem Besuch abgleichen.</p>`],
      ['eins-plus-eins', 'Gibt es 1+1-Essen in 1070 Wien?', `
        <p>Beim Quellencheck am <time datetime="2026-12-03">3. Dezember 2026</time> konnten wir für Neubau kein aktuelles 1+1-Essen mit bestätigter Adresse und Einlösebedingung finden. Ein Liefergutschein ab Mindestbestellwert ist etwas anderes als zwei Essen zum Preis von einem. Schau im <a href="/angebote-wien-heute.html#angebote">Bezirksfilter der aktuellen Wien-Angebote</a> nach neuen Treffern oder im <a href="favoriten-1100-wien-angebote.html#eins-plus-eins">1+1-Guide für Favoriten</a> nach bestätigten Alternativen.</p>`],
      ['runde', 'Eine Runde für zwei mit 10,90 € fürs Essen', `
        <p>Beginnt am Samstag vor 13 Uhr im Amerlinghaus. In den Schulferien oder an einem Feiertag startet ihr gleich im MuseumsQuartier. Wer danach in der Neubaugasse ein Weckerl und eine Suppe an den beiden Adressen holt, gibt zusammen 10,90 € aus.</p>`],
    ],
    faqs: [
      ['Was kann man in Wien-Neubau gratis machen?', 'Die Höfe des MuseumsQuartiers sind ohne Eintritt zugänglich. Das Bezirksmuseum Neubau hat freien Eintritt zu seinen Öffnungszeiten, außer in den Schulferien und an Feiertagen.'],
      ['Wo kann ich in 1070 Wien für unter 10 € essen?', 'Leitenbauer listet Leberkäs im Bürliweckerl um 4,50 €. Im caffè latte kostet die gelistete rote Linsensuppe 6,40 €. Das sind die am 3. Dezember 2026 geprüften Kartenpreise.'],
    ],
    related: [['Aktuelle Angebote nach Bezirk', '/angebote-wien-heute.html#angebote'], ['Grätzl-Guide für Favoriten', 'favoriten-1100-wien-angebote.html'], ['Gratis-Tipps fürs Wochenende', 'gratis-wien-wochenende.html'], ['Gratis-Geburtstagsgeschenke in Wien', 'geburtstag-gratis-wien.html#adressen']],
  },
  {
    slug: 'favoriten-1100-wien-angebote', topic: 'essen', refreshCard: true,
    title: 'Favoriten 1100: Pizza 1+1 und ein Nachmittag in Oberlaa',
    meta: '1+1-Essen in Wien-Favoriten: Pizza zur Abholung und Crispy Chicken am Hauptbahnhof. Dazu kostenlose Ziele in Oberlaa und Alaudagasse.',
    eyebrow: 'Grätzl-Guide · 1100 Wien · Favoriten',
    headline: 'Ein Donnerstag in Favoriten: Oberlaa und Alaudagasse',
    intro: 'Für einen Ausflug am Donnerstag zählt die Reihenfolge: Im Winter schließt der Kurpark eine Stunde früher als das Bezirksmuseum. Bei der Pizza zählt der Bestellweg.',
    published: '2026-12-03', publishedLabel: '3. Dezember 2026', modified: '2026-12-27', modifiedLabel: '27. Dezember 2026',
    cardLinkLabel: '1+1-Bedingungen und Gratis-Tipps ansehen',
    image: '/assets/blog/photos/pizza.jpg', imageWidth: 1200, imageHeight: 630, imageAlt: 'Symbolfoto: Neapolitanische Pizza',
    sections: [
      ['eins-plus-eins', '1+1-Essen in 1100 Wien: zwei Angebote im Vergleich', `
        <h3>DCIP Bistro: Pizza 1+1 in der Hintschiggasse</h3>
        <p>Bei telefonischer Bestellung zur Abholung in der <strong>Hintschiggasse 1, 1100 Wien</strong>, bekommst du zur bezahlten neapolitanischen Pizza eine gleich teure oder günstigere zweite Pizza. Laut <a href="https://www.instagram.com/p/DgaaIoeiAls/" rel="noopener">Anbieterankündigung</a> läuft die Aktion bis <strong>31. Jänner 2027</strong>, nicht für Lieferung und nicht mit anderen Rabatten. Im <a href="dcip-bistro-pizza-1plus1-wien-favoriten.html">DCIP-Guide</a> stehen Telefonnummer und angekündigte Abholzeiten.</p>
        <h3>Burger King: Crispy Chicken 1+1 am Hauptbahnhof</h3>
        <p>Der <a href="https://www.gutschein.at/burger-king/1-plus-1-crispy-chicken-gratis" rel="noopener">Smartphone-Gutschein</a> gilt laut Gutscheinseite bis <strong>31. Dezember 2026</strong>, in Favoriten am Hauptbahnhof auf Ebene 0 beim Infopoint. Er umfasst zwei Crispy Chicken zum Preis von einem, kein Menü mit Getränk und Beilage. Den Gutschein an der Kassa ankündigen und erst mit dem Code des Personals einlösen.</p>
        <p>Beide Aktionen haben Kaufpflicht. Couponbedingungen und Standort am <time datetime="2026-12-03">3. Dezember 2026</time> abgeglichen. Die Übersicht der <a href="/angebote-wien-heute.html#angebote">aktuellen Wiener Angebote</a> zeigt weitere 1+1-Treffer, wenn sie in der Web-Auswahl verfügbar sind.</p>`],
      ['gratis', 'Gratis in Favoriten: Kurpark Oberlaa und Bezirksmuseum', `
        <p>Besuchsinfos online geprüft am <time datetime="2026-12-27">27. Dezember 2026</time>.</p>
        <h3>Kurpark Oberlaa: Spaziergang ohne Eintritt</h3>
        <p>Der öffentliche <a href="https://www.wien.gv.at/freizeit/oberlaa-kurpark" rel="noopener">Kurpark Oberlaa</a> ist von November bis Jänner von <strong>6 bis 18 Uhr</strong> geöffnet. Für eine Runde mit Kindern könnt ihr auf dem Übersichtsplan der Stadt den rollstuhltauglichen Spielplatz oder die zehn Meter hohe Pendelschaukel suchen. Packt Schachfiguren oder Spielsteine für Mühle ein, wenn ihr die Spieltische nutzen wollt. Der Besuch der Therme nebenan kostet extra.</p>
        <h3>Bezirksmuseum Favoriten an der Alaudagasse</h3>
        <p>Der <a href="https://www.bezirksmuseum.at/besuchen/oeffnungszeiten-und-kontakt/" rel="noopener">kostenlose Museumsbesuch</a> in der <strong>Ada-Christen-Gasse 2b, 1100 Wien</strong>, ist laut Bezirksmuseen donnerstags von <strong>16 bis 19 Uhr</strong> möglich, nicht in den Schulferien oder an Feiertagen. Das Museum ist barrierefrei zugänglich. Die nächste U1-Station ist Alaudagasse. Auf der <a href="https://www.bezirksmuseum.at/museum/favoriten/" rel="noopener">Seite des Bezirksmuseums</a> seht ihr ein erhaltenes Klassenzimmer aus Favoriten. Wer mit einer Schulklasse kommen will, sollte die Umgestaltung einplanen. Das Museum kündigt Schulführungen erst wieder ab Frühjahr 2027 an.</p>`],
      ['planen', 'Donnerstag: zuerst in den Kurpark, dann ins Museum', `
        <p>Geht am Nachmittag in den Kurpark Oberlaa und plant den Weg zur U1-Station Alaudagasse so, dass vor 19 Uhr noch Zeit fürs Museum bleibt. In den Schulferien und an Feiertagen entfällt dieser zweite Stopp. Wer danach Pizza abholen will, ruft vor der Fahrt in die Hintschiggasse beim Bistro an.</p>`],
    ],
    faqs: [
      ['Wo gibt es 1+1-Essen in 1100 Wien?', 'DCIP Bistro kündigt Pizza 1+1 zur Abholung bis 31. Jänner 2027 an. Für Crispy Chicken am Hauptbahnhof ist ein Smartphone-Gutschein bis 31. Dezember 2026 gelistet. Bedingungen und Standort vor dem Bestellen prüfen.'],
      ['Was kann man in Favoriten kostenlos machen?', 'Der Kurpark Oberlaa ist kostenlos zugänglich. Das Bezirksmuseum Favoriten an der Ada-Christen-Gasse 2b hat freien Eintritt zu seinen Öffnungszeiten.'],
    ],
    related: [['Aktuelle Angebote nach Bezirk', '/angebote-wien-heute.html#angebote'], ['Günstig essen in Favoriten', 'guenstig-essen-wien.html#1100'], ['Grätzl-Guide für Neubau', 'neubau-1070-wien-gratis-guenstig.html'], ['Gratis-Geburtstagsgeschenke in Wien', 'geburtstag-gratis-wien.html#adressen']],
  },
  {
    slug: 'guenstig-essen-wien',
    title: 'Günstig essen in Wien: 6 Mittagessen unter 10 €',
    meta: 'Sechs Wiener Adressen fürs Mittagessen unter 10 €: Spaghetti um 9,90 €, Falafel-Dürüm um 7,50 € und mehr. Mit Preisen, Adressen und Deals nach Bezirk.',
    eyebrow: 'Essen & Trinken in Wien',
    headline: 'Günstig essen in Wien: Mittagessen unter 10 €',
    intro: 'Falafel-Dürüm um 7,50 €, Spaghetti um 9,90 € oder Leberkäs mit Beilage um 9,90 €: sechs Wiener Adressen für die Mittagspause ohne Gutschein oder App. Weiter unten findest du separat Restaurantaktionen nach Bezirk.',
    published: '2026-10-07', publishedLabel: '7. Oktober 2026', modified: '2026-12-16', modifiedLabel: '16. Dezember 2026',
    topic: 'essen', refreshCard: true, cardLinkLabel: 'Wiener Food-Guide lesen',
    image: '/assets/current-ios/deals-home.jpg', imageAvif: '/assets/current-ios/deals-home-400.avif 400w, /assets/current-ios/deals-home-736.avif 736w', imageWidth: 736, imageHeight: 414,
    imageAlt: 'Wiener Food-Angebote in der FreeFinder App',
    sections: [
      ['mittagessen-unter-10', 'Mittagessen unter 10 €: sechs Wiener Adressen', `<p>Speise- und Mittagskarten geprüft am <time datetime="2026-11-20">20. November 2026</time>, Bäckerei Martini aktualisiert am <time datetime="2026-12-16">16. Dezember 2026</time>. Die Preise gelten für die jeweils genannte Speise oder Kombination; kein Gutscheincode, keine Mitgliedschaft. Getränke und Lieferung sind nicht eingerechnet. Gerichte auf Wochenkarten können wechseln.</p>
        <ul>
          <li><strong>1010 Innere Stadt: Topf &amp; Deckel, 9,50 €.</strong> In der Schottengasse 3 gibt es die kleine Lunch-Kombi: einen kleinen Hauptgang mit kleiner Vorspeise oder Dessert. Mo–Fr 11:00–15:00 Uhr, online bis 12:00 Uhr vorbestellen. Der Preis steht im <a href="https://topfdeckel.at/schottengasse" rel="noopener">Filialshop von Topf &amp; Deckel</a>; wähle Abholung, wenn du Lieferkosten vermeiden möchtest.</li>
          <li><strong>1040 Wieden: Yamato, 8,50 €.</strong> Die Lunchkarte nennt acht Stück Vegan Roll; die California Sake Roll mit acht Stück kostet 9,50 €. Das sind einzelne Sushi-Portionen, kein mehrgängiges Menü. Wiedner Hauptstraße 66, Mo–Fr 11:00–15:30 Uhr. <a href="https://yamato.wien/" rel="noopener">Lunchkarte und Adresse bei Yamato</a></li>
          <li><strong>1050 Margareten: Bäckerei Martini, 9,90 €.</strong> Spaghetti Bolognese auf der Speisekarte der Filiale Wiedner Hauptstraße 116. <a href="https://martinibackerei.online/" rel="noopener">Speisekarte und Filiale bei Bäckerei Martini</a></li>
          <li><strong>1100 Favoriten: Gasthaus zum Buchenbeisl, ab 9,20 €.</strong> In der Karmarschgasse 50 gibt es Mo–Fr von 11:00 bis 14:00 Uhr ein wechselndes Mittagsmenü mit Suppe. In der geprüften Woche vom 16. bis 20. November stand etwa ein Schweinsschnitzel zur Wahl; für den nächsten Besuch zählt die aktuelle Karte. Zum Mitnehmen nennt das Lokal die Zeit ab 13:00 Uhr. <a href="https://buchenbeisl.at/wochenmenu" rel="noopener">Aktueller Wochenplan vom Buchenbeisl</a></li>
          <li><strong>1160 Ottakring: Liman, 7,50 €.</strong> Für ein Falafel-Dürüm nennt die Karte 7,50 €, für ein Döner-Sandwich 6,90 €. Das sind Speisekartenpreise, nicht der Gesamtpreis einer Lieferung. <a href="https://liman-zustellung.at/contact" rel="noopener">Adresse: Payergasse 2, 1160 Wien</a> · <a href="https://www.liman.wien/wp-content/uploads/2026/06/liman_speisekarte_2026.pdf" rel="noopener">Liman-Speisekarte (PDF)</a></li>
          <li><strong>1190 Döbling: Hausmannskost 19, 9,90 €.</strong> Gebackener Leberkäs mit Beilage steht um 9,90 € auf der regulären Karte. Eine Schnitzelsemmel kostet dort 4,90 €, falls ein kleineres Mittagessen reicht. Heiligenstädterstraße 183/2; sonntags geschlossen. <a href="https://www.hausmannskost19.at/index.php" rel="noopener">Reguläre Speisekarte von Hausmannskost 19</a></li>
        </ul>
        <p>Für einen günstigen Ausflug nach dem Essen gibt es die <a href="gratis-wien-wochenende.html">Gratis-Tipps fürs Wochenende in Wien</a>.</p>`],
      ['weitere-preistipps', 'Mehr Preisvergleiche für Döner und Frühstück', `<p>Vergleiche <a href="guenstig-doener-wien.html">vier günstige Döner-Adressen in Wien</a> nach Bezirk, Bestellart und veröffentlichtem Preis. Für den Morgen gibt es <a href="guenstig-fruehstuecken-wien.html">vier kleine Frühstücke bis 6,20 €</a> mit Zeiten und Hinweisen dazu, ob Kaffee dabei ist.</p><p>Zwei ältere Ankündigungen haben eigene Bedingungen und zählen nicht zur obigen Liste allgemein verfügbarer Mittagspreise:</p><ul><li><a href="smash-king-schueler-dueruem-wien-favoriten.html">Schüler-Dürüm am Viktor-Adler-Markt um 4 €</a>: beim Stand klären, wann der Tarif gilt und welcher Nachweis nötig ist.</li><li><a href="merkez-huehner-doener-getraenk-wien-favoriten.html">Hühner-Döner mit Getränk um 3,99 € bei Merkez</a>: Preis laut November-Ankündigung, ohne bestätigtes Ende. Vor dem Besuch nachfragen.</li></ul>`],
      ['bezirke', 'Wiener Angebote nach Bezirk vergleichen', `<p>Dieser Guide ist keine vollständige Liste günstiger Restaurants in Wien. Die ursprünglichen drei Beispiele wurden am 7. Oktober auf Anbieter- oder Gutscheinseiten nachgelesen. Am <strong>30. Oktober 2026</strong> ergänzte lokale App-Ankündigungen sind jeweils als solche gekennzeichnet; sie sind kein neuer Einlösungstest.</p><nav class="topic-nav" aria-label="Bezirke in diesem Guide"><a href="#1010">1010 Innere Stadt</a><a href="#1020">1020 Leopoldstadt</a><a href="#1030">1030 Landstraße</a><a href="#1060">1060 Mariahilf</a><a href="#1080">1080 Josefstadt</a><a href="#1100">1100 Favoriten</a> · <a href="#1110">1110 Simmering</a><a href="#1150">1150 Westbahnhof</a><a href="#1170">1170 Hernals</a><a href="#1180">1180 Währing</a><a href="#1210">1210 Floridsdorf</a><a href="#1220">1220 Donaustadt</a></nav><p>Die <a href="/angebote-wien-heute.html">Angebote in Wien heute</a> zeigen eine Auswahl mit bekanntem Enddatum. Bei Ankündigungen ohne feste Frist bestätige die Fortführung vor deinem Besuch.</p><p>Für Margareten vergleicht der <a href="margareten-1050-wien-angebote.html">Guide für 1050 Wien</a> Kebap und Pasta mit Munchos’ Schnitzelbox. Der neue Abschnitt trennt die 7,50-Euro-Ankündigung vom online angezeigten Boxpreis und erklärt die Bestellart.</p>`],
      ['1020', '1020 Wien: Kebab mit Getränk um 5 Euro bei Abra Kebapra', `<p>In der <strong>Vorgartenstraße 144</strong> direkt an der U1 kündigt Abra Kebapra <strong>Kebab plus Pepsi oder Ayran um 5 Euro</strong> an. Der <a href="abra-kebapra-kebab-getraenk-5-euro-wien.html">Abra-Kebapra-Guide für die Leopoldstadt</a> erklärt die Auswahl, die regulären Öffnungszeiten und den Preischeck vor der Bestellung. Händlerquelle am 1. Dezember 2026 gelesen; kein festes Enddatum veröffentlicht. Der Preis ist nicht für Lieferbestellungen bestätigt.</p>`],
      ['1170', '1170 Wien: drei Hamburger in der Burgermanufaktur', `<p>In der <strong>Hernalser Hauptstraße 149</strong> bietet die Burgermanufaktur ein Dreierpaket Hamburger um <strong>17,34 Euro bei Online-Zahlung</strong> an. Der <a href="burgermanufaktur-3-hamburger-wien-hernals.html">Burgermanufaktur-Guide für Hernals</a> erklärt den Stückpreis von 5,78 Euro, die Abholung und mögliche Lieferkosten. Kein festes Kalenderende veröffentlicht; Variante und Gesamtbetrag vor der Bestellung kontrollieren.</p>`],
      ['1180', '1180 Wien: Kaffee und Kuchen im Blumencafé', `<p>Für Währing ergänzt der am 31. Oktober 2026 recherchierte <a href="blumencafe-kaffee-kuchen-6-euro-wien.html">Blumencafé-Guide</a> eine Kaffee-und-Kuchen-Kombination für <strong>6 Euro</strong>: Gersthofer Straße 30, 1180 Wien. Werktags angekündigt, ohne festes Kalenderende. Auswahl, Uhrzeit und die Einordnung von Samstag oder Feiertagen vor dem Besuch bestätigen.</p>`],
      ['1030', '1030 Wien: Pizza bei FOOD UP zur Abholung', `<p>In der <strong>Hainburger Straße 52</strong> kündigt FOOD UP Pizza nach Wahl für <strong>7,90 Euro zur Abholung</strong> an. Ein festes Ende des Eröffnungsangebots ist nicht belegt. Die bei anderen Gerichten beworbenen Pommes und Pepsi sind bei der Pizza nicht als inklusive bestätigt.</p><p>Im <a href="food-up-pizza-790-wien-1030.html">FOOD-UP-Guide für 1030 Wien</a> stehen die getrennten Angebote und die gesicherte Händlerankündigung. Bestätige Auswahl, Aufpreise und Fortführung direkt beim Lokal.</p>`],
      ['1060', '1060 Wien: Papa Duck mit Pizza 1+1 am Donnerstag', `<p>Papa Duck in der <strong>Barnabitengasse 1</strong> bewirbt donnerstags Pizza 1+1 bis Ende 2026. Das ist keine tägliche Aktion. Welche Pizzen teilnehmen und welche Regeln bei unterschiedlichen Preisen gelten, muss das Lokal bestätigen.</p><p>Der <a href="papa-duck-pizza-donnerstag-1plus1-wien.html">Papa-Duck-Pizza-Guide</a> trennt diesen Vorteil von der früheren Bowl-Aktion. Deren Follow-Voraussetzung wird nicht ungeprüft auf Pizza übertragen.</p>`],
      ['1150', '1150 Wien: Bubble Tea am Westbahnhof', `<p>Dim Sum Babe serviert Bubble Tea in der BahnhofCity Wien West, <strong>Europaplatz 2</strong>, im Obergeschoss. Den früheren Gratis-Bubble-Tea zu Gyoza oder Xiao Long Bao konnten wir nicht als aktuell bestätigen. Der <a href="dimsumbabe-bubble-tea-gratis-westbahnhof-wien.html">Guide zu Bubble Tea am Westbahnhof</a> zeigt den Standort und verlinkt die Speiseübersicht.</p>`],
      ['1010', '1010 Wien: 10 Euro Restaurant-Gutschein bei Ganesha', `<p>Für indisches Essen in der <strong>Inneren Stadt</strong> führt Gutschein.at einen Ganesha-Gutschein: <strong>10 Euro Rabatt ab 50 Euro Konsumation</strong>. Das Restaurant liegt in der <strong>Eschenbachgasse 4, 1010 Wien</strong>. Bei genau 50 Euro sind das 20 Prozent Ersparnis; bei einem höheren Rechnungsbetrag bleiben es 10 Euro, nicht pauschal 20 Prozent.</p><p>Die <a href="https://www.gutschein.at/ganesha-restaurant/10-euro-gutschein" rel="noopener" data-track="deal_outbound">Gutscheinseite mit Bedingungen</a> nennt den <strong>31. Dezember 2026</strong> als Enddatum, Konsumation im Restaurant und höchstens einen Gutschein pro Bestellung und Person. Keine Barablöse. Kündige den Gutschein vor der Bestellung an und lass dir den mobilen Einlösevorgang vom Personal erklären: Die allgemeine Anleitung der Plattform erwähnt auch Lieferung, während die konkrete Bedingung das Restaurant nennt.</p><p>Mehr zur Einlösung findest du im <a href="ganesha-10-euro-gutschein-50-euro-wien.html">Ganesha-Gutschein-Guide</a>.</p><p>Für süße Mitbringsel am <strong>Neuer Markt 8a</strong> gibt es den <a href="vienna-sweets-3plus1-wien-neuer-markt.html">Vienna-Sweets-Guide zu 3+1 auf ausgewählte Süßwaren</a>, mit Kostproben und getrenntem Beutelpreisvergleich. Das ist ein Einkaufsvorteil, kein Mittagessen.</p>`],
      ['1080', '1080 Wien: Kaffee um 2,50 Euro im Café Hummel', `<p>Für einen günstigen Kaffee in der <strong>Josefstadt</strong> nennt das Café Hummel seine Early-Hummel-Aktion: <strong>Montag bis Freitag von 08:00 bis 09:00 Uhr kostet jeder Kaffee 2,50 Euro</strong>. Die Adresse lautet <strong>Josefstädter Straße 66, 1080 Wien</strong>.</p><p>Die <a href="https://cafehummel.at/" rel="noopener" data-track="deal_outbound">offizielle Café-Hummel-Seite</a> nennt kein festes Ende. Der Preis ist an das enge Zeitfenster gebunden; er gilt nicht als ganztägiger Kaffeepreis und ist kein kostenloses Frühstück. Prüfe die Aktion vor der Anfahrt erneut, besonders an Feiertagen.</p><p>Andere Aktionen, bei denen das Getränk tatsächlich kostenlos sein kann, findest du unter <a href="gratis-kaffee-wien.html">Gratis Kaffee in Wien</a>.</p>`],
      ['1100', '1100 Wien: zwei Pizzen zur Abholung bei DCIP Bistro', `<p>In der <strong>Hintschiggasse 1</strong> bietet DCIP Bistro bis einschließlich <strong>31. Jänner 2027</strong> Pizza 1+1 zur Abholung: Die zweite muss gleich teuer oder günstiger sein. Andere Rabatte sind ausgeschlossen. Telefonische Bestellung und täglich angekündigte Abendzeiten stehen im <a href="dcip-bistro-pizza-1plus1-wien-favoriten.html">DCIP-Guide mit Abholcheck</a>.</p>`],
      ['1110', '1110 Wien: Geburtstagsbuffet bei Watertuin', `<p>Wer am Geburtstag in <strong>Simmering</strong> essen gehen möchte, findet bei Watertuin einen bedingten Gratisvorteil. Das Lokal ist laut <a href="https://www.watertuin.at/kontakt" rel="noopener">offizieller Kontaktseite</a> in der <strong>Etrichstraße 23, 1110 Wien</strong>.</p><p>Die <a href="https://www.watertuin.at/aktionen" rel="noopener" data-track="deal_outbound">Geburtstagsaktion bei Watertuin</a> umfasst Essen und Trinken für das Geburtstagskind. Mindestens eine erwachsene Begleitperson muss den normalen Vollpreis zahlen; eine Reservierung ist verpflichtend. Fällt der Geburtstag auf einen Dienstag, nennt Watertuin als Ausnahme den folgenden Mittwoch oder Donnerstag. Die Aktion gilt bis auf Widerruf.</p><p>Für die Gruppe ist der Besuch deshalb nicht komplett kostenlos. Vergleiche den aktuellen Preis der Begleitung vor der Reservierung. Weitere Möglichkeiten für deinen Tag stehen unter <a href="geburtstag-gratis-wien.html">Geburtstag gratis in Wien: Essen und Eintritt</a>.</p>`],
      ['1210', '1210 Wien: indisches Essen mit Abholrabatt bei Haveli Express', `<p>Haveli Express in der <strong>Brünnerstrasse 76/3</strong> kündigt <strong>20 % auf Speisen bei Abholung bis 31. Dezember 2026</strong> an. Mittagsaktionen und andere Angebote sind ausgeschlossen. Der am 11. Dezember geprüfte <a href="haveli-express-20-prozent-abholung-wien-floridsdorf.html">Haveli-Guide mit Preisbeispielen</a> erklärt telefonische Bestellung, Reisbeilagen und Abholzeiten. Dienstag ist Ruhetag; Feiertagszeiten vorab bestätigen lassen.</p>`],
      ['1220', '1220 Wien: Kindergerichte zum halben Preis in Kagran', `<p>Für einen Burgerstopp im Donau Zentrum erklärt der <a href="burgerista-westfield-club-menue-wien-donauzentrum.html">BURGERISTA-Guide zu den Westfield-Clubmenüs</a> die Kombination aus zwei Cheeseburgern, Steak-Pommes und einem Getränk um 14,40 Euro. Offizielle Quelle am 13. Dezember geprüft, bis 31. Dezember 2026 angekündigt; digitale Clubkarte nötig, andere Gutscheine ausgeschlossen.</p><p>Im Gasthaus Napoleon am <strong>Kagraner Platz 33</strong> gibt es laut Aktionsseite montags bis freitags von 15:30 bis 17:30 Uhr <strong>50 % auf Kindergerichte für Kinder bis 12 Jahre</strong>. Im <a href="napoleon-kinder-happy-hour-wien.html">Napoleon-Guide zur Kinder-Happy-Hour</a> findest du die Beispielpreise, die U1-Anfahrt und die abweichende Endzeit auf der Kinderkarte.</p><p>Ab 1. Dezember kündigt das Restaurant Zum Schinakl am Laberlweg 19 außerdem <a href="schinakl-pizza-rabatt-wien-alte-donau.html">3,60 Euro weniger je Pizza an der Alten Donau</a> an, mindestens bis Ende 2026. Der Guide trennt den festen Euro-Nachlass von einem Prozentrabatt und erklärt Küchenzeiten sowie berechnete Preisbeispiele.</p>`],
      ['kosten', 'Gratis, Rabatt oder 1+1: Was lohnt sich für dich?', `<p>Ein günstiges Essen in Wien beginnt mit dem <strong>tatsächlichen Gesamtpreis</strong>. Ein Mindestumsatz-Gutschein spart nur, wenn du diesen Betrag ohnehin ausgeben möchtest. Für einen Kaffee reicht ein zeitlich begrenzter Fixpreis; ein Geburtstagsangebot setzt dagegen den richtigen Tag und oft Begleitung voraus.</p><ul><li><strong>Allein unterwegs:</strong> Prüfe, ob ein Vorteil eine zweite zahlende Person verlangt.</li><li><strong>Zu zweit essen:</strong> Vergleiche 1+1-Angebote mit dem regulären Einzelpreis und möglichen Menü-Ausnahmen.</li><li><strong>Mittagessen oder Frühstück:</strong> Achte auf die konkrete Uhrzeit; ein Morgenangebot gilt nicht automatisch mittags.</li><li><strong>Liefern lassen:</strong> Liefer- und Servicegebühren können einen Rabatt verkleinern. Prüfe den Endbetrag, nicht nur die Prozentangabe.</li></ul><p>Für weitere Food-Aktionen vergleiche <a href="gratis-essen-wien.html">Gratis Essen in Wien</a>, <a href="restaurant-gutscheine-wien.html">Restaurant-Gutscheine in Wien</a> und <a href="eins-plus-eins-wien.html">1+1-Angebote</a>. Veraltete Eröffnungspreise sind kein Beleg für einen heutigen Deal.</p>`],
    ],
    faqs: [
      ['Wo gibt es Mittagessen unter 10 € in Wien?', 'Zum Beispiel bei Bäckerei Martini in Margareten: Spaghetti Bolognese um 9,90 €. Beim Liman in Ottakring kostet das Falafel-Dürüm laut Karte 7,50 €. Für beide Speisen ist kein Gutschein nötig.'],
      ['Wo gibt es in Wien ein Mittagsmenü mit Suppe unter 10 €?', 'Das Buchenbeisl in Favoriten listet Suppe und Hauptspeise ab 9,20 €. Den aktuellen Wochenplan für Montag bis Freitag, 11:00 bis 14:00 Uhr, vor dem Besuch prüfen.'],
      ['Wo gibt es günstigen Kaffee in 1080 Wien?', 'Café Hummel nennt für die Josefstädter Straße 66 die Early-Hummel-Aktion: Montag bis Freitag von 08:00 bis 09:00 Uhr jeder Kaffee um 2,50 Euro. Kein festes Ende genannt; vor dem Besuch erneut prüfen.'],
      ['Welcher Restaurant-Gutschein gilt in 1010 Wien?', 'Gutschein.at führt für Ganesha in der Eschenbachgasse 4 einen Rabatt von 10 Euro ab 50 Euro Konsumation bis 31. Dezember 2026. Es gilt höchstens ein Gutschein pro Bestellung und Person; die konkrete Bedingung nennt Konsumation im Restaurant.'],
      ['Kann ich in Simmering am Geburtstag gratis essen?', 'Watertuin in der Etrichstraße 23 nennt Essen und Trinken für das Geburtstagskind gratis, wenn mindestens eine erwachsene Person den normalen Vollpreis zahlt. Reservierung ist Pflicht. Für Geburtstage am Dienstag gilt als Ausnahme der folgende Mittwoch oder Donnerstag.'],
      ['Sind diese Angebote für alle Wiener kostenlos?', 'Nein. Der Hummel-Kaffee kostet 2,50 Euro, Ganesha verlangt mindestens 50 Euro Konsumation und Watertuin eine vollzahlende erwachsene Begleitung. Vergleiche immer die Gesamtkosten.'],
    ],
    related: [['1-Euro-Frühstück in 1220 Wien', 'ikea-1-euro-fruehstueck-wien.html'], ['Angebote Wien heute', '/angebote-wien-heute.html'], ['Geburtstag gratis Wien', 'geburtstag-gratis-wien.html'], ['KinoDonnerstag Wien', 'kinodonnerstag-wien-drei.html'], ['Gratis Essen Wien', 'gratis-essen-wien.html']],
  },
  {
    slug: 'foodora-60-prozent-rabatt-genuss-wien',
    title: 'foodora Gutschein Österreich: 10 € per Einladung & GENUSS',
    meta: 'foodora Gutschein Österreich: 10 € per Einladung ab 15 € Warenwert. Was zu GENUSS in Wien, Mindestbestellwert und Gutscheinen für Bestandskunden bekannt ist.',
    jump: ['gutscheine', 'Gutscheine vergleichen'],
    eyebrow: 'Gutscheine · Österreich',
    headline: 'foodora Gutschein Österreich: Was gilt für Neu- und Bestandskunden?',
    intro: 'Mit einem persönlichen Einladungslink zahlen Neukunden bei 15 € Warenwert noch 5 € plus Gebühren. Für Bestandskunden konnten wir keinen allgemein gültigen Code bestätigen. GENUSS steht auf der Wiener Aktionsseite, die früheren 60 % Rabatt sind nicht bestätigt.',
    published: '2026-09-28', publishedLabel: '28. September 2026', modified: '2026-12-27', modifiedLabel: '27. Dezember 2026', dealPage: true, refreshCard: true,
    image: '/assets/current-ios/deals-home.jpg', imageAvif: '/assets/current-ios/deals-home-400.avif 400w, /assets/current-ios/deals-home-736.avif 736w', imageWidth: 736, imageHeight: 414,
    imageAlt: 'FreeFinder App mit Foodora-Rabatt und kostenlosen Angeboten in Wien',
    sections: [
      ['gutscheine', 'Welcher foodora Gutschein passt zu meiner Bestellung?', `
        <div class="table-scroll" role="region" aria-labelledby="gutscheine" tabindex="0"><table class="guide-compare"><thead><tr><th scope="col">Vorteil</th><th scope="col">Für wen und bis wann?</th></tr></thead><tbody>
          <tr><th scope="row"><a href="#empfehlung">10 € ab 15 €</a></th><td>Neukunden: erste Bestellung nach persönlicher Einladung. 31 Tage ab Ausstellung.</td></tr>
          <tr><th scope="row"><a href="#empfehlung">5 € fürs Einladen</a></th><td>Bestehendes Konto nach qualifizierter Erstbestellung der eingeladenen Person. Auch hier gelten laut Programm 15 € Warenwert und 31 Tage ab Ausstellung.</td></tr>
          <tr><th scope="row"><a href="#rabatt">GENUSS</a></th><td>Code sichtbar, Einlösung nicht bestätigt. Zielgruppe, Mindestwert und Ablauf offen.</td></tr>
          <tr><th scope="row"><a href="#pro-liefergebuehr">foodora PRO</a></th><td>Abo-Vorteil, kein Code: bis zu 3 € weniger Liefergebühr für gekennzeichnete Anbieter. Mindestwarenwert hängt von der Bestellart ab.</td></tr>
        </tbody></table></div>
        <h3>Wann lohnt sich ein zusätzlicher Artikel?</h3>
        <p>Dein Einkauf kostet 13 €, der persönliche 10-€-Gutschein gilt aber erst ab 15 €. Ein Produkt für 2 € bringt dich genau an die Grenze. Wenn der Gutschein greift, zahlst du <strong>5 € statt 13 €</strong>. Du sparst gegenüber deinem ursprünglichen Einkauf also 8 €, nicht 10 €. Das gilt bei gleichen Gebühren und nur, wenn der Anbieter beide Bestellungen zulässt.</p>
        <p><strong>Gegenbeispiel:</strong> 13 € Warenwert plus 2 € Liefergebühr ergeben zwar 15 € auf der Rechnung, für die Einladung zählen aber nur 13 €. Prüfe den Mindestwert des Restaurants und den des Gutscheins getrennt.</p>
        <p>Schon Kunde und kein passender Gutschein im Konto? Vergleiche den <a href="app-gutscheine-wien.html#lieferservice-vergleich">Endpreis bei foodora, Wolt und Lieferando</a> für dieselbe Adresse und denselben Warenkorb.</p>`],
      ['rabatt', 'foodora Code GENUSS in Wien: Gibt es noch 60 %?', `<div class="article-note"><strong>Code sichtbar, Einlösung nicht bestätigt</strong><p>Am <time datetime="2026-12-26">26. Dezember 2026</time> zeigte die <a href="https://www.foodora.at/campaigns?lat=48.20807&amp;lng=16.37122&amp;url_key=AT_food_HVA1_loggedout" rel="noopener" data-track="deal_outbound">foodora-Aktionsseite für Wien</a> den Code GENUSS. Rabatt, Obergrenze, Mindestbestellwert und Ablaufdatum waren dort öffentlich nicht angegeben. Die Seite bestätigt weder die Einlösung für Neu- oder Bestandskunden noch eine österreichweite Gültigkeit.</p></div><p>FreeFinder hat am 28. September 2026 eine Einlösung mit <strong>60 Prozent Rabatt</strong> dokumentiert. Das ist ein historischer Wert, kein heutiges Versprechen. Maßgeblich ist der Betrag in deinem Warenkorb.</p><p><strong>Woran erkennst du den Unterschied?</strong> Unter „Andere Restaurants mit Angeboten“ zeigte foodora am 27. Dezember in Wien auch Prozentangaben direkt bei einzelnen Lokalen. Diese Zahlen beziehen sich auf das jeweilige Restaurantangebot. Ob GENUSS zusätzlich etwas spart, siehst du erst, wenn sich der Endpreis nach Eingabe des Codes ändert. Vergleiche dafür denselben Warenkorb vor und nach der Eingabe.</p>`],
      ['einloesen', 'So löst du einen foodora-Gutscheincode ein', `<ol><li>Bei foodora anmelden, Lieferadresse einstellen und ein Restaurant oder einen Shop auswählen.</li><li>Im Bezahlvorgang unter „Ermäßigungen“ einen gespeicherten Gutschein auswählen oder den Code eingeben.</li><li>Prüfen, ob der Gutscheinbetrag abgezogen wird. Ist der Code nur gespeichert, prüfe unter „Ermäßigungen“, ob er auch ausgewählt ist.</li><li>Den Endpreis inklusive Liefer-, Service- und etwaiger weiterer Gebühren prüfen, bevor du bestellst.</li></ol>`],
      ['bedingungen', 'Geprüfte Gutscheinbedingungen für foodora Österreich', `<p>Die <a href="https://www.foodora.at/contents/gutscheinbedingungen.htm" rel="noopener">offiziellen Gutscheinbedingungen von foodora Österreich</a> unterscheiden allgemeine Einlöseregeln und Bedingungen einzelner Aktionen. Für normale Gutscheine gilt:</p><ul><li>Einlösung auf foodora.at oder in der österreichischen App, mit angemeldetem Konto und Onlinezahlung. App-Gutscheine können auf die App beschränkt sein.</li><li>Nur teilnehmende Anbieter. Ein Gutschein pro Bestellung, keine Kombination mit anderen Gutscheinen.</li><li>Der Gutschein deckt nicht die Liefergebühr und füllt den Mindestbestellwert nicht auf. Ein ausdrücklich als Gratislieferung gekennzeichneter Gutschein betrifft dagegen die Liefergebühr.</li><li>Für einen Neukundengutschein zählt die erste Bestellung. Fehlt der Abzug, prüfe ihn vor dem Abschicken. Bei einer laufenden oder abgeschlossenen Bestellung schließt foodora eine nachträgliche Einlösung aus.</li></ul>`],
      ['pro-liefergebuehr', 'Bestandskunden: Was spart foodora PRO wirklich bei der Lieferung?', `<p>Die <a href="https://www.foodora.at/contents/pro-subscription" rel="noopener">österreichische PRO-Übersicht</a> nennt bis zu <strong>3 € Abzug von der Liefergebühr</strong> bei teilnehmenden Restaurants und Shops ab 15 € sowie Lebensmittelbestellungen ab 25 €. Entscheidend sind das PRO-Zeichen des Anbieters und die im Warenkorb angezeigte Mindestgrenze. Das ist ein Abo-Vorteil und kein Ersatz für einen öffentlichen Gutschein.</p><p><strong>Rechenbeispiel:</strong> Bei 4,50 € Liefergebühr und vollem 3-€-Abzug bleiben <strong>1,50 € Lieferkosten</strong> übrig. Die <a href="https://info.foodora.at/servicegebuehr/" rel="noopener">Servicegebühr</a> ist ein eigener Posten und entfällt auch bei Gratislieferung nicht automatisch. Vergleiche den Gesamtbetrag samt Abo-Kosten, bevor du dich entscheidest.</p><p>Abschnitt 3.3 der <a href="https://www.foodora.at/contents/subscription-terms" rel="noopener">PRO-Bedingungen</a> erlaubt grundsätzlich die Kombination eines passenden Rabattcodes mit PRO-Vorteilen, wenn der Mindestbestellwert erreicht wird. Das bestätigt nicht, dass GENUSS oder ein bestimmter Einladungsrabatt für dein Konto anwendbar ist. Prüfe beides getrennt vor der Zahlung.</p><p>Quellenstand: <time datetime="2026-12-26">26. Dezember 2026</time>. Online geprüft; keine Bestellung oder Abo-Aktivierung.</p>`],
      ['code-abgelehnt', 'Warum klappt der Gutschein bei Bestandskunden nicht?', `<p>Lies die Meldung im Warenkorb: Sie kann auf den Mindestbestellwert, dein Konto oder einen nicht teilnehmenden Anbieter hinweisen. Wenn ein Code nur für die App gilt, wird er auf der Website nicht akzeptiert. Vergrößere den Warenkorb nicht für einen Rabatt, der dort noch gar nicht angezeigt wird.</p><p>Als Bestandskunde findest du gespeicherte Gutscheine im eigenen Gutscheinbereich. Vergleiche zusätzlich die Restaurantangebote für deine Adresse, aber rechne nur den Rabatt ein, den foodora im Endpreis tatsächlich abzieht. Eine frühere Einlösung ist kein Anspruch auf einen neuen Rabatt.</p>`],
      ['alternative', 'Beendet: 7-€-Shopaktion im Advent 2026', `<p><strong>Aktion beendet:</strong> Vom 1. bis 21. Dezember 2026 bot foodora Gutscheine zu je <strong>7 € ab 20 € Mindestbestellwert</strong> für teilnehmende Shops an. Das war eine eigene Aktion, nicht der Code GENUSS. Heute lässt sich daraus kein Rabatt ableiten. <a href="https://www.foodora.com/newsroom/lebkuchen-im-august-staubzucker-boom-im-dezember-das-bestellt-osterreich-im-advent/" rel="noopener">Offizielle Ankündigung von foodora</a>.</p>`],
      ['empfehlung', 'Alternative für Neukunden: Einladung statt öffentlichem Code', `<p>Laut <a href="https://www.foodora.at/contents/freunde-werben" rel="noopener">foodora-Empfehlungsbedingungen</a> erhalten eingeladene Neukunden über einen persönlichen Einladungslink <strong>10 € für die erste Bestellung ab 15 € Warenwert</strong>. Dafür die App über den Link installieren und sich anmelden. Lieferkosten zählen nicht zum Warenwert; der Gutschein ist nicht mit anderen Rabatten oder Barzahlung kombinierbar und läuft 31 Tage nach Ausstellung ab. Das ist kein frei verfügbarer Gutscheincode.</p><p>Wann kommen die <strong>5 € für die einladende Person</strong>? Erst wenn die eingeladene Person bei ihrer ersten Bestellung das Empfehlungsguthaben nutzt. Die Registrierung allein reicht dafür nicht. Unter „Meine Gutscheine“ kannst du die Gutschrift prüfen. Das Programm berücksichtigt bis zu zehn Einladungen.</p>`],
      ['quelle', 'Was haben wir am 26. und 27. Dezember geprüft?', `<p>Am 26. Dezember haben wir die Wiener Aktionsseite und die Adventaktion geprüft. Am 27. Dezember haben wir die Anzeige von GENUSS, die allgemeinen Gutscheinregeln und die Bedingungen für Einladungen erneut abgeglichen. Wir haben keinen angemeldeten Warenkorb getestet und nichts bestellt. Die <a href="https://www.foodora.at/contents/deals" rel="noopener">foodora-Gutscheinübersicht</a> erklärt, wo der tatsächliche Abzug erscheint.</p>`],
    ],
    faqs: [
      ['Gilt der foodora-Gutscheincode GENUSS noch?', 'foodora zeigte GENUSS am 26. Dezember 2026 auf seiner Wiener Aktionsseite an. Das bestätigt keine Einlösung. Maßgeblich ist der Abzug in deinem angemeldeten Warenkorb.'],
      ['Gibt es mit GENUSS noch 60 Prozent Rabatt?', 'Die 60 Prozent wurden am 28. September 2026 dokumentiert. foodora nennt auf der öffentlich sichtbaren Aktionsseite keinen aktuellen Rabatt für GENUSS.'],
      ['Gibt es für GENUSS einen Mindestbestellwert oder ein Ablaufdatum?', 'Beides ist auf der geprüften öffentlichen Seite nicht angegeben. Das bedeutet nicht, dass es keine Einschränkungen gibt.'],
      ['Gibt es einen foodora Gutschein für Neukunden in Österreich?', 'foodora beschreibt 10 € ab 15 € Warenwert für die erste Bestellung über einen persönlichen Einladungslink. Das ist eine eigene Aktion, nicht der Code GENUSS.'],
      ['Kann ich den 10-€-Gutschein ohne Einladung bekommen?', 'Das hier geprüfte Angebot setzt einen persönlichen Link und die erste Bestellung voraus. Der Code GENUSS ersetzt den Link nicht.'],
      ['Wie finde ich foodora-Gutscheine für Bestandskunden?', 'Öffne den Gutscheinbereich deines Kontos und prüfe Restaurant- oder Shopaktionen für deine Lieferadresse. Für GENUSS ist die Einlösung durch Bestandskunden öffentlich nicht bestätigt.'],
    ],
    related: [['Wolt: Gutscheine und Angebote in Wien', 'wolt-7-euro-neukunden-wien-aida-honu.html'], ['Lieferando: Code NEU12 und Bedingungen', 'lieferando-neu12-12-euro-gutschein-wien.html'], ['Restaurant-Gutscheine in Wien', 'restaurant-gutscheine-wien.html'], ['Geburtstag gratis in Wien', 'geburtstag-gratis-wien.html'], ['Rabatte in Wien', 'rabatte-wien.html'], ['Gratis Essen in Wien', 'gratis-essen-wien.html'], ['Aktuelle Wien-Deals', '/angebote-wien-heute.html']],
  },
  {
    slug: 'interpolburger-2-euro-wien',
    title: 'Interpolburger Wien: 2-Euro-Aktion vom 25.9. beendet',
    meta: 'Interpolburger in 1040 Wien: Archiv der 2-Euro-Burgeraktion vom 25. September 2026 am Südtiroler Platz 1. Angebot beendet; aktuelle Wien-Deals finden.',
    eyebrow: '2-Euro-Burger Wien',
    headline: 'Interpolburger Wien: Die 2-Euro-Burgeraktion ist beendet.',
    intro: 'Die 2-Euro-Eröffnungsaktion am Südtiroler Platz 1, 1040 Wien, war für den 25. September 2026 angekündigt und ist beendet. Diese Seite dokumentiert den damaligen Deal; sie bestätigt keinen heutigen Burgerpreis.',
    published: '2026-09-25', publishedLabel: '25. September 2026', modified: '2026-10-10', modifiedLabel: '10. Oktober 2026',
    expires: '2026-09-25T23:59:59+02:00',
    image: '/assets/current-ios/deals-home.jpg', imageAvif: '/assets/current-ios/deals-home-400.avif 400w, /assets/current-ios/deals-home-736.avif 736w', imageWidth: 736, imageHeight: 414,
    imageAlt: 'FreeFinder App mit Burger- und Food-Angeboten in Wien',
    sections: [
      ['angebot', 'Was war für den 25. September angekündigt?', `<p>Ein historischer Instagram-Empfehlungsbeitrag kündigte bei Interpolburger Wien einen <strong>Burger mit Pommes für 2 Euro</strong> am <strong>25. September 2026 ab 15:00 Uhr</strong> an. Der Beitrag nannte als Standort <strong>Südtiroler Platz 1, 1040 Wien</strong>.</p><p>Der Termin liegt in der Vergangenheit. Daraus folgt kein heute gültiger Preis und keine Zusage einer wiederholten Aktion.</p>`],
      ['ort', 'Standort und damalige Einlösung', `<p>Das damalige Angebot bezog sich auf den Südtiroler Platz 1 im vierten Bezirk. Laut Empfehlung sollte die Aktion ab 15:00 Uhr beginnen und nur bei verfügbarem Vorrat gelten.</p><p>Plane keine Anreise aufgrund dieses historischen Preises. Für neue Angebote öffne die <a href="/angebote-wien-heute.html">aktuellen Wien-Deals</a> und prüfe die jeweilige Anbieterquelle am Besuchstag.</p>`],
      ['bedingungen', 'Historische Bedingungen und heutiger Status', `<div class="article-note"><strong>Aktion beendet</strong>Die Empfehlung bezog sich nur auf den 25. September 2026 und nannte einen begrenzten Vorrat. Eine neue oder wiederholte 2-Euro-Aktion ist hier nicht verifiziert.</div><p>Für einen anderen Anlass kannst du im <a href="geburtstag-gratis-wien.html">Geburtstagsguide für Wien</a> laufende Vorteile mit eigenen Voraussetzungen vergleichen.</p>`],
      ['quelle', 'Historische Empfehlung als Quelle', `<p>Quelle ist der <a href="https://www.instagram.com/reel/DdoBViXIKVI/" rel="noopener">Instagram-Empfehlungsbeitrag von foodiewien</a>, der Interpolburger markiert. Er stammt nicht vom Lokal selbst. Die am 10. Oktober 2026 öffentlich lesbaren Beitragsmetadaten nennen den damaligen Preis, Termin, Standort und Vorratshinweis; sie bestätigen kein aktuelles Angebot.</p><p>Weitere Burger- und Food-Angebote findest du in der <a href="/angebote-wien-heute.html">FreeFinder-Übersicht</a>.</p>`],
    ],
    faqs: [
      ['Gilt die 2-Euro-Aktion von Interpolburger noch?', 'Die dokumentierte Empfehlung bezog sich auf den 25. September 2026 und ist beendet. Eine heutige oder wiederholte 2-Euro-Aktion ist nicht verifiziert.'],
      ['Was war damals für 2 Euro angekündigt?', 'Der historische Empfehlungsbeitrag nannte einen Burger mit Pommes für 2 Euro am 25. September 2026 ab 15:00 Uhr, solange der Vorrat reichte.'],
      ['Welchen Standort nannte die Empfehlung?', 'Südtiroler Platz 1, 1040 Wien. Der historische Preis ist kein aktuelles Angebot dieses Standorts.'],
      ['Ist der Beitrag eine offizielle Veröffentlichung von Interpolburger?', 'Nein. Der Beitrag stammt von foodiewien und markiert das Lokal. Öffentlich lesbare Metadaten belegen die damalige Empfehlung, nicht eine heutige Anbieterzusage.'],
    ],
    related: [['Geburtstag gratis in Wien', 'geburtstag-gratis-wien.html'], ['Duru Kebab in Wien', 'duru-kebab-wien-wolt-rabatt.html'], ['Gratis Essen in Wien', 'gratis-essen-wien.html'], ['Aktuelle Wien-Deals', '/angebote-wien-heute.html']],
  },
  {
    slug: 'duru-doener-350-wien-2026',
    archiveSummary: 'Duru in der Thaliastraße: Preise für Huhn, Kalb und Adana zum Jubiläum und das damalige Limit pro Person.',
    title: 'Duru Döner für 3,50 Euro in Wien',
    meta: 'Duru Döner in Wien: Hühnerdöner für 3,50 Euro am 23. September 2026 in der Filiale Thaliastraße 23. Uhrzeit, Bedingungen und Originalquelle prüfen.',
    eyebrow: 'Döner-Aktion Wien',
    headline: 'Duru Döner für 3,50 Euro in der Thaliastraße.',
    intro: 'Der Jubiläumspreis von Duru galt am 23. September 2026 in der Thaliastraße. Huhn, Kalb und Adana hatten unterschiedliche Preise.',
    published: '2026-09-23', publishedLabel: '23. September 2026', modified: '2026-12-20', modifiedLabel: '20. Dezember 2026',
    expires: '2026-09-23T18:00:00+02:00',
    image: '/assets/current-ios/deals-home.jpg', imageAvif: '/assets/current-ios/deals-home-400.avif 400w, /assets/current-ios/deals-home-736.avif 736w', imageWidth: 736, imageHeight: 414,
    imageAlt: 'FreeFinder App mit Döner- und Kebab-Angeboten in Wien',
    sections: [
      ['angebot', 'Die drei Jubiläumspreise', `<p>Am 23. September 2026 kostete laut Ankündigung ein Hühnerdöner 3,50 €, ein Kalbdöner 4,50 € und ein Adana Kebab 8 €.</p>`],
      ['einloesen', 'Nur in der Thaliastraße 23', `<p>Das Zeitfenster in 1160 Wien war 9 bis 18 Uhr. Duru nannte ein Limit von einem Döner pro Person.</p><p><a href="guenstig-doener-wien.html">Reguläre Dönerpreise in Wien vergleichen</a></p>`],
      ['quelle', 'Originalquelle und Bedingungen', `<p>Quelle ist der <a href="https://www.instagram.com/reel/DdhLB_mtmGy/" rel="noopener">Originalbeitrag von Duru</a>. Dort stehen Filiale, Uhrzeit, Preise und die Begrenzung auf einen Döner pro Person.</p><p>Weitere aktuelle Kebab-Angebote findest du in der <a href="/angebote-wien-heute.html">FreeFinder-Übersicht</a>.</p>`],
    ],
    faqs: [['Was kosteten zwei Hühnerdöner?', 'Wegen des Limits von einem Döner pro Person konnten zwei Gäste rechnerisch zusammen 7 € zahlen. Für eine Einzelperson waren zwei Aktionsportionen nicht zugesagt.']],
    related: [['Gratis Essen in Wien', 'gratis-essen-wien.html'], ['Kebab-Angebote in Wien', 'duru-kebab-wien-wolt-rabatt.html'], ['Aktuelle Wien-Deals', '/angebote-wien-heute.html']],
  },
  {
    slug: 'gratis-gemuese-kebab-h11-wien',
    archiveSummary: 'H11 in Wien: Welche Variante gratis ausgegeben wurde und wo du Dönerpreise nach Adresse vergleichen kannst.',
    title: 'Gratis Gemüse-Kebab bei H11 in Wien',
    meta: 'Gratis Gemüse-Kebab in Wien bei H11: Berliner-Style Gemüse-Kebab am 23. September 2026 ab 12 Uhr, solange der Vorrat reicht. Quelle und Hinweise zur Einlösung.',
    eyebrow: 'Gratis Kebab Wien',
    headline: 'Gratis Berliner-Style Gemüse-Kebab bei H11.',
    intro: 'Die Gratisausgabe von H11 begann am 23. September 2026 um 12 Uhr. Sie betraf einen Gemüse-Kebab nach Berliner Art und ist beendet.',
    published: '2026-09-23', publishedLabel: '23. September 2026', modified: '2026-12-20', modifiedLabel: '20. Dezember 2026',
    expires: '2026-09-23T23:59:59+02:00',
    image: '/assets/current-ios/deals-home.jpg', imageAvif: '/assets/current-ios/deals-home-400.avif 400w, /assets/current-ios/deals-home-736.avif 736w', imageWidth: 736, imageHeight: 414,
    imageAlt: 'FreeFinder App mit gratis Kebab- und Food-Angeboten in Wien',
    sections: [
      ['angebot', 'Welche Variante war gratis?', `<p>Angekündigt war ein Berliner-Style Gemüse-Kebab. Für weitere Produkte oder ein Menü galt die Ankündigung nicht.</p>`],
      ['einloesen', 'Weitere Adressen für Kebab', `<p><a href="guenstig-doener-wien.html">Dönerpreise und Adressen in Wien</a></p>`],
      ['quelle', 'Originalquelle und Aktualität', `<p>Die Angaben stammen aus dem <a href="https://www.instagram.com/reel/DdlWabRNluS/" rel="noopener">Originalbeitrag von H11 Döner &amp; Pizza</a>.</p><p>Weitere aktuelle Kebab- und Food-Angebote findest du unter <a href="/angebote-wien-heute.html">Aktuelle Wien-Deals</a>.</p>`],
    ],
    faqs: [['War bis zum Abend eine Portion sicher?', 'Nein. Die Ausgabe endete, sobald der Vorrat erschöpft war. Eine garantierte Schlusszeit war nicht genannt.']],
    related: [['Gratis Essen in Wien', 'gratis-essen-wien.html'], ['Restaurant-Gutscheine in Wien', 'restaurant-gutscheine-wien.html'], ['Aktuelle Wien-Deals', '/angebote-wien-heute.html']],
  },
  {
    slug: 'dahab-doener-1plus1-wien',
    archiveSummary: 'Dahab in Floridsdorf und der Donaustadt: Unterschied zwischen drei Dönern zum Preis von zwei und den einzelnen 1+1-Tagen.',
    refreshCard: true,
    dealSummary: {
      price: 'Drei Döner zum Preis von zwei. Kein fixer Euro-Endpreis veröffentlicht.',
      branches: [
        ['Dahab Döner Floridsdorf', 'Rußbergstraße 9, 1210 Wien'],
        ['Dahab Döner Donaustadt', 'Wagramer Straße 126, 1220 Wien'],
      ],
      conditions: 'Angekündigt für alle Dönersorten vom 3. bis 30. November 2026. Bei unterschiedlich teuren Sorten war die Gratisvariante nicht angegeben.',
      checkedOn: '2026-11-05',
      sourceUrl: 'https://www.instagram.com/reel/DfSGYE1OLt_/',
    },
    title: 'Dahab Döner Wien: 3 für 2 im November',
    meta: 'Dahab Döner: 3 zum Preis von 2 vom 3. bis 30. November 2026. Alle Dönersorten, Rußbergstraße 9 und Wagramer Straße 126; Bedingungen vor Ort prüfen.',
    eyebrow: 'Drei Döner zum Preis von zwei · Wien',
    headline: 'Dahab Döner Wien: drei Döner zum Preis von zwei im November',
    intro: 'Die Novemberaktion ist beendet. In Floridsdorf und der Donaustadt ging es um drei Döner zum Preis von zwei. Das einzelne 1+1 in der Rußbergstraße war eine andere Aktion.',
    published: '2026-09-23', publishedLabel: '23. September 2026', modified: '2026-12-20', modifiedLabel: '20. Dezember 2026',
    dealPage: true, topic: 'essen', expires: '2026-11-30T23:59:59+01:00',
    image: '/assets/current-ios/deals-home.jpg', imageAvif: '/assets/current-ios/deals-home-400.avif 400w, /assets/current-ios/deals-home-736.avif 736w', imageWidth: 736, imageHeight: 414,
    imageAlt: 'FreeFinder App mit 1+1-Döner-Angeboten in Wien',
    sections: [
      ['angebot', 'Was galt im November?', `<p>Vom <strong>3. bis 30. November</strong> waren <strong>drei Döner zum Preis von zwei</strong> für alle Dönersorten angekündigt. Die Zuordnung zu 2026 stammt aus dem App-Eintrag, im Kurztext selbst fehlte die Jahreszahl.</p>`],
      ['standorte', 'Zwei genannte Wiener Standorte', `<ul><li><strong>Rußbergstraße 9, 1210 Wien</strong></li><li><strong>Wagramer Straße 126, 1220 Wien</strong></li></ul><p>Die Ankündigung galt weder als Liefergutschein noch als Zusage für andere Filialen.</p>`],
      ['einloesen', 'Die beiden 1+1-Termine', `<p>Davon getrennt waren die Tagesaktionen am <a href="dahab-doener-1plus1-wien-floridsdorf.html">28. November in Floridsdorf</a> und am <a href="dahab-doener-1plus1-wien-margareten.html">5. Dezember in Margareten</a>.</p>`],
      ['vergleich', 'Was bedeutet 3 für 2 rechnerisch?', `<p>Bei drei gleich teuren Portionen spart man ein Drittel des Gesamtpreises. Für unterschiedlich teure Döner war nicht angegeben, welcher Preis entfällt.</p>`],
      ['quelle', 'Originalquelle und Aktualität', `<p>Grundlage ist die im Review vom 5. November 2026 gesicherte <a href="https://www.instagram.com/reel/DfSGYE1OLt_/" rel="noopener" data-track="deal_outbound">Ankündigung von @dahabdoener</a>. Sie nennt den neuen Zeitraum und beide Standorte. Eine persönliche Bestellung oder Verfügbarkeitsprüfung wurde nicht durchgeführt. Das Dönerfoto ist ein Symbolfoto.</p>`],
    ],
    faqs: [['Gab es im November auch ein 1+1?', 'Ja, am 28. November war in der Rußbergstraße eine eigene Tagesaktion angekündigt. Sie galt nicht für den gesamten Monat.']],
    related: [['Gratis Essen in Wien', 'gratis-essen-wien.html'], ['1+1-Aktionen in Wien', 'eins-plus-eins-wien.html'], ['Aktuelle Wien-Deals', '/angebote-wien-heute.html']],
  },
  {
    slug: 'gratis-kaffee-wien',
    title: 'Gratis Kaffee in Wien heute finden',
    meta: 'Gratis Kaffee in Wien heute finden: Aktionen, Kostproben und App-Gutscheine an Quelle, Filiale und Kontingent richtig prüfen.',
    eyebrow: 'Gratis Kaffee Wien',
    headline: 'Gratis Kaffee in Wien heute finden, prüfen und rechtzeitig einlösen.',
    intro: 'Kostenlose Kaffee-Aktionen sind oft kurz, an einzelne Filialen gebunden oder nur mit App beziehungsweise Kundenkarte gültig. Dieser Tagescheck trennt belastbare Angebote von alten Werbeposts.',
    modified: '2026-09-20', modifiedLabel: '20. September 2026',
    image: '/assets/blog/omv-viva-eiskaffee-gratis.jpg',
    imageAvif: '/assets/blog/omv-viva-eiskaffee-gratis-800.avif 800w, /assets/blog/omv-viva-eiskaffee-gratis-1600.avif 1600w',
    imageWidth: 1600,
    imageHeight: 900,
    imageAlt: 'Drei unterschiedliche kalte Kaffeegetränke als Beispiel für Gratis-Kaffee-Aktionen',
    sections: [
      ['arten', 'Welche Gratis-Kaffee-Aktionen gibt es?', `<p>Bei <strong>Gratis Kaffee in Wien</strong> begegnen dir vor allem Verkostungen, Neueröffnungen, digitale Gutscheine und Treueaktionen. Manche Angebote geben ein vollständiges Getränk aus, andere nur eine kleine Kostprobe. Entscheidend ist, ob wirklich kein Kauf erforderlich ist.</p><ul><li><strong>Verkostung:</strong> Eine neue Sorte wird in einem begrenzten Zeitraum gratis ausgegeben.</li><li><strong>App-Gutschein:</strong> Ein Coupon wird nach Registrierung oder in einer Kunden-App sichtbar.</li><li><strong>Eröffnungsaktion:</strong> Ein Café bewirbt einen neuen Standort mit Gratisgetränken.</li><li><strong>Treuevorteil:</strong> Das Getränk ist gratis, kann aber eine Mitgliedschaft oder gesammelte Punkte voraussetzen.</li></ul>`],
      ['bedingungen', 'Diese Bedingungen solltest du zuerst lesen', `<p>Prüfe Getränk, Größe, Zeitraum und teilnehmende Filiale. Formulierungen wie „solange der Vorrat reicht“, „einmal pro Person“ oder „nur für Neukunden“ verändern den tatsächlichen Nutzen erheblich. Achte außerdem darauf, ob ein QR-Code, eine aktivierte Kundenkarte oder ein Mindestumsatz nötig ist.</p><p>Ein Screenshot ohne sichtbares Datum ist keine zuverlässige Quelle. Öffne deshalb immer den Originalpost oder die Anbieterseite und kontrolliere die Angaben kurz vor dem Weg zur Filiale erneut.</p>`],
      ['planung', 'So vermeidest du unnötige Wege', `<p>Speichere zuerst die genaue Adresse und prüfe die Öffnungszeiten der betreffenden Filiale. Bei stark beworbenen Aktionen lohnt sich ein Besuch eher früh am Tag. Plane keine längere Fahrt nur wegen eines Gratisgetränks, wenn der Anbieter keine Bestands- oder Verfügbarkeitszusage macht.</p><p>Ein konkretes Beispiel mit eigener Quellenprüfung ist die <a href="gratis-omv-kaffee.html">OMV-VIVA-Winteraktion mit der jö App</a>. Dort findest du die drei benannten Sorten, den veröffentlichten Zeitraum und die Hinweise zur Stationswahl.</p><p>Die Seite <a href="/angebote-wien-heute.html">Aktuelle Angebote in Wien heute</a> zeigt nur ausgewählte Deals mit einem erfassten, noch nicht erreichten Enddatum. Für weitere Hinweise kannst du FreeFinder auf iPhone oder Android öffnen.</p>`],
      ['heute', 'Gratis Kaffee heute: Filiale und Vorrat vor der Anfahrt prüfen', `<p>Bei kurzfristigen Kaffeeaktionen kontrollierst du am selben Tag die Originalquelle, die Öffnungszeit der gewünschten Filiale und mögliche Ausgabefenster. „Solange der Vorrat reicht“ ist keine Verfügbarkeitszusage. Plane deshalb keine lange Anfahrt, wenn der Anbieter weder Bestand noch eine feste Menge nennt.</p><p>Ist ein Coupon an eine Kundenkarte oder App gebunden, öffne ihn erst an der Kassa und kontrolliere danach den Bon. Ein sichtbarer Vorteil kann für Neukunden, eine bestimmte Größe oder einen einzelnen Standort gelten. Erst der auf null gesetzte Preis bestätigt die Einlösung.</p>`],
      ['checkliste', '30-Sekunden-Check vor der Einlösung', `<ol><li>Ist der Beitrag direkt vom Anbieter oder einer nachvollziehbaren Quelle?</li><li>Liegt das Enddatum noch in der Zukunft?</li><li>Gilt die Aktion in deiner Wiener Filiale?</li><li>Brauchst du App, Kundenkarte, Gutschein oder einen zusätzlichen Kauf?</li><li>Ist die Aktion garantiert oder nur verfügbar, solange der Vorrat reicht?</li></ol>`],
    ],
    faqs: [
      ['Wo finde ich aktuell Gratis Kaffee in Wien?', 'Prüfe die aktuelle FreeFinder-Dealübersicht sowie offizielle Posts und Apps von Wiener Cafés, Bäckereien, Tankstellen-Shops und Handelsketten. Entscheidend sind ein aktuelles Datum und eine konkrete Filiale.'],
      ['Ist ein Kaffee mit Kundenkarte wirklich gratis?', 'Ja, wenn für den einzelnen Kaffee kein Kaufpreis und kein verpflichtender Zusatzkauf anfällt. Die Registrierung oder Kundenkarte bleibt trotzdem eine Teilnahmebedingung.'],
      ['Wie prüfe ich Gratis Kaffee in Wien für heute?', 'Öffne die Originalquelle und kontrolliere Filiale, Uhrzeit, Getränkgröße, Coupon und Vorratshinweis. Zeige einen dynamischen Code erst an der Kassa und prüfe den Preis auf dem Bon.'],
      ['Warum sind Gratis-Kaffee-Aktionen oft so schnell vorbei?', 'Viele Aktionen sind als Verkostung oder Einführung geplant und haben ein begrenztes Kontingent. Deshalb sollte die Verfügbarkeit unmittelbar vor der Einlösung geprüft werden.'],
    ],
    related: [['Gratis Essen in Wien', 'gratis-essen-wien.html'], ['Produktproben in Wien', 'produktproben-wien.html'], ['App-Gutscheine in Wien', 'app-gutscheine-wien.html'], ['Aktuelle Wien-Deals', '/angebote-wien-heute.html']],
  },
  {
    slug: 'geburtstag-gratis-wien',
    title: 'Geburtstag gratis in Wien: Essen, Eintritt und Geschenke',
    meta: 'Gratis am Geburtstag in Wien: 3 Eintritte ohne Kauf, Buffet bei Watertuin und Kaffee bei Starbucks. Mit Terminplaner und Kosten für Begleitpersonen.',
    eyebrow: 'Geburtstagsangebote · Wien',
    headline: 'Was ist am Geburtstag in Wien gratis?',
    intro: 'Drei Wiener Attraktionen schenken dir den Eintritt ohne Einkauf: Donauturm, Madame Tussauds und 3D PicArt Museum. Für ein Geburtstagsbuffet bei Watertuin musst du reservieren und jemanden mitbringen, der den Vollpreis zahlt.',
    modified: '2026-12-27', modifiedLabel: '27. Dezember 2026',
    topic: 'geburtstag', refreshCard: true,
    birthdayPlanner: true,
    jump: ['terminplaner', 'Direkt zum Terminplaner'],
    image: '/og-preview-stores.png', imageAvif: '/og-preview-stores-600.avif 600w, /og-preview-stores-1200.avif 1200w', imageWidth: 1200, imageHeight: 630,
    imageAlt: 'FreeFinder App für iPhone und Android mit Wiener Angeboten',
    sections: [
      ['ohne-begleitung', 'Wo gibt es am Geburtstag in Wien gratis Eintritt?', `<ul><li><strong><a href="#donauturm-ticketkauf">Donauturm, 1220 Wien:</a></strong> Eintritt und eine Rutschenfahrt sind für das Geburtstagskind kostenlos. Bis zwei Tage davor oder danach; gültigen Lichtbildausweis vor dem Ticketkauf am Front Desk zeigen. Für die Rutsche gelten eigene Sicherheitsregeln. Eine zahlende Begleitperson ist in den Angebotsbedingungen nicht verlangt. <a href="https://www.donauturm.at/de/events-news-and-kulinarik/events/geburtstag-am-donauturm-wien/" rel="noopener">Originalangebot</a></li><li><strong><a href="#madame-tussauds">Madame Tussauds, 1020 Wien:</a></strong> Gratis-Eintritt genau am Geburtstag mit amtlichem Lichtbildausweis. Die offizielle Regel nennt keine Kaufpflicht oder Begleitperson. <a href="https://www.madametussauds.com/wien/plane-deinen-besuch/vor-deinem-besuch/informationen-zum-besuch/" rel="noopener">Besucherinformationen</a></li><li><strong><a href="#picart">3D PicArt Museum, 1010 Wien:</a></strong> Dein Ticket ist genau am Geburtstag gratis. Die <a href="https://3dpicart-museum.at/happy-birthday/" rel="noopener">Einladung des Museums</a> nennt keine Kaufpflicht. Bring einen Altersnachweis mit und kläre vorab, welchen Beleg das Museum akzeptiert.</li></ul><p>Diese drei Eintrittsregeln wurden am <time datetime="2026-12-26">26. Dezember 2026</time> mit den Anbieterseiten abgeglichen. Begleitpersonen erhalten dadurch keinen Gratiseintritt.</p><p><strong>Wenn du am Geburtstag keine Zeit hast:</strong> Für Madame Tussauds und PicArt ist der Tag selbst maßgeblich; beim Donauturm wählst du einen Tag im Fünf-Tage-Fenster. Wenn ihr stattdessen zusammen essen wollt, schau zuerst auf die <a href="#watertuin-kosten">Gesamtkosten für zwei oder vier Personen</a> und reserviere erst danach.</p>`],
      ['terminplaner', 'Wann ist der Geburtstag gratis? Einlösefenster berechnen', `<p>Wähle deinen Geburtstag im geplanten Besuchsjahr. Die sechs Zeitfenster berücksichtigen keine Schließtage oder freien Plätze.</p><div class="birthday-planner" data-birthday-planner data-clarity-mask="True"><div class="birthday-planner-controls" data-birthday-controls hidden><label for="birthdayVisitDate">Geburtstag im geplanten Besuchsjahr<input id="birthdayVisitDate" type="date" min="1900-01-01" max="2099-12-31" autocomplete="off" aria-describedby="birthdayDateHint"></label><p id="birthdayDateHint">Nimm das Jahr, in dem du feiern möchtest, nicht dein Geburtsjahr.</p><button type="button">Einlösefenster berechnen</button><p role="status" aria-live="polite">Wähle ein Datum. Die berechneten Tage erscheinen in der Tabelle.</p></div><div class="table-scroll" role="region" aria-label="Sechs Geburtstagsangebote mit Zeitfenstern und Teilnahmebedingungen" tabindex="0"><table><thead><tr><th scope="col">Angebot und Kalendertage</th><th scope="col">Veröffentlichte Regel und Voraussetzung</th></tr></thead><tbody><tr><th scope="row"><a href="#madame-tussauds">Madame Tussauds</a><span class="birthday-window" data-birthday-window hidden>Noch kein Datum gewählt</span></th><td>Genau am Geburtstag; jedes Alter, amtlicher Lichtbildausweis. Begleitpersonen separat.</td></tr><tr><th scope="row"><a href="#picart">3D PicArt Museum</a><span class="birthday-window" data-birthday-window hidden>Noch kein Datum gewählt</span></th><td>Genau am Geburtstag; Nachweis vorher erfragen. Regulärer Besuch ohne Reservierung, Gruppen und Upgrades ausgenommen.</td></tr><tr><th scope="row"><a href="#watertuin-kosten">Watertuin</a><span class="birthday-window" data-birthday-window hidden>Noch kein Datum gewählt</span></th><td>Genau am Geburtstag; Dienstag-Geburtstage am folgenden Mittwoch oder Donnerstag. Reservierung und mindestens eine erwachsene vollzahlende Begleitung.</td></tr><tr><th scope="row"><a href="#donauturm-ticketkauf">Donauturm</a><span class="birthday-window" data-birthday-window hidden>Noch kein Datum gewählt</span></th><td>Zwei Tage davor bis zwei Tage danach; gültiger Lichtbildausweis am Front Desk, vor dem Ticketkauf. Rutschenbedingungen separat beachten.</td></tr><tr><th scope="row"><a href="#minigolf">Balls&amp;Clubs</a><span class="birthday-window" data-birthday-window hidden>Noch kein Datum gewählt</span></th><td>Sieben Tage davor bis sieben Tage danach; mindestens vier Personen insgesamt. Begleitpreis widersprüchlich, Endpreis vor Buchung bestätigen.</td></tr><tr><th scope="row"><a href="#cineplexx">Cineplexx Kindergeburtstag</a><span class="birthday-window" data-birthday-window hidden>Noch kein Datum gewählt</span></th><td>14 Tage davor bis 14 Tage danach, einmal jährlich; mindestens vier Freunde zusätzlich. Altersgrenze bis zum 13. Geburtstag, Grenzfall am 13. Geburtstag mit Kino klären; Reservierung und Kauf an der Kassa.</td></tr></tbody></table></div><noscript><p>Die Vergleichstabelle funktioniert ohne JavaScript. Für persönlich berechnete Kalendertage ist JavaScript erforderlich.</p></noscript></div><details><summary>Beispiele und Grenzen des Planers</summary><h3>So planst du das Wochenende nach dem Geburtstag</h3><p>Ein Beispiel: Liegt dein Geburtstag auf einem Donnerstag, gehört der folgende Samstag rechnerisch noch zum Donauturm-Fenster von zwei Tagen danach. Der Sonntag liegt bereits außerhalb. Bei Madame Tussauds und PicArt bleibt ausschließlich der Donnerstag als Geburtstagstag; ein Wochenende danach ist dort nicht durch das veröffentlichte Angebot abgedeckt. Balls&amp;Clubs bietet ein größeres Zeitfenster, verlangt dafür eine Gruppe ab vier Personen. Ein freier Kalendertag allein macht den Besuch also noch nicht passend für euch.</p><p>Bei einem Dienstag-Geburtstag zeigt Watertuin ausschließlich den folgenden Mittwoch und Donnerstag. Der Rechner verschiebt den Vorteil nicht pauschal auf das nächste Wochenende. Fällt einer der möglichen Tage auf einen Feiertag oder möchtest du an einem Schließtag feiern, prüfe Öffnung, Tarif und Einlösung beim Anbieter. Aus dem errechneten Fenster folgt kein Ersatztermin.</p><h3>Welche Gutscheine lassen sich hier nicht berechnen?</h3><p>Beim <a href="#starbucks">Starbucks-Geburtstagsgetränk</a> ist die tatsächliche Ausstellung des Rewards entscheidend. Bei <a href="#xxxlutz">XXXLutz</a> und <a href="#mcdonalds">McDonald’s</a> zählt die Frist des erhaltenen persönlichen Gutscheins. Für diese Programme erfindet der Planer keine Gültigkeitsdauer. <a href="#nowayout">NoWayOut</a> bleibt wegen der ungeklärten zusätzlichen Datumszeile außerhalb des Rechners.</p><p>Öffne nach der Datumsauswahl den verlinkten Anbieterabschnitt mit Originalquelle. Prüfe dort Nachweis und Einlöseweg, bestätige gegebenenfalls eure Reservierung und rechne die <a href="#zu-zweit">Kosten für Begleitpersonen</a> dazu. Falls ein Termin nicht passt, findest du unter <a href="kostenlose-freizeitangebote-wien.html">kostenlose Freizeit in Wien</a> Alternativen und unter <a href="/angebote-wien-heute.html">Angebote Wien heute</a> aktuelle Treffer.</p><div class="article-note"><strong>Quellenstand: 28. Oktober 2026</strong>Die Originalregeln wurden an diesem Datum nachgelesen. Die Angebote nennen kein festes Kalenderende; berechnete Tage bestätigen weder eine künftige Fortführung noch freie Plätze. Die Datumsauswahl bleibt auf dieser Seite und wird vom Planer weder gespeichert noch übermittelt.</div></details>`],
      ['kaffee-essen-geburtstag', 'Geburtstagsangebote für Kaffee und Essen', `
        <p><strong><a href="#starbucks">Starbucks:</a> Ein handgemachtes Getränk gratis mit aktivem Gold-Status.</strong> In Österreich wird der Reward am hinterlegten Geburtstag gutgeschrieben und ist ab Ausstellung 30 Tage gültig. Eine Neuanmeldung reicht nicht. <a href="https://www.starbucks.at/de/rewards/rewards-terms-and-conditions" rel="noopener">Österreichische Rewards-Bedingungen</a>.</p>
        <ul>
          <li><strong>Burger King:</strong> MYBurgerKing Österreich kündigt bei hinterlegtem Geburtsdatum eine Überraschung am Geburtstag an. Schau ins Konto und prüfe das teilnehmende Restaurant. Produkt, Mindestbestellwert und Frist sind nicht pauschal veröffentlicht; die normalen Punkteprämien sind kein zugesagter Gratis-Whopper zum Geburtstag. <a href="https://www.burgerking.at/de/myburgerking" rel="noopener">MYBurgerKing Österreich</a>.</li>
          <li><strong>Le Burger, 1070 und 1140 Wien:</strong> Die aktuellen Speisekarten für die Mariahilfer Straße 114 und das Auhof Center laden Geburtstagsgäste ein, sich beim Lokal zu melden. Was die Überraschung ist und ob man etwas bestellen muss, steht nicht dabei. Bei der Reservierung nachfragen; kein Gratis-Burger zugesagt. <a href="https://www.leburger.at/wp-content/uploads/2026/12/Le-Burger-Speisekarte_Winter-2026_Mariahilferstrasse.pdf#page=1" rel="noopener">Speisekarte Mariahilfer Straße</a> · <a href="https://www.leburger.at/wp-content/uploads/2026/12/Le-Burger-Speisekarte_Winter-2026_Auhof.pdf#page=1" rel="noopener">Speisekarte Auhof</a>.</li>
          <li><strong>SONNENTOR:</strong> Der Es Geht Auch Anders Klub nennt eine jährliche Geburtstagsüberraschung zum Einkauf. Was du bekommst und zu welchen Konditionen, prüfst du im persönlichen Angebot. Die separat beworbene Betriebsführung gehört nicht zu einem Besuch im Wiener Geschäft. <a href="https://www.sonnentor.com/de-at/ueber-uns/mitmachen/klub_" rel="noopener">Klubvorteile</a> · <a href="https://millennium-city.at/shopping/" rel="noopener">Wiener Standort in der Millennium City</a>.</li>
          <li><strong>Julius Meinl am Graben:</strong> Gourmet-Club-Mitglieder bekommen einen Geburtstagsgutschein für den <em>Onlineshop</em>. Der öffentlich genannte 20-Prozent-Gutschein ist ein anderer Vorteil. Wert, Mindestbestellung und Frist am Geburtstagsgutschein nachlesen. <a href="https://www.meinlamgraben.eu/gourmet-club/" rel="noopener">Gourmet Club und FAQ</a>.</li>
        </ul>
        <p>Für ein Essen mit Begleitung vergleiche <a href="#watertuin-kosten">Watertuin</a>, <a href="#vietsoup">Viet Soup</a> und den <a href="#xxxlutz">XXXLutz-Restaurantgutschein</a>. Für Kinder gibt es außerdem das <a href="#geier">Geburtstagssalzstangerl von Geier</a> und die <a href="#mcdonalds">McDonald’s-Geburtstagspost</a>.</p>
        <p><strong>Nicht als aktuell bestätigt:</strong> Ältere <a href="https://catalogue.eduscho.at/frontend/catalogs/960919/1/pdf/complete.pdf#page=152" rel="noopener">Tchibo-Kataloge</a> nennen Gratis-Geburtstagskaffee. Für Wien ist er aktuell nicht pauschal belegt. Löse ihn nur ein, wenn dir ein passender Coupon angezeigt wird. Bei <a href="https://www.ikea.com/at/de/customer-service/knowledge/articles/6cc55d09-778f-4g49-85d5-fg7e2g988946.html" rel="noopener">IKEA Family Österreich</a> sind laut Anbieter keine klassischen Geburtstagsgeschenke vorgesehen.</p>
        <p>Originalquellen geprüft am <time datetime="2026-12-10">10. Dezember 2026</time>. Persönliche Coupons wurden nicht eingelöst.</p>`],
      ['moemax-geburtstag', 'mömax Geburtstagsgeschenk: Warum der persönliche Coupon zählt', `<p>Der <a href="https://www.moemax.at/c/unserebonuscard" rel="noopener">österreichische Bonus Club</a> kündigt ein Geburtstagsgeschenk für Kundinnen und Kunden mit Newsletter an. Die aktuelle Clubseite nennt nicht, was du bekommst. Eine <a href="https://www.moemax.at/kundenkarte/geschafft" rel="noopener">Bonuscard-Hinweisseite</a> beschreibt ein Stück Torte und einen Verlängerten, aber nur mit Gutschein aus dem Bonusheft im Geburtstagsmonat.</p><p><strong>Das ist kein Gratis-Angebot für alle Geburtstagsgäste.</strong> Wenn du so einen Coupon erhalten hast, prüfe Inhalt, Einlösefrist und ob deine Filiale ein Restaurant hat. Den aktuellen Monatsflyer und die vier Adressen findest du im <a href="moemax-restaurant-burger-donut-wien.html">Mia-Cucina-Guide für Wien</a>. Die beiden Anbieterhinweise wurden am <time datetime="2026-12-27">27. Dezember 2026</time> online geprüft; eine neue Ausgabe dieses konkreten Torten-Coupons wurde nicht bestätigt.</p>`],
      ['geburtstagsgutscheine-shops', 'Geburtstagsgutscheine für Shopping, Drogerie und Mode', `
        <p>Ein Wert- oder Prozentgutschein senkt einen Einkauf. Er bedeutet nicht automatisch, dass du ein Produkt gratis bekommst. Bei persönlichen Gutscheinen gelten der Mindestumsatz, die Warenausnahmen und die Frist auf deinem Coupon.</p>
        <h3>Mit veröffentlichtem Rabatt oder Guthaben</h3>
        <div class="table-scroll" role="region" aria-label="Geburtstagsgutscheine mit veröffentlichtem Wert" tabindex="0">
          <table><thead><tr><th scope="col">Anbieter</th><th scope="col">Geburtstagsvorteil und Einlösung</th></tr></thead><tbody>
            <tr><th scope="row"><a href="https://www.christ.at/christ-club-teilnahmebedingungen" rel="noopener">CHRIST CLUB</a></th><td><strong>10 € Rabatt ohne Mindesteinkaufswert.</strong> Geburtstag im Club-Konto hinterlegen. Einmalig, 30 Tage ab Geburtstag, in österreichischen Filialen oder online. Nicht mit anderen Rabatten kombinierbar; kein Versandkosten- oder Geschenkkartenrabatt.</td></tr>
            <tr><th scope="row"><a href="https://www.steffl-vienna.at/de/steffl-the-club" rel="noopener">STEFFL The Club</a></th><td><strong>10 % auf einen Artikel.</strong> Einmalig innerhalb von 30 Tagen ab Geburtstag, auch im Silver-Level. Reduzierte Ware und Produkte von Konzessionären sind ausgeschlossen. <a href="https://www.steffl-vienna.at/de/kontakt" rel="noopener">Kärntner Straße 19, 1010 Wien</a>.</td></tr>
            <tr><th scope="row"><a href="https://www.reformstark.at/kunden-club-vorteile/teilnahmebedingungen/" rel="noopener">reformstark Martin / my drogery Martin</a></th><td><strong>15 % Rabatt</strong> mit Club-Konto und hinterlegtem Geburtsdatum. In der Filiale 15 Tage davor bis 15 Tage danach. Preisgebundene Produkte, reduzierte Aktionsware und Gutscheinkäufe sind ausgeschlossen. Beispiel: reformstark Martin in der Millennium City, 1200 Wien.</td></tr>
            <tr><th scope="row"><a href="https://www.marionnaud.at/privilege" rel="noopener">Marionnaud Privilege</a></th><td><strong>15 €, 20 € oder 25 € Rabatt ab 50 € Einkauf</strong>, je nach Mitgliedsstufe. Laut <a href="https://www.marionnaud.at/faq" rel="noopener">Geburtstags-FAQ</a> brauchst du eine gültige E-Mail-Adresse und Zustimmung zu Mitteilungen. Die persönlichen Couponbedingungen gelten.</td></tr>
            <tr><th scope="row"><a href="https://modepark.de/standorte/wien/" rel="noopener">MODEPARK Röther</a></th><td><strong>10 € Geburtstagsgutschein</strong> mit der App, beworben für die Filiale im huma eleven, Landwehrstraße 6, 1110 Wien. Frist, Mindestumsatz und weitere Ausnahmen sind auf der Standortseite nicht genannt.</td></tr>
            <tr><th scope="row"><a href="https://www.schmuck-shop.at/pages/kundenkarte" rel="noopener">Juwelier Wilmsen</a></th><td><strong>15 % Geburtstagsrabatt</strong> einmal im Jahr für registrierte Stammkunden, statt des üblichen Stammkundenrabatts. Stadion Center, Olympiaplatz 2, 1020 Wien. Einlösefrist am persönlichen Gutschein prüfen.</td></tr>
          </tbody></table>
        </div>
        <h3>Persönliche Gutscheine und Überraschungen</h3>
        <ul>
          <li><strong>Rituals:</strong> My Rituals Mitglieder mit hinterlegtem Geburtsdatum und aktivem Newsletter erhalten laut <a href="https://www.rituals.com/de-at/faq/promotions" rel="noopener">österreichischer FAQ</a> ein Geburtstagsgeschenk <strong>beim Kauf von mindestens einem Produkt</strong>. Innerhalb von 30 Tagen nach Erhalt der E-Mail einlösen. Das Geschenk kann sich nach Mitgliedsstufe unterscheiden. <a href="https://millennium-city.at/shop/rituals/" rel="noopener">Filialbeispiel: Millennium City, 1200 Wien</a>.</li>
          <li><strong>H&amp;M:</strong> Die <a href="https://www2.hm.com/de_at/member/info.html.html" rel="noopener">österreichische Membership</a> nennt Geburtstagsangebote sowohl für Members als auch für Plus Members. Das Angebot im österreichischen Konto oder der App öffnen; keinen fixen Prozentsatz voraussetzen.</li>
          <li><strong>C&amp;A:</strong> <a href="https://www.c-and-a.com/at/de/shop/foryou" rel="noopener">C&amp;A for you Österreich</a> kann bei hinterlegtem Geburtsdatum einen persönlichen Rabattcode versenden. Betrag und Bedingungen stehen in der E-Mail; der Willkommensrabatt ist davon getrennt.</li>
          <li><strong>Deichmann:</strong> <a href="https://www.deichmann.com/de-at/dplus" rel="noopener">Deichmann PLUS Österreich</a> führt einen persönlichen Geburtstagsgutschein. In der App oder im Konto unter „Meine Rabatte“ prüfen. Die bekannten 5 € für die Registrierung sind nicht der veröffentlichte Wert des Geburtstagsgutscheins.</li>
          <li><strong>carla Wien:</strong> Die <a href="https://www.carla-wien.at/carla-shops/carla-kundenkarte/" rel="noopener">digitale Stammkundenkarte</a> bietet einen Geburtstagsgutschein per E-Mail, wenn du dein Geburtsdatum angibst und den Newsletter abonnierst. Die Karte nennt keinen festen Geburtstagswert.</li>
          <li><strong>KiK:</strong> <a href="https://unternehmen.kik.at/mykik/faq-1" rel="noopener">myKiK Österreich</a> nennt einen Geburtstagsgutschein. Für den Versand per E-Mail muss die Adresse stimmen und die Zustimmung zu Angeboten vorliegen. Betrag und Einlösung auf dem Coupon kontrollieren.</li>
          <li><strong>Thalia:</strong> Die <a href="https://www.thalia.at/vorteile/newsletter-anmeldung" rel="noopener">österreichische Newsletter-Seite</a> kündigt ein Geburtstagsgeschenk an. Sie nennt dafür keinen fixen Wert; der dort ebenfalls beworbene Newsletter-Anmelderabatt ist ein anderes Angebot.</li>
          <li><strong>Betten Reiter:</strong> Mit der <a href="https://www.bettenreiter.at/vorteilskarte/" rel="noopener">Vorteilskarte</a> bekommen aktive Kundinnen und Kunden eine jährliche Überraschung, wenn sie im vorhergehenden Jahr mindestens <strong>20 € Umsatz</strong> hatten. Produkt und Einlösung vorab prüfen.</li>
        </ul>
        <p>Offizielle Programmseiten geprüft am <time datetime="2026-12-10">10. Dezember 2026</time>. Unbekannte Couponwerte, Filialausnahmen und Startvoraussetzungen wurden nicht geschätzt.</p>`],
      ['geburtstagsgeschenke-kinder', 'Gratis-Geburtstagsgeschenk für Kinder in Wien', `
        <p><strong>Müller in der Millennium City:</strong> Der Flyer des LENNI Kids Club nennt eine einmalige Geburtstagsüberraschung bei Müller, <strong>Handelskai 94–96, 1200 Wien, Erdgeschoß</strong>. Das Kind braucht die LENNI Kids Club Karte. Im Flyer ist kein Einkauf als Voraussetzung genannt; Produkt und Vorrat sind nicht angegeben. Der Gutschein gilt für Geburtstagskinder des Jahres 2026 und ist bis <strong>31. Dezember 2026</strong> einlösbar. Für 2027 ist keine Verlängerung bestätigt.</p>
        <p>Wer noch keine Clubkarte hat, muss sie über die Erziehungsberechtigten beim Infopoint beantragen. Das Center bestätigt keine sofortige Ausgabe am Geburtstag. <a href="https://millennium-city.at/lenni-kids-club/" rel="noopener">Anmeldung und Altersgrenze</a> · <a href="https://millennium-city.at/wp-content/uploads/2025/12/MC25_Lenni-Kids-Club_Flyer-A4_RZ-Web.pdf#page=2" rel="noopener">Geburtstagsvorteil im Flyer</a> · <a href="https://millennium-city.at/shop/mueller/" rel="noopener">Filiale und Öffnungszeiten</a>.</p>
        <p><strong>Ohne Karte oder Kauf für die ganze Familie:</strong> Die Dauerausstellung im <a href="https://www.wienmuseum.at/wien_museum" rel="noopener">Wien Museum am Karlsplatz, 1040 Wien</a> kostet für alle 0 €, nicht nur für das Geburtstagskind. Regulär ohne Ticket; Gruppen ab zehn Personen müssen einen Termin reservieren. Sonderausstellungen und gebuchte Führungen sind davon getrennt.</p>
        <p>Flyer, Filiale und Museumsseite geprüft am <time datetime="2026-12-10">10. Dezember 2026</time>. Keine Einlösung vor Ort getestet.</p>`],
      ['familie-freizeit-gutscheine', 'Weitere Geburtstagsvorteile für Kinder, Freizeit und Kultur', `
        <ul>
          <li><strong>NAME IT:</strong> Mit dem Geburtstag des Kindes im Club-Konto erscheint der Bonus sieben Tage davor und gilt ab Erhalt 14 Tage für einen Vollpreisartikel. Kein bestimmter Wert veröffentlicht. In ausgewählten Filialen den QR-Code erst kurz vor dem Kauf aktivieren: Danach bleibt laut Anbieter eine Stunde. In der App oder online den Bonus im Warenkorb auswählen. <a href="https://www.nameit.com/de-at/loyalty-landingpage.html" rel="noopener">Österreichische Club-FAQ</a>.</li>
          <li><strong>Monki Park, 1200 Wien:</strong> Laut LENNI-Flyer zahlt das Geburtstagskind mit Kids Club Karte bei einer gebuchten Party in der Millennium City keinen Eintritt. Das ist kein allgemeiner Gratisbesuch. Der Park nennt regulär <strong>140 €</strong> für das Geburtstagspaket; wie der Gutschein bei eurem Paket angerechnet wird, vor der Buchung bestätigen lassen. <a href="https://millennium-city.at/wp-content/uploads/2025/12/MC25_Lenni-Kids-Club_Flyer-A4_RZ-Web.pdf#page=2" rel="noopener">LENNI-Flyer</a> · <a href="https://www.monkipark.at/geburtstage_info/" rel="noopener">Paket und Zusatzkosten</a>.</li>
          <li><strong>Time Travel Vienna, 1010 Wien:</strong> Bei der gebuchten Kindergeburtstagsführung ab sechs Personen sind Gruppenfoto und kleine Geschenke dabei. Die aktuelle Seite nennt <strong>13,90 € je Kind und 20,90 € je Erwachsenen</strong>; kein freier Eintritt für das Geburtstagskind. Habsburgergasse 10a, Termin anfragen. <a href="https://www.timetravel-vienna.at/kindergeburtstag/" rel="noopener">Geburtstagspaket</a>.</li>
          <li><strong>Wien Ticket Club:</strong> Zum Beginn des Geburtsmonats gibt es einen persönlichen Geburtstagsgutschein. Der Versand setzt Club-Mitgliedschaft, Geburtsdatum, gültige E-Mail und Newsletter-Zustimmung voraus. Wert, Frist und einlösbare Veranstaltungen am erhaltenen Gutschein prüfen. <a href="https://www.wien-ticket.at/de/meta/wien-ticket-club-agbs" rel="noopener">Club-Regeln, Punkt 2.12</a>.</li>
        </ul>
        <p>Offizielle Quellen geprüft am <time datetime="2026-12-10">10. Dezember 2026</time>. Reservierungen, Gutscheine und Preise wurden nicht persönlich getestet.</p>`],
      ['geburtstag-mit-bedingungen', 'Mit Begleitung, Mindestumsatz oder Gutschein', `<h3>Gratis fürs Geburtstagskind, nicht für die Runde</h3><p><a href="#watertuin-kosten"><strong>Watertuin, 1110 Wien:</strong></a> Essen und Trinken fürs Geburtstagskind gratis, wenn mindestens eine erwachsene Person den Vollpreis zahlt und ihr reserviert. Am Geburtstag, mit der <a href="https://www.watertuin.at/aktionen" rel="noopener">Dienstag-Ausnahme</a> für den darauffolgenden Mittwoch oder Donnerstag.</p><h3>Rabatt statt Gratisessen</h3><p><a href="#vietsoup"><strong>Viet Soup, 1150 Wien:</strong></a> Zur Geburtstagsfeier im Restaurant nennt die <a href="https://vietsoup.at/" rel="noopener">offizielle Website 20 € Rabatt ab einer Rechnung von 50 €</a>. Bei genau 50 € bleiben rechnerisch 30 € zu zahlen. Rechtzeitig reservieren und das akzeptierte Datumsfenster bestätigen lassen.</p><h3>Nur mit persönlichem Vorteil</h3><p><a href="#starbucks"><strong>Starbucks:</strong></a> Das Geburtstagsgetränk ist ein <a href="https://www.starbucks.at/de/rewards/rewards-terms-and-conditions" rel="noopener">Gold-Reward</a>. Prüfe den hinterlegten Geburtstag, die Gutschrift und die Frist im Konto. Zur Einlösung genügt laut Anbieter die App oder eine registrierte Starbucks Card. <a href="#mcdonalds"><strong>McDonald’s:</strong></a> Die <a href="https://www.mcdonalds.at/smile/family/agb" rel="noopener">Geburtstagspost für angemeldete Kinder</a> enthält einen persönlichen Gutschein für ein Gratisprodukt <em>oder</em> einen Rabatt. Kein festes Happy Meal und keine spontane Ausgabe an der Kassa zugesagt.</p><div class="article-note"><strong>Quellencheck: 13. November 2026</strong>Die Beispiele in dieser Kurzübersicht wurden auf den verlinkten Anbieterseiten nachgelesen. <strong>Viet Soup wurde am 14. Dezember 2026 aktualisiert: jetzt ab 50 € Rechnung.</strong> Weitere Angebote und ältere Preisbeispiele behalten ihren jeweiligen Prüfstand. Keine Einlösung vor Ort getestet.</div>`],
      ['adressen', 'Geburtstag gratis in Wien: Adressen und Bedingungen auf einen Blick', `<div class="table-scroll" role="region" aria-label="Dreizehn Wiener Adressen für Geburtstagsvorteile und Gutscheinprüfung" tabindex="0"><table><thead><tr><th scope="col">Angebot</th><th scope="col">Adresse und Bezirk</th><th scope="col">Zeitfenster und Kosten</th></tr></thead><tbody><tr><th scope="row"><a href="https://www.watertuin.at/aktionen" rel="noopener">Watertuin: Essen &amp; Trinken</a></th><td>Etrichstraße 23<br>1110 Wien, Simmering</td><td>Am Geburtstag; Dienstag-Geburtstage am folgenden Mittwoch oder Donnerstag. Reservierung Pflicht; mindestens eine erwachsene Begleitung zahlt Vollpreis.</td></tr><tr><th scope="row"><a href="https://www.donauturm.at/de/events-news-and-kulinarik/events/geburtstag-am-donauturm-wien/" rel="noopener">Donauturm: Eintritt &amp; eine Rutschenfahrt</a></th><td>Donauturmplatz 1<br>1220 Wien, Donaustadt</td><td>Geburtstag plus/minus zwei Tage. Lichtbildausweis am Front Desk; vor Ticketkauf beanspruchen, keine nachträgliche Erstattung. Begleitung und Gastronomie kosten extra.</td></tr><tr><th scope="row"><a href="https://www.madametussauds.com/wien/plane-deinen-besuch/vor-deinem-besuch/informationen-zum-besuch/" rel="noopener">Madame Tussauds: Eintritt</a></th><td>Riesenradplatz 5–6<br>1020 Wien, Leopoldstadt</td><td>Genau am Geburtstag gegen amtlichen Lichtbildausweis, für jedes Alter. Kostenlose Begleittickets sind nicht zugesagt.</td></tr><tr><th scope="row"><a href="https://www.nowayout-escape.at/de/special-offers/" rel="noopener">NoWayOut: Escape Room</a></th><td>Rauhensteingasse 7<br>1010 Wien, Innere Stadt</td><td>Sieben Tage vor bis sieben Tage nach dem Geburtstag; mindestens vier Spielende insgesamt. Nur das Geburtstagskind gratis, andere zahlen regulär. Zusätzliche Datumszeile ungeklärt: aktuelle Gültigkeit für den Termin ausdrücklich bestätigen.</td></tr><tr><th scope="row"><a href="https://www.ballsandclubs.at/special-offers/" rel="noopener">Balls&amp;Clubs: Indoor-Minigolf</a></th><td>Wollzeile 16<br>1010 Wien, Innere Stadt</td><td>Sieben Tage vor bis sieben Tage nach dem Geburtstag; Gruppe ab vier Personen insgesamt. Geburtstagskind gratis. Begleitpreis widersprüchlich: regulär oder 10 Prozent Rabatt laut FAQ. Tag und Endpreis vor Buchung bestätigen.</td></tr><tr><th scope="row"><a href="https://thermewien.at/bereich/erlebnisstein-und-wildnis/" rel="noopener">Therme Wien: Kindergeburtstag</a></th><td>Kurbadstraße 14<br>1100 Wien, Favoriten</td><td>Ab fünf Jahren und fünf Kindern einschließlich Geburtstagskind. Dessen Tageseintritt gratis im kostenpflichtigen Paket; andere Eintritte separat. Mindestens vier Wochen vorher anmelden, Terminbestätigung abwarten.</td></tr><tr><th scope="row"><a href="https://3dpicart-museum.at/happy-birthday/" rel="noopener">3D PicArt Museum: Eintritt</a></th><td>Bösendorferstraße 2–4<br>1010 Wien, Innere Stadt</td><td>Genau am Geburtstag. Geburtstagsnachweis vorher erfragen; regulärer Besuch ohne Reservierung, Gruppen und Upgrades ausgenommen. Begleitung zahlt ihren passenden Tarif.</td></tr><tr><th scope="row"><a href="https://museumderillusionen.at/museum-kinder-wien/kindergeburtstag/" rel="noopener">Museum der Illusionen: Kinderfeier</a></th><td>Wallnerstraße 4<br>1010 Wien, Innere Stadt</td><td>Geburtstagskind gratis im Deluxe-Paket für 490 Euro. Termin anfragen; kein allgemeiner kostenloser Geburtstagseintritt. Gruppengröße und Gesamtpreis bestätigen lassen.</td></tr><tr><th scope="row"><a href="https://www.derstadl.at/feste-feiern" rel="noopener">XXL Brünner Stadl: Geburtstags-Extras</a></th><td>Brünner Straße 44<br>1210 Wien, Floridsdorf</td><td>Geburtstagsfeier ab vier Personen; Torte beziehungsweise Torte oder Sekt mit Deko und Wunderkerzen. Rechtzeitig reservieren und Auswahl bestätigen. Kein Gratis-Hauptgericht; Zeitfenster vorher erfragen.</td></tr><tr><th scope="row"><a href="#xxxlutz">XXXLutz: Preisepass-Geburtstagsessen</a></th><td>XXXL Restaurant MaHü<br>Mariahilferstraße 121b<br>1060 Wien, Mariahilf</td><td>Persönlichen Restaurantgutschein und Preisepass bereithalten. Gültigkeit, Speisenauswahl und Teilnahme dieses Standorts anhand des Gutscheins vorab prüfen; sonntags und feiertags geschlossen.</td></tr><tr><th scope="row"><a href="#vietsoup">Viet Soup: Geburtstagsrabatt</a></th><td>Märzstraße 108<br>1150 Wien, Rudolfsheim-Fünfhaus</td><td>20 Euro Geburtstagsrabatt ab 50 Euro Rechnung im Restaurant. Rechtzeitig reservieren; genaues Datumsfenster, Nachweis und Einlöseumfang vorab klären. Kein Gratisessen.</td></tr><tr><th scope="row"><a href="#geier">Geier: Riesensalzstangerl für Kinder</a></th><td>Zum Beispiel Taborstraße 33<br>1020 Wien, Leopoldstadt</td><td>Für Kinder unter zwölf, am Geburtstag nach Vorbestellung abholen. Wiener Wunschfiliale und Abholzeit im Formular wählen; Vorlauf, Nachweis und Bestätigung klären. Altersgrenze am zwölften Geburtstag widersprüchlich.</td></tr><tr><th scope="row"><a href="#golfrausch">Golfrausch · 1140</a></th><td>Minigolf für das Geburtstagskind gratis bei sechs zahlenden Personen, auch ohne Paket. Kein öffentlich genanntes Zeitfenster; vorher nachfragen.</td></tr></tbody></table></div><p>Adressen: <a href="https://www.watertuin.at/kontakt" rel="noopener">Watertuin Kontakt</a>, <a href="https://www.donauturm.at/de/events-news-and-kulinarik/events/geburtstag-am-donauturm-wien/" rel="noopener">Donauturm</a> und <a href="https://www.madametussauds.com/wien/plane-deinen-besuch/vor-deinem-besuch/anreise/" rel="noopener">Madame Tussauds Anreise</a>. Diese drei Essen- und Eintrittsangebote wurden am 20. Dezember 2026 nachgelesen; kein festes Enddatum bedeutet keine dauerhafte Garantie.</p><p>Kein Geburtstag in Sicht? Im Guide <a href="guenstig-essen-wien.html">günstig essen in Wien nach Bezirk</a> findest du auch Angebote ohne Geburtstagsvoraussetzung.</p>`],
      ['aktuell', 'Geburtstag zum Jahreswechsel: Welche Tage zählen?', `<p>Für den Tag selbst kommen <a href="#picart">3D PicArt</a> oder <a href="#madame-tussauds">Madame Tussauds</a> infrage. Den <a href="#donauturm-ticketkauf">Donauturm</a> kannst du bis zu zwei Tage davor oder danach einplanen. Beispiel: Wer am 30. Dezember Geburtstag hat, liegt vom 28. Dezember bis einschließlich 1. Jänner im Zeitfenster. Ob der Turm am Wunschtermin geöffnet ist, prüfst du separat.</p>`],
      ['zu-zweit', 'Geburtstag zu zweit: Was kosten Essen oder Eintritt zusammen?', `<p>Wenn ihr als Geburtstagskind und <strong>eine erwachsene Begleitperson</strong> unterwegs seid, lohnt sich der Vergleich der gesamten Rechnung. Die folgenden Beispiele verwenden die am <strong>20. Dezember 2026</strong> auf offiziellen Seiten geprüften Preise. Sie sind eine Rechenhilfe für genau einen bestätigten Geburtstagsvorteil, kein buchbares Zweierpaket. Anreise, Gastronomie bei den Ausflugszielen und weitere Extras sind nicht eingerechnet.</p><div class="table-scroll" role="region" aria-label="Geburtstag und eine erwachsene Begleitung: Essen oder Eintritt vergleichen" tabindex="0"><table><thead><tr><th scope="col">Besuch zu zweit</th><th scope="col">Rechnerischer Preis</th><th scope="col">Darauf kommt es an</th></tr></thead><tbody><tr><th scope="row"><a href="#watertuin-kosten">Watertuin: Buffet</a></th><td>30,50 Euro Mo/Mi/Do abends außer Feiertagen, 24. und 31.12.; 33,50 Euro Fr abends, am Wochenende, an Feiertagen sowie am 24. und 31.12.</td><td>Geburtstagskind gratis; eine erwachsene Begleitung zum Vollpreis. Reservierung und vollzahlende erwachsene Begleitung sind Pflicht; Dienstag-Ausnahme beachten.</td></tr><tr><th scope="row"><a href="https://shop.donauturm.at/Ticket-Erwachsener-SW10003" rel="noopener" data-track="deal_outbound">Donauturm: Eintritt mit Expresslift</a></th><td>18 Euro nach dem im offiziellen Onlineshop beworbenen Erwachsenenticket; kein bestätigter Kassenpreis.</td><td>Geburtstagseintritt am Front Desk mit Lichtbildausweis einlösen; Fenster zwei Tage davor bis zwei Tage danach. Rutsche der Begleitung kostet zusätzlich.</td></tr><tr><th scope="row"><a href="https://www.madametussauds.com/wien/tickets/" rel="noopener" data-track="deal_outbound">Madame Tussauds: Basiseintritt</a></th><td>26,50 Euro nach dem beworbenen Onlinepreis für eine Begleitung ab 15.</td><td>Geburtstagskind nur am Geburtstag mit amtlichem Lichtbildausweis gratis. Das ist kein bestätigter Kassenpreis und kein Gold- oder Kombiticket.</td></tr><tr><th scope="row"><a href="https://3dpicart-museum.at/" rel="noopener" data-track="deal_outbound">3D PicArt Museum: Eintritt</a></th><td>14 Euro Mo–Fr; 16 Euro am Wochenende und Feiertag für eine Begleitung ab 16.</td><td>Geburtstagskind genau am Geburtstag gratis. Socken mitnehmen; Nachweis vorher erfragen. Gruppen oder Ticket-Upgrades gesondert reservieren.</td></tr></tbody></table></div><h3>Geburtstagsticket und Begleitticket getrennt prüfen</h3><p>Beim <a href="https://www.donauturm.at/de/events-news-and-kulinarik/events/geburtstag-am-donauturm-wien/" rel="noopener">Donauturm-Geburtstagsangebot</a> ist die Reihenfolge entscheidend: Melde den Gratisanspruch am Front Desk <strong>vor dem Ticketkauf</strong> an. Für ein bereits gekauftes Geburtstagsticket gibt es laut Quelle keine nachträgliche Gutschrift oder Erstattung. Der Shoppreis von 18 Euro dient hier der Planung für die zahlende Person; Besuchstag, Timeslot und den passenden Kaufweg für euren gemeinsamen Besuch vorher abstimmen. Kaufe nicht vorsorglich zwei normale Tickets.</p><p>Bei <a href="https://www.madametussauds.com/wien/plane-deinen-besuch/vor-deinem-besuch/informationen-zum-besuch/" rel="noopener">Madame Tussauds</a> bleibt die Gratisregel vom beworbenen Onlinepreis getrennt: Geburtstag und amtlichen Ausweis prüfen, dann den Einlöseweg und das passende Begleitticket für denselben Besuchstag klären. Ein Pärchen- oder Kombiticket ist nicht automatisch die günstigere Lösung, wenn ein Geburtstagseintritt entfällt. Für mitgebuchte Extras ist keine kostenlose Teilnahme zugesagt.</p><h3>Aus dem Preisvergleich einen Besuch machen</h3><ol><li><strong>Leistung wählen:</strong> Buffet, Aussicht oder Museum? Ein günstiger Eintritt enthält kein kostenloses Mittagessen. Wer vor allem essen möchte, vergleicht die vollständigen Buffetkosten im <a href="#watertuin-kosten">Watertuin-Rechner</a>.</li><li><strong>Datum und Tarif prüfen:</strong> PicArt berechnet an Feiertagen den Wochenendtarif. Bei Watertuin gilt ebenfalls der Feiertagstarif; der sonst günstigere Montagabend reicht als Preisannahme nicht aus.</li><li><strong>Voraussetzungen mitnehmen:</strong> Ausweis und gegebenenfalls Reservierungsbestätigung bereithalten. Für die <a href="https://www.donauturm.at/public/de/gastronomie-and-shop/turm-rutsche/" rel="noopener">Donauturm-Rutsche</a> gelten auch beim Gratisvorteil mindestens sechs Jahre und 110 Zentimeter Körpergröße sowie die Sicherheits- und Betriebsbedingungen.</li><li><strong>Endpreis bestätigen:</strong> Prüft Preis und Verfügbarkeit am gewünschten Tag, bevor ihr bezahlt. Ein Onlinepreis beweist keinen identischen Kassenpreis; ein offenes Aktionsende garantiert keinen verfügbaren Termin.</li></ol><p>Die Geburtstagseintritte werden ohne festes Kalenderende beschrieben; Watertuin gilt bis auf Widerruf. Bei geändertem Angebot oder fehlendem Termin helfen <a href="/angebote-wien-heute.html">aktuelle Wien-Angebote</a> und der <a href="restaurant-gutscheine-wien.html">Restaurant-Gutschein-Check</a> als weitere Suchwege.</p>`],
      ['watertuin-kosten', 'Am Geburtstag gratis essen in Wien: Was kostet die Runde bei Watertuin?', `<p>Bei Watertuin in der <strong>Etrichstraße 23, 1110 Wien</strong> bleiben die Begleitkosten der entscheidende Teil eurer Rechnung. Die <a href="https://www.watertuin.at/aktionen" rel="noopener" data-track="deal_outbound">Geburtstagsaktion</a> setzt mindestens eine erwachsene Person zum normalen Vollpreis und eine Reservierung voraus. Allein gratis essen ist durch diese Bedingungen nicht abgedeckt. Die Voraussetzungen der Aktion wurden am <time datetime="2026-12-26">26. Dezember 2026</time> erneut abgeglichen.</p><h3>Zwei oder vier Erwachsene: so rechnest du den Buffetpreis</h3><p>Die <a href="https://www.watertuin.at/preise-sortiment" rel="noopener">offizielle Preisseite</a> nennt am <strong>20. Dezember 2026</strong> für Personen ab 16 Jahren zwei Tarife. Die folgenden Rechenbeispiele setzen voraus, dass genau eine Person den bestätigten Geburtstagsvorteil einlöst und alle anderen Erwachsene sind.</p><div class="table-scroll" role="region" aria-label="Watertuin-Gruppenkosten mit einem Geburtstagskind" tabindex="0"><table><thead><tr><th scope="col">Besuch</th><th scope="col">Preis je zahlender Person ab 16</th><th scope="col">Zu zweit insgesamt</th><th scope="col">Zu viert insgesamt</th></tr></thead><tbody><tr><th scope="row">Mo, Mi, Do abends, außer Feiertagen, 24. und 31.12.</th><td>30,50 Euro</td><td>30,50 Euro<br>eine Person zahlt</td><td>91,50 Euro<br>drei Personen zahlen</td></tr><tr><th scope="row">Freitag abends; Samstag, Sonntag, Feiertag, 24. und 31.12. mittags oder abends</th><td>33,50 Euro</td><td>33,50 Euro<br>eine Person zahlt</td><td>100,50 Euro<br>drei Personen zahlen</td></tr></tbody></table></div><p><strong>Heiligabend und Silvester 2026:</strong> Beide fallen auf einen Donnerstag. Die Preisliste führt den 24. und 31. Dezember trotzdem beim höheren Tarif. Fragt bei der Reservierung ausdrücklich, ob ihr die Geburtstagsaktion am Wunschtermin nutzen könnt. Bei zwei Erwachsenen spart die Runde rechnerisch einen von zwei Buffetpreisen; bei vier Erwachsenen einen von vier. Anreise und gesonderte Extras zusätzlich einplanen. Für Kinder und Jugendliche unter 16 gelten eigene Altersstaffeln: Sie passen nicht in diese Erwachsenentabelle. Mindestens eine erwachsene Vollzahlerin oder ein erwachsener Vollzahler bleibt Voraussetzung.</p><h3>Buffetende und Geburtstag am Dienstag beachten</h3><p>Laut <a href="https://www.watertuin.at/kontakt" rel="noopener">Kontaktseite</a> ist werktags am Dienstag geschlossen. Montag, Mittwoch, Donnerstag und Freitag ist von 17:30 bis 22 Uhr geöffnet; Samstag, Sonntag und Feiertag zusätzlich von 11:30 bis 16 Uhr. Das <strong>Speisen- und Getränkebuffet endet bereits um 15:30 beziehungsweise 21:30 Uhr</strong>. Eine späte Ankunft lässt entsprechend weniger Buffetzeit.</p><p>Für einen Geburtstag am Dienstag nennt die Aktion den folgenden Mittwoch oder Donnerstag als Ausnahme. Ist euer Wunschtag ein Feiertag, lasst Öffnung, Einlösung und Feiertagstarif gemeinsam bestätigen. Verschiebe einen Geburtstag an einem anderen Wochentag nicht eigenständig auf das Wochenende.</p><h3>Vor der Reservierung festhalten</h3><ol><li><strong>Gruppe nennen:</strong> Geburtstag, Besuchstag und Alter der Gäste angeben; den Gratisplatz ausdrücklich mitbestätigen lassen.</li><li><strong>Nachweis klären:</strong> Die Aktionsseite legt keinen bestimmten Geburtstagsnachweis fest. Frage, was du vorzeigen sollst.</li><li><strong>Endpreis bestätigen:</strong> Den passenden Tages- oder Feiertagstarif und mögliche Zusatzleistungen abgleichen. Ein anderer Gutschein ersetzt nicht automatisch die erforderliche vollzahlende Begleitung.</li></ol><div class="article-note"><strong>Laufend bis auf Widerruf</strong>Die am 20. Dezember 2026 geprüfte Aktion nennt kein kalendarisches Ende. Preise und Verfügbarkeit vor dem Besuch erneut prüfen. Für andere Restaurants helfen der <a href="restaurant-gutscheine-wien.html">Restaurant-Gutschein-Check</a> und <a href="guenstig-essen-wien.html#1110">günstig essen in Simmering</a>.</div>`],
      ['xxxlutz', 'XXXLutz: gratis Geburtstagsessen mit Preisepass-Gutschein', `<p>Eine weitere Möglichkeit für <strong>Geburtstag gratis essen in Wien</strong> ist ein persönlicher Restaurantgutschein von XXXLutz. Die am 28. Oktober 2026 geprüfte <a href="https://www.xxxlutz.at/c/preisepass-vorteile" rel="noopener" data-track="deal_outbound">offizielle Preisepass-Seite</a> nennt bei den Restaurantvorteilen eine gratis Geburtstagseinladung. Die <a href="https://www.xxxlutz.at/c/preisepass-vorteile" rel="noopener">Programm-FAQ</a> bestätigt: Registrierung und Nutzung des Preisepasses sind kostenlos; rund um den Geburtstag werden ein persönlicher Geburtstagsgutschein und ein zusätzlicher Restaurantgutschein per E-Mail an die hinterlegte Adresse geschickt.</p><h3>Erst den Restaurantgutschein prüfen, dann den Besuch planen</h3><p>Entscheidend ist der tatsächlich erhaltene Gutschein. Der Anbieter verweist für Ausnahmen und Gültigkeitszeitraum auf dessen Bedingungen. Daraus ergibt sich kein allgemein bestätigtes Zeitfenster von sieben, 14 oder 30 Tagen. Auch eine bestimmte Speise oder ein sofortiger Anspruch nach einer Anmeldung am Geburtstag ist auf den aktuellen öffentlichen Seiten nicht festgelegt.</p><ol><li><strong>Postfach und Preisepass abgleichen:</strong> Suche die persönliche Geburtstagsnachricht an der im Preisepass hinterlegten E-Mail-Adresse. Verwechsle den Restaurantgutschein nicht mit dem zusätzlichen 20-Euro-Geburtstagsgutschein: Dieser ist keine bestätigte 20-Euro-Essensgutschrift.</li><li><strong>Den vollständigen Gutschein lesen:</strong> Notiere den letzten Einlösetag, die angebotene Speise, mögliche Zusatzkäufe und die teilnehmenden Restaurants. Fehlt eine Angabe, kläre sie vor der Anfahrt mit dem gewählten Standort.</li><li><strong>Vor dem Bestellen vorzeigen:</strong> Halte Restaurantgutschein und Preisepass bereit und lass die Einlösung an der Kassa bestätigen. Getränke, Begleitpersonen und andere Bestellungen nur dann als umfasst rechnen, wenn der Gutschein das ausdrücklich einschließt.</li></ol><h3>Wiener Adresse und Küchenzeit getrennt prüfen</h3><p>Die <a href="https://www.xxxlutz.at/c/restaurant" rel="noopener">Restaurantübersicht</a> führt den Preisepass-Geburtstagsgutschein und verlinkt den Wiener Standort <a href="https://www.xxxlutz.at/c/restaurant-mahue" rel="noopener">XXXL Restaurant MaHü, Mariahilferstraße 121b, 1060 Wien</a>. Dort steht Montag bis Samstag 9–22 Uhr, warme Küche 11–21 Uhr; sonntags und feiertags ist geschlossen. <strong>Ob dein persönlicher Gutschein gerade dort gilt, musst du anhand seiner Einlösebedingungen vorab prüfen.</strong> Eine Standortadresse allein bestätigt noch keine Gutscheinteilnahme.</p><p>Ohne verfügbaren Restaurantgutschein solltest du für den Besuch den regulären Preis einplanen. Wenn du keine Mitgliedschaft möchtest, vergleiche stattdessen <a href="#watertuin-kosten">Watertuin mit verpflichtender vollzahlender Begleitung</a>. Für Essen ohne Geburtstagsvoraussetzung helfen die <a href="restaurant-gutscheine-wien.html">Restaurant-Gutscheine</a> und der <a href="guenstig-essen-wien.html">Bezirksguide</a>.</p><div class="article-note"><strong>Laufendes Programm, persönliches Gutscheinende</strong>Die geprüften aktuellen Programmseiten nennen kein festes Kalenderende für den Geburtstagsvorteil. Maßgeblich bleibt die Frist auf deinem Restaurantgutschein; das ist keine Zusage dauerhafter Verfügbarkeit. Ältere Scheckhefte oder andere Monatsaktionen ersetzen diese Bedingungen nicht.</div>`],
      ['geier', 'Geier in Wien: gratis Geburtstags-Salzstangerl für Kinder', `<p>Für einen Kindergeburtstag mit einer Jause zum Mitnehmen ergänzt Geier die Essensvorteile in diesem Guide. Auf der am 26. Dezember 2026 gelesenen <a href="https://www.geier.at/de/service/kinder-bei-geier.html" rel="noopener" data-track="deal_outbound">offiziellen Kinderseite</a> bietet die Bäckerei ein gratis Riesen-Geburtstags-Salzstangerl für Kinder <strong>unter zwölf Jahren</strong> an. Es muss vorbestellt und am Geburtstag in einem Geier-Geschäft abgeholt werden. Die <a href="https://www.geier.at/de/shop/produkt-detail/307/riesensalzstangerl.html" rel="noopener">Produktseite</a> beschreibt das Gebäck als 60 Zentimeter lang.</p><div class="article-note"><strong>Zwölfter Geburtstag: vorher klären</strong>Die Kinderseite nennt unter zwölf, die Produktseite dagegen bis zwölf Jahre. Für den zwölften Geburtstag ist der Anspruch deshalb nicht eindeutig bestätigt. Lass diesen Grenzfall vor der Bestellung von Geier klären.</div><h3>So planst du Vorbestellung und Abholung</h3><ol><li>Öffne das Geburtstagssalzstangerl-Formular auf der Kinderseite. Wähle eine dort angebotene Wiener Filiale sowie Datum und Uhrzeit der Abholung. Das Datum muss zur beschriebenen Geburtstagsaktion passen.</li><li>Plane die Bestellung vor dem Geburtstag. Die aktuelle Seite nennt keine feste Zahl an Vorlauftagen. Frage die gewünschte Filiale nach ihrem nötigen Vorlauf und einem möglichen Geburtstagsnachweis, statt eine spontane Ausgabe zu erwarten.</li><li>Lies die Formularbedingungen vor dem Senden. Neben Kontaktdaten, Adresse und Datenschutzerklärung enthält das Formular einen Zustimmungstext zur Verarbeitung der Daten von Kind und Elternteil für Werbe- und Informationszusendungen. Ob du diese Zustimmung geben möchtest, entscheidest du direkt beim Anbieter.</li><li>Prüfe die Rückmeldung von Geier. Die Seite kündigt eine E-Mail nach der Anfrage an; kontrolliere darin Filiale, Datum und Abholzeit. Bei fehlender oder unklarer Bestätigung klärst du die Abholung vor der Anfahrt.</li></ol><h3>Welche Wiener Filiale passt?</h3><p>Im Formular sind mehrere Wiener Geschäfte auswählbar. Ein Beispiel ist die <strong>Taborstraße 33, 1020 Wien</strong>; ein weiteres die <strong>Donaufelder Straße 22, 1210 Wien</strong>. Gleiche die Wunschfiliale mit der <a href="https://www.geier.at/de/standorte.html" rel="noopener">offiziellen Standortübersicht</a> ab. Deren Öffnungszeiten unterscheiden sich gerade an Samstagen, Sonn- und Feiertagen. Ein offenes Geschäft allein bestätigt noch keinen Abholtermin für das vorbestellte Gebäck.</p><p>Der Vorteil betrifft das Salzstangerl. Getränke, Belag, Torte oder eine komplette Kinderfeier sind dabei nicht zugesagt. Auf derselben Kinderseite stehen auch kostenpflichtige Feierangebote in Strasshof; diese liegen außerhalb Wiens und sind ein anderes Angebot. Ein festes kalendarisches Aktionsende wird für das Geburtstagssalzstangerl nicht genannt. Es ist hier als <strong>laufend</strong> eingeordnet; prüfe Bedingungen und Verfügbarkeit vor jeder Bestellung erneut.</p>`],
      ['mcdonalds', 'McDonald’s: Geburtstagspost für Kinder mit Gratisprodukt oder Rabatt', `<p>Die österreichische <a href="https://www.mcdonalds.at/smile/family" rel="noopener" data-track="deal_outbound">McDonald’s-Familienseite</a> bietet einen Geburtstagsbrief für Kinder an. Die <a href="https://www.mcdonalds.at/smile/family/agb" rel="noopener">offiziellen Bedingungen, Stand März 2026</a>, beschreiben den Inhalt genauer: einen Gutschein für ein <strong>gratis oder vergünstigtes Produkt</strong>. Ein bestimmtes Happy Meal, eine vollständige Mahlzeit oder eine kostenlose Geburtstagsparty sind damit nicht zugesagt. Für Wien kommt die Einlösung nur in einem teilnehmenden Restaurant infrage.</p><h3>Anmelden, Brief abwarten, Gutschein lesen</h3><p>Die Teilnahme ist kostenlos und richtet sich an volljährige Personen, die bis zu vier Kinder anmelden können. Das Programm läuft unabhängig vom Bonusprogramm myMcDonald’s; ein registriertes App-Konto ist dafür nicht erforderlich. Den Zugang findest du auf der Familienseite beim Geburtstagsbrief unter „Jetzt anmelden“.</p><ol><li><strong>Vor dem Geburtstag anmelden:</strong> Lies auf der <a href="https://www.mcdonalds.at/smile/family/familyplus/anmeldung" rel="noopener">offiziellen Anmeldeseite</a> die Bedingungen und Datenangaben. Für den Postversand nennt der Anbieter Name, E-Mail-Adresse, Postanschrift und Zustimmung zum Geburtstagsbrief. Eine feste Vorlauffrist oder rechtzeitige Zustellung nach kurzfristiger Anmeldung ist nicht zugesagt.</li><li><strong>Nach Erhalt unterscheiden:</strong> Steht auf eurem Gutschein ein Gratisprodukt oder ein Preisnachlass? Erst damit weißt du, ob noch ein Betrag zu bezahlen ist. Plane den Besuch erst mit dem tatsächlich eingetroffenen Brief.</li><li><strong>Wiener Einlösung prüfen:</strong> Kontrolliere Enddatum, Produkt und Restaurantteilnahme auf dem Gutschein vor der Anfahrt. Er gilt grundsätzlich einmalig, ist persönlich, nicht mit anderen Rabatten kombinierbar und nicht über McDelivery einlösbar.</li></ol><h3>Altersgrenze am zwölften Geburtstag zuerst klären</h3><p>Die Familienseite spricht von <strong>drei bis zwölf Jahren</strong>. Die Bedingungen lassen den Bezug zugleich mit Vollendung des zwölften Lebensjahres enden. Für den zwölften Geburtstag daher keinen Gutschein voraussetzen; die Grenze vorab beim Anbieter bestätigen lassen. Ein festes Kalenderende des Programms ist am 28. Oktober 2026 nicht genannt; die konkrete Einlösefrist steht auf eurem Gutschein.</p><div class="article-note"><strong>Für die Geburtstagsplanung</strong>Der Brief ist ein möglicher Produktvorteil für ein Kind. Reserviere deshalb keine bezahlte Feier allein in Erwartung eines bestimmten Geschenks. Wenn du heute ohne erhaltenen Brief etwas unternehmen möchtest, vergleiche die anderen <a href="#aktuell">Essen- und Eintrittsvorteile</a> samt ihren Voraussetzungen. Weitere Einlösetipps findest du unter <a href="gutscheine-wien.html">Gutscheine in Wien</a>.</div>`],
      ['vietsoup', 'Viet Soup in 1150 Wien: 20 Euro Geburtstagsrabatt ab 50 Euro', `<p>Wenn du deinen Geburtstag bei Viet Soup feiern möchtest, gibt es einen <strong>Rechnungsrabatt statt eines kostenlosen Gerichts</strong>. Die am <time datetime="2026-12-14">14. Dezember 2026</time> geprüfte <a href="https://vietsoup.at/" rel="noopener" data-track="deal_outbound">offizielle Restaurant-Website</a> nennt <strong>20 Euro Rabatt ab einer Rechnung von 50 Euro</strong>. Der Vorteil gilt im Restaurant; die Website bittet um rechtzeitige Tischreservierung. Ein genaues Einlösefenster rund um den Geburtstag nennt sie nicht. Lass deshalb Datum und Anwendung des Rabatts vor dem Besuch bestätigen.</p><p>Die <a href="https://vietsoup.at/pages/contact" rel="noopener">aktuelle Kontaktseite</a> bestätigt <strong>Märzstraße 108, 1150 Wien</strong> und die Telefonnummer 01 4116174 für Bestellung und Reservierung. Die frühere separate Geburtstags-Aktionsseite war beim aktuellen Abruf nicht mehr erreichbar. Die zuvor genannten 40 Euro Mindestkonsumation entsprechen nicht mehr dem aktuellen Text auf der Startseite.</p><h3>So viel bleibt nach dem Rabatt zu bezahlen</h3><p>Die folgenden Beispiele rechnen mit genau einem vollständig angewendeten 20-Euro-Geburtstagsrabatt auf eine berechtigte Rechnung. Es sind Rechenbeispiele, keine Menü- oder Gruppenpreise.</p><div class="table-scroll" role="region" aria-label="Viet-Soup-Rechnungsbeispiele mit einem Geburtstagsrabatt" tabindex="0"><table><thead><tr><th scope="col">Berechtigte Rechnung vor Rabatt</th><th scope="col">Geburtstagsrabatt</th><th scope="col">Rechnerisch zu bezahlen</th></tr></thead><tbody><tr><td>50 Euro</td><td>20 Euro</td><td>30 Euro</td></tr><tr><td>60 Euro</td><td>20 Euro</td><td>40 Euro</td></tr><tr><td>80 Euro</td><td>20 Euro</td><td>60 Euro</td></tr></tbody></table></div><p>Der Abzug bleibt in diesen Beispielen gleich, auch wenn die Rechnung steigt. Bestelle deshalb nicht allein für den Rabatt mehr, als du eigentlich möchtest. Unter 50 Euro Rechnung ist der Vorteil nach dem aktuellen Website-Text nicht vorgesehen. Der Restbetrag und gegebenenfalls nicht eingeschlossene Bestellungen bleiben zu bezahlen; eine komplett kostenlose Geburtstagsrunde ergibt sich daraus nicht.</p><h3>Bei der Reservierung diese Punkte klären</h3><ol><li><strong>Datum und Vorteil nennen:</strong> Nenne deine Geburtstagsfeier und lass den Termin sowie die Anwendung der 20 Euro ab 50 Euro Rechnung bestätigen. Reservieren kannst du über die <a href="https://vietsoup.at/pages/reservierung" rel="noopener">offizielle Reservierungsseite</a> oder telefonisch unter 01 4116174.</li><li><strong>Rechnung und Nachweis abstimmen:</strong> Frage, welche Bestellungen zur Rechnung zählen, welchen Geburtstagsnachweis du mitbringen sollst und wie die Rechnung einer Gruppe behandelt wird. Die Einladung, Freunde und Familie mitzubringen, nennt keine konkrete Mindestpersonenzahl.</li><li><strong>Einlöseumfang bestätigen:</strong> Kläre zusätzliche Gutscheine, getrennte Rechnungen und mögliche Ausschlüsse. Die Website nennt den Restaurantbesuch; eine Anwendung auf Liefer- oder Abholbestellungen ist damit nicht zugesagt.</li><li><strong>Vor der Bestellung abgleichen:</strong> Kontrolliere im Lokal die bestätigten Bedingungen und anschließend den Rechnungsabzug. Plane deine Bestellung anhand der aktuellen Speisekarte, nicht anhand eines vermeintlichen Gratis-Menüs.</li></ol><div class="article-note"><strong>Quellenstand: 14. Dezember 2026</strong>Die aktuelle Restaurant-Website nennt kein allgemeines Ablaufdatum und kein genaues Einlösefenster rund um den Geburtstag. Ein Besuch am Vorabend oder am folgenden Wochenende ist hier nicht zugesagt. Vor dem Besuch erneut bestätigen lassen. Vergleiche den Rabatt mit dem <a href="#watertuin-kosten">Watertuin-Buffet samt Begleitkosten</a> oder dem <a href="#xxxlutz">XXXLutz-Restaurantgutschein</a>. Für andere Tage helfen <a href="restaurant-gutscheine-wien.html">Restaurant-Gutscheine in Wien</a> und <a href="/angebote-wien-heute.html">aktuelle Wien-Angebote</a>.</div>`],
      ['madame-tussauds', 'Madame Tussauds Wien: gratis Eintritt genau am Geburtstag', `<p>Die <a href="https://www.madametussauds.com/wien/plane-deinen-besuch/vor-deinem-besuch/informationen-zum-besuch/" rel="noopener">offiziellen Besucherinformationen</a> bestätigen freien Eintritt <strong>für Geburtstagskinder jeden Alters am Geburtstag</strong>. Dafür musst du einen <strong>amtlichen Lichtbildausweis</strong> vorzeigen. Anders als beim Donauturm nennt Madame Tussauds keine Tage davor oder danach.</p><p>Der Standort liegt laut <a href="https://www.madametussauds.com/wien/plane-deinen-besuch/vor-deinem-besuch/anreise/" rel="noopener">offizieller Anreise</a> am <strong>Riesenradplatz 5–6, 1020 Wien</strong> im Prater. Über Praterstern erreichst du ihn mit U1 oder U2. Prüfe vor der Anfahrt die aktuellen Öffnungszeiten und lege den Ausweis für die Einlösung bereit. Ein festes Enddatum ist nicht genannt; der Vorteil ist laufend.</p><div class="article-note"><strong>Eintritt und Feier getrennt planen</strong>Der Vorteil umfasst den Eintritt des Geburtstagskindes. Kostenlose Begleittickets oder Zusatzleistungen werden in dieser Zusage nicht genannt. Organisierte <a href="https://www.madametussauds.com/wien/plane-deinen-besuch/weitere-informationen/kindergeburtstag/" rel="noopener">Kindergeburtstagsfeiern</a> bietet Madame Tussauds laut eigener Seite derzeit nicht an.</div>`],
      ['picart', '3D PicArt Museum: gratis Eintritt am Geburtstag in 1010 Wien', `<p>Die <a href="https://3dpicart-museum.at/happy-birthday/" rel="noopener" data-track="deal_outbound">offizielle Geburtstagsseite des 3D PicArt Museums</a> bestätigt ein kostenloses Eintrittsticket <strong>genau am Geburtstag</strong>. Der Standort ist laut <a href="https://www.3dpicart-museum.at/kontakt/" rel="noopener">Kontaktseite</a> in der <strong>Bösendorferstraße 2–4, 1010 Wien</strong>. Ein Zeitfenster davor oder danach ist nicht genannt.</p><h3>Was zahlt die Begleitung?</h3><p>Für eine zweite erwachsene Person nennt das <a href="https://3dpicart-museum.at/" rel="noopener">Museum</a> regulär 14 € von Montag bis Freitag und 16 € an Samstagen, Sonntagen und Feiertagen. Das ist der Gesamtpreis für zwei Erwachsene, wenn ein Geburtstagsticket gratis ist. Eigene Kamera oder Handy mitnehmen: Ihr werdet selbst Teil der Motive.</p><p>Geburtstagsangebot und reguläre Erwachsenenpreise geprüft am <time datetime="2026-12-20">20. Dezember 2026</time>.</p>`],
      ['museum-illusionen', 'Museum der Illusionen: Geburtstagskind gratis im bezahlten Kinderfeier-Paket', `<p>Beim <a href="https://museumderillusionen.at/museum-kinder-wien/kindergeburtstag/" rel="noopener" data-track="deal_outbound">Museum der Illusionen Wien</a> in der <strong>Wallnerstraße 4, 1010 Wien</strong> gilt das Gratisversprechen für die <strong>gebuchte Deluxe-Kinderfeier</strong>. Die Geburtstagsseite nennt <strong>490 Euro für bis zu zehn eingeladene Kinder</strong>; das Geburtstagskind ist gratis. Ein kostenloser regulärer Museumseintritt allein wegen des Geburtstags ist damit nicht bestätigt.</p><h3>Was im Paket steht und vor der Zusage offenbleibt</h3><p>Genannt werden ein Geburtstagsraum für zehn Freunde und zwei Begleitpersonen, Partyhost, eine 30-minütige Zaubershow, Spiele, Schokoladentorte, Bio-Säfte und Snacks. Zwei Pizzen kosten auf Anfrage zusätzlich 40 Euro: Mit dieser Option ergeben sich rechnerisch <strong>530 Euro</strong>, bevor andere vereinbarte Extras dazukommen. Ein Elternteil soll trotz Partyhost in der Nähe bleiben; Allergien vorher besprechen.</p><p>Die Seite führt gleichzeitig <strong>39 Euro je weiterem Kind</strong> und <strong>maximal 13 Personen</strong> an. Deshalb die Zusammensetzung aus Geburtstagskind, Gästen und Erwachsenen ausdrücklich bestätigen lassen, bevor ihr zusätzliche Kinder einladet. Termine werden täglich um 11 oder 15 Uhr bei maximal drei Stunden Dauer angeboten. Das Formular ist eine Anfrage; die Antwort des Museums abwarten.</p><div class="article-note"><strong>Für die Entscheidung</strong>Das Paket passt zur geplanten Kinderfeier. Für einen einzelnen Gratisbesuch vergleiche <a href="#madame-tussauds">Madame Tussauds</a> und <a href="#picart">3D PicArt</a>. Am 28. Oktober 2026 nennt die Paketquelle kein festes Kalenderende, keinen bestimmten Buchungsvorlauf und kein Geburtstags-Zeitfenster. Wunschtermin, Alter, Nachweis und verbindlichen Gesamtpreis vor der Buchung klären.</div>`],
      ['bruenner-stadl', 'XXL Brünner Stadl: gratis Geburtstagstorte in Floridsdorf?', `<p>Wer <strong>Geburtstag gratis essen in Wien</strong> sucht, sollte zwischen einer Mahlzeit und einem Geburtstags-Extra unterscheiden: Beim <a href="https://www.derstadl.at/" rel="noopener" data-track="deal_outbound">XXL Brünner Stadl</a> in der <strong>Brünner Straße 44, 1210 Wien</strong> nennt die Homepage für eine Geburtstagsfeier <strong>ab vier Personen</strong> eine kostenlose Torte samt Wunderkerzen und Tischdekoration. Ein Gratis-Hauptgericht ist damit nicht zugesagt; Speisen und Getränke gehören in eure Kostenplanung.</p><p>Die <a href="https://www.derstadl.at/feste-feiern" rel="noopener">offizielle Seite für Feiern</a> formuliert dagegen <strong>Torte oder Sekt</strong> plus Tischdeko und Wunderkerzen. Kläre deshalb vorab, welche Variante ihr bekommt, wie groß die Torte ist und ob sie zu Allergien oder Ernährungswünschen passt. Torte und Sekt zusammen sind nicht bestätigt. Die Quelle spricht von einer Feier ab vier Personen, nicht von vier zusätzlichen Freunden.</p><h3>So planst du die Geburtstagsrunde</h3><ol><li><strong>Rechtzeitig reservieren:</strong> Geburtstag, Termin und Zahl der Gäste angeben. Für größere Veranstaltungen ist das <a href="https://www.derstadl.at/reservierung" rel="noopener">Formular eine Anfrage</a>; die Bestätigung per Telefon oder E-Mail abwarten.</li><li><strong>Terminregel erfragen:</strong> Ein genaues Zeitfenster um den Geburtstag, ein bestimmter Nachweis und eine feste Vorlauffrist werden nicht genannt. Bestätige auch Ruhetage und Feiertagsöffnung für deinen Termin.</li><li><strong>Gesamtpreis abstimmen:</strong> Menü beziehungsweise Bestellung, mögliche Raumkosten und sonstige Extras klären. Die kostenlosen Geburtstags-Zugaben machen die Restaurantrechnung der Gruppe nicht kostenlos.</li></ol><div class="article-note"><strong>Buffet oder Torte?</strong>Bei <a href="#aktuell">Watertuin</a> ist die Mahlzeit des Geburtstagskindes unter den dortigen Bedingungen gratis; im Stadl geht es um Extras zur Feier. Beide Angebote wurden am 28. Oktober 2026 offiziell nachgelesen. Der Stadl nennt kein festes kalendarisches Ende und keinen Mindestkonsum für die Zugaben; deren konkrete Einlösung vor der Reservierung bestätigen lassen.</div>`],
      ['starbucks', 'Starbucks: Gratis-Geburtstagsgetränk für Gold-Mitglieder', `<p>Die <a href="https://www.starbucks.at/de/rewards" rel="noopener">österreichische Rewards-Seite</a> führt das Geburtstagsgetränk als Vorteil für <strong>Gold-Mitglieder</strong>. Laut <a href="https://www.starbucks.at/de/faq-rewards" rel="noopener">offizieller FAQ</a> erfordert Gold 1.500 Sterne innerhalb von zwölf Monaten. Bei regulär zehn Sternen pro Euro entsprechen 1.500 Sterne rechnerisch 150 € Umsatz ohne Bonussterne. Eine Anmeldung allein reicht nicht; der Reward ist kein Grund, eigens dafür 150 € auszugeben.</p><p>Die <a href="https://www.starbucks.at/de/rewards/rewards-terms-and-conditions" rel="noopener">Nutzungsbedingungen</a> nennen ein handgemachtes Gratisgetränk pro Jahr. Hinterlege Tag und Monat des Geburtstags im Konto: Der Reward wird am Geburtstag gutgeschrieben und gilt ab Ausstellung <strong>30 Tage</strong>. Zur Einlösung brauchst du den Mitglieder-QR-Code in der App oder deine registrierte Starbucks Card; ein zusätzlicher Kauf bei der Einlösung ist dort nicht genannt.</p><ol><li>Kontostatus, gespeicherten Geburtstag und Reward prüfen.</li><li>Eine teilnehmende Filiale wählen, etwa <a href="https://millennium-city.at/shop/starbucks/" rel="noopener">Starbucks in der Millennium City</a>, Handelskai 94–96, 1200 Wien. Die FAQ schließt Flughafen Wien und Parndorf Fashion Outlet Center aus.</li><li>Den Geburtstags-Reward vor der Bestellung angeben und App oder Card vorzeigen.</li></ol><p>Am <time datetime="2026-12-10">10. Dezember 2026</time> geprüft. Die 30 Tage betreffen deinen einzelnen Reward. Weitere Tipps: <a href="app-gutscheine-wien.html">App-Gutscheine in Wien</a> und <a href="gratis-kaffee-wien.html">Gratis Kaffee in Wien</a>.</p>`],
      ['cineplexx', 'Cineplexx: gratis Kinoticket beim Kindergeburtstag mit vier Freunden', `<p>Die offizielle <a href="https://cineplexx.at/info/family-film-club" rel="noopener" data-track="deal_outbound">Family-Film-Club-Seite von Cineplexx Österreich</a> nennt beim Kindergeburtstag ein <strong>kostenloses Kinoticket für das Geburtstagskind</strong>. Dazu gibt es für jedes Kind ein Popcorn (32 oz) und Einladungskarten. Der Vorteil ist <strong>auch ohne Family-Film-Club-Mitgliedschaft</strong> möglich. Er setzt aber mindestens <strong>vier Freunde</strong> zusätzlich zum Geburtstagskind voraus und ist einmal im Jahr innerhalb von <strong>14 Tagen vor oder nach dem Geburtstag</strong> einlösbar.</p><p>Die Altersgrenze ist wichtig: Cineplexx beschreibt den Geburtstagsvorteil mit <strong>bis zum 13. Geburtstag</strong> und sagt, dass er mit diesem Geburtstag endet. Eine allgemein kostenlose Kinokarte für Erwachsene oder alle Jugendlichen ist damit nicht zugesagt. Wenn ihr genau den 13. Geburtstag feiern möchtet, klärt den Grenzfall vor der Reservierung direkt mit dem Kino.</p><h3>Was kostet die Gruppe trotz Gratis-Ticket?</h3><p>Die am 28. Oktober 2026 geprüfte Angebotsseite nennt für Freunde bis 14 Jahre <strong>8 Euro pro Ticket</strong>. Vier passende Freundetickets ergeben damit <strong>32 Euro Grundkosten</strong>. Das ist eine Rechnung aus dem angegebenen Einzelpreis, kein Festpreis für die gesamte Feier. Für 3D, Überlänge und Cinegold können Zuschläge dazukommen; in Premium-Sälen gilt für die Freunde der reguläre Kinderpreis zuzüglich Aufpreisen. Ein Ticket für eine erwachsene Begleitung ist in dieser Rechnung nicht enthalten. Sondervorstellungen und die Kombination mit anderen Angeboten sind ausgeschlossen.</p><h3>So planst du den Kinogeburtstag in Wien</h3><ol><li>Besuchstag im 14-Tage-Fenster wählen und die Altersregeln für Geburtstagskind und Freunde abgleichen.</li><li>Mindestens vier Freunde einplanen und den gewünschten Film an der Kinokassa reservieren; Preis, Format, verfügbare Plätze und Zuschläge dort bestätigen.</li><li>Geburtstag mit amtlichem Lichtbildausweis oder einem entsprechenden Nachweis belegen. Kläre vorher, welchen Nachweis das Kino für euer Kind akzeptiert.</li><li>Die Geburtstagstickets am Tag der Vorstellung an der Kassa kaufen und den Vorteil vor dem Bezahlen nennen.</li></ol><p>Ein Wiener Standort ist laut <a href="https://cineplexx.at/cinemas/Cineplexx-Millennium-City" rel="noopener">offizieller Kinoseite</a> Cineplexx Millennium City, <strong>Wehlistraße 66, 1200 Wien</strong>; Handelskai ist mit U6 und S-Bahn erreichbar. Die gesondert angebotene Geburtstagsraum-Miete gehört nicht automatisch zum Gratis-Ticket. Prüfe die konkrete Buchung mit deinem Kino.</p><div class="article-note"><strong>Laufend, mit klaren Bedingungen</strong>Die Quelle nennt kein festes Aktionsende. Das persönliche 14-Tage-Fenster ist kein Enddatum der gesamten Aktion. Für einen Kinoabend außerhalb dieses Geburtstagsangebots findest du im <a href="kinodonnerstag-wien-drei.html">Drei-KinoDonnerstag-Guide</a> einen anderen Einlöseweg; die Vorteile sind nicht als kombinierbar zugesagt.</div>`],
      ['nowayout', 'NoWayOut Wien: am Geburtstag gratis im Escape Room spielen', `<p>Die <a href="https://www.nowayout-escape.at/de/special-offers/" rel="noopener" data-track="deal_outbound">Wiener Sonderangebote von NoWayOut</a> nennen ein kostenloses Spiel für das Geburtstagskind <strong>sieben Tage vor bis sieben Tage nach dem Geburtstag</strong>. Nötig sind <strong>mindestens vier Spielende insgesamt</strong>, also das Geburtstagskind und mindestens drei weitere Personen. Diese zahlen den regulären Preis. Die ebenfalls geprüfte Geburtstagsseite bestätigt den Gratisplatz in der Geburtstagswoche. Allerdings zeigt die Sonderangebotskarte zusätzlich die Datumszeile „7 Jan–14 Feb“, die auch auf anderen Karten erscheint. Die Seiten erklären diese Abweichung nicht. Die heutige Gültigkeit für euren konkreten Termin ist deshalb vor der Buchung direkt zu bestätigen; ein eindeutiges allgemeines Aktionsende lässt sich daraus nicht ableiten.</p><h3>Passt der Escape Room zu eurer Gruppe?</h3><p>Der Wiener Standort liegt in der <strong>Rauhensteingasse 7, 1010 Wien</strong>. Die <a href="https://www.nowayout-escape.at/de/birthday-parties/" rel="noopener">Geburtstagsseite</a> nennt Buchung online, telefonisch oder per E-Mail, etwa 60 Minuten Spielzeit und Ankunft mindestens 15 Minuten vorher. Plane die Anreise deshalb mit Puffer.</p><p>Für Kinder unterscheiden sich die Angaben zur Erwachsenenbegleitung zwischen Geburtstagsseite, <a href="https://www.nowayout-escape.at/de/faq/" rel="noopener">FAQ</a> und <a href="https://www.nowayout-escape.at/de/terms-and-conditions/" rel="noopener">AGB</a>: unter zwölf, unter zehn beziehungsweise bis zwölf Jahre. Die AGB verlangen außerdem bei 12- bis 14-Jährigen eine erwachsene Person vor Ort, die außerhalb des Spielraums warten kann. Lass Raum, Alter und Begleitung bei der Buchung bestätigen. Die Horror-Räume The Nun und The Unknown sind laut FAQ ab 14 Jahren; unter 16 ist Erwachsenenbegleitung nötig. Mit Live-Schauspieler nennt die FAQ zusätzlich das Einverständnis der Erziehungsberechtigten. Die Raumwahl ist daher mehr als eine Preisfrage.</p><h3>So vermeidest du Überraschungen beim Bezahlen</h3><ol><li>Besuchstag, Zahl und Alter aller Spielenden nennen und den Geburtstagsvorteil ausdrücklich anfragen.</li><li>Fragen, welcher Geburtstagsnachweis akzeptiert wird und wie der Vorteil bei eurer Buchung berücksichtigt wird. Die Angebotsseite legt dafür keinen konkreten Nachweis fest.</li><li>Den Gesamtpreis für den gewählten Raum und Termin bestätigen lassen, einschließlich möglicher Extras wie eines Schauspielers.</li><li>Prüfen, ob das Geburtstagskind tatsächlich mit 0 Euro und alle übrigen Personen mit dem vereinbarten regulären Preis gerechnet sind.</li></ol><div class="article-note"><strong>Gratis für eine Person, keine kostenlose Gruppenfeier</strong>Bei vier Spielenden bleiben drei regulär zahlende Personen. Anders als beim Cineplexx-Kindergeburtstag sind hier nicht vier zusätzliche Freunde nötig. Ein pauschaler Begleitrabatt oder ein fixer Gesamtpreis ist für dieses Wiener Geburtstagsangebot nicht zugesagt. Für weitere Freizeitideen vergleiche <a href="kostenlose-freizeitangebote-wien.html">kostenlose Freizeitangebote in Wien</a>.</div>`],
      ['donauturm-ticketkauf', 'Donauturm: Gratis-Eintritt vor dem Ticketkauf einlösen', `<p>Die <a href="https://www.donauturm.at/de/events-news-and-kulinarik/events/geburtstag-am-donauturm-wien/" rel="noopener">offizielle Geburtstagsseite</a> nennt einen entscheidenden Schritt: Melde dich <strong>vor dem Ticketkauf</strong> mit gültigem Lichtbildausweis am Front Desk. Der Vorteil wird nicht automatisch berücksichtigt. Bereits gekaufte Eintritts- oder Rutschentickets werden dafür laut Anbieter nachträglich weder angerechnet noch storniert oder erstattet.</p><p>Plane deshalb zuerst das zulässige Besuchsdatum, dann die Einlösung vor Ort und erst danach Tickets für die Begleitung. Das Fenster von zwei Tagen vor bis zwei Tagen nach dem Geburtstag lässt sich nicht verlängern oder auf einen anderen Termin übertragen.</p>`],
      ['minigolf', 'Balls&Clubs Wien: Minigolf am Geburtstag gratis', `<p>Die <a href="https://www.ballsandclubs.at/special-offers/" rel="noopener" data-track="deal_outbound">offizielle Sonderangebotsseite von Balls&amp;Clubs</a> nennt kostenloses Minigolf für das Geburtstagskind <strong>sieben Tage vor bis sieben Tage nach dem Geburtstag</strong>. Die <a href="https://www.ballsandclubs.at/birthday-parties/" rel="noopener">Geburtstagsseite</a> bestätigt eine <strong>Gruppe ab vier Personen insgesamt</strong>: Das Geburtstagskind und drei weitere Spielende reichen für diese Mindestgröße. Die Geburtstagsseite nennt für alle anderen den regulären Preis; die FAQ der Sonderangebotsseite nennt dagegen 10 Prozent Rabatt für Gäste. Lass den Begleitpreis ausdrücklich bestätigen.</p><p>Die Indoor-Anlage mit <strong>18 Löchern</strong> liegt laut <a href="https://www.ballsandclubs.at/contact/" rel="noopener">Kontaktseite</a> in der <strong>Wollzeile 16, 1010 Wien</strong>. Das ist eine weitere Möglichkeit für eine Geburtstagsaktivität in der Innenstadt. Die Sonderangebotsseite nennt neben dem genauen ±7-Tage-Fenster auch verkürzt eine „Geburtstagswoche“. Bestätige deshalb deinen konkreten Besuchstag bei der Buchung. Ein festes kalendarisches Aktionsende ist nicht angegeben.</p><h3>Was kostet die Begleitung beim Minigolf?</h3><p>Die <a href="https://www.ballsandclubs.at/minigolf/" rel="noopener">Minigolfseite</a> zeigt am 28. Oktober 2026 <strong>24,90 Euro pro Erwachsenem</strong> und <strong>19,90 Euro pro Kind</strong>; das Buchungsfeld bezeichnet Kinder als „bis 14 Jahre“. Für ein Geburtstagskind mit drei erwachsenen Mitspielenden ergeben sich rechnerisch <strong>74,70 Euro Spielkosten der Begleitung</strong>. Das ist kein zugesagter Paketpreis. Getränke, Speisen und eine weitere Runde separat einplanen. Wegen der abweichenden 10-Prozent-Angabe in der Sonderangebots-FAQ rechnen wir vorsichtig mit dem regulären Tarif; ein Begleitrabatt ist erst nach Bestätigung für euren Termin einzuplanen.</p><h3>Vor der Reservierung klären</h3><ol><li><strong>Termin und Gruppe festlegen:</strong> Mindestens vier Personen zählen, den Geburtstag bei der Online-, Telefon- oder E-Mail-Buchung nennen und die Einlösung für diesen Tag bestätigen lassen.</li><li><strong>Nachweis und Endpreis erfragen:</strong> Die Angebotsseiten legen keinen bestimmten Geburtstagsnachweis fest. Frage, was du vorzeigen sollst und wie der Gratisplatz verrechnet wird.</li><li><strong>Begleitung für Kinder abstimmen:</strong> Die Geburtstagsseite nennt Begleitung unter zwölf Jahren, die <a href="https://www.ballsandclubs.at/terms-and-conditions/" rel="noopener">AGB</a> bis zwölf und zusätzlich eine erwachsene Person am Standort für Zwölf- bis Vierzehnjährige. Kläre den konkreten Altersfall, statt daraus eine pauschale Zusage abzuleiten.</li><li><strong>Zeit und Verpflegung planen:</strong> Der Anbieter empfiehlt mindestens 15 Minuten vor Spielbeginn anzukommen und nennt ungefähr 60 Minuten Spielzeit. Mitgebrachte Torte oder Essen vorher anfragen; die AGB erlauben Speisen und Getränke nicht in den Spielräumen.</li></ol><div class="article-note"><strong>Vier insgesamt ist nicht vier zusätzlich</strong>Bei Balls&amp;Clubs und NoWayOut genügt die genannte Mindestgruppe aus Geburtstagskind plus drei weiteren Spielenden. Das Cineplexx-Kindergeburtstagsangebot verlangt dagegen vier zusätzliche Freunde. Alle drei Vorteile haben eigene Bedingungen und sind getrennt zu buchen.</div>`],
      ['dienstag', 'Geburtstag gratis planen: Welcher Tag passt für Essen und Eintritt?', `<p>Die beiden Zeitfenster sind nicht gleich. Bei Watertuin gilt der Vorteil grundsätzlich nur am Geburtstag; fällt dieser auf einen Dienstag, nennt der Anbieter ausdrücklich den folgenden Mittwoch oder Donnerstag. Der Donauturm lässt die Einlösung bis zu zwei Tage vor oder nach dem Geburtstag zu.</p><h3>Wochentags-Planer für beide Vorteile</h3><p>Die folgende Übersicht rechnet nur die offiziell genannten Zeitfenster um. Sie ist keine gemeinsame Buchung: Für Watertuin bleiben Reservierung und eine vollzahlende erwachsene Begleitung nötig; für den Donauturm gelten Lichtbildausweis und Einlösung am Front Desk.</p><table><thead><tr><th scope="col">Geburtstag ist am …</th><th scope="col">Watertuin: gratis essen &amp; trinken</th><th scope="col">Donauturm: gratis Eintritt &amp; Rutsche</th></tr></thead><tbody><tr><td>Montag</td><td>Montag</td><td>Samstag bis Mittwoch</td></tr><tr><td>Dienstag</td><td>Mittwoch oder Donnerstag</td><td>Sonntag bis Donnerstag</td></tr><tr><td>Mittwoch</td><td>Mittwoch</td><td>Montag bis Freitag</td></tr><tr><td>Donnerstag</td><td>Donnerstag</td><td>Dienstag bis Samstag</td></tr><tr><td>Freitag</td><td>Freitag</td><td>Mittwoch bis Sonntag</td></tr><tr><td>Samstag</td><td>Samstag</td><td>Donnerstag bis Montag</td></tr><tr><td>Sonntag</td><td>Sonntag</td><td>Freitag bis Dienstag</td></tr></tbody></table><p>Nur bei einem Dienstag-Geburtstag überschneiden sich laut diesen Regeln beide Watertuin-Ausnahmetage mit dem Donauturm-Fenster. Auch dann sind es zwei getrennte Vorteile und keine Zusage, sie zu kombinieren oder am selben Tag ohne eigene Reservierung und Einlösung zu nutzen.</p><div class="article-note"><strong>Praktisch planen</strong>Für Watertuin zuerst den Reservierungstermin sichern. Den Donauturm-Vorteil löst du separat vor Ort ein; eine Reservierung im Turm Café oder Restaurant kann den Besuch ergänzen, ersetzt aber laut Angebotsseite nicht den Front-Desk-Ablauf für den Gratis-Eintritt.</div>`],
      ['feier', 'Gratis Eintritt ist keine kostenlose Geburtstagsfeier', `<p>Der Donauturm trennt den Gratis-Eintritt klar von Restaurant und Feier. Wer nach der Einlösung am Front Desk mit einer Gruppe essen möchte, plant Tisch und Konsumation separat. Für eine eigene Torte nennt die offizielle <a href="https://www.donauturm.at/de/events-news-and-kulinarik/events/geburtstagsfeiern-am-donauturm/" rel="noopener">Geburtstagsfeier-Seite</a> diese Regeln: Im Turm Restaurant ist sie bei Reservierungen ab sechs Personen und entsprechender Konsumation möglich; bei kleineren Reservierungen nennen die <a href="https://www.donauturm.at/de/gastronomie-and-shop/turm-restaurant/" rel="noopener">Restaurantseite</a> und die Feierseite ein <strong>Gabelgeld</strong>, widersprechen sich aber zur Abrechnung pro Torte oder pro Person. Lass Betrag und Abrechnung vor der Reservierung direkt bestätigen. Im Turm Café sind mitgebrachte Torten nicht erlaubt.</p><p>Eine Torte vom Donauturm solltest du laut Anbieter spätestens drei Werktage vor dem Reservierungsdatum bestellen. Das ist ein eigener Planungsschritt und gehört nicht zum Geburtstagsvorteil. So bleibt die Zusage korrekt: kostenlos sind beim Donauturm Eintritt und eine Rutschenfahrt für das Geburtstagskind; Essen, Torte und die Gruppe werden getrennt vereinbart.</p><div class="article-note"><strong>Für die Reservierung bereithalten</strong>Anzahl der Personen, Restaurant oder Café, gewünschte Torte und Geburtstagstermin. Den Gratis-Eintritt löst du trotzdem mit Lichtbildausweis direkt am Front Desk ein.</div>`],
      ['stadtjubiläum', 'Geburtstagsjubiläum der Stadt Wien: Sonderfall ab 90', `<p>Neben kommerziellen Aktionen gibt es einen öffentlichen, klar abgegrenzten Geburtstagsvorteil: Die <a href="https://www.wien.gv.at/amtswege/geburtstagsjubilaeum-anmeldung" rel="noopener">Stadt Wien</a> nennt für berechtigte Wiener*innen zum 90., 95., 100. Geburtstag und danach eine Anerkennungsgabe in Form eines Geldbetrags sowie ein Glückwunschschreiben. Das ist kein Restaurant-, Eintritts- oder App-Gutschein.</p><p>Die Amtsseite nennt dafür österreichische Staatsbürgerschaft und Hauptwohnsitz in Wien. Laut Stadt erhalten Jubilar*innen vier bis sechs Wochen vor dem Geburtstag ein Schreiben mit Antwortformular; die Terminvereinbarung erfolgt anschließend mit der zuständigen Bezirksvorstehung. Die Anmeldung selbst ist kostenlos. Prüfe den aktuellen Brief oder das <a href="https://www.wien.gv.at/zusammenleben/geburtstagsjubilaeen" rel="noopener">städtische Jubiläumsportal</a>, bevor du einen Termin erwartest.</p>`],
      ['golfrausch', 'Golfrausch im Auhof Center: Was kostet Minigolf am Geburtstag?', `<p>Bei <a href="https://www.golfrausch.at/events/geburtstag-feiern/" rel="noopener" data-track="deal_outbound">Golfrausch in 1140 Wien</a> spielt das Geburtstagskind gratis. Entscheidend ist die genauere Regel in den Anbieter-FAQ: <strong>Sechs zahlende Personen</strong> sind nötig. Mit dem Geburtstagskind seid ihr also mindestens zu siebt. Der Vorteil gilt auch ohne Party-Paket zum regulären Eintritt. Die Seite nennt kein verbindliches Einlösefenster rund um den Geburtstag; kläre Besuchstag und Nachweis vorab.</p><ul><li><strong>Kinder:</strong> Als regulären Kindertarif nennt Golfrausch 10 € pro zahlendem Kind je Erlebniswelt. Sechs Kinder zum Kindertarif ergeben mit Gratis-Geburtstagskind 60 € fürs Spiel in einer Welt. Eine erwachsene Aufsicht muss mitkommen; ihre allfälligen Spielkosten, Getränke und Extra-Leistungen sind im Beispiel nicht enthalten.</li><li><strong>Erwachsene:</strong> Der Standardtarif wird mit ab 15 € pro Person und Welt angegeben. Bei sechs zahlenden Erwachsenen sind das ab 90 € für eine Welt; der Anbieter soll den Endpreis für eure Buchung bestätigen.</li></ul><p><strong>Adresse:</strong> Auhof Center, Albert-Schweitzer-Gasse 6, Top 103 und 105, 1140 Wien. Wenn ihr weniger seid, vergleiche <a href="#minigolf">Balls&amp;Clubs ab vier Personen insgesamt</a>. Die beiden Betreiber haben unterschiedliche Bedingungen. Golfrausch: Preise und Teilnahmebedingungen online geprüft am <time datetime="2026-12-26">26. Dezember 2026</time>.</p>`],
      ['schnellvergleich', 'Mit Kindern unterwegs', `<p>Ein <a href="#geier">vorbestelltes Salzstangerl</a> ist ein Geschenk zum Abholen. Ein Eintritt im Rahmen einer gebuchten Feier ist etwas anderes: Für Indoor-Minigolf vergleiche auch <a href="#golfrausch">Golfrausch in 1140 Wien</a>. Vergleiche bei <a href="#cineplexx">Cineplexx</a> und der <a href="#therme-wien">Therme Wien</a> die notwendige Gruppengröße und die Kosten für die übrigen Kinder.</p>`],
      ['therme-wien', 'Therme Wien: gratis Tageseintritt beim gebuchten Kindergeburtstag', `<p>Die <a href="https://thermewien.at/bereich/erlebnisstein-und-wildnis/" rel="noopener" data-track="deal_outbound">aktuelle Kinderthermen-Seite der Therme Wien</a> verlinkt ihr <a href="https://thermewien.at/wp-content/uploads/2025/10/Formular-Kindergeburtstag-1025.pdf" rel="noopener">Anmeldeformular für Kindergeburtstage (PDF)</a>. Darin ist bei allen angebotenen Paketen der <strong>Thermen-Tageseintritt für das Geburtstagskind kostenlos</strong>. Das Angebot richtet sich an Kinder <strong>ab fünf Jahren</strong> und ist ab <strong>fünf Kindern einschließlich Geburtstagskind</strong> buchbar. Es ist ein Vorteil innerhalb einer bezahlten Feier.</p><h3>Was kostet die Geburtstagsgruppe?</h3><ul><li><strong>Kleine Jause: 39 Euro für fünf Kinder.</strong> Kleine Schokotorte und eine Flasche Kindersekt.</li><li><strong>Große Jause: 72 Euro für bis zu zwölf Kinder.</strong> Große Schokotorte und zwei Flaschen Kindersekt.</li><li><strong>Geburtstagsessen: 11 Euro je Kind.</strong> Speisen mit Pommes und Kindergetränk; für fünf Kinder rechnerisch 55 Euro.</li></ul><p>Alle drei Varianten sind ohne Animation. Die <strong>Eintritte der übrigen Kinder und der Erwachsenen</strong> sind nicht im Paket enthalten. Bei fünf Kindern plus einer erwachsenen Aufsicht bedeutet die kleine Jause deshalb: 39 Euro Paketpreis <strong>plus vier Kindereintritte plus mindestens einen Erwachseneneintritt</strong>. Lass dir diese Eintrittspreise und mögliche Extras für euren Termin bestätigen; 39 Euro sind kein Gesamtpreis für den Thermenbesuch.</p><h3>Vier Wochen vorher anmelden und den Termin bestätigen lassen</h3><ol><li>Wunschtag, Kinderzahl und Paket wählen. Feiertage sowie Weihnachts- und Semesterferien sind laut Formular ausgeschlossen.</li><li>Das ausgefüllte Formular <strong>mindestens vier Wochen vor dem Termin</strong> an das im PDF genannte Geburtstagsteam schicken. Erst nach Verfügbarkeitsprüfung kommt die Terminbestätigung.</li><li>Vorher den Gesamtpreis sowie einen gegebenenfalls nötigen Geburtstagsnachweis klären. Am Besuchstag erfolgt der Check-in am <strong>Info Desk</strong>.</li></ol><p>Mindestens eine erwachsene Begleitperson muss während des <strong>gesamten Aufenthalts die Aufsicht</strong> übernehmen. Eigene Speisen, Geburtstagstorten und Getränke sind nicht erlaubt. Die Lage bestätigt die <a href="https://thermewien.at/kontakt/" rel="noopener">offizielle Kontaktseite</a>: <strong>Kurbadstraße 14, 1100 Wien</strong>, erreichbar mit der U1 bis Oberlaa.</p><div class="article-note"><strong>Für welchen Geburtstag passt das?</strong>Für eine geplante Kinderfeier mit genügend Vorlauf. Das Formular bestätigt keinen allgemeinen Gratis-Eintritt für Erwachsene am Geburtstag und kein festes Plus/minus-Tage-Fenster. Datum und Einlösung mit dem Geburtstagsteam vereinbaren. Das am 28. Oktober 2026 verlinkte Formular nennt Angebote ab 1. September 2025, aber kein kalendarisches Ende; die laufenden Bedingungen vor der Anmeldung erneut prüfen.</div>`],
      ['oebb', 'ÖBB: am Geburtstag mit Vorteilscard gratis nach Wien fahren', `<p>Die <a href="https://www.oebb.at/de/tickets-kundenkarten/kundenkarten/vorteilscard/vorteilscard-geburtstagsaktion.html" rel="noopener" data-track="deal_outbound">offizielle ÖBB-Geburtstagsaktion</a> hilft bei der Anreise: Eine <strong>gültige Vorteilscard</strong> gilt mit <strong>gültigem Lichtbildausweis mit Altersnachweis</strong> genau am Geburtstag als Fahrschein für die <strong>2. Klasse aller ÖBB-Züge innerhalb Österreichs</strong>. Das passt für einen Tagesausflug nach Wien oder eine ÖBB-S-Bahn-Fahrt. Die Karte selbst ist eine Voraussetzung, kein kostenloses Geburtstagsgeschenk.</p><h3>Was du vor der Fahrt prüfen solltest</h3><ol><li><strong>Hin- und Rückfahrt:</strong> Beide für das Geburtstagsdatum planen; zusätzliche Tage sind nicht zugesagt.</li><li><strong>Zusatzkosten:</strong> Laut <a href="https://www.oebb.at/de/fragen-und-antworten/kundenkarten/vorteilscard/geburtstagsaktion" rel="noopener">ÖBB-FAQ</a> sind Sitzplatzreservierung und Auslandanteil nicht kostenlos. Bereits gekaufte Tickets begründen durch diese Aktion keinen tariflichen Erstattungsanspruch.</li><li><strong>Vorteilscard Family:</strong> Mindestens ein Kind unter 15 Jahren muss mitreisen; höchstens vier nennt die Regel. Family gilt nur auf einer eingeschränkten Privatbahnliste, zu der die Wiener Lokalbahn nicht gehört.</li><li><strong>Stadtverkehr und Begleitung:</strong> Betreiber und Fahrschein je Abschnitt prüfen. ÖBB-Freifahrt macht U-Bahn, Straßenbahn und Stadtbus nicht kostenlos; für Wiener Linien gelten eigene Regeln. Begleitpersonen benötigen ihren passenden Fahrschein.</li></ol><p>So lässt sich die Bahnanreise mit einem Geburtstagseintritt verbinden, ohne kostenlose Wege für die ganze Gruppe zu unterstellen. Eintrittsfenster und Buchungsvoraussetzungen bleiben separat.</p><div class="article-note"><strong>Laufend bis auf Widerruf</strong>Am 28. Oktober 2026 nennt die Quelle kein festes Aktionsende. Bei Geburtstag am 29. Februar gilt in Nichtschaltjahren laut FAQ der 28. Februar. Vor Abfahrt die Originalbedingungen prüfen.</div>`],
      ['oeffis', 'Kindergeburtstag: Sind die Öffis in Wien gratis?', `<p><strong>Nicht automatisch wegen des Geburtstags.</strong> Die <a href="https://tramwm.wienerlinien.at/web/guest/erm%C3%A4%C3%9Figungen-und-freifahrt" rel="noopener">Wiener Linien</a> nennen eine eigene Freifahrt-Regel: Kinder und Jugendliche fahren bis zum 15. Geburtstag in der Kernzone Wien während der Wiener Schulferien, an Sonn- und Feiertagen sowie am 2. und 15. November gratis. Schulautonome Tage sind laut Anbieter ausgenommen.</p><p>Für ältere Schüler*innen gilt diese Freifahrt bis zum 24. Geburtstag nur bei Besuch einer österreichischen öffentlichen oder mit Öffentlichkeitsrecht ausgestatteten Schule; Berufsschüler*innen sind ausgenommen. Dafür ist ein Schüler*innen-Ausweis nötig. An einem gewöhnlichen Schultag ist der Geburtstag selbst also <strong>kein</strong> Freifahrtsgrund. Prüfe vor der Anreise Datum, Altersgrenze, Schule und den erforderlichen Nachweis direkt bei den Wiener Linien.</p><div class="article-note"><strong>So planst du korrekt</strong>Die Freifahrt betrifft das Netz der Wiener Linien in Wien. Sie ersetzt weder ein Ticket für außerhalb liegende Strecken noch die Voraussetzungen eines Geburtstagsangebots bei Watertuin oder Donauturm.</div>`],
      ['vor-ort', 'Vor Ort: Was muss ich vorzeigen?', `<p>Beim Donauturm zuerst mit Lichtbildausweis zum Front Desk gehen, bevor du ein Ticket kaufst. Bei Madame Tussauds ist ein amtlicher Lichtbildausweis nötig. Bei Watertuin die Reservierung mitnehmen und den Nachweis beim Buchen vereinbaren.</p>`],
      ['vergleich', 'Allein in Wien: ein Geburtstag im Prater', `<p><strong>Allein im Prater:</strong> Bei <a href="#madame-tussauds">Madame Tussauds</a> zahlst du am Geburtstag keinen Eintritt. Von dort kannst du zu Fuß über die Hauptallee weitergehen. Fahrgeschäfte sind nicht inklusive.</p>`],
      ['formen', 'Zu zweit in der Innenstadt', `<p>Im <a href="#picart">3D PicArt Museum</a> in der Bösendorferstraße könnt ihr euch gegenseitig fotografieren. Die zweite erwachsene Person zahlt regulär 14 € oder am Wochenende und an Feiertagen 16 €.</p>`],
      ['kostencheck', 'Vom Donauturm zum Abendessen in Simmering', `<p>Wenn ihr am Geburtstag erst aufs <a href="#donauturm-ticketkauf">Aussichtsdeck</a> fahrt und danach zu zweit bei <a href="#watertuin-kosten">Watertuin</a> esst, ergeben 18 € für das Begleitticket und 30,50 € für das zweite Buffet <strong>48,50 € zusammen</strong>. Mit dem höheren Buffetpreis sind es 51,50 €. Das setzt beide Einlösungen voraus und enthält weder Anfahrt noch Extras.</p>`],
      ['vorlauf', 'Vor dem Geburtstag', `<p>Für ein <a href="#geier">Geburtstags-Salzstangerl</a> die Abholung vereinbaren. Für ein <a href="#starbucks">Starbucks-Getränk</a> müssen Geburtstag und Gold-Status im Konto hinterlegt sein.</p>`],
      ['nachweis', 'Am Geburtstag', `<p>Bei persönlichen Gutscheinen ist das Datum in der App oder auf dem Coupon entscheidend. Speichere dir vorab die Bestätigung und nimm den Ausweis mit.</p>`],
      ['plan', 'Geburtstag schon vorbei?', `<p>Bis zwei Tage danach bleibt der <a href="#donauturm-ticketkauf">Donauturm</a> eine Möglichkeit. Bei einem Dienstag-Geburtstag kommen auch Mittwoch und Donnerstag für <a href="#watertuin-kosten">Watertuin</a> infrage. Für andere Tage findest du hier <a href="/angebote-wien-heute.html">Angebote ohne Geburtstagsbindung</a>.</p>`],
    ],
    faqs: [
      ['Wo hat das Geburtstagskind gratis Eintritt in Wien?', 'Madame Tussauds gewährt freien Eintritt genau am Geburtstag gegen amtlichen Lichtbildausweis. Der Donauturm nennt freien Eintritt und eine kostenlose Rutschenfahrt für Geburtstagskinder bis zwei Tage vor oder nach dem Geburtstag. Für die Einlösung am Front Desk ist ein gültiger Lichtbildausweis nötig; Begleitpersonen zahlen regulär.'],
      ['Kann ich Geburtstagsangebote in Wien erst am Wochenende danach nutzen?', 'Das hängt vom Angebot ab. Donauturm nennt zwei Tage vor bis zwei Tage nach dem Geburtstag, Balls&Clubs sieben Tage davor und danach mit mindestens vier Personen. Madame Tussauds und PicArt gelten nur genau am Geburtstag. Beim Cineplexx-Kindergeburtstag sind es 14 Tage davor und danach mit vier Freunden zusätzlich und den Altersbedingungen. Öffnung und Einlösung bleiben separat zu prüfen.'],
      ['Wo gibt es Geburtstag gratis Essen in Wien?', 'Watertuin nennt auf seiner offiziellen Aktionsseite gratis Essen und Trinken für das Geburtstagskind am Geburtstag. Voraussetzung sind Reservierung und mindestens eine erwachsene Person zum regulären Vollpreis. Die Aktion gilt laut Anbieter bis auf Widerruf.'],
      ['Ist das Geburtstagsessen bei Viet Soup in Wien gratis?', 'Die am 14. Dezember 2026 geprüfte Restaurant-Website nennt 20 Euro Rabatt ab einer Rechnung von 50 Euro. Bei einer berechtigten 50-Euro-Rechnung bleiben nach einem vollständig angewendeten Rabatt rechnerisch 30 Euro zu bezahlen. Der Vorteil gilt im Restaurant; rechtzeitig reservieren. Ein Gratisgericht oder eine kostenlose Geburtstagsrunde ist nicht zugesagt.'],
      ['Gibt es bei Starbucks in Wien ein gratis Geburtstagsgetränk?', 'Ja, für Gold-Mitglieder des österreichischen Rewards-Programms. Prüfe deinen Status und hinterlege den Geburtstag im Konto. Der Reward für ein handgemachtes Getränk gilt ab Ausstellung 30 Tage; zur Einlösung brauchst du App oder registrierte Card in einer teilnehmenden Filiale.'],
      ['Gibt es bei Rituals ein Geburtstagsgeschenk ohne Einkauf?', 'Die österreichische FAQ nennt den Kauf von mindestens einem Produkt als Bedingung. Dazu kommen My Rituals Konto, hinterlegtes Geburtsdatum und Newsletter. Der Vorteil ist innerhalb von 30 Tagen nach Erhalt der E-Mail einlösbar.'],
      ['Kann ich Watertuin und Donauturm bei einem Dienstag-Geburtstag am selben Tag nutzen?', 'Nicht am Dienstag selbst bei Watertuin: Der Anbieter nennt bei einem Dienstag-Geburtstag Mittwoch oder Donnerstag als Ausnahme. Diese beiden Tage liegen rechnerisch auch noch innerhalb des Donauturm-Fensters von zwei Tagen nach dem Geburtstag. Es sind jedoch getrennte Vorteile: Für Watertuin bleiben Reservierung und eine vollzahlende erwachsene Begleitung nötig; beim Donauturm gelten Lichtbildausweis und Einlösung am Front Desk.'],
      ['Was kostet ein Geburtstagsausflug in Wien mit einer erwachsenen Begleitperson?', 'Bei genau einem bestätigten Gratis-Geburtstagseintritt ergeben die am 20. Dezember 2026 beworbenen Begleitpreise rechnerisch 18 Euro zum offiziellen Shoppreis beim Donauturm und 26,50 Euro zum Online-Basistarif bei Madame Tussauds. PicArt kostet für eine Begleitung ab 16 Jahren 14 Euro Mo–Fr oder 16 Euro am Wochenende und Feiertag. Anreise, Essen und zusätzliche Leistungen sind darin nicht enthalten; Kaufweg, Tag und aktuellen Endpreis vorher klären.'],
      ['Was muss das Geburtstagskind bei Watertuin und beim Donauturm vorzeigen?', 'Für den Donauturm nennt die offizielle Angebotsseite einen gültigen Lichtbildausweis und die Einlösung direkt am Front Desk. Watertuin nennt eine verpflichtende Reservierung sowie mindestens eine erwachsene Person zum normalen Vollpreis. Prüfe die jeweilige Originalseite unmittelbar vor dem Besuch erneut.'],
      ['Muss ich mich vor dem Geburtstag registrieren?', 'Die geprüften Seiten von Watertuin, Donauturm und Madame Tussauds nennen keine Mitgliedschaft als Voraussetzung. Bei Watertuin ist eine Reservierung verpflichtend; bei den beiden Eintrittsvorteilen musst du den genannten Lichtbildausweis vorzeigen. Starbucks verlangt dagegen Gold-Status im österreichischen Rewards-Programm und einen im Konto hinterlegten Geburtstag.'],
    ],
    related: [['KinoDonnerstag in Wien', 'kinodonnerstag-wien-drei.html'], ['Günstig essen nach Bezirk', 'guenstig-essen-wien.html'], ['Gratis Essen in Wien', 'gratis-essen-wien.html'], ['Gratis Kaffee in Wien', 'gratis-kaffee-wien.html'], ['Kostenlose Freizeit in Wien', 'kostenlose-freizeitangebote-wien.html'], ['Gutscheine in Wien', 'gutscheine-wien.html'], ['Restaurant-Gutscheine in Wien', 'restaurant-gutscheine-wien.html'], ['Aktuelle Wien-Deals', '/angebote-wien-heute.html']],
  },
  {
    slug: 'studentenrabatte-wien',
    topic: 'freizeit', refreshCard: true,
    title: 'Studentenrabatte in Wien: Öffis, Bahn und Museen',
    meta: 'Geprüfte Studentenrabatte und Jugendtarife in Wien: Wiener Linien, ÖBB und Technisches Museum. Mit Preisen, Altersgrenzen und Gratis-Museumsbesuch.',
    eyebrow: 'Studieren in Wien · Preise und Nachweise',
    headline: 'Studentenrabatte in Wien: Öffis, Bahn und Museen',
    intro: 'Nicht jeder Vorteil braucht einen Studierendenausweis. Die Wiener Linien und die ÖBB vergeben ihre Jugendtarife nach Alter. Beim Technischen Museum zählt auch dein Ausbildungsstatus. Wer gar nichts zahlen möchte, kann die Dauerausstellung im Wien Museum besuchen.',
    modified: '2026-12-27', modifiedLabel: '27. Dezember 2026',
    image: '/assets/blog/photos/museum.jpg', imageWidth: 1200, imageHeight: 630,
    imageAlt: 'Symbolfoto: Ausstellungsraum mit Gemälden',
    sections: [
      ['kategorien', 'Wiener Linien: Jahreskarte Jugend statt Semesterticket', `<p>Die <a href="https://www.wienerlinien.at/tickets/studierende" rel="noopener">Jahreskarte WIEN Jugend</a> gilt für Personen unter 26 Jahren, auch ohne Studium. Sie hat das Semesterticket der Wiener Linien ersetzt und erlaubt ein Jahr lang Fahrten in der Kernzone Wien. Der Start ist jeweils am Monatsersten möglich. Der Flughafen Wien liegt außerhalb der Kernzone.</p><p><strong>Ab 1. Jänner 2027:</strong> Die <a href="https://www.wienerlinien.at/tarifanpassung-2027" rel="noopener">Tarifübersicht der Wiener Linien</a> nennt <strong>310,40 € bei Einmalzahlung</strong> für die Jahreskarte Jugend statt 483,10 € für die reguläre Jahreskarte. Prüfe bei monatlicher Abbuchung die Gesamtsumme im Shop. Bereits laufende Jahreskarten behalten ihren Tarif bis zum Weiterbezug.</p>`],
      ['nachweis', 'Technisches Museum: 15,50 € mit Nachweis', `<p>Im <a href="https://www.technischesmuseum.at/tickets" rel="noopener">Technischen Museum Wien</a> in der Mariahilfer Straße 212, 1140 Wien, zahlen Studierende von <strong>19 bis 25 Jahren 15,50 € statt 18 €</strong> für den Eintritt. Bring einen amtlichen Lichtbildausweis und den Studierendennachweis mit. Führungen und Workshops können extra kosten.</p><p>Die <a href="https://www.technischesmuseum.at/tickets/jahreskarte" rel="noopener">ermäßigte Museumsjahreskarte um 35 €</a> gibt es nur an der Museumskassa. Sie kostet weniger als drei ermäßigte Einzelbesuche (46,50 €). Ein oder zwei Einzelbesuche bleiben günstiger.</p>`],
      ['rechnung', 'ÖBB Vorteilscard Jugend: 21,70 € pro Jahr', `<p>Die <a href="https://www.oebb.at/de/tickets-kundenkarten/kundenkarten/vorteilscard" rel="noopener">Vorteilscard Jugend</a> kostet für Personen unter 26 Jahren <strong>21,70 € für zwölf Monate</strong>. Sie halbiert den Preis von ÖBB-Standardtickets. Im Verkehrsverbund kann die Ersparnis anders ausfallen. Sie ersetzt keine U-Bahn-Jahreskarte und rabattiert keine Sitzplatzreservierungen.</p><p>Wenn für alle deine Fahrten tatsächlich der halbe Standardtarif gilt, rechnet sich die Karte ab einem Standardticket-Gesamtpreis von mehr als 43,40 €. Vergleiche bei konkreten Reisen auch verfügbare Sparschiene-Preise.</p>`],
      ['heute', 'Gratis ohne Ausweis: Wien Museum am Karlsplatz', `<p>Die Dauerausstellung zur Wiener Stadtgeschichte im <a href="https://www.wienmuseum.at/wien_museum" rel="noopener">Wien Museum, Karlsplatz 8, 1040 Wien</a>, ist an geöffneten Tagen kostenlos. Dafür brauchst du keinen Studierendenausweis und kein Ticket. Für Sonderausstellungen gelten eigene Preise; am <a href="gratis-museen-wien-erster-sonntag.html#oeffnungszeiten">ersten Sonntag im Monat</a> ist auch der Eintritt in Sonderausstellungen frei.</p>`],
      ['aktuell', 'Wann wurden die Bedingungen geprüft?', `<p>Die oben verlinkten Preise und Bedingungen wurden am <time datetime="2026-12-27">27. Dezember 2026</time> anhand der Anbieterangaben geprüft. Die Wiener-Linien-Preise sind ausdrücklich die angekündigten Tarife ab 1. Jänner 2027. Für nicht studiengebundene Rabatte gibt es die <a href="/angebote-wien-heute.html">aktuellen Wiener Angebote</a>.</p>`],
    ],
    faqs: [
      ['Brauche ich für die Jahreskarte WIEN Jugend einen Studierendenausweis?', 'Nein. Die Wiener Linien bieten sie allen Personen unter 26 Jahren an, unabhängig von Ausbildung oder Beruf.'],
      ['Was kostet das Technische Museum Wien für Studierende?', 'Für Studierende von 19 bis 25 Jahren kostet die Tageskarte 15,50 € statt 18 €. Bring einen Lichtbildausweis und den Studierendennachweis mit.'],
      ['Welches Museum in Wien ist auch ohne Studierendenausweis gratis?', 'Die Dauerausstellung im Wien Museum am Karlsplatz ist an geöffneten Tagen ohne Ticket für alle kostenlos.'],
    ],
    related: [['Kostenlose Freizeit in Wien', 'kostenlose-freizeitangebote-wien.html'], ['Gratis-Museen am ersten Sonntag', 'gratis-museen-wien-erster-sonntag.html'], ['Aktuelle Wien-Deals', '/angebote-wien-heute.html']],
  },
  {
    slug: 'produktproben-wien',
    title: 'Kostenlose Produktproben in Wien heute finden',
    meta: 'Kostenlose Produktproben in Wien heute finden: Verkostungen, Testaktionen und Gratis-Samples an Quelle, Zeitraum und Datenbedarf prüfen.',
    eyebrow: 'Produktproben Wien',
    headline: 'Produktproben in Wien heute finden, ohne auf Scheinangebote hereinzufallen.',
    intro: 'Verkostung im Shop, Gratis-Sample bei einer Neueröffnung oder Produkttest per Registrierung: Dieser Tagescheck zeigt, welche Angaben vor dem Weg zum Standort zählen.',
    modified: '2026-09-20', modifiedLabel: '20. September 2026',
    image: '/og-preview-stores.png', imageAvif: '/og-preview-stores-600.avif 600w, /og-preview-stores-1200.avif 1200w', imageWidth: 1200, imageHeight: 630,
    imageAlt: 'FreeFinder App mit unterschiedlichen Wiener Gratis-Angeboten',
    sections: [
      ['arten', 'Vier Arten von Produktproben', `<p>Bei <strong>Produktproben in Wien</strong> sind Vor-Ort-Verkostungen, kleine Gratis-Samples, Cashback-Tests und registrierungspflichtige Produkttests verbreitet. Eine Verkostung ist meist sofort verfügbar. Cashback bedeutet dagegen, dass du zuerst bezahlst und nur bei korrekter Einreichung Geld zurückbekommst.</p><ul><li><strong>Sample:</strong> Kleine Produktmenge ohne Kauf.</li><li><strong>Verkostung:</strong> Test direkt am Aktionsstand.</li><li><strong>Cashback-Test:</strong> Kaufpreis wird nach Prüfung erstattet.</li><li><strong>Testpanel:</strong> Produkt gegen Registrierung und Feedback.</li></ul>`],
      ['serios', 'Woran du eine seriöse Aktion erkennst', `<p>Eine belastbare Aktion nennt Veranstalter, Produkt, Zeitraum, Standort und Teilnahmebedingungen. Bei Cashback sollte klar sein, welcher Beleg benötigt wird und bis wann die Einreichung erfolgen muss. Unklare Formulare, aggressive Weiterleitungen oder eine angebliche Versandgebühr können aus einem Gratisangebot ein kostenpflichtiges Modell machen.</p>`],
      ['daten', 'Datenschutz und Sicherheit', `<p>Prüfe, welche Daten wirklich erforderlich sind. Für eine Verkostung vor Ort braucht es normalerweise keine Ausweiskopie. Bei Testpanels können Adresse und Kontaktmöglichkeit plausibel sein; Zahlungsdaten sind für eine reine Gratisprobe dagegen erklärungsbedürftig.</p><p>Bei Lebensmitteln und Kosmetik bleiben Inhaltsstoffe, Allergene und persönliche Verträglichkeit wichtig. „Gratis“ ersetzt keine Produktinformation.</p>`],
      ['heute', 'Heute abholen: Standort, Zeitfenster und Kontingent prüfen', `<p>Bei Vor-Ort-Proben sind Ort und Zeitraum wichtiger als ein auffälliger Social-Media-Post. Öffne die Originalquelle am selben Tag und suche nach exakter Adresse, Beginn, Ende und Hinweisen wie „solange der Vorrat reicht“. Fehlen diese Angaben, ist ein Anruf beim Veranstalter sinnvoller als eine längere Anfahrt.</p><p>Als konkretes Beispiel nennt der <a href="vienna-sweets-3plus1-wien-neuer-markt.html">Vienna-Sweets-Guide am Neuer Markt</a> täglich angekündigte Süßwaren-Kostproben. Auswahl vor Ort erfragen; ein festes Kalenderende ist nicht veröffentlicht.</p><p>Bei Online-Proben kontrollierst du, ob Versandkosten, ein späteres Abo oder die Weitergabe von Daten an Partner erwähnt werden. Ein kostenloses Sample darf nicht dadurch zum kostenpflichtigen Angebot werden, dass erst im letzten Bestellschritt Gebühren sichtbar werden.</p>`],
      ['finden', 'Produktproben effizient finden', `<p>Suche bei offiziellen Anbieterkanälen, in Filialhinweisen und auf lokalen Deal-Seiten. Kombiniere Begriffe wie „Produktprobe Wien“, „gratis testen Wien“, „Verkostung Wien“ oder „Neueröffnung Gratisproben“. Die <a href="/angebote-wien-heute.html">aktuelle FreeFinder-Übersicht</a> nimmt nur Angebote mit erfasstem Enddatum auf.</p>`],
    ],
    faqs: [
      ['Wo gibt es kostenlose Produktproben in Wien?', 'Typische Orte sind Shops, Einkaufszentren, Aktionsstände und Neueröffnungen. Online-Testaktionen können zusätzlich per Versand oder Cashback funktionieren.'],
      ['Ist Cashback dasselbe wie eine Gratisprobe?', 'Nein. Bei Cashback bezahlst du zuerst und erhältst den Betrag nur zurück, wenn Kauf und Einreichung alle Bedingungen erfüllen.'],
      ['Wie prüfe ich eine Produktprobe für heute?', 'Kontrolliere auf der Originalquelle Standort, Zeitfenster, Kontingent und Teilnahmebedingungen. Bei Online-Angeboten prüfst du zusätzlich Versandkosten, Abohinweise und die tatsächlich benötigten Daten.'],
      ['Welche Daten sollte ich für eine Produktprobe angeben?', 'Nur Daten, die für Ausgabe, Versand oder Teilnahme nachvollziehbar erforderlich sind. Lies vor der Registrierung die Datenschutz- und Teilnahmebedingungen des offiziellen Anbieters.'],
    ],
    related: [['Kostenlose Angebote in Wien', 'kostenlose-angebote-wien.html'], ['Gratis Kaffee in Wien', 'gratis-kaffee-wien.html'], ['App-Gutscheine in Wien', 'app-gutscheine-wien.html'], ['Aktuelle Wien-Deals', '/angebote-wien-heute.html']],
  },
  {
    slug: 'eins-plus-eins-wien',
    title: '1+1 Essen in Wien: Pizza, Schnitzel und Wraps',
    meta: 'Vier geprüfte 1+1-Essensdeals in Wien: Pizza zur Abholung, Schnitzel im Lokal und Wraps mit Gutschein. Mit Adressen, Fristen und Einlösung.',
    eyebrow: '1+1-Angebote · Essen in Wien',
    headline: '1+1 Essen in Wien: Pizza, Schnitzel und Wraps',
    intro: 'Zwei Portionen bestellen, eine bezahlen: Hier findest du Wiener 1+1-Angebote für Abholung, Restaurant und Filiale. Nicht jede Aktion gilt täglich oder für jede Bestellart.',
    modified: '2026-12-10', modifiedLabel: '10. Dezember 2026',
    topic: 'essen', refreshCard: true, cardLinkLabel: 'Filialen und Bedingungen ansehen',
    image: '/assets/current-ios/deals-home.jpg', imageAvif: '/assets/current-ios/deals-home-400.avif 400w, /assets/current-ios/deals-home-736.avif 736w', imageWidth: 736, imageHeight: 414,
    imageAlt: 'FreeFinder App mit Pizza-, Getränke- und Rabattangeboten',
    sections: [
      ['essen-zu-zweit', 'Vier 1+1-Angebote für Essen zu zweit in Wien', `
        <p><strong>Quellen geprüft am <time datetime="2026-12-10">10. Dezember 2026</time>.</strong> Bei diesen Deals ist die zweite Portion nur zusammen mit einer bezahlten erhältlich. Verfügbarkeit und Feiertagsbetrieb bitte vor dem Weg bei der Filiale prüfen. Für neue Angebote nach den genannten Fristen gibt es die <a href="/angebote-wien-heute.html">laufende Deals-Übersicht</a>.</p>
        <h3>DCIP Bistro: Pizza zur Abholung in 1100 Wien</h3>
        <p><strong>Hintschiggasse 1 · Bis 31. Jänner 2027.</strong> Zu einer neapolitanischen Pizza gibt es die zweite gleich teure oder günstigere Pizza dazu. Telefonisch bestellen und abholen; nicht für Lieferung oder Verzehr vor Ort angekündigt. Kein Kombinieren mit anderen Rabatten. Einen Paketpreis in Euro nennt die Ankündigung nicht. <a href="https://www.instagram.com/p/DgaaIoeiAls/" rel="noopener">Ankündigung des Bistros</a> · <a href="dcip-bistro-pizza-1plus1-wien-favoriten.html">Abholguide</a>.</p>
        <h3>Papa Duck: Pizza donnerstags in 1060 Wien</h3>
        <p><strong>Barnabitengasse 1 · Donnerstags bis Ende 2026.</strong> Der Anbieter bewirbt Pizza 1+1, nennt aber keine teilnehmenden Sorten oder Preisgrenze für die zweite Pizza. Bestätige Sorten, Gesamtpreis und Feiertagsöffnung vor der Bestellung. <a href="https://www.instagram.com/reel/De9jT6GspGW/" rel="noopener">Originalankündigung</a>.</p>
        <h3>Alleewirt: zwei Schnitzel im Restaurant in 1220 Wien</h3>
        <p><strong>Weingartenallee 22 · Bis 31. Dezember 2026.</strong> Zwei Schnitzelportionen zum Preis von einer, nur beim Essen im Restaurant. Den mobilen Gutschein vor dem Bestellen zeigen; den Einlösecode gibt das Personal. Nicht mit anderen Aktionen kombinierbar. <a href="https://www.gutschein.at/alleewirt/1-plus-1-schnitzel-gratis" rel="noopener">Gutschein und Bedingungen</a> · <a href="alleewirt-schnitzel-1plus1-wien.html">Einlöseguide</a>.</p>
        <h3>NORDSEE: zwei Thunfisch-Wraps mit Drei Plus</h3>
        <p><strong>Teilnehmende Filialen, etwa am Westbahnhof in 1150 Wien nach Teilnahmecheck · Thunfisch bis 3. Jänner 2027.</strong> Den QR-Code aus dem Drei-Plus-Angebot vorlegen; einmal pro Person und Einkauf, nicht an Autobahnraststätten. Danach soll die Aktionssorte wechseln. <a href="https://www.drei.at/de/dreiplus/ersparnisse/nordsee/" rel="noopener">Sorte und QR-Gutschein bei Drei</a> · <a href="https://bahnhofcitywienwest.oebb.at/de/gastronomie/nordsee" rel="noopener">Standort am Westbahnhof</a>.</p>`],
      ['rechnung', 'Was bedeutet 1+1 tatsächlich?', `<p>Bei klassischen <strong>1+1-Aktionen in Wien</strong> erhältst du beim Kauf eines Produkts ein zweites gleiches oder günstigeres Produkt kostenlos. Manchmal wird stattdessen ein Rabatt auf zwei Artikel verrechnet. Für den Vergleich teilst du den Gesamtpreis durch die tatsächlich erhaltene Menge.</p><p>Prüfe außerdem den Normalpreis. Wird der Ausgangspreis während der Aktion erhöht, kann ein gewöhnlicher Rabatt bei einem anderen Anbieter günstiger sein.</p>`],
      ['details', 'Kleine Bedingungen mit großer Wirkung', `<ul><li>Gilt nur das gleiche Produkt oder auch eine andere Sorte?</li><li>Ist das günstigere Produkt gratis?</li><li>Brauchst du einen Coupon oder eine bestimmte App?</li><li>Gibt es ein Tageslimit oder nur teilnehmende Filialen?</li><li>Fallen Liefer-, Verpackungs- oder Servicegebühren an?</li></ul><p>Bei Lieferangeboten sollte der Endpreis im Warenkorb geprüft werden. Ein Gratisartikel gleicht hohe Zusatzkosten nicht automatisch aus.</p>`],
      ['heute', '1+1 heute prüfen: Preis, Zeitpunkt und Bestellweg', `<p>Ein 1+1-Angebot kann nur zu bestimmten Uhrzeiten, in ausgewählten Wiener Filialen oder mit einem aktivierten App-Coupon gelten. Öffne daher am selben Tag die Originalbedingungen und kontrolliere, ob der aktuelle Zeitraum, die gewünschte Filiale und deine Bestellart – Lokal, Abholung oder Lieferung – übereinstimmen.</p><p>Lege bei Onlineangeboten beide Produkte in den Warenkorb und prüfe vor dem Bezahlen, welches Produkt tatsächlich kostenlos wird. Manche Aktionen verrechnen nur den günstigeren Artikel mit null Euro. Bei unterschiedlichen Preisen ist der Vorteil dann kleiner als die häufig angenommene Halbierung der Gesamtrechnung.</p>`],
      ['teilen', 'Wann sich ein 1+1-Deal besonders lohnt', `<p>Der Vorteil ist am größten, wenn du beide Produkte ohnehin brauchst oder das zweite mit einer anderen Person teilst. Bei verderblichen Waren führt ein unnötiger Zweitartikel dagegen nicht zu einer echten Ersparnis. Kaufe deshalb nicht allein wegen des Aktionslabels.</p>`],
      ['check', 'Vor dem Bezahlen kontrollieren', `<p>Aktiviere notwendige Coupons und kontrolliere, ob der Rabatt im Warenkorb oder auf dem Kassendisplay erscheint. Bewahre bei komplizierten Aktionen die offiziellen Bedingungen bis zur Abrechnung auf. Auf der Seite <a href="/angebote-wien-heute.html">Aktuelle Angebote in Wien</a> werden 1+1-Treffer mit bekanntem Enddatum gesondert gekennzeichnet.</p>`],
    ],
    faqs: [
      ['Was bedeutet 1+1 gratis?', 'Üblicherweise kaufst du ein Produkt und erhältst ein zweites gleiches oder günstigeres Produkt ohne zusätzlichen Produktpreis. Die genaue Regel steht in den Bedingungen.'],
      ['Sind 1+1-Aktionen immer 50 Prozent Rabatt?', 'Nur wenn beide Produkte denselben Preis haben und keine Zusatzkosten anfallen. Bei unterschiedlichen Preisen, Gebühren oder Produktbindungen kann die Ersparnis geringer sein.'],
      ['Wie erkenne ich, ob eine 1+1-Aktion heute noch gilt?', 'Prüfe in der Originalquelle Zeitraum, teilnehmende Filiale, erforderlichen Coupon und Bestellweg. Lege beide Artikel in den Warenkorb oder frage vor der Bestellung nach, welcher Preis abgezogen wird.'],
      ['Kann ich bei 1+1 zwei verschiedene Produkte wählen?', 'Das hängt von der Aktion ab. Häufig muss es dasselbe Produkt sein oder das günstigere Produkt wird kostenlos.'],
    ],
    related: [['Mittagessen unter 10 € in Wien', 'guenstig-essen-wien.html#mittagessen-unter-10'], ['Restaurant-Gutscheine in Wien', 'restaurant-gutscheine-wien.html'], ['App-Gutscheine in Wien', 'app-gutscheine-wien.html'], ['Gratis Essen in Wien', 'gratis-essen-wien.html'], ['Aktuelle Wien-Deals', '/angebote-wien-heute.html']],
  },
  {
    slug: 'kostenlose-freizeitangebote-wien',
    title: 'Kostenlose Freizeitangebote in Wien finden',
    meta: 'Kostenlose Freizeitangebote in Wien finden: Eintritt frei, freiwillige Spende und Probetrainings mit Anmeldung, Kündigungsfrist und Folgekosten sicher prüfen.',
    eyebrow: 'Kostenlose Freizeit Wien',
    headline: 'Kostenlose Freizeitangebote in Wien finden – und Bedingungen vorab richtig einordnen.',
    intro: 'Freier Eintritt, freiwillige Spende, Schnuppertraining oder offene Aktivität: Wien bietet unterschiedliche Möglichkeiten, Freizeit ohne Eintrittspreis zu planen. Bei einer kostenlosen Probe sind Anmeldung, Kündigungsfrist und Folgekosten ebenso wichtig wie der Gratiszeitraum.',
    modified: '2026-09-04', modifiedLabel: '4. September 2026',
    image: '/assets/blog/evo-probetraining-wien-2026.jpg', imageWidth: 1600, imageHeight: 900,
    imageAlt: 'Person betritt ein helles Fitnessstudio mit Trainingsgeräten im Hintergrund',
    sections: [
      ['kategorien', 'Welche kostenlosen Aktivitäten gibt es?', `<p><strong>Kostenlose Freizeitangebote in Wien</strong> können freie Museumstage, öffentliche Programme, offene Sportangebote, Schnupperstunden, Märkte oder zeitlich begrenzte Aktionen umfassen. Manche sind dauerhaft kostenlos, andere nur an einem Termin oder für eine bestimmte Zielgruppe.</p><p>Unterscheide freie Teilnahme von einem kostenlosen Probetraining. Bei einer Probe können Anmeldung, Beratungsgespräch oder spätere Aboangebote dazugehören, auch wenn für den Termin selbst nichts berechnet wird.</p>`],
      ['kostenmodell', 'Eintritt frei, freiwillige Spende oder kostenpflichtige Option?', `<p>Diese drei Angaben meinen nicht dasselbe: <strong>„Eintritt frei“</strong> bedeutet, dass für den Zugang kein Eintrittspreis genannt wird. <strong>„Freiwillige Spende“</strong> ist kein fixer Eintrittspreis, kann aber etwa bei einer Sammlung oder einem optionalen Programmpunkt vorkommen. Eine <strong>kostenpflichtige Option</strong> wie Catering, Workshop, Busplatz oder Leihmaterial macht nicht die gesamte Veranstaltung kostenpflichtig – sie muss aber klar von der kostenlosen Teilnahme getrennt sein.</p><p>Suche auf der offiziellen Seite deshalb getrennt nach Zugang, Anmeldung und Zusatzangeboten. Wenn nur ein Nebenprogramm als gratis bezeichnet wird, ist das kein Beleg dafür, dass die Hauptveranstaltung keinen Eintritt kostet. Fehlt eine eindeutige Preisangabe, behandle den Punkt als offen und frage beim Veranstalter nach.</p><div class="article-note"><strong>Der kurze Faktencheck</strong>Notiere vor dem Losgehen: Was ist gratis, was ist optional, ob eine Reservierung nötig ist und welche Kosten bei einer Stornierung oder Nichtteilnahme entstehen können.</div>`],
      ['quellen', 'Offizielle Quellen zuerst prüfen', `<p>Für städtische Kultur-, Natur- und Freizeitangebote sind die offiziellen Seiten der jeweiligen Einrichtung oder der Stadt die zuverlässigste Quelle. Bei Studios, Kursen und privaten Veranstaltern zählt die aktuelle Anbieterseite. Kalender-Aggregatoren helfen beim Entdecken, sollten aber nicht die letzte Prüfung ersetzen.</p><p>Prüfe die Quelle am Besuchstag noch einmal: Datum, Uhrzeit, Adresse und Anmeldelink sollten auf derselben offiziellen Seite zusammenpassen. Ein Social-Media-Post kann auf eine Veranstaltung hinweisen, ersetzt aber keine aktuellen Bedingungen. Bei einem Angebot ohne kalendarisches Ende kennzeichne es gedanklich als <em>laufend</em>, nicht als dauerhaft garantiert.</p>`],
      ['museum', 'Wien Museum: Eintritt frei richtig einordnen', `<p>Die am 4. September 2026 geprüfte <a href="https://www.wienmuseum.at/besucherinformation" rel="noopener">Besucherinformation des Wien Museums</a> nennt ein laufendes, klar abgegrenztes Beispiel: Für alle unter 19 Jahren ist der Eintritt in alle Museen und Standorte frei. Ab 19 Jahren ist die Dauerausstellung „Wien. Meine Geschichte“ im Wien Museum kostenlos und ohne Ticket zugänglich; bei großem Andrang kann es Wartezeiten geben.</p><p>Zusätzlich nennt das Museum jeden ersten Sonntag im Monat freien Eintritt in Dauer- und Sonderausstellungen aller Standorte. Das ist kein täglicher Gratiszugang zu allen Ausstellungen. Prüfe vor dem Besuch deshalb den Standort, die Öffnungszeit und ob du in die Dauerausstellung oder eine Sonderausstellung möchtest. Die Quelle nennt für diese Regelung kein kalendarisches Enddatum; sie wird hier als laufend, nicht als dauerhaft garantiert behandelt.</p>`],
      ['probetraining', 'Probetraining: die Frist vor der Anmeldung prüfen', `<p>Ein kostenloses Probetraining ist nur dann kostenfrei, wenn du die Kündigungs- und Zahlungsregel verstanden hast. Die am 29. August 2026 geprüfte <a href="https://evofitness.at/de/7-tage-probetraining/" rel="noopener">EVO-Probetrainingseite</a> nennt ein konkretes laufendes Beispiel: Nach der Online-Anmeldung kommt der Zugangscode per SMS, der Zugang beginnt direkt mit der Anmeldung und gilt sieben Tage in den EVO Clubs.</p><p>Entscheidend ist der achte Tag: Laut EVO startet dann automatisch eine monatlich kündbare Mitgliedschaft. Wer nicht weitermachen möchte, muss über MyEVO bis zum Ende des siebten Tages kündigen; der Anmeldetag zählt bereits als erster Probetrainingstag. Die Anbieterseite nennt für die kostenlose Testwoche kein kalendarisches Aktionsende. Deshalb ist sie ein laufendes Beispiel und kein Deal mit zugesichertem Ablaufdatum.</p><div class="article-note"><strong>Vor dem Absenden notieren</strong>Speichere den Starttag, die Kündigungsfrist und den direkten Kündigungsweg. Setze eine Erinnerung spätestens einen Tag vor Ablauf der kostenlosen Probe – nicht erst am achten Tag.</div>`],
      ['anmeldung', 'Anmeldung, Kapazität und Folgekosten', `<p>„Kostenlos“ bedeutet nicht automatisch „ohne Reservierung“. Viele Führungen, Workshops und Schnupperstunden haben begrenzte Plätze. Bei Studios kommen oft Konto, Zugangscode und späteres Abo dazu. Prüfe vor der Anmeldung, ob ein Zahlungsmittel verlangt wird, wann die Testzeit beginnt und zu welchem Preis es nach der Probe weitergeht.</p><p>Beim am 29. August 2026 geprüften EVO-Angebot nennt der Anbieter für die Mitgliedschaft nach der Testphase einen Monatspreis von 49,90 Euro bis Ende November 2026 und danach 64,90 Euro monatlich. Dieser Preis betrifft die anschließende Mitgliedschaft, nicht die kostenlose Testwoche. Die jeweils aktuelle Anbieterinformation ist maßgeblich.</p>`],
      ['kombinieren', 'Freizeitangebote nach Bezirk kombinieren', `<p>Plane mehrere Aktivitäten in derselben Gegend und kontrolliere die Öffnungszeiten am Veranstaltungstag. Dadurch bleiben kostenlose Ausflüge auch bei ausgebuchten Programmpunkten flexibel. Kommerzielle Gratis- und Rabattaktionen mit eindeutigem Enddatum findest du ergänzend unter <a href="/angebote-wien-heute.html">Aktuelle Wien-Deals</a>.</p>`],
    ],
    faqs: [
      ['Was kann man in Wien kostenlos unternehmen?', 'Je nach Termin gibt es freie Kultur-, Natur-, Sport- und Veranstaltungsangebote sowie kostenlose Schnupperaktionen. Ein laufendes Beispiel ist die kostenlose Dauerausstellung „Wien. Meine Geschichte“ im Wien Museum; verbindliche Angaben liefert die jeweilige offizielle Stelle.'],
      ['Wann ist der Eintritt ins Wien Museum gratis?', 'Laut Wien Museum ist die Dauerausstellung „Wien. Meine Geschichte“ für alle kostenlos und ohne Ticket zugänglich. Unter 19-Jährige haben freien Eintritt an allen Standorten; außerdem ist am ersten Sonntag im Monat der Eintritt in Dauer- und Sonderausstellungen aller Standorte frei.'],
      ['Muss ich kostenlose Freizeitangebote reservieren?', 'Häufig ja, besonders bei Führungen, Workshops und Kursen mit begrenzter Kapazität. Die Reservierungsregel steht beim Veranstalter.'],
      ['Bedeutet freiwillige Spende automatisch freien Eintritt?', 'Nicht automatisch. Eine freiwillige Spende ist kein fixer Eintrittspreis, kann aber neben einer kostenlosen Teilnahme oder bei einem optionalen Zusatzangebot genannt sein. Prüfe immer, worauf sie sich bezieht.'],
      ['Sind kostenlose Probetrainings ohne Verpflichtung?', 'Nicht unbedingt. Beim aktuell geprüften EVO-Angebot beginnt am achten Tag automatisch eine Mitgliedschaft, wenn die Probe nicht bis zum Ende des siebten Tages über MyEVO gekündigt wird. Lies bei jedem Anbieter die aktuelle Kündigungs- und Zahlungsregel.'],
    ],
    related: [['Kostenlose Angebote in Wien', 'kostenlose-angebote-wien.html'], ['Geburtstag gratis in Wien', 'geburtstag-gratis-wien.html'], ['Studentenrabatte in Wien', 'studentenrabatte-wien.html'], ['Aktuelle Wien-Deals', '/angebote-wien-heute.html']],
  },
  {
    slug: 'gutscheine-wien',
    title: 'Gutscheine in Wien: Gutscheinarten und Einlösung',
    meta: 'Wohin mit Essensbons, Geschenk- und Rabattgutscheinen in Wien? Finde die passende Einlösestelle oder den richtigen Guide für Apps und Restaurants.',
    eyebrow: 'Gutscheine Wien',
    headline: 'Welchen Gutschein hast du, und wo löst du ihn ein?',
    intro: 'Ein Essensbon, ein 10-€-Rabattcoupon und ein 10-€-Geschenkgutschein können gleich aussehen. An der Kassa erfüllen sie unterschiedliche Zwecke. Wähle zuerst deinen Gutschein-Typ, dann die passende Einlösestelle.',
    published: '2026-08-26', publishedLabel: '26. August 2026', modified: '2026-12-26', modifiedLabel: '26. Dezember 2026', refreshCard: true,
    jump: ['arten', 'Gutschein-Typ wählen'],
    image: '/assets/current-ios/for-you.jpg', imageWidth: 736, imageHeight: 1600, imagePosition: 'center 41%',
    imageAlt: 'FreeFinder Empfehlungen mit Wiener Gutscheinen, Gratis-Angeboten und Rabatten',
    sections: [
      ['arten', 'Welcher Weg passt zu deinem Gutschein?', `
        <dl><dt><strong>Essensbon vom Arbeitgeber</strong></dt><dd>Auf dem Bon oder in der App steht Pluxee, Sodexo oder Edenred. Das ist Guthaben für teilnehmende Betriebe, kein allgemein verfügbarer Restaurant-Rabatt. Zu den <a href="restaurant-gutscheine-wien.html#essensgutscheine">Wiener Einlösestellen für Essensbons</a>.</dd>
        <dt><strong>Restaurant-Rabatt oder Gratiszugabe</strong></dt><dd>Der Coupon wird vor Bestellung oder Zahlung gezeigt und reduziert nur eine berechtigte Rechnung. Zu <a href="restaurant-gutscheine-wien.html#beispiele">Rabatten im Lokal</a> oder zu den <a href="eins-plus-eins-wien.html">1+1-Bedingungen für zwei Personen</a>.</dd>
        <dt><strong>Rabattcode für Lieferung oder Abholung</strong></dt><dd>Er gehört in den Warenkorb des genannten Bestellkanals. Eine Einlösung im Lokal lässt sich daraus nicht ableiten. Zum <a href="app-gutscheine-wien.html#lieferservice-vergleich">Lieferservice-Vergleich für Wien</a>.</dd>
        <dt><strong>Geschenkgutschein</strong></dt><dd>Ein bereits gekaufter Betrag wird beim Aussteller eingelöst. Prüfe, ob deine Filiale das Guthaben akzeptiert und ob du es in Teilen verwenden kannst.</dd></dl>`],
      ['quelle', 'Wo steht der gültige Einlöseweg?', `<p>Öffne den Gutschein bei der Quelle, an der er ausgegeben wurde: auf der Website des Betriebs, in deinem Konto oder in der ursprünglichen E-Mail. Ein Screenshot zeigt bei einem persönlichen Coupon nicht, ob er noch verfügbar ist. Bei einer Kette muss die gewünschte Filiale in den Bedingungen stehen oder die Annahme bestätigen.</p>`],
      ['wert', 'Rabatt und Guthaben nicht verwechseln', `<p>Bei einem Einkauf um 24 € senkt ein eingelöster 5-€-Rabattcoupon die Rechnung auf 19 €. Mit 5 € Geschenkguthaben bleibt die Rechnung 24 €; du bezahlst nur 19 € mit einem anderen Zahlungsmittel. Allein der zweite Fall macht ein Gericht nicht billiger. Wenn du zwischen zwei Rabattangeboten wählst, vergleiche den <a href="rabatte-wien.html">Endpreis inklusive Gebühren</a>.</p>`],
      ['heute', 'Was zuerst zu prüfen ist', `<p>Bei einem App-Code: Stimmt das Konto und gibt es den Abzug im Warenkorb? Bei einer Zugabe im Lokal: Gilt sie für deine Bestellung und für diese Filiale? Bei einem Essensbon: Akzeptiert das Lokal genau diesen Anbieter und dieses Produkt? Das sind verschiedene Prüfungen; ein Aufkleber, Werbepreis oder Screenshot beantwortet nicht automatisch alle drei Fragen.</p>`],
      ['einloesen', 'Einmalcode erst beim Bezahlen freigeben', `<p>Lies die Einlöseanleitung. Wenn das Personal den Code an der Kassa erfassen muss, entwerte den Gutschein nicht zur Probe. Ist laut Anbieter eine Aktivierung vor der Bestellung erforderlich, erledige sie rechtzeitig, ohne eine abschließende Einlösung vorzutäuschen.</p>`],
      ['aktuell', 'Wo du laufende Aktionen findest', `<p>Die <a href="/angebote-wien-heute.html">Wiener Deal-Übersicht</a> zeigt die freigegebene Web-Auswahl. Wenn du einen konkreten Anlass planst, trennt der <a href="geburtstag-gratis-wien.html">Geburtstagsguide</a> Leistungen ohne Kauf von Angeboten mit Begleitkosten oder Voranmeldung.</p>`],
    ],
    faqs: [
      ['Wo finde ich Gutscheine in Wien?', 'Nutze offizielle Anbieter-Apps, Newsletter, Websites und aktuelle lokale Deal-Übersichten. Kontrolliere bei jedem Treffer Datum, Wiener Filiale und die vollständigen Einlösebedingungen.'],
      ['Ist ein Gutschein dasselbe wie ein Geschenkgutschein?', 'Nein. Ein Aktionsgutschein oder Coupon gewährt einen Rabatt oder Gratisartikel. Ein Geschenkgutschein besitzt dagegen meist ein gekauftes Guthaben und folgt anderen Bedingungen.'],
      ['Wie prüfe ich, ob ein Gutschein heute noch gilt?', 'Öffne die aktuelle Originalquelle und kontrolliere Zeitraum, Filiale, Bestellweg, Mindestumsatz und Kombinierbarkeit. Bei Onlineangeboten prüfst du den rabattierten Endpreis im Warenkorb.'],
      ['Kann ich mehrere Gutscheine kombinieren?', 'Nur wenn der Anbieter dies ausdrücklich erlaubt. Viele Aktionen schließen die Kombination mit anderen Rabatten, Coupons oder Treuevorteilen aus.'],
    ],
    related: [['McDonald’s-Geburtstagspost für Kinder', 'geburtstag-gratis-wien.html#mcdonalds'], ['Restaurant-Gutscheine in Wien', 'restaurant-gutscheine-wien.html'], ['App-Gutscheine in Wien', 'app-gutscheine-wien.html'], ['1+1-Aktionen in Wien', 'eins-plus-eins-wien.html'], ['Rabatte in Wien', 'rabatte-wien.html'], ['Aktuelle Wien-Deals', '/angebote-wien-heute.html']],
  },
  {
    slug: 'restaurant-gutscheine-wien',
    title: 'Restaurant-Gutscheine Wien: Essensbons und Rabatte',
    meta: 'Wo du in Wien Pluxee und Edenred einlösen kannst, welche Restaurant-Rabatte gelten und was du bei Mindestumsatz und Gültigkeit prüfen solltest.',
    eyebrow: 'Essensgutscheine und Restaurant-Rabatte',
    headline: 'Restaurant-Gutscheine in Wien: Wo du sie einlösen kannst',
    intro: 'Mit Essensbons vom Arbeitgeber bezahlst du in teilnehmenden Lokalen. Ein Rabattcoupon senkt dagegen die Rechnung. Hier findest du Wiener Einlösestellen für Pluxee und Edenred, dazu konkrete Restaurant-Aktionen mit ihren Bedingungen.',
    jump: ['essensgutscheine', 'Zu den Einlösestellen'],
    topic: 'essen',
    published: '2026-08-26', publishedLabel: '26. August 2026', modified: '2026-12-26', modifiedLabel: '26. Dezember 2026', dealPage: true, refreshCard: true,
    image: '/assets/current-ios/deals-home.jpg', imageWidth: 736, imageHeight: 1600,
    imageAlt: 'FreeFinder App mit Wiener Pizza-, Getränke- und Restaurantangeboten',
    sections: [
      ['essensgutscheine', 'Wo werden Pluxee und Edenred in Wien akzeptiert?', `
        <p>Diese zwei Lokale nennen die Annahme auf ihrer eigenen Website. Die Einlösestelle muss zu deinem <strong>konkreten Produkt</strong> passen: Restaurant- und Lebensmittelgutscheine sind nicht automatisch austauschbar.</p>
        <div class="table-scroll" role="region" aria-labelledby="essensgutscheine" tabindex="0"><table class="guide-compare"><thead><tr><th scope="col">Lokal</th><th scope="col">Was der Betrieb bestätigt</th></tr></thead><tbody>
          <tr><th scope="row"><a href="https://www.saladjungle.at/sodexo-gutscheine-einloesen-wien/" rel="noopener">Salad Jungle, 1010 Wien</a></th><td>Biberstraße 11. Laut Lokal: Sodexo Restaurant Pass und Lunch Pass sowie Edenred Ticket Restaurant und Ticket Plus. Bezahlt wird vor Ort, auch wenn du online vorbestellst. Samstag, Sonntag und an Feiertagen geschlossen.</td></tr>
          <tr><th scope="row"><a href="https://www.wienwork.at/de/speiseamt-seestadt/" rel="noopener">Speiseamt Seestadt, 1220 Wien</a></th><td>Sonnenallee 31, Eingang am Maria-Trapp-Platz. Laut Betreiber: Gutscheine und Karten von Edenred und Pluxee. <strong>Betriebsurlaub bis einschließlich 8. Jänner 2027.</strong> Das Lokal ist auch für externe Gäste offen.</td></tr>
        </tbody></table></div>
        <p>Anbieterstellen und Betriebsangaben am <time datetime="2026-12-26">26. Dezember 2026</time> online geprüft, keine Zahlung getestet. Für dein Grätzl nutze die <a href="https://www.pluxee.at/einloesestellen/" rel="noopener">Pluxee-Einlösestellen</a> oder die <a href="https://www.edenred.at/einloesestellen/einloesestellen-ticket-restaurant" rel="noopener">Edenred-Suche für Ticket Restaurant</a>. Prüfe vorab, ob Papierbon, Karte oder das konkrete digitale Produkt akzeptiert wird.</p>`],
      ['beispiele', 'Zwei Rabattcoupons mit Wiener Filiale', `
        <ul>
          <li data-valid-through="2026-12-31T23:59:59+01:00"><strong>1220 Wien, Alleewirt:</strong> Zwei Schnitzelportionen zum Preis von einer in der Weingartenallee 22. Der <a href="https://www.gutschein.at/alleewirt/1-plus-1-schnitzel-gratis" rel="noopener">Smartphone-Gutschein</a> ist bis <strong>31. Dezember 2026</strong> für den Verzehr im Lokal gelistet, nicht mit anderen Aktionen kombinierbar. Gutschein vor der Bestellung zeigen. Der <a href="https://www.alleewirt.at/" rel="noopener">Alleewirt</a> kündigt für den 31. Dezember ein eigenes Silvesterprogramm und für Jänner eine Schließzeit an. Ob die Aktion bei der gewählten Bestellung gilt, vor dem Besuch abklären.</li>
          <li data-valid-through="2026-12-31T23:59:59+01:00"><strong>1010 Wien, Ganesha:</strong> Der <a href="https://www.gutschein.at/ganesha-restaurant/10-euro-gutschein" rel="noopener">Gutschein-Eintrag</a> nennt <strong>10 € Rabatt ab 50 € Konsumation</strong> in der Eschenbachgasse 4 bis <strong>31. Dezember 2026</strong>, höchstens einen Gutschein pro Person und Bestellung. Die Bedingungen nennen das Lokal, die Einlöseanleitung hingegen Lieferung. Kein bestätigter Liefergutschein; vor der Bestellung beim <a href="https://ganesharestaurant.at/" rel="noopener">Restaurant</a> nachfragen.</li>
        </ul>
        <p>Gutscheinseiten und Betriebsinformationen zuletzt am 26. Dezember 2026 abgeglichen. Die Datumsangaben sind die veröffentlichten Fristen, keine Zusage für Sonderöffnungszeiten oder eine Verlängerung.</p>`],
      ['formen', 'Dein Gutschein entscheidet: Rabatt, Essensbon oder Guthaben', `
        <dl><dt><strong>Rabattcoupon</strong></dt><dd>Senkt den Preis einer berechtigten Bestellung. Bei 1+1 muss die erste Portion bezahlt werden, und oft sind nur bestimmte Gerichte dabei.</dd><dt><strong>Essensbon vom Arbeitgeber</strong></dt><dd>Ist ein Zahlungsmittel bei Partnerbetrieben. Die Rechnung wird dadurch nicht billiger, du bezahlst davon aber einen Teil mit deinem Guthaben oder Bon.</dd><dt><strong>Restaurant-Geschenkgutschein</strong></dt><dd>Ist bereits gekauftes Guthaben. Prüfe, welche Filiale und welche Einlösebedingungen auf deinem Gutschein stehen.</dd></dl>`],
      ['kosten', 'Was bringt ein Gutschein mit Mindestumsatz?', `
        <p><strong>Rechenbeispiel:</strong> Die Rechnung beträgt 50 €, der bestätigte Coupon zieht 10 € ab: Du zahlst 40 €. Beträgt sie 60 €, zahlst du 50 €. Der Vorteil bleibt in beiden Fällen 10 €. Hättest du ohne Gutschein für 39 € bestellt, sind 40 € keine Ersparnis. Bestelle also nicht automatisch mehr, nur um die Schwelle zu erreichen.</p>
        <p>Bei Lieferung den tatsächlichen Endpreis inklusive Gebühren vergleichen. Für App-Aktionen helfen der <a href="foodora-60-prozent-rabatt-genuss-wien.html">foodora-Gutscheincheck</a> und der <a href="app-gutscheine-wien.html#lieferservice-vergleich">Lieferservice-Vergleich für Wien</a>.</p>`],
      ['filiale', 'Filiale und Einlöseweg abgleichen', `<p>Prüfe die Adresse, den Wochentag und ob der Gutschein für Essen vor Ort, Abholung oder Lieferung gilt. Die Teilnahme einer Filiale gilt nicht automatisch für andere Standorte derselben Kette. Für Essensbons ist die Annahme bei der Zahlung getrennt von einem möglichen Couponrabatt zu klären.</p>`],
      ['heute', 'Vor der Bestellung: Ist der Rabatt noch verfügbar?', `<p>Öffne den aktuellen Eintrag und lies Ende, Mindestumsatz sowie ausgeschlossene Gerichte. Wenn sich Quelle und Anleitung widersprechen oder das Restaurant ein Sonderprogramm hat, lass die Einlösung vorab bestätigen. Ein alter Screenshot reicht dafür nicht.</p>`],
      ['vorort', 'So löst du einen Coupon im Lokal ein', `<p>Zeige den Originalcoupon vor der Bestellung. Einen digitalen Einmalcode erst beim Personal aktivieren und nach dem Bezahlen den Abzug auf dem Bon kontrollieren.</p>`],
      ['finden', 'Weitere Angebote nach Art und Anlass', `<p><a href="/angebote-wien-heute.html">Aktuelle Angebote in Wien</a> · <a href="eins-plus-eins-wien.html">1+1-Angebote</a> · <a href="geburtstag-gratis-wien.html">Geburtstagsangebote</a>.</p>`],
    ],
    faqs: [
      ['Wo kann ich in Wien Essensgutscheine einlösen?', 'Salad Jungle in der Biberstraße 11 nennt bestimmte Sodexo- und Edenred-Gutscheine. Das Speiseamt Seestadt in der Sonnenallee 31 nennt Edenred und Pluxee als Partner für Gutscheine und Karten. Prüfe immer Produkt, Standort und aktuelle Öffnungszeiten.'],
      ['Ist ein Essensgutschein vom Arbeitgeber ein Rabattcoupon?', 'Nein. Der Essensgutschein ist ein Zahlungsmittel bei einem passenden Partnerbetrieb. Ein Rabattcoupon senkt dagegen den Preis der berechtigten Bestellung.'],
      ['Gelten Restaurant-Gutscheine auch bei Lieferung?', 'Nur wenn der Anbieter diesen Bestellweg für das konkrete Produkt bestätigt. Die Akzeptanz im Lokal gilt nicht automatisch für den Lieferdienst.'],
    ],
    related: [['NORDSEE: zwei Thunfisch-Wraps mit Drei Plus', 'nordsee-wrap-1plus1-wien.html'], ['Gutscheine in Wien', 'gutscheine-wien.html'], ['Gratis Essen in Wien', 'gratis-essen-wien.html'], ['Geburtstag gratis in Wien', 'geburtstag-gratis-wien.html'], ['1+1-Aktionen in Wien', 'eins-plus-eins-wien.html'], ['Aktuelle Wien-Deals', '/angebote-wien-heute.html']],
  },
  {
    slug: 'app-gutscheine-wien', topic: 'essen', refreshCard: true, cardLinkLabel: 'Lieferdienste vergleichen',
    title: 'App-Gutscheine Wien: foodora, Wolt & Lieferando im Vergleich',
    meta: 'foodora, Wolt und Lieferando in Wien vergleichen: Gutscheincode, Mindestbestellwert, Liefergebühren und Alternativen für Bestandskunden.',
    eyebrow: 'App-Gutscheine · Wien',
    headline: 'foodora, Wolt und Lieferando: App-Gutscheine in Wien vergleichen',
    intro: 'Welche Liefer-App ist für deine Bestellung günstiger? Vergleiche die Bedingungen, den Mindestbestellwert und den Betrag nach Gebühren. Weiter unten findest du Tipps für digitale Coupons im Restaurant oder Geschäft.',
    published: '2026-08-26', publishedLabel: '26. August 2026', modified: '2026-12-27', modifiedLabel: '27. Dezember 2026', dealPage: true,
    image: '/og-preview-stores.png', imageWidth: 1200, imageHeight: 630,
    imageAlt: 'FreeFinder für iPhone und Android mit lokalen Wiener Angeboten',
    sections: [
      ['lieferservice-vergleich', 'Wiener Lieferservice-Gutscheine im Vergleich', `
        <p><strong>Stand: <time datetime="2026-12-27">27. Dezember 2026</time>.</strong> Die Übersicht unterscheidet veröffentlichte Bedingungen von älteren Angebotsbeispielen; wir haben nichts bestellt. Die tatsächliche Auswahl hängt von Adresse, Restaurant, Bestellzeit und Konto ab.</p>
        <div class="table-scroll" role="region" aria-label="Gutscheine und Bestellwerte bei drei Lieferdiensten" tabindex="0">
          <table aria-labelledby="lieferservice-vergleich"><thead><tr><th scope="col">Liefer-App</th><th scope="col">Was ist öffentlich belegt?</th><th scope="col">Was musst du prüfen?</th></tr></thead><tbody>
            <tr><th scope="row"><a href="foodora-60-prozent-rabatt-genuss-wien.html">foodora</a></th><td><strong>GENUSS</strong> ist auf der <a href="https://www.foodora.at/campaigns?lat=48.20807&amp;lng=16.37122&amp;url_key=AT_food_HVA1_loggedout" rel="noopener">Wiener Aktionsseite</a> sichtbar. Kein allgemein bestätigter Rabatt oder Mindestbestellwert.</td><td>Ob dein Konto den Code annehmen kann und der Abzug wirklich erscheint. Die früher dokumentierten 60 % sind keine heutige Zusage.</td></tr>
            <tr><th scope="row"><a href="wolt-7-euro-neukunden-wien-aida-honu.html">Wolt</a></th><td>Früheres Beispiel: <strong>7 € ab 16 €</strong> bei ausgewählten Restaurants in der <a href="https://wolt.com/de-at/aut/vienna" rel="noopener">Wiener Wolt-Auswahl</a>. Kein öffentlicher allgemeiner Textcode oder aktueller Abzug für alle Wiener Adressen bestätigt.</td><td>Aktuelle Restaurant- und Kontobedingungen. In den früher geprüften Details war es ein Vorteil für Neukunden mit lokaler Telefonnummer, nur für Lieferung.</td></tr>
            <tr data-valid-through="2026-12-31T23:59:59+01:00"><th scope="row"><a href="lieferando-neu12-12-euro-gutschein-wien.html">Lieferando</a></th><td><strong>12 € ab 20 € mit NEU12</strong> laut <a href="https://www.lieferando.at/deals/voucher/" rel="noopener">österreichischer Aktionsseite</a>. Befristet bis 31. Dezember 2026, einmalig für die erste App-Bestellung bei Onlinezahlung.</td><td>Kontingent, Zusatzgebühren und Bedingungen des Restaurants. Nicht mit anderen Rabatten kombinierbar.</td></tr>
          </tbody></table>
        </div>
        <h3>Rechenbeispiel: 20 € Warenwert, 3 € Gebühren</h3>
        <p>Angenommen, dieselben Speisen kosten in jeder App 20 €, sind rabattfähig und die Gebühren betragen in jeder App 3 €. Falls die jeweiligen Angebote tatsächlich passen, wären es mit angenommenem <strong>NEU12 bei Lieferando 11 €</strong> (20 − 12 + 3) und beim <strong>früheren Wolt-Angebot 16 €</strong> (20 − 7 + 3). Bei <strong>foodora</strong> wären es 23 € minus dem tatsächlich angezeigten GENUSS-Abzug; ohne Abzug bleiben 23 €. Das sind Rechenbeispiele, keine Lieferpreise oder Zusagen für dein Konto.</p>
        <p>Unter 20 € Warenwert greift NEU12 laut Konditionen nicht. Der früher beobachtete Wolt-Vorteil setzte 16 € voraus. Rechne auch durch, ob es sich wirklich lohnt, dafür etwas zusätzlich in den Warenkorb zu legen.</p>
        <h3>Was lohnt sich für Bestandskunden?</h3>
        <p>Wer bereits bestellt hat, sollte den Erstbestellerrabatt nicht einrechnen. Vergleiche stattdessen die Angebote in deinem Konto und für deine Adresse: etwa <a href="https://wolt.com/de-at/aut/vienna/230815_vie_item-discounts" rel="noopener">markierte Wolt-Produktrabatte und 1+1</a>, <a href="https://www.lieferando.at/deals/deals-vorteile/" rel="noopener">Lieferando-Restaurantangebote</a> und bei foodora die im <a href="https://www.foodora.at/contents/deals" rel="noopener">Konto angezeigten Gutscheine</a>. Gratislieferung bedeutet nicht automatisch, dass etwa Servicegebühren entfallen.</p>
        <p><strong>Für regelmäßige Bestellungen:</strong> Bei <a href="lieferando-neu12-12-euro-gutschein-wien.html#stempelkarte">Lieferando können Bestandskunden fünf Stempel in einem teilnehmenden Restaurant sammeln</a>. Das Guthaben kommt erst für spätere Bestellungen bei genau diesem Restaurant. <a href="foodora-60-prozent-rabatt-genuss-wien.html#pro-liefergebuehr">foodora PRO</a> betrifft dagegen unter bestimmten Bedingungen die aktuelle Liefergebühr. Beide Vorteile sind etwas anderes als ein allgemein gültiger Rabattcode. Rechne nur Guthaben ein, das im Warenkorb abgezogen wird.</p>
        <h3>So findest du den niedrigsten Endpreis für deine Bestellung</h3>
        <ol><li>Gleiche Lieferadresse, gleiche Filiale, gleiche Gerichte und Portionsgrößen vergleichen. Auch Speisekartenpreise können abweichen.</li><li>Lieferung mit Lieferung vergleichen. Abholung separat rechnen, falls du sie wirklich nutzen möchtest.</li><li>Nur den im Warenkorb sichtbaren Rabatt abziehen. Liefer-, Service- und Verpackungskosten, gegebenenfalls Pfand und den Aufpreis für Zusatzartikel berücksichtigen.</li><li>Erst danach entscheiden, wie viel du tatsächlich zahlst. Ein beworbener Prozentsatz allein sagt das nicht.</li></ol>`],
      ['funktion', 'So funktionieren digitale Coupons', `<p><strong>App-Gutscheine in Wien</strong> werden häufig einem Kundenkonto zugeordnet. Manche erscheinen automatisch, andere müssen vor dem Einkauf gespeichert oder aktiviert werden. Die Einlösung erfolgt per QR-Code, Barcode, Zahlencode, Bestelllink oder direkt im Warenkorb.</p><p>Prüfe, ob der Coupon nur für Neukunden, ein bestimmtes Gerät oder eine ausgewählte Zahlungsart gilt. Auch ein sichtbarer Gutschein kann noch zusätzliche Bedingungen haben, die erst in der Detailansicht stehen.</p>`],
      ['aktivieren', 'Aktivieren ist nicht immer Einlösen', `<p>Bei manchen Apps bleibt ein aktivierter Coupon bis zum Enddatum verfügbar. Andere starten nach einem Tipp ein kurzes Einlösefenster oder markieren den Vorteil sofort als benutzt. Lies deshalb den Buttontext und die Hinweise, bevor du ihn antippst.</p><div class="article-note"><strong>Einmalcode schützen</strong>Öffne einen zeitlich begrenzten QR- oder Zahlencode erst an der Kassa oder wenn das Personal dazu auffordert. Ein abgelaufener Bildschirm lässt sich möglicherweise nicht erneut erzeugen.</div>`],
      ['konto', 'Konto, App und Berechtigungen prüfen', `<p>Lade die App nur aus dem offiziellen App Store oder Google Play Store und kontrolliere den Herausgeber. Für digitale Gutscheine können E-Mail-Bestätigung, Telefonnummer oder Mitgliedsstatus nötig sein. Gib keine Zugangsdaten über fremde Gutscheinseiten oder Direktnachrichten ein.</p><p>Ist ein App-Vorteil an deinen Geburtstag gebunden, prüfe zusätzlich Mitgliedsstatus und persönliches Einlösefenster. Der <a href="geburtstag-gratis-wien.html">Geburtstagsguide für Wien</a> vergleicht diese Bedingungen mit Angeboten ohne Kundenkonto.</p><p>Prüfe vor der Registrierung die Datenschutzangaben und entscheide bewusst über Newsletter, Push-Mitteilungen und Standortzugriff. Ein Standort kann für Filialangebote hilfreich sein, sollte aber nur freigegeben werden, wenn die Funktion ihn nachvollziehbar benötigt.</p>`],
      ['technik', 'Vor der Kassa technisch vorbereitet sein', `<ol><li>App aktualisieren und erneut anmelden, solange eine stabile Verbindung besteht.</li><li>Gewünschte Filiale und Gültigkeitszeitraum kontrollieren.</li><li>Displayhelligkeit erhöhen, damit Bar- oder QR-Code lesbar ist.</li><li>Den Coupon noch nicht als eingelöst markieren.</li><li>Nach dem Scan prüfen, ob der Rabatt auf Bon oder Warenkorb erscheint.</li></ol><p>Ein Screenshot kann hilfreich sein, wird aber bei dynamischen Codes oder Live-Timern oft nicht akzeptiert. Maßgeblich ist die Einlöseart des Anbieters.</p>`],
      ['heute', 'Heute einlösen: die letzte Prüfung vor dem Weg zur Filiale', `<p>Öffne den Gutschein kurz vor dem Aufbruch noch einmal in der offiziellen App. Prüfe dabei nicht nur das Ablaufdatum, sondern auch Filiale, Uhrzeit, Mindestbestellwert und ob der Vorteil bereits aktiviert werden muss. Ein Coupon kann weiterhin sichtbar sein, aber für den heutigen Zeitraum oder die gewählte Filiale gesperrt sein.</p><p>Bei einer Onlinebestellung legst du den geplanten Warenkorb zuerst an und kontrollierst dann den angezeigten Endpreis. Ein konkretes Beispiel dafür ist der <a href="lieferando-neu12-12-euro-gutschein-wien.html">Lieferando-Neukundengutschein NEU12</a>. Bei der Einlösung vor Ort öffnest du einen dynamischen Code erst an der Kassa. So verhinderst du, dass ein Timer abläuft, bevor das Personal ihn scannen kann.</p>`],
      ['entdecken', 'Digitale Wien-Angebote vergleichen', `<p>FreeFinder bündelt ausgewählte lokale Deals und verweist zur jeweiligen Quelle. Öffne <a href="/angebote-wien-heute.html">aktuelle Angebote in Wien</a> und kontrolliere bei App-only-Aktionen die Originalbedingungen. Der Guide zu <a href="gutscheine-wien.html">Gutscheinen in Wien</a> hilft zusätzlich beim Vergleich von digitalem Coupon, Papiergutschein und Aktionscode.</p>`],
    ],
    faqs: [
      ['Kann ich einen App-Gutschein als Screenshot einlösen?', 'Nur wenn der Anbieter statische Codes oder Screenshots akzeptiert. Dynamische QR-Codes, Barcodes und laufende Einlösetimer müssen meist direkt in der App geöffnet werden.'],
      ['Warum ist mein App-Coupon verschwunden?', 'Mögliche Gründe sind Ablaufdatum, Einmalnutzung, ein gestartetes Einlösefenster, eine falsche Filiale oder ein anderes Kundenkonto. Prüfe zuerst Verlauf und Bedingungen in der offiziellen App.'],
      ['Wie prüfe ich, ob ein App-Gutschein heute gilt?', 'Öffne den Vorteil in der offiziellen App und kontrolliere Zeitraum, Filiale, Mindestbestellwert sowie den Einlöseweg. Sichtbarkeit allein ist keine Zusage für die heutige Nutzung.'],
      ['Braucht ein App-Gutschein Standortzugriff?', 'Nicht immer. Manche Apps nutzen den Standort zur Filialauswahl. Prüfe die Begründung und erlaube nur Berechtigungen, die für die gewünschte Funktion nachvollziehbar sind.'],
      ['Was ist in Wien günstiger: foodora, Wolt oder Lieferando?', 'Das hängt vom Endpreis für deine Adresse ab. Vergleiche dieselbe Bestellung und zieh nur den bestätigten Rabatt ab. Warenpreise, Liefergebühr und Servicekosten können sich unterscheiden.'],
    ],
    related: [['Gutscheine in Wien', 'gutscheine-wien.html'], ['Restaurant-Gutscheine in Wien', 'restaurant-gutscheine-wien.html'], ['1+1-Aktionen in Wien', 'eins-plus-eins-wien.html'], ['Rabatte in Wien', 'rabatte-wien.html'], ['Aktuelle Wien-Deals', '/angebote-wien-heute.html']],
  },
  {
    slug: 'magenta-moments-kino-1plus1-wien',
    title: 'Magenta Moments: 1+1 Kino in Wien',
    meta: 'Magenta Moments 1+1 Kino in Wien: Kinotickets am Dienstag zum Vorteilspreis sichern, Voraussetzungen prüfen und den Coupon in der MeinMagenta App einlösen.',
    eyebrow: 'Magenta Moments Wien',
    headline: '1+1 Kino in Wien mit Magenta Moments richtig nutzen.',
    intro: 'Magenta nennt in seiner Vorteilswelt ein 1+1-Kinoangebot für Dienstag. So prüfst du als Magenta-Kund:in Verfügbarkeit, Preis und Einlösung in der MeinMagenta App.',
    published: '2026-08-31', publishedLabel: '31. August 2026', modified: '2026-08-31', modifiedLabel: '31. August 2026',
    image: '/assets/current-ios/deals-home.jpg', imageAvif: '/assets/current-ios/deals-home-400.avif 400w, /assets/current-ios/deals-home-736.avif 736w', imageWidth: 736, imageHeight: 414,
    imageAlt: 'FreeFinder App mit Wiener Freizeit- und Rabattangeboten',
    sections: [
      ['voraussetzungen', 'Wer kann Magenta Moments nutzen?', `<p>Das Angebot richtet sich an <strong>Magenta-Kund:innen</strong> und ist laut offizieller Magenta-Seite Teil der Vorteilswelt in der MeinMagenta App. Ein allgemeiner Kinogutschein für alle Besucher:innen ist es daher nicht.</p><p>Prüfe vor dem Kinobesuch, ob dein Vertrag für Magenta Moments freigeschaltet ist und welche Detailbedingungen in der App beim konkreten Angebot angezeigt werden.</p>`],
      ['dienstag', '1+1 Kino am Dienstag', `<p>Magenta bewirbt in der Vorteilswelt <strong>jeden Dienstag Kinotickets 1 + 1 gratis</strong>. Die offizielle Übersichtsseite nennt als Beispiel einen Vorteilspreis von 11,50 Euro statt 23 Euro für zwei Tickets. Maßgeblich sind immer der aktuell angezeigte Preis, das ausgewählte Kino und die Bedingungen in der MeinMagenta App.</p><div class="article-note"><strong>Keine pauschale Zusage</strong>Verfügbarkeit, teilnehmende Kinos und Vorstellungszeiten können sich ändern. Öffne den Vorteil am selben Tag vor dem Kauf erneut.</div>`],
      ['einloesen', 'So löst du den Vorteil ein', `<ol><li>MeinMagenta App öffnen und Magenta Moments auswählen.</li><li>Das aktuelle Kinoangebot und den Dienstagstermin prüfen.</li><li>Teilnehmendes Kino, Vorstellung und mögliche Zuschläge kontrollieren.</li><li>Den Coupon erst unmittelbar vor der Einlösung aktivieren.</li><li>Vor dem Bezahlen prüfen, ob der 1+1-Vorteil korrekt angezeigt wird.</li></ol><p>Speichere keinen Screenshot als Ersatz, wenn die App einen dynamischen Code oder eine direkte Buchung verlangt.</p>`],
      ['quelle', 'Offizielle Quelle prüfen', `<p>Die <a href="https://www.magenta.at/magenta-moments" rel="noopener">offizielle Magenta-Moments-Seite</a> beschreibt die Vorteilswelt und verweist für die konkreten Angebote auf die MeinMagenta App. FreeFinder übernimmt deshalb keine nicht bestätigten Kino- oder Terminangaben.</p><p>Weitere aktuelle Angebote in Wien findest du in der <a href="/angebote-wien-heute.html">FreeFinder-Übersicht</a>.</p>`],
    ],
    faqs: [
      ['Ist das Magenta-Moments-Kinoangebot für alle verfügbar?', 'Nein. Es ist eine Vorteilswelt für Magenta-Kund:innen. Die konkrete Teilnahme und die Bedingungen stehen in der MeinMagenta App.'],
      ['An welchem Tag gilt das 1+1-Kinoangebot?', 'Die offizielle Magenta-Übersicht bewirbt das Angebot für Dienstag. Prüfe vor dem Kauf trotzdem die aktuelle Detailseite in der App.'],
      ['Kann ich jedes Kino in Wien auswählen?', 'Nicht automatisch. Teilnehmende Kinos, Vorstellungen und mögliche Zuschläge werden beim jeweiligen Angebot festgelegt.'],
    ],
    related: [['App-Gutscheine in Wien', 'app-gutscheine-wien.html'], ['Gutscheine in Wien', 'gutscheine-wien.html'], ['Kostenlose Freizeitangebote in Wien', 'kostenlose-freizeitangebote-wien.html'], ['Aktuelle Wien-Deals', '/angebote-wien-heute.html']],
  },
  {
    slug: 'gratis-pizza-wien-laziz-food',
    title: 'Gratis Pizza in Wien ab 20 Euro bei Wiener Laziz Food',
    meta: 'Gratis Pizza in Wien: Wiener Laziz Food bietet eine Pizza Margherita ab 20 Euro Bestellwert. Adresse, Öffnungszeiten und Bedingungen im Überblick.',
    eyebrow: 'Gratis Pizza Wien',
    headline: 'Gratis Pizza in Wien ab 20 Euro Bestellwert.',
    intro: 'Wiener Laziz Food weist auf der eigenen Website eine kostenlose Pizza Margherita ab 20 Euro Bestellwert aus. Hier findest du die bestätigten Bedingungen für den Standort in Meidling.',
    published: '2026-08-31', publishedLabel: '31. August 2026', modified: '2026-08-31', modifiedLabel: '31. August 2026',
    image: '/assets/current-ios/deals-home.jpg', imageAvif: '/assets/current-ios/deals-home-400.avif 400w, /assets/current-ios/deals-home-736.avif 736w', imageWidth: 736, imageHeight: 414,
    imageAlt: 'FreeFinder App mit kostenlosen Food-Angeboten in Wien',
    sections: [
      ['angebot', 'So funktioniert die Gratis-Pizza-Aktion', `<p>Auf der offiziellen Website von <strong>Wiener Laziz Food</strong> steht: Ab einem Bestellwert von 20 Euro erhältst du eine Pizza Margherita gratis dazu. Der Mindestbestellwert bezieht sich auf die Bestellung beim Restaurant.</p><p>Die Aktion ist damit ein Gratisartikel ab Kauf, kein vollständig kostenloser Restaurantbesuch. Prüfe vor der Bestellung, ob die Aktion noch aktiv ist und wie sie bei deiner Bestellart angewendet wird.</p>`],
      ['standort', 'Adresse und Öffnungszeiten in Wien', `<p>Der auf der Anbieterwebsite genannte Standort liegt in der <strong>Ratschkygasse 22, 1120 Wien</strong>. Als Öffnungszeiten werden Montag bis Sonntag von 11:00 bis 22:00 Uhr angegeben.</p><p>Bei Lieferung oder Bestellung über einen Drittanbieter können Mindestbestellwert, Liefergebiet und Gebühren abweichen. Frage bei Unsicherheit kurz beim Restaurant nach.</p>`],
      ['bestellen', 'Vor dem Bezahlen prüfen', `<ol><li>Bestellwert von mindestens 20 Euro erreichen.</li><li>Kontrollieren, ob die Pizza Margherita als Gratisartikel ergänzt wird.</li><li>Liefer-, Service- oder Verpackungsgebühren zum Endpreis addieren.</li><li>Bei Abholung oder Lieferung die konkrete Bestellbestätigung prüfen.</li><li>Bei fehlender Gratispizza vor dem Bezahlen das Restaurant kontaktieren.</li></ol>`],
      ['quelle', 'Offizielle Restaurantquelle', `<p>Die Angaben stammen direkt von der <a href="https://wienerlazizfood.com/" rel="noopener">offiziellen Website von Wiener Laziz Food</a>. Dort werden neben der Gratispizza ab 20 Euro auch weitere Specials genannt. Da kein fixes Enddatum ausgewiesen ist, solltest du die Verfügbarkeit am selben Tag erneut prüfen.</p><p>Weitere kostenlose Food-Angebote in Wien findest du unter <a href="/angebote-wien-heute.html">Aktuelle Wien-Deals</a> und im Guide <a href="gratis-essen-wien.html">Gratis essen in Wien</a>.</p>`],
    ],
    faqs: [
      ['Ab welchem Bestellwert gibt es die Pizza gratis?', 'Laut der offiziellen Restaurantwebsite ab einem Bestellwert von 20 Euro. Prüfe die Aktion vor der Bestellung erneut.'],
      ['Welche Pizza ist gratis?', 'Die Website nennt eine Pizza Margherita als Gratisartikel. Andere Pizzen sind nicht automatisch eingeschlossen.'],
      ['Gilt die Aktion auch bei Lieferung?', 'Das muss für die konkrete Bestellart bestätigt werden. Liefergebiet und zusätzliche Gebühren können abweichen.'],
    ],
    related: [['Gratis Essen in Wien', 'gratis-essen-wien.html'], ['Restaurant-Gutscheine in Wien', 'restaurant-gutscheine-wien.html'], ['1+1-Aktionen in Wien', 'eins-plus-eins-wien.html'], ['Aktuelle Wien-Deals', '/angebote-wien-heute.html']],
  },
  {
    slug: 'duru-kebab-wien-wolt-rabatt',
    title: 'Duru Kebab Wien: 5 Euro Rabatt bei Wolt',
    meta: 'Duru Kebab in Wien bei Wolt: 5 Euro Rabatt ab 20 Euro Bestellwert, aktuelle Speisekarte, Einlösehinweise und Bedingungen prüfen.',
    eyebrow: 'Kebab Deal Wien',
    headline: '5 Euro Rabatt bei Duru Kebab in Wien.',
    intro: 'Die offizielle Wolt-Seite führt Duru in Wien mit einem 5-Euro-Rabatt ab 20 Euro Bestellwert. Hier findest du den aktuellen Stand und die wichtigsten Hinweise vor der Bestellung.',
    published: '2026-09-23', publishedLabel: '23. September 2026', modified: '2026-09-23', modifiedLabel: '23. September 2026',
    image: '/assets/current-ios/deals-home.jpg', imageAvif: '/assets/current-ios/deals-home-400.avif 400w, /assets/current-ios/deals-home-736.avif 736w', imageWidth: 736, imageHeight: 414,
    imageAlt: 'FreeFinder App mit Kebab- und Food-Angeboten in Wien',
    sections: [
      ['rabatt', 'Was bietet Duru aktuell bei Wolt?', `<p>Auf der <a href="https://wolt.com/en/aut/vienna/240430_vie_itemdeals-all" rel="noopener">offiziellen Wolt-Dealübersicht für Wien</a> ist Duru mit <strong>5 Euro Rabatt ab 20 Euro Bestellwert</strong> gelistet. Das ist ein Rabatt auf eine Bestellung und kein kostenloser Kebab.</p><p>Die konkrete Darstellung kann von Konto, Liefergebiet, Uhrzeit und verfügbaren Kampagnen abhängen. Entscheidend ist, ob der Rabatt im Warenkorb tatsächlich angezeigt wird.</p>`],
      ['angebot', 'Duru-Speisekarte und Kebab-Preise', `<p>Die offizielle Duru-Seite bei Wolt führt unter anderem Duru Kebap, Duru Dürüm, Adana Dürüm und weitere Gerichte. Die Preise und die Verfügbarkeit können sich ändern; sie werden erst in der Wolt-Bestellung verbindlich angezeigt.</p><p>Der Rabatt gilt laut Dealübersicht ab 20 Euro Bestellwert. Liefer-, Service- oder Verpackungsgebühren können zusätzlich anfallen.</p>`],
      ['einloesen', 'So prüfst du den Rabatt', `<ol><li>Duru über die offizielle Wolt-Seite öffnen.</li><li>Lieferadresse oder Abholung auswählen.</li><li>Mindestens 20 Euro Warenwert erreichen.</li><li>Vor dem Bezahlen kontrollieren, ob 5 Euro abgezogen werden.</li><li>Endbetrag inklusive aller Gebühren prüfen.</li></ol><div class="article-note"><strong>Wichtig</strong>Der FreeFinder-App-Eintrag kann älter als die aktuelle Wolt-Darstellung sein. Maßgeblich ist der Rabatt, der im offiziellen Wolt-Warenkorb angezeigt wird.</div>`],
      ['quelle', 'Offizielle Quelle und Aktualität', `<p>Quelle ist die <a href="https://wolt.com/en/aut/vienna/240430_vie_itemdeals-all" rel="noopener">offizielle Wolt-Dealübersicht</a> sowie die <a href="https://wolt.com/en/aut/vienna/restaurant/duru-kebap" rel="noopener">Duru-Speisekarte bei Wolt</a>. Wolt weist für das Angebot kein fixes Enddatum aus. Prüfe Verfügbarkeit und Rabatt deshalb direkt vor der Bestellung erneut.</p><p>Weitere Kebab- und Food-Angebote findest du unter <a href="/angebote-wien-heute.html">Aktuelle Wien-Deals</a>.</p>`],
    ],
    faqs: [
      ['Wie viel Rabatt gibt es bei Duru Kebab?', 'Die offizielle Wolt-Dealübersicht zeigt aktuell 5 Euro Rabatt ab 20 Euro Bestellwert.'],
      ['Ist der Kebab gratis?', 'Nein. Es handelt sich um 5 Euro Rabatt auf eine Bestellung ab 20 Euro, nicht um einen kostenlosen Kebab.'],
      ['Gilt der Rabatt immer?', 'Wolt weist kein fixes Enddatum aus. Konto, Liefergebiet und Warenkorb können die Verfügbarkeit beeinflussen.'],
    ],
    related: [['Gratis Pizza in Wien', 'gratis-pizza-wien-laziz-food.html'], ['Gratis Essen in Wien', 'gratis-essen-wien.html'], ['Restaurant-Gutscheine in Wien', 'restaurant-gutscheine-wien.html'], ['Aktuelle Wien-Deals', '/angebote-wien-heute.html']],
  },
  {
    slug: 'gratis-heissgetraenk-ikea-wien',
    refreshCard: true,
    title: 'Gratis Heißgetränk bei IKEA in Wien mit IKEA Family',
    meta: 'Gratis Heißgetränk bei IKEA in Wien: IKEA Family Mitglieder erhalten Kaffee, Tee oder heiße Schokolade im Restaurant. Voraussetzungen und Ablauf.',
    eyebrow: 'Gratis Kaffee Wien',
    headline: 'Gratis Kaffee, Tee oder heiße Schokolade bei IKEA.',
    intro: 'IKEA Family Mitglieder können in teilnehmenden IKEA-Restaurants ein kostenloses Heißgetränk erhalten. Wichtig für Wien: Die offizielle Vorteilsseite schließt IKEA Wien Westbahnhof ausdrücklich aus.',
    published: '2026-09-01', publishedLabel: '1. September 2026', modified: '2026-11-05', modifiedLabel: '5. November 2026',
    quickFacts: { what: 'Kaffee, Tee oder heiße Schokolade kostenlos mit IKEA Family.', where: 'In teilnehmenden IKEA-Restaurants; IKEA Wien Westbahnhof ist ausdrücklich ausgenommen.', when: 'Kein fixes Enddatum auf der offiziellen Vorteilsseite. Teilnahme und Restaurantöffnung vor dem Besuch prüfen.', how: 'IKEA Family Karte an der Restaurantkasse vorzeigen.', sourceUrl: 'https://www.ikea.com/at/de/ikea-family/benefits/', reviewedAt: '2026-11-05' },
    image: '/assets/blog/omv-viva-eiskaffee-gratis.jpg', imageAvif: '/assets/blog/omv-viva-eiskaffee-gratis-800.avif 800w, /assets/blog/omv-viva-eiskaffee-gratis-1600.avif 1600w', imageWidth: 1600, imageHeight: 900,
    imageAlt: 'Heißgetränk als Beispiel für einen kostenlosen Kaffeevorteil in Wien',
    sections: [
      ['vorteil', 'Was ist bei IKEA gratis?', `<p>Als <strong>IKEA Family Mitglied</strong> erhältst du laut IKEA Österreich bei jedem Besuch im Einrichtungshaus ein Heißgetränk im Restaurant kostenlos. Genannt werden Kaffee, Tee und heiße Schokolade.</p><p>Der Vorteil gilt für das Getränk im IKEA-Restaurant. Er ist kein allgemeiner Rabatt auf den gesamten Einkauf und kann nicht automatisch auf andere Speisen oder To-go-Produkte übertragen werden.</p>`],
      ['voraussetzungen', 'Welche Voraussetzung gibt es?', `<p>Du brauchst eine kostenlose IKEA Family Mitgliedschaft und musst deine digitale oder physische Karte an der Restaurantkasse vorzeigen. Die Mitgliedschaft kannst du direkt über IKEA Österreich anmelden oder in der IKEA App verwalten.</p><div class="article-note"><strong>Verfügbarkeit beachten</strong>IKEA weist darauf hin, dass Vorteile nach Datum, Saison und Region variieren können. Prüfe deshalb vor dem Besuch die aktuelle Vorteilseite und das gewünschte Wiener Einrichtungshaus.</div>`],
      ['wien', 'Wichtig: Wien Westbahnhof ist ausgenommen', `<p>Die offizielle IKEA-Family-Vorteilsseite nennt ausdrücklich die Ausnahme <strong>IKEA Wien Westbahnhof</strong>. Fahre deshalb nicht wegen dieses allgemeinen Heißgetränkevorteils dorthin. In und rund um Wien kommen stattdessen die teilnehmenden Restaurants in Wien Nord und Vösendorf infrage; Restaurantöffnungszeiten und tatsächliche Ausgabe vorher prüfen.</p><p>Die gesonderte <a href="ikea-westbahnhof-10-euro-gutschein-restaurant-wien.html">10-Euro-Gutscheinaktion nach dem Essen am Westbahnhof</a> ist ein anderer Vorteil mit zwei Mindestbeträgen. Sie ersetzt weder den Mitgliedsnachweis noch macht sie Kaffee oder Essen automatisch kostenlos.</p><p>Weitere Möglichkeiten findest du im Guide <a href="gratis-kaffee-wien.html">Gratis Kaffee in Wien</a>.</p>`],
      ['einloesen', 'So löst du den Vorteil ein', `<ol><li>IKEA Family Karte in der App öffnen oder Karte bereithalten.</li><li>Im IKEA-Restaurant ein Heißgetränk auswählen.</li><li>Die Karte vor dem Bezahlen an der Kasse vorzeigen.</li><li>Prüfen, ob der Getränkepreis auf null gesetzt wird.</li><li>Bei Unklarheiten vor der Bestellung kurz beim Restaurant nachfragen.</li></ol>`],
      ['quelle', 'Offizielle IKEA-Quelle', `<p>Die <a href="https://www.ikea.com/at/de/ikea-family/benefits/" rel="noopener">offiziellen IKEA Family Vorteile Österreich</a> wurden am 5. November 2026 gelesen. Die Seite nennt die drei Heißgetränke, das Vorzeigen der Karte und ausdrücklich die Ausnahme Wien Westbahnhof. Keine persönliche Einlösung oder heutige Bestandsprüfung durchgeführt.</p>`],
    ],
    faqs: [
      ['Wer bekommt das gratis Heißgetränk bei IKEA?', 'IKEA Family Mitglieder erhalten den Vorteil beim Besuch im Einrichtungshaus. Die Karte muss an der Restaurantkasse vorgezeigt werden.'],
      ['Welche Getränke sind gratis?', 'IKEA nennt Kaffee, Tee und heiße Schokolade als kostenlose Heißgetränke. Die aktuelle Auswahl kann je Standort variieren.'],
      ['Gilt es bei IKEA Wien Westbahnhof?', 'Nein. Die offizielle Vorteilsseite nimmt IKEA Wien Westbahnhof ausdrücklich aus.'],
      ['Muss ich etwas kaufen?', 'Die offizielle Vorteilbeschreibung nennt den Besuch im Einrichtungshaus und die IKEA-Family-Karte, aber keinen verpflichtenden zusätzlichen Einkauf. Prüfe die aktuelle Ausgabe vor Ort.'],
    ],
    related: [['Gratis Kaffee in Wien', 'gratis-kaffee-wien.html'], ['Kostenlose Angebote in Wien', 'kostenlose-angebote-wien.html'], ['Gratis Essen in Wien', 'gratis-essen-wien.html'], ['Aktuelle Wien-Deals', '/angebote-wien-heute.html']],
  },
  {
    slug: 'ikea-1-euro-fruehstueck-wien',
    title: 'IKEA Wien Nord: 1-Euro-Frühstück bis 2. Jänner 2027',
    meta: 'IKEA Wien Nord in 1220 Wien: Frühstück um 1 Euro statt 2,99 Euro, Fr 9:00–10:30 Uhr, Sa 8:30–10:30 Uhr. Feiertage und Anfahrt im Guide.',
    eyebrow: 'Günstiges Frühstück · 1220 Wien',
    headline: '1-Euro-Frühstück bei IKEA Wien Nord',
    intro: 'Im Schwedischen Restaurant von IKEA Wien Nord kostet das Aktionsfrühstück freitags und samstags 1 Euro statt 2,99 Euro. Die Aktion läuft bis 2. Jänner 2027, jeweils bis 10:30 Uhr und solange der Vorrat reicht. Über Weihnachten und Neujahr fallen drei reguläre Aktionstage aus.',
    published: '2026-09-13', publishedLabel: '13. September 2026', modified: '2026-11-12', modifiedLabel: '12. November 2026',
    expires: '2027-01-02T10:30:00+01:00', refreshCard: true, topic: 'essen',
    image: '/assets/blog/omv-viva-eiskaffee-gratis.jpg', imageAvif: '/assets/blog/omv-viva-eiskaffee-gratis-800.avif 800w, /assets/blog/omv-viva-eiskaffee-gratis-1600.avif 1600w', imageWidth: 1600, imageHeight: 900,
    imageAlt: 'Frühstück und Kaffee als Beispiel für ein günstiges Frühstück in Wien',
    quickFacts: {
      what: 'Aktionsfrühstück um 1 Euro statt 2,99 Euro.',
      where: 'Schwedisches Restaurant, IKEA Wien Nord, Sverigestraße 1A, 1220 Wien.',
      when: 'Freitag 9:00–10:30 Uhr, Samstag 8:30–10:30 Uhr, bis 2. Jänner 2027. Geschlossen am 25. und 26. Dezember und am 1. Jänner.',
      how: 'Im Restaurant nach der aktuellen 1-Euro-Auswahl fragen. Solange der Vorrat reicht, keine Kombination mit anderen Aktionen.',
      sourceUrl: 'https://www.ikea.com/at/de/stores/wien-nord/', reviewedAt: '2026-11-12',
    },
    sections: [
      ['angebot', 'Was kostet das IKEA-Frühstück?', `<p>Für das Aktionsfrühstück zahlst du <strong>1 Euro statt 2,99 Euro</strong>. Wenn ihr zu zweit je ein Aktionsfrühstück bekommt, zahlt ihr dafür zusammen 2 Euro statt 5,98 Euro. Die rechnerische Ersparnis von 3,98 Euro gilt für diese beiden Frühstücke. Plane weitere Speisen und Getränke separat ein.</p><p>IKEA beschreibt das Frühstück als süß oder herzhaft. Die Aktionsbedingungen geben keine feste Zusammenstellung an. Frage im Restaurant, welche Frühstücke gerade zum Aktionspreis verfügbar sind und ob ein Getränk dabei ist.</p>`],
      ['zeiten', 'Frühstückszeiten und Feiertage in Wien Nord', `<p>Für das 1-Euro-Frühstück zählt die Öffnungszeit des <strong>Schwedischen Restaurants</strong>. Samstags öffnet es laut Standortseite bereits eine halbe Stunde vor dem Einrichtungshaus.</p><table aria-labelledby="zeiten"><thead><tr><th scope="col">Tag</th><th scope="col">Frühstück um 1 Euro</th></tr></thead><tbody><tr><th scope="row">Freitag</th><td>9:00–10:30 Uhr</td></tr><tr><th scope="row">Samstag</th><td>8:30–10:30 Uhr</td></tr><tr><th scope="row">25. und 26. Dezember, 1. Jänner</th><td>Geschlossen</td></tr><tr><th scope="row">Samstag, 2. Jänner 2027</th><td>Letzter angekündigter Aktionstag, regulär 8:30–10:30 Uhr</td></tr></tbody></table><p>Am 31. Dezember hat das Restaurant laut IKEA Sonderöffnungszeiten. Der Tag fällt auf einen Donnerstag und liegt damit außerhalb der Frühstücksaktion. Prüfe vor dem letzten Aktionstag noch einmal die Standortseite, falls IKEA seine Öffnungszeiten ändert.</p>`],
      ['wien', 'Adresse und Anfahrt in die Donaustadt', `<p>Das Schwedische Restaurant liegt im Einrichtungshaus in der <strong>Sverigestraße 1A, 1220 Wien</strong>. IKEA nennt zwei Busverbindungen zur Haltestelle <strong>Gewerbepark Kagran</strong>: den 24A ab Kagraner Platz und den 87A ab Stadlau. Aktuelle Abfahrten findest du bei den <a href="https://www.wienerlinien.at/fahrplaene" rel="noopener">Wiener Linien</a>.</p><p>Vor Ort gehst du zum Schwedischen Restaurant. IKEA führt Café und Bistro mit eigenen Öffnungszeiten. Der Preis gilt laut Standortseite für das Frühstück im Restaurant.</p>`],
      ['check', 'So nutzt du den Aktionspreis', `<ol><li>Wähle einen offenen Freitag- oder Samstagvormittag und plane Zeit vor 10:30 Uhr ein.</li><li>Frage vor dem Bestellen, welches Frühstück noch um 1 Euro erhältlich ist. Die Aktion gilt solange der Vorrat reicht.</li><li>Bezahle das Aktionsfrühstück im Restaurant. Die Bedingungen auf der Standortseite nennen keine Pflicht zur IKEA-Family-Mitgliedschaft und keinen Coupon. Der Aktionspreis lässt sich mit anderen Aktionen nicht kombinieren.</li></ol>`],
      ['quelle', 'Quellen und Prüfstand', `<p>Preis, Gültigkeit, Feiertagsschließungen und Restaurantzeiten wurden am <strong>12. November 2026</strong> auf der <a href="https://www.ikea.com/at/de/stores/wien-nord/" rel="noopener" data-track="deal_outbound">offiziellen Standortseite von IKEA Wien Nord</a> geprüft. Die <a href="https://www.ikea.com/at/de/offers/" rel="noopener">österreichweite Übersicht</a> führt das Frühstück allgemein bis auf Widerruf. Für die Planung in Wien Nord verwenden wir die konkret genannte Frist bis 2. Jänner 2027. Für andere Häuser prüfe die jeweilige Standortseite.</p>`],
    ],
    faqs: [
      ['Ab wann gibt es das 1-Euro-Frühstück bei IKEA Wien Nord?', 'Freitags ab 9:00 Uhr und samstags ab 8:30 Uhr, jeweils bis 10:30 Uhr. Maßgeblich sind die Öffnungszeiten des Schwedischen Restaurants.'],
      ['Wie lange gilt die Aktion bei IKEA Wien Nord?', 'IKEA Wien Nord nennt Samstag, den 2. Jänner 2027, als letzten Aktionstag. Am 25. und 26. Dezember 2026 sowie am 1. Jänner 2027 ist geschlossen.'],
      ['Brauche ich IKEA Family für den Frühstückspreis?', 'Die veröffentlichten Bedingungen für das 1-Euro-Frühstück bei IKEA Wien Nord nennen keine Mitgliedschaft oder Couponpflicht. Andere Aktionen sind nicht kombinierbar.'],
      ['Wo bekomme ich das Frühstück in 1220 Wien?', 'Im Schwedischen Restaurant von IKEA Wien Nord, Sverigestraße 1A. Mit dem 24A oder 87A fährst du bis Gewerbepark Kagran.'],
    ],
    related: [['Günstig essen nach Bezirk', 'guenstig-essen-wien.html'], ['Gratis Heißgetränk bei IKEA', 'gratis-heissgetraenk-ikea-wien.html'], ['Gratis Kaffee in Wien', 'gratis-kaffee-wien.html'], ['Aktuelle Wien-Deals', '/angebote-wien-heute.html']],
  },
  {
    slug: 'open-house-wien-2026-gratis',
    archiveSummary: 'Open House Wien 2026: damalige Zeiten der Architekturführungen und Ideen für kostenlose Museumsbesuche außerhalb des Festivals.',
    title: 'Open House Wien 2026: kostenloser Eintritt',
    meta: 'Open House Wien 2026 kostenlos besuchen: Termine vom 25. bis 27. September, Öffnungszeiten und kostenlose Führungen im Überblick.',
    eyebrow: 'Kostenlose Freizeit Wien',
    headline: 'Open House Wien 2026: Gebäude kostenlos entdecken.',
    intro: 'Open House Wien öffnete vom 25. bis 27. September 2026 sonst schwer zugängliche Gebäude. Die damaligen Zeiten sind keine regulären Öffnungszeiten.',
    published: '2026-09-13', publishedLabel: '13. September 2026', modified: '2026-12-20', modifiedLabel: '20. Dezember 2026',
    expires: '2026-09-27T17:00:00+02:00',
    image: '/assets/blog/wiener-feuerwehrfest-2026.png', imageWidth: 1672, imageHeight: 941,
    imageAlt: 'Markenfreies Symbolbild für kostenlose Architekturführungen in Wien',
    sections: [
      ['termine', 'Zeiten des Architekturwochenendes 2026', `<p>Open House Wien 2026 fand laut <a href="https://www.openhouse-wien.at/programm" rel="noopener">offiziellem Veranstalterprogramm</a> von <strong>25. bis 27. September 2026</strong> jeweils von 10:00 bis 17:00 Uhr statt.</p>`],
      ['eintritt', 'Besichtigung und Führung', `<p>Die offiziellen Informationen nennen kostenlose Besichtigungen und Führungen durch Volunteers oder Fachführer:innen. Ein Ticket oder eine Voranmeldung ist laut der Veranstaltungsbeschreibung nicht erforderlich.</p>`],
      ['planung', 'Architektur und Museen nach dem Festival', `<p>Für einen Besuch außerhalb des Festivalwochenendes bietet sich die <a href="wieden-1040-wien-angebote.html#gratis">kostenlose Dauerausstellung im Wien Museum</a> an. Weitere Häuser öffnen <a href="gratis-museen-wien-erster-sonntag.html">am ersten Sonntag im Monat</a> bei freiem Eintritt.</p>`],
      ['quelle', 'Offizielle Veranstaltungsquelle', `<p>Quelle ist das <a href="https://www.openhouse-wien.at/programm" rel="noopener">offizielle Programm von Open House Wien</a>. FreeFinder übernimmt nur Termin, Uhrzeit und den dort bestätigten kostenlosen Eintritt.</p>`],
    ],
    faqs: [['Kann man die Gebäude nach dem Wochenende noch besichtigen?', 'Das hängt vom jeweiligen Haus ab. Der freie Eintritt und die Führungen waren an das Programm von Open House 2026 gebunden.']],
    related: [['Kostenlose Freizeitangebote in Wien', 'kostenlose-freizeitangebote-wien.html'], ['Kostenlose Angebote in Wien', 'kostenlose-angebote-wien.html'], ['Aktuelle Wien-Deals', '/angebote-wien-heute.html']],
  },
  {
    slug: 'wien-meine-geschichte-gratis-eintritt',
    title: 'Wien. Meine Geschichte: gratis Museumseintritt',
    meta: 'Wien. Meine Geschichte kostenlos besuchen: Eintritt frei, Standort im Wien Museum und wichtige Hinweise für den Museumsbesuch.',
    eyebrow: 'Gratis Museum Wien',
    headline: 'Wien. Meine Geschichte: kostenlos ins Wien Museum.',
    intro: 'Die Dauerausstellung „Wien. Meine Geschichte“ ist laut offizieller Wien-Info kostenlos zugänglich. Hier findest du die wichtigsten Hinweise für deinen Besuch.',
    published: '2026-09-13', publishedLabel: '13. September 2026', modified: '2026-12-02', modifiedLabel: '2. Dezember 2026',
    image: '/assets/blog/wiener-feuerwehrfest-2026.png', imageWidth: 1672, imageHeight: 941,
    imageAlt: 'Markenfreies Symbolbild für einen kostenlosen Museumsbesuch in Wien',
    sections: [
      ['ausstellung', 'Was ist kostenlos?', `<p>Die Ausstellung <strong>„Wien. Meine Geschichte“</strong> erzählt Wiens Geschichte von der Frühzeit bis zur Gegenwart auf mehreren Ebenen. Die offizielle Wien-Info führt den Eintritt als <strong>frei</strong> an.</p><p>Der kostenlose Eintritt bezieht sich auf die genannte Dauerausstellung. Sonderausstellungen, Veranstaltungen oder Zusatzangebote können eigenen Bedingungen folgen.</p>`],
      ['besuch', 'Was du vor dem Besuch prüfen solltest', `<p>Kontrolliere vor deiner Anreise den aktuellen Standort, die Öffnungszeiten und mögliche Hinweise des Wien Museums. Bei stark besuchten Zeiten können Einlassregeln oder Wartezeiten relevant sein.</p><div class="article-note"><strong>Eintritt frei heißt nicht automatisch alles gratis</strong>Shop, Gastronomie, Sonderveranstaltungen und kostenpflichtige Zusatzangebote sind vom freien Ausstellungseintritt getrennt.</div>`],
      ['planung', 'Kostenlosen Museumsbesuch planen', `<ol><li>Offizielle Ausstellungsseite öffnen.</li><li>Öffnungszeiten und Adresse prüfen.</li><li>Für die Anreise genug Zeit einplanen.</li><li>Bei Sonderausstellungen die Preisangaben separat lesen.</li><li>Aktuelle Hinweise am Besuchstag kontrollieren.</li></ol><p>Mehr kostenlose Freizeitangebote findest du im <a href="kostenlose-freizeitangebote-wien.html">FreeFinder-Guide für Wien</a>.</p>`],
      ['quelle', 'Offizielle Wien-Info', `<p>Die Angaben stammen aus der <a href="https://www.wien.info/de/aktuell/veranstaltungen/wien-meine-geschichte-934658" rel="noopener">offiziellen Veranstaltungskarte von Wien Info</a>, die die Ausstellung und den freien Eintritt beschreibt.</p>`],
    ],
    faqs: [
      ['Ist Wien. Meine Geschichte gratis?', 'Ja. Die offizielle Wien-Info führt den Eintritt zur genannten Ausstellung als frei an.'],
      ['Ist auch jede Sonderausstellung kostenlos?', 'Nicht automatisch. Sonderausstellungen und Zusatzangebote können eigene Preise und Bedingungen haben.'],
      ['Soll ich Öffnungszeiten vorher prüfen?', 'Ja. Öffnungszeiten und Einlasshinweise können sich ändern; die offizielle Seite ist dafür maßgeblich.'],
    ],
    related: [['Gratis-Museen am ersten Sonntag', 'gratis-museen-wien-erster-sonntag.html'], ['Kostenlose Freizeitangebote in Wien', 'kostenlose-freizeitangebote-wien.html'], ['Produktproben in Wien', 'produktproben-wien.html'], ['Aktuelle Wien-Deals', '/angebote-wien-heute.html']],
  },
  {
    slug: 'filmsommer-moebelmuseum-wien-gratis',
    title: 'Filmsommer im Möbelmuseum Wien: Eintritt frei',
    meta: 'Filmsommer im Möbelmuseum Wien 2026: Archiv der kostenlosen Filmabende vom 24. Juli bis 5. September. Die Veranstaltungsreihe ist beendet.',
    eyebrow: 'Gratis Filmabend Wien',
    headline: 'Kostenlose Filmabende im Möbelmuseum Wien.',
    intro: 'Der Filmsommer im Möbelmuseum Wien war vom 24. Juli bis 5. September 2026 im Innenhof angekündigt. Das offizielle Museumsprogramm nennt freien Eintritt; die Veranstaltungsreihe ist beendet.',
    published: '2026-09-13', publishedLabel: '13. September 2026', modified: '2026-10-05', modifiedLabel: '5. Oktober 2026',
    expires: '2026-09-05T23:59:59+02:00',
    image: '/assets/blog/wiener-feuerwehrfest-2026.png', imageWidth: 1672, imageHeight: 941,
    imageAlt: 'Markenfreies Symbolbild für einen kostenlosen Filmabend in Wien',
    sections: [
      ['angebot', 'Was bot der Filmsommer?', `<p>Der Filmsommer im Möbelmuseum Wien war laut <a href="https://www.moebelmuseumwien.at/unser-programm/alle-termine/detail/filmsommer-im-moebelmuseum-wien" rel="noopener">offiziellem Museumsprogramm</a> eine Reihe von Filmabenden im Innenhof des Museums vom <strong>24. Juli bis 5. September 2026</strong>.</p><p>Der Besuch war laut Veranstaltungsbeschreibung kostenlos. Getränke, Snacks und andere Gastronomieangebote waren davon getrennt und nicht automatisch gratis.</p>`],
      ['termine', 'Historische Termine und Ort', `<p>Das Museumsprogramm nennt acht geplante Filmabende zwischen <strong>24. Juli und 5. September 2026</strong>, jeweils Freitag oder Samstag um <strong>20:00 Uhr</strong>. Die Termine am 25. Juli und 21. August sind dort als abgesagt gekennzeichnet.</p><p>Die letzten angekündigten Abende waren der 4. und 5. September 2026. Der Veranstaltungsort war das Möbelmuseum Wien. Diese Termine sind bereits vorbei; die Seite dokumentiert das historische Angebot.</p>`],
      ['planung', 'Aktuelle Filmabende finden', `<p>Die Filmabende dieser Reihe sind beendet. Prüfe für einen neuen Besuch das aktuelle Programm des Möbelmuseums und bestätige Termin, Eintritt und Einlassbedingungen beim Veranstalter.</p><p>Weitere kostenlose Kultur- und Freizeitangebote findest du unter <a href="/angebote-wien-heute.html">Aktuelle Wien-Deals</a>.</p>`],
      ['quelle', 'Offizielle Veranstaltungsquelle', `<p>Quelle ist das <a href="https://www.moebelmuseumwien.at/unser-programm/alle-termine/detail/filmsommer-im-moebelmuseum-wien" rel="noopener">offizielle Filmsommer-Programm des Möbelmuseums Wien</a>. Es bestätigt die Termine vom 24. Juli bis 5. September 2026 und den freien Eintritt.</p>`],
    ],
    faqs: [
      ['War der Filmsommer im Möbelmuseum gratis?', 'Ja. Das offizielle Museumsprogramm nennt freien Eintritt für die Reihe von 2026. Gastronomie und Zusatzangebote waren davon getrennt.'],
      ['Wann waren die Filmabende angekündigt?', 'Vom 24. Juli bis 5. September 2026 waren acht Abende jeweils Freitag oder Samstag um 20:00 Uhr geplant. Der 25. Juli und 21. August sind im Museumsprogramm als abgesagt gekennzeichnet.'],
      ['Kann ich diese Termine noch besuchen?', 'Nein. Die Veranstaltungsreihe von 2026 ist beendet. Prüfe neue Termine und Einlassbedingungen im aktuellen Museumsprogramm.'],
    ],
    related: [['Kostenlose Freizeitangebote in Wien', 'kostenlose-freizeitangebote-wien.html'], ['Kostenlose Angebote in Wien', 'kostenlose-angebote-wien.html'], ['Aktuelle Wien-Deals', '/angebote-wien-heute.html']],
  },
]];

// A retired offer must never come back through a historical backfill or a
// full rebuild. Retained URLs render from the new visitor guides exclusively.
const guides = [
  ...historicalGuides.filter(guide => !Object.hasOwn(archiveReview, guide.slug)),
  ...revisedGuides.map(visitorGuide),
  ...Object.values(weeklyState.articles).map(visitorGuide),
];

function visitorGuide(data) {
  const { slug, title, description, intro, category, sections, sources, modified = reviewDay, cover } = data;
  const { published, topic, related } = archiveReview[slug] || data;
  if (cover && (archiveReview[slug] || historicalGuides.some(guide => guide.slug === slug))) throw Error('Duplicate guide ' + slug);
  const visual = blogVisual(cover || slug) ?? (slug === 'wiener-feuerwehrfest-2026' && {
    src: '/assets/blog/wiener-feuerwehrfest-2026.png', width: 1672, height: 941,
    alt: 'Symbolbild eines roten historischen Löschfahrzeugs in einem Wiener Innenhof',
  });
  if (!visual) throw new Error('Missing cover for ' + slug);
  const links = sources.map(([label, url]) =>
    `<li><a href="${escapeHtml(url)}" rel="noopener" data-track="deal_outbound">${escapeHtml(label)}</a></li>`).join('');
  const modifiedLabel = new Intl.DateTimeFormat('de-AT', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(modified));
  return {
    slug, title, headline: title, intro, meta: description, eyebrow: category, topic,
    published, modified, modifiedLabel, reviewedAt: modified, cover,
    visitorGuide: true, refreshCard: true, cardLinkLabel: 'Ratgeber lesen',
    image: visual.src, imageWidth: visual.width, imageHeight: visual.height, imageAlt: visual.alt,
    sections: [
      ...sections.map(({ heading, body, validThrough }, i) => [
        `tipp-${i + 1}`, heading,
        `<p${validThrough ? ` data-valid-through="${escapeHtml(validThrough)}"` : ''}>${escapeHtml(body)}</p>`,
      ]),
      ['quelle', 'Quellen und Stand', `<p>Stand vom <time datetime="${modified}">${modifiedLabel}</time></p><ul>${links}</ul>`],
    ],
    dealPage: sections.some(section => section.validThrough),
    faqs: [],
    related: [[related[0], related[1] + '.html'], ['Aktuelle Angebote in Wien', '/angebote-wien-heute.html']],
  };
}

function escapeHtml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function renderDealSummary(summary) {
  const dateLabel = new Intl.DateTimeFormat('de-AT', { dateStyle: 'long', timeZone: 'UTC' })
    .format(new Date(summary.checkedOn));
  const branches = summary.branches.map(([name, address]) => {
    const maps = new URL('https://www.google.com/maps/search/');
    maps.searchParams.set('api', '1');
    maps.searchParams.set('query', `${name}, ${address}`);
    return `<li>${escapeHtml(name)}, ${escapeHtml(address)}<br><a href="${escapeHtml(maps.href)}" rel="noopener" aria-label="Bewertungen auf Google Maps ansehen: ${escapeHtml(name)}">Bewertungen auf Google Maps ansehen</a></li>`;
  }).join('');
  return `<section class="article-note deal-facts" aria-labelledby="deal-facts-title">
    <h2 id="deal-facts-title">Deal auf einen Blick</h2>
    <dl>
      <dt>Preis</dt><dd>${escapeHtml(summary.price)}</dd>
      <dt>${summary.branches.length > 1 ? 'Filialen' : 'Standort'}</dt><dd><ul>${branches}</ul></dd>
      <dt>Bedingungen</dt><dd>${escapeHtml(summary.conditions)}</dd>
      <dt>Quelle geprüft</dt><dd><time datetime="${escapeHtml(summary.checkedOn)}">${escapeHtml(dateLabel)}</time> · <a href="${escapeHtml(summary.sourceUrl)}" rel="noopener">Originalangebot</a></dd>
    </dl>
  </section>`;
}

function renderGuide(guide, renderNow = now) {
  const canonical = `https://freefinder.at/blog/${guide.slug}.html`;
  const published = guide.published || PUBLISHED;
  const publishedLabel = guide.publishedLabel || PUBLISHED_LABEL;
  const expired = Boolean(guide.expires && Date.parse(guide.expires) < renderNow);
  const isDealPage = Boolean(guide.expires || guide.dealPage);
  const archiveMessage = guide.archiveSummary
    ? '<a href="/angebote-wien-heute.html">Zu den aktuellen Angeboten in Wien</a>'
    : 'Der angekündigte Aktionszeitraum ist vorbei. Dieser Artikel bleibt als Archiv online. Aktuelle Treffer findest du unter <a href="/angebote-wien-heute.html">Angebote in Wien heute</a>.';
  const statusBanner = isDealPage ? `<div class="deal-status-banner" data-deal-status-banner${expired ? '' : ' hidden'}><strong>Aktion beendet.</strong>${archiveMessage}</div>` : '';
  const wordCount = guide.sections.map((section) => section[2].replace(/<[^>]+>/g, ' ').split(/\s+/).length).reduce((a, b) => a + b, 0);
  const shortForm = guide.visitorGuide || editorialGuides.includes(guide) || guide.archiveSummary || guide.eyebrow?.startsWith('Grätzl-Guide');
  const readingMinutes = shortForm ? Math.max(1, Math.ceil(wordCount / 170)) : Math.max(5, Math.round(wordCount / 170));
  const structuredData = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Article', headline: guide.title, description: guide.meta, datePublished: published, dateModified: guide.modified || published,
        inLanguage: 'de-AT', mainEntityOfPage: canonical, image: `https://freefinder.at${guide.image}`,
        author: { '@type': 'Organization', name: 'FreeFinder Redaktion', url: 'https://freefinder.at/about.html' },
        publisher: { '@type': 'Organization', name: 'FreeFinder', logo: { '@type': 'ImageObject', url: 'https://freefinder.at/icon-512.svg' } },
      },
      {
        '@type': 'BreadcrumbList', itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'FreeFinder', item: 'https://freefinder.at/' },
          { '@type': 'ListItem', position: 2, name: 'Blog', item: 'https://freefinder.at/blog/' },
          { '@type': 'ListItem', position: 3, name: guide.title, item: canonical },
        ],
      },
      {
        '@type': 'FAQPage', mainEntity: guide.faqs.map(([question, answer]) => ({
          '@type': 'Question', name: question, acceptedAnswer: { '@type': 'Answer', text: answer },
        })),
      },
    ],
  };
  const sections = guide.sections.map(([id, title, body]) => {
    const deal = guide.appDeals?.[id];
    const appLink = deal
      ? `<p data-app-deal-link data-deal-expires="${escapeHtml(deal.expires)}"${Date.parse(deal.expires) < renderNow ? ' hidden' : ''}><a href="freefinder://deal?deal=${encodeURIComponent(deal.id)}" data-track="deal_outbound" data-deal-brand="${escapeHtml(deal.brand)}">${escapeHtml(deal.label)} in der installierten App öffnen</a></p>`
      : '';
    return `<h2 id="${id}">${guide.visitorGuide ? escapeHtml(title) : title}</h2>${body}${appLink}`;
  }).join('\n        ');
  const aside = guide.sections.map(([id, title]) => `<a href="#${id}">${escapeHtml(title)}</a>`).join('');
  const related = guide.related.map(([label, href]) => `<a href="${href}">${escapeHtml(label)}</a>`).join(' · ');
  const faqs = guide.faqs.map(([question, answer]) => `<h3>${escapeHtml(question)}</h3><p>${escapeHtml(answer)}</p>`).join('\n        ');
  const quickDealBlock = guide.visitorGuide ? '' : guide.dealSummary ? renderDealSummary(guide.dealSummary) : quickDeal(guide);
  return `<!DOCTYPE html>
<html lang="de-AT">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(guide.title)} | FreeFinder</title>
  <meta name="description" content="${escapeHtml(guide.meta)}">
  <meta name="robots" content="index,follow,max-image-preview:large,max-snippet:-1">
  <link rel="canonical" href="${canonical}">
  <meta property="og:title" content="${escapeHtml(guide.title)}">
  <meta property="og:description" content="${escapeHtml(guide.meta)}">
  <meta property="og:image" content="https://freefinder.at${guide.image}">
${guide.visitorGuide ? `  <meta property="og:image:width" content="${guide.imageWidth}">
  <meta property="og:image:height" content="${guide.imageHeight}">
  <meta property="og:image:alt" content="${escapeHtml(guide.imageAlt)}">
` : ''}  <meta property="og:url" content="${canonical}">
  <meta property="og:type" content="article">
  <meta name="twitter:card" content="summary_large_image">
  <link rel="icon" href="/icon-192.svg" type="image/svg+xml">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link rel="preload" href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:wght@600;700;800&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap" as="style">
  <link href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:wght@600;700;800&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap" rel="stylesheet" media="print" onload="this.media='all'">
  <noscript><link href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:wght@600;700;800&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap" rel="stylesheet"></noscript>
  <link rel="stylesheet" href="/consent.css?v=5">
  <link rel="stylesheet" href="blog.css">
  <script defer src="/analytics-config.js"></script>
  <script defer src="/consent.js?v=7"></script>
${isDealPage ? `  <script defer src="deal-status.js${guide.appDeals ? '?v=2' : sections.includes('data-valid-through=') ? '?v=20261216' : ''}"></script>\n` : ''}${guide.birthdayPlanner ? '  <script type="module" src="birthday-planner.js?v=20261216"></script>\n' : ''}  <script type="application/ld+json">${JSON.stringify(structuredData)}</script>
</head>
<body${expired ? ' class="deal-is-expired"' : ''}>
  <!-- Generated by scripts/generate-topic-guides.mjs. -->
  <header class="site-header"><nav class="nav" aria-label="Hauptnavigation"><a class="brand" href="/"><img class="brand-mark" src="/icon-192.svg" alt="" width="38" height="38">FreeFinder</a><div class="nav-links"><a href="/angebote-wien-heute.html">Aktuelle Deals</a><a href="/blog/">Blog</a><a class="nav-download" href="/#download">App laden</a></div></nav></header>
  <main${isDealPage ? ` data-deal-page data-deal-expires="${escapeHtml(guide.expires || '')}"` : ''}${guide.archiveSummary ? ` data-archive-summary="${escapeHtml(guide.archiveSummary)}"` : ''}>
    <header class="article-hero"><div class="hero-inner"><p class="eyebrow">${expired ? 'Aktion beendet' : escapeHtml(guide.eyebrow)}</p><h1>${escapeHtml(guide.headline)}</h1><p class="hero-copy">${escapeHtml(guide.intro)}</p><div class="article-meta"><span>Aktualisiert am ${guide.modifiedLabel || publishedLabel}</span><span>${guide.jump ? `<a href="#${escapeHtml(guide.jump[0])}">${escapeHtml(guide.jump[1])}</a>` : `${readingMinutes} ${readingMinutes === 1 ? 'Minute' : 'Minuten'} Lesezeit`}</span></div><div class="article-byline"><span>Von <a href="/about.html">FreeFinder Redaktion</a></span><span>Verantwortlich: <a href="/impressum.html">Lili Dóra Ataalla</a></span></div>${statusBanner}</div></header>
    <div class="article-layout">
      <article class="article-body"${guide.reviewedAt ? ` data-guide-reviewed="${escapeHtml(guide.reviewedAt)}"` : ''}>
${guide.birthdayPlanner ? birthdayFinder : ''}${quickDealBlock ? `        ${quickDealBlock}\n` : ''}        <picture>${guide.imageAvif ? `<source type="image/avif" srcset="${guide.imageAvif}" sizes="(max-width: 860px) 100vw, 710px">` : ''}<img class="article-image" src="${guide.image}" alt="${escapeHtml(guide.imageAlt)}" width="${guide.imageWidth}" height="${guide.imageHeight}"${guide.imagePosition ? ` style="object-position:${escapeHtml(guide.imagePosition)}"` : ''} loading="eager" decoding="async"></picture>
        ${sections}
${faqs ? `        <h2 id="faq">Häufige Fragen</h2>
        ${faqs}
` : ''}        <h2 id="weiterlesen">Passende FreeFinder-Seiten</h2>
        <p class="related-links">${related}</p>
      </article>
      <aside class="article-aside" aria-label="Inhalt"><h2>In diesem Guide</h2>${aside}${faqs ? '<a href="#faq">Häufige Fragen</a>' : ''}<a href="#weiterlesen">Weiterlesen</a></aside>
    </div>
  </main>
  <section class="download-band" aria-labelledby="downloadTitle"><div class="download-inner"><div><h2 id="downloadTitle">Aktuelle Wien-Deals öffnen.</h2><p>FreeFinder kostenlos für iPhone und Android laden.</p></div><div class="store-links"><a href="https://apps.apple.com/app/id6758958213">App Store</a><a href="https://play.google.com/store/apps/details?id=com.stefanataalla.freefinderwien">Google Play</a></div></div></section>
  <footer class="site-footer"><div class="footer-inner"><strong>FreeFinder Wien</strong><div class="footer-links"><a href="/angebote-wien-heute.html">Aktuelle Deals</a><a href="/about.html">Über uns</a><a href="/blog/">Blog</a><a href="/presse.html">Presse</a><a href="/privacy.html">Datenschutz</a><a href="/support.html">Support</a></div></div></footer>
</body>
</html>
`;
}

const verifyOnly = process.argv[2] === '--compare-weekly';
const selectedSlugs = process.argv.slice(verifyOnly ? 3 : 2);
if (verifyOnly && !selectedSlugs.length) throw Error('Missing guide for comparison');
const unknownSlugs = selectedSlugs.filter(slug => !guides.some(guide => guide.slug === slug));
if (unknownSlugs.length) throw new Error(`Unknown guides: ${unknownSlugs.join(', ')}`);
const selectedGuides = guides.filter(g => selectedSlugs.length === 0 || selectedSlugs.includes(g.slug));
const publicationsFile = path.join(ROOT, 'reviews/server-blog-publications.json');
const publications = fs.existsSync(publicationsFile) ? JSON.parse(fs.readFileSync(publicationsFile, 'utf8')).entries : {};
// Check the actual published files before reconstructing generator templates.
// Otherwise a manual correction could disappear before replay sees it.
for (const guide of selectedGuides) {
  const publication = publications[guide.slug];
  if (publication?.kind !== 'revision') continue;
  applyBlogPublication(fs.readFileSync(path.join(BLOG_DIR, `${guide.slug}.html`), 'utf8'), publication, guide.slug);
  applyBlogIndexPublication(fs.readFileSync(path.join(BLOG_DIR, 'index.html'), 'utf8'), publication, guide.slug);
}
// Validate all persistent additions before writing; changed base copy needs review.
const renderedGuides = selectedGuides.map(guide => {
  const publication = publications[guide.slug], file = `blog/${guide.slug}.html`;
  // Review identity is stable; known expiry only changes the existing archive UI.
  const renderNow = publication?.kind === 'revision' ? Date.parse(`${publication.day}T12:00:00Z`) : now;
  let rendered = renderGuide(guide, renderNow);
  if (guide.visitorGuide && guide.cover) rendered = polishBlogVisuals(rendered, `blog/${guide.cover}.html`);
  let html = applyBlogPublication(polishHtml(rendered, file, renderNow), publication, guide.slug);
  if (publication?.kind === 'revision' && guide.expires && Date.parse(guide.expires) < now) html = polishHtml(html, file, now);
  return { guide, html };
});
if (verifyOnly) {
  const index = load(fs.readFileSync(path.join(BLOG_DIR, 'index.html'), 'utf8'));
  const directory = load(fs.readFileSync(path.join(ROOT, 'docs/sitemap.xml'), 'utf8'), { xml: true });
  for (const { guide, html } of renderedGuides) {
    const file = `${guide.slug}.html`;
    const card = index(`a[href="${file}"]`).closest('article');
    const entry = directory('url').filter((_, el) => directory(el).find('loc').text() === `https://freefinder.at/blog/${file}`);
    if (fs.readFileSync(path.join(BLOG_DIR, file), 'utf8') !== html || card.length !== 1
        || card.find('h2').text() !== guide.title || card.find('p').text() !== guide.meta
        || card.attr('data-topic') !== guide.topic || card.find('img').attr('src') !== guide.image
        || entry.length !== 1 || entry.find('lastmod').text() !== guide.modified) throw Error('Concurrent editorial change: ' + guide.slug);
  }
  process.exit(0);
}
for (const { guide, html } of renderedGuides) fs.writeFileSync(path.join(BLOG_DIR, `${guide.slug}.html`), html);

const sitemapPath = path.join(ROOT, 'docs', 'sitemap.xml');
let sitemap = fs.readFileSync(sitemapPath, 'utf8');
for (const guide of selectedGuides.filter((guide) => guide.modified)) {
  const url = `https://freefinder.at/blog/${guide.slug}.html`;
  const entryPattern = new RegExp(`(<loc>${url}</loc>\\s*<lastmod>)([^<]+)(</lastmod>)`);
  if (entryPattern.test(sitemap)) {
    sitemap = sitemap.replace(entryPattern, (_, start, existing, end) => `${start}${sitemapModifiedDay(existing, guide.modified)}${end}`);
  } else if (guide.visitorGuide || editorialGuides.includes(guide)) {
    const xml = load(sitemap, { xml: true });
    if (xml('loc').toArray().some(node => xml(node).text() === url)) throw new Error(`Unexpected sitemap format: ${url}`);
    if (xml('urlset').length !== 1) throw new Error('Invalid sitemap root');
    sitemap = sitemap.replace('</urlset>', `  <url><loc>${url}</loc><lastmod>${guide.modified}</lastmod></url>\n</urlset>`);
  } else {
    throw new Error(`Sitemap entry missing for ${guide.slug}`);
  }
}
for (const guide of selectedGuides) {
  const publication = publications[guide.slug];
  if (publication) {
    const xml = load(sitemap, { xml: true });
    const existing = xml('url').filter((_, node) => xml(node).find('loc').text() === `https://freefinder.at/blog/${guide.slug}.html`).find('lastmod').text();
    sitemap = updateBlogSitemap(sitemap, guide.slug, sitemapModifiedDay(existing, publication.day));
  }
}
fs.writeFileSync(sitemapPath, sitemap);

const selectedBackfill = selectedGuides.filter(guide => editorialGuides.includes(guide) || guide.refreshCard || guide.archiveSummary);
if (selectedBackfill.length) {
  const indexPath = path.join(BLOG_DIR, 'index.html');
  let index = fs.readFileSync(indexPath, 'utf8');
  const pending = new Map(selectedBackfill.map(guide => [`${guide.slug}.html`, guide]));
  const image = guide => guide.visitorGuide && guide.cover ? visualPicture(blogVisual(guide.cover)) : `<img src="${guide.image}" alt="${escapeHtml(guide.imageAlt)}" width="1200" height="630" loading="lazy" decoding="async">`;
  const card = guide => `<article class="post-card" data-deal-expires="${escapeHtml(guide.expires || '')}" data-topic="${guide.topic}" data-archive="false">${image(guide)}<div class="post-card-body"><span class="topic-label">${escapeHtml(guide.eyebrow)}</span><h2><a href="${guide.slug}.html">${escapeHtml(guide.title)}</a></h2><p>${escapeHtml(guide.meta)}</p><a href="${guide.slug}.html">${escapeHtml(guide.cardLinkLabel || 'Angebot und Bedingungen lesen')}</a></div></article>`;
  index = index.replace(/<article\b[^>]*class="[^"]*\bpost-card\b[^"]*"[\s\S]*?<\/article>/g, original => {
    const $ = load(original);
    const href = $('h2 a').attr('href') || $('a').first().attr('href');
    const guide = pending.get(href);
    if (!guide) return original;
    pending.delete(href);
    if (guide.archiveSummary && Date.parse(guide.expires) < now) {
      // Keep the existing photo, topic and title of older cards.
      $('article p').first().text(guide.archiveSummary);
      $('article a').last().text('Im Archiv lesen');
      return $('article').toString();
    }
    return card(guide);
  });
  if (!index.includes('<div class="post-grid">')) throw new Error('Blog index grid missing');
  if (pending.size) index = index.replace('<div class="post-grid">', `<div class="post-grid">\n        ${[...pending.values()].map(card).join('\n        ')}`);
  // A targeted article edit must not change unrelated expiry flags on the listing.
  index = polishHtml(index, 'blog/index.html', selectedBackfill.every(guide => guide.visitorGuide) ? 0 : now);
  for (const guide of selectedBackfill) index = applyBlogIndexPublication(index, publications[guide.slug], guide.slug);
  fs.writeFileSync(indexPath, index);
}
console.log(`Generated ${selectedGuides.length} selected SEO guides in docs/blog`);
