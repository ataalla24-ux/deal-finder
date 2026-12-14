# Westfield-Angebote in der SCS und im Donau Zentrum

Der tägliche Member-Benefits-Lauf schreibt die Auswertung nach `centreReport.westfield` in `docs/deals-pending-member-benefits.json`. Die Zusammenfassung erscheint in GitHub Actions und im Betriebsbericht. `node scripts/westfield-coverage-report.mjs` zeigt denselben Stand ohne Netzabruf an. Mit `--json` werden die Zähler maschinenlesbar ausgegeben.

## Datenquellen

Die Datei `reviews/westfield-reference-links.json` enthält am 14. Dezember 2026 in öffentlichen Suchergebnissen gefundene Detailadressen. Die Zahl der bekannten Links umfasst auch frühere und ungeprüfte Angebote. Der Referenzbestand allein löst keine Abrufe aus.

Der Import liest optional `reviews/westfield-feed.json`. Das ist das interne Austauschformat für einen freigegebenen Export. Ein vorgelagerter Konverter muss das Originalformat des Lieferanten abbilden. Die Datei enthält ausschließlich zur Weitergabe freigegebene öffentliche Links und anonyme Angebotsnummern. Zugangsdaten, ungekürzte Exporte, persönliche Coupons, Mitgliedsdaten und private Links gehören weder in diese Datei noch ins Repository.

Das folgende gekürzte Beispiel dient nur zur Illustration.

```json
{
  "version": 1,
  "centres": {
    "scs": {
      "web": {
        "observedAt": "2026-12-14T12:00:00Z",
        "total": 1,
        "complete": true,
        "links": ["https://www.westfield.com/en/austria/scs/restaurants/offers/westfield-club-10percent-rabatt-auf-das-gesamte-sortiment/192033"]
      },
      "app": {
        "observedAt": "2026-12-14T12:00:00Z",
        "total": 1,
        "complete": true,
        "links": [],
        "ids": ["192033"]
      }
    }
  }
}
```

Der zweite Schlüssel heißt `donauzentrum`. Nicht beobachtete Quellen bleiben weg. Die Angabe `observedAt` stammt von der tatsächlichen Erhebung in UTC. Bei einer Teilliste gilt `complete: false`. Ist die Gesamtzahl unbekannt, bleibt `total` null. Jede Liste ist auf 240 Einträge begrenzt, die gesamte Eingabedatei auf 256.000 Byte. Die reguläre Warteschlange bleibt auf 240 unterschiedliche Westfield-Links begrenzt. Das gemeinsame Kontingent für Center und Mobilfunk bleibt bei 48 HTTP-Abrufen pro Lauf einschließlich robots.txt.

## Vergleich und Freigabe

- Web- und App-Stände müssen jünger als 24 Stunden sein. Ein direkter Vergleich erfordert zwei vollständige Listen, deren Aufnahmezeiten höchstens eine Stunde auseinanderliegen. Vollständigkeit bezieht sich ausschließlich auf die gelieferte ungefilterte Liste. Ein alleiniger Web-Export belegt keine App-Abdeckung.
- Jede Kombination aus Center und Angebotsnummer wird separat behandelt. Deutsche und englische URLs im selben Center werden zusammengefasst. Nur öffentliche Web-Links gehen in die reguläre Prüfung. Reine App-Funde werden ausschließlich gezählt.
- Änderungen werden an gleichsprachigen Detailadressen mit vergleichbarem früherem Quellenbeleg und identischer Filiale erkannt. Ausfälle und fehlende Listeneinträge gelten nicht als Ablauf. Ein Bericht verändert keine Live-Deals und ersetzt keine Slack- oder Bildfreigabe.
- Die Suchroutine überprüft neue Kandidaten im Rahmen der vorhandenen Rotation. Im Bericht sind die tatsächlich geprüften Detailseiten gesondert ausgewiesen. Nicht jeder bekannte Link wird täglich überprüft. Bei mehr als 30 Stunden ohne neuen Centerbericht ist der alte Stand als veraltet markiert.

## Gerenderte Web-Exporte

`node scripts/import-westfield-web.mjs --observed-at 2026-12-14T12:00:00Z scs.html donauzentrum.html` liest bereits gerenderte, autorisierte HTML-Exporte einer Erhebung lokal. Das Werkzeug schreibt die öffentlichen Web-Felder nach stdout. Zeitangabe und Dateien sind Beispiele. Für einen Web- und App-Abgleich bleiben die unabhängigen App-Daten im selben Austauschformat erhalten. Der Import führt kein fremdes JavaScript aus und öffnet keine Konten. Bei Filtern, ausstehenden Ladeaktionen, unvollständiger Seitenfolge oder fehlender Gesamtzahl bleibt der Status unvollständig.
