# Tagesauswahl auf iOS und Android

**Stand 29. Dezember 2026.** Dieser Folgepatch setzt das eingebaute Update `../2026-12-29` voraus. Er ändert ausschließlich `FreeFinderWien/ContentView.swift` und `MainActivity.kt` im Android-Projekt. Versionsnummern, Käufe, Pro-Berechtigungen, normale Werbeausspielung und Serverabläufe bleiben unverändert.

## Was ändert sich?

1. Beide Apps übernehmen dieselbe vom Server für den Wiener Tag gesetzte ID, wenn das zugehörige Angebot vorhanden, keine Business-Anzeige, bereits gestartet und nicht nachweislich abgelaufen ist. Die zusätzliche lokale Auswahl nach Gastro oder Rabatt entfällt dafür auf iOS. Eine ausdrücklich leere Tageswahl bleibt leer.
2. Fehlt eine passende Serverwahl, verwenden die lokalen Vorschläge jetzt dieselbe Tagesprüfung wie der Heute-Filter. Eine reine Prüffrist oder ein fehlendes Gültigkeitsdatum reichen allein nicht mehr aus. Ein expliziter Wochentag, belegte Dauer oder ein geeignetes Datum können die Gültigkeit stützen. Zeitfenster wie „ab 14 Uhr“ erkennt dieser Filter nicht vollständig.
3. Der iOS-Zwischenspeicher prüft bei erneuter Auswahl auch die bestätigte exakte Endzeit von Tages- und Wochenangeboten. Die bisherige Beschränkung für Business-Anzeigen bleibt erhalten. Wöchentliche Empfehlungen können weiterhin Angebote für andere Tage derselben Woche enthalten.

Die Tageswahl des Servers bleibt maßgeblich. Falsche Wochentage oder Uhrzeiten muss vor allem die serverseitige Prüfung verhindern. Der Client kontrolliert dort Anzeige, Beginn und bestätigtes Ende. Eine Serverwahl kann daher auch bei fehlendem lokalen Tagesnachweis bestehen bleiben. Der Filter prüft den Beginn auf Tagesebene nach Wiener Zeit. Bestätigte genaue Endzeiten greifen beim nächsten Aufruf. Es kommt kein neuer Hintergrundtimer hinzu.

## Einbau und Prüfung

Die Befehle gelten aus dem Ordner dieses Folgeupdates mit demselben lokalen Python-, Swift- und Kotlin-Werkzeugbestand wie beim ersten Update. `APP` steht für eine separate Kopie mit dem ersten Patch, `BASIS` für die unveränderte Arbeitskopie vom 28.12. Zunächst ohne Schreiboption testen. Bei unerwarteten SHA-256-Werten bricht `apply.py` vor dem Einbau ab.

```sh
python3 -B apply.py "$APP"
python3 -B apply.py "$APP" --apply
python3 -B verify.py "$APP"
python3 -B ../2026-12-29/verify.py "$APP" --audit "$AUDIT"
```

Der Zusatzvergleich benötigt den Ordner `Suche` als `AUDIT` und die zwei unveränderten App-Projektionen desselben archivierten 91er-Stands als `ALT` und `NEU`. Die erste Datei wurde am 29.12. um 04:05 UTC erzeugt. Die zweite stammt aus `buildAppFeed` in `scripts/build-app-feed.mjs`, angewendet auf denselben vollständigen Eingabefeed. Der Test verweigert eine andere Reihenfolge oder andere IDs. Das Hilfsskript nutzt die vorhandene native Prüfroutine `scripts/test-native-review.py` und die Suchtests aus dem ersten Paket.

```sh
python3 -B verify.py "$APP" --feed "$NEU"
python3 -B verify-projection.py "$APP" --baseline "$BASIS" --audit "$AUDIT" --old-feed "$ALT" --new-feed "$NEU"
```

## Lokale Ergebnisse

- Für Dienstag, 29.12.2026 um 12 Uhr Wien, bestehen in Swift und Kotlin jeweils 16 lokale und 16 serverseitige Prüfungen. Darunter sind die Sekunde vor dem Ablauf, der exakte Ablaufzeitpunkt, ein ausgeschlossener Wochentag, ein künftiger Start, ein bestätigter Fremdkategorie-Vorschlag und eine bezahlte Anzeige. Die Verdrahtung der leeren Auswahl und des Caches wird zusätzlich am Quelltext geprüft.
- Für die unveränderten 91 Zeilen der neuen Projektion kommen vor weiterer App-Aufbereitung lokal 36 Angebote in Frage. Die beiden Plattformen entscheiden zeilenweise gleich. Der frühere Vergleich mit der ersten Patchstufe ergab bei entsprechend festgelegter Uhrzeit 60 lokale Kandidaten auf iOS und 59 auf Android. Der normale Feed wird dadurch nicht verkleinert. Die 91 Zeilen enthalten keine Business-Anzeige und keine Verletzung der Server-Grundprüfung. Das ist keine Bestätigung der Einlösbarkeit aller 91 Angebote.
- Beide vorherigen und aktualisierten Decoder laden alle 91 IDs aus den Versionen `ff1-01e22b43ac244685cac9` und `ff1-58e741dc43656676ae17`. Die neuen Clients bestehen sämtliche 20 Ergebnisvergleiche je Plattform und Projektion mit 13 direkten Paarangeboten und sieben Gratis-Treffern. Die alte Klassifikation hat bei beiden Projektionen acht Gratis-Treffer einschließlich einer Soundbar zum Fernsehkauf. Die alte Suche „2 für 1“ ergibt 32 bzw. 33 Treffer. Das Auslieferungsformat allein behebt diese Fehler nicht.
- Die originalen Filter- und Auswahlfunktionen wurden in kleinen isolierten Programmen mit ersetzter Oberfläche ausgeführt. Die Gradle- und Xcode-Prüfungen liefen zusätzlich auf einer getrennten Projektkopie. Der vorhandene Stand nach dem 28.12. stimmte in allen 17 Dateien des damaligen Exports bytegenau mit der lokalen Arbeitskopie überein. Das native Gesamtprojekt hat keinen eigenen Git-Arbeitsbaum. Weitere lokale Unterschiede gegenüber dem zuletzt veröffentlichten Store-Quellstand lassen sich damit nicht ausschließen.

## Buildprüfung beider Patchstufen

Die im ersten Paket noch offenen Buildprüfungen wurden anschließend für **beide** Patchstufen durchgeführt.

| Plattform | Prüfung auf Projektkopie | Ergebnis je Stufe |
|---|---|---|
| iOS 1.50, Build 108 | Xcode 26.3, Scheme FreeFinderWien, Debug, generisches iPhoneOS arm64, lokale Pakete, ohne Signatur | Kompiliert und gelinkt |
| Android 1.53, Build 89 | Gradle 9.0.0 offline mit vorhandenem SDK, `:app:compileDebugKotlin :app:testDebugUnitTest` | 48 Testsuiten, 304 bestanden, keine Fehler, nichts übersprungen |

Auf der Kopie wurden lokale Standardwerte bzw. ein Platzhalter anstelle echter Service-Konfigurationen verwendet. Es gab keinen signierten Release, keine APK-Paketprüfung, keine Installation, keinen Simulator- oder Gerätetest und keine Veröffentlichung. Die Tests machen keine Aussage über Abrechnung, Push-Zustellung, Kartenabrufe oder das Layout auf echten Geräten. Temporäre Buildausgaben und Projekt-Caches wurden danach entfernt.
