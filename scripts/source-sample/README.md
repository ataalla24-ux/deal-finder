# Vier Wochen Quellen unabhängig prüfen

Das lokale Werkzeug plant die Auswahl, trennt Aufnahme und Blindprüfung und zählt Ergebnisse je Segment. Es ruft keine Seiten ab und ändert keinen Produktionszustand. Für die Dateien ist ein privater Ort außerhalb des Projekts vorgesehen. Das Werkzeug legt dafür neue Verzeichnisse mit Modus 0700 und Dateien mit 0600 an. Es überschreibt keinen vorhandenen Plan.

## Vorab festlegen

Ein Durchgang umfasst 240 Zeitfenster innerhalb von vier vollen Wochen. Pro Woche gibt es 23 örtliche Quellen aus dem Verzeichnis, 23 unabhängig ausgewählte Quellen, acht Filialketten, vier öffentliche Sozialprofile und zwei Veranstaltungskalender. Die Ortsauswahl bildet innerhalb jedes Wiener Bezirks ein Paar gleicher Gattung mit demselben Zeitfenster. Wochentag und Uhrzeit wechseln nach einem festen Schema. Alle Uhrzeiten richten sich nach Wien.

Als örtliche Quellen kommen Gastronomiebetriebe mit Wiener Postleitzahl und einer im Verzeichnis einmaligen HTTPS-Domain infrage. Ketten stammen aus der bestehenden Markenliste mit mindestens zwei Verzeichniseinträgen derselben Domain. Es können regionale Ketten darunter sein. Profile setzen einen vorhandenen Website-Verweis voraus. Die zwei wechselnden Programme von Wien Events und Museumsquartier werden wöchentlich betrachtet. Die Auswahl erfolgt deterministisch aus den vier dokumentierten Eingabedateien, ohne Berücksichtigung von Abruf-, Deal- oder Freigabeergebnissen. Der Plan speichert die Prüfsummen der Dateien und den Auswahlschlüssel. Änderungen an den Verzeichnissen beeinflussen einen bestehenden Plan nicht.

Die Auswertung gilt ausschließlich für diesen Ausschnitt. Die Kalendereinträge sind wiederholte Beobachtungen. Die Quellen befinden sich zu unterschiedlichen Anteilen bereits im System. Einschlusswahrscheinlichkeiten für ganz Wien sind unbekannt. Die Planung selbst belegt weder Erreichbarkeit noch ein vorhandenes Angebot.

## Ablauf

Python ab 3.11 mit Wiener Zeitzonendaten verwenden. Die Befehle gehen vom Projektstamm aus. Der folgende Aufruf erzeugt ein neues privates Beispielverzeichnis. Für einen schon vorbereiteten Plan beim zweiten Schritt beginnen und dessen Verzeichnis als Quelle angeben.

~~~sh
base="$(mktemp -d)"
python3 -B scripts/source-sample/sample.py plan --start 2027-01-04 --out "$base/plan"
~~~

**1. Auswahl dokumentieren.** Einen künftigen Montag als Start wählen. Prüfsumme getrennt verwahren. Vorab legt der Plan für 12 von 60 Fenstern je Woche eine Zweitprüfung fest, davon je vier in beiden lokalen Gruppen, zwei Ketten, ein Profil und einen Kalender. Fallen Fälle aus, bleiben diese Lücken erhalten.

**2. Gegenquellen beschaffen.** Die zuständige Person erhält nur die Datei `independent.json`. Für jeden Platz wählt sie eine zur angegebenen Gattung im Bezirk passende Quelle, ohne Einsicht in die anderen ausgewählten Quellen oder die Suchergebnisse. Beispielsweise vorab einen Bezirksweg festlegen und den ersten passenden Betrieb nehmen, unabhängig von erkennbaren Aktionen. Den Auswahlweg und den Nachweis privat aufbewahren. Die Felder pro Platz sind wie folgt auszufüllen.

| Feld | Inhalt |
|---|---|
| id, district, kind | Unverändert übernehmen |
| url | Öffentliche HTTPS-Seite des Betriebs ohne Tracking oder Zugangsdaten |
| selection_basis | field_walk, independent_directory oder independent_panel |
| selected_at | ISO-Zeitpunkt mit Zeitzone |
| selector | Anonymes Kürzel, ohne Namen oder Kontaktdaten |
| selected_without_pipeline | Nur bei unabhängiger Auswahl auf true setzen |

