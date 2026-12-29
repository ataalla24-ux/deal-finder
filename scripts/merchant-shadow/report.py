"""Write a counts-only reconciliation. There are deliberately no transport options."""
import argparse
from contextlib import closing
import json
import sys
from pathlib import Path

from store import Store, require
from vienna import LANES, differences, mirror, read_inventory


def summary(db, sid, source):
    def records(table, fields, snapshot):
        return set(db.execute(f"SELECT {fields} FROM {table} WHERE snapshot=?", (snapshot,)))

    diff = differences(db, sid, source)
    holds = dict(db.execute("""SELECT evidence,count(*) FROM reservations
                               WHERE snapshot=? GROUP BY evidence""", (sid,)))
    by_lane = {}
    for lane in LANES:
        pages = db.execute("""SELECT count(*),count(*) FILTER(WHERE outcome='ok')
            FROM observations WHERE snapshot=? AND lane=?""", (sid, lane)).fetchone()
        versions, proofs, blocked = db.execute("""SELECT count(*),count(f.evidence),count(r.host)
            FROM offers f JOIN observations t USING(snapshot,target)
            LEFT JOIN reservations r USING(snapshot,host)
            WHERE f.snapshot=? AND t.lane=?""", (sid, lane)).fetchone()
        by_lane[lane] = dict(pages=pages[0], readable=pages[1], deferred=pages[0]-pages[1],
                             versions=versions, evidence=proofs, on_hold=blocked)

    previous = db.execute("SELECT max(id) FROM snapshots WHERE id<?", (sid,)).fetchone()[0]
    changes = None
    if previous:
        new, old = [records("offers", "target,offer,version", n) for n in (sid, previous)]
        holds_now, holds_before = [records("reservations", "host,target", n) for n in (sid, previous)]
        unbound = {h for h, t in holds_now if t is None}
        prior_unbound = {h for h, t in holds_before if t is None}
        changes = dict(added_versions=len(new-old), missing_versions=len(old-new),
                       new_unbound=len(unbound-prior_unbound), absent_holds=len(holds_before-holds_now))
    queues = dict(db.execute("SELECT state,count(*) FROM outbox GROUP BY state"))
    return dict(slot=source.slot, lanes=by_lane, reservations=holds,
                blocked=len(source.reservations), changes=changes, differences=diff,
                unbound_audit=source.unbound_audit,
                shadow_review_versions=len(source.reviewable()), outbox_all_snapshots=queues,
                events=db.execute("SELECT count(*) FROM events").fetchone()[0], transport=False)


def audit_matches(audit):
    return (audit["observed"] == audit["expected"] and audit["matched_groups"] == audit["groups"]
            and not (audit["unmatched"] or audit["set_mismatch"] or audit["history_mismatch"]))


def audit_line(audit):
    if audit_matches(audit):
        return ("Alle {observed} ungebundenen Hostkennungen und ihre {groups} historischen Gruppen "
                "stimmen mit dem Referenzstand überein.").format(**audit)
    return ("Der Bestand enthält {observed} ungebundene Hosts, die Referenz {expected}. "
            "{matched_groups} von {groups} historischen Gruppen stimmen in der Größe überein. "
            "{unmatched} ohne passende Gruppe. Abweichende Prüfsummen für den Bestand "
            "{set_mismatch}, für die Gruppendaten {history_mismatch}.").format(**audit)


def markdown(report):
    result = [
        "## Wiener Händler im Schattenbetrieb",
        "",
        f"Zeitfenster {report['slot']} · Lokaler Abgleich der gespeicherten Zustände.",
        "Keine externen Prüfungen, Freigaben, Zustellversuche oder Aufhebungen von Sperren.",
        "",
        "| Quelle | Seiten | Lesbar | Zurückgestellt | Karten | Belege | Karten auf gesperrten Hosts |",
        "|---|---:|---:|---:|---:|---:|---:|",
    ]
    names = {"websites": "Händlerseiten", "offers": "Aktionsseiten", "sitemaps": "Sitemaps"}
    for key, lane in report["lanes"].items():
        result.append(("| " + names[key] + " | {pages} | {readable} | {deferred} | {versions} |"
                       " {evidence} | {on_hold} |").format(**lane))
    holds = report["reservations"]
    diffs = report["differences"]
    result += [
        "",
        f"{report['blocked']} offene Reservierungen. {holds.get('bound',0)} mit konkretem Ziel, "
        f"{holds.get('historic',0)} nur mit historischer Gruppenzuordnung und "
        f"{holds.get('unassigned',0)} ohne Zuordnung.",
        "",
        f"{sum(diffs.values())} Abweichungen zwischen Quelle und Datenbank. "
        f"{report['shadow_review_versions']} aktuelle Versionen mit Beleg und ohne offene Host-Sperre. "
        "Ein Beleg zählt hier als gespeicherte Fundstelle mit Inhaltsprüfsumme.",
        "",
        f"{report['events']} Ereignisse insgesamt. "
        f"{report['outbox_all_snapshots'].get('pending',0)} lokale Prüfaufträge warten. "
        f"{report['outbox_all_snapshots'].get('unknown',0)} Versuchsstände sind ungeklärt.",
    ]
    if report["unbound_audit"] is not None:
        result += ["", audit_line(report["unbound_audit"])]
    if report["changes"] is None:
        result += ["", "Erstaufnahme ohne früheren Datenbankstand. Zeitliche Änderungen sind nicht messbar."]
    else:
        result += ["", ("Gegenüber dem vorigen Stand sind {added_versions} Versionen neu und "
                        "{missing_versions} nicht mehr gelistet. {new_unbound} neue ungebundene Hosts. "
                        "{absent_holds} frühere Zuordnungen fehlen. Ihr Abschluss bleibt ungeklärt."
                       ).format(**report["changes"])]
    return "\n".join(result)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", type=Path, required=True, help="Local SQLite path outside the checkout")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()
    try:
        source = read_inventory()
        audit = source.unbound_audit
        if not audit_matches(audit):
            # The daily runner redirects stdout. Keep the aggregate diagnostic
            # visible on stderr and fail before opening even the local database.
            print("Abgleich abgebrochen. " + audit_line(audit), file=sys.stderr)
            return 1
        with closing(Store(args.db)) as store:
            sid = mirror(store, source)
            store.recover()
            result = summary(store.db, sid, source)
            require(not any(result["differences"].values()))
    except Exception as error:
        print("Abgleich abgebrochen. Keine externe Aktion. Fehlerklasse " + type(error).__name__, file=sys.stderr)
        return 1
    print(json.dumps(result, indent=2) if args.json else markdown(result))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
