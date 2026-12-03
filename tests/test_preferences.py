"""Students' preferred courses (2026-11-20, the build plan 4): the course pick (preferences.apply_preferences, the twin
of src/lib/preferences.ts, pinned by tests/fixtures/preference_vectors.json), the section wish in the engine (only with
Settings.use_preferences on: a soft wish, never past a seat, a clash, the band, a lock, TBA or Z), what the check after
a build says about an unmet wish, and the wire. Synthetic ids only.
"""
from __future__ import annotations

import copy
import json
from pathlib import Path

import pytest

from scheduler import check
from scheduler.balance import BALANCE_BAND
from scheduler.engine import Settings, run
from scheduler.models import Dataset, Meeting, PlacementGroup, Program, Schedule, Section, Student
from scheduler.preferences import apply_preferences, wished_sections
from scheduler.webapi import PayloadError, dataset_from_json, dataset_to_json, dispatch

VECTORS = json.loads((Path(__file__).parent / "fixtures" / "preference_vectors.json").read_text())


def _vector_dataset(case: dict) -> Dataset:
    base = VECTORS["base"]
    sections = {}
    for key in base["sections"]:
        course, letter = key.split(" ")
        sections[key] = Section(course, letter, course, 12, "F", [Meeting("M", 540, 620)], 40, 0)
    for key, timed in case.get("extra_sections", []):
        course, letter = key.split(" ")
        sections[key] = Section(course, letter, course, 12, "F", [Meeting("M", 540, 620)] if timed else [], 40, 0)
    return Dataset(
        sections=sections,
        students={a: Student(a, p) for a, p in base["students"]},
        programs={p: Program(p, list(cores)) for p, cores in base["programs"].items()},
        exemptions={a: set(cs) for a, cs in case["exemptions"].items()},
        placements=copy.deepcopy(case["placements"]),
        placement_groups=[PlacementGroup(g["id"], tuple(g["courses"]), tuple(g["programs"]))
                          for g in base["placement_groups"]],
        preferences=copy.deepcopy(case["preferences"]),
        exempt_rules=dict(case.get("exempt_rules", {})),
    )


@pytest.mark.parametrize("case", VECTORS["cases"], ids=[c["name"] for c in VECTORS["cases"]])
def test_apply_preferences_matches_the_shared_vectors(case):
    ds = _vector_dataset(case)
    before = copy.deepcopy(ds.placements)
    locked = {tuple(p) for p in case["locked"]}
    out = apply_preferences(ds, locked) if case["use"] else ds
    assert out.placements == case["expect_placements"]
    assert ds.placements == before  # never changed
    if out.placements == before:
        assert out is ds  # nothing changed: the same object
    wishes = {f"{a}|{c}": v for (a, c), v in wished_sections(ds).items()}
    assert wishes == case["expect_wishes"]


# ---------- the engine: a preferred section is a soft wish ----------

def _two_sections(cap=3, b_days="T", b_letter="B", students=6, b_meetings=True):
    a = Section("90-700", "A", "Course", 12, "F", [Meeting("M", 540, 620)], cap, 0, max_enrollment=cap)
    b = Section("90-700", b_letter, "Course", 12, "F", [Meeting(b_days, 540, 620)] if b_meetings else [], cap, 0,
                max_enrollment=cap)
    ids = [f"s{i}" for i in range(1, students + 1)]
    return Dataset({a.key: a, b.key: b}, {s: Student(s, "P") for s in ids}, {"P": Program("P", ["90-700"])}, {},
                   records_max=True)


def _with(ds: Dataset, prefs: dict) -> Dataset:
    from dataclasses import replace
    return replace(ds, preferences=prefs)


def _gap(sch: Schedule, ds: Dataset) -> int:
    loads = {k: 0 for k in ds.sections}
    for key in sch.assignments.values():
        loads[key] += 1
    return max(loads.values()) - min(loads.values())


def test_with_the_setting_off_a_wish_changes_nothing():
    plain = _two_sections()
    wished = _with(plain, {"s1": ["90-700 B"]})
    assert run(wished, Settings()).assignments == run(plain, Settings()).assignments
    assert run(wished, Settings(use_preferences=False)).assignments == run(plain, Settings()).assignments


def test_with_the_setting_on_the_student_is_in_the_wished_section_and_the_course_stays_even():
    plain = _two_sections()
    # the section s1 is NOT in when nobody wishes anything, so the wish is what moves them
    want = "90-700 A" if run(plain, Settings()).assignments[("s1", "90-700")] == "90-700 B" else "90-700 B"
    ds = _with(plain, {"s1": [want]})
    sch = run(ds, Settings(use_preferences=True))
    assert sch.assignments[("s1", "90-700")] == want
    assert _gap(sch, ds) <= BALANCE_BAND
    facts = check.facts(ds, sch, Settings(use_preferences=True))
    assert facts["wishes"] == [] and facts["totals"]["wishes"] == 0


