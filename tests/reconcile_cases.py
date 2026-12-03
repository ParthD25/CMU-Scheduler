"""Random synthetic terms and random hand changes for the round 4 reconcile (review, 2026-11-22): a hand change saved
for one student leaves that student's requirement rows as Mark final reads them (overrides.reconcile_requirements, TS
twin advisor-scope.ts reconcileRequirements). Shared by tests/test_exemption_edges.py (the property, in Python) and
src/lib/reconcile-parity.test.mjs (the same changes read by final-check.ts, and the TS twin run on every input the
Python one was given). Not a test module itself. Synthetic ids only.

    python tests/reconcile_cases.py FIRST_SEED LAST_SEED     one JSON line per hand change tried (see changes())
"""
from __future__ import annotations

import json
import random
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from scheduler import webapi  # noqa: E402
from scheduler.models import COURSE_MARK, EXEMPT_FIRST_ONLY, FILL_BY_SEATS, exempt_rule_key  # noqa: E402
from scheduler.webapi import PayloadError, dataset_from_json, dispatch  # noqa: E402

POOL = ["90-701", "90-702", "90-703", "90-704", "90-705"]
CORES = ["94-700", "94-701"]
SLOTS = [("M", 480), ("T", 480), ("W", 480), ("M", 480), ("MW", 600), ("TR", 600), ("F", 480)]


def term(seed: int) -> dict:
    """A small random term as a schedule op body: one or two programs with the same cores, two to four either-or cells
    built to overlap (the same first course, a cell inside another, question 4's three cells, or by chance), one to four
    students with exemptions (most cells answered "Just the named course"), picks, "Either: fill by seats", Master
    replacements, and office rows, most of them locked, some at one time so that locks clash."""
    rng = random.Random(seed * 7919 + 11)
    x, a, b, c, e = rng.sample(POOL, len(POOL))
    shape = rng.choice(["same_first", "q4", "subset", "chain", "free"])
    names = ["P", "Q"] if rng.random() < 0.4 else ["P"]
    who = lambda: rng.choice([[], list(names), ["P"]])  # noqa: E731
    cells = {"same_first": [[x, a], [x, b], [c, e]], "q4": [[x, a, b], [e, b], [x, a]], "subset": [[x, a, b], [x, a]],
             "chain": [[x, a], [a, b], [b, c]]}.get(shape) or [rng.sample(POOL, rng.choice([2, 3])) for _ in range(3)]
    groups = [{"id": f"c{i}", "courses": cs, "programs": who()} for i, cs in enumerate(cells[: rng.choice([2, 3, 4])])]
    sections, keys_of = [], {}
    for course in [*POOL, *CORES]:
        if rng.random() < 0.04:
            continue
        for letter in ["A", "B"][: rng.choice([1, 1, 2])]:
            days, start = rng.choice(SLOTS)
            cap = rng.choice([40, 40, 40, 1])
            sections.append({"course": course, "section": letter, "title": course, "units": 12, "mini": "F",
                             "meetings": [] if rng.random() < 0.03 else [{"days": days, "start": start, "end": start + 80}],
                             "capacity": cap, "enrolled": rng.choice([0, 0, 0, cap])})
            keys_of.setdefault(course, []).append(f"{course} {letter}")
    students, exemptions, placements, rows = [], {}, {}, []
    for n in range(rng.choice([1, 2, 2, 3, 4])):
        aid = f"s{n}"
        students.append({"andrew_id": aid, "program": rng.choice(names), "name": ""})
        marks = {}
        if rng.random() < 0.45:
            course = rng.choice([e, *POOL])
            exemptions[aid] = [course]
            marks[f"{COURSE_MARK}{course}"] = "EXEMPT"
        for g in groups:
            roll = rng.random()
            if roll < 0.15:
                marks[g["id"]] = FILL_BY_SEATS
            elif roll < 0.27:
                marks[g["id"]] = rng.choice(g["courses"])
        if rng.random() < 0.08:
            marks[f"{COURSE_MARK}94-700"] = rng.choice(POOL)
        if marks:
            placements[aid] = marks
        gone = set(exemptions.get(aid, []))
        for course in rng.sample([*POOL, *CORES], rng.choice([0, 1, 2, 2, 3])):
            if course in keys_of and course not in gone:
                rows.append([aid, course, rng.choice(keys_of[course]), rng.random() < 0.8])
    rules = {exempt_rule_key(p, g["courses"]): EXEMPT_FIRST_ONLY for p in names for g in groups if rng.random() < 0.85}
    programs = [{"name": p, "core_courses": [*POOL, *CORES], "core_unit_target": 0, "elective_units": 0,
                 "advisor_emails": "", "director_emails": ""} for p in names]
    dataset = {"v": 1, "sections": sections, "students": students, "programs": programs, "exemptions": exemptions,
               "placements": placements, "placement_groups": groups, "exempt_rules": rules}
    return {"op": "schedule", "dataset": dataset, "locks": "keep", "settings": {"place_tba": rng.random() < 0.85},
            "programs": [], "assignments": rows, "unplaced": []}


