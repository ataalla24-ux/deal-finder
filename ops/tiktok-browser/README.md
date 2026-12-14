# TikTok-Browser für FreeFinder

Für einen eigenen Ubuntu-Server mit systemd, ARM64 oder x86-64.
Ubuntu 22.04 LTS und 24.04 LTS werden bei der Installation geprüft.
Auf den getesteten GitHub-Rechnern mit Ubuntu 24.04 konnte das von
Playwright gelieferte Chromium seine Sandbox nicht starten. Die Installation
prüft deshalb auch den tatsächlichen Start unter dem Dienstkonto und bricht
bei einem Fehler vor der Registrierung des Dienstes ab. Die Sandbox bleibt aktiv.
Bei Oracle nur eine im Konto ausdrücklich als kostenlos bestätigte Instanz
mit entsprechendem Speicher und Netzwerk verwenden. Das Paket legt keine
Cloud-Ressourcen an. Der Rechner muss selbständig laufen und ausgehend
GitHub, npm, Ubuntu-Paketquellen, Playwright und TikTok erreichen können.

## Voraussetzungen

- Administrativer SSH-Zugang, Systemzeit synchronisiert, systemweit Node.js
  ab Version 22.15, npm, GitHub CLI `gh`, `util-linux`, `xvfb` und `xauth`.
  Chromium muss unter dem Dienstkonto mit aktivierter Sandbox starten können.
- Privater Desktop oder vorhandene SSH-X11-Weiterleitung und lokaler X-Server.
  Keine öffentlichen VNC-, X11- oder Browser-Debugging-Ports öffnen.
- Eigenes Konto `freefinder-tt` mit Home `/home/freefinder-tt`. Die Installation
  legt es bei Bedarf ohne Passwort an. Der Administrator richtet den persönlichen
  SSH-Zugang separat ein. `gh` muss unter diesem Konto auch ohne interaktive
  Sitzung auf das Repository zugreifen und den Import-Workflow starten können.
  Die Installation ändert keine Anmeldedaten.

## Installation

Das fertige Archiv über den privaten SSH-Zugang übertragen. Zum erneuten
Erzeugen den ersten Befehl im lokalen Checkout mit installierten Abhängigkeiten
und Node.js ab 22.15 ausführen. `admin@server` entsprechend ersetzen.

```sh
node scripts/package-tiktok-server.mjs /tmp/freefinder-tiktok.tar.gz
scp /tmp/freefinder-tiktok.tar.gz admin@server:freefinder-tiktok.tar.gz
```

Auf dem Server als Administrator das geprüfte Archiv in ein neues Verzeichnis
entpacken. Das Skript ist für die Erstinstallation vorgesehen. Es bricht bei
vorhandenen Zieldateien ab, installiert die in der Lockdatei festgelegten npm-Abhängigkeiten
ohne Installationsskripte und lädt Chromium einschließlich Systempaketen.

```sh
bundle=$(mktemp -d)
tar -xzf "$HOME/freefinder-tiktok.tar.gz" -C "$bundle"
sudo bash "$bundle/ops/tiktok-browser/install.sh"
```

## Anmeldung und Test

Mit dem persönlichen Serverzugang verbinden, etwa über `ssh -X freefinder-tt@server`.
GitHub-Zugriff unter diesem Benutzer zuerst sicher einrichten und prüfen.

```sh
gh auth status --hostname github.com
freefinder-tiktok self-test
freefinder-tiktok preflight
```

Der Selbsttest prüft mit einem isolierten, temporären Testprofil, ob
Chromium startet und sich nach einem Neustart einen lokalen Testwert merkt.
Er verwendet keine bestehende Sitzung und stellt keine Anfrage an TikTok.

Nur bei `ready` und `browserInstalled: true` fortfahren. Bei
`previous-login-hold` zuerst die unvollständige oder abgelehnte Anmeldung
klären. Ein neuer Host und das Verstreichen des Termins liefern keinen
Freigabenachweis. `cloud-login-reserved` kennzeichnet einen für GitHub
reservierten Anmeldeversuch. Bei `dispatch-review` zuerst den Import in
GitHub prüfen und denselben Auftrag nicht erneut abschicken.

```sh
freefinder-tiktok connect
```

Im sichtbaren Browser auf dem Server selbst anmelden, eventuelle Bestätigungen
direkt bei TikTok abschließen und den Browser schließen. Zugangsdaten,
Profil und Cookies bleiben dort. Bei einer Sperre die Freigabe abwarten.
Nach dem Schließen des Fensters liest `connect` die gemeinsamen Fristen
erneut und führt bei Freigabe eine Probe aus. Ein bereits bestätigtes Profil
prüft der Befehl ohne neue Anmeldung. Eine Probe verschickt keine Angebote.
Anschließend unter demselben Benutzer das Ergebnis prüfen.

```sh
freefinder-tiktok status
```

Die Probe prüft bis zu drei Originalbeiträge und verschickt keine Angebote.
Ein regulärer Lauf prüft maximal 16 Originale zu fünf Suchanfragen. Mit
dieser Version sind 1.200 Videos pro Lauf nicht erreichbar. Die
Importbestätigung belegt die Verarbeitung auf GitHub. Eine Veröffentlichung
in der App setzt die normalen Prüfungen und Freigaben voraus.

Erst nach erfolgreicher Probe und bestätigter Einsatzbereitschaft den
einmaligen echten Lauf als Administrator starten. Nur dieser Lauf und die
geplanten Läufe dürfen neue Kandidaten zur Prüfung übergeben.

```sh
sudo systemctl start freefinder-tiktok.service
sudo journalctl -u freefinder-tiktok.service -n 25 --no-pager
```

Ohne die von der Anwendung erzeugte `verified.json` überspringt systemd
den Start. Die Datei niemals von Hand anlegen. Ein übersprungener Start
oder ein angenommener Import belegt keinen neuen Deal.

## Zeitplan und Stopp

Nur nach geprüftem Lauf als Administrator aktivieren. Der Timer startet um
06:15 und 18:15 UTC ohne Nachholen verpasster Termine. Eine gemeinsame
Sperre verhindert parallele Aufrufe auf diesem Host. Bei Code 75 läuft
bereits ein anderer Aufruf. Der Cloud-Workflow bleibt unverändert.

```sh
sudo systemctl enable --now freefinder-tiktok.timer
systemctl list-timers freefinder-tiktok.timer
```

Zum Abschalten geplanter Starts den Timer deaktivieren. Einen laufenden
Import auslaufen lassen und bei unklarem Empfang zuerst GitHub prüfen.
Profil und Sperrzeiten bleiben unter `~/.local/state/freefinder-tiktok` erhalten.

```sh
sudo systemctl disable --now freefinder-tiktok.timer
```
