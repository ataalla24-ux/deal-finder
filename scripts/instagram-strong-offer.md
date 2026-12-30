# Wiener Angebote vor dem Modellaufruf prüfen

Der Schalter ist standardmäßig aus. `META_INSTAGRAM_STRONG_OFFER=enforce` aktiviert die Prüfung für Instagram Media Review, Meta Instagram, Instagram AI Agent und Wien Combined. Der optionale TikTok-Medienpfad hat einen eigenen Schalter `TIKTOK_STRONG_OFFER=enforce`. Andere Werte deaktivieren die jeweilige Prüfung. Die Änderungen verschieben keine Zeitpläne und erhöhen keine API-Limits.

Der Filter gilt für neue Modellanfragen in der Angebotssuche. Bestehende Belege und offene Modellanfragen behalten ihre bisherigen Schutzregeln. Lokale Erkennung, Veröffentlichung und Moderation bleiben getrennt. Das Laden der Quellen, Website-Scraper und die nachgelagerte Redaktion sind im Vergleich nicht enthalten.

| Entscheidung | Wirkung |
| --- | --- |
| review | Die bisherige Modellprüfung darf beginnen, wenn ihre übrigen Bedingungen erfüllt sind. Das Produkt und der konkrete Vorteil müssen im Original zusammenstehen. Für Rabatte gilt vorläufig eine Schwelle von 30 %. Wien und ein aktiver Zeitraum müssen belegt sein. |
| defer | Die Belege reichen noch nicht aus. Im Medien-Worker bleibt der Beitrag mit einer offenen Nachprüfung erhalten. Der nächste Lauf wertet den gespeicherten Text erneut aus. Ein geänderter Beitrag kann früher geprüft werden. |
| reject | Eine belegte Ablehnung gilt für diese Fassung. Der Filter erzeugt keine positive Modellantwort und erteilt keine Veröffentlichungsfreigabe. |

Die Wartezeit für die nächste Medienprüfung beträgt bei Eröffnungen und offenen Zeitfragen 15 Minuten, sonst 6 Stunden. Eine beim nächsten Lauf inzwischen aktive Aktion kann die Wartezeit verkürzen. Die Laufpläne bestimmen, wann eine Nachprüfung tatsächlich stattfindet. Alte Beiträge können aus der bestehenden siebentägigen Warteschlange fallen. Für unvollständige Angebote gibt es keine automatische kostenpflichtige Ausweichprüfung.

## Vergleich am 30. Dezember 2026

28 archivierte Läufe vom 17. bis 20. Dezember enthielten 3.438 Modellaufrufe. Darunter waren 163 damalige Textprüfungen. Von 3.275 Medienaufrufen hatten 1.759 eine vollständig überprüfbare Antwort. Bei 866 stimmten zusätzlich die Originalfassung und der Verarbeitungskontext überein. Diese 866 Aufrufe betrafen 733 verschiedene Beiträge. Für die übrigen 2.572 Aufrufe wird keine Einsparung angesetzt.

Der Test führt dieselbe Worker-Funktion zweimal mit denselben gespeicherten Eingaben aus. Die Zahl der Bildplätze bleibt erhalten. Bilddateien werden weder heruntergeladen noch neu analysiert. Bei Erreichen der Modellfunktion gibt ein lokaler Ersatz die damalige Antwort zurück. Die Antwort fließt nicht in die Vorentscheidung ein. Die einzelnen Anfragen werden isoliert getestet, ohne die damaligen privaten Warteschlangen, Zeitbudgets oder Anbieterpausen zu simulieren.

| Ergebnis | Aufrufe | Damalige Tokens | Damals KI-positiv |
| --- | ---: | ---: | ---: |
| Ohne neuen Filter | 866 | 2.415.814 | 53 |
| Sofort zur KI mit Filter | 0 | 0 | 0 |
| Lokal zurückgestellt | 851 | 2.374.963 | 53 |
| Lokal abgelehnt | 15 | 40.851 | 0 |

