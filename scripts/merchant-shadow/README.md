# Wiener Händler im Schattenbetrieb

Der Abgleich liest ausschließlich die lokale Händlerdatei und den geordneten Nachweis früherer Reservierungsgruppen. Alle bisherigen Abläufe bleiben zuständig. Der Spiegel besitzt weder einen HTTP-Client noch einen Versandweg und schreibt nichts nach Git, Slack, Cloudflare oder in den Feed. Eine Vormerkung zur internen Prüfung gibt kein Angebot frei.

## Lokal prüfen

Python ab 3.11 mit SQLite und ein privates Verzeichnis außerhalb des Checkouts genügen. Vom Projektstamm aus ausführen.

~~~sh
python3 -B -m unittest discover -s scripts/merchant-shadow -v
umask 077
state_dir="$(mktemp -d)"
python3 -B scripts/merchant-shadow/report.py --db "$state_dir/vienna.sqlite"
python3 -B scripts/merchant-shadow/report.py --db "$state_dir/vienna.sqlite" --json
~~~

Für mehrere Tage denselben privaten Datenbankpfad in einem dauerhaft verfügbaren Verzeichnis mit Modus 0700 verwenden. Der erste Lauf liefert einen Bestand, jeder geänderte Stand einen Vergleich. Ein unveränderter Lauf erzeugt weder neue Versionen noch weitere Prüfaufträge. Die Datenbank enthält Hashwerte und Zeitangaben. Sie gehört zusammen mit ihren SQLite-Nebendateien in privaten Speicher. Zum Sichern eine SQLite-Sicherung erstellen oder alle Verbindungen schließen und erst dann kopieren.

Der tägliche GitHub-Job beginnt jeweils mit einer leeren temporären Datenbank. Er prüft Bestand und identischen Wiederholungslauf und schreibt nur Summen in die Jobübersicht. Zwischen zwei Runnern gibt es keinen gemeinsamen Zustand. Der Tagesverlauf setzt den dauerhaft betriebenen lokalen Spiegel voraus. Es gibt keinen Datenbank-Upload.

## Was erfasst wird

- Händlerseiten, Aktionsseiten und Sitemaps aus `source-state/vienna-daily.json` werden je Adresse und Spur mit ihrem gespeicherten Prüfergebnis abgeglichen. Der Spiegel prüft weder die Erreichbarkeit noch die heutige Einlösbarkeit.
- Karten werden mit der bisherigen ID und einer Version ihrer inhaltlichen Felder erfasst. Eine Preis-, Mengen-, Text- oder Terminänderung führt zu einer neuen Version. Zusätzliche Leerzeichen oder ein späterer Abruf allein erzeugen keinen weiteren Prüfauftrag. Ein passender Beleg erfordert dieselbe Quelladresse und eine Inhaltsprüfsumme. Beim Wechsel zu einer neuen Quelladresse muss die Kampagnenidentität separat geprüft werden.
- Jede offene Reservierung bleibt im jeweiligen Stand erhalten. Der Abgleich übernimmt die direkten Zuordnungen aus den Manifesten. Er erkennt außerdem die unveränderte Reihenfolge historischer Gruppen aus `scripts/vienna-hold-snapshot.json`. Wenn eine Gruppe abweicht, werden für ihren Rest keine Zuordnungen vermutet. Eine historische Gruppe belegt weder Ausführung noch Nichtausführung. Weggefallene Einträge erscheinen als Änderung. Der Spiegel kann keine Sperre aufheben.
- Der Abgleich vergleicht Schlüssel, Versionen und Belege in beide Richtungen. Ein Fehler stoppt die betroffene Transaktion. Für jeden belegten, lesbaren und im Spiegel nicht gesperrten Angebotstand werden Prüfentscheidung und Versandvormerkung im selben Schreibvorgang erfasst. Die Vormerkungen dokumentieren potenzielle Arbeit. Sie sind keine versandfähige Warteschlange.
- Ereignisse und importierte Stände lassen sich über die Anwendung ergänzen. SQLite-Trigger verweigern Änderung und Löschung. Ein Besitzer der Datenbankdatei könnte das Schema ändern. Die Datei ist kein manipulationssicheres externes Archiv.

## Abbruch und Rückkehr

Eine Reservierung des lokalen Prüfauftrags gilt nur mit dem aktuellen Versuchsschlüssel und bis zu ihrer Frist. Läuft die Frist vor dem Start ab, darf ein anderer Prozess übernehmen. Nach gespeichertem Start bleibt der Ausgang bei Fristablauf unklar. Nur eine zum Versuch passende Quittung kann ihn bestätigen. Eine zweite identische Quittung bleibt wirkungslos. Eine widersprüchliche oder wiederverwendete Quittung wird abgewiesen. Die Tests simulieren diese Vorgänge einschließlich abrupt beendetem Prozess und zwei konkurrierenden Verbindungen.

Zum Abschalten genügt es, den Bericht anzuhalten. Es gibt keinen zweiten aktiven Schreiber und keinen Umschaltknopf für die Produktion. Vor einem späteren Umstieg wären unter anderem eine dauerhaft betriebene Datenbank, ein authentifizierter Quittungsabgleich mit dem bestehenden Worker, unabhängige Zeitreihen und ein überprüfter Rückweg erforderlich.