def _change(rng: random.Random, body: dict, version: dict) -> dict | None:
    """One random hand change as Review sends it (apply_move): a move, an add, a drop, a switch to another course of a
    set the student holds a course of, or a swap for any other course; None when the student has nothing to change."""
    ds = dataset_from_json(body["dataset"])
    aid = rng.choice(sorted(ds.students))
    held = {r[1]: r[2] for r in version["assignments"] if r[0] == aid}
    prog = ds.programs.get(ds.students[aid].program)
    courses = sorted(ds.courses())
    if not courses or prog is None:
        return None
    pick_key = lambda course: rng.choice([s.key for s in ds.sections_for(course)]) if ds.sections_for(course) else None  # noqa: E731
    kind = rng.choice(["move", "add", "drop", "switch", "switch", "swap"])
    out = {"andrew_id": aid, "lock": rng.random() < 0.7, "confirm_over_capacity": True, "confirm_over_room": True}
    if kind in ("move", "drop") and held:
        course = rng.choice(sorted(held))
        to = None if kind == "drop" else pick_key(course)
        return {**out, "course": course, "to": to}
    if kind == "switch" and held:
        options = [(d, c) for g in ds.sets_for(aid) for d in g.courses if d in held for c in g.courses
                   if c != d and c not in held and ds.sections_for(c)]
        if options:
            d, c = rng.choice(sorted(options))
            return {**out, "course": c, "to": pick_key(c), "also_drop": d}
    if kind == "swap" and held:
        d = rng.choice(sorted(held))
        c = rng.choice([c for c in courses if c not in held and c != d] or [d])
        if c != d:
            return {**out, "course": c, "to": pick_key(c), "also_drop": d}
    course = rng.choice([c for c in [*prog.core_courses, *courses] if c not in held] or courses)
    return {**out, "course": course, "to": pick_key(course)}


def _as_batch(body: dict, before: dict, after: dict, change: dict, place_tba: bool) -> dict:
    """Round 9: the change made as a batch makes it (the move op's placements; the rows of the courses it names taken
    out, as applyAssistantActions takes out the row of each course it moves, places or drops), and the rows
    overrides.reconcile_batch leaves."""
    from scheduler.overrides import reconcile_batch
    from scheduler.webapi import schedule_from_json

    ds = dataset_from_json(body["dataset"])
    named = {change["course"], change.get("also_drop")}
    raw = [u for u in before["unplaced"] if not (u[0] == change["andrew_id"] and u[1] in named)]
    was, _ = schedule_from_json(before["assignments"], before["unplaced"], ds)
    sch, _ = schedule_from_json(after["assignments"], raw, ds)
    reconcile_batch(ds, was, sch, place_tba)
    return {"raw": raw, "left": [[u.andrew_id, u.course, u.reason] for u in sch.unplaced]}


def changes(seed: int, steps: int = 6):
    """The term's first build, then `steps` random hand changes, each on the version the one before left (a refused
    change leaves it). One dict per change tried: the dataset, the version before (`before`: assignments and
    unplaced), the change, and either `refused` (the op's words) or the version after (`after`), with `reconciled`:
    the student the op reconciled, the rows reconcile_requirements was given and the rows it left (the TS twin's
    input and expected answer), with the term's TBA answer it was given (round 9: `place_tba`). Round 9 also gives
    `batch`: the same change made as a batch makes it (assistant-plan.ts applyAssistantActions: the rows of the courses
    it names taken out, `raw`), and the rows overrides.reconcile_batch leaves (`left`), for the TS twin."""
    body = term(seed)
    built = dispatch(body)
    version = {"assignments": built["assignments"], "unplaced": built["unplaced"]}
    rng = random.Random(seed)
    seen: list[dict] = []
    real = webapi.reconcile_requirements

    def spy(ds, sch, aid, place_tba=True):
        given = [[u.andrew_id, u.course, u.reason] for u in sch.unplaced]
        real(ds, sch, aid, place_tba)
        seen.append({"andrew_id": aid, "assignments": [[a, c, k, (a, c) in sch.locked] for (a, c), k in sorted(sch.assignments.items())],
                     "given": given, "left": [[u.andrew_id, u.course, u.reason] for u in sch.unplaced],
                     "place_tba": place_tba})

    webapi.reconcile_requirements = spy
    try:
        for _ in range(steps):
            change = _change(rng, body, version)
            if change is None:
                continue
            seen.clear()
            row = {"seed": seed, "dataset": body["dataset"], "settings": body["settings"], "before": version, "change": change}
            try:
                after = dispatch({"op": "apply_move", "dataset": body["dataset"], "settings": body["settings"],
                                  "programs": [], "assignments": version["assignments"], "unplaced": version["unplaced"],
                                  **change})
            except PayloadError as exc:
                yield {**row, "refused": str(exc)}
                continue
            version = {"assignments": after["assignments"], "unplaced": after["unplaced"]}
            assert len(seen) == 1 and seen[0]["andrew_id"] == change["andrew_id"], seen
            yield {**row, "after": version, "suggest_fix": after["suggest_fix"], "reconciled": seen[0],
                   "batch": _as_batch(body, row["before"], version, change, seen[0]["place_tba"])}
    finally:
        webapi.reconcile_requirements = real


if __name__ == "__main__":
    first, last = int(sys.argv[1]), int(sys.argv[2])
    for seed in range(first, last):
        for case in changes(seed):
            sys.stdout.write(json.dumps(case) + "\n")
