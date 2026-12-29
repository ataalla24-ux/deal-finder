# FreeFinder · Native Suche und Filter vom 29.12.2026

Der Patch gilt für das separate App-Projekt mit beiden Clients **nach** dem Update vom 28.12. Die 17 Nachher-Prüfsummen des vorigen Patches stimmen mit dem geprüften lokalen Entwicklungsstand überein. Das ist keine Aussage über bereits installierte Store-Versionen. Es sind weder Binärdateien noch Zugangsdaten enthalten.

## Änderungen

- Der Feed zeigt die Auswahlknöpfe „1+1“ und „Gratis“ neben den Themen. Erneutes Antippen hebt den Filter auf. Wie die bisherigen Themen sind die Knöpfe alternativ auswählbar. Eine Texteingabe wirkt zusätzlich. So kann man beispielsweise „1+1 Pizza“ eingeben und das Thema „Essen & Trinken“ verwenden.
- Swift und Kotlin erkennen die gewünschte Menge, bevor Satzzeichen entfernt werden. „1+1“, „1 + 1“, „2für1“, „2 für 1“, „BOGO“ und „1+1 gratis“ haben dieselbe Funktion. Restwörter suchen über Marke, Titel, Beschreibung, Ort und weitere bestehende Textfelder. 2+1, 3+1 und 4+1 bleiben getrennt. Widersprüchliche Mengen oder unbekannte Plus-Verhältnisse liefern keine beliebigen Adress- und Preistreffer.
- „Gratis“ setzt einen erkennbaren Vorteil ohne zusätzlichen Kauf voraus. Mindestwert, Zugabe, Vertragsabschluss, Versand und Kauf mehrerer Stücke schließen die kostenlose Kategorie aus. Mitgliedschaft, App, Altersgrenzen oder begrenzte Verfügbarkeit sind weiterhin möglich. Für direkte Paare haben konkrete Mengenangaben im Titel Vorrang vor einem pauschalen BOGO-Typ. Sammelkategorien ohne Einzelbeleg und nachgelagertes Cashback sind konservativ ausgeschlossen.
- Der gesperrte Tagesdeal wird nur nach seinem öffentlichen Vorschautitel durchsucht. iOS berücksichtigt die gesperrte ID und die Sprache auch bei bereits gespeicherten Suchergebnissen. Die Pro-Berechtigungen bleiben erhalten. Lokale Tages- und Wochenvorschläge schließen Anzeigen aus. Die normale Werbeausspielung bleibt bestehen.

## Anwendung und Tests

Aus dem Ordner dieses Updates mit Python ab 3.10, Systemprogramm `patch`, Swift, JDK und dem vorhandenen Android-Gradle-Cache ausführen. Für den Vergleich die unveränderte Basis und eine separate, saubere Arbeitskopie bereithalten. `AUDIT` verweist auf den Ordner `Suche` im zugehörigen Prüfbericht mit den drei unveränderten JSON-Dateien. Die beiden Feed-Pfade im letzten Schritt beziehen sich auf dieselbe lokal gespeicherte Revision.

```sh
python3 apply.py "$APP_KOPIE"
python3 apply.py "$APP_KOPIE" --apply
python3 verify.py "$APP_KOPIE"
python3 verify.py "$APP_KOPIE" --baseline "$BASIS" --audit "$AUDIT"
python3 "$APP_KOPIE/scripts/test-native-review.py" "$VOLLFEED" "$APP_FEED"
```

Der erste Aufruf testet den Standardpatch auf temporären Kopien der neun Dateien. Erst `--apply` schreibt in die angegebene Arbeitskopie. `files.json` enthält die SHA-256-Werte davor und danach. Bei einem abweichenden Stand bricht das Programm vor dem Einbau ab. Bei schon eingebautem Patch wird nichts geändert. Die alte Einzelprüfung `scripts/test-deal-search.swift` zusammen mit `DealCategoryFilter.swift` und `DealSearch.swift` kompilieren. Die App-Projekte enthalten diese Dateien bereits.

## Lokale Ergebnisse

Reproduzierte Treffer je Plattform am 29.12.2026. Getestet wurden die originalen Filterkörper bis zur Sortierung, die Kategorie-, Such- und Vorschaufunktionen sowie synthetische Eingaben für Sperrwechsel. Die Tests ersetzen die Oberfläche und den App-Zustand durch kleine lokale Datenmodelle. Die Vergleichslisten sind ungesperrt.

| Funktion | 91 vorher | 91 nachher | 156 vorher | 156 nachher |
|---|---:|---:|---:|---:|
| 1+1 | 86 | 13 | 131 | 24 |
| 2 für 1 | 32 | 13 | 71 | 24 |
| BOGO | 0 | 13 | 0 | 24 |
| 1+1 Pizza | 6 | 2 | 8 | 1 |
| Gratis als Suchbegriff | 26 | 7 | 46 | 9 |
| Gratis als Produktmerkmal | 8 | 7 | 15 | 9 |
| 2+1 | 69 | 2 | 113 | 2 |
| 3+1 | 56 | 2 | 67 | 0 |

**77 Ergebnismengen je Plattform** stimmen mit den eingefrorenen Erwartungen überein. Der Vergleich nutzt die bekannten 91 Fälle mit Soll-Liste und 156 historische Fälle. Für die zweite Gruppe legt `verify.py` die erwarteten Zeilennummern offen. Alle neun bekannten Kauf-Gegenbeispiele bleiben draußen. Der Fußball-Donut mit „pro Bestellung“ bleibt ebenfalls draußen, bis die Kaufpflicht geklärt ist. Die historische Paarprüfung lässt zwei pauschale Kategorietreffer, eine Cashback-Aktion und einen widersprüchlichen Paarpreis aus. Der Gratis- und der 1+1-Filter messen Textmerkmale. Eine fehlende Frist, unvollständige Angaben, Mehrfachmeldungen und die tatsächliche Einlösbarkeit müssen weiterhin separat geprüft werden.

Einbau, Wiederholung und Ablehnung einer veränderten Basis wurden lokal geprüft. Die bestehende native Feed-Prüfung, Swift-Such- und Kategorietests, Swift-Syntaxprüfung sowie die Prüfungen für Rangfolge und leeren Feed liefen lokal. Das sind Regressionstests mit bekannten Daten. Vollständige App-Builds, Gerätelayout, reale Abos, Push-Zustellung und Store-Veröffentlichung waren nicht Teil der Prüfung.
