"""Private, local SQLite mirror. Contains no transport and never grants approval."""
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
import time
from contextlib import contextmanager


def digest(value):
    encoded = json.dumps(value, separators=(",", ":"), ensure_ascii=False, sort_keys=True)
    return hashlib.sha256(encoded.encode()).hexdigest()


def require(condition):
    if not condition:
        raise ValueError("Invalid shadow state")


def fingerprint(value):
    require(isinstance(value, str) and re.fullmatch("[a-f0-9]{64}", value))
    return value


SCHEMA = """
CREATE TABLE IF NOT EXISTS snapshots(
    id INTEGER PRIMARY KEY,
    source_digest TEXT NOT NULL UNIQUE,
    slot INTEGER NOT NULL,
    imported_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS reservations(
    snapshot INTEGER REFERENCES snapshots NOT NULL,
    host TEXT NOT NULL,
    slot INTEGER,
    target TEXT,
    evidence TEXT NOT NULL CHECK(evidence IN ('bound','historic','unassigned')),
    PRIMARY KEY(snapshot,host),
    UNIQUE(snapshot,target)
);
CREATE TABLE IF NOT EXISTS observations(
    snapshot INTEGER REFERENCES snapshots NOT NULL,
    lane TEXT NOT NULL,
    target TEXT NOT NULL,
    host TEXT NOT NULL,
    checked_at TEXT NOT NULL,
    outcome TEXT NOT NULL CHECK(outcome IN ('ok','deferred')),
    source_version TEXT NOT NULL,
    PRIMARY KEY(snapshot,target)
);
CREATE TABLE IF NOT EXISTS offers(
    snapshot INTEGER NOT NULL,
    target TEXT NOT NULL,
    offer TEXT NOT NULL,
    version TEXT NOT NULL,
    evidence TEXT,
    PRIMARY KEY(snapshot,target,offer),
    FOREIGN KEY(snapshot,target) REFERENCES observations(snapshot,target)
);
CREATE TABLE IF NOT EXISTS decisions(
    id TEXT PRIMARY KEY NOT NULL,
    offer TEXT NOT NULL,
    version TEXT NOT NULL,
    action TEXT NOT NULL CHECK(action='shadow_review'),
    UNIQUE(offer,version)
);
CREATE TABLE IF NOT EXISTS outbox(
    id TEXT PRIMARY KEY NOT NULL REFERENCES decisions,
    state TEXT NOT NULL CHECK(state IN ('pending','leased','started','unknown','confirmed')),
    token TEXT,
    deadline INTEGER,
    receipt TEXT UNIQUE,
    CHECK ((state='pending') = (token IS NULL)),
    CHECK ((state IN ('leased','started')) = (deadline IS NOT NULL)),
    CHECK ((state='confirmed') = (receipt IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS events(
    id INTEGER PRIMARY KEY,
    subject TEXT NOT NULL,
    occurred_at INTEGER NOT NULL,
    kind TEXT NOT NULL,
    detail TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS by_subject ON events(subject);
"""
# Only the outbox projection changes in place. Old reservations, observations
# and decisions remain queryable even after disappearing from the source file.
FROZEN = ("snapshots", "reservations", "observations", "offers", "decisions", "events")