11 Ablehnungen betrafen den falschen Ort, 4 ein nicht verfügbares Angebot. 15 von 866 entsprechen 1,73 % des überprüfbaren Bestands. Die ursprünglichen Antworten enthalten keine abgerechneten Geldbeträge. Die 851 offenen Entscheidungen stellen keine nachgewiesene dauerhafte Ersparnis dar.

| Grund der Rückstellung | Anzahl |
| --- | ---: |
| Kein konkreter Vorteil | 368 |
| Schwacher oder unklarer Vorteil | 357 |
| Creator-Beitrag ohne eindeutiges Angebot | 75 |
| Eröffnung mit fehlenden Angaben | 36 |
| Menü ohne belegten Vorteil | 8 |
| Widersprüchliche Ortsangaben | 4 |
| Fehlender Wien-Beleg | 2 |
| Fehlender Zeitraum | 1 |

**Die hohe Zahl offener Fälle spricht gegen eine sofortige Aktivierung.** Alle 44 unterschiedlichen früheren KI-Treffer und alle 6 vom damaligen Sammler als Kandidaten erkannten Beiträge bleiben offen. Ein Hinweis auf eine täglich wechselnde Gratisaktion braucht zum Beispiel die für diesen Tag gültigen Bedingungen. Eine erneute Prüfung kann zu spät kommen. Der Test belegt keine verlustfreie Live-Abdeckung.

Eine getrennte Gegenprobe prüft manuell freigegebene und veröffentlichte Originalbeiträge zu einem belegten gültigen Zeitpunkt. 20 von 20 gelangen durch die neue Regel, davon 11 mit 1+1, 6 mit Gratisangebot und 3 mit Rabatt. Vier Eröffnungsbeiträge decken zwei Aktionen ab. Fünf der 20 waren am gewählten Testzeitpunkt bereits älter als sieben Tage. Die Gegenprobe testet die Filterfunktion, unabhängig von der vorgelagerten Altersgrenze. Diese Fälle wurden auch zum Verbessern der Regeln genutzt. Es handelt sich um einen Regressionstest.

## Offline wiederholen

Für das Ergebnis oben wurde der Dokumentstand `c8d17c6e6d56e7996cd36637fd6efe71ca060b71` verwendet. Das Manifest enthält nur Git-Revisionen. Die folgenden Befehle setzen eine lokale Kopie mit den historischen Git-Objekten und installierten Projektabhängigkeiten voraus. Das temporäre Verzeichnis muss außerhalb des Repositorys liegen. Rohdaten gehören weder in den Commit noch in einen öffentlichen Bericht.

```bash
export TZ=Europe/Vienna SENTRY_DISABLED=1 GIT_NO_LAZY_FETCH=1
node --test scripts/test-instagram-strong-offer.mjs scripts/test-instagram-strong-text.mjs
archive="$(mktemp -d)"
python3 - "$archive" <<'PY'
import json, pathlib, subprocess, sys
groups = json.loads(pathlib.Path('scripts/instagram-strong-archive.json').read_text())
for group, revisions in groups.items():
    names = ['meta-instagram-report']
    if group != 'reports':
        names.append('meta-instagram-state')
    if group == 'scans':
        names += ['instagram-merchant-registry', 'instagram-watchlist', 'instagram-graph-post-evidence',
                  'deals-pending-meta-instagram', 'meta-instagram-scan-state']
    for sha in revisions:
        folder = pathlib.Path(sys.argv[1], sha, 'docs')
        folder.mkdir(parents=True)
        for name in names:
            with (folder / (name+'.json')).open('wb') as target:
                subprocess.run(['git','show',sha+':docs/'+name+'.json'],stdout=target,check=True)
PY
node scripts/replay-instagram-strong-offer.mjs "$archive"
node scripts/test-instagram-strong-history.mjs "$archive"
```