def test_a_full_wished_section_is_never_forced():
    ds = _two_sections()
    base = Schedule({(s, "90-700"): "90-700 B" for s in ("s2", "s3", "s4")}, {(s, "90-700") for s in ("s2", "s3", "s4")})
    ds = _with(ds, {"s1": ["90-700 B"]})
    settings = Settings(use_preferences=True)
    sch = run(ds, settings, base=base)
    assert sch.assignments[("s1", "90-700")] == "90-700 A"
    facts = check.facts(ds, sch, settings)
    assert [(w["andrew_id"], w["wanted"], w["has"], w["why"]) for w in facts["wishes"]] == \
        [("s1", "90-700 B", "90-700 A", "full")]
    assert facts["wishes"][0]["options"] == []


def test_a_wished_section_that_clashes_with_a_locked_row_is_never_taken():
    ds = _two_sections()
    other = Section("90-800", "A", "Other", 12, "F", [Meeting("T", 540, 620)], 10, 0, max_enrollment=10)
    ds.sections[other.key] = other
    ds.programs["Q"] = Program("Q", ["90-700", "90-800"])  # only s1 takes 90-800 (Tuesday, like 90-700 B)
    ds.students["s1"] = Student("s1", "Q")
    ds = _with(ds, {"s1": ["90-700 B"]})
    base = Schedule({("s1", "90-800"): "90-800 A"}, {("s1", "90-800")})
    settings = Settings(use_preferences=True)
    sch = run(ds, settings, base=base)
    assert sch.assignments[("s1", "90-700")] == "90-700 A"
    assert [w["why"] for w in check.facts(ds, sch, settings)["wishes"]] == ["clash"]


def test_when_everyone_wishes_one_section_the_band_still_holds():
    ds = _two_sections(cap=6)
    ds = _with(ds, {f"s{i}": ["90-700 B"] for i in range(1, 7)})
    settings = Settings(use_preferences=True)
    sch = run(ds, settings)
    assert _gap(sch, ds) <= BALANCE_BAND
    in_b = sum(1 for k in sch.assignments.values() if k == "90-700 B")
    assert 3 <= in_b <= 3 + BALANCE_BAND
    facts = check.facts(ds, sch, settings)
    assert facts["wishes"] and {w["why"] for w in facts["wishes"]} == {"even"}
    assert len(facts["wishes"]) == 6 - in_b


@pytest.mark.parametrize("kind", ["z", "tba"])
def test_a_z_or_tba_wished_section_is_never_placed(kind):
    ds = _two_sections(b_letter="Z1") if kind == "z" else _two_sections(b_meetings=False, cap=6)
    want = "90-700 Z1" if kind == "z" else "90-700 B"
    ds = _with(ds, {"s1": [want]})
    settings = Settings(use_preferences=True, place_tba=False)
    sch = run(ds, settings)
    assert want not in sch.assignments.values()
    assert [w["why"] for w in check.facts(ds, sch, settings)["wishes"]] == ["not_filled"]


def test_a_locked_row_stays_where_it_is():
    ds = _with(_two_sections(), {"s1": ["90-700 B"]})
    base = Schedule({("s1", "90-700"): "90-700 A"}, {("s1", "90-700")})
    settings = Settings(use_preferences=True)
    sch = run(ds, settings, base=base)
    assert sch.assignments[("s1", "90-700")] == "90-700 A" and ("s1", "90-700") in sch.locked
    assert [w["why"] for w in check.facts(ds, sch, settings)["wishes"]] == ["locked"]


def test_the_check_lists_no_wish_with_the_setting_off():
    ds = _with(_two_sections(), {"s1": ["90-700 B"]})
    sch = Schedule({("s1", "90-700"): "90-700 A"})
    facts = check.facts(ds, sch, Settings())
    assert facts["wishes"] == [] and facts["totals"]["wishes"] == 0


# ---------- the wire ----------

def test_the_setting_must_be_true_or_false():
    ds = _two_sections()
    body = {"dataset": dataset_to_json(ds), "settings": {"use_preferences": "yes"}}
    with pytest.raises(PayloadError):
        dispatch({"op": "schedule", **body})
    out = dispatch({"op": "schedule", "dataset": dataset_to_json(_with(ds, {"s1": ["90-700 B"]})),
                                "settings": {"use_preferences": True}})
    assert ["s1", "90-700", "90-700 B", False] in [list(r) for r in out["assignments"]]


def test_dataset_json_round_trips_preferences_and_leaves_them_out_when_there_are_none():
    plain = _two_sections()
    js = dataset_to_json(plain)
    assert "preferences" not in js
    assert dataset_to_json(dataset_from_json(js)) == js  # the content address is unchanged
    wished = _with(plain, {"s2": ["90-700"], "s1": ["90-700 B"]})
    out = dataset_to_json(wished)
    assert out["preferences"] == {"s1": ["90-700 B"], "s2": ["90-700"]}
    assert list(out["preferences"]) == ["s1", "s2"]
    assert dataset_from_json(out).preferences == {"s1": ["90-700 B"], "s2": ["90-700"]}


@pytest.mark.parametrize("bad", [{"s1": ["90707B"]}, {"s1": ["90-700"] * 13}, {"s1": "90-700"}, ["s1"],
                                 {"s1": ["90-700 " + "B" * 40]}, {"s1": [7]}])
def test_a_malformed_preference_is_not_a_valid_dataset(bad):
    js = dataset_to_json(_two_sections())
    js["preferences"] = bad
    with pytest.raises(PayloadError, match="not a valid dataset"):
        dataset_from_json(js)