class Store:
    def __init__(self, path, clock=time.time):
        self.clock = clock
        path = Path(path)
        checkout = Path(__file__).resolve().parents[2]
        require(not path.resolve().is_relative_to(checkout))
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        require(not path.is_symlink() and not path.parent.is_symlink())
        require(not path.parent.stat().st_mode & 0o077)
        fd = os.open(path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        try:
            require(not os.fstat(fd).st_mode & 0o077)
        finally:
            os.close(fd)
        self.db = sqlite3.connect(path, isolation_level=None, timeout=5)
        marker = self.db.execute("PRAGMA application_id").fetchone()[0]
        if marker == 0 and not self.db.execute("SELECT 1 FROM sqlite_schema LIMIT 1").fetchone():
            self.db.execute("PRAGMA application_id=0x46534D52")
            self.db.execute("PRAGMA user_version=1")
        elif marker != 0x46534D52 or self.db.execute("PRAGMA user_version").fetchone()[0] != 1:
            self.db.close()
            raise ValueError("Not a compatible shadow database")
        self.db.execute("PRAGMA foreign_keys=ON")
        self.db.execute("PRAGMA recursive_triggers=ON")
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA synchronous=FULL")
        self.db.executescript(SCHEMA)
        for table in FROZEN:
            for operation in ("UPDATE", "DELETE"):
                self.db.execute(f"""CREATE TRIGGER IF NOT EXISTS lock_{table}_{operation}
                    BEFORE {operation} ON {table}
                    BEGIN SELECT RAISE(ABORT,'immutable shadow record'); END""")

    def close(self):
        self.db.close()

    @contextmanager
    def transaction(self):
        self.db.execute("BEGIN IMMEDIATE")
        try:
            yield
            self.db.execute("COMMIT")
        except BaseException:
            if self.db.in_transaction:
                self.db.execute("ROLLBACK")
            raise

    def event(self, subject, kind, detail):
        require(self.db.in_transaction)
        self.db.execute("INSERT INTO events(subject,occurred_at,kind,detail) VALUES (?,?,?,?)",
                        (fingerprint(subject), int(self.clock()), kind, digest(detail)))

    def decide(self, offer, version):
        """One local review intent per offer version, inside the caller's transaction."""
        require(self.db.in_transaction)
        key = digest(["shadow_review", fingerprint(offer), fingerprint(version)])
        inserted = self.db.execute(
            "INSERT INTO decisions VALUES(?,?,?,'shadow_review') ON CONFLICT(id) DO NOTHING",
            (key, offer, version)).rowcount
        if inserted:
            self.db.execute("INSERT INTO outbox(id,state) VALUES(?,'pending')", (key,))
            self.event(key, "review_requested", [offer, version])
        return key

    def _expire(self, now):
        for key, state, token in self.db.execute(
                "SELECT id,state,token FROM outbox WHERE deadline<=?", (now,)).fetchall():
            # Only pre-start leases can safely return to pending. A started
            # attempt stays unknown until its own exact receipt is reconciled.
            retry = state == "leased"
            updated = "pending" if retry else "unknown"
            self.db.execute("UPDATE outbox SET state=?,token=?,deadline=NULL WHERE id=?",
                            (updated, None if retry else token, key))
            self.event(key, "expired_" + updated, token)

    def recover(self):
        with self.transaction():
            self._expire(int(self.clock()))

    def lease(self, key, ttl=60):
        require(isinstance(ttl, int) and 0 < ttl <= 3600)
        token = secrets.token_hex(24)
        with self.transaction():
            now = int(self.clock())
            self._expire(now)
            changed = self.db.execute("""UPDATE outbox SET state='leased',token=?,deadline=?
                WHERE id=? AND state='pending'""", (token, now + ttl, fingerprint(key))).rowcount
            if changed:
                self.event(key, "leased", token)
                return token
        return None

    def start(self, key, token):
        with self.transaction():
            now = int(self.clock())
            changed = self.db.execute("""UPDATE outbox SET state='started'
                WHERE id=? AND state='leased' AND token=? AND deadline>?""",
                (key, token, now)).rowcount
            require(changed == 1)
            self.event(key, "started", token)

    def confirm(self, key, token, receipt):
        """Simulated receipt, never inferred from an HTTP status or an expired lease."""
        fingerprint(receipt)
        with self.transaction():
            result = self.db.execute(
                "SELECT state,receipt FROM outbox WHERE id=? AND token=?", (key, token)).fetchone()
            require(result is not None)
            state, prior = result
            if state == "confirmed":
                require(prior == receipt)
                return False
            require(state in ("started", "unknown"))
            self.db.execute("UPDATE outbox SET state='confirmed',deadline=NULL,receipt=? WHERE id=?",
                            (receipt, key))
            self.event(key, "confirmed", [token, receipt])
            return True
