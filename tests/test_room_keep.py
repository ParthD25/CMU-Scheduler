"""Which locked rows a room past its seats keeps (the owner, 2026-11-20): scheduler/room_keep.py. The cases in
tests/fixtures/room_keep_vectors.json are read by src/lib/room-keep.test.mjs too, so the engine and the server's build
gate (store.ts createRun) agree on every one."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from scheduler.models import Dataset, Meeting, Program, Schedule, Section, Student
from scheduler.room_keep import parse_rows, protected_pairs
from scheduler.webapi import PayloadError, dataset_to_json, dispatch

CASES = json.loads((Path(__file__).parent / "fixtures" / "room_keep_vectors.json").read_text(encoding="utf-8"))["cases"]


def _schedule(rows) -> Schedule:
    sch = Schedule()
    for aid, course, key, locked in rows:
        sch.assignments[(aid, course)] = key
        if locked:
            sch.locked.add((aid, course))
    return sch


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_the_shared_vectors(case):
    base = _schedule(case["rows"])
    confirmed = [(*pair.split("|", 1), key) for pair, key in (case["roomConfirmed"] or {}).items()]
    got = protected_pairs(base, case["masterSeed"] or [], confirmed)
    assert sorted(f"{a}|{c}|{base.assignments[(a, c)]}" for a, c in got) == sorted(case["protected"])


def test_no_base_protects_nothing():
    assert protected_pairs(None, [("s1", "95-703", "95-703 A")], []) == frozenset()


@pytest.mark.parametrize("raw", ["x", {"a": 1}, [["s1", "95-703"]], [["s1", "95-703", 3]], [["", "95-703", "95-703 A"]],
                                 [["s" * 41, "95-703", "95-703 A"]], [["s1", "95-703", "K" * 61]]])
def test_parse_rows_refuses_a_bad_shape(raw):
    with pytest.raises(ValueError):
        parse_rows(raw, "master_seed")


def test_parse_rows_reads_lists_and_missing():
    assert parse_rows(None, "master_seed") == []
    assert parse_rows([["s1", "95-703", "95-703 A"]], "room_confirmed") == [("s1", "95-703", "95-703 A")]


def test_the_schedule_op_refuses_a_bad_master_seed_or_room_confirmed():
    sec = Section("10-100", "A", "Course 10-100", 12, "F", [Meeting("MW", 540, 620)], 3, 0, "R 1", 3, max_enrollment=3)
    ds = Dataset({sec.key: sec}, {"s1": Student("s1", "P")}, {"P": Program("P", ["10-100"], 12, 0)}, {}, records_max=True)
    for name in ("master_seed", "room_confirmed"):
        body = {"op": "schedule", "dataset": dataset_to_json(ds), "settings": {}, "locks": "keep",
                "assignments": [], "unplaced": [], name: [["s1", "10-100"]]}
        with pytest.raises(PayloadError, match=name):
            dispatch(body)
        body[name] = [["s1", "10-100", "10-100 A"]]
        assert dispatch(body)["fire_limit"] == []
