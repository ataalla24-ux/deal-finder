# TikTok-Angebote über offizielle APIs

Der GitHub-Workflow [TikTok Official API](.github/workflows/tiktok-api.yml) läuft auf `main` täglich um 05:45 und 17:45 UTC. Im Wiener Winter sind das 06:45 und 18:45 Uhr, im Sommer 07:45 und 19:45 Uhr. GitHub kann Starts verzögern. Der Workflow ist auch über *Run workflow* startbar. Die API-Verarbeitung funktioniert unabhängig vom Mac und vom Schalter für die frühere Cloud-Browsersuche.

## Zugänge und Reichweite

Freigegebene Zugänge als [GitHub Actions Secrets](https://github.com/ataalla24-ux/deal-finder/settings/secrets/actions) speichern. Sobald alle Angaben für eine Quelle vorliegen, fragt der nächste Lauf sie ab. Nur die jeweils freigegebenen Berechtigungen nutzen. Der Workflow liest weder Browser-Passwort noch Sitzung. Abgelaufene Nutzer-Tokens müssen beim Anbieter erneuert werden. Für die Commercial Content API kann der Workflow selbst einen kurzlebigen Client-Token anfordern.

| Quelle | Erforderliche Secrets | Was der Lauf erfassen kann |
|---|---|---|
| [Discovery](https://business-api.tiktok.com/gateway/docs/index?doc_id=1825119056527362&language=ENGLISH) | `TIKTOK_BUSINESS_ACCESS_TOKEN`, `TIKTOK_ADVERTISER_ID` | Bis zu 30 passende Trend-Hashtags mit Wien-Bezug und Österreich als einem der wichtigsten Länder. Je Hashtag bis zu 20 Videohinweise. |
| [Erwähnungen](https://business-api.tiktok.com/portal/docs/get-top-1000-mentioned-posts/v1.3) | `TIKTOK_ORGANIC_ACCESS_TOKEN`, `TIKTOK_BUSINESS_ID` des berechtigten Kontos | Bis zu 300 öffentliche Beiträge, die das autorisierte Konto erwähnen. Erfordert Zugriff auf Brand Insights. |
| [Display](https://developers.tiktok.com/docs/en/tiktok-api-v2-video-list) | `TIKTOK_DISPLAY_ACCESS_TOKEN` mit `video.list` | Bis zu 60 öffentliche Videos des verbundenen Kontos. FreeFinder-Eigenwerbung wird gefiltert. |
| [Anzeigen](https://developers.tiktok.com/docs/en/commercial-content-api-query-ads) | `TIKTOK_COMMERCIAL_CLIENT_KEY` und `TIKTOK_COMMERCIAL_CLIENT_SECRET` oder ein gültiger `TIKTOK_COMMERCIAL_ACCESS_TOKEN` | Vier Suchbegriffe für Wien in Österreich. Bis zu 40 Anzeigenreferenzen. |
| [Kommerzielle Beiträge](https://developers.tiktok.com/docs/en/commercial-content-api-query-commercial-content) | Derselbe freigegebene Zugang zur Commercial Content API mit `research.adlib.basic` | Bis zu 200 Einträge von Creatorn aus Österreich. Der Standort des Angebots wird getrennt geprüft. |
| [oEmbed](https://developers.tiktok.com/docs/en/embed-videos) | Keine | Bis zu acht bekannte Links pro Lauf. Bevorzugt Beiträge mit belegtem Datum. Verarbeitet keine eingebetteten Skripte oder Medien. |

Diese Obergrenzen gelten für FreeFinder. Die Treffer können sich überschneiden. Weder ein registriertes TikTok-Konto noch eine Berechtigung für die Videosuche stellt automatisch die obigen Zugänge bereit. Bei fehlender Freigabe steht bei der Quelle `not-configured`. TikTok beschränkt die [Research Tools](https://developers.tiktok.com/docs/en/research-api-faq) auf geeignete Forschende. Dieser kommerzielle Workflow enthält keine Forschungsabfragen, Veröffentlichungen, privaten Nachrichten, Werbeschaltungen oder Ausgaben für Werbung.

## Anbindung der beiden Suchquellen

1. Für [Commercial Content](https://developers.tiktok.com/products/commercial-content-api/) im Entwicklerkonto den konkreten kommerziellen Einsatz für FreeFinder angeben. Die [Entwicklerbedingungen](https://t.tiktok.com/legal/page/global/tik-tok-developer-terms-of-service/en) unterscheiden zwischen dem Einsatz für die Aufsicht über Werberisiken und anderen Zwecken. Vor Nutzung für die App prüfen, dass die schriftliche Freigabe den konkreten Zweck und die Verarbeitung umfasst.
2. Für den Dauerbetrieb die beiden Commercial-Client-Zugangsdaten der genehmigten Anwendung verwenden. [Client-Tokens](https://developers.tiktok.com/docs/en/client-access-token-management) gelten zwei Stunden. Die Kombination aus Key und Secret hat Vorrang vor einem noch gespeicherten Test-Token. Der Scraper holt pro Lauf einen Token für beide Abfragen und speichert ihn nur im Arbeitsspeicher. Bei einer Ablehnung wechselt er nicht auf andere Zugangsdaten.
3. Für [Discovery](https://business-api.tiktok.com/portal/apps/) den Business-Entwicklerzugang und die passende App verwenden. Leserechte für die [Trend-Hashtags](https://business-api.tiktok.com/portal/docs/get-popular-hashtags/v1.3) und die [zugehörigen Videos](https://business-api.tiktok.com/portal/docs/get-trending-videos-related-to-hashtags/v1.3) prüfen. Die Werbekonto-ID muss zu dem autorisierten Werbekonto-Token gehören. Weder der Publishing-Token noch eine Business-Center-ID ersetzt diese Verbindung.
4. Im Workflow die Berechtigung beider Quellen getrennt kontrollieren. Für die Bibliothek müssen `commercial` und `ads` abgeschlossen sein. Für Discovery belegt erst eine erfolgreiche Trendabfrage den Zugriff. Bei fehlenden Wien-Hashtags für AT gibt es keine Videoabfrage. Ein fehlender Zeitstempel bleibt auch bei einem aktuellen Trend ungeklärt.

## Verarbeitung und Kontrolle

- Für ein Angebot braucht FreeFinder einen eindeutigen öffentlichen Link, Originaltext, ein belegtes Veröffentlichungsdatum innerhalb von sieben Tagen und einen plausiblen Wiener Vorteil. Der Trendzeitraum und das Datum einer Anzeige belegen kein Videodatum.
- [Statusdatei](source-state/tiktok-api.json) und GitHub-Laufübersicht unterscheiden Abrufe, erkannte Datensätze, unvollständige Videohinweise, vollständige Beiträge und neue Kandidaten. `degraded` kann beispielsweise bedeuten, dass nur oEmbed funktioniert. `idle` zeigt einen Lauf ohne aktive Abfrage an. Ein erfolgreich abgeschlossener Workflow allein belegt keinen Fund.
- Neue Kandidaten landen nach den normalen Sperr- und Dublettenprüfungen in `docs/deals-pending-tiktok-api.json`. Die zentrale Prüfung liest diese Datei. Die Freigabe für die App bleibt separat. Die neue Datei ist aus GitHub Pages ausgeschlossen. Der Repository-Inhalt kann öffentlich lesbar sein. Keine Zugangsdaten oder privaten Inhalte dort ablegen.
- Öffentliche Linkhinweise bleiben bis zu sieben Tage in der Statusdatei. Pro Video erfolgt während dieser Zeit höchstens eine abgeschlossene oEmbed-Prüfung. Referenzen auf Anzeigen bleiben getrennt von Videohinweisen.
- Der Workflow respektiert Wartezeiten, stoppt bei Zugriffssperren und vermerkt unklare Retry-After-Angaben als `review`. In diesem Fall zuerst die Vorgaben des Anbieters prüfen. Der Workflow hinterlegt keine Cookies. Im Schritt zur Prüfung der Kandidaten stehen keine API-Tokens zur Verfügung.

## Lokaler Test

Mit Node 22 und installierten Projektabhängigkeiten prüft `SENTRY_DISABLED=1 node --test scripts/test-tiktok-official*.mjs scripts/test-tiktok-browser-import.mjs` die Anbindungen offline mit simulierten Antworten. Den tatsächlichen Zugang weist nur ein entsprechender Eintrag im Live-Lauf nach.
