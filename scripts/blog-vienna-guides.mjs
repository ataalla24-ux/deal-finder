import { blogVisual } from './blog-visuals.mjs';

// Keep the original URLs and publication date for the first Vienna guides.
// These are editorial snapshots, not a live inventory or a list of redeemed coupons.
export const viennaGuides = [
  {
    modified: '2026-12-29', dealPage: true,
    slug: 'gratis-essen-wien', topic: 'essen', eyebrow: 'Lebensmittel und Geburtstagsessen',
    title: 'Gratis essen in Wien mit und ohne Begleitung',
    meta: 'Lebensmittel in Ottakring, ein Geburtstagsgeschenk für Kinder und Buffet in Simmering. Wo du ohne Einkauf auskommst und wann jemand mitzahlen muss.',
    intro: 'Wenn du allein unterwegs bist und nichts kaufen möchtest, kannst du in der VHS Ottakring Lebensmittel mitnehmen. Der Kühlschrank kann aber leer sein. Für ein planbares Geburtstagsessen gelten andere Bedingungen.',
    sections: [
      ['fairteiler', 'Lebensmittel am Ludo-Hartmann-Platz mitnehmen', `<p>Am <strong>Ludo-Hartmann-Platz 7, 1160 Wien</strong>, steht im ersten Stock der Volkshochschule neben dem Kundenservice ein öffentlicher Kühlschrank. Alle dürfen daraus etwas mitnehmen. Was gerade da ist, hängt davon ab, was andere vorbeigebracht haben. Eine fertige Mahlzeit lässt sich dort nicht reservieren.</p>
        <p>Die <a href="https://www.wien.gv.at/ottakring/fairteiler-kuehlschrank-vhs" rel="noopener">Stadt Wien nennt für den Fairteiler</a> Montag bis Freitag von 8 bis 21:30 Uhr. Die <a href="https://www.vhs.at/de/e/ottakring/kontakt" rel="noopener">VHS veröffentlicht kürzere Servicezeiten</a> und weist auf Ferienpausen hin. Wenn du extra hinfährst, frag unter <a href="tel:+43189174116000">01 891 74 116 000</a>, ob das Haus offen ist. Von der Haltestelle Brunnengasse der Linie 46 sind es laut VHS rund 350 Meter.</p>`],
      ['geburtstag', 'Ein Riesen-Salzstangerl für Kinder unter zwölf', `<p>Bei Geier bekommen Geburtstagskinder unter zwölf Jahren ein Riesen-Salzstangerl geschenkt. Gib die <a href="https://www.geier.at/de-de/service/geburtstag-salzstangerl.html" rel="noopener">Anmeldung der Bäckerei</a> einige Tage vorher in der gewünschten Filiale ab. Vereinbare gleich, wann ihr das Gebäck am Geburtstag abholen könnt. Für einen spontanen Besuch am selben Tag ist die Vorbestellung zu spät.</p>`],
      ['familie', 'Wann isst ein Kind bei IKEA gratis?', `<p data-valid-through="2027-01-09T23:59:59+01:00">Bis 9. Jänner 2027 bekommt ein Kind bis zwölf Jahre im Schwedischen Restaurant einen Kinderteller gratis, wenn ein erwachsenes IKEA Family Mitglied ein warmes Hauptgericht ab 4,99 € bestellt. Bei zwei Kindern und nur einem berechtigten Erwachsenen bleibt der zweite Kinderteller kostenpflichtig. Hier findet ihr die <a href="ikea-kindermenue-gratis-family-wien.html">Bedingungen und ein Rechenbeispiel für vier Personen</a>. Die Aktion gilt, solange der Vorrat reicht.</p>`],
      ['buffet', 'Was ihr bei Watertuin zu zweit bezahlt', `<p>In der <strong>Etrichstraße 23, 1110 Wien</strong>, sind Essen und Getränke für das Geburtstagskind gratis. Ihr müsst reservieren und mindestens eine erwachsene Begleitperson zahlt den regulären Vollpreis. Als Paar plant ihr also ein bezahltes Buffet ein. Im <a href="geburtstag-gratis-wien.html#watertuin-kosten">Preisvergleich für Watertuin</a> seht ihr die Kosten für zwei oder vier Erwachsene. Bringt einen Geburtstagsnachweis mit.</p>
        <p>Nach den <a href="https://www.watertuin.at/aktionen" rel="noopener">Geburtstagsregeln von Watertuin</a> gilt der Geburtstag selbst. Fällt er auf einen Dienstag, dürft ihr auf den unmittelbar folgenden Mittwoch oder Donnerstag ausweichen. Ein beliebiges Wochenende danach ist von dieser Ausnahme nicht gedeckt.</p>`],
    ],
    faqs: [['Kann ich die Lebensmittel in Ottakring vorab online auswählen?', 'Der Fairteiler ist ein frei zugänglicher Kühlschrank im Gebäude. Wer gezielt eine angebotene Auswahl abholen möchte, kann stattdessen bei Foodsharing nach einem Essenskorb suchen und eine Übergabe vereinbaren.']],
    related: [['So vereinbarst du die Abholung eines Essenskorbs', 'foodsharing-wien-gratis-lebensmittel.html'], ['Geburtstagstermine berechnen', 'geburtstag-gratis-wien.html#terminplaner'], ['Mittagessen unter 10 €', 'guenstig-essen-wien.html#mittagessen-unter-10']],
  },
  {
    modified: '2026-12-29', dealPage: true,
    slug: 'gratis-kaffee-wien', topic: 'kaffee', eyebrow: 'Kaffee und Heißgetränke',
    title: 'Gratis Kaffee in Wien mit Kundenkarte, App oder Sammelpass',
    meta: 'Wo du in Wien mit IKEA Family oder der jö App Kaffee bekommst, wie der Ströck-Sammelpass funktioniert und wann du im Napoleon Punkte brauchst.',
    intro: 'Für eine einzelne Tasse reicht in Wien Nord die IKEA Family Karte. Holst du dir ohnehin regelmäßig Kaffee in einer Ströck-Filiale, kannst du dir das zehnte Heißgetränk schenken lassen.',
    sections: [
      ['ikea', 'Ein Heißgetränk in der Donaustadt', `<p>Geh bei <a href="https://www.ikea.com/at/de/stores/wien-nord/" rel="noopener">IKEA Wien Nord</a>, <strong>Sverigestraße 1A, 1220 Wien</strong>, ins Restaurant. Zeig deine IKEA Family Karte an der Kassa. Du kannst bei jedem Besuch zwischen Kaffee, Tee und heißer Schokolade wählen. Für das Getränk nennt IKEA keinen Mindesteinkauf.</p>
        <p><strong>Am Westbahnhof gilt dieser Vorteil nicht.</strong> IKEA schließt den Standort in den <a href="https://www.ikea.com/at/de/ikea-family/benefits/" rel="noopener">Bedingungen für das Heißgetränk</a> ausdrücklich aus. Wenn du ohnehin in Wien Nord einkaufst, schau für deine Pause auf die Restaurantzeiten der Filiale.</p>`],
      ['app', 'Einmal probieren oder Punkte einlösen?', `
        <p data-valid-through="2027-01-31T23:59:59+01:00">Bei <a href="gratis-omv-kaffee.html">OMV VIVA</a> kannst du mit der jö App bis 31. Jänner 2027 drei Wintersorten je einmal kostenlos probieren. Das ergibt bis zu drei Getränke, wenn du jede Sorte einmal wählst. Schau vor dem Bestellen nach, welche Sorte in deiner App noch verfügbar ist und ob die Station teilnimmt.</p>
        <p>Im <a href="napoleon-gratis-kaffee-querfeld-bonusclub-wien.html">Gasthaus Napoleon am Kagraner Platz</a> gibt es im Querfeld Bonusclub Kaffee gegen Punkte. Prüfe, ob dir die App zusätzlich einen persönlichen Gratiskaffee anzeigt. Wer nur die regulären Prämien sieht, braucht dafür bereits ein Punkteguthaben.</p>`],
      ['sammelpass', 'Was auf dem Ströck-Kassabon steht', `<p>Lass den <a href="https://stroeck.at/neuigkeiten/der-stroeck-kaffeesammelpass/" rel="noopener">Kaffeesammelpass von Ströck</a> beim Bestellen scannen. In Filialen mit Kaffeeausschank gibt es für jedes teilnehmende bezahlte Heißgetränk einen Punkt. Auch Tee und heiße Schokolade zählen. Andere Aktionen lassen sich damit nicht kombinieren.</p>
        <p>Schau nach dem Einkauf auf den Bon. Stehen dort neun Punkte, ist das nächste teilnehmende Heißgetränk gratis. Hast du fünf Punkte auf einer und vier auf einer anderen Karte, reicht das noch nicht. Du kannst die Karte weitergeben, die Punkte lassen sich aber nicht zusammenlegen. Nach einem Jahr ohne Heißgetränk verfällt der Pass.</p>`],
      ['rechnung', 'Was kostet die Tasse im Schnitt?', `<p>Angenommen, du bestellst zehnmal dasselbe Getränk zum Beispielpreis von 3 €. Mit dem Sammelpass zahlst du neunmal 3 €, also 27 € für zehn Tassen. Das sind 2,70 € pro Tasse. Wenn du erst acht Getränke gekauft hast, musst du noch eines bezahlen, bevor du den Vorteil nutzen kannst.</p>`],
    ],
    faqs: [['Kann ich statt Kaffee eine heiße Schokolade nehmen?', 'Ja. Bei IKEA Family gehört heiße Schokolade zur Auswahl. Auch Ströck führt sie in der Liste der teilnehmenden Getränke. Dort kann das Sortiment je nach Filiale variieren.']],
    related: [['Filialen und Einlösung bei IKEA', 'gratis-heissgetraenk-ikea-wien.html'], ['Frühstück mit und ohne Kaffee vergleichen', 'guenstig-fruehstuecken-wien.html'], ['Frühkaffee in der Josefstadt', 'josefstadt-1080-wien-angebote.html#deals']],
  },
  {
    slug: 'kostenlose-angebote-wien', topic: 'ratgeber', eyebrow: 'Unterwegs in der Stadt',
    title: 'Kostenlose Angebote in Wien für unterwegs',
    meta: 'Wo du in Wien eine Radkarte abholen, Wasser nachfüllen und in der Hauptbücherei gratis lesen kannst. Mit Öffnungszeiten und Hinweisen für den Winter.',
    intro: 'Eine Papierkarte für die nächste Radtour, Wasser für deine Flasche und ein Platz zum Lesen am Gürtel. Für diese drei Angebote brauchst du keinen Einkauf und keinen Rabattcode.',
    sections: [
      ['radkarte', 'Eine Radkarte zum Mitnehmen', `<p>Eine <a href="https://www.wien.gv.at/verkehr/radkarte" rel="noopener">Wiener Radkarte</a> bekommst du kostenlos unter anderem in der Stadtinformation, bei Bezirksämtern und in Bibliotheken. Die Stadt verschickt sie nicht. Frag bei deinem nächsten Büchereibesuch, ob noch ein Exemplar aufliegt.</p>
        <p>Eine Seite zeigt das Radnetz bis zur Stadtgrenze. Dreh die Karte für den vergrößerten Ausschnitt der inneren Bezirke um. Sie verzeichnet auch Pumpen und Servicestationen. Wenn du Werkzeug brauchst, achte auf den Unterschied zwischen Pumpe und Station. Die <a href="https://mobilitaetsagentur.at/radfahren/radservicestation" rel="noopener">Mobilitätsagentur Wien</a> beschreibt die Ausstattung und verlinkt den Stadtplan. Einen Ersatzschlauch aus dem Automaten musst du bezahlen.</p>`],
      ['wasser', 'Wo du deine Flasche auffüllst', `<p>Die <a href="https://www.wien.gv.at/umwelt/trinkbrunnen" rel="noopener">Trinkbrunnenkarte der Stadt</a> hilft, unterwegs einen Halt bei einem Spielplatz, einem Markt oder im Park zu planen. Die mobilen „Brunnhilden“ kommen von April bis September dazu. Für eine Wintertour nimm die Flasche schon gefüllt mit. Ein eingezeichneter Brunnen kann bei Frost abgedreht sein.</p>`],
      ['lesen', 'Eine Stunde im Warmen am Urban-Loritz-Platz', `<p>Am <strong>Urban-Loritz-Platz 2a, 1070 Wien</strong>, findest du in der Hauptbücherei internationale Zeitungen im Foyer. Du kannst die Medien <a href="https://buechereien.wien.gv.at/B%C3%BCchereien-Wien/Benutzung" rel="noopener">vor Ort kostenlos nutzen</a>. Für die Entlehnung musst du dich einschreiben. Je nach Karte fallen dafür Gebühren an.</p>
        <p>Die <a href="https://buechereien.wien.gv.at/B%C3%BCchereienWien/Standorte%C3%96ffnungszeiten/Hauptb%C3%BCcherei/tabid/73/Default.aspx" rel="noopener">Hauptbücherei</a> hat regulär Montag bis Freitag von 11 bis 19 Uhr und Samstag von 11 bis 17 Uhr geöffnet. An Feiertagen, am 24. und am 31. Dezember bleibt sie geschlossen. Der rund um die Uhr zugängliche Rückgabeautomat ist separat.</p>`],
    ],
    faqs: [['Reicht am Samstag eine Ankunft um 16 Uhr für eine Lesepause?', 'An einem regulären Samstag bleibt dir dann noch eine Stunde. Am Karsamstag ist die Hauptbücherei zusätzlich geschlossen.']],
    related: [['Spaziergang durch den 7. Bezirk', 'neubau-1070-wien-gratis-guenstig.html#gratis'], ['Kostenlose Ziele mit Kindern', 'kostenlose-freizeitangebote-wien.html'], ['Lebensmittel in Ottakring abholen', 'gratis-essen-wien.html#fairteiler']],
  },
  {
    slug: 'produktproben-wien', topic: 'shopping', eyebrow: 'Verkostung und Produkttest',
    title: 'Produktproben in Wien vor Ort und per Post',
    meta: 'Was du in Wien bei SONNENTOR probieren kannst, wie dm Tester auswählt und wann Douglas Proben zur Bestellung anbietet.',
    intro: 'In der Landstraßer Hauptstraße kannst du nach einer Verkostung fragen. Wenn du ein Produkt zu Hause ausprobieren möchtest, kommen eine Bewerbung bei dm oder eine Probe zu einer Douglas-Bestellung infrage.',
    sections: [
      ['verkostung', 'Zwischen Wien Mitte und Rochusmarkt', `<p>Der <a href="https://www.sonnentor.com/de-at/geschaefte/sonnentor-geschaefte/sonnentor-wien-landstrasse" rel="noopener">SONNENTOR-Shop Landstraße</a> an der <strong>Landstraßer Hauptstraße 24, 1030 Wien</strong>, nennt regelmäßige Verkostungen von Bio-Produkten. Die Filialseite verspricht weder eine tägliche Gratisausgabe noch eine Packung zum Mitnehmen.</p>
        <p>Du suchst einen bestimmten Tee? Unter <a href="tel:+4317154928">01 715 4928</a> kannst du vor der Anfahrt nachfragen, welche Sorte an deinem Besuchstag zur Verkostung bereitsteht und ob das Probieren gratis ist. Eine Bestellung im angeschlossenen Café ist davon zu unterscheiden.</p>`],
      ['bewerbung', 'Ein Produkt ohne vorherigen Kauf testen', `<p>Bei den <a href="https://www.dm.at/neu/produkttests" rel="noopener">Produkttests von dm Österreich</a> kannst du dich bewerben, wenn du in Österreich wohnst und älter als 16 Jahre bist. Wähle einen offenen Test aus, fülle das Teilnahmeformular aus und lies die jeweiligen Bedingungen.</p>
        <p>Nur ausgewählte Personen erhalten das Produkt kostenlos per Post. Nach dem Ausprobieren bittet dm um eine Bewertung. Wenn du eine Packung für einen bestimmten Tag brauchst, plane eine Alternative ein. Die Bewerbung reserviert keine Ware in einer Wiener Filiale.</p>`],
      ['bestellung', 'Bis zu zwei Proben bei Douglas', `<p>Bei einer Onlinebestellung <strong>ab 10 €</strong> kannst du laut <a href="https://www.douglas.at/de/cp/helpv2howcanichoosefreesamples/help-how-can-i-choose-free-samples" rel="noopener">Douglas Österreich</a> im Bereich „Gratis für dich“ bis zu zwei verfügbare Proben markieren. Bestätige die Auswahl und kontrolliere, ob die Proben in der Bestellung stehen.</p>
        <p>Besteht dein Warenkorb ausschließlich aus Geschenkgutscheinen, Adventskalendern oder mit „Douglas Partner“ markierten Produkten, entfällt die Auswahl. Das gilt auch bei Click &amp; Collect Express. In anderen Fällen kann die Option aus logistischen Gründen fehlen. Wenn du nur testen möchtest, ist die Bewerbung bei dm die Variante ohne Warenkorb.</p>`],
    ],
    faqs: [['Kann ich eine dm-Testpackung im Geschäft abholen?', 'Die beschriebene Aktion läuft über die Onlinebewerbung mit Postversand. Für eine Kostprobe direkt in Wien lohnt sich stattdessen die telefonische Nachfrage im Geschäft.']],
    related: [['Kostenlose Angebote ohne Bestellung', 'kostenlose-angebote-wien.html'], ['Kaffee und Tee mit Kundenkarte', 'gratis-kaffee-wien.html']],
  },
  {
    modified: '2026-12-29',
    slug: 'kostenlose-freizeitangebote-wien', topic: 'freizeit', eyebrow: 'Kultur und Bewegung',
    title: 'Kostenlose Freizeit in Wien bei Sonne und Regen',
    meta: 'Mit Kindern in den Stadtpark Atzgersdorf, zum Training nach Floridsdorf oder bei Regen ins Wien Museum. Wo du einen Termin brauchst und was extra kostet.',
    intro: 'Pack für Atzgersdorf Tischtennisschläger ein. Für eine Trainingsrunde am Wasserpark reichen Alltagskleider. Wenn es regnet, kannst du am Karlsplatz die Wiener Stadtgeschichte im Trockenen erkunden.',
    sections: [
      ['atzgersdorf', 'Mit Kindern zum Spielen nach Liesing', `<p>Im <a href="https://www.wien.gv.at/freizeit/stadtpark-atzgersdorf" rel="noopener">Stadtpark Atzgersdorf</a> gibt es eine Sandkiste, Wipptiere und Schaukeln im eigenen Bereich für kleine Kinder. Ältere können im Motorikbereich balancieren. Für eine gemeinsame Partie an den Tischtennistischen nehmt zwei Schläger und einen Ball mit.</p>
        <p>Wer an den Liesingbach möchte, findet den Zugang hinter dem Wasserspielplatz. Dort führen Stufen ans Wasser. Mit Kinderwagen könnt ihr für die Pause stattdessen die Sitzgelegenheiten im Park nutzen.</p>`],
      ['prater', 'Wie viel Zeit habt ihr für den Grünen Prater?', `<p>Am Praterstern könnt ihr mit einer kurzen Runde zum Spielplatz starten. Wenn ihr drei bis vier Stunden Zeit habt, geht ihr den <a href="gruener-prater-wien-jesuitenwiese-stadtwanderweg-9.html">Stadtwanderweg 9 über Jesuitenwiese und Lusthaus</a> bis zum Ende. Die ganze Strecke ist 13 Kilometer lang. Für beide Varianten ist der Zugang frei.</p>`],
      ['wasserpark', 'Eine Trainingsrunde ohne Vertrag in Floridsdorf', `<p>Im <a href="https://www.wien.gv.at/freizeit/floridsdorf-wasserpark" rel="noopener">Wasserpark bei der Oberen Alten Donau</a> kannst du frei zugängliche Fitnessgeräte wie Fahrrad und Crosstrainer nutzen. Sie funktionieren mit dem eigenen Körpergewicht und müssen nicht erst eingestellt werden. Für eine zweite Runde kannst du an den Teichen entlanggehen.</p>`],
      ['museum', 'Am Donnerstag nach der Arbeit ins Wien Museum', `<p>Am <strong>Karlsplatz 8, 1040 Wien</strong>, ist die Dauerausstellung „Wien. Meine Geschichte“ gratis. Donnerstags bleibt sie regulär bis 21 Uhr offen, am Samstag und Sonntag von 10 bis 18 Uhr. Der digitale Guide ist ebenfalls kostenlos und unter anderem in einfacher Sprache verfügbar.</p>
        <p>Ab zehn Personen schreibt das Haus eine Terminreservierung vor. Laut <a href="https://www.wienmuseum.at/eintrittspreise" rel="noopener">Preisliste des Wien Museums</a> kostet das Zeitfenster 2 € pro Person, bei zehn Personen also 20 €. Das ist der Aufpreis für die Reservierung. An Feiertagen und zum Jahreswechsel gelten teils <a href="https://www.wienmuseum.at/besucherinformation" rel="noopener">abweichende Öffnungszeiten</a>.</p>`],
      ['probetraining', 'Was nach einem kostenlosen Probetraining passiert', `<p>Fürs Training im Freien brauchst du keine Kündigung im Kalender. Bei <a href="https://evofitness.at/de/7-tage-probetraining/" rel="noopener">EVO</a> beginnt nach sieben Probetagen am achten Tag automatisch eine kostenpflichtige Mitgliedschaft. Wenn du nur testen willst, kündige noch während der Probezeit. Laut Anbieter bleibt dir der Zugang bis zu deren Ende erhalten.</p>`],
    ],
    faqs: [['Wann kann ich auch eine Sonderausstellung gratis sehen?', 'Am ersten Sonntag des Monats ist der Eintritt an den geöffneten Standorten des Wien Museums frei. Prüfe vorab, ob deine Ausstellung an diesem Tag zugänglich ist.']],
    related: [['Vier Museen mit Sonntagszeiten', 'gratis-museen-wien-erster-sonntag.html#oeffnungszeiten'], ['Museum und Spielpark in Liesing', 'liesing-1230-wien-angebote.html#gratis'], ['Probetraining bei EVO beenden', 'evo-probetraining-wien.html']],
  },
  {
    slug: 'rabatte-wien', topic: 'ratgeber', eyebrow: 'Preisvergleich für Ausflüge',
    title: 'Rabatte in Wien für Zoo, Riesenrad und Theater',
    meta: 'Im Tiergarten Schönbrunn entscheidet das Alter der Kinder über den Paketpreis. Drei Rechnungen für Familien, dazu Kombiticket und Theaterkarten.',
    intro: 'Für zwei Erwachsene und zwei Kinder zwischen 6 und 18 Jahren sind Einzelkarten in Schönbrunn günstiger. Kommt ein drittes Kind derselben Altersgruppe mit, spart das Paket 13,50 €. Entscheidend ist, wie viele Karten ihr tatsächlich nutzt.',
    sections: [
      ['rechnen', 'Wann spart ihr mit dem Zoo-Paket um 99 €?', `<p>Der <a href="https://www.zoovienna.at/besuch-und-tickets/besucherinformation/" rel="noopener">Tiergarten Schönbrunn</a> listet die Tageskarte für Erwachsene um 30 €. Kinder und Jugendliche von 6 bis 18 Jahren zahlen mit Lichtbildausweis 17,50 €, jüngere Kinder haben freien Eintritt. Die folgende Rechnung gilt für einen Besuch ohne weitere Ermäßigungen.</p>
        <div class="table-scroll" role="region" aria-labelledby="rechnen" tabindex="0"><table><thead><tr><th scope="col">Zwei Erwachsene mit Kindern im Alter von</th><th scope="col">Einzelkarten</th><th scope="col">Günstigere Wahl</th></tr></thead><tbody>
          <tr><th scope="row">7 und 10 Jahren</th><td>95 €</td><td>Einzelkarten sparen 4 €.</td></tr>
          <tr><th scope="row">4, 7 und 10 Jahren</th><td>95 €</td><td>Das vierjährige Kind hat freien Eintritt. Einzelkarten sparen 4 €.</td></tr>
          <tr><th scope="row">6, 7 und 10 Jahren</th><td>112,50 €</td><td>Mit dem Paket zahlt ihr 99 € und spart 13,50 €.</td></tr>
        </tbody></table></div>
        <p>Im Paket stecken zwei Erwachsenenkarten und drei Karten für Kinder und Jugendliche. Ihr könnt sie innerhalb eines Jahres ab Ausstellung auch einzeln verwenden. Bleibt nach dem ersten Ausflug eine Kinderkarte übrig, rechnet sie nur dann als Vorteil, wenn ihr sie vor Ablauf einlösen könnt.</p>`],
      ['kombiticket', 'Vom Zoo ins Riesenrad für 5 € mehr', `<p>Das <a href="https://www.zoovienna.at/besuch-und-tickets/kombitickets/" rel="noopener">Kombiticket für Tiergarten und Riesenrad</a> kostet für Erwachsene 35 €. Gegenüber der regulären Zoo-Tageskarte zahlt eine Person also 5 € zusätzlich. Wenn du ohnehin eine Fahrt im Prater planst, vergleich diese 5 € mit dem Preis, den du für die Fahrt nach möglichen Ermäßigungen tatsächlich zahlen würdest.</p>
        <p>Beide Eintritte sind einmal innerhalb eines Jahres ab Kauf möglich. Ihr könnt euch für den Zoo einen ganzen Tag nehmen und an einem anderen Tag in den Prater fahren. Wenn ihr nur durch das <a href="https://www.praterwien.com/faq/" rel="noopener">frei zugängliche Gelände des Wurstelpraters</a> spaziert, spart ihr euch den Aufpreis.</p>`],
      ['theater', 'Eine Vorstellung am Freitag um 19:30 Uhr', `<p>Das <a href="https://www.josefstadt.org/service/faq.html" rel="noopener">Theater in der Josefstadt</a> bietet für Berechtigte wie Studierende und Lehrlinge Karten um 7 € nach Verfügbarkeit an. Für eine Freitagsvorstellung könnt ihr ab Dienstag online nachsehen. Die zweite Gelegenheit habt ihr drei Stunden vor Beginn, in diesem Beispiel am Freitag ab 16:30 Uhr an der Kassa oder telefonisch.</p>
        <p>Zwei ermäßigte Karten kosten zusammen 14 €. Beide Personen müssen die Voraussetzungen erfüllen und ihren Nachweis mitnehmen. Zu Silvester gilt das Angebot nicht.</p>`],
    ],
    faqs: [['Ab wie vielen Besuchen lohnt sich die Zoo-Jahreskarte für Erwachsene?', 'Bei 71 € für eine Jahreskarte und 30 € pro regulärer Tageskarte wird die Jahreskarte ab dem dritten Besuch innerhalb ihrer Laufzeit günstiger. Drei Tageskarten kosten 90 €, die Differenz beträgt 19 €.']],
    related: [['Schönbrunn ohne Zoo-Ticket', 'hietzing-1130-wien-angebote.html#gratis'], ['Riesenrad zu zweit', 'leopoldstadt-1020-wien-angebote.html#deals'], ['Theaterkarten in der Josefstadt', 'josefstadt-1080-wien-angebote.html#deals']],
  },
].map(guide => {
  const visual = blogVisual(guide.slug);
  const modified = guide.modified || '2026-12-28';
  return {
    ...guide, headline: guide.title, cardLinkLabel: 'Ratgeber lesen',
    published: '2026-08-17', publishedLabel: '17. August 2026',
    modified, modifiedLabel: new Intl.DateTimeFormat('de-AT', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(modified)),
    reviewedAt: '2026-12-28',
    image: visual.src, imageWidth: visual.width, imageHeight: visual.height, imageAlt: visual.alt,
  };
});
