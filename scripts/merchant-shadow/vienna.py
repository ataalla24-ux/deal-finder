"""Read-only projection of the Vienna merchant ledger. No fetches or raw copy."""
from collections import Counter
from dataclasses import dataclass
from datetime import datetime
import hashlib
import json
import re
from pathlib import Path
from urllib.parse import urlsplit

from store import digest, fingerprint, require

HERE = Path(__file__).resolve().parent
LEDGER = HERE.parents[1] / "source-state/vienna-daily.json"
HISTORY = HERE.parent / "vienna-hold-snapshot.json"
REFERENCE = HERE / "unbound-reference.json"
LANES = ("websites", "offers", "sitemaps")


def slot_of(timestamp):
    dt = datetime.fromisoformat(timestamp.replace("Z", "+00:00"))
    require(dt.tzinfo is not None)
    return int(dt.timestamp() // 3600)


def target_keys(url, lane):
    # Match dailyTaskKey and siteHost. Never store query strings or URLs.
    parsed = urlsplit(url)
    require(parsed.scheme in ("https", "http") and parsed.hostname and not parsed.username)
    hostname = parsed.hostname.encode("idna").decode().removeprefix("www.")
    return digest([url, lane]), hashlib.sha256(hostname.encode()).hexdigest()


def historical_slots(ids, groups):
    # Matching an ordered prefix explains age. It cannot establish a binding,
    # an attempt, a receipt or permission to retry.
    history = {}
    start = 0
    for group in groups:
        size = group["count"]
        require(size > 0 and slot_of(group["reservedAt"]) == group["slot"])
        part = ids[start:start + size]
        if len(part) != size or digest(part) != fingerprint(group["digest"]):
            break
        history.update(dict.fromkeys(part, group["slot"]))
        start += size
    return history


def reservations(data, groups):
    ids = [fingerprint(value) for value in data.get("unconfirmed", [])]
    require(len(ids) == len(set(ids)))
    manifests = list(data.get("heldReservations", []))
    if data["report"].get("status") == "reserved":
        current = data.get("reservation")
        if current:
            require(current["version"] == 1 and current["slot"] == data["lastSlot"])
            size = len(current["targets"])
            manifests.append({
                **current, "resolved": {}, "reservedAt": data["reservedAt"],
                "hosts": current.get("hosts", ids[len(ids)-size:]),
            })
    bindings = {}
    for manifest in manifests:
        slot = manifest["slot"]
        require(slot_of(manifest["reservedAt"]) == slot and slot <= data["lastSlot"])
        hosts = manifest["hosts"]
        targets = manifest["targets"]
        resolved = manifest["resolved"]
        require(len(hosts) == len(targets) == len(set(targets)) == len(set(hosts)))
        require(isinstance(resolved, dict) and set(resolved) <= set(targets))
        for host, task in zip(hosts, targets):
            fingerprint(host)
            fingerprint(task)
            if task in resolved:
                fingerprint(resolved[task])
                continue
            require(host not in bindings)
            bindings[host] = (host, slot, task, "bound")
    require(bindings.keys() <= set(ids))
    # Bound hosts can leave the queue or move independently of the unbound prefix.
    history = historical_slots([h for h in ids if h not in bindings], groups)
    return [(bindings[key] if key in bindings else
             (key, history.get(key), None, "historic" if key in history else "unassigned"))
            for key in ids]


def unbound_audit(holds, groups, reference):
    """Report only totals. Neither equal counts nor old group membership prove identity."""
    n = reference["groupCount"]
    expected = reference["count"]
    require(type(n) is int and n > 0 and type(expected) is int and expected > 0)
    require(re.fullmatch("[a-f0-9]{40}", reference["reference"]))
    prefix = groups[:n]
    counts = Counter(slot for _, slot, task, _ in holds if task is None)
    unbound = sorted(host for host, _, task, _ in holds if task is None)
    matched = sum(counts[g["slot"]] == g["count"] for g in prefix)
    return dict(expected=expected, observed=len(unbound), groups=n, matched_groups=matched,
                unmatched=len(unbound) - sum(counts[k] for k in {g["slot"] for g in prefix}),
                set_mismatch=int(digest(unbound) != fingerprint(reference["sortedDigest"])),
                history_mismatch=int(digest(prefix) != fingerprint(reference["groupsDigest"])))


def card_record(target, url, card):
    # Use stable source IDs. Another proof or a fresh check alone must not
    # create an additional review. A changed price, condition or date must.
    require(isinstance(card["id"], str) and card["id"].strip())
    fields = ("brand", "type", "title", "description", "distance", "validOn", "expires",
              "validUntil", "validFrom", "redemptionConditions", "membershipRequired",
              "price", "originalPrice", "minimumSpend", "quantity")
    facts = {k: " ".join(v.split()) if isinstance(v, str) else v
             for k in fields if (v := card.get(k)) is not None}
    proof = card.get("evidence") or {}
    content = proof.get("contentHash")
    evidence = digest([url, fingerprint(content)]) if content and proof.get("sourceUrl") == url else None
    return target, digest(card["id"]), digest(facts), evidence


@dataclass
class Inventory:
    slot: int
    reservations: list
    observations: list
    offers: list
    unbound_audit: dict | None = None

    def records(self):
        return {"reservations": self.reservations, "observations": self.observations,
                "offers": self.offers}

    def reviewable(self):
        blocked = {r[0] for r in self.reservations}
        available = {target for _, target, host, _, outcome, _ in self.observations
                     if host not in blocked and outcome == "ok"}
        return {(offer, version) for target, offer, version, proof in self.offers
                if target in available and proof}


def inventory(data, groups):
    require(data["version"] == 1 and type(data["lastSlot"]) is int and data["lastSlot"] > 0)
    holds = reservations(data, groups)
    records, items = [], []
    for lane in LANES:
        for url, row in data[lane].items():
            target, host = target_keys(url, lane)
            slot_of(row["checkedAt"])
            outcome = row["status"]
            require(outcome in ("ok", "deferred"))
            version = digest([row.get("offerHash"), row.get("proof"), row.get("reason"),
                              row.get("retryAt"), row.get("httpStatus")])
            records.append((lane, target, host, row["checkedAt"], outcome, version))
            field = "homepageDeals" if lane == "websites" else "deals"
            cards = row.get(field, [])
            require(isinstance(cards, list))
            items.extend(card_record(target, url, card) for card in cards)
    return Inventory(data["lastSlot"], sorted(holds), sorted(records), sorted(items))


def read_inventory():
    data = json.loads(LEDGER.read_bytes())
    history = json.loads(HISTORY.read_bytes())
    source = inventory(data, history["groups"])
    source.unbound_audit = unbound_audit(source.reservations, history["groups"],
                                         json.loads(REFERENCE.read_bytes()))
    return source


def differences(db, snapshot, source):
    """Compare exact keys and versions in both directions. Equal totals are insufficient."""
    counts = {}
    for table, rows in source.records().items():
        actual = Counter(r[1:] for r in db.execute(f"SELECT * FROM {table} WHERE snapshot=?", (snapshot,)))
        expected = Counter(rows)
        counts[table] = sum((expected - actual).values()) + sum((actual - expected).values())
    queued = set(db.execute("SELECT offer,version FROM decisions JOIN outbox USING(id)"))
    counts["missing_review_intents"] = len(source.reviewable() - queued)
    counts["orphaned_decisions"] = db.execute(
        "SELECT COUNT(*) FROM decisions LEFT JOIN outbox USING(id) WHERE outbox.id IS NULL").fetchone()[0]
    return counts


def mirror(store, source):
    identity = digest([source.slot, source.records()])
    db = store.db
    with store.transaction():
        last = db.execute("SELECT id,source_digest,slot FROM snapshots ORDER BY id DESC LIMIT 1").fetchone()
        if last and last[1] == identity:
            require(not any(differences(db, last[0], source).values()))
            return last[0]
        require(not last or source.slot >= last[2])
        sid = db.execute("INSERT INTO snapshots(source_digest,slot,imported_at) VALUES(?,?,?)",
                         (identity, source.slot, int(store.clock()))).lastrowid
        for table, rows in source.records().items():
            if rows:
                markers = ",".join("?" * (1 + len(rows[0])))
                db.executemany(f"INSERT INTO {table} VALUES({markers})", ((sid, *row) for row in rows))
        # Never overwrite the original binding or silently take a different
        # reservation for the same host and hourly slot.
        conflict = db.execute("""SELECT 1 FROM reservations a JOIN reservations b
            ON a.slot=b.slot AND a.host=b.host AND a.target<>b.target
            WHERE a.snapshot=? AND b.snapshot<? LIMIT 1""", (sid, sid)).fetchone()
        require(conflict is None)
        prior = set() if not last else set(db.execute(
            "SELECT host,slot,target,evidence FROM reservations WHERE snapshot=?", (last[0],)))
        current = set(source.reservations)
        for record in sorted(current - prior):
            store.event(digest(record[:3]), "hold_observed", record)
        for record in sorted(prior - current):
            store.event(digest(record[:3]), "hold_no_longer_listed", record)
        for offer, version in sorted(source.reviewable()):
            store.decide(offer, version)
        require(not any(differences(db, sid, source).values()))
        store.event(identity, "snapshot_matched", sid)
        return sid
