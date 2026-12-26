export const districtReviewDay = '2026-12-03';
const museum = 'https://www.bezirksmuseum.at/besuchen/oeffnungszeiten-und-kontakt/';
const zoocard = 'https://www.zoovienna.at/besuch-und-tickets/zoocard/';
const instagram = id => `https://www.instagram.com/p/${id}/`;
const districtMuseum = (key, name, address, description) => [
  `Bezirksmuseum ${name}`, address, description, `https://www.bezirksmuseum.at/museum/${key}/`,
  [museum, 'Schließtage und Zugänge'],
];

export const newDistrictGuides = [
  {
    code: 1010, name: 'Innere Stadt', key: 'innere-stadt', photo: 'indian-meal', short: 'Gutscheine und Stadtpark',
    modified: '2026-12-27', modifiedLabel: '27. Dezember 2026', freeReviewedOn: '2026-12-27',
    focus: 'Neuer Markt, Stadtpark und Ganesha',
    intro: 'Am Neuen Markt gibt es bei ausgewählten Süßigkeiten ein viertes Stück dazu. Für eine Pause am Stadtpark brauchst du keinen Einkauf.',
    headings: ['Mitbringsel am Neuen Markt und Essen bei Ganesha', 'Vom Parkring zum Teich oder ins Museum', 'Wann spart ihr bei Ganesha wirklich?'],
    deals: [
      ['Vienna Sweets & Gifts: 3+1 auf ausgewählte Produkte', 'Neuer Markt 8a', 'Beim Kauf von drei teilnehmenden Produkten gibt es eines dazu. Die Aktion gilt nur für die ausgewiesene Auswahl und solange der Vorrat reicht. Die Angebotsseite nennt kein fixes Enddatum.', 'https://viennasweets.com/de/offers'],
      ['Ganesha: 10 € Rabatt ab 50 €', 'Eschenbachgasse 4', 'Bis 31. Dezember 2026 bei Konsumation im Restaurant. Ein Gutschein pro Person und Bestellung. Die Seite erwähnt in der Anleitung auch Lieferung, nennt in den Bedingungen aber ausdrücklich den Restaurantbesuch. Einlösung deshalb vor der Bestellung abklären.', 'https://www.gutschein.at/ganesha-restaurant/10-euro-gutschein'],
    ],
    free: [
      ['Stadtpark', 'Parkring', 'Zum goldenen Johann-Strauss-Denkmal und an den Teich kommst du ohne Eintritt. Für einen Spaziergang mit Hund führt die Route stattdessen an die Wienflusspromenade. Dort ist eine eigene Hundezone eingerichtet, im Stadtpark selbst sind Hunde verboten. Den Übersichtsplan kannst du auf der Stadtseite herunterladen.', 'https://www.wien.gv.at/freizeit/stadtpark'],
      districtMuseum('innere-stadt', 'Innere Stadt', 'Wipplingerstraße 8', 'Geh im Alten Rathaus in den linken Innenhof. Im ersten Schauraum findest du ein Stück der alten Pummerin aus dem Stephansdom, im zweiten den Reisepass von Kaiser Franz Joseph für Venedig. Eintritt frei, Montag 16–18 Uhr und Donnerstag 16–19 Uhr. In Sommer- und Weihnachtsferien sowie an Feiertagen geschlossen.'),
    ],
    route: 'Bei einer Rechnung von 50 € zahlt ihr mit dem Gutschein 40 €. Kostet eure Auswahl nur 38 €, wäre es günstiger, sie ohne Gutschein zu bestellen, als noch für 12 € dazuzunehmen.',
    faq: ['Kann ich bei Vienna Sweets vier beliebige Produkte wählen?', 'Nur die gekennzeichnete Auswahl nimmt teil. Kläre vor dem Bezahlen, welche vier Stücke du kombinieren kannst.'],
  },
  {
    code: 1030, name: 'Landstraße', key: 'landstrasse', photo: 'double-smashburger', short: 'Burger und Schweizergarten',
    modified: '2026-12-27', modifiedLabel: '27. Dezember 2026', freeReviewedOn: '2026-12-27',
    reviewedOn: '2026-12-10',
    focus: 'Vom Rochusmarkt zum Belvedere 21',
    intro: 'Am Rochusmarkt gibt es einen Burger unter 10 €. An der Arsenalstraße hast du die Wahl zwischen zeitgenössischer Kunst und dem Schweizergarten.',
    headings: ['Smashburger bei ABBY und Eintritt ins Belvedere 21', 'Schweizergarten oder Bezirksgeschichte', 'Was kostet der Nachmittag für zwei Generationen?'],
    deals: [
      ['ABBY: Doppel-Smashburger um 9,90 €', 'Landstraßer Hauptstraße 50', 'Der Betreiber nennt den 31. Dezember 2026 als Ende. Bestätigt ist der Burger mit zwei Fleischportionen; Pommes und Getränk sind nicht als Teil des Angebots ausgewiesen.', instagram('DfS8EP4oW02'), ['/blog/abby-smashburger-990-wien-rochusmarkt.html', 'ABBY-Guide']],
      ['Belvedere 21: 8 € statt 12 € für Berechtigte', 'Arsenalstraße 1', 'Beim Quellencheck nennt das Museum 8 € für Studierende unter 26 und Senior:innen ab 65 statt 12 € regulär. Unter 19 Jahren ist der Museumseintritt frei. Nachweis mitnehmen und den tagesaktuellen Preis prüfen. Das gilt für Belvedere 21, nicht für das Obere Belvedere.', 'https://www.belvedere.at/besuch/belvedere-21'],
    ],
    free: [
      ['Schweizergarten', 'Bei der Arsenalstraße', 'Für eine kostenlose Runde mit Kindern bieten sich die Teiche und der Spielplatz mit Trampolin an. Haltet Ausschau nach der silbernen Säule von Heinrich Deutsch, die an die Gründung der Zweiten Republik erinnert. Der benachbarte Skulpturengarten des Belvedere 21 hat bis 15. April 2027 Winterpause.', 'https://www.wien.gv.at/freizeit/schweizergarten', ['https://www.belvedere.at/das-belvedere/gaerten/skulpturengarten', 'Wintersperre beim Belvedere']],
      districtMuseum('landstrasse', 'Landstraße', 'Sechskrügelgasse 11', 'Steig bei der U3-Station Rochusgasse aus. Im Museum kannst du alte Ansichten des Bezirks in der Foto- und Postkartensammlung nachschlagen. Ein eigener Raum erinnert an die Verfolgung der jüdischen Bevölkerung. Eintritt frei am Mittwoch von 16 bis 18 Uhr und Sonntag von 10 bis 12 Uhr, außer in den Schulferien und an Feiertagen. Am Eingang gibt es eine kleine Stufe.'),
    ],
    route: 'Geht eine 17-Jährige mit einem 65-Jährigen ins Belvedere 21, zahlt sie nichts und er mit Nachweis 8 €. Wer nur ins Grüne möchte, kann direkt in den Schweizergarten gehen.',
    faq: ['Ist der Skulpturengarten des Belvedere 21 im Winter offen?', 'Nein. Das Belvedere nennt eine Wintersperre bis 15. April 2027. Der benachbarte öffentliche Schweizergarten ist ein eigenes Ziel ohne Museumsticket.'],
  },
  {
    code: 1040, name: 'Wieden', key: 'wieden', photo: 'museum', short: 'Karlsplatz und Gratis-Museen',
    modified: '2026-12-27', modifiedLabel: '27. Dezember 2026', freeReviewedOn: '2026-12-27',
    focus: 'Stadtgeschichte am Karlsplatz ohne Eintritt',
    intro: 'Im Wien Museum ist die Dauerausstellung frei. Für den Blick von der Karlskirche und die Sonderausstellungen brauchst du eigene Tickets.',
    headings: ['Kombikarte und Aussichtsterrasse', 'Zwei Museen zwischen Karlsplatz und Klagbaumgasse', 'Zwei Museen an einem Sonntag'],
    deals: [
      ['Wien Museum: zwei Sonderausstellungen im Kombiticket um 18 €', 'Karlsplatz 8', 'Das Kombiticket gilt für die beiden vom Museum aktuell ausgewiesenen Sonderausstellungen. Vergleiche mit dem Einzelticket, wenn du nur eine sehen möchtest. Für die Dauerausstellung brauchst du kein Kombiticket.', 'https://www.wienmuseum.at/eintrittspreise'],
      ['Karlskirche: 6 € für Studierende', 'Karlsplatz, Kreuzherrengasse 1', 'Für den touristischen Besuch nennt der Betreiber 9,50 € regulär und 6 € für Studierende. Nimm einen gültigen Nachweis mit. Es geht um Besichtigung samt Aussichtsterrasse, nicht um eine Veranstaltung.', 'https://www.karlskirche.at/besucherinfos/'],
    ],
    free: [
      ['Wien Museum: Dauerausstellung', 'Karlsplatz 8', 'Für „Wien. Meine Geschichte“ brauchst du kein Ticket. Für einen Besuch nach der Arbeit eignet sich der Donnerstag mit regulär verlängerten Öffnungszeiten bis 21 Uhr. Am 31. Dezember 2026 ist nur von 10 bis 14 Uhr geöffnet, am 1. Jänner bleibt das Haus zu. Am ersten Sonntag eines Monats sind auch die Sonderausstellungen gratis. Bei Andrang kann es Wartezeiten geben.', 'https://www.wienmuseum.at/besucherinformation'],
      ['Rauchfangkehrermuseum', 'Klagbaumgasse 4', 'Im ehemaligen Tröpferlbad zeigen alte Öfen, Werkzeuge und Glücksbringer, wie sich das Handwerk verändert hat. Der Eintritt ist frei. Am Dienstag und Sonntag ist regulär von 10 bis 12 Uhr geöffnet, letzter Einlass bereits um 11:30 Uhr. In den Schulferien und an Feiertagen ist geschlossen. Der Eingang ist nicht barrierefrei.', 'https://www.bezirksmuseum.at/museum/rauchfangkehrer/', ['https://www.bezirksmuseum.at/besuchen/oeffnungszeiten-und-kontakt/', 'Ferienpausen und Anfahrt']],
    ],
    route: 'Am Sonntag außerhalb der Schulferien zuerst zur Haltestelle Johann-Strauß-Gasse und bis 11:30 Uhr ins Rauchfangkehrermuseum. Dann bleibt der Nachmittag für den Karlsplatz. Wer beide Sonderausstellungen im Wien Museum sehen will, kann sich am ersten Sonntag des Monats die 18 € für das Kombiticket sparen.',
    faq: ['Gilt das Kombiticket auch für die Karlskirche?', 'Nein. Die Kombination umfasst zwei Sonderausstellungen im Wien Museum. Für die Aussichtsterrasse der Karlskirche gilt ein eigener Tarif.'],
  },
  {
    code: 1050, name: 'Margareten', key: 'margareten', photo: 'kebab', short: 'Kebap, Pasta und Schnitzelbox',
    modified: '2026-12-27', modifiedLabel: '27. Dezember 2026', freeReviewedOn: '2026-12-27',
    reviewedOn: '2026-12-16',
    focus: 'Kebap, Pasta und Schnitzelbox',
    intro: 'Günstig essen in Margareten: Kebap, Pasta und Munchos-Schnitzelbox. Mit Adressen, getrennten Lokal- und Lieferpreisen sowie Gratis-Zielen in 1050 Wien.',
    headings: ['Zwei Mittagessen zwischen Hausnummer 116 und 144', 'Bruno-Kreisky-Park und Bezirksmuseum', 'Die Rechnung für das Menü M7'],
    deals: [
      ['Nur Kebap: Menü mit Getränk', 'Wiedner Hauptstraße 144', 'Im Onlineshop kostet das Menü M7 mit Hühner-Kebap und Getränk nach Wahl 4,68 € statt 5,50 €. Schau vor dem Bestellen auf mögliche Lieferkosten. Der Onlinepreis ist keine Zusage für die Bestellung an der Theke.', 'https://nur-kebap05.at/', ['/blog/guenstig-doener-wien.html', 'Dönerpreise in Wien vergleichen']],
      ['Bäckerei Martini: Spaghetti Bolognese', 'Wiedner Hauptstraße 116', 'Auf der Speisekarte stehen Spaghetti Bolognese um 9,90 €. Das ist ein regulärer Kartenpreis, kein Gutschein. Frag vor Ort, ob die Küche die Pasta noch anbietet.', 'https://martinibackerei.online/', ['/blog/guenstig-essen-wien.html', 'Mehr Gerichte unter 10 €']],
    ],
    extraSections: [
      ['munchos-schnitzelbox', 'Munchos in 1050: Schnitzelbox um 7,50 € angekündigt', `<p><strong>Neu geprüft am <time datetime="2026-12-26">26. Dezember 2026</time>:</strong> Munchos bewirbt im <a href="https://www.instagram.com/p/Dg44d9KCaLn/" rel="noopener" data-track="deal_outbound">eigenen Instagram-Beitrag vom 13. Dezember</a> eine <strong>Schnitzelbox um 7,50 Euro</strong>. Du wählst Classic oder Peri Peri und als Beilage Reis oder Pommes. Damit gibt es vier mögliche Zusammenstellungen; zwei Beilagen zusammen sind nicht zugesagt. Ein Getränk ist in dieser Ankündigung nicht als Bestandteil genannt.</p><p>Die Adresse ist <strong>Reinprechtsdorfer Straße 74, 1050 Wien</strong>. Der Beitrag nennt regulär täglich 11 bis 22 Uhr. Für Feiertage und den Jahreswechsel ist damit keine gesonderte Öffnung bestätigt. Der weiterhin erreichbare Beitrag nennt <strong>kein festes Enddatum</strong>; bestätige deshalb vor der Anfahrt, ob die Box noch für 7,50 Euro erhältlich ist. Die erneute Quellenprüfung verlängert die Aktion nicht automatisch.</p>`],
      ['munchos-bestellart', 'Lokal-Ankündigung und Wolt-Preis getrennt vergleichen', `<p>Die am 26. Dezember gelesene <a href="https://wolt.com/de-at/aut/vienna/restaurant/munchos-peri-peri-chicken" rel="noopener">Wolt-Karte von Munchos</a> führt die <strong>Schnitzel Box für 9,90 Euro</strong>. Die Schnitzel Bowl um 12,90 Euro enthält zusätzlich Salat und ist ein anderes Gericht. Auch der über <a href="https://www.munchos.at/" rel="noopener">munchos.at erreichbare Bestellshop</a> zeigt die Bowl, bestätigt aber nicht die 7,50-Euro-Box. Der Preis aus dem Instagram-Beitrag darf deshalb nicht als bestätigter Lieferpreis übernommen werden.</p><div class="table-scroll" role="region" aria-labelledby="munchos-bestellart" tabindex="0"><table style="table-layout:fixed"><thead><tr><th scope="col">Bestellung</th><th scope="col">Falls 7,50 € je Box bestätigt</th><th scope="col">Wolt-Kartenpreis</th></tr></thead><tbody><tr><th scope="row">Eine Box</th><td>7,50 €</td><td>9,90 €</td></tr><tr><th scope="row">Zwei Boxen</th><td>15,00 €</td><td>19,80 €</td></tr></tbody></table></div><p><small>Tabelle bei Bedarf seitlich verschieben. Rechenbeispiele ohne Getränke, Extras und mögliche Bestellgebühren.</small></p><p>Bei einem Budget von 10 Euro blieben nach einer bestätigten 7,50-Euro-Box 2,50 Euro übrig. Bei Wolt liegt bereits der angezeigte Speisenpreis nur 10 Cent darunter; zusätzliche Gebühren können das Budget überschreiten. Entscheidend ist der Gesamtbetrag deiner konkreten Bestellung. Die Differenz von 2,40 Euro pro Box ist <strong>kein belegter Rabatt auf eine identische Lieferbestellung</strong>: Bestellkanal, Leistungen und aktueller Lokalpreis müssen zusammenpassen.</p><ol><li>Unter <a href="tel:+436769008512">0676 900 85 12</a> nach der Schnitzelbox aus dem Dezember-Beitrag fragen und den aktuell geltenden Preis bestätigen lassen.</li><li>Classic oder Peri Peri sowie Reis oder Pommes auswählen. Gewünschte Extras und Getränke gesondert berechnen lassen.</li><li>Klären, ob der bestätigte Preis für deine Bestellart gilt, und erst dann Abhol- oder Besuchszeit vereinbaren. Im Lieferportal den endgültigen Gesamtpreis prüfen.</li></ol><p>Diese Ergänzung beruht auf dem frisch gelesenen Originalbeitrag, dem Händler-Bestellshop und der getrennten Wolt-Karte. Wir haben keine Bestellung oder Einlösung durchgeführt. Die älteren Kebap- und Pasta-Angaben oben behalten ihren eigenen Quellenstand. Das vorhandene Kebapfoto ist ein Symbolbild und zeigt keine Munchos-Schnitzelbox.</p>`],
    ],
    free: [
      districtMuseum('margareten', 'Margareten', 'Schönbrunner Straße 54', 'Im Amtshaus steckt noch der Tresorraum einer früheren Sparkasse. Die Stahltür stammt aus der Zeit um 1900. Auch Werkzeuge aus einer Fassbinderei sind zu sehen. Für den kostenlosen Besuch am Donnerstag von 16 bis 19 Uhr nimm bei der U4-Station Pilgramgasse den Ausgang Bezirksamt. In den Schulferien und an Feiertagen bleibt das Museum zu.'),
      ['Bruno-Kreisky-Park', 'Bei der U4-Station Margaretengürtel', 'Hast du nach dem Essen noch Zeit mit den Kindern, geh zur großen Wiese. Dort befindet sich eine anderthalb Meter tiefe Mulde zum Spielen. Wer einen Ball mitbringt, findet den Ballspielplatz in der Gürtelmittelzone. Der frühere Fußballkäfig im Park wurde entfernt.', 'https://www.wien.gv.at/freizeit/bruno-kreisky-park'],
    ],
    route: 'Der Unterschied zwischen 5,50 € und 4,68 € beträgt 82 Cent. Schon 1 € zusätzliche Bestellkosten macht daraus 5,68 €. Vom Lokal bei Nummer 144 bietet sich eine Pause Richtung Gürtel im Bruno-Kreisky-Park an.',
    faq: ['Bekomme ich das Kebap-Menü auch vor Ort für 4,68 €?', 'Der Preis steht im Onlineshop von Nur Kebap für das Menü M7. Bei einer Bestellung vor Ort frag zuerst nach dem aktuellen Menüpreis.'],
  },
  {
    code: 1060, name: 'Mariahilf', key: 'mariahilf', photo: 'pizza', short: '1+1-Pizza und Esterházypark',
    modified: '2026-12-27', modifiedLabel: '27. Dezember 2026', freeReviewedOn: '2026-12-27',
    focus: 'Donnerstag zu zweit in der Barnabitengasse',
    intro: 'Bei Papa Duck gibt es donnerstags bis Ende 2026 eine zweite Pizza dazu. Wer danach zum Flakturm geht, braucht nur fürs Haus des Meeres eine Eintrittskarte.',
    headings: ['Pizza für zwei und Eintritt mit ZOOcard', 'Rund um den Flakturm und im Bezirksmuseum', 'Mit oder ohne ZOOcard zum Esterházypark'],
    deals: [
      ['Papa Duck: 1+1 Pizza am Donnerstag', 'Barnabitengasse 1', 'Laut Ankündigung donnerstags bis Ende 2026. Vor dem Bestellen sagen, dass du die Aktion nutzen willst, und nach Pizzasorten und Verfügbarkeit fragen.', instagram('De9jT6GspGW')],
      ['Haus des Meeres: 10 % auf den Tageseintritt mit ZOOcard', 'Fritz-Grünbaum-Platz 1', 'Der Tiergarten Schönbrunn führt das Haus des Meeres als Partner der ZOOcard. Karte vor dem Ticketkauf vorzeigen; der Vorteil betrifft den Tageseintritt, nicht pauschal alle Tickets oder Leistungen.', zoocard],
    ],
    free: [
      ['Esterházypark', 'Beim Fritz-Grünbaum-Platz', 'Für einen Treffpunkt abseits der Kassa am Flakturm eignen sich die drei begrünten Ringe des „Coolspot“. Der Platz darunter ist frei zugänglich. Im Sommer sorgen hier Sprühdüsen für Abkühlung. Die beiden fast drei Meter hohen „Klimabäume“ im Park sind ebenfalls Nebelduschen.', 'https://www.wien.gv.at/freizeit/esterhazypark'],
      districtMuseum('mariahilf', 'Mariahilf', 'Mollardgasse 8', 'Im Mezzanin kannst du auf neun Quadratmetern sehen, wie der Magdalenengrund um 1900 aussah. Das Modell zeigt das als „Ratzenstadl“ bekannte Viertel. Freier Eintritt donnerstags von 10 bis 12 Uhr und sonntags von 11 bis 13 Uhr. In den Weihnachtsferien bleibt das Museum zu, weitere Schließtage stehen im Museumskalender. Der Zugang ist nicht barrierefrei.'),
    ],
    route: 'Von der Neubaugasse führt der Weg über die Barnabitengasse zum Park. Wollt ihr auch ins Haus des Meeres, legt die ZOOcard schon an der Kassa vor. Für eine Verabredung im Park braucht niemand auf den Ticketkauf zu warten.',
    faq: ['Ist die Pizzaaktion an die ZOOcard gebunden?', 'Nein, die Karte gehört zum Eintrittsvorteil im Haus des Meeres. Bei Papa Duck fragst du vor der Bestellung nach den teilnehmenden Pizzen.'],
  },
  {
    code: 1080, name: 'Josefstadt', key: 'josefstadt', photo: 'coffee', short: 'Frühkaffee und Theater',
    modified: '2026-12-27', modifiedLabel: '27. Dezember 2026', freeReviewedOn: '2026-12-27',
    focus: 'Frühkaffee und ein Abend im Theater',
    intro: 'Auf der Josefstädter Straße gibt es zwei wichtige Zeitfenster: eines morgens im Café Hummel, das andere vor einer Vorstellung für U27-Gäste.',
    headings: ['Vom Café Hummel zum Theater in der Josefstadt', 'Schmidgasse und Schönbornpark ohne Eintritt', 'Wann öffnet der Kartenverkauf für eine Freitagsvorstellung?'],
    deals: [
      ['Café Hummel: Frühkaffee um 2,50 €', 'Josefstädter Straße 66', 'Die Early-Hummel-Aktion läuft Montag bis Freitag von 8 bis 9 Uhr. Prüfe vor Feiertagen den Betrieb; das Zeitfenster ist kein ganztägiger Menüpreis.', 'https://cafehummel.at/early-hummel-aktion/'],
      ['Theater in der Josefstadt: U27-Karten um 7 €', 'Josefstädter Straße 24', 'Für Schüler:innen, Studierende, Lehrlinge sowie Zivil- und Präsenzdiener vor dem 27. Geburtstag. Nach Verfügbarkeit online ab drei Tagen vor der Vorstellung oder Restkarte ab drei Stunden davor; Ausweis vorzeigen. Nicht zu Silvester.', 'https://www.josefstadt.org/service/faq.html'],
    ],
    free: [
      districtMuseum('josefstadt', 'Josefstadt', 'Schmidgasse 18', 'Im ehemaligen Gemeindehaus findest du die Sonderausstellungen im Erdgeschoss, die Geschichte der Josefstadt im ersten Stock. Eintritt frei, mittwochs 18–20 Uhr und sonntags 10–12 Uhr. Das Haus ist nicht barrierefrei zugänglich. In den Schulferien und an Feiertagen bleibt es geschlossen. Die Weihnachtspause dauert vom 21. Dezember 2026 bis 7. Jänner 2027.'),
      ['Schönbornpark', 'An der Laudongasse', 'Bis zur Vorstellung könnt ihr euch beim Schönbornpalais treffen. Große Bäume und hohe Hecken teilen den früheren Palaisgarten in kleinere Bereiche mit Sitzplätzen und Spielflächen. Wer allein kommt und noch etwas erledigen will, findet im Park auch einen Arbeitsplatz im Freien.', 'https://www.wien.gv.at/freizeit/schoenbornpark'],
    ],
    route: 'Für eine Vorstellung am Freitag um 19:30 Uhr kannst du nach der U27-Regel ab Dienstag online nachsehen. Die zweite Chance sind Restkarten am Freitag ab 16:30 Uhr. Plane den Abend erst fix ein, wenn du ein Ticket hast.',
    faq: ['Gilt die 7-€-Karte für alle unter 27?', 'Nein. Das Theater nennt bestimmte Gruppen wie Studierende und Lehrlinge, verlangt einen Nachweis und vergibt die Tickets nach Verfügbarkeit.'],
  },
  {
    code: 1090, name: 'Alsergrund', key: 'alsergrund', photo: 'asian-restaurant', short: 'Franz-Josefs-Bahnhof und Theater',
    modified: '2026-12-27', modifiedLabel: '27. Dezember 2026', freeReviewedOn: '2026-12-27',
    focus: 'Essen und Theater an der Währinger Straße',
    intro: 'Rund um den Arne-Karlsson-Park liegen Theater und Museum. Beim Essen gilt je nach Lokal die Online-Reservierung oder der Handy-Gutschein.',
    headings: ['Helloworld, Hitomi Francis und das Schubert Theater', 'Gegenüber dem Theater: Museum und Park', 'Zwei Rabatte für eine Rechnung von 40 € im Vergleich'],
    deals: [
      ['Da Luigi: große Pizza zum Preis der kleinen', 'Liechtensteinstraße 8', 'Am 22. Dezember geprüft: 33 cm zum Preis von 26 cm, nur Abholung Montag bis Donnerstag. Bis 29. Jänner 2027 angekündigt; letzter regulär passender Wochentag ist Donnerstag, 28. Jänner. Endpreis und Feiertagsbetrieb vorbestätigen.', 'https://www.instagram.com/p/Dg-je5Wg8zB/', ['/blog/da-luigi-pizza-abholung-33-cm-wien.html', 'Abholweg, Kartenvergleich und Termine']],
      ['Helloworld: 20 % mit Online-Reservierung', 'Spitalgasse 1A', 'Am 17. Dezember geprüft: Für Besuche vom 28. Dezember 2026 bis 9. Jänner 2027: Speisen und Getränke à la carte, Mittagsmenüs ausgeschlossen. Online über die Restaurantwebsite reservieren und Feiertagsöffnung bestätigen.', 'https://www.instagram.com/p/DhA6m1WFJUc/', ['/blog/helloworld-wien-20-prozent-online-reservierung.html', 'Reservierungsweg und Preisvergleich']],
      ['Hitomi Francis: 10 € Rabatt ab 40 €', 'Julius-Tandler-Platz 3', 'Bis 31. Dezember 2026 für Konsumation im Restaurant. Den Gutschein am Handy vor dem Bestellen vorzeigen. Das Angebot ist nicht mit der Hitomi-Aktion am Naschmarkt gleichzusetzen.', 'https://www.gutschein.at/hitomi-wok-und-grill/10-euro-gutschein'],
      ['Schubert Theater: 18 € statt 27,50 € für Berechtigte', 'Währinger Straße 46', 'Der ermäßigte Tarif gilt etwa mit Ö1 intro oder für Schüler:innen und Studierende unter 27 mit Nachweis. Die veröffentlichten Preise betreffen Eigenproduktionen; Gastspiele und andere Sondertermine können abweichen.', 'https://schuberttheater.at/preise-gutscheine-und-abonnements/'],
    ],
    free: [
      districtMuseum('alsergrund', 'Alsergrund', 'Währinger Straße 43', 'Die Gedenkräume für Erich Fried und Heimito von Doderer kannst du montags von 17 bis 19 Uhr und mittwochs von 16:30 bis 18:30 Uhr gratis besuchen. Das Museum schließt in den Wiener Schulferien und an Feiertagen. Das Sparefroh-Haus im Hof hat eigene Termine. Wer es sehen möchte, prüft vorab, ob der Hofpavillon an diesem Tag öffnet.'),
      ['Arne-Karlsson-Park', 'Währinger Straße bei der Spitalgasse', 'Der Park ist ein praktischer Treffpunkt vor dem Theater. Für den stufenlosen Weg zum Bezirksmuseum gehst du von der Parkseite ins Haus. Die Straßenbahn 5 hält an der Spitalgasse bei der Währinger Straße, die Linien 37, 38, 40, 41 und 42 bei der Sensengasse.', 'https://www.wien.gv.at/freizeit/parks-1090', ['https://www.bezirksmuseum.at/besuchen/oeffnungszeiten-und-kontakt/', 'Anfahrt und Zugang vom Park']],
    ],
    route: 'Bei Hitomi Francis am Franz-Josefs-Bahnhof bleiben mit Gutschein 30 €. Für eine gleich hohe, vollständig berechtigte À-la-carte-Bestellung bei Helloworld wären es 32 €. Dort startet die Aktion erst am 28. Dezember.',
    faq: ['Ist der Hitomi-Gutschein in jeder Filiale einlösbar?', 'Hier ist der Gutschein für Hitomi Francis am Julius-Tandler-Platz gemeint. Bedingungen anderer Standorte können abweichen.'],
  },
  {
    code: 1110, name: 'Simmering', key: 'simmering', photo: 'restaurant-buffet', short: 'Geburtstagsbuffet und 1+1-Kino',
    modified: '2026-12-27', modifiedLabel: '27. Dezember 2026', freeReviewedOn: '2026-12-27',
    focus: 'Geburtstagsbuffet oder Kino im Gasometer?',
    intro: 'Ein Geburtstag am Dienstag ist in Simmering ein Sonderfall. Für das Buffet gibt es zwei Ersatztermine, fürs Kino zählt der Dienstag selbst.',
    headings: ['Geburtstag bei Watertuin und Kinotickets mit Magenta', 'Vom Zentralfriedhof zum Enkplatz', 'So plant ihr einen Dienstagsgeburtstag'],
    deals: [
      ['Watertuin: gratis Buffet für Geburtstagsgäste', 'Etrichstraße 23', 'Das Geburtstagskind isst und trinkt laut Anbieter mit mindestens einer voll zahlenden erwachsenen Begleitperson gratis. Reservierung und Geburtstagsnachweis einplanen. Es gilt der Geburtstag selbst; für Dienstagsgeburtstage nennt Watertuin Mittwoch oder Donnerstag als Ersatz.', 'https://www.watertuin.at/aktionen', ['/blog/geburtstag-gratis-wien.html#adressen', 'Geburtstagsguide']],
      ['Megaplex Gasometer: 1+1-Kinotickets am Dienstag', 'Guglgasse 11', 'Mit Magenta Moments und einem Vollpreisticket. QR-Code vor dem Kauf an der Kassa zeigen. Sondervorstellungen und Kombinationen sind ausgeschlossen; mögliche Zuschläge beim Kino prüfen.', 'https://www.megaplex.at/inhalt/magenta-moments'],
    ],
    free: [
      ['Wiener Zentralfriedhof', 'Tor 2, Simmeringer Hauptstraße 234', 'Die Straßenbahnen 11 und 71 halten am Haupteingang bei Tor 2. Wer im Winter die Friedhofskirche zum heiligen Karl Borromäus sehen will, beginnt dort. Von November bis Februar schließt sie um 15:30 Uhr. Für den kostenlosen Spaziergang zu den Ehrengräbern ist das Gelände von 8 bis 17 Uhr offen.', 'https://www.friedhoefewien.at/visit-vienna-central-cemetery'],
      districtMuseum('simmering', 'Simmering', 'Enkplatz 2', 'Bis einschließlich 11. Jänner 2027 ist Winterpause. Danach kannst du freitags von 14 bis 17 Uhr sowie am zweiten und vierten Sonntag des Monats von 10 bis 12 Uhr gratis ins Museum. Es beschäftigt sich unter anderem mit den Awarenfunden in Kaiserebersdorf und dem Wiener Neustädter Kanal. Über den Innenhof des Amtshauses kommst du barrierefrei hinein.'),
    ],
    route: 'Am Dienstag könnt ihr zu zweit ins Gasometer gehen. Reserviert das Buffet mit der Geburtstagsregel für Mittwoch oder Donnerstag. Für einen Spaziergang am Zentralfriedhof bleibt im Winter Zeit bis 17 Uhr.',
    faq: ['Reicht der Kino-Code auch fürs Buffet?', 'Nein. Der QR-Code gilt an der Kinokassa. Bei Watertuin zählen die Reservierung, der Geburtstagsnachweis und die voll zahlende erwachsene Begleitung.'],
  },
  {
    code: 1120, name: 'Meidling', key: 'meidling', photo: 'pizza-alternative', short: 'Pizza und Theaterkarten',
    modified: '2026-12-27', modifiedLabel: '27. Dezember 2026', freeReviewedOn: '2026-12-27',
    focus: 'Pizza in Hetzendorf und ein Abend im WERK X',
    intro: 'Eine klassische Pizza und eine Frühbucherkarte im WERK X kosten im Dezember zusammen ab 24,50 € pro Person.',
    headings: ['Pizzapreise und Theaterkarten', 'Ohne Ticket in die Längenfeldgasse und den Theresienbadpark', 'Was kosten Pizza und Theater zu zweit?'],
    deals: [
      ['M2 La Romana: Pizza ab 8,50 € im Dezember', 'Hetzendorfer Straße 80', 'Für Dezember 2026 nennt der Betreiber klassische Pizzen ab 8,50 € und Spezialpizzen um 11,50 €. Bei Bestellung über einen Lieferdienst vorher Preise und Gebühren prüfen.', instagram('DgMwmvoOI77')],
      ['WERK X: Frühbucherkarte um 16 € statt 20 €', 'Oswaldgasse 35A', 'Der Preisvergleich gilt für reguläre Vorstellungen zum Normaltarif. Verfügbarkeit und Frühbucherfrist im Spielplan prüfen. Premieren, andere Spielorte und Sonderveranstaltungen können abweichen.', 'https://werk-x.at/spielplan-karten/karteninfo/'],
    ],
    free: [
      districtMuseum('meidling', 'Meidling', 'Längenfeldgasse 13–15', 'Fahr mit dem Lift in den dritten Stock. Neben dem römischen Nymphenstein, der 1853 in Meidling entdeckt wurde, gibt es hier auch Bühnen- und Musikgeschichte rund um das Meidlinger Theater und Hermann Leopoldi. Gratis am Mittwoch von 9 bis 12 und 15 bis 17 Uhr sowie am Sonntag von 9:30 bis 11:30 Uhr. Schulferien und Feiertage ausgenommen.'),
      ['Theresienbadpark', 'Bei der Hufelandgasse', 'Auch ohne Badekarte kannst du hier einen Schwimmer finden. Die gleichnamige Bronzefigur von Oskar Thiede stammt aus den 1950er-Jahren. Ein zweites Ziel für eine kurze Runde vor dem Theater ist der Obelisk mit Reliefporträts zur Erinnerung an Meidlinger Künstler.', 'https://www.wien.gv.at/freizeit/theresienbadpark'],
    ],
    route: 'Zwei Frühbucherkarten kosten 32 €. Mit zwei klassischen Pizzen zum Einstiegspreis ergibt das 49 €, mit zwei Spezialpizzen 55 €. Getränke und Anfahrt kommen dazu. Schaut vor dem Essen nach, ob eure Vorstellung in der Oswaldgasse spielt.',
    faq: ['Kostet jede Pizza 8,50 €?', 'Nein. 8,50 € ist der Einstiegspreis für klassische Pizzen laut Dezember-Angebot. Spezialpizzen sind in der Ankündigung mit 11,50 € angegeben.'],
  },
  {
    code: 1130, name: 'Hietzing', key: 'hietzing', photo: 'riesenrad', short: 'Schönbrunn und Zoo-Vorteile',
    modified: '2026-12-27', modifiedLabel: '27. Dezember 2026', freeReviewedOn: '2026-12-27',
    focus: 'Schönbrunn mit und ohne Tiergarten-Ticket',
    intro: 'Vom Hietzinger Tor kannst du direkt in den Schlosspark. Wer auch ins Riesenrad möchte, kann die beiden Ausflüge auf verschiedene Tage legen.',
    headings: ['Kombikarte für zwei Ausflüge oder Rabatt im Zoo-Lokal', 'Schlosspark und Bezirksmuseum ohne Eintritt', 'Wann rechnet sich die Kombikarte?'],
    deals: [
      ['Tiergarten und Riesenrad: Kombiticket um 35 €', 'Tiergarten Schönbrunn, Maxingstraße 13b', 'Preis pro erwachsene Person. Beide Attraktionen sind ab Kauf je einmal innerhalb eines Jahres besuchbar. Das Riesenrad liegt im Prater und muss nicht am selben Tag besucht werden.', 'https://www.zoovienna.at/besuch-und-tickets/kombitickets/'],
      ['10 % in ausgewählten Zoo-Lokalen mit ZOOcard', 'Tiergarten Schönbrunn, Maxingstraße 13b', 'Die ZOOcard bietet einen Gastro-Vorteil in den offiziell genannten Lokalen, etwa im Kaiserpavillon oder in der ORANG.erie. Ausnahmen für Sonderveranstaltungen beachten. Der Restaurantvorteil schließt keinen Eintritt in den Zoo ein.', zoocard],
    ],
    free: [
      ['Schönbrunner Schlosspark', 'Zugang am Hietzinger Tor', 'Von November bis Februar sind die kostenlosen Parkwege von 6:30 bis 17:30 Uhr zugänglich. Wer sich eine Laufstrecke zusammenstellen möchte, kann den Laufplan mit Meterangaben auf der Schlossseite herunterladen. Für Irrgarten, Kronprinzengarten und Orangeriegarten brauchst du eigene Tickets.', 'https://www.schoenbrunn.at/besucher-informationen/oeffnungszeiten'],
      districtMuseum('hietzing', 'Hietzing', 'Am Platz 2', 'Hier siehst du Bertha von Suttners Schreibmaschine und ein Kostüm aus dem Makart-Festzug von 1879. Wer mittwochs von 14 bis 18 Uhr oder samstags von 14 bis 17 Uhr kommt, hat freien Eintritt. Plane den Besuch außerhalb der Schulferien. Auch am Samstag vor Ferienbeginn und an Feiertagen ist das Museum geschlossen.'),
    ],
    route: 'Vergleiche die Einzelpreise, die du mit deinen Ermäßigungen tatsächlich zahlen würdest. Nur wenn sie zusammen über 35 € liegen und du beide Besuche innerhalb eines Jahres einplanst, sparst du mit der Kombikarte.',
    faq: ['Ist der Schlosspark gratis, auch ohne Zoo-Ticket?', 'Ja, die regulären Parkwege sind kostenlos. Kostenpflichtige Attraktionen und Sonderbereiche sind nicht eingeschlossen.'],
  },
  {
    code: 1140, name: 'Penzing', key: 'penzing', photo: 'cinema', short: 'Kino, Technik und Dehnepark',
    modified: '2026-12-27', modifiedLabel: '27. Dezember 2026', freeReviewedOn: '2026-12-27',
    focus: 'Technik, Dehnepark oder Kino in Auhof',
    intro: 'Ein Waldspielplatz im Dehnepark für den Nachmittag, ein Film in Auhof für den Abend: Für Kino und Museum brauchst du unterschiedliche Nachweise.',
    headings: ['Kinokassa in Auhof und Museum an der Mariahilfer Straße', 'Zum Waldspielplatz oder ins Bezirksmuseum', 'Was bringt das KlimaTicket an der Museumskassa?'],
    deals: [
      ['Cineplexx Auhof: 1+1 beim Drei KinoDonnerstag', 'Albert-Schweitzer-Gasse 6', 'Die Filiale steht auf der Liste von Drei. Den KinoDonnerstag-Code vor dem Kauf an der Kassa einlösen. Das zweite Ticket gehört zu einem bezahlten Ticket; Ausnahmen und Zuschläge laut Aktionsbedingungen beachten.', 'https://www.drei.at/de/dreiplus/ersparnisse/kinodonnerstag/liste-der-kinos.html', ['/blog/kinodonnerstag-wien-drei.html', 'KinoDonnerstag-Guide']],
      ['Technisches Museum: 20 % Ermäßigung für Berechtigte', 'Mariahilfer Straße 212', 'Der reguläre Tageseintritt kostet 18 €. Das Museum nennt 20 % Rabatt an der Kassa etwa mit Vienna City Card, KlimaTicket oder Ö1 Club. Nachweis vorzeigen und Kombinierbarkeit beim Ticketkauf prüfen.', 'https://www.technischesmuseum.at/tickets'],
    ],
    free: [
      ['Dehnepark', 'Zwischen Dehnegasse, Rosentalgasse und Heschweg', 'Mit den Bussen 47A und 47B erreichst du das Erholungsgebiet. Für einen kurzen Ausflug kannst du den Waldspielplatz und den Teich ansteuern. Wenn ihr noch Lust auf Hügel habt, sucht die Ruinenvilla auf der Übersichtskarte der Stadt. Im Park gilt Radfahrverbot, Hunde müssen an die Leine.', 'https://www.wien.gv.at/freizeit/naherholungsgebiet-dehnepark'],
      districtMuseum('penzing', 'Penzing', 'Penzinger Straße 59', 'Für die fünf früheren Dörfer des Bezirks gibt es je einen eigenen Raum. Such die alte Greißlerei und vergleiche die Werkstätten von Schuster und Handschuhmacher. Eintritt frei, Mittwoch 17–19 Uhr, Sonntag 10–12 Uhr, außer in Schulferien und an Feiertagen. Die Linie 52 hält bei der Diesterweggasse. Das Museum ist nicht barrierefrei.'),
    ],
    route: 'Bei 18 € regulärem Eintritt entsprechen 20 % genau 3,60 €. Damit zahlst du im Technischen Museum 14,40 €. Wenn du mit Kindern lieber draußen unterwegs bist, ist der Spielplatz im Dehnepark die kostenlose Alternative.',
    faq: ['Kann ich den Drei-Code in jedem Kino verwenden?', 'Nein. Die teilnehmenden Kinos stehen in der offiziellen Liste. In diesem Guide ist das Cineplexx Auhof gemeint.'],
  },
  {
    code: 1160, name: 'Ottakring', key: 'ottakring', photo: 'thermal', short: 'Frühschwimmen und Brunnenmarkt',
    modified: '2026-12-27', modifiedLabel: '27. Dezember 2026', freeReviewedOn: '2026-12-27',
    focus: 'Frühschwimmen und eine Runde am Yppenplatz',
    intro: 'Die günstige Schwimmzeit endet schon vor acht. Wer später startet, kann zum Yppenplatz gehen oder eine Führung in der Brauerei buchen.',
    headings: ['Wintertarif im Bad und Führung mit Vienna City Card', 'Marktgassen und Ottakringer Bezirksgeschichte', 'Was lässt sich am Donnerstag verbinden?'],
    deals: [
      ['Ottakringer Bad: Frühschwimmen um 2,60 €', 'Johann-Staud-Straße 11', 'Nur in der Schwimmhalle und im veröffentlichten Frühfenster: Dienstag, Donnerstag und Freitag von 6:45 bis 7:50 Uhr im aktuellen Winterplan. Mit Onlinekauf oder Wertkarte einplanen, Feiertagsplan prüfen.', 'https://www.wien.gv.at/freizeit/ottakringer-bad'],
      ['Ottakringer Brauerei: 30 % auf die Führung', 'Ottakringer Straße 95', 'Mit gültiger Vienna City Card, beim Buchen den genannten Code VCC30 verwenden und Karte mitnehmen. Der Vorteil gilt für die ausgewiesene Führung, nicht pauschal für Getränke oder Veranstaltungen.', 'https://www.wien.info/de/sehen-erleben/wien-entdecken/geheimtipps/ottakringer-brauerei-354800'],
    ],
    free: [
      ['Brunnenmarkt und Yppenplatz', 'Von der Brunnengasse zum Yppenplatz', 'Die gemauerten Stände findest du am nördlichen Ende des Markts am Yppenplatz. Wenn du möglichst viele offene Stände sehen willst, komm an einem Werktag von Dienstag bis Freitag zwischen 15 und 18 Uhr. Für die zusätzlichen Bauernmarktstände gelten andere Zeiten. Sie dürfen freitags und samstags an Werktagen von 6 bis 13 Uhr öffnen.', 'https://www.wien.gv.at/freizeit/brunnenmarkt-yppenplatz-1160'],
      districtMuseum('ottakring', 'Ottakring', 'Richard-Wagner-Platz 19b, Eingang Hasnerstraße', 'In der Ausstellung zu Neulerchenfeld und Ottakring kannst du eine erhaltene Harmonikawerkstatt und Stücke aus der Perlmuttproduktion von Krehan sehen. Kostenlos am Donnerstag von 16 bis 19 Uhr und Sonntag von 10 bis 12 Uhr. In Schulferien und an Feiertagen geschlossen. Für den barrierefreien Zugang nimm den Weg über das Bezirksamt.'),
    ],
    route: 'Für den Donnerstag lohnt sich ein später Marktbesuch ab 15 Uhr, gefolgt vom Museum ab 16 Uhr. Zwischen dem Ende des Frühschwimmens um 7:50 Uhr und der Museumsöffnung liegen mehr als acht Stunden. Wenn du alles am Vormittag erledigen willst, kombiniere lieber freitags das Bad mit dem Bauernmarkt.',
    faq: ['Gilt der Frühschwimm-Tarif auch nach 7:50 Uhr?', 'Nein. Er gilt im angegebenen Frühzeitfenster in der Schwimmhalle. Für andere Zeiten listet das Bad separate Tarife.'],
  },
  {
    code: 1170, name: 'Hernals', key: 'hernals', photo: 'burger', short: 'Burgerangebote und Wienerwald',
    modified: '2026-12-27', modifiedLabel: '27. Dezember 2026', freeReviewedOn: '2026-12-27',
    focus: 'Burger am Elterleinplatz oder online für drei?',
    intro: 'Zwei Crispy Chicken mit Handy-Gutschein oder drei Burger im Onlinepaket: In Hernals entscheidet die Größe eurer Runde mit.',
    headings: ['Elterleinplatz und Hernalser Hauptstraße im Vergleich', 'Alt-Hernals und die Schwarzenbergallee', 'Die Dreierbestellung aufteilen'],
    deals: [
      ['Burgermanufaktur: drei ausgewählte Hamburger um 17,34 €', 'Hernalser Hauptstraße 149', 'Laut Betreiber bei Onlinebestellung der ausgewiesenen Aktion. Schau im Warenkorb nach den teilnehmenden Burgern und allfälligen Bestell- oder Lieferkosten; kein öffentlich bestätigtes Enddatum.', 'https://www.instagram.com/reel/DgFPuNaRrFg/', ['/blog/burgermanufaktur-3-hamburger-wien-hernals.html', 'Burgermanufaktur-Guide']],
      ['Burger King Elterleinplatz: Crispy Chicken 1+1', 'Elterleinplatz 8', 'Bis 31. Dezember 2026 in teilnehmenden Restaurants. Gutschein mobil an der Kassa vor dem Bestellen zeigen; das Angebot betrifft Crispy Chicken, nicht beliebige Burger oder Menüs.', 'https://www.gutschein.at/burger-king/1-plus-1-crispy-chicken-gratis'],
    ],
    free: [
      ['Schwarzenbergpark', 'An der Neuwaldegger Straße', 'Fahr mit dem 43er bis Neuwaldegg und schau dir die Säulen am Anfang der Schwarzenbergallee an. Dort hat Joseph Kyselak seinen Namen hinterlassen. Für eine kurze Runde mit Kindern bietet sich der Waldspielplatz an. Für eine längere Tour kannst du auf den Stadtwanderweg 3 zum Hameau wechseln.', 'https://www.wien.gv.at/freizeit/naherholungsgebiet-schwarzenbergpark'],
      districtMuseum('hernals', 'Hernals', 'Hernalser Hauptstraße 72–74', 'Die Ausstellung über die Schrammeln und einen Raum voller Erinnerungen an Hernalser Geschäfte findest du im vierten Stock. Zum Lift gehst du in die Jörgerstraße 59 bei der Haltestelle Elterleinplatz. Gratis am Montag von 16 bis 19 Uhr und nur am ersten und dritten Sonntag im Monat von 10 bis 12 Uhr. Feiertage und Wiener Schulferien ausgenommen.'),
    ],
    route: '17,34 € geteilt durch drei ergibt 5,78 € pro Burger. Kommen etwa 3 € Lieferkosten für die ganze Bestellung dazu, sind es 6,78 € pro Person. Für einen Ausflug nach Neuwaldegg könnt ihr den Schwarzenbergpark auch unabhängig vom Essen einplanen.',
    faq: ['Kann ich beide Burgeraktionen vor Ort vorzeigen?', 'Nein. Die Burgermanufaktur bewirbt die Aktion zur Onlinebestellung. Für den Burger-King-Gutschein ist der mobile Nachweis an der teilnehmenden Kassa vorgesehen.'],
  },
  {
    code: 1190, name: 'Döbling', key: 'doebling', photo: 'museum', short: 'Musikmuseen und Kahlenberg',
    modified: '2026-12-27', modifiedLabel: '27. Dezember 2026', freeReviewedOn: '2026-12-27',
    focus: 'Beethoven und Strauss zum kleinen Preis',
    intro: 'In der Probusgasse ist der erste Sonntag entscheidend, im House of Strauss die Vorteilskarte. Danach geht es in den Park oder auf den Kahlenberg.',
    headings: ['Zwei Musikmuseen, zwei verschiedene Tarife', 'Aussicht am Kahlenberg oder Pause in Heiligenstadt', 'Ein Sonntag mit Beethoven'],
    deals: [
      ['House of Strauss: 20 % mit Vienna City Card', 'Döblinger Hauptstraße 76', 'Der offizielle Vorteil nutzt den Code VCC20 auf das ausgewiesene Ticket. Eine gültige Vienna City Card mitnehmen. Die Ermäßigung gilt nicht automatisch für Konzerte oder Gastronomie.', 'https://www.wien.info/de/kunst-kultur/musik-buehne/klassik/house-of-strauss-436060'],
      ['Beethoven Museum: 7 € ermäßigt statt 9 €', 'Probusgasse 6', 'Der günstigere Eintritt gilt mit Nachweis, etwa für berechtigte Studierende oder mit Vienna City Card. Unter 19 und am ersten Sonntag des Monats ist der Besuch laut Museum kostenlos.', 'https://www.wienmuseum.at/beethoven_museum'],
    ],
    free: [
      ['Aussicht am Kahlenberg', 'Öffentliche Aussichtsterrasse am Kahlenberg', 'Für den Blick über die Stadt und die Donau brauchst du kein Ticket. Die Aussicht hängt vom Wetter ab; Gastronomie und Anreise sind nicht Teil des Gratis-Tipps.', 'https://www.wien.info/de/sehen-erleben/top-picks-aussichtspunkte-wien-361604'],
      ['Heiligenstädter Park', 'In Heiligenstadt', 'Wenn das Museum Mittagspause macht, führt die Spur des Komponisten im Park weiter. Hier steht das 1910 enthüllte Beethoven-Denkmal aus Marmor. Wer noch Zeit hat, sucht die Gedenktafel an der Steinbankanlage. Sie erinnert an die Eröffnung des Parks im Jahr 1905.', 'https://www.wien.gv.at/freizeit/heiligenstaedterpark'],
    ],
    route: 'Am ersten Sonntag des Monats kannst du die Ausstellung in der Probusgasse von 10 bis 13 Uhr und von 14 bis 17 Uhr gratis besuchen. Wer gegen 13 Uhr ankommt, geht zuerst zum Beethoven-Denkmal und kehrt nach der Pause zurück. Die Räume des Museums sind nur über Stufen erreichbar. Für das House of Strauss gilt eine eigene Preisregel.',
    faq: ['Wann ist das Beethoven Museum gratis?', 'Laut Museum zahlen unter 19-Jährige und Besucher:innen am ersten Sonntag im Monat keinen Eintritt. An anderen Tagen gilt der reguläre oder ermäßigte Preis.'],
  },
  {
    code: 1200, name: 'Brigittenau', key: 'brigittenau', photo: 'cinema', short: 'Kino und Minigolf am Handelskai',
    modified: '2026-12-27', modifiedLabel: '27. Dezember 2026', freeReviewedOn: '2026-12-27',
    reviewedOn: '2026-12-16',
    focus: 'Minigolf und Kino am Handelskai',
    intro: 'In der Millennium City zählt beim Minigolf die Kinderclubkarte, beim Kino der Handyvertrag. Vor dem Film bleibt Zeit für einen Spaziergang.',
    headings: ['Welche Karte braucht ihr in der Millennium City?', 'Allerheiligenpark und Friedrich-Engels-Platz', 'Ein Donnerstag mit reservierten Kinoplätzen'],
    deals: [
      ['Cineplexx Millennium City: Drei KinoDonnerstag', 'Wehlistraße 66', 'Mit berechtigtem Drei Handyvertrag bekommst du donnerstags zwei Tickets zum Preis von einem plus Zuschlag für die zweite Karte. Ab Mittwoch Plätze reservieren, den SMS-Code an der Kinokassa zeigen und dort bezahlen.', 'https://www.drei.at/de/dreiplus/ersparnisse/kinodonnerstag/liste-der-kinos.html', ['/blog/kinodonnerstag-wien-drei.html', 'SMS-Code, Zuschläge und Reservierung']],
      ['CUBE: eine Gratisrunde Indoor-Minigolf für Clubkinder', 'Millennium City, Handelskai 94–96', 'Für Kinder mit LENNI Kids Club Karte. Unter zehn Jahren nur in Begleitung eines Erwachsenen. Der Flyer verspricht das Spiel für das Kind, nicht für die Begleitung; Bedingungen und freie Bahnen vor Ort prüfen.', 'https://millennium-city.at/wp-content/uploads/2025/12/MC25_Lenni-Kids-Club_Flyer-A4_RZ-Web.pdf#page=2'],
    ],
    free: [
      ['Allerheiligenpark', 'Allerheiligenplatz 5', 'Vor dem Film könnt ihr hier Tischtennis spielen. Packt dafür Schläger und Ball ein. Für kleinere Geschwister gibt es einen eigenen eingezäunten Spielbereich. WIENXTRA nennt außerdem eine Pendelschaukel, Hängematten und ein WC mit barrierefreier Kabine.', 'https://wienxtra.at/informationen/infos-a-z/info/spielplatz-tipps/'],
      ['Parkanlage Friedrich-Engels-Platz', 'Friedrich-Engels-Platz', 'Vom Platz aus könnt ihr die Tierfiguren vor dem Haupteingang der Wohnhausanlage bei Nummer 9 suchen. An der Ecke zur Wehlistraße steht das Denkmal für Gregor Mendel. Für diesen Spaziergang bleibt ihr im öffentlichen Raum und braucht die Wohnhöfe nicht zu betreten.', 'https://www.wien.gv.at/freizeit/parks-1200', ['https://www.wienerwohnen.at/info/hof-informationen/985/Friedrich-Engels-Platz-9.html', 'Wiener Wohnen über die Tierfiguren und das Denkmal']],
    ],
    route: 'Reserviert am Mittwoch und prüft vor der Minigolfrunde, bis wann ihr die Tickets an der Kassa abholen müsst. Spielt ein Kind unter zehn mit, rechnet bei der Planung auch Zeit und gegebenenfalls Eintritt für die Begleitung ein.',
    faq: ['Ist Minigolf auch für Erwachsene gratis?', 'Der ausgewiesene Vorteil gilt für Kinder mit LENNI Kids Club Karte. Eine kostenlose Runde für Erwachsene ist nicht in den Bedingungen zugesagt.'],
  },
  {
    code: 1210, name: 'Floridsdorf', key: 'floridsdorf', photo: 'indian-meal', short: 'Abholrabatt, Geburtstag und Wasserpark',
    modified: '2026-12-27', modifiedLabel: '27. Dezember 2026', freeReviewedOn: '2026-12-27',
    reviewedOn: '2026-12-16',
    focus: 'Abholen oder feiern auf der Brünner Straße',
    intro: 'Bei Haveli Express zählt, was in der Abholbestellung steckt. Im Brünner Stadl zählt, wie viele Gäste zur Geburtstagsfeier kommen.',
    headings: ['Abholrabatt und Torte ab vier Personen', 'Am Wasserpark und im Bezirksmuseum', 'Beispiel für eine gemischte Abholbestellung'],
    deals: [
      ['Haveli Express: 20 % auf Speisen bei Abholung', 'Brünner Straße 76/3', 'Bis 31. Dezember 2026 gibt es bei Selbstabholung 20 % auf Speisen. Getränke, Mittagsaktionen und andere Angebote sind ausgenommen. Der Nachlass gilt nicht für Lieferungen.', 'https://www.haveli-express.at/', ['/blog/haveli-express-20-prozent-abholung-wien-floridsdorf.html', 'Abholrabatt und Ausnahmen']],
      ['XXL Brünner Stadl: Geburtstagstorte ab vier Personen', 'Brünner Straße 44', 'Wer hier ab vier Personen Geburtstag feiert, bekommt eine Torte mit Wunderkerzen und die Tischdekoration gratis dazu. Melde die Feier bei der Reservierung an. Das Essen für die Gäste ist nicht in der Zugabe enthalten.', 'https://www.derstadl.at/'],
    ],
    free: [
      ['Floridsdorfer Wasserpark', 'Bei der Oberen Alten Donau', 'Zwischen den beiden Teichen führen kleine, steile Brücken über die Kanäle. Plane das mit dem Kinderwagen ein. Wer vor der Abholung noch Bewegung möchte, findet im Aktivpark frei zugängliche Geräte wie Crosstrainer und Fahrrad. An den Teichen lassen sich auch im Winter Wasservögel beobachten.', 'https://www.wien.gv.at/freizeit/floridsdorf-wasserpark'],
      districtMuseum('floridsdorf', 'Floridsdorf', 'Prager Straße 33', 'Die Linien 26 und 27 halten bei der Nordbrücke. Im Mautner-Schlössl führen zwei Gedenkräume zu Franz Jonas und zu Ludwig van Beethoven, der oft in Jedlesee war. Gratis am Dienstag von 15 bis 17 Uhr und Sonntag von 10 bis 12 Uhr, außer in Schulferien und an Feiertagen. Der Zugang ist nicht barrierefrei.'),
    ],
    route: 'Bei 25 € für berechtigte Speisen und 5 € für Getränke werden nur von den Speisen 5 € abgezogen. Du zahlst also 25 € statt 30 €. Für eine Runde am Wasserpark holst du das Essen am besten erst danach ab.',
    faq: ['Ist das Geburtstagsessen im Brünner Stadl gratis?', 'Nein. Gratis sind die angegebenen Zugaben zur Geburtstagsfeier ab vier Personen. Essen und Getränke darüber hinaus werden normal verrechnet.'],
  },
  {
    code: 1230, name: 'Liesing', key: 'liesing', photo: 'city', short: 'Familienvorteile und Stadtpark',
    modified: '2026-12-27', modifiedLabel: '27. Dezember 2026', freeReviewedOn: '2026-12-27',
    focus: 'Mit Kindern in Atzgersdorf und im Spielpark',
    intro: 'Für einen einzelnen Regentag reicht bei WORLD4KIDS je eine Tageskarte für Kind und Begleitung. Ab Besuch fünf lohnt sich die Monatskarte.',
    headings: ['Kletterkurse und Indoorspielplatz für Familien', 'Ein Samstag in Atzgersdorf ohne Eintritt', 'Was spart ein Geschwisterpaar?'],
    deals: [
      ['Ape Academy: 15 % Geschwisterrabatt', 'Perfektastraße 61/5/1', 'Für die genannten LittleOnes-, Kids- und Teens-Kurse. Ein Kurs bleibt zum Vollpreis, der Rabatt betrifft den günstigeren Geschwisterkurs. Vor der Buchung per E-Mail anfragen; nicht mit anderen Rabatten kombinierbar.', 'https://www.apeacademy.at/hilfe/'],
      ['WORLD4KIDS: Monatskarte für Kind und Begleitung um 80 €', 'Altmannsdorfer Straße 164', 'Für einen gemeinsamen Besuch kosten zwei reguläre Tagestickets in Liesing insgesamt 20 €. Bei fünf Besuchen im Kartenzeitraum sind es 100 € einzeln oder 80 € mit Monatskarte. Vergleiche die aktuellen Besuchszeiten; die Laufzeit endet ohne automatische Verlängerung.', 'https://www.world4kids.at/mitgliedschaften/'],
    ],
    free: [
      ['Stadtpark Atzgersdorf', 'Zwischen Josef-Österreicher-Gasse und dem Carré Atzgersdorf', 'Auf dem früheren Campingplatz Wien Süd können Familien mit unterschiedlich alten Kindern mehrere Stationen kombinieren. Die Kleinen haben einen eigenen Spielbereich. Ältere können im Motorikbereich balancieren, Volleyball spielen oder mit eigenen Schlägern und Ball die Tischtennistische nutzen.', 'https://www.wien.gv.at/freizeit/stadtpark-atzgersdorf'],
      districtMuseum('liesing', 'Liesing', 'Canavesegasse 24', 'Die frühere Knabenvolksschule in Atzgersdorf beherbergt eine Ausstellung zur Eisenbahn im Bezirk und eine Puppensammlung aus dem 20. Jahrhundert. Der Bus 66A hält am Atzgersdorfer Kirchenplatz. Gratis mittwochs und samstags von 9 bis 12 Uhr, außer in Schulferien und an Feiertagen. Die Räume sind nicht barrierefrei erreichbar.'),
    ],
    route: 'Kosten zwei passende Kurse beispielsweise 100 € und 80 €, gilt der Nachlass nur für den zweiten, günstigeren Kurs. 15 % von 80 € sind 12 €. Zusammen wären das 168 € statt 180 €. Das Beispiel zeigt die Berechnung, nicht die Kurspreise.',
    faq: ['Ab wie vielen Besuchen ist die Monatskarte günstiger?', 'Bei vier Besuchen für ein Kind und eine Begleitperson liegen Monatskarte und reguläre Tagestickets gleichauf. Beim fünften gemeinsamen Besuch spart die Monatskarte gegenüber fünf einzelnen Besuchen.'],
  },
].map(guide => ({ ...guide, slug: `${guide.key}-${guide.code}-wien-angebote` }));

export const districtGuideLinks = [
  [1020, 'leopoldstadt-1020-wien-angebote', 'Prater-Gutscheine und Gratis-Tipps'],
  [1070, 'neubau-1070-wien-gratis-guenstig', 'Gratis-Kultur und günstig essen'],
  [1100, 'favoriten-1100-wien-angebote', '1+1-Essen und Gratis-Tipps'],
  [1150, 'rudolfsheim-fuenfhaus-1150-wien-angebote', 'Westbahnhof und Gratis-Ziele'],
  [1220, 'donaustadt-1220-wien-angebote', '1+1-Essen und Alte Donau'],
  ...newDistrictGuides.map(({code, slug, short}) => [code, slug, short]),
].sort(([a], [b]) => a - b);