Bei fehlender Auswahl den gesamten Platz unverändert belassen. Geräte-, Login- oder Kundendaten gehören in keine Datei. Vor dem ersten Montag die Aufnahme freigeben. Spätere Änderungen, doppelt besetzte Domains und geänderte Gattungen werden abgelehnt. Die Prüfsummen dienen zur Erkennung von Änderungen. Eine unabhängige Auswahl kann das Programm nicht beweisen.

~~~sh
python3 -B scripts/source-sample/sample.py release --source "$base/plan" --out "$base/aufnahme"
~~~

**3. Aufnahmen dokumentieren.** Nur die Arbeitskopie `captures.json` an die aufnehmende Person geben. Sie kennt die ausgewählte Seite und den Termin. Pro Zeitfenster ausschließlich eine zulässige öffentliche Quelle betrachten. Auf geschützte Inhalte oder Sperren mit dem Status unavailable reagieren. Keine Umgehung, Ersatzquelle oder Verlängerung. Bei den Kalendern zum jeweiligen Zeitpunkt die nächsten sieben Tage betrachten. Auf den Profilen aktuelle frei zugängliche Angebote prüfen.

- Der Status ok kennzeichnet eine lesbare Quelle, auch wenn dort kein passendes Angebot erkennbar ist. Für diesen Fall einen neutralen Auszug des untersuchten Angebotsausschnitts und den geprüften Umfang dokumentieren. Für Angebote den Wortlaut mit Preisen, Bindungen und Zeitraum festhalten. Keine Bewertung vorwegnehmen.
- Der Status unavailable kennzeichnet einen erfolglosen Zugriffsversuch. Für einen ausgefallenen Termin missed eintragen. Das Werkzeug wertet beide getrennt von geprüften leeren Quellen aus.
- collector enthält ein anonymes Personenkürzel. Für tatsächliche Versuche in captured_at die ISO-Zeit mit Zeitzone verwenden. Mehr als zwei Stunden Verspätung werden gesondert ausgewiesen.
- Für jede lesbare Quelle den Originalbeleg privat und zulässig aufbewahren. In proof_ref ein eindeutiges Kürzel und in excerpt einen bereinigten, zulässigen Auszug eintragen. Vor der Weitergabe Namen, URLs, Hinweise auf die Suchmethode und identifizierende Angaben entfernen. Die automatische Prüfung erkennt nur offensichtliche Muster.

**4. Blind prüfen.** Jeweils nach Abschluss einer Woche ein eigenes Verzeichnis anlegen. Den beiden Prüfpersonen getrennt ausschließlich ihre A- bzw. B-Datei geben. Reihenfolge und Aufgabenschlüssel unterscheiden sich. Zuordnung, Herkunft, Zeitfenster, Systemergebnisse und Zweitprüfungskennzeichen bleiben bei der Koordination.

~~~sh
python3 -B scripts/source-sample/sample.py blind --source "$base/aufnahme" --week 1 --out "$base/woche-1"
~~~

Die Prüfperson füllt reviewer mit einem anonymen Kürzel und labels mit den zutreffenden Klassen aus. Für dieselbe Quelle sind mehrere Klassen möglich. Für free muss der konkrete Vorteil ohne Kauf erkennbar sein. Für bogo müssen zwei Artikel zum Preis eines Artikels erhältlich sein. Ein nachweisbarer Gesamtrabatt ab 30 Prozent zählt als discount30. Den Rabatt auf das zweite Stück auf den gesamten Einkauf beziehen. Versand, Gewinnchance oder ein bloßer Höchstwert reichen nicht. Bei fehlendem Nachweis allein unclear, bei überprüfter Abwesenheit allein none verwenden.

**5. Abgleichen.** Beide ausgefüllten Dateien getrennt zurücknehmen und mit unveränderten Auszügen abgleichen. Unterschiedliche Urteile werden als Klärungsfälle geführt. Das Ergebnis zählt Klassen je Quellenfenster. Es ist keine Kampagnenzählung. Erst nach Abschluss der Blindprüfung die privaten Zuordnungen für den Vergleich mit der tatsächlichen Sichtbarkeit nutzen.

~~~sh
python3 -B scripts/source-sample/sample.py compare --source "$base/woche-1" --out "$base/abgleich-1"
python3 -B -m unittest discover -s scripts/source-sample -v
~~~
