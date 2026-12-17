export const districtReviewDay = '2026-12-03';
const museum = 'https://www.bezirksmuseum.at/besuchen/oeffnungszeiten-und-kontakt/';
const parks = code => `https://www.wien.gv.at/freizeit/parks-${code}`;
const zoocard = 'https://www.zoovienna.at/besuch-und-tickets/zoocard/';
const instagram = id => `https://www.instagram.com/p/${id}/`;
const districtMuseum = (name, address, description) => [`Bezirksmuseum ${name}`, address, description, museum];

export const newDistrictGuides = [
  {
    code: 1010, name: 'Innere Stadt', key: 'innere-stadt', photo: 'indian-meal', short: 'Gutscheine und Stadtpark',
    intro: 'Vom Neuen Markt zur Ringstraße: Zwei Einkaufstipps und zwei Orte für eine Pause ohne Eintritt in der Inneren Stadt.',
    deals: [
      ['Vienna Sweets & Gifts: 3+1 auf ausgewählte Produkte', 'Neuer Markt 8a', 'Beim Kauf von drei teilnehmenden Produkten gibt es eines dazu. Die Aktion gilt nur für die ausgewiesene Auswahl und solange der Vorrat reicht. Die Angebotsseite nennt kein fixes Enddatum.', 'https://viennasweets.com/de/offers'],
      ['Ganesha: 10 € Rabatt ab 50 €', 'Eschenbachgasse 4', 'Bis 31. Dezember 2026 bei Konsumation im Restaurant. Ein Gutschein pro Person und Bestellung. Die Seite erwähnt in der Anleitung auch Lieferung, nennt in den Bedingungen aber ausdrücklich den Restaurantbesuch. Einlösung deshalb vor der Bestellung abklären.', 'https://www.gutschein.at/ganesha-restaurant/10-euro-gutschein'],
    ],
    free: [
      ['Stadtpark', 'Zugang etwa am Parkring', 'Für eine Runde am Teich oder zum Johann-Strauss-Denkmal brauchst du kein Ticket. Der Park liegt auf beiden Seiten des Wienflusses; den Zugang am Parkring erreichst du aus dem 1. Bezirk.', 'https://www.wien.gv.at/freizeit/stadtpark'],
      districtMuseum('Innere Stadt', 'Wipplingerstraße 8', 'Das Museum kannst du ohne Eintritt besuchen. Es öffnet nur stundenweise; prüfe vor dem Weg die aktuellen Museumszeiten und Weihnachtspause.'),
    ],
    route: 'Beginne am Neuen Markt und gehe zum Stadtpark, wenn du ohnehin zu Fuß im Zentrum unterwegs bist. Wer zum Bezirksmuseum will, richtet sich zuerst nach dem Öffnungstag. Der Restaurantgutschein lohnt sich nur, wenn eure Bestellung ohnehin den Mindestbetrag erreicht.',
    faq: ['Muss ich für den Stadtpark etwas kaufen?', 'Nein. Der Spaziergang im öffentlichen Park ist kostenlos, unabhängig von den beiden Angeboten in der Innenstadt.'],
  },
  {
    code: 1030, name: 'Landstraße', key: 'landstrasse', photo: 'double-smashburger', short: 'Burger und Schweizergarten',
    reviewedOn: '2026-12-10',
    intro: 'Günstig essen rund um den Rochusmarkt, mit Ermäßigung ins Belvedere 21 oder gratis in den Schweizergarten: Preise, Fristen und Adressen im 3. Bezirk.',
    deals: [
      ['ABBY: Doppel-Smashburger um 9,90 €', 'Landstraßer Hauptstraße 50', 'Der Betreiber nennt den 31. Dezember 2026 als Ende. Bestätigt ist der Burger mit zwei Fleischportionen; Pommes und Getränk sind nicht als Teil des Angebots ausgewiesen.', instagram('DfS8EP4oW02'), ['/blog/abby-smashburger-990-wien-rochusmarkt.html', 'ABBY-Guide']],
      ['Belvedere 21: 8 € statt 12 € für Berechtigte', 'Arsenalstraße 1', 'Beim Quellencheck nennt das Museum 8 € für Studierende unter 26 und Senior:innen ab 65 statt 12 € regulär. Unter 19 Jahren ist der Museumseintritt frei. Nachweis mitnehmen und den tagesaktuellen Preis prüfen. Das gilt für Belvedere 21, nicht für das Obere Belvedere.', 'https://www.belvedere.at/besuch/belvedere-21'],
    ],
    free: [
      ['Schweizergarten', 'Bei der Arsenalstraße', 'Der öffentliche Park ist ein Gratis-Tipp in der Landstraße. Er ist nicht der Skulpturengarten des Belvedere 21: Für diesen nennt das Museum eine Wintersperre bis 15. April 2027.', parks(1030), ['https://www.belvedere.at/das-belvedere/gaerten/skulpturengarten', 'Wintersperre beim Belvedere']],
      districtMuseum('Landstraße', 'Sechskrügelgasse 11', 'Die Bezirksgeschichte kannst du hier ohne Eintritt kennenlernen. Den Besuch nach den veröffentlichten Öffnungszeiten planen; an Feiertagen und in den Ferien können die Türen geschlossen sein.'),
    ],
    route: 'Am Rochusmarkt passen Burger und Bezirksmuseum gut zusammen, wenn das Museum geöffnet ist. Für einen zweiten Stopp kannst du im Schweizergarten spazieren gehen und die Innenausstellung des Belvedere 21 separat besuchen.',
    faq: ['Ist der Skulpturengarten des Belvedere 21 im Winter offen?', 'Nein. Das Belvedere nennt eine Wintersperre bis 15. April 2027. Der benachbarte öffentliche Schweizergarten ist ein eigenes Ziel ohne Museumsticket.'],
  },
  {
    code: 1040, name: 'Wieden', key: 'wieden', photo: 'museum', short: 'Karlsplatz und Gratis-Museen',
    intro: 'Am Karlsplatz geht Wiener Stadtgeschichte auch ohne Ticket. Wo ein Kombiticket oder ein Studierendentarif sinnvoll ist und welche Museen auf der Wieden gratis sind.',
    deals: [
      ['Wien Museum: zwei Sonderausstellungen im Kombiticket um 18 €', 'Karlsplatz 8', 'Das Kombiticket gilt für die beiden vom Museum aktuell ausgewiesenen Sonderausstellungen. Vergleiche mit dem Einzelticket, wenn du nur eine sehen möchtest. Für die Dauerausstellung brauchst du kein Kombiticket.', 'https://www.wienmuseum.at/eintrittspreise'],
      ['Karlskirche: 6 € für Studierende', 'Karlsplatz, Kreuzherrengasse 1', 'Für den touristischen Besuch nennt der Betreiber 9,50 € regulär und 6 € für Studierende. Nimm einen gültigen Nachweis mit. Es geht um Besichtigung samt Aussichtsterrasse, nicht um eine Veranstaltung.', 'https://www.karlskirche.at/besucherinfos/'],
    ],
    free: [
      ['Wien Museum: Dauerausstellung', 'Karlsplatz 8', 'Die Dauerausstellung zur Wiener Stadtgeschichte ist für alle kostenlos. Sonderausstellungen und Führungen sind davon getrennt; die Besucherinfo nennt die aktuellen Öffnungszeiten.', 'https://www.wienmuseum.at/besucherinformation'],
      ['Rauchfangkehrermuseum', 'Klagbaumgasse 4', 'Die Stadt Wien führt das Museum mit freiem Eintritt. Es befindet sich im ehemaligen Tröpferlbad. Prüfe vorab die kurzen Öffnungszeiten des Museums.', 'https://www.wien.gv.at/kultur/gratis-museum'],
    ],
    route: 'Entscheide am Karlsplatz erst nach der kostenlosen Dauerausstellung, ob du noch eine Sonderausstellung sehen möchtest. Die Klagbaumgasse ist ein eigener, kleiner Museumsstopp, den du nach der Öffnungszeit einplanen solltest.',
    faq: ['Was ist am Karlsplatz kostenlos?', 'Die Dauerausstellung des Wien Museums ist gratis. Die beiden Sonderausstellungen im Kombiticket und die touristische Karlskirchen-Besichtigung sind kostenpflichtig.'],
  },
  {
    code: 1050, name: 'Margareten', key: 'margareten', photo: 'kebab', short: 'Kebap, Pasta und Gratis-Ziele',
    reviewedOn: '2026-12-16',
    intro: 'Auf der Wiedner Hauptstraße bekommst du ein Hühner-Kebap mit Getränk online für unter fünf Euro oder Spaghetti Bolognese für unter zehn. Dazu zwei kostenlose Ausflugsziele in Margareten.',
    deals: [
      ['Nur Kebap: Menü mit Getränk', 'Wiedner Hauptstraße 144', 'Im Onlineshop kostet das Menü M7 mit Hühner-Kebap und Getränk nach Wahl 4,68 € statt 5,50 €. Schau vor dem Bestellen auf mögliche Lieferkosten. Der Onlinepreis ist keine Zusage für die Bestellung an der Theke.', 'https://nur-kebap05.at/', ['/blog/guenstig-doener-wien.html', 'Dönerpreise in Wien vergleichen']],
      ['Bäckerei Martini: Spaghetti Bolognese', 'Wiedner Hauptstraße 116', 'Auf der Speisekarte stehen Spaghetti Bolognese um 9,90 €. Das ist ein regulärer Kartenpreis, kein Gutschein. Frag vor Ort, ob die Küche die Pasta noch anbietet.', 'https://martinibackerei.online/', ['/blog/guenstig-essen-wien.html', 'Mehr Gerichte unter 10 €']],
    ],
    free: [
      districtMuseum('Margareten', 'Schönbrunner Straße 54', 'Der Besuch ist kostenlos. Für einen Abstecher nach dem Essen prüfe zuerst die Besuchszeiten; der normale Öffnungstag ist Donnerstag.'),
      ['Bruno-Kreisky-Park', 'Am Margaretengürtel', 'Die öffentliche Grünfläche ist ein Gratis-Stopp beim Margaretengürtel, auch wenn gerade keine Restaurantaktion läuft.', parks(1050)],
    ],
    route: 'Beide Lokale liegen an der Wiedner Hauptstraße. Von der Nummer 144 ist es näher zum Gürtel und zum Bruno-Kreisky-Park. Für einen Besuch im Bezirksmuseum plane dagegen Zeit für den Weg zur Schönbrunner Straße ein.',
    faq: ['Bekomme ich das Kebap-Menü auch vor Ort für 4,68 €?', 'Der Preis steht im Onlineshop von Nur Kebap für das Menü M7. Bei einer Bestellung vor Ort frag zuerst nach dem aktuellen Menüpreis.'],
  },
  {
    code: 1060, name: 'Mariahilf', key: 'mariahilf', photo: 'pizza', short: '1+1-Pizza und Esterházypark',
    intro: 'Pizza zu zweit in der Barnabitengasse, ein Eintrittsvorteil beim Haus des Meeres und zwei kostenlose Stopps abseits der Einkaufsstraße.',
    deals: [
      ['Papa Duck: 1+1 Pizza am Donnerstag', 'Barnabitengasse 1', 'Laut Ankündigung donnerstags bis Ende 2026. Vor dem Bestellen sagen, dass du die Aktion nutzen willst, und nach Pizzasorten und Verfügbarkeit fragen.', instagram('De9jT6GspGW')],
      ['Haus des Meeres: 10 % auf den Tageseintritt mit ZOOcard', 'Fritz-Grünbaum-Platz 1', 'Der Tiergarten Schönbrunn führt das Haus des Meeres als Partner der ZOOcard. Karte vor dem Ticketkauf vorzeigen; der Vorteil betrifft den Tageseintritt, nicht pauschal alle Tickets oder Leistungen.', zoocard],
    ],
    free: [
      ['Esterházypark', 'Beim Fritz-Grünbaum-Platz', 'Die öffentliche Grünfläche rund um den Flakturm kannst du unabhängig von einem Eintritt ins Haus des Meeres besuchen.', parks(1060)],
      districtMuseum('Mariahilf', 'Mollardgasse 8', 'Der Eintritt ins Bezirksmuseum ist frei. Öffnungszeiten und Ferienpause vor dem Weg nachschauen.'),
    ],
    route: 'Starte bei der Neubaugasse und mache den Schlenker über die Barnabitengasse zum Esterházypark. Wenn du drinnen bleiben möchtest, vergleiche zuerst den ZOOcard-Vorteil mit deinem ohnehin geplanten Ticket.',
    faq: ['Ist der Esterházypark nur mit einem Ticket zugänglich?', 'Nein. Der Park ist öffentlich. Der ZOOcard-Rabatt betrifft den kostenpflichtigen Eintritt ins Haus des Meeres.'],
  },
  {
    code: 1080, name: 'Josefstadt', key: 'josefstadt', photo: 'coffee', short: 'Frühkaffee und Theater',
    intro: 'Ein Kaffee vor neun, ein vergünstigter Theaterabend für Berechtigte und zwei kostenlose Ziele in der Josefstadt.',
    deals: [
      ['Café Hummel: Frühkaffee um 2,50 €', 'Josefstädter Straße 66', 'Die Early-Hummel-Aktion läuft Montag bis Freitag von 8 bis 9 Uhr. Prüfe vor Feiertagen den Betrieb; das Zeitfenster ist kein ganztägiger Menüpreis.', 'https://cafehummel.at/early-hummel-aktion/'],
      ['Theater in der Josefstadt: U27-Karten um 7 €', 'Josefstädter Straße 24', 'Für Schüler:innen, Studierende, Lehrlinge sowie Zivil- und Präsenzdiener vor dem 27. Geburtstag. Nach Verfügbarkeit online ab drei Tagen vor der Vorstellung oder Restkarte ab drei Stunden davor; Ausweis vorzeigen. Nicht zu Silvester.', 'https://www.josefstadt.org/service/faq.html'],
    ],
    free: [
      districtMuseum('Josefstadt', 'Schmidgasse 18', 'Freier Eintritt. Regulär Mittwochabend und Sonntagvormittag geöffnet; die Museumsseite nennt auch die gesonderte Weihnachtspause.'),
      ['Schönbornpark', 'Am Hammerlingplatz vorbei Richtung Laudongasse', 'Der öffentliche Park ist ein kurzer Stopp für eine Pause ohne Konsumzwang. Der Parkbesuch hängt nicht von der Theaterkassa ab.', parks(1080)],
    ],
    route: 'Der Kaffee ist ein Tipp für den frühen Arbeitstag, das Theater für einen gesonderten Abend. Für einen Sonntag ohne Ticket gehst du ins Bezirksmuseum, sofern es laut Kalender geöffnet ist, und danach in den Schönbornpark.',
    faq: ['Gilt die 7-€-Karte für alle unter 27?', 'Nein. Das Theater nennt bestimmte Gruppen wie Studierende und Lehrlinge, verlangt einen Nachweis und vergibt die Tickets nach Verfügbarkeit.'],
  },
  {
    code: 1090, name: 'Alsergrund', key: 'alsergrund', photo: 'asian-restaurant', short: 'Franz-Josefs-Bahnhof und Theater',
    intro: 'Ein Restaurantgutschein am Franz-Josefs-Bahnhof, Kultur zu ermäßigtem Preis und ein kostenloser Abstecher in die Währinger Straße.',
    deals: [
      ['Helloworld: 20 % mit Online-Reservierung', 'Spitalgasse 1A', 'Am 17. Dezember geprüft: Für Besuche vom 28. Dezember 2026 bis 9. Jänner 2027: Speisen und Getränke à la carte, Mittagsmenüs ausgeschlossen. Online über die Restaurantwebsite reservieren und Feiertagsöffnung bestätigen.', 'https://www.instagram.com/p/DhA6m1WFJUc/', ['/blog/helloworld-wien-20-prozent-online-reservierung.html', 'Reservierungsweg und Preisvergleich']],
      ['Hitomi Francis: 10 € Rabatt ab 40 €', 'Julius-Tandler-Platz 3', 'Bis 31. Dezember 2026 für Konsumation im Restaurant. Den Gutschein am Handy vor dem Bestellen vorzeigen. Das Angebot ist nicht mit der Hitomi-Aktion am Naschmarkt gleichzusetzen.', 'https://www.gutschein.at/hitomi-wok-und-grill/10-euro-gutschein'],
      ['Schubert Theater: 18 € statt 27,50 € für Berechtigte', 'Währinger Straße 46', 'Der ermäßigte Tarif gilt etwa mit Ö1 intro oder für Schüler:innen und Studierende unter 27 mit Nachweis. Die veröffentlichten Preise betreffen Eigenproduktionen; Gastspiele und andere Sondertermine können abweichen.', 'https://schuberttheater.at/preise-gutscheine-und-abonnements/'],
    ],
    free: [
      districtMuseum('Alsergrund', 'Währinger Straße 43', 'Freier Eintritt zur Bezirksgeschichte. Prüfe vorab die Öffnungstage sowie die Hinweise zu Feiertagen.'),
      ['Arne-Karlsson-Park', 'Bei der Währinger Straße und Spitalgasse', 'Der Park liegt nahe Bezirksmuseum und Theater. Für den Aufenthalt in der öffentlichen Grünanlage fallen keine Eintrittskosten an.', parks(1090)],
    ],
    route: 'Das Schubert Theater und der Arne-Karlsson-Park liegen einander gegenüber. Das Museum lässt sich gut dazunehmen, wenn es geöffnet ist. Wer lieber essen geht, plant den Gutschein separat am Franz-Josefs-Bahnhof ein.',
    faq: ['Ist der Hitomi-Gutschein in jeder Filiale einlösbar?', 'Hier ist der Gutschein für Hitomi Francis am Julius-Tandler-Platz gemeint. Bedingungen anderer Standorte können abweichen.'],
  },
  {
    code: 1110, name: 'Simmering', key: 'simmering', photo: 'restaurant-buffet', short: 'Geburtstagsbuffet und 1+1-Kino',
    intro: 'Geburtstag beim Buffet, Kino zu zweit im Gasometer und zwei kostenlose Ziele mit Platz für einen Spaziergang oder Museumsbesuch.',
    deals: [
      ['Watertuin: gratis Buffet für Geburtstagsgäste', 'Etrichstraße 23', 'Das Geburtstagskind isst und trinkt laut Anbieter mit mindestens einer voll zahlenden erwachsenen Begleitperson gratis. Reservierung und Geburtstagsnachweis einplanen. Es gilt der Geburtstag selbst; für Dienstagsgeburtstage nennt Watertuin Mittwoch oder Donnerstag als Ersatz.', 'https://www.watertuin.at/aktionen', ['/blog/geburtstag-gratis-wien.html#adressen', 'Geburtstagsguide']],
      ['Megaplex Gasometer: 1+1-Kinotickets am Dienstag', 'Guglgasse 11', 'Mit Magenta Moments und einem Vollpreisticket. QR-Code vor dem Kauf an der Kassa zeigen. Sondervorstellungen und Kombinationen sind ausgeschlossen; mögliche Zuschläge beim Kino prüfen.', 'https://www.megaplex.at/inhalt/magenta-moments'],
    ],
    free: [
      ['Wiener Zentralfriedhof', 'Tor 2, Simmeringer Hauptstraße 234', 'Der Fußbesuch auf dem Friedhof ist gratis. Von November bis Februar öffnet der Haupteingang von 8 bis 17 Uhr. Führungen und andere Leistungen sind nicht Teil des Gratis-Tipps.', 'https://www.friedhoefewien.at/visit-vienna-central-cemetery'],
      districtMuseum('Simmering', 'Enkplatz 2', 'Der Museumsbesuch ist gratis. Freitag und einzelne Sonntage sind reguläre Öffnungstage; die Ferienpause und Feiertage vorab prüfen.'),
    ],
    route: 'Plane Zentralfriedhof und Enkplatz am besten tagsüber. Zum Dienstagkino fährst du separat zum Gasometer. Buffet und Kino liegen nicht nebeneinander, und keines der Angebote gilt allein wegen der Postleitzahl.',
    faq: ['Was muss ich für das Gratis-Geburtstagsbuffet beachten?', 'Der Anbieter verlangt eine Reservierung und mindestens eine voll zahlende erwachsene Begleitperson. Die Sonderregel für Dienstagsgeburtstage steht auf der Aktionsseite.'],
  },
  {
    code: 1120, name: 'Meidling', key: 'meidling', photo: 'pizza-alternative', short: 'Pizza und Theaterkarten',
    intro: 'Pizza in Hetzendorf, günstigere Karten fürs WERK X und kostenlose Abstecher zwischen Längenfeldgasse und Theresienbad.',
    deals: [
      ['M2 La Romana: Pizza ab 8,50 € im Dezember', 'Hetzendorfer Straße 80', 'Für Dezember 2026 nennt der Betreiber klassische Pizzen ab 8,50 € und Spezialpizzen um 11,50 €. Bei Bestellung über einen Lieferdienst vorher Preise und Gebühren prüfen.', instagram('DgMwmvoOI77')],
      ['WERK X: Frühbucherkarte um 16 € statt 20 €', 'Oswaldgasse 35A', 'Der Preisvergleich gilt für reguläre Vorstellungen zum Normaltarif. Verfügbarkeit und Frühbucherfrist im Spielplan prüfen. Premieren, andere Spielorte und Sonderveranstaltungen können abweichen.', 'https://werk-x.at/spielplan-karten/karteninfo/'],
    ],
    free: [
      districtMuseum('Meidling', 'Längenfeldgasse 13–15', 'Bezirksgeschichte ohne Eintritt. Schau für Mittwoch oder Sonntag nach den regulären Zeiten und den Ausnahmen in den Ferien.'),
      ['Theresienbadpark', 'Bei der Hufelandgasse', 'Der öffentliche Park ist vom kostenpflichtigen Theresienbad zu unterscheiden. Für eine Runde im Park brauchst du keine Badekarte.', parks(1120)],
    ],
    route: 'Kombiniere an einem Vormittag Bezirksmuseum und Theresienbadpark. Pizza in Hetzendorf und eine Vorstellung in der Oswaldgasse funktionieren als eigene Abendplanung: Buche das Theater früh genug für den Tarif.',
    faq: ['Kostet jede Pizza 8,50 €?', 'Nein. 8,50 € ist der Einstiegspreis für klassische Pizzen laut Dezember-Angebot. Spezialpizzen sind in der Ankündigung mit 11,50 € angegeben.'],
  },
  {
    code: 1130, name: 'Hietzing', key: 'hietzing', photo: 'riesenrad', short: 'Schönbrunn und Zoo-Vorteile',
    intro: 'Schlosspark und Bezirksmuseum ohne Eintritt, dazu zwei unterschiedliche Sparmöglichkeiten für einen geplanten Besuch im Tiergarten Schönbrunn.',
    deals: [
      ['Tiergarten und Riesenrad: Kombiticket um 35 €', 'Tiergarten Schönbrunn, Maxingstraße 13b', 'Preis pro erwachsene Person. Beide Attraktionen sind ab Kauf je einmal innerhalb eines Jahres besuchbar. Das Riesenrad liegt im Prater und muss nicht am selben Tag besucht werden.', 'https://www.zoovienna.at/besuch-und-tickets/kombitickets/'],
      ['10 % in ausgewählten Zoo-Lokalen mit ZOOcard', 'Tiergarten Schönbrunn, Maxingstraße 13b', 'Die ZOOcard bietet einen Gastro-Vorteil in den offiziell genannten Lokalen, etwa im Kaiserpavillon oder in der ORANG.erie. Ausnahmen für Sonderveranstaltungen beachten. Der Restaurantvorteil schließt keinen Eintritt in den Zoo ein.', zoocard],
    ],
    free: [
      ['Schönbrunner Schlosspark', 'Zum Beispiel über das Hietzinger Tor', 'Die normalen Parkwege sind gratis. Im Winter schließt der Park früher; Sondergärten, Gloriette-Terrasse, Schloss und Tiergarten haben eigene Zutrittsregeln.', 'https://www.schoenbrunn.at/besucher-informationen/oeffnungszeiten'],
      districtMuseum('Hietzing', 'Am Platz 2', 'Kleines Bezirksmuseum mit freiem Eintritt. Vorher die Zeiten für Mittwoch und Samstag sowie die Ferienausnahmen nachsehen.'),
    ],
    route: 'Vom Hietzinger Tor kannst du den Schlosspark erkunden, ohne zum Zoo abzubiegen. Wenn du den Tiergarten und ohnehin auch das Riesenrad besuchen möchtest, vergleiche das Kombiticket mit deinen beiden Einzelpreisen.',
    faq: ['Ist der Schlosspark gratis, auch ohne Zoo-Ticket?', 'Ja, die regulären Parkwege sind kostenlos. Kostenpflichtige Attraktionen und Sonderbereiche sind nicht eingeschlossen.'],
  },
  {
    code: 1140, name: 'Penzing', key: 'penzing', photo: 'cinema', short: 'Kino, Technik und Dehnepark',
    intro: 'Kino zu zweit im Auhof Center, ein Museumsvorteil an der äußeren Mariahilfer Straße und zwei kostenlose Ziele in Penzing.',
    deals: [
      ['Cineplexx Auhof: 1+1 beim Drei KinoDonnerstag', 'Albert-Schweitzer-Gasse 6', 'Die Filiale steht auf der Liste von Drei. Den KinoDonnerstag-Code vor dem Kauf an der Kassa einlösen. Das zweite Ticket gehört zu einem bezahlten Ticket; Ausnahmen und Zuschläge laut Aktionsbedingungen beachten.', 'https://www.drei.at/de/dreiplus/ersparnisse/kinodonnerstag/liste-der-kinos.html', ['/blog/kinodonnerstag-wien-drei.html', 'KinoDonnerstag-Guide']],
      ['Technisches Museum: 20 % Ermäßigung für Berechtigte', 'Mariahilfer Straße 212', 'Der reguläre Tageseintritt kostet 18 €. Das Museum nennt 20 % Rabatt an der Kassa etwa mit Vienna City Card, KlimaTicket oder Ö1 Club. Nachweis vorzeigen und Kombinierbarkeit beim Ticketkauf prüfen.', 'https://www.technischesmuseum.at/tickets'],
    ],
    free: [
      ['Dehnepark', 'Zwischen Dehnegasse, Rosentalgasse und Heschweg', 'Der öffentliche Erholungspark bietet einen Waldspielplatz, Wiesen und Wege am Teich. Bei Sturm sowie abseits der ausgewiesenen Wege gelten die Hinweise der Stadt.', 'https://www.wien.gv.at/freizeit/naherholungsgebiet-dehnepark'],
      districtMuseum('Penzing', 'Penzinger Straße 59', 'Eintritt frei. Kontrolliere die Zeiten vor dem Besuch, besonders an Feiertagen und in Schulferien.'),
    ],
    route: 'Technisches Museum und Bezirksmuseum liegen im östlichen Abschnitt des Bezirks. Auhof und Dehnepark sind andere Ziele: Entscheide zuerst, ob du ins Kino möchtest oder den Tag ohne Ticket draußen verbringst.',
    faq: ['Kann ich den Drei-Code in jedem Kino verwenden?', 'Nein. Die teilnehmenden Kinos stehen in der offiziellen Liste. In diesem Guide ist das Cineplexx Auhof gemeint.'],
  },
  {
    code: 1160, name: 'Ottakring', key: 'ottakring', photo: 'thermal', short: 'Frühschwimmen und Brunnenmarkt',
    intro: 'Frühschwimmen um 2,60 €, eine rabattierte Brauereiführung und zwei kostenlose Stopps rund um den Brunnenmarkt.',
    deals: [
      ['Ottakringer Bad: Frühschwimmen um 2,60 €', 'Johann-Staud-Straße 11', 'Nur in der Schwimmhalle und im veröffentlichten Frühfenster: Dienstag, Donnerstag und Freitag von 6:45 bis 7:50 Uhr im aktuellen Winterplan. Mit Onlinekauf oder Wertkarte einplanen, Feiertagsplan prüfen.', 'https://www.wien.gv.at/freizeit/ottakringer-bad'],
      ['Ottakringer Brauerei: 30 % auf die Führung', 'Ottakringer Straße 95', 'Mit gültiger Vienna City Card, beim Buchen den genannten Code VCC30 verwenden und Karte mitnehmen. Der Vorteil gilt für die ausgewiesene Führung, nicht pauschal für Getränke oder Veranstaltungen.', 'https://www.wien.info/de/sehen-erleben/wien-entdecken/geheimtipps/ottakringer-brauerei-354800'],
    ],
    free: [
      ['Brunnenmarkt und Yppenplatz', 'Brunnengasse bis Yppenplatz', 'Durch Wiens Marktgassen schlendern kostet keinen Eintritt. An Marktständen bezahlst du natürlich für Einkäufe; die Öffnungszeiten der einzelnen Stände können variieren.', 'https://www.wien.gv.at/freizeit/brunnenmarkt-yppenplatz-1160'],
      districtMuseum('Ottakring', 'Richard-Wagner-Platz 19b, Eingang Hasnerstraße', 'Gratis ins Bezirksmuseum. Regulär Donnerstag und Sonntag geöffnet; den aktuellen Kalender und Ferienausnahmen prüfen.'),
    ],
    route: 'Im Schwimmbad ist die Uhrzeit der entscheidende Teil des Angebots. Wer ausschlafen will, wählt eine Runde über den Brunnenmarkt und plant die Brauereiführung nur mit passender Buchung und Vorteilskarte.',
    faq: ['Gilt der Frühschwimm-Tarif auch nach 7:50 Uhr?', 'Nein. Er gilt im angegebenen Frühzeitfenster in der Schwimmhalle. Für andere Zeiten listet das Bad separate Tarife.'],
  },
  {
    code: 1170, name: 'Hernals', key: 'hernals', photo: 'burger', short: 'Burgerangebote und Wienerwald',
    intro: 'Zwei Burger-Angebote auf unterschiedlichen Wegen und zwei Gratis-Tipps von Alt-Hernals bis Neuwaldegg.',
    deals: [
      ['Burgermanufaktur: drei ausgewählte Hamburger um 17,34 €', 'Hernalser Hauptstraße 149', 'Laut Betreiber bei Onlinebestellung der ausgewiesenen Aktion. Schau im Warenkorb nach den teilnehmenden Burgern und allfälligen Bestell- oder Lieferkosten; kein öffentlich bestätigtes Enddatum.', 'https://www.instagram.com/reel/DgFPuNaRrFg/', ['/blog/burgermanufaktur-3-hamburger-wien-hernals.html', 'Burgermanufaktur-Guide']],
      ['Burger King Elterleinplatz: Crispy Chicken 1+1', 'Elterleinplatz 8', 'Bis 31. Dezember 2026 in teilnehmenden Restaurants. Gutschein mobil an der Kassa vor dem Bestellen zeigen; das Angebot betrifft Crispy Chicken, nicht beliebige Burger oder Menüs.', 'https://www.gutschein.at/burger-king/1-plus-1-crispy-chicken-gratis'],
    ],
    free: [
      ['Schwarzenbergpark', 'Bei der Neuwaldegger Straße', 'Öffentliches Erholungsgebiet im Wienerwald mit Wiesen, Wegen und Schwarzenbergallee. Bei Sturm und winterlichem Wetter die Hinweise der Stadt beachten.', 'https://www.wien.gv.at/freizeit/naherholungsgebiet-schwarzenbergpark'],
      districtMuseum('Hernals', 'Hernalser Hauptstraße 72–74', 'Besuch ohne Eintritt. Die kurzen Öffnungszeiten und die Feiertags- und Ferienpausen stehen beim Museum.'),
    ],
    route: 'Für eine Runde in Neuwaldegg nimm den Schwarzenbergpark als eigenes Ziel. Rund um den Elterleinplatz lassen sich Museum und Burgerstopp verbinden, solange die Einlösebedingungen und Museumszeiten passen.',
    faq: ['Kann ich beide Burgeraktionen vor Ort vorzeigen?', 'Nein. Die Burgermanufaktur bewirbt die Aktion zur Onlinebestellung. Für den Burger-King-Gutschein ist der mobile Nachweis an der teilnehmenden Kassa vorgesehen.'],
  },
  {
    code: 1190, name: 'Döbling', key: 'doebling', photo: 'museum', short: 'Musikmuseen und Kahlenberg',
    intro: 'Musikgeschichte in Heiligenstadt und Oberdöbling, dazu zwei kostenlose Pausen im Grünen im 19. Bezirk.',
    deals: [
      ['House of Strauss: 20 % mit Vienna City Card', 'Döblinger Hauptstraße 76', 'Der offizielle Vorteil nutzt den Code VCC20 auf das ausgewiesene Ticket. Eine gültige Vienna City Card mitnehmen. Die Ermäßigung gilt nicht automatisch für Konzerte oder Gastronomie.', 'https://www.wien.info/de/kunst-kultur/musik-buehne/klassik/house-of-strauss-436060'],
      ['Beethoven Museum: 7 € ermäßigt statt 9 €', 'Probusgasse 6', 'Der günstigere Eintritt gilt mit Nachweis, etwa für berechtigte Studierende oder mit Vienna City Card. Unter 19 und am ersten Sonntag des Monats ist der Besuch laut Museum kostenlos.', 'https://www.wienmuseum.at/beethoven_museum'],
    ],
    free: [
      ['Aussicht am Kahlenberg', 'Öffentliche Aussichtsterrasse am Kahlenberg', 'Für den Blick über die Stadt und die Donau brauchst du kein Ticket. Die Aussicht hängt vom Wetter ab; Gastronomie und Anreise sind nicht Teil des Gratis-Tipps.', 'https://www.wien.info/de/sehen-erleben/top-picks-aussichtspunkte-wien-361604'],
      ['Heiligenstädter Park', 'In Heiligenstadt', 'Der öffentliche Park ist das kürzere Gratis-Ziel nach einem Museumsbesuch in Heiligenstadt. Für die Wege auf der Grünanlage gibt es keine Eintrittskassa.', parks(1190)],
    ],
    route: 'Das Beethoven Museum und der Heiligenstädter Park lassen sich an einem Nachmittag verbinden. Für den Kahlenberg ist bei gutem Wetter mehr Zeit sinnvoll. Den Strauss-Rabatt nur einplanen, wenn die City Card schon vorhanden ist oder sich auch sonst lohnt.',
    faq: ['Wann ist das Beethoven Museum gratis?', 'Laut Museum zahlen unter 19-Jährige und Besucher:innen am ersten Sonntag im Monat keinen Eintritt. An anderen Tagen gilt der reguläre oder ermäßigte Preis.'],
  },
  {
    code: 1200, name: 'Brigittenau', key: 'brigittenau', photo: 'cinema', short: 'Kino und Minigolf am Handelskai',
    reviewedOn: '2026-12-16',
    intro: 'In der Millennium City gibt es donnerstags einen Kinovorteil mit Drei und für Kinder mit Clubkarte eine Gratisrunde Minigolf. Zwei Parks am Handelskai kannst du ohne Mitgliedschaft besuchen.',
    deals: [
      ['Cineplexx Millennium City: Drei KinoDonnerstag', 'Wehlistraße 66', 'Mit berechtigtem Drei Handyvertrag bekommst du donnerstags zwei Tickets zum Preis von einem plus Zuschlag für die zweite Karte. Ab Mittwoch Plätze reservieren, den SMS-Code an der Kinokassa zeigen und dort bezahlen.', 'https://www.drei.at/de/dreiplus/ersparnisse/kinodonnerstag/liste-der-kinos.html', ['/blog/kinodonnerstag-wien-drei.html', 'SMS-Code, Zuschläge und Reservierung']],
      ['CUBE: eine Gratisrunde Indoor-Minigolf für Clubkinder', 'Millennium City, Handelskai 94–96', 'Für Kinder mit LENNI Kids Club Karte. Unter zehn Jahren nur in Begleitung eines Erwachsenen. Der Flyer verspricht das Spiel für das Kind, nicht für die Begleitung; Bedingungen und freie Bahnen vor Ort prüfen.', 'https://millennium-city.at/wp-content/uploads/2025/12/MC25_Lenni-Kids-Club_Flyer-A4_RZ-Web.pdf#page=2'],
    ],
    free: [
      ['Allerheiligenpark', 'Bei der Allerheiligengasse', 'Die öffentliche Grünanlage liegt unweit vom Handelskai und ist ein Ziel ohne Einkaufs- oder Clubkarte.', parks(1200)],
      ['Parkanlage Friedrich-Engels-Platz', 'Friedrich-Engels-Platz', 'Ein zweiter öffentlicher Park im 20. Bezirk, unabhängig von Shoppingcenter und Kino. Aktuelle örtliche Hinweise beachten.', parks(1200)],
    ],
    route: 'Vom Bahnhof Handelskai kommst du direkt zur Millennium City. Für einen Spaziergang vor dem Film bietet sich der Allerheiligenpark an. Plane für den Rückweg genug Zeit ein, damit deine Reservierung an der Kassa noch gilt.',
    faq: ['Ist Minigolf auch für Erwachsene gratis?', 'Der ausgewiesene Vorteil gilt für Kinder mit LENNI Kids Club Karte. Eine kostenlose Runde für Erwachsene ist nicht in den Bedingungen zugesagt.'],
  },
  {
    code: 1210, name: 'Floridsdorf', key: 'floridsdorf', photo: 'indian-meal', short: 'Abholrabatt, Geburtstag und Wasserpark',
    reviewedOn: '2026-12-16',
    intro: 'Indisches Essen zum Abholen, eine Geburtstagstorte für die Feier im Gasthaus und zwei Ziele ohne Eintritt in Floridsdorf.',
    deals: [
      ['Haveli Express: 20 % auf Speisen bei Abholung', 'Brünner Straße 76/3', 'Bis 31. Dezember 2026 gibt es bei Selbstabholung 20 % auf Speisen. Getränke, Mittagsaktionen und andere Angebote sind ausgenommen. Der Nachlass gilt nicht für Lieferungen.', 'https://www.haveli-express.at/', ['/blog/haveli-express-20-prozent-abholung-wien-floridsdorf.html', 'Abholrabatt und Ausnahmen']],
      ['XXL Brünner Stadl: Geburtstagstorte ab vier Personen', 'Brünner Straße 44', 'Wer hier ab vier Personen Geburtstag feiert, bekommt eine Torte mit Wunderkerzen und die Tischdekoration gratis dazu. Melde die Feier bei der Reservierung an. Das Essen für die Gäste ist nicht in der Zugabe enthalten.', 'https://www.derstadl.at/'],
    ],
    free: [
      ['Floridsdorfer Wasserpark', 'Bei der Oberen Alten Donau', 'Öffentlicher Park mit Brücken und Wegen am Wasser. Für den Spaziergang sind weder Eintritt noch Ausrüstung erforderlich.', 'https://www.wien.gv.at/freizeit/floridsdorf-wasserpark'],
      districtMuseum('Floridsdorf', 'Prager Straße 33', 'Gratis zur Bezirksgeschichte. Vor dem Besuch am Dienstag oder Sonntag die Öffnungszeiten und möglichen Pausen kontrollieren.'),
    ],
    route: 'Museum und Wasserpark eignen sich für eine eigene Runde rund um Floridsdorf. An der Brünner Straße kannst du danach bei Haveli Express Essen abholen. Für eine Geburtstagsrunde im Stadl reservierst du am besten vorab.',
    faq: ['Ist das Geburtstagsessen im Brünner Stadl gratis?', 'Nein. Gratis sind die angegebenen Zugaben zur Geburtstagsfeier ab vier Personen. Essen und Getränke darüber hinaus werden normal verrechnet.'],
  },
  {
    code: 1230, name: 'Liesing', key: 'liesing', photo: 'city', short: 'Familienvorteile und Stadtpark',
    intro: 'Zwei Sparmöglichkeiten für Familien, die in Liesing regelmäßig klettern oder spielen, plus ein Stadtpark und ein kostenloses Bezirksmuseum.',
    deals: [
      ['Ape Academy: 15 % Geschwisterrabatt', 'Perfektastraße 61/5/1', 'Für die genannten LittleOnes-, Kids- und Teens-Kurse. Ein Kurs bleibt zum Vollpreis, der Rabatt betrifft den günstigeren Geschwisterkurs. Vor der Buchung per E-Mail anfragen; nicht mit anderen Rabatten kombinierbar.', 'https://www.apeacademy.at/hilfe/'],
      ['WORLD4KIDS: Monatskarte für Kind und Begleitung um 80 €', 'Altmannsdorfer Straße 164', 'Für einen gemeinsamen Besuch kosten zwei reguläre Tagestickets in Liesing insgesamt 20 €. Bei fünf Besuchen im Kartenzeitraum sind es 100 € einzeln oder 80 € mit Monatskarte. Vergleiche die aktuellen Besuchszeiten; die Laufzeit endet ohne automatische Verlängerung.', 'https://www.world4kids.at/mitgliedschaften/'],
    ],
    free: [
      ['Stadtpark Atzgersdorf', 'Zwischen Josef-Österreicher-Gasse und dem Carré Atzgersdorf', 'Die öffentliche Grünanlage bietet Liegeflächen und Wege. Für eine Pause im Stadtpark ist keine Mitgliedschaft nötig.', 'https://www.wien.gv.at/freizeit/stadtpark-atzgersdorf'],
      districtMuseum('Liesing', 'Canavesegasse 24', 'Kostenloser Einblick in Atzgersdorf und die übrigen Bezirksteile. Vor einem Samstagsbesuch aktuelle Museumszeiten und Ferienpausen nachschlagen.'),
    ],
    route: 'Park und Bezirksmuseum kannst du auf einer Runde durch Atzgersdorf verbinden. Beim Indoorspielplatz lohnt sich die Monatskarte erst bei wiederholten Besuchen; für einen einzelnen Regentag reicht ein Tagesticket.',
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
