"""Local SQLite store: every saved run (per term / programs) and an audit log of manual edits."""
from __future__ import annotations

import hashlib
import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

from .models import Dataset, Schedule, Unplaced

DEFAULT_DB = Path("data") / "history.db"

SCHEMA = """
CREATE TABLE IF NOT EXISTS runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL,
    term TEXT NOT NULL,
    label TEXT,
    programs TEXT,
    inputs_hash TEXT,
    settings_json TEXT,
    metrics_json TEXT
);
CREATE TABLE IF NOT EXISTS assignments (
    run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    andrew_id TEXT NOT NULL,
    course TEXT NOT NULL,
    section_key TEXT NOT NULL,
    locked INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (run_id, andrew_id, course)
);
CREATE TABLE IF NOT EXISTS unplaced (
    run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    andrew_id TEXT NOT NULL,
    course TEXT NOT NULL,
    reason TEXT
);
CREATE TABLE IF NOT EXISTS audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts TEXT NOT NULL,
    user TEXT,
    term TEXT,
    andrew_id TEXT NOT NULL,
    course TEXT NOT NULL,
    from_section TEXT,
    to_section TEXT,
    reason TEXT
);
"""


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def dataset_hash(ds: Dataset) -> str:
    """Fingerprint of the inputs, so a saved run can be matched to the data it used."""
    payload = {
        "sections": sorted((k, s.units, s.mini, s.capacity, s.enrolled, [(m.days, m.start, m.end) for m in s.meetings])
                           for k, s in ds.sections.items()),
        "students": sorted((a, s.program) for a, s in ds.students.items()),
        "programs": sorted((p.name, p.core_courses) for p in ds.programs.values()),
        "exemptions": sorted((a, sorted(c)) for a, c in ds.exemptions.items()),
    }
    return hashlib.sha256(json.dumps(payload, default=str).encode()).hexdigest()[:16]


class History:
    def __init__(self, path: str | Path = DEFAULT_DB):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(self.path, check_same_thread=False)
        self.conn.execute("PRAGMA foreign_keys = ON")
        self.conn.executescript(SCHEMA)

    def close(self) -> None:
        self.conn.close()

    # ---- runs --------------------------------------------------------------
    def save_run(self, sch: Schedule, term: str, label: str = "", programs: list[str] | None = None,
                 ds: Dataset | None = None, settings: dict | None = None, metrics: dict | None = None) -> int:
        with self.conn:
            cur = self.conn.execute(
                "INSERT INTO runs (created_at, term, label, programs, inputs_hash, settings_json, metrics_json)"
                " VALUES (?, ?, ?, ?, ?, ?, ?)",
                (_now(), term, label, ",".join(programs or []), dataset_hash(ds) if ds else None,
                 json.dumps(settings or {}), json.dumps(metrics or {})),
            )
            run_id = cur.lastrowid
            self.conn.executemany(
                "INSERT INTO assignments VALUES (?, ?, ?, ?, ?)",
                [(run_id, a, c, k, int((a, c) in sch.locked)) for (a, c), k in sch.assignments.items()],
            )
            self.conn.executemany(
                "INSERT INTO unplaced VALUES (?, ?, ?, ?)",
                [(run_id, u.andrew_id, u.course, u.reason) for u in sch.unplaced],
            )
        return run_id

    def list_runs(self, term: str | None = None) -> list[dict]:
        q = "SELECT id, created_at, term, label, programs, inputs_hash, metrics_json FROM runs"
        args: tuple = ()
        if term:
            q += " WHERE term = ?"
            args = (term,)
        rows = self.conn.execute(q + " ORDER BY id DESC", args).fetchall()
        keys = ["id", "created_at", "term", "label", "programs", "inputs_hash", "metrics"]
        return [dict(zip(keys, r[:-1] + (json.loads(r[-1] or "{}"),))) for r in rows]

    def load_run(self, run_id: int) -> Schedule:
        sch = Schedule()
        for a, c, k, locked in self.conn.execute(
            "SELECT andrew_id, course, section_key, locked FROM assignments WHERE run_id = ?", (run_id,)
        ):
            sch.assignments[(a, c)] = k
            if locked:
                sch.locked.add((a, c))
        sch.unplaced = [
            Unplaced(a, c, r)
            for a, c, r in self.conn.execute("SELECT andrew_id, course, reason FROM unplaced WHERE run_id = ?", (run_id,))
        ]
        if not sch.assignments and not self.conn.execute("SELECT 1 FROM runs WHERE id = ?", (run_id,)).fetchone():
            raise KeyError(f"no run {run_id}")
        return sch

    def run_settings(self, run_id: int) -> dict:
        row = self.conn.execute("SELECT settings_json FROM runs WHERE id = ?", (run_id,)).fetchone()
        return json.loads(row[0]) if row and row[0] else {}

    def delete_run(self, run_id: int) -> None:
        with self.conn:
            self.conn.execute("DELETE FROM runs WHERE id = ?", (run_id,))

    @staticmethod
    def diff(a: Schedule, b: Schedule) -> list[dict]:
        """Assignments that differ between two schedules."""
        keys = sorted(set(a.assignments) | set(b.assignments))
        return [
            {"andrew_id": k[0], "course": k[1], "before": a.assignments.get(k), "after": b.assignments.get(k)}
            for k in keys
            if a.assignments.get(k) != b.assignments.get(k)
        ]

    # ---- audit -------------------------------------------------------------
    def log_edit(self, andrew_id: str, course: str, from_section: str | None, to_section: str | None,
                 user: str = "", term: str = "", reason: str = "") -> None:
        with self.conn:
            self.conn.execute(
                "INSERT INTO audit (ts, user, term, andrew_id, course, from_section, to_section, reason)"
                " VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (_now(), user, term, andrew_id, course, from_section, to_section, reason),
            )

    def audit_log(self, term: str | None = None, andrew_id: str | None = None) -> list[dict]:
        q = "SELECT ts, user, term, andrew_id, course, from_section, to_section, reason FROM audit WHERE 1=1"
        args: list = []
        if term:
            q += " AND term = ?"
            args.append(term)
        if andrew_id:
            q += " AND andrew_id = ?"
            args.append(andrew_id)
        keys = ["ts", "user", "term", "andrew_id", "course", "from_section", "to_section", "reason"]
        return [dict(zip(keys, r)) for r in self.conn.execute(q + " ORDER BY id DESC", args)]
