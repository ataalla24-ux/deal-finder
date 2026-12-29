"""Private, pre-registered four-week source sample. Offline Python standard library only."""
import argparse
from collections import Counter
from datetime import date, datetime, time, timedelta
from hashlib import sha256
import json
from pathlib import Path
import re
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[2]
VIENNA = ZoneInfo("Europe/Vienna")
SEED = "FreeFinder-Wien-2026-12-29-v1"
KINDS = {"restaurant", "fast_food", "bakery", "cafe", "ice_cream", "deli", "confectionery"}
QUOTAS = {"directory":23, "independent":23, "chain":8, "social":4, "events":2}
SECOND = {"directory":4, "independent":4, "chain":2, "social":1, "events":1}
INPUTS = [
    "reviews/vienna-merchant-directory.json", "reviews/vienna-brand-websites.json",
    "docs/vienna-discovery-accounts.json", "scraper/vienna-official-categories.js",
]


def check(value, message="Ungültiger Datensatz"):
    if not value:
        raise ValueError(message)


def digest(value):
    return sha256(json.dumps(value, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def read(path):
    return json.loads(Path(path).read_bytes())


def save(folder, files):
    folder = Path(folder)
    check(not folder.resolve().is_relative_to(ROOT), "Privaten Pfad außerhalb des Projekts verwenden")
    folder.mkdir(mode=0o700, parents=True, exist_ok=False)
    for name, value in files.items():
        path = folder / name
        path.touch(mode=0o600, exist_ok=False)
        path.write_text(value if isinstance(value, str) else json.dumps(
            value, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def seal(payload):
    return {"fingerprint": digest(payload), "payload": payload}


def verify(document):
    check(document["fingerprint"] == digest(document["payload"]), "Prüfsumme stimmt nicht")
    return document["payload"]


def host(url):
    try:
        parts = urlsplit(url)
        name = (parts.hostname or "").removeprefix("www.")
        if (parts.scheme != "https" or not name or "." not in name
                or parts.username or parts.password or parts.fragment or parts.query
                or re.search(r"\s|@|[\\<>]", url) or name.endswith((".local",".internal"))
                or name.rsplit(".",1)[1].isnumeric()):
            return ""
        return name.encode("idna").decode()
    except (ValueError, UnicodeError):
        return ""


def moment(value):
    dt = datetime.fromisoformat(value)
    check(dt.utcoffset() is not None, "Zeitangabe mit Zeitzone erforderlich")
    return dt


def code(value):
    check(isinstance(value, str) and re.fullmatch(r"[a-zA-Z0-9_-]{2,40}", value), "Anonymes Kürzel erforderlich")
    return value


def plan(start):
    check(start.weekday() == 0, "Start an einem Montag")
    seed = [SEED, start.isoformat()]

    def ordered(rows, *context):
        return sorted(rows, key=lambda x: digest([seed, context, x]))

    directory, brands, social = [read(ROOT / name) for name in INPUTS[:3]]
    data = directory["merchants"]
    frequency = Counter(host(m["website"]) for m in data)
    brand_hosts = {host(m["website"]) for m in brands}
    chains = sorted({m["website"] for m in brands if host(m["website"]) and frequency[host(m["website"])] >= 2})
    chains = ordered(chains, "chains")
    check(len({host(url) for url in chains}) == len(chains) >= 32, "Zu wenige eindeutige Ketten")
    city = (ROOT / INPUTS[3]).read_text(encoding="utf-8")
    events = re.findall(r"\['(?:events|culture)','(?:Wien Events|Museumsquartier)','(https://[^']+)'", city)
    check(len(set(events)) == 2 and all(host(url) for url in events), "Kalender prüfen")

    # A local source has exactly one host occurrence in this directory. Do not
    # condition selection on previous deal counts, successful checks or live IDs.
    local = [r for r in data if r.get("kind") in KINDS and host(r["website"])
             and frequency[host(r["website"])] == 1 and host(r["website"]) not in brand_hosts
             and host(r["website"]) not in {"instagram.com","facebook.com","linktr.ee","wolt.com","foodora.at"}]
    selected = set(brand_hosts) | {host(e) for e in events}
    slots = []

    def add(week, segment, number, url, kind, district=None, owner=None):
        slot_id = digest([seed, week, segment, number])[:16]
        index = (number + week*2 + list(QUOTAS).index(segment)*3) % 7
        hour = (8, 11, 14, 17, 20)[(number + week + list(QUOTAS).index(segment)) % 5]
        planned = datetime.combine(start + timedelta(days=(week-1)*7 + index), time(hour), VIENNA)
        slots.append(dict(id=slot_id, week=week, at=planned.isoformat(), segment=segment,
                          district=district, kind=kind, url=url, owner=owner or host(url)))
        if url:
            selected.add(owner or host(url))

    for district in range(1,24):
        pool = [r for r in local if r["postcode"] == str(1000 + district*10)]
        for week in range(1,5):
            options = [r for r in pool if host(r["website"]) not in selected]
            check(options, "Bezirk ohne passende Auswahl")
            pick = ordered([(r["website"], r["kind"]) for r in options], "local", district, week)[0]
            add(week, "directory", district, *pick, district=district)
            add(week, "independent", district, "", pick[1], district=district)
            slots[-1]["at"] = slots[-2]["at"]  # matched comparison window

    profiles = []
    for row in social["accounts"]:
        if row.get("accountType") != "merchant" or not re.fullmatch(r"[a-zA-Z0-9._]{2,30}", row["username"]):
            continue
        for merchant in row["merchants"]:
            owner = host(merchant.get("website", ""))
            if owner and merchant.get("profileEvidenceKind") == "directory-and-website-link":
                profiles.append(("https://www.instagram.com/" + row["username"] + "/", owner))
    profiles = ordered(profiles, "social")
    used_profiles = set()
    for week in range(1,5):
        for i in range(8):
            add(week,"chain",i,chains[(week-1)*8+i],"multi_location")
        for i, calendar in enumerate(events):
            add(week,"events",i,calendar,"event_calendar")
        for i in range(4):
            pick = next(((url, owner) for url, owner in profiles if owner not in selected and url not in used_profiles), None)
            check(pick, "Zu wenige unterschiedliche Anbieterprofile")
            used_profiles.add(pick[0])
            add(week,"social",i,pick[0],"merchant_profile",owner=pick[1])
        for segment, amount in SECOND.items():
            group = [s for s in slots if s["week"] == week and s["segment"] == segment]
            check(len(group) == QUOTAS[segment])
            reviewed = set(ordered([s["id"] for s in group], "second")[:amount])
            for s in group:
                s["double_review"] = s["id"] in reviewed

    payload = dict(version=1, seed=SEED, start=start.isoformat(), zone="Europe/Vienna",
                   attribution=directory["attribution"], license=directory["licenseUrl"],
                   inputs={name:sha256((ROOT / name).read_bytes()).hexdigest() for name in INPUTS},
                   slots=sorted(slots,key=lambda s:(s["at"], s["id"])))
    return seal(payload)


def independent_template(frozen):
    return [{"id":s["id"], "district":s["district"], "kind":s["kind"],
             "url":"", "selection_basis":"", "selected_at":"", "selector":"",
             "selected_without_pipeline":False}
            for s in verify(frozen)["slots"] if s["segment"] == "independent"]


def release(frozen, additions, now):
    """Lock independent inputs before the first week. A gap stays a gap."""
    study = verify(frozen)
    cutoff = datetime.combine(date.fromisoformat(study["start"]), time(), VIENNA)
    check(now < cutoff, "Auswahl muss vor Beginn der ersten Woche abgeschlossen sein")
    baseline = {s["id"]:s for s in independent_template(frozen)}
    check(len(additions) == len(baseline) and {r["id"] for r in additions} == baseline.keys())
    occupied = {s["owner"] for s in study["slots"] if s["owner"]}
    selected = {}
    for row in additions:
        expected = baseline[row["id"]]
        check(set(row) == set(expected) and all(row[k] == expected[k] for k in ("district","kind")))
        if row == expected:
            continue
        owner = host(row["url"])
        check(owner and owner not in occupied and owner not in {"instagram.com","facebook.com"}, "Eigenständige Website prüfen")
        check(row["selected_without_pipeline"] is True and moment(row["selected_at"]) <= now)
        check(row["selection_basis"] in ("field_walk","independent_directory","independent_panel"))
        code(row["selector"])
        occupied.add(owner)
        selected[row["id"]] = row["url"]
    keyed, tasks = [], []
    for s in study["slots"]:
        url = s["url"] or selected.get(s["id"])
        key = digest([frozen["fingerprint"], "capture", s["id"]])[:20]
        keyed.append(dict(s, capture_id=key, available=bool(url)))
        if url:
            tasks.append(dict(id=key, week=s["week"], at=s["at"], url=url, status="pending",
                              captured_at="", collector="", proof_ref="", excerpt=""))
    locked = seal(dict(plan=frozen["fingerprint"], independent=digest(additions), assignments=keyed,
                       tasks=digest(tasks), released_at=now.isoformat()))
    return locked, tasks


def blind(locked, template, returned, week, now):
    meta = verify(locked)
    check(digest(template) == meta["tasks"] and week in range(1,5))
    assigned = {s["capture_id"]:s for s in meta["assignments"] if s["week"] == week}
    expected = {r["id"]:r for r in template if r["id"] in assigned}
    selected = [r for r in returned if r["id"] in assigned]
    check(len(selected) == len(expected) and {r["id"] for r in selected} == expected.keys())
    check({r["id"] for r in returned} <= {r["id"] for r in template})
    forms = {"A":[], "B":[]}
    counts = Counter({"missing_source":len(assigned)-len(expected)})
    progress = {name:Counter() for name in QUOTAS}
    for task in assigned.values():
        progress[task["segment"]]["planned"] += 1
        if not task["available"]:
            progress[task["segment"]]["missing_source"] += 1
    link, proofs = [], set()
    for row in selected:
        original = expected[row["id"]]
        check(set(row) == set(original) and all(row[k] == original[k] for k in ("week","url","at")))
        check(row["status"] in ("ok","unavailable","missed"), "Jede geplante Aufnahme abschließen oder Ausfall markieren")
        counts[row["status"]] += 1
        segment = assigned[row["id"]]["segment"]
        progress[segment][row["status"]] += 1
        check(moment(row["at"]) <= now, "Zeitfenster noch nicht erreicht")
        collector = code(row["collector"])
        if row["status"] == "missed":
            continue
        when = moment(row["captured_at"])
        check(moment(row["at"]) <= when <= now)
        if when - moment(row["at"]) > timedelta(hours=2):
            counts["late"] += 1
            progress[segment]["late"] += 1
        if row["status"] == "unavailable":
            continue
        proof = code(row["proof_ref"])
        check(proof not in proofs, "Jede Aufnahme braucht einen eigenen Beleg")
        proofs.add(proof)
        excerpt = row["excerpt"].strip()
        check(0 < len(excerpt) <= 4000 and not re.search(r"https?://|@\w|(?:\d[ /()-]*){9,}", excerpt),
              "Nur notwendige, bereinigte Belegauszüge verwenden")
        for group in ("A","B"):
            if group == "B" and not assigned[row["id"]]["double_review"]:
                continue
            key = digest([locked["fingerprint"], group, row["id"]])[:20]
            forms[group].append(dict(id=key, excerpt=excerpt, reviewer="", labels=[]))
            link.append(dict(id=key, group=group, capture_id=row["id"], segment=segment, collector=collector, proof_ref=proof))
    for group in forms:
        forms[group].sort(key=lambda s:s["id"])
    private = seal(dict(week=week, release=locked["fingerprint"], captured=digest(selected),
                        counts=dict(counts), progress=progress, keys=link, forms=digest(forms)))
    return private, forms


def compare(private, originals, completed):
    meta = verify(private)
    check(digest(originals) == meta["forms"] and set(completed) == {"A","B"})
    mapping = {row["id"]:row for row in meta["keys"]}
    judges = {"A":set(), "B":set()}
    labels = {}
    collectors = {row["collector"] for row in meta["keys"]}
    for group in ("A","B"):
        tasks = {r["id"]:r for r in originals[group]}
        rows = completed[group]
        check(len(rows) == len(tasks) and {r["id"] for r in rows} == tasks.keys())
        for row in rows:
            key = row["id"]
            check(row["excerpt"] == tasks[key]["excerpt"], "Beleg nachträglich verändert")
            assignment = mapping[key]
            judge = code(row["reviewer"])
            check(judge not in collectors, "Beleg und Bewertung personell trennen")
            judges[group].add(judge)
            values = set(row["labels"])
            check(values and len(values) == len(row["labels"]))
            check(values in ({"none"},{"unclear"}) or values <= {"free","bogo","discount30"})
            labels.setdefault(assignment["capture_id"], []).append(values)
    check(judges["A"].isdisjoint(judges["B"]), "Erst- und Zweitprüfung personell trennen")
    paired = [pair for pair in labels.values() if len(pair)==2]
    segments = {name:Counter(values) for name,values in meta["progress"].items()}
    for assignment in mapping.values():
        if assignment["group"] != "A":
            continue
        result = labels[assignment["capture_id"]]
        group = segments[assignment["segment"]]
        if len(result) == 2:
            group["paired"] += 1
            if result[0] != result[1]:
                group["disagreement"] += 1
                continue
        group.update(result[0])
    return dict(week=meta["week"], counts=meta["counts"], segments=segments, rated=len(labels), paired=len(paired),
                disagreements=sum(a != b for a,b in paired), unknown=sum("unclear" in v[0] for v in labels.values()),
                unresolved=[ref for ref,pair in labels.items() if "unclear" in pair[0] or len(pair)==2 and pair[0]!=pair[1]])


def overview(frozen):
    study = verify(frozen)
    rows = study["slots"]
    selected = [r for r in rows if r["url"]]
    result = ["# Vier Wochen unabhängige Quellenprüfung", "",
              "Privater Auswahlplan. Diese Datei enthält keine beobachteten Deals und keine Trefferquote.",
              "", "Prüfsumme " + frozen["fingerprint"], "",
              f"{len(rows)} Zeitfenster, {len(selected)} vorbelegt mit {len({r['url'] for r in selected})} "
              f"verschiedenen URLs. {len(rows)-len(selected)} unabhängige Auswahlplätze fehlen.", "",
              "| Woche in Wien | Verzeichnis | Unabhängig offen | Ketten | Profile | Kalender | Zweitprüfung |",
              "|---|---:|---:|---:|---:|---:|---:|"]
    for i in range(4):
        start = date.fromisoformat(study["start"]) + timedelta(weeks=i)
        result.append(f"| {start:%d.%m.} bis {start+timedelta(days=6):%d.%m.%Y} | 23 | 23 | 8 | 4 | 2 | 12 |")
    result += ["", "Die beiden Veranstaltungskalender werden wöchentlich geprüft. Innerhalb jedes Bezirks "
               "sind Gattung, Tag und Uhrzeit der beiden Quellen identisch. Keine Ersetzung ausgefallener Fälle.",
               "", "Für jeden unabhängigen Platz in independent.json sind URL, Auswahlweg, Zeitpunkt "
               "und anonymes Auswahlkürzel einzutragen. Die Person muss ohne Kenntnis der Suchergebnisse "
               "aus einer unabhängigen Liste oder vor Ort auswählen. Unbesetzte Plätze unverändert lassen.",
               "", "Unter scripts/source-sample/README.md stehen die Schritte für die Freigabe zur Datenerfassung, "
               "die getrennten Prüfungen und den Abgleich. Der Plan löst keine Abrufe oder Veröffentlichungen aus.",
               "", study["attribution"]+" · "+study["license"]]
    return "\n".join(result)+"\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("step", choices=("plan","release","blind","compare"))
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--source", type=Path)
    parser.add_argument("--start", type=date.fromisoformat)
    parser.add_argument("--week", type=int)
    args = parser.parse_args()
    base = args.source
    now = datetime.now(VIENNA)
    if args.step == "plan":
        check(args.start and args.start > now.date(), "Künftigen Montag wählen")
        frozen = plan(args.start)
        files = {"plan.json":frozen, "independent.json": independent_template(frozen),
                 "Uebersicht.md":overview(frozen)}
    elif args.step == "release":
        locked, tasks = release(read(base/"plan.json"), read(base/"independent.json"), now)
        files = {"private.json":locked, "original.json":tasks, "captures.json":tasks}
    elif args.step == "blind":
        private, forms = blind(read(base/"private.json"), read(base/"original.json"),
                               read(base/"captures.json"), args.week, now)
        files = {"private.json":private, "original.json":forms, "A.json":forms["A"], "B.json":forms["B"]}
    else:
        results = compare(read(base/"private.json"), read(base/"original.json"),
                          {group:read(base/(group+".json")) for group in ("A","B")})
        files = {"audit.json":results}
    save(args.out, files)
    print("Privater Schritt abgeschlossen. Keine Daten übertragen.")


if __name__ == "__main__":
    main()
