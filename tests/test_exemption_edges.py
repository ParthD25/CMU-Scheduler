"""Exemption and choice-group edge cases (the owner's list, 2026-11-05; Erin's Q5: stats / econ / python).

Every group here comes from the dataset (this term's Curriculum Map choice cells and Conflict Sheets OR notes, each for
its own programs); there is no built-in list. A Master cell is kept against its column's course (COURSE_MARK) and read
per program by Dataset.group_state. Fixtures are synthetic; the course numbers mirror the Set B audit's patterns."""
from __future__ import annotations

import io
import json
from dataclasses import replace
from pathlib import Path

import pytest
from openpyxl import Workbook

from scheduler.engine import run
from scheduler.metrics import student_report
from scheduler.models import (
    COURSE_MARK,
    EXEMPT_FIRST_ONLY,
    EXEMPT_WHOLE,
    FILL_BY_SEATS,
    NEEDS_CHOICE,
    Dataset,
    Meeting,
    PlacementGroup,
    Program,
    Schedule,
    Section,
    Student,
    exempt_rule_key,
    parse_exempt_rule_key,
)
from scheduler.school_bundle import load_school_bundle

STATS = PlacementGroup("choice_MSPPM_stats", ("90-707", "90-711", "90-777"), ("MSPPM",))
ECON = PlacementGroup("choice_MSPPM_econ", ("90-710", "90-709"), ("MSPPM",))
PY_HCA = PlacementGroup("or_hca_90819", ("90-819", "95-888"), ("HCA",))
PY_ISPM = PlacementGroup("choice_MSISPM_py", ("90-812", "95-888"), ("MSISPM",))

_SLOTS = {"90-707": "M", "90-711": "T", "90-777": "W", "90-710": "R", "90-709": "M", "90-819": "T", "95-888": "W",
          "90-812": "R", "94-700": "T", "95-796": "R", "90-713": "M", "90-714": "W", "95-703": "R"}


def _sections(units: dict[str, int] | None = None) -> dict[str, Section]:
    out = {}
    for i, (course, day) in enumerate(sorted(_SLOTS.items())):
        start = 8 * 60 + (i % 5) * 90
        out[f"{course} A"] = Section(course, "A", course, (units or {}).get(course, 12), "F",
                                     [Meeting(day, start, start + 80)], 40)
    return out


def _ds(program: str, cores: list[str], marks: dict[str, str] | None = None, picks: dict[str, str] | None = None,
        exemptions: set[str] | None = None, target: int = 0) -> Dataset:
    placements = {f"{COURSE_MARK}{c}": v for c, v in (marks or {}).items()} | dict(picks or {})
    return Dataset(
        sections=_sections(),
        students={"s1": Student("s1", program)},
        programs={program: Program(program, cores, target)},
        exemptions={"s1": set(exemptions or ())},
        placements={"s1": placements} if placements else {},
        placement_groups=[STATS, ECON, PY_HCA, PY_ISPM],
    )


MSPPM_CORES = ["90-707", "90-711", "90-777", "90-710", "90-709", "94-700"]
# 2026-11-20 (the owner): the saved exempt answer is per program AND cell, keyed by the cell's exact course list
MSPPM_STATS = exempt_rule_key("MSPPM", STATS.courses)  # "MSPPM|90-707;90-711;90-777"
MSPPM_ECON = exempt_rule_key("MSPPM", ECON.courses)  # "MSPPM|90-710;90-709"


# ---- 1. several EXEMPTs on one student ----------------------------------------------------------------------------

def test_case1_multiple_exempts_waive_each_group_and_free_each_course_once():
    ds = _ds("MSPPM", MSPPM_CORES, marks={"90-707": "EXEMPT", "90-710": "EXEMPT"}, exemptions={"90-707", "90-710"},
             target=36)
    assert ds.required_courses("s1") == ["94-700"]  # stats and econ waived; the remaining core still auto-places
    assert ds.unresolved_placements("s1") == []  # no pick asked for either group
    sch = run(ds)
    assert set(sch.student_sections("s1")) == {"94-700"} and not sch.unplaced
    row = student_report(ds, sch).set_index("andrew_id").loc["s1"]
    assert row["freed_units_from_exemptions"] == 24  # 90-707 + 90-710, once each; never their siblings


def test_case1_three_exempts_stats_econ_python_place_nothing_from_any_group():
    cores = [*MSPPM_CORES, "90-819", "95-888"]
    ds = _ds("MSPPM", cores, marks={"90-711": "EXEMPT", "90-709": "EXEMPT", "95-888": "EXEMPT"})
    ds.placement_groups.append(PlacementGroup("choice_MSPPM_py", ("90-819", "95-888"), ("MSPPM",)))
    assert ds.required_courses("s1") == ["94-700"]
    assert ds.exempt_courses("s1") == {"90-711", "90-709", "95-888"}


# ---- 2. EXEMPT in one cell, a replacement in another ----------------------------------------------------------------

def test_case2_exempt_plus_replacement_places_only_the_replacement():
    ds = _ds("MSPPM", MSPPM_CORES, marks={"90-707": "EXEMPT", "94-700": "95-796"})
    req = ds.required_courses("s1")
    assert "95-796" in req and "94-700" not in req
    assert not {"90-707", "90-711", "90-777"} & set(req)
    sch = run(ds)
    assert "94-700" not in sch.student_sections("s1") and sch.student_sections("s1")["95-796"] == "95-796 A"


def test_case2_a_replacement_under_a_group_column_settles_that_group_with_the_replacement():
    ds = _ds("MSPPM", MSPPM_CORES, marks={"90-707": "95-796"}, picks={ECON.id: "90-710"})
    assert ds.group_state("s1", STATS) == ("replaced", "95-796")
    assert sorted(ds.required_courses("s1")) == ["90-710", "94-700", "95-796"]


# ---- 3 / 4. exempt from one member, or from every member, of a choice group --------------------------------------

def test_case3_exempt_from_one_member_waives_the_whole_group_without_a_pick():
    ds = _ds("MSPPM", MSPPM_CORES, marks={"90-777": "EXEMPT"}, picks={ECON.id: "90-709"})
    assert ds.group_state("s1", STATS) == ("exempt", "")
    assert not {"90-707", "90-711", "90-777"} & set(ds.required_courses("s1"))
    assert not any(c in STATS.courses for c, _ in ds.unresolved_placements("s1"))


def test_case4_exempt_from_every_member_is_the_same_single_waiver():
    marks = {c: "EXEMPT" for c in STATS.courses}
    ds = _ds("MSPPM", MSPPM_CORES, marks=marks, picks={ECON.id: "90-709"}, exemptions=set(STATS.courses))
    assert ds.group_state("s1", STATS) == ("exempt", "")
    assert ds.required_courses("s1") == ["94-700", "90-709"]
    assert ds.unresolved_placements("s1") == []


# ---- 5. two independent groups, every combination -------------------------------------------------------------------

def test_case5_two_groups_each_settle_on_their_own_and_a_missing_pick_takes_the_first_course():
    # 2026-11-20 (the owner): a group nobody decided no longer blocks: it defaults to the FIRST course in the cell
    # (90-707 for stats, 90-710 for econ), automatically, with no asking. So there is never a "choice needed" gap.
    settle = {"exempt": ({"90-707": "EXEMPT"}, {}), "pick": ({"90-711": "90-711"}, {}),
              "any": ({}, {STATS.id: FILL_BY_SEATS}), "missing": ({}, {})}
    econ = {"exempt": ({"90-710": "EXEMPT"}, {}), "pick": ({}, {ECON.id: "90-709"}),
            "any": ({}, {ECON.id: FILL_BY_SEATS}), "missing": ({}, {})}
    for sname, (smarks, spicks) in settle.items():
        for ename, (emarks, epicks) in econ.items():
            ds = _ds("MSPPM", MSPPM_CORES, marks=smarks | emarks, picks=spicks | epicks)
            assert not [c for c, r in ds.unresolved_placements("s1") if r.startswith(NEEDS_CHOICE)], (sname, ename)
            req = set(ds.required_courses("s1"))
            assert ("90-711" in req) == (sname == "pick"), (sname, ename)
            assert ("90-709" in req) == (ename == "pick"), (sname, ename)
            # the default: a "missing" group's first course is required; "exempt" takes nothing, "any"/"pick" are
            # handled elsewhere (fill_by_seats / the named pick)
            assert ("90-707" in req) == (sname == "missing"), (sname, ename)
            assert ("90-710" in req) == (ename == "missing"), (sname, ename)
            assert {g.id for g in ds.fill_by_seats("s1")} == (
                {STATS.id} if sname == "any" else set()) | ({ECON.id} if ename == "any" else set())


# ---- 6. another program's OR never leaks ----------------------------------------------------------------------------

def test_case6_aim_exempt_95_888_does_not_gain_90_819_from_the_hca_or():
    ds = _ds("AIM-16", ["95-796", "95-888", "95-703"], marks={"95-796": "EXEMPT", "95-888": "EXEMPT"},
             exemptions={"95-796", "95-888"}, target=36)
    assert ds.groups_for("AIM-16") == []  # the HCA "90-819 or 95-888" OR is HCA's
    assert ds.exempt_courses("s1") == {"95-796", "95-888"}  # not 90-819
    assert ds.required_courses("s1") == ["95-703"]
    sch = run(ds)
    row = student_report(ds, sch).set_index("andrew_id").loc["s1"]
    assert row["freed_units_from_exemptions"] == 24


def test_case6_the_bundle_keeps_an_exempt_cell_to_its_own_course_and_an_or_to_its_own_sheet():
    master = _xlsx({"Students": [["Andrew ID", "Name", "Program", "95-796", "95-888"],
                                 ["test001", "Test Student 001", "MSAISM16", "EXEMPT", "EXEMPT"]]})
    header = ["", "Course No", "Section", "Course Title", "Units", "Day", "Begin Time", "End Time"]
    conflict = _xlsx({"HCA": [header, ["90819 OR", "90-819", "A", "Py", 6, "M", "9:00AM", "10:20AM"],
                              ["90819 OR", "95-888", "A", "Py", 6, "W", "9:00AM", "10:20AM"]]})
    bundle = load_school_bundle(master_sheet=master, conflict_sheets=conflict)
    rows = set(zip(bundle.exemptions["andrew_id"], bundle.exemptions["course"]))
    assert rows == {("test001", "95-796"), ("test001", "95-888")}  # never 90-819
    (or_group,) = [g for g in bundle.placement_groups if set(g.courses) == {"90-819", "95-888"}]
    assert or_group.programs == ("HCA",)


# ---- 7. no invented siblings: every group, or none, from this term's files ------------------------------------------

def test_case7_without_a_group_in_the_files_nothing_is_a_sibling():
    ds = _ds("MSPPM", ["90-710", "90-709", "90-713", "90-714"], marks={"90-710": "EXEMPT", "90-713": "EXEMPT"})
    ds.placement_groups = []  # a term whose files list no OR for these courses
    assert ds.required_courses("s1") == ["90-709", "90-714"]  # each EXEMPT exempts its own course only
    ds.placement_groups = [ECON, PlacementGroup("choice_MSPPM_4", ("90-713", "90-714"), ("MSPPM",))]
    assert ds.required_courses("s1") == []  # both pairs are groups this term: both waived alike


def test_case7_ms_da_stats_is_90_777_alone_when_its_curriculum_says_so():
    ds = _ds("MS-DA", ["90-777", "95-888"], marks={"90-711": "90-711"})
    assert ds.groups_for("MS-DA") == []  # MSPPM's stats group is not MS-DA's
    assert ds.required_courses("s1") == ["90-777", "95-888"]


# ---- 9. empty exemption tabs vs Students-tab EXEMPT cells ------------------------------------------------------------

def test_case9_students_tab_exempt_cells_count_and_an_empty_tab_adds_no_rows():
    master = _xlsx({
        "Students": [["Andrew ID", "Name", "Program", "90-707", "90-710"],
                     ["test001", "Test Student 001", "MS", "EXEMPT", ""],
                     ["test002", "Test Student 002", "MS", "", "EXEMPT"]],
        "90707 exemptions": [["Andrew ID", "Last", "First", "Degree Program Track Code", "exempt/placement"]],
        "90710 exemptions": [["Andrew ID", "Last", "First", "Degree Program Track Code", "exempt/placement"]],
    })
    bundle = load_school_bundle(master_sheet=master)
    assert set(zip(bundle.exemptions["andrew_id"], bundle.exemptions["course"])) == {
        ("test001", "90-707"), ("test002", "90-710")}
    empty = [w for w in bundle.report.warnings if "empty" in w.lower() and "exempt" in w.lower()]
    assert len(empty) <= 1, empty  # warned once at most, never once per tab


# ---- 10. units against the target after several exemptions ----------------------------------------------------------

def test_case10_freed_units_count_each_exempt_course_once_against_the_target():
    ds = _ds("MSISPM", ["90-812", "95-888", "95-796", "95-703"], marks={"90-812": "EXEMPT", "95-796": "EXEMPT"},
             exemptions={"90-812", "95-796"}, target=48)
    sch = run(ds)
    row = student_report(ds, sch).set_index("andrew_id").loc["s1"]
    assert row["freed_units_from_exemptions"] == 24  # 90-812 + 95-796; the python sibling 95-888 is not freed too
    assert row["scheduled_units"] == 12  # 95-703 (python waived by its EXEMPT)
    assert row["units_vs_target"] == 12 + 24 - 48


def test_a_required_course_is_not_placed_on_top_of_a_locked_member_of_its_own_group():
    ds = _ds("MSPPM", MSPPM_CORES, picks={STATS.id: "90-777", ECON.id: "90-709"})
    base = Schedule()
    base.assignments[("s1", "90-711")] = "90-711 A"
    base.locked.add(("s1", "90-711"))
    sch = run(ds, base=base)
    assert "90-777" not in sch.student_sections("s1")
    assert any(u.course == "90-777" and u.reason.startswith("already has an alternative") for u in sch.unplaced)
    # 2026-11-20: the reason says a student takes one of them and how to switch (it used to offer adding both)
    [left] = [u for u in sch.unplaced if u.course == "90-777"]
    assert left.reason == ("already has an alternative: 90-711 A, an alternative to 90-777 in the files, is already "
                           "placed (locked), so 90-777 was not added: a student takes one of them. To switch, drop "
                           "90-711 A and add 90-777 in Review."), left.reason


# ---- the shared cross-language vectors (either_or_vectors.json; TS twin: src/lib/either-or-parity.test.mjs) ---------

EITHER_OR_VECTORS = json.loads(
    (Path(__file__).parent / "fixtures" / "either_or_vectors.json").read_text(encoding="utf-8"))["cases"]


def _ds_from_vector(d: dict) -> Dataset:
    return Dataset(
        sections={},
        students={s["andrewId"]: Student(s["andrewId"], s["program"]) for s in d.get("students", [])},
        programs={p["name"]: Program(p["name"], list(p.get("coreCourses", []))) for p in d.get("programs", [])},
        exemptions={a: set(cs) for a, cs in d.get("exemptions", {}).items()},
        placements={a: dict(v) for a, v in d.get("placements", {}).items()},
        placement_groups=[PlacementGroup(g["id"], tuple(g["courses"]), tuple(g.get("programs", [])))
                          for g in d.get("placementGroups", [])],
        exempt_rules=dict(d.get("exemptRules", {})),
    )


@pytest.mark.parametrize("case", EITHER_OR_VECTORS, ids=[c["name"] for c in EITHER_OR_VECTORS])
def test_either_or_shared_vectors(case):
    ds = _ds_from_vector(case["dataset"])
    by_id = {g.id: g for g in ds.placement_groups}
    for gid, expected in case["groups"].items():
        assert list(ds.group_state(case["student"], by_id[gid])) == expected, gid
    for gid, members in (case.get("fillOptions") or {}).items():
        assert ds.fill_options(case["student"], by_id[gid]) == members, gid
    program = ds.students[case["student"]].program
    for gid, key in (case.get("keys") or {}).items():
        assert exempt_rule_key(program, by_id[gid].courses) == key, gid
    if "asks" in case:
        asks = [{"key": k, "program": p, "courses": list(cs), "named": [[c, n] for c, n in named]}
                for k, p, cs, named in ds.exempt_rule_questions()]
        assert asks == case["asks"]
    if "freed" in case:  # review (2026-11-21): the units an exemption frees (metrics.student_report)
        assert ds.freed_courses(case["student"]) == case["freed"]
    if "requirements" in case:  # review (2026-11-22): what must be placed or listed, as Mark final counts it
        definite, cells = ds.requirements(case["student"])
        assert {"definite": definite, "cells": [list(g.courses) for g in cells]} == case["requirements"]


def test_either_or_shared_vectors_key_format():
    """The saved-answer key (program|course;course, cell order) and its parse, the same in both languages."""
    whole = json.loads((Path(__file__).parent / "fixtures" / "either_or_vectors.json").read_text(encoding="utf-8"))
    for k in whole["keyFormat"]:
        assert exempt_rule_key(k["program"], k["courses"]) == k["key"]
        assert parse_exempt_rule_key(k["key"]) == (k["program"], tuple(k["courses"])), k["key"]
    for k in whole["keyParse"]:
        got = parse_exempt_rule_key(k["key"])
        want = None if k["parsed"] is None else (k["parsed"]["program"], tuple(k["parsed"]["courses"]))
        assert got == want, k["key"]


def test_either_or_vectors_cover_every_rule():
    names = " ".join(c["name"] for c in EITHER_OR_VECTORS)
    for word in ("default", "whole", "first-only", "member pick", "fill by seats", "replacement",
                 "two cells in one program", "changed cell asks again", "unchanged cell keeps its answer"):
        assert word in names, word


def _xlsx(sheets: dict[str, list[list]]) -> io.BytesIO:
    wb = Workbook()
    first = True
    for title, rows in sheets.items():
        ws = wb.active if first else wb.create_sheet(title)
        if first:
            ws.title = title
            first = False
        for row in rows:
            ws.append(row)
    bio = io.BytesIO()
    wb.save(bio)
    bio.seek(0)
    bio.name = "upload.xlsx"
    return bio


def test_placement_impact_reads_course_keyed_master_marks():
    # PR #131 reviews (Codex, Bugbot): a Master result Build IGNORES is a row of the "Master sheet vs Curriculum map"
    # table, resolved against this term's explicit groups; a result Build honours (a replacement under a definite
    # core, a pick under a member of the student's own group) is not
    from scheduler.ingest import placement_impact

    stats = PlacementGroup("choice_MSPPM_stats", ("90-707", "90-711", "90-777"), ("MSPPM",))
    # MS-DA, curriculum 90-777 alone: "90-711" under the 90-777 column is a replacement Build applies -> no row
    ds = _ds("MS-DA", ["90-777", "95-888"], marks={"90-777": "90-711"})
    ds.placement_groups = [stats]
    assert ds.required_courses("s1") == ["95-888", "90-711"]
    assert placement_impact(ds) == []
    # the same result under the 90-711 column (not an MS-DA core): Build ignores it -> the row says so
    ds2 = _ds("MS-DA", ["90-777", "95-888"], marks={"90-711": "90-711"})
    ds2.placement_groups = [stats]
    assert ds2.required_courses("s1") == ["90-777", "95-888"]
    (row,) = placement_impact(ds2)
    assert row["group"] == stats.id and row["placed"] == "90-711" and row["listed"] == ["90-777"]
    assert row["curriculum_wins"] == ["90-777"] and row["master_wins"] == ["90-711"] and row["differs"]
    # a pick under a member of the student's own group is honoured -> no row
    assert placement_impact(_ds("MSPPM", MSPPM_CORES, marks={"90-707": "90-711"})) == []


def test_placement_impact_gives_a_row_for_exempt_under_a_course_the_program_does_not_list():
    """2026-11-20 (the build plan 3.5): MS-DA EXEMPT under 90-711 (its map lists 90-777 only) is a row Upload asks
    about; EXEMPT on the program's own listed course is plain and gives none."""
    from scheduler.ingest import placement_impact

    ds = _ds("MS-DA", ["90-777", "95-888"], marks={"90-711": "EXEMPT"}, exemptions={"90-711"})
    ds.placement_groups = [STATS]
    (row,) = placement_impact(ds)
    assert row == {"andrew_id": "s1", "program": "MS-DA", "group": STATS.id, "options": list(STATS.courses),
                   "placed": "EXEMPT", "listed": ["90-777"], "curriculum_wins": ["90-777"], "master_wins": [],
                   "differs": True, "column": "90-711"}
    aim = _ds("AIM", ["95-888", "94-700"], marks={"95-888": "EXEMPT"}, exemptions={"95-888"})
    aim.placement_groups = [PY_HCA, PY_ISPM]
    assert placement_impact(aim) == []


# ---- 11. the saved exempt answer, per program and cell (2026-11-20, the owner: either-or defaults and exemptions) ---

def test_default_is_the_first_course_for_an_undecided_multi_course_cell():
    """No exemption, no placement, no pick -> the FIRST course in the cell, automatically (90-707 for the stats cell,
    90-710 for the econ cell), with no asking and no 'choice needed' gap."""
    ds = _ds("MSPPM", MSPPM_CORES)
    assert ds.group_state("s1", STATS) == ("", "")
    assert "90-707" in ds.required_courses("s1") and not {"90-711", "90-777"} & set(ds.required_courses("s1"))
    assert "90-710" in ds.required_courses("s1")  # the econ cell's first course
    assert ds.unresolved_placements("s1") == [] and ds.fill_by_seats("s1") == []
    sch = run(ds)
    assert sch.student_sections("s1").get("90-707") == "90-707 A" and "90-711" not in sch.student_sections("s1")


def test_exempt_rule_whole_waives_the_requirement_like_before():
    """The saved answer EXEMPT_WHOLE for the cell keeps the pre-2026-11-20 rule: a student marked exempt from a member
    takes none of the courses. The same as leaving the cell unanswered."""
    for rules in ({}, {MSPPM_STATS: EXEMPT_WHOLE}):
        ds = _ds("MSPPM", MSPPM_CORES, marks={"90-777": "EXEMPT"})
        ds.exempt_rules = dict(rules)
        assert ds.group_state("s1", STATS) == ("exempt", "")
        assert not {"90-707", "90-711", "90-777"} & set(ds.required_courses("s1"))
        assert ds.fill_by_seats("s1") == [] and ds.unresolved_placements("s1") == []


def test_exempt_rule_first_only_moves_the_student_up_to_a_remaining_course():
    """EXEMPT_FIRST_ONLY: a student exempt from the named course (here the first, 90-707) skips it and is spread over
    the remaining members (90-711, 90-777) by the engine, exactly one of them, never the course they are exempt from
    and never two of the set."""
    ds = _ds("MSPPM", MSPPM_CORES, marks={"90-707": "EXEMPT"})
    ds.exempt_rules = {MSPPM_STATS: EXEMPT_FIRST_ONLY}
    assert ds.group_state("s1", STATS) == ("remaining", "")
    assert [g.id for g in ds.fill_by_seats("s1")] == [STATS.id]
    assert ds.fill_options("s1", STATS) == ["90-711", "90-777"]  # the first course dropped
    assert "90-707" not in ds.required_courses("s1") and not ds.unresolved_placements("s1")
    sch = run(ds)
    held = set(sch.student_sections("s1"))
    assert len(held & {"90-707", "90-711", "90-777"}) == 1 and "90-707" not in held


def test_exempt_rule_first_only_named_course_is_whatever_the_tab_gives_not_always_first():
    """The reader takes WHATEVER course the tab names (here 90-777, not the first): first-only then drops 90-777 and
    spreads over 90-707 and 90-711."""
    ds = _ds("MSPPM", MSPPM_CORES, marks={"90-777": "EXEMPT"})
    ds.exempt_rules = {MSPPM_STATS: EXEMPT_FIRST_ONLY}
    assert ds.group_state("s1", STATS) == ("remaining", "")
    assert ds.fill_options("s1", STATS) == ["90-707", "90-711"]


def test_exempt_rule_first_only_exempt_from_every_member_is_still_a_whole_waiver():
    """Exempt from all of 90-707/90-711/90-777 leaves no remaining course, so first-only waives the requirement too."""
    marks = {c: "EXEMPT" for c in STATS.courses}
    ds = _ds("MSPPM", MSPPM_CORES, marks=marks, exemptions=set(STATS.courses))
    ds.exempt_rules = {MSPPM_STATS: EXEMPT_FIRST_ONLY}
    assert ds.group_state("s1", STATS) == ("exempt", "")
    assert not {"90-707", "90-711", "90-777"} & set(ds.required_courses("s1"))


def test_exempt_rule_first_only_honours_a_preferred_remaining_course():
    """With the preferences setting on, the build tries a first-only student's preferred remaining course first
    (engine._preferred). Review, 2026-11-21: a soft first try, not a pick written before the engine. A full preferred
    course moves the student to another remaining course instead of leaving them with none, and a preference for the
    exempt course is never used."""
    from scheduler.engine import Settings
    from scheduler.preferences import apply_preferences

    ds = _ds("MSPPM", MSPPM_CORES, marks={"90-707": "EXEMPT"})
    ds.exempt_rules = {MSPPM_STATS: EXEMPT_FIRST_ONLY}
    ds.preferences = {"s1": ["90-777"]}
    # no mark is written: the student is still spread over the remaining courses, with the preference tried first
    assert apply_preferences(ds) is ds and ds.group_state("s1", STATS) == ("remaining", "")
    stats = lambda sch: {c for (a, c) in sch.assignments if a == "s1"} & set(STATS.courses)  # noqa: E731
    assert stats(run(ds, Settings(use_preferences=True))) == {"90-777"}
    assert stats(run(ds, Settings(use_preferences=False))) == {"90-711"}  # the even spread's first remaining course
    # 90-777 has no seat left: the student takes 90-711, never no course of the cell
    full = replace(ds, sections={**ds.sections, "90-777 A": replace(ds.sections["90-777 A"], capacity=1, enrolled=1)})
    sch = run(full, Settings(use_preferences=True))
    assert stats(sch) == {"90-711"} and not [u for u in sch.unplaced if u.course in STATS.courses]
    # one seat left in 90-777, needed by a student whose program lists 90-777 alone: that student keeps it
    one = replace(ds, sections={**ds.sections, "90-777 A": replace(ds.sections["90-777 A"], capacity=1)},
                  students={**ds.students, "h1": Student("h1", "HCA")},
                  programs={**ds.programs, "HCA": Program("HCA", ["90-777"])})
    sch = run(one, Settings(use_preferences=True))
    assert stats(sch) == {"90-711"} and ("h1", "90-777") in sch.assignments
    # a preference for the course they are exempt from (90-707) is never used
    ds.preferences = {"s1": ["90-707"]}
    assert stats(run(ds, Settings(use_preferences=True))) == {"90-711"}


def test_exempt_rule_first_only_preferences_are_tried_before_anyone_is_spread():
    """Review (2026-11-21): with the preferences setting on, every first-only student's preferred course is tried before
    the students with no preference are spread (the owner, 2026-11-20 point 4), so the last seat of 90-777 goes to the
    student who prefers it, never to a student with no preference who comes earlier in Andrew ID order."""
    from scheduler.engine import Settings
    from scheduler.preferences import apply_preferences

    def cohort(ids: list[str], prefer: list[str], seats_777: int) -> Dataset:
        secs = _sections()
        secs["90-777 A"] = replace(secs["90-777 A"], capacity=seats_777)
        return Dataset(sections=secs, students={a: Student(a, "MSPPM") for a in ids},
                       programs={"MSPPM": Program("MSPPM", list(STATS.courses))},
                       exemptions={a: {"90-707"} for a in ids},
                       placements={a: {f"{COURSE_MARK}90-707": "EXEMPT"} for a in ids},
                       placement_groups=[STATS], exempt_rules={MSPPM_STATS: EXEMPT_FIRST_ONLY},
                       preferences={a: ["90-777"] for a in prefer})

    def stats_of(ds: Dataset) -> dict[str, list[str]]:
        sch = run(apply_preferences(ds), Settings(use_preferences=True))
        assert not [u for u in sch.unplaced if u.course in STATS.courses]
        return {a: sorted(c for (x, c) in sch.assignments if x == a and c in STATS.courses) for a in ds.students}

    # one seat left in 90-777 and only s3 prefers it: s3 takes it, s1 and s2 (no preference) take 90-711
    assert stats_of(cohort(["s1", "s2", "s3"], ["s3"], 1)) == {"s1": ["90-711"], "s2": ["90-711"], "s3": ["90-777"]}
    # five seats, and the four students who prefer 90-777 come last in Andrew ID order: all four take it
    ids = [f"s{i:02d}" for i in range(1, 11)]
    got = stats_of(cohort(ids, ids[6:], 5))
    assert all(got[a] == ["90-777"] for a in ids[6:]), got
    assert all(len(v) == 1 for v in got.values()) and sum(v == ["90-777"] for v in got.values()) <= 5, got
    # review (2026-11-21): the preferring students first in Andrew ID order. Each preferred seat is counted once, so the
    # six students with no preference are spread evenly over the seats left (3 and 3: 90-777 ends with 7 of its 8), and
    # with 5 seats 90-777 fills; counted twice, all six went to 90-711 while 90-777 still had free seats (4 / 6)
    split = lambda got, who: [sum(got[a] == [c] for a in who) for c in ("90-777", "90-711")]  # noqa: E731
    got = stats_of(cohort(ids, ids[:4], 8))
    assert all(got[a] == ["90-777"] for a in ids[:4]) and split(got, ids[4:]) == [3, 3], got
    assert split(got, ids) == [7, 3], got
    got = stats_of(cohort(ids, ids[:4], 5))
    assert all(got[a] == ["90-777"] for a in ids[:4]) and split(got, ids) == [5, 5], got


def _stats_seats(seats: dict[str, int], placed: dict[str, str], exempt: dict[str, str],
                 prefer: dict[str, str] | None = None) -> Dataset:
    """MSPPM students over Statistics (90-707; 90-711; 90-777) answered "Just the named course", with `seats` per course
    (one section each, at its own time): `placed` the Master's placements (andrew id -> course, a definite request),
    `exempt` the exemptions (andrew id -> the course named), `prefer` the preferred courses."""
    secs = _sections()
    for c, n in seats.items():
        secs[f"{c} A"] = replace(secs[f"{c} A"], capacity=n)
    ids = sorted({*placed, *exempt})
    marks = {a: {f"{COURSE_MARK}{c}": c} for a, c in placed.items()} | {a: {f"{COURSE_MARK}{c}": "EXEMPT"} for a, c in exempt.items()}
    return Dataset(sections=secs, students={a: Student(a, "MSPPM") for a in ids},
                   programs={"MSPPM": Program("MSPPM", list(STATS.courses))},
                   exemptions={a: {c} for a, c in exempt.items()}, placements=marks,
                   placement_groups=[STATS], exempt_rules={MSPPM_STATS: EXEMPT_FIRST_ONLY},
                   preferences={a: [c] for a, c in (prefer or {}).items()})


def test_a_spread_pick_never_takes_the_seat_another_student_waiting_needs():
    """Review (2026-11-21, V1.1): a preferred or even pick of a first-only student is made only where the seats left still
    hold every other student waiting to be spread (engine._seats_hold, _Waiting.spare). Before, the preference pass gave
    s2 the one free seat of 90-707 that s1 needs (s1's other course, 90-711, has its one seat placed by the Master for
    s0), so s1 was pushed past 90-707's max, fell back at placement into 90-711 A and the Master-placed s0 lost it."""
    from scheduler.engine import Settings
    from scheduler.preferences import apply_preferences

    def stats_of(ds: Dataset, on: bool, seed: int) -> dict[str, list[str]]:
        sch = run(apply_preferences(ds) if on else ds, Settings(use_preferences=on, seed=seed))
        assert not [(u.andrew_id, u.course) for u in sch.unplaced if u.course in STATS.courses], (on, seed)
        return {a: sorted(c for (x, c) in sch.assignments if x == a and c in STATS.courses) for a in ds.students}

    # s1 (exempt from 90-777) has one open seat, 90-707's; s2 (exempt from 90-711) prefers it and has nine in 90-777
    ds = _stats_seats({"90-707": 1, "90-711": 1, "90-777": 10}, {"s0": "90-711"}, {"s1": "90-777", "s2": "90-711"},
                      {"s2": "90-707"})
    for seed in range(1, 41):
        assert stats_of(ds, True, seed) == {"s0": ["90-711"], "s1": ["90-707"], "s2": ["90-777"]}, seed
    # two seats left for a1 and a2 between them (90-711's second and 90-777's only one): a3's preference for 90-777
    # would leave one of them with none, so a3 takes 90-707, where ten seats are free
    ds = _stats_seats({"90-707": 10, "90-711": 2, "90-777": 1}, {"a0": "90-711"},
                      {"a1": "90-707", "a2": "90-707", "a3": "90-711"}, {"a3": "90-777"})
    for seed in range(1, 41):
        got = stats_of(ds, True, seed)
        assert got["a0"] == ["90-711"] and got["a3"] == ["90-707"], (seed, got)
        assert sorted(got["a1"] + got["a2"]) == ["90-711", "90-777"], (seed, got)
    # the even spread itself, preferences off: t1 (exempt from 90-711, first in Andrew ID order) takes 90-777, so t2
    # (exempt from 90-777) keeps the one free seat of 90-707 it needs, and the Master-placed t0 keeps 90-711
    ds = _stats_seats({"90-707": 1, "90-711": 1, "90-777": 10}, {"t0": "90-711"}, {"t1": "90-711", "t2": "90-777"})
    for seed in range(1, 41):
        assert stats_of(ds, False, seed) == {"t0": ["90-711"], "t1": ["90-777"], "t2": ["90-707"]}, seed


def test_seats_hold_is_the_most_students_the_free_seats_hold():
    """engine._seats_hold (review, 2026-11-21): a maximum flow from the students' options to the courses' free seats."""
    from scheduler.engine import _seats_hold

    assert _seats_hold([], {}) == 0
    assert _seats_hold([("A",), ("A",), ("A",)], {"A": 2}) == 2
    assert _seats_hold([("A", "B"), ("A",)], {"A": 1, "B": 1}) == 2  # the first goes to B so the second fits
    assert _seats_hold([("A", "B"), ("A", "B"), ("A",)], {"A": 1, "B": 1}) == 2
    assert _seats_hold([("A", "B")] * 5, {"A": float("inf"), "B": 0}) == 5  # a course with no max holds any number
    assert _seats_hold([("A",), ("B",)], {"A": -3, "B": 1}) == 1  # a course past its seats holds nobody


def test_a_cell_met_by_another_cells_spread_course_takes_no_first_course_on_top():
    """Review (2026-11-21, V1.2; model rule 6): MSISPM's two Python cells share 95-888. Exempt from 90-812 under "Just the
    named course", the student is spread over Python 1 or DFP's other course, 95-888, which also meets the undecided
    Python 2 or DFP (90-819; 95-888): its first course 90-819 is not added on top (two courses of one cell). The same in
    the mirror case; an exemption from the shared course still takes a course of each cell."""
    from scheduler import validator

    py1 = PlacementGroup("py1", ("90-812", "95-888"), ("MSISPM",))
    py2 = PlacementGroup("py2", ("90-819", "95-888"), ("MSISPM",))

    def placed(exempt: set[str], rules: dict[str, str]) -> tuple[list[str], list]:
        ds = Dataset(sections=_sections(), students={"s1": Student("s1", "MSISPM")},
                     programs={"MSISPM": Program("MSISPM", ["90-812", "90-819", "95-888", "94-700"])},
                     exemptions={"s1": set(exempt)}, placements={"s1": {f"{COURSE_MARK}{c}": "EXEMPT" for c in exempt}},
                     placement_groups=[py1, py2], exempt_rules=rules)
        sch = run(ds)
        assert not sch.unplaced
        return sorted(c for (a, c) in sch.assignments if a == "s1"), validator.second_alternative_pairs(ds, sch)

    k1, k2 = exempt_rule_key("MSISPM", py1.courses), exempt_rule_key("MSISPM", py2.courses)
    assert placed({"90-812"}, {k1: EXEMPT_FIRST_ONLY}) == (["94-700", "95-888"], [])
    assert placed({"90-819"}, {k2: EXEMPT_FIRST_ONLY}) == (["94-700", "95-888"], [])
    assert placed({"95-888"}, {k1: EXEMPT_FIRST_ONLY, k2: EXEMPT_FIRST_ONLY}) == (["90-812", "90-819", "94-700"], [])
    assert placed(set(), {}) == (["90-812", "90-819", "94-700"], [])  # no exemption: each cell's first course
    # a spread cell whose courses have no section this term meets nothing: the other cell still takes its first course
    ds = Dataset(sections={k: s for k, s in _sections().items() if s.course != "95-888"}, students={"s1": Student("s1", "MSISPM")},
                 programs={"MSISPM": Program("MSISPM", ["90-812", "90-819", "95-888", "94-700"])},
                 exemptions={"s1": {"90-812"}}, placements={"s1": {f"{COURSE_MARK}90-812": "EXEMPT"}},
                 placement_groups=[py1, py2], exempt_rules={k1: EXEMPT_FIRST_ONLY})
    assert ("s1", "90-819") in run(ds).assignments


PY1 = PlacementGroup("py1", ("90-812", "95-888"), ("MSISPM",))  # Python 1 or DFP (90-812; 95-888)
PY2 = PlacementGroup("py2", ("90-819", "95-888"), ("MSISPM",))  # Python 2 or DFP (90-819; 95-888)


def _python_cells(exempt: dict[str, str | tuple[str, ...]], change: dict[str, Section | None] | None = None,
                  cores: tuple[str, ...] = ("90-812", "90-819", "95-888", "94-700"),
                  groups: tuple[PlacementGroup, ...] = (PY1, PY2)) -> Dataset:
    """MSISPM students whose two Python cells share 95-888, each cell answered "Just the named course": `exempt` is
    andrew id -> the course the student is exempt from (or several, as a tuple); `change` replaces sections by key
    (None takes one out). One section per course, each at its own time (_sections)."""
    secs = _sections()
    for key, s in (change or {}).items():
        if s is None:
            del secs[key]
        else:
            secs[key] = s
    named = {a: (c,) if isinstance(c, str) else tuple(c) for a, c in exempt.items()}
    return Dataset(sections=secs, students={a: Student(a, "MSISPM") for a in exempt},
                   programs={"MSISPM": Program("MSISPM", list(cores))},
                   exemptions={a: set(cs) for a, cs in named.items()},
                   placements={a: {f"{COURSE_MARK}{c}": "EXEMPT" for c in cs} for a, cs in named.items()},
                   placement_groups=list(groups),
                   exempt_rules={exempt_rule_key("MSISPM", g.courses): EXEMPT_FIRST_ONLY for g in groups})


def _built(ds: Dataset, base: Schedule | None = None, settings=None,
           ) -> tuple[dict[str, list[str]], dict[str, list[tuple[str, str]]]]:
    """engine.run, checked: no request listed twice or both placed and listed, nobody in two courses of one cell, and
    every requirement placed or listed. Per student: the courses held, and the (course, reason) rows."""
    from scheduler import validator
    from scheduler.overrides import validate_schedule

    sch = run(ds, settings=settings, base=base)
    pairs = [(u.andrew_id, u.course) for u in sch.unplaced]
    assert len(pairs) == len(set(pairs)) and not set(pairs) & set(sch.assignments), pairs
    assert validator.second_alternative_pairs(ds, sch) == [] and validate_schedule(ds, sch) == []
    return ({a: sorted(c for (x, c) in sch.assignments if x == a) for a in ds.students},
            {a: [(u.course, u.reason) for u in sch.unplaced if u.andrew_id == a] for a in ds.students})


def _dfp(**change) -> Section:
    """95-888 A (40 seats, Wednesday) with fields changed: enrolled=40 is full on prior enrollment."""
    return replace(_sections()["95-888 A"], **change)


def test_a_cell_the_spread_course_could_not_meet_takes_its_own_first_course():
    """Review (2026-11-21, round 3: Greptile P1, Bugbot Medium): 95-888 stands in for the first course of the undecided
    Python 2 or DFP (90-819; 95-888) only once it is PLACED. The build used to drop 90-819 before anything was placed,
    so a student exempt from 90-812 (who must take 95-888) ended with no course of the second cell when 95-888 had no
    seat or met a locked class, and an open 90-819 seat was never tried. Now 90-819 is placed after the last retry, and
    the 95-888 row stays listed for Python 1 or DFP. Never both courses."""
    # 95-888 A is full on prior enrollment; 90-819 A is empty and clear of the student's week
    held, rows = _built(_python_cells({"s1": "90-812"}, {"95-888 A": _dfp(enrolled=40)}))
    assert held == {"s1": ["90-819", "94-700"]}
    assert rows == {"s1": [("95-888", "no seat: every section of 95-888 is full — A full (40 / 40)")]}
    # 95-888 A meets with the student's locked 94-700 A (Monday to Thursday: a hard clash, the lock never moves)
    clash = _dfp(meetings=_sections()["94-700 A"].meetings)
    base = Schedule(assignments={("s1", "94-700"): "94-700 A"}, locked={("s1", "94-700")})
    held, rows = _built(_python_cells({"s1": "90-812"}, {"95-888 A": clash}), base)
    assert held == {"s1": ["90-819", "94-700"]}
    assert rows == {"s1": [("95-888", "none of the 1 section fit around this student's other courses — "
                                      "A blocked by 94-700 A (locked)")]}
    # the mirror: exempt from 90-819, so the undecided Python 1 or DFP falls back to its first course, 90-812
    held, rows = _built(_python_cells({"s1": "90-819"}, {"95-888 A": _dfp(enrolled=40)}))
    assert held == {"s1": ["90-812", "94-700"]} and [c for c, _ in rows["s1"]] == ["95-888"]
    # five such students and two seats left in 95-888: two take it (and no 90-819 on top), three fall back
    ids = [f"s{i}" for i in range(1, 6)]
    held, rows = _built(_python_cells({a: "90-812" for a in ids}, {"95-888 A": _dfp(enrolled=38)}))
    dfp = [a for a in ids if "95-888" in held[a]]
    assert len(dfp) == 2 and all(held[a] == ["94-700", "95-888"] and rows[a] == [] for a in dfp)
    rest = [a for a in ids if a not in dfp]
    assert all(held[a] == ["90-819", "94-700"] and [c for c, _ in rows[a]] == ["95-888"] for a in rest), (held, rows)
    # the 90-819 seat the fall-back takes is found by a repair too: 90-819 A meets with the student's unlocked 94-700 A,
    # which moves to its other section
    again = replace(_sections()["94-700 A"], section="B", meetings=[Meeting("R", 480, 560)])
    held, rows = _built(_python_cells({"s1": "90-812"}, {
        "95-888 A": _dfp(enrolled=40), "94-700 B": again,
        "90-819 A": replace(_sections()["90-819 A"], meetings=_sections()["94-700 A"].meetings)}))
    assert held == {"s1": ["90-819", "94-700"]} and [c for c, _ in rows["s1"]] == ["95-888"]


def test_a_spread_over_several_courses_falls_back_only_when_none_of_them_is_placed():
    """Round 3: Statistics (90-707; 90-711; 90-777) and a second cell (90-713; 90-711; 90-777) that shares its last two
    courses. Exempt from 90-707 under "Just the named course", the student is spread over 90-711 and 90-777, either of
    which meets the second cell. Its first course 90-713 is placed only when neither can be."""
    stats = PlacementGroup("stats", ("90-707", "90-711", "90-777"), ("MSISPM",))
    other = PlacementGroup("other", ("90-713", "90-711", "90-777"), ("MSISPM",))
    cores = ("90-707", "90-711", "90-777", "90-713")
    full = {c: replace(_sections()[f"{c} A"], enrolled=40) for c in ("90-711", "90-777")}
    held, rows = _built(_python_cells({"s1": "90-707"}, {"90-711 A": full["90-711"], "90-777 A": full["90-777"]},
                                      cores, (stats, other)))
    assert held == {"s1": ["90-713"]}
    [(course, why)] = rows["s1"]  # one row for the spread, under the course tried first, naming the other
    assert course == "90-711" and why.startswith("no seat: every section of 90-711 is full")
    assert why.endswith("the alternatives (90-777) don't fit either")
    # one of the two has a seat: the student takes it, and 90-713 is not added on top
    held, rows = _built(_python_cells({"s1": "90-707"}, {"90-711 A": full["90-711"]}, cores, (stats, other)))
    assert held == {"s1": ["90-777"]} and rows == {"s1": []}


def test_a_cell_whose_own_first_course_cannot_be_placed_either_is_listed_for_it():
    """Round 3: the fall-back is a request like any other. When 90-819 cannot be placed either, the student is listed
    for it with the reason, next to the 95-888 row: neither cell is left neither placed nor listed."""
    full819 = replace(_sections()["90-819 A"], enrolled=40)
    held, rows = _built(_python_cells({"s1": "90-812"}, {"95-888 A": _dfp(enrolled=40), "90-819 A": full819}))
    assert held == {"s1": ["94-700"]}
    assert rows == {"s1": [("95-888", "no seat: every section of 95-888 is full — A full (40 / 40)"),
                           ("90-819", "no seat: every section of 90-819 is full — A full (40 / 40)")]}
    # 90-819 has no section this term
    held, rows = _built(_python_cells({"s1": "90-812"}, {"95-888 A": _dfp(enrolled=40), "90-819 A": None}))
    assert held == {"s1": ["94-700"]}
    assert [c for c, _ in rows["s1"]] == ["95-888", "90-819"] and rows["s1"][1][1] == "no sections offered this term"
    # 90-819 A meets with a locked class
    base = Schedule(assignments={("s1", "94-700"): "94-700 A"}, locked={("s1", "94-700")})
    clash819 = replace(_sections()["90-819 A"], meetings=_sections()["94-700 A"].meetings)
    held, rows = _built(_python_cells({"s1": "90-812"}, {"95-888 A": _dfp(enrolled=40), "90-819 A": clash819}), base)
    assert held == {"s1": ["94-700"]} and [c for c, _ in rows["s1"]] == ["95-888", "90-819"]
    assert rows["s1"][1][1].endswith("A blocked by 94-700 A (locked)")


def test_a_seat_the_spread_course_gets_in_the_last_retry_still_stands_in_for_the_first_course(monkeypatch):
    """Round 3: the fall-back comes after the leftovers' retry, the last step that places a course. A 95-888 seat that
    opens before that retry goes to the student, and 90-819 is then not added: one course meets both cells. (Were the
    fall-back to run first, the retry would add 95-888 on top of 90-819: two courses of one cell.)"""
    from scheduler import engine, validator

    real = engine._retry_unplaced
    before = []

    def a_seat_opens_first(st, in_scope):
        st.load["95-888 A"] -= 1  # the state's own count: as if one of the 40 already there left just before the retry
        st.seat_cache.clear()
        before.append(sorted(c for (_a, c) in st.schedule.assignments))
        return real(st, in_scope)

    monkeypatch.setattr(engine, "_retry_unplaced", a_seat_opens_first)
    ds = _python_cells({"s1": "90-812"}, {"95-888 A": _dfp(enrolled=40)})
    sch = run(ds)
    assert before == [["94-700"]], "90-819 is not placed before the last retry"
    assert sorted(c for (_a, c) in sch.assignments) == ["94-700", "95-888"] and sch.unplaced == []
    assert validator.second_alternative_pairs(ds, sch) == []


def test_at_the_time_limit_a_first_course_still_owed_is_listed_as_not_tried(monkeypatch):
    """Round 3, with the build's time limit (round 10, L1). Out of time after 95-888 failed and before the fall-back:
    90-819 is listed with STOPPED_REASON (owed, never tried), so the version cannot be marked final as it is. Out of
    time before 95-888 was tried: its own STOPPED_REASON row lists both cells and 90-819 is not listed as well (the next
    build tries 95-888 first; a second row could not be cleared by placing it once 95-888 is placed by hand)."""
    import itertools

    from scheduler.engine import STOPPED_REASON, _State
    from scheduler.overrides import validate_schedule

    ds = _python_cells({"s1": "90-812"}, {"95-888 A": _dfp(enrolled=40)})
    stages: list[str] = []
    real = _State.out_of_time
    with monkeypatch.context() as m:
        m.setattr(_State, "out_of_time", lambda self, stage: (stages.append(stage), real(self, stage))[1])
        assert run(ds, deadline=float("inf")).stopped_early is None

    def stopping_at(n: int):
        """The build with a fake clock whose n-th reading (from 0) is the first one at the deadline."""
        reads = itertools.count()
        sch = run(ds, deadline=n, clock=lambda: next(reads), balance_reserve=0)
        pairs = [(u.andrew_id, u.course) for u in sch.unplaced]
        assert len(pairs) == len(set(pairs)) and not set(pairs) & set(sch.assignments)
        assert validate_schedule(ds, sch) == []
        return (sch.stopped_early, sorted(c for (_a, c) in sch.assignments),
                [(u.course, u.reason == STOPPED_REASON) for u in sch.unplaced])

    last = len(stages) - 1
    assert stages[last] == "improve", "the fall-back's own check of the clock, after the retry's"
    assert stopping_at(last) == ("improve", ["94-700"], [("95-888", False), ("90-819", True)])
    assert stopping_at(stages.index("second_pass")) == ("second_pass", ["94-700"], [("95-888", True)])
    assert stopping_at(0) == ("place", [], [("94-700", True), ("95-888", True)])
    assert stopping_at(len(stages)) == (None, ["90-819", "94-700"], [("95-888", False)])


def test_a_released_lock_of_the_first_course_is_placed_again_or_listed_once():
    """Round 3: the student's locked 90-819 A meets with their locked 94-700 A, so the build releases it (90-819 has two
    sections: the side easier to move). With 95-888 placed, the released row is listed as before ("the files give this
    student 95-888 in the same requirement"). With 95-888 full, that sentence would be false: 90-819 is placed again in
    its other section, or listed once with the real reason."""
    at_700 = _sections()["94-700 A"].meetings
    a = replace(_sections()["90-819 A"], meetings=at_700)
    base = Schedule(assignments={("s1", "94-700"): "94-700 A", ("s1", "90-819"): "90-819 A"},
                    locked={("s1", "94-700"), ("s1", "90-819")})

    def b(enrolled: int) -> Section:
        return replace(_sections()["90-819 A"], section="B", meetings=[Meeting("R", 480, 560)], enrolled=enrolled)

    held, rows = _built(_python_cells({"s1": "90-812"}, {"90-819 A": a, "90-819 B": b(0)}), base)
    assert held == {"s1": ["94-700", "95-888"]}
    [(course, why)] = rows["s1"]
    assert course == "90-819" and why.startswith("already has an alternative: the files give this student 95-888")
    full = _dfp(enrolled=40)
    held, rows = _built(_python_cells({"s1": "90-812"}, {"90-819 A": a, "90-819 B": b(0), "95-888 A": full}), base)
    assert held == {"s1": ["90-819", "94-700"]} and [c for c, _ in rows["s1"]] == ["95-888"]
    held, rows = _built(_python_cells({"s1": "90-812"}, {"90-819 A": a, "90-819 B": b(40), "95-888 A": full}), base)
    assert held == {"s1": ["94-700"]}
    assert rows == {"s1": [
        ("95-888", "no seat: every section of 95-888 is full — A full (40 / 40)"),
        ("90-819", "no seat for this student in 90-819 — A blocked by 94-700 A (locked); B full (40 / 40)")]}


def test_fall_back_asks_only_for_a_first_course_that_is_owed():
    """engine._fall_back on a state built by hand, one entry: (s1, 90-819, the cell (90-819; 95-888))."""
    from scheduler.engine import HELD_ALTERNATIVE, STOPPED_REASON, Settings, _fall_back, _State
    from scheduler.models import Unplaced

    cell = PlacementGroup("x", ("90-819", "95-703"), ("MSISPM",))  # a second cell that holds 90-819
    ds = _python_cells({"s1": "90-812"}, cores=("90-812", "90-819", "95-888", "95-703"), groups=(PY1, PY2, cell))
    entry = [("s1", "90-819", ("90-819", "95-888"))]

    def state(rows: list[Unplaced]) -> _State:
        st = _State(ds, Settings(), Schedule(), load={k: s.enrolled for k, s in ds.sections.items()})
        st.schedule.unplaced = list(rows)
        return st

    def after(st: _State) -> tuple[list[str], list[tuple[str, str]]]:
        _fall_back(st, ds, entry)
        return sorted(c for (_a, c) in st.schedule.assignments), [(u.course, u.reason) for u in st.schedule.unplaced]

    # the row is all _fall_back reads of the spread's course: listed with a reason, it has failed
    full = ("95-888", "no seat: every section of 95-888 is full — A full (40 / 40)")
    # owed: the spread's course failed and the student holds no course of the cell
    assert after(state([Unplaced("s1", *full)])) == (["90-819"], [full])
    # met: the student holds 95-888
    st = state([])
    st.add("s1", ds.sections["95-888 A"])
    assert after(st) == (["95-888"], [])
    # the time limit left the spread's course untried: its row lists the cell
    assert after(state([Unplaced("s1", "95-888", STOPPED_REASON)])) == ([], [("95-888", STOPPED_REASON)])
    # the fire limit left the first course out for the spread's course (never retried): its row stays
    fire = ("90-819", "no seat: HBH 1002 is full on T 12:30PM-1:50PM (3 seats); the room can't be overfilled; "
                      "95-888, its alternative in the files, is asked for instead")
    st = state([Unplaced("s1", *fire), Unplaced("s1", *full)])
    st.hold.add(("s1", "90-819"))
    assert after(st) == ([], [fire, full])
    # a locked course of another cell that holds 90-819: listed as the request would have been up front, never on top
    st = state([Unplaced("s1", *full)])
    st.add("s1", ds.sections["95-703 A"])
    st.schedule.locked.add(("s1", "95-703"))
    held, rows = after(st)
    assert held == ["95-703"] and [c for c, _ in rows] == ["95-888", "90-819"]
    assert rows[1][1].startswith(f"{HELD_ALTERNATIVE}: 95-703 A, an alternative to 90-819 in the files")
    # nothing held back: nothing read, nothing changed
    st = state([Unplaced("s1", *full)])
    _fall_back(st, ds, [])
    assert not st.schedule.assignments and [(u.course, u.reason) for u in st.schedule.unplaced] == [full]


BOTH = ("90-812", "90-819")  # exempt from the first course of both Python cells: each cell leaves 95-888 only
FULL_888 = ("95-888", "no seat: every section of 95-888 is full — A full (40 / 40)")


def _asked(monkeypatch) -> list[dict[str, list[str]]]:
    """The demand engine.run builds (course -> the students asked for it), kept each time it is finished."""
    from scheduler import engine

    seen: list[dict[str, list[str]]] = []
    real = engine._pool_reservations

    def spy(st, demand):
        seen.append({c: list(a) for c, a in demand.items()})
        return real(st, demand)

    monkeypatch.setattr(engine, "_pool_reservations", spy)
    return seen


def test_two_cells_that_leave_the_same_course_ask_for_it_once(monkeypatch):
    """Review (2026-11-21, round 4). Exempt from 90-812 and from 90-819 under "Just the named course", both Python cells
    leave the student 95-888 only. Each cell was asked for on its own: the student stood in the demand for 95-888 twice
    and, whenever the course could not be placed, the same row was listed twice under Needs attention. One course meets
    both cells, so it is asked for once and listed once, whatever keeps it from being placed."""
    import itertools

    from scheduler.engine import STOPPED_REASON, TBA_LEFT_OUT, Settings
    from scheduler.overrides import mark_missing_as_unplaced, validate_schedule

    asked = _asked(monkeypatch)
    held, rows = _built(_python_cells({"s1": BOTH}))
    assert held == {"s1": ["94-700", "95-888"]} and rows == {"s1": []}
    assert asked[-1]["95-888"] == ["s1"], "asked for once, so its seat is counted once"
    # full on prior enrollment
    held, rows = _built(_python_cells({"s1": BOTH}, {"95-888 A": _dfp(enrolled=40)}))
    assert held == {"s1": ["94-700"]} and rows == {"s1": [FULL_888]}
    assert asked[-1]["95-888"] == ["s1"]
    # it meets with a locked class (Monday to Thursday: a hard clash)
    base = Schedule(assignments={("s1", "94-700"): "94-700 A"}, locked={("s1", "94-700")})
    held, rows = _built(_python_cells({"s1": BOTH}, {"95-888 A": _dfp(meetings=_sections()["94-700 A"].meetings)}), base)
    assert held == {"s1": ["94-700"]}
    assert rows == {"s1": [("95-888", "none of the 1 section fit around this student's other courses — "
                                      "A blocked by 94-700 A (locked)")]}
    # no section this term, a section with no set time under the TBA answer "no", only a Z section
    held, rows = _built(_python_cells({"s1": BOTH}, {"95-888 A": None}))
    assert rows == {"s1": [("95-888", "no sections offered this term for 95-888")]}
    held, rows = _built(_python_cells({"s1": BOTH}, {"95-888 A": _dfp(meetings=[])}), settings=Settings(place_tba=False))
    assert [c for c, _ in rows["s1"]] == ["95-888"] and rows["s1"][0][1].endswith(TBA_LEFT_OUT)
    z_only = {"95-888 A": None, "95-888 Z": _dfp(section="Z")}
    held, rows = _built(_python_cells({"s1": BOTH}, z_only))
    assert [c for c, _ in rows["s1"]] == ["95-888"] and "only Z sections" in rows["s1"][0][1]
    # the build's time limit, before anything is placed
    reads = itertools.count()
    sch = run(_python_cells({"s1": BOTH}), deadline=0, clock=lambda: next(reads), balance_reserve=0)
    assert [(u.course, u.reason) for u in sch.unplaced] == [("94-700", STOPPED_REASON), ("95-888", STOPPED_REASON)]
    # three such students and one seat: one takes it, the other two are listed once each
    ids = ["s1", "s2", "s3"]
    held, rows = _built(_python_cells({a: BOTH for a in ids}, {"95-888 A": _dfp(enrolled=39)}))
    assert sorted(len(rows[a]) for a in ids) == [0, 1, 1] and sum("95-888" in held[a] for a in ids) == 1
    assert sorted(asked[-1]["95-888"]) == ids
    # a person drops the course by hand: one line from the check, one row once it is recorded
    ds = _python_cells({"s1": BOTH})
    sch = run(ds)
    del sch.assignments[("s1", "95-888")]
    assert validate_schedule(ds, sch) == ["s1: missing one of 95-888"]
    mark_missing_as_unplaced(ds, sch)
    assert [(u.course, u.reason) for u in sch.unplaced] == [("95-888", "not assigned in imported schedule (either of 95-888)")]
    assert validate_schedule(ds, sch) == []


def test_a_seat_two_cells_ask_for_once_is_not_counted_against_another_student():
    """Round 4: the course two cells of one student leave was counted twice in the seats the spread reads. With two
    seats left in 95-888, a student of another program who is spread over 95-888 and 95-777 was sent to 95-777 and one
    95-888 seat stayed empty. Counted once, the first course of their spread has a seat for them."""
    x = PlacementGroup("x", ("90-700", "95-888", "95-777"), ("XPROG",))
    ds = _python_cells({"s9": BOTH}, {
        "95-888 A": _dfp(enrolled=38),
        "90-700 A": Section("90-700", "A", "90-700", 12, "F", [Meeting("M", 600, 680)], 40),
        "95-777 A": Section("95-777", "A", "95-777", 12, "F", [Meeting("T", 600, 680)], 40)})
    ds.students["a1"] = Student("a1", "XPROG")
    ds.programs["XPROG"] = Program("XPROG", ["90-700", "95-888", "95-777"])
    ds.exemptions["a1"] = {"90-700"}
    ds.placements["a1"] = {f"{COURSE_MARK}90-700": "EXEMPT"}
    ds.placement_groups.append(x)
    ds.exempt_rules[exempt_rule_key("XPROG", x.courses)] = EXEMPT_FIRST_ONLY
    held, rows = _built(ds)
    assert held == {"s9": ["94-700", "95-888"], "a1": ["95-888"]} and rows == {"s9": [], "a1": []}


def test_a_spread_cell_met_by_a_course_asked_for_up_front_is_not_asked_for_again(monkeypatch):
    """Round 4: the same double request with one spread cell. Exempt from 90-812 ("Just the named course"), the student
    is left 95-888 in Python 1 or DFP; the office's override gives them 95-888 in Python 2 or DFP as well, a request
    made up front. That request meets the first cell too: asked for once, listed once."""
    from scheduler.overrides import mark_missing_as_unplaced

    asked = _asked(monkeypatch)

    def with_pick(change=None) -> Dataset:
        ds = _python_cells({"s1": "90-812"}, change)
        ds.placements["s1"]["py2"] = "95-888"
        return ds

    assert [with_pick().group_state("s1", g)[0] for g in (PY1, PY2)] == ["remaining", "pick"]
    held, rows = _built(with_pick())
    assert held == {"s1": ["94-700", "95-888"]} and rows == {"s1": []} and asked[-1]["95-888"] == ["s1"]
    held, rows = _built(with_pick({"95-888 A": _dfp(enrolled=40)}))
    assert held == {"s1": ["94-700"]} and rows == {"s1": [FULL_888]} and asked[-1]["95-888"] == ["s1"]
    # no section this term: the request's own row, not a second one for the cell
    held, rows = _built(with_pick({"95-888 A": None}))
    assert rows == {"s1": [("95-888", "no sections offered this term")]}
    # dropped by hand: one row
    ds = with_pick()
    sch = run(ds)
    del sch.assignments[("s1", "95-888")]
    mark_missing_as_unplaced(ds, sch)
    assert [(u.course, u.reason) for u in sch.unplaced] == [("95-888", "not assigned in imported schedule")]


def test_cells_that_share_two_courses_give_the_student_one_of_them():
    """Round 4: Statistics (90-707; 90-711; 90-777) and a second cell (90-713; 90-711; 90-777), the student exempt from
    the first course of both. Each cell was spread on its own, the even spread sent the second cell to the course the
    first had not taken, and the student ended in 90-711 and 90-777: two courses of each cell (model rule 6). The cells
    leave the same courses, so one request meets both."""
    stats = PlacementGroup("stats", ("90-707", "90-711", "90-777"), ("MSISPM",))
    other = PlacementGroup("other", ("90-713", "90-711", "90-777"), ("MSISPM",))
    cores = ("90-707", "90-711", "90-777", "90-713")
    exempt = {"s1": ("90-707", "90-713")}
    full = {c: replace(_sections()[f"{c} A"], enrolled=40) for c in ("90-711", "90-777")}
    held, rows = _built(_python_cells(exempt, None, cores, (stats, other)))
    assert held == {"s1": ["90-711"]} and rows == {"s1": []}
    held, rows = _built(_python_cells(exempt, {"90-711 A": full["90-711"]}, cores, (stats, other)))
    assert held == {"s1": ["90-777"]} and rows == {"s1": []}
    held, rows = _built(_python_cells(exempt, {"90-711 A": full["90-711"], "90-777 A": full["90-777"]}, cores, (stats, other)))
    assert held == {"s1": []}
    [(course, why)] = rows["s1"]  # one row, under the course tried first, naming the other
    assert course == "90-711" and why.endswith("the alternatives (90-777) don't fit either")


PY2_WIDE = PlacementGroup("py2w", ("90-819", "95-888", "90-777"), ("MSISPM",))  # Python 2, DFP or 90-777


@pytest.mark.parametrize("groups", [(PY1, PY2_WIDE), (PY2_WIDE, PY1)], ids=["narrow cell first", "wide cell first"])
def test_a_cell_with_an_option_of_its_own_tries_it_only_when_the_shared_course_is_not_placed(groups):
    """Round 4: Python 1 or DFP (90-812; 95-888) and a second cell (90-819; 95-888; 90-777), the student exempt from
    90-812 and 90-819. The first cell leaves 95-888, the second 95-888 or 90-777. The second was spread on its own, so
    the student was asked for 95-888 twice, or took 90-777 next to 95-888 (two courses of the second cell). Now 95-888
    is asked for once and meets both; 90-777 is tried after the last retry, only for a student who holds no course of
    the second cell, and the 95-888 row stays listed for the first. The same whichever cell the map lists first."""
    cores = ("90-812", "90-819", "95-888", "90-777", "94-700")
    full777 = replace(_sections()["90-777 A"], enrolled=40)
    held, rows = _built(_python_cells({"s1": BOTH}, None, cores, groups))
    assert held == {"s1": ["94-700", "95-888"]} and rows == {"s1": []}
    held, rows = _built(_python_cells({"s1": BOTH}, {"95-888 A": _dfp(enrolled=40)}, cores, groups))
    assert held == {"s1": ["90-777", "94-700"]} and rows == {"s1": [FULL_888]}
    held, rows = _built(_python_cells({"s1": BOTH}, {"95-888 A": _dfp(enrolled=40), "90-777 A": full777}, cores, groups))
    assert held == {"s1": ["94-700"]}
    assert rows == {"s1": [FULL_888, ("90-777", "no seat: every section of 90-777 is full — A full (40 / 40)")]}
    # five such students and two seats left in 95-888: two take it (and no 90-777 on top), three take 90-777
    ids = [f"s{i}" for i in range(1, 6)]
    held, rows = _built(_python_cells({a: BOTH for a in ids}, {"95-888 A": _dfp(enrolled=38)}, cores, groups))
    dfp = [a for a in ids if "95-888" in held[a]]
    assert len(dfp) == 2 and all(held[a] == ["94-700", "95-888"] and rows[a] == [] for a in dfp)
    assert all(held[a] == ["90-777", "94-700"] and [c for c, _ in rows[a]] == ["95-888"] for a in ids if a not in dfp)


def test_spread_cells_asks_once_per_request_and_holds_back_only_options_of_the_cells_own():
    """engine._spread_cells on a state built by hand: which of a student's spread cells are asked for, and what is held
    back for after the last retry."""
    from scheduler.engine import Settings, _spread_cells, _State

    def plan(ds: Dataset, definite: set[str] = frozenset(), held: str | None = None):
        st = _State(ds, Settings(), Schedule(), load={k: s.enrolled for k, s in ds.sections.items()})
        if held:
            st.add("s1", ds.sections[held])
        asked, later = _spread_cells(st, ds, "s1", st.offered_courses(), set(definite))
        return [g.id for g in asked], later

    wide_cores = ("90-812", "90-819", "95-888", "90-777", "94-700")
    # the same options: the first cell in the map's order is the one asked, the other is left out whole
    assert plan(_python_cells({"s1": BOTH})) == (["py1"], [])
    # fewer options first, whichever comes first in the map: the wider cell keeps only the option of its own for later
    for groups in ((PY1, PY2_WIDE), (PY2_WIDE, PY1)):
        assert plan(_python_cells({"s1": BOTH}, None, wide_cores, groups)) == (["py1"], [(PY2_WIDE.courses, ["90-777"])])
    # a course asked for up front that is an option of the cell: the cell is not asked for on its own
    assert plan(_python_cells({"s1": "90-812"}), {"95-888"}) == ([], [])
    assert plan(_python_cells({"s1": "90-819"}, None, wide_cores, (PY1, PY2_WIDE)), {"95-888"}) == ([], [(PY2_WIDE.courses, ["90-777"])])
    # nothing shared, or one cell only: asked as before, in the map's order
    assert plan(_python_cells({"s1": "90-812"})) == (["py1"], [])
    econ = PlacementGroup("econ", ("90-710", "90-709"), ("MSISPM",))
    both_kinds = _python_cells({"s1": ("90-812", "90-710")}, None, ("90-812", "95-888", "90-710", "90-709"), (PY1, econ))
    assert plan(both_kinds) == (["py1", "econ"], [])
    # a cell the student already holds a course of is not spread at all
    assert plan(_python_cells({"s1": BOTH}), held="95-888 A") == ([], [])
    # no option the build may fill: both closed cells stay (run() lists the course once)
    assert plan(_python_cells({"s1": BOTH}, {"95-888 A": None})) == (["py1", "py2"], [])
    # cells that share only some of their options are not matched up here: both are asked (run() asks for a course once)
    a = PlacementGroup("a", ("90-707", "90-711", "90-777"), ("MSISPM",))
    b = PlacementGroup("b", ("90-713", "90-711", "90-714"), ("MSISPM",))
    partly = _python_cells({"s1": ("90-707", "90-713")}, None, ("90-707", "90-711", "90-777", "90-713", "90-714"), (a, b))
    assert plan(partly) == (["a", "b"], [])


def test_spread_fall_back_tries_only_a_cell_no_other_request_met():
    """engine._spread_fall_back on a state built by hand, one entry: (s1, the wide cell (90-819; 95-888; 90-777), the
    option of its own, 90-777)."""
    from scheduler.engine import STOPPED_REASON, Settings, _spread_fall_back, _State
    from scheduler.models import Unplaced

    cores = ("90-812", "90-819", "95-888", "90-777", "94-700")
    entry = [("s1", PY2_WIDE.courses, ["90-777"])]

    def state(rows: list[Unplaced], change=None, **kw) -> _State:
        ds = _python_cells({"s1": BOTH}, change, cores, (PY1, PY2_WIDE))
        st = _State(ds, Settings(), Schedule(), load={k: s.enrolled for k, s in ds.sections.items()}, **kw)
        st.schedule.unplaced = list(rows)
        return st

    def after(st: _State) -> tuple[list[str], list[tuple[str, str]]]:
        _spread_fall_back(st, entry)
        return sorted(c for (_a, c) in st.schedule.assignments), [(u.course, u.reason) for u in st.schedule.unplaced]

    # owed: the shared course failed and the student holds no course of the cell
    assert after(state([Unplaced("s1", *FULL_888)])) == (["90-777"], [FULL_888])
    # met: the student holds 95-888
    st = state([])
    st.add("s1", st.ds.sections["95-888 A"])
    assert after(st) == (["95-888"], [])
    # the time limit left the shared course untried: its row lists the cell, nothing is added
    assert after(state([Unplaced("s1", "95-888", STOPPED_REASON)])) == ([], [("95-888", STOPPED_REASON)])
    # out of time here: owed, not tried
    st = state([Unplaced("s1", *FULL_888)], deadline=0, clock=lambda: 1.0)
    assert after(st) == ([], [FULL_888, ("90-777", STOPPED_REASON)])
    # the option cannot be placed either: listed once, with the reason
    full777 = replace(_sections()["90-777 A"], enrolled=40)
    st = state([Unplaced("s1", *FULL_888)], {"90-777 A": full777})
    assert after(st) == ([], [FULL_888, ("90-777", "no seat: every section of 90-777 is full — A full (40 / 40)")])
    assert after(st) == ([], [FULL_888, ("90-777", "no seat: every section of 90-777 is full — A full (40 / 40)")]), "never listed twice"
    # an option the fire limit holds is not tried again
    st = state([Unplaced("s1", *FULL_888)])
    st.hold.add(("s1", "90-777"))
    assert after(st) == ([], [FULL_888])
    # nothing held back: nothing read, nothing changed
    st = state([Unplaced("s1", *FULL_888)])
    _spread_fall_back(st, [])
    assert not st.schedule.assignments and [(u.course, u.reason) for u in st.schedule.unplaced] == [FULL_888]


def test_cells_that_share_only_some_options_never_ask_for_one_course_twice(monkeypatch):
    """Round 4: two cells that each have an option the other lacks are still spread on their own (their even picks are
    not matched up). When both land on the course they share, it is asked for once and listed once, and the second
    cell's other option waits for the fall-back."""
    asked = _asked(monkeypatch)
    a = PlacementGroup("a", ("90-707", "90-711", "90-777"), ("MSISPM",))
    b = PlacementGroup("b", ("90-713", "90-714", "90-711"), ("MSISPM",))
    cores = ("90-707", "90-711", "90-777", "90-713", "90-714")
    exempt = {"s1": ("90-707", "90-713")}
    full714 = replace(_sections()["90-714 A"], enrolled=40)
    # 90-714 is full, so the second cell's even pick is 90-711, the course the first cell asked for
    held, rows = _built(_python_cells(exempt, {"90-714 A": full714}, cores, (a, b)))
    assert held == {"s1": ["90-711"]} and rows == {"s1": []}
    assert asked[-1]["90-711"] == ["s1"]
    # 90-711 has seats but meets with the student's locked 94-700 A: the first cell takes its other course, 90-777, and
    # the second cell, which 90-777 is no course of, is listed once for the option of its own
    base = Schedule(assignments={("s1", "94-700"): "94-700 A"}, locked={("s1", "94-700")})
    clash = replace(_sections()["90-711 A"], meetings=_sections()["94-700 A"].meetings)
    held, rows = _built(_python_cells(exempt, {"90-714 A": full714, "90-711 A": clash}, cores, (a, b)), base)
    assert asked[-1]["90-711"] == ["s1"]
    assert held == {"s1": ["90-777", "94-700"]}
    assert rows == {"s1": [("90-714", "no seat: every section of 90-714 is full — A full (40 / 40)")]}


def test_a_locked_course_next_to_a_spread_cell_that_shares_its_only_option_lists_the_student():
    """QUESTIONS.md 2 (decided 2026-11-23: B, never two courses of one cell): the office locked the student into 90-819
    and the exemption from 90-812 ("Just the named course") leaves only 95-888 in Python 1 or DFP, which is also a course
    of 90-819's cell. 95-888 is not added: the student is listed once, never retried, and a person decides."""
    ds = _python_cells({"s1": "90-812"})
    base = Schedule(assignments={("s1", "90-819"): "90-819 A"}, locked={("s1", "90-819")})
    held, rows = _built(ds, base)
    assert held == {"s1": ["90-819", "94-700"]}
    [(course, reason)] = rows["s1"]
    assert course == "95-888"
    assert reason.startswith("requirement not met: this student still needs 95-888")
    assert "95-888 is an alternative to 90-819" in reason


def _overlap_cells(n: int) -> Dataset:
    a = PlacementGroup("a", ("90-707", "90-711", "90-777"), ("MSISPM",))
    b = PlacementGroup("b", ("90-713", "90-711", "90-714"), ("MSISPM",))
    return _python_cells({f"s{i}": ("90-707", "90-713") for i in range(n)}, None,
                         ("90-707", "90-711", "90-777", "90-713", "90-714"), (a, b))


@pytest.mark.parametrize("n", [1, 2, 6])
def test_cells_that_share_one_course_never_give_two_courses_of_either_cell(n):
    """QUESTIONS.md 3 (decided 2026-11-23: B then C): exempt from the first course of (90-707; 90-711; 90-777) and of
    (90-713; 90-711; 90-714) under "Just the named course". When their shared course has an open seat, one course
    meets both. When it is full, the two remaining courses cover the cells without doubling either one."""
    ds = _overlap_cells(n)
    held, rows = _built(ds)
    assert held == {aid: ["90-711"] for aid in ds.students}
    assert rows == {aid: [] for aid in ds.students}
    ds.sections["90-711 A"] = replace(ds.sections["90-711 A"], enrolled=40)
    held, rows = _built(ds)
    assert held == {aid: ["90-714", "90-777"] for aid in ds.students}
    assert rows == {aid: [] for aid in ds.students}


def test_the_last_shared_seat_can_cover_both_cells_of_one_student():
    ds = _overlap_cells(1)
    ds.sections["90-711 A"] = replace(ds.sections["90-711 A"], enrolled=39)
    ds.sections["90-714 A"] = replace(ds.sections["90-714 A"], enrolled=40)
    assert _built(ds) == ({"s0": ["90-711"]}, {"s0": []})


def test_defaults_chosen_in_separate_cells_cannot_double_a_third_cell():
    cells = [PlacementGroup("a", ("90-711", "90-777"), ("MSISPM",)),
             PlacementGroup("b", ("90-713", "90-714"), ("MSISPM",)),
             PlacementGroup("c", ("90-711", "90-713"), ("MSISPM",))]
    ds = Dataset(sections=_sections(), students={"s1": Student("s1", "MSISPM")},
                 programs={"MSISPM": Program("MSISPM", ["90-711", "90-713", "90-714", "90-777"])},
                 exemptions={}, placement_groups=cells)
    held, rows = _built(ds)
    assert len({"90-711", "90-713"} & set(held["s1"])) == 1
    assert len(held["s1"]) + len(rows["s1"]) == 2


def test_three_cells_where_the_third_has_only_courses_of_the_first_list_the_student():
    """QUESTIONS.md 4 (decided 2026-11-23: B): exempt from 90-711 in (90-711; 90-819), the student takes 90-819, which
    also meets (90-713; 90-812; 90-819). (90-713; 90-812) has no course that is not also the first cell's, so nothing
    more is placed and the student is listed for 90-713, so a person decides. Before, the cell was neither placed nor
    listed and Mark final refused the version."""
    a = PlacementGroup("A", ("90-713", "90-812", "90-819"), ("MSISPM",))
    b = PlacementGroup("B", ("90-711", "90-819"), ("MSISPM",))
    c = PlacementGroup("C", ("90-713", "90-812"), ("MSISPM",))
    held, rows = _built(_python_cells({"s1": "90-711"}, None, ("90-713", "90-812", "90-819", "90-711", "94-700"),
                                      (a, b, c)))
    assert held == {"s1": ["90-819", "94-700"]}
    assert rows["s1"] == [Q4_ROW]


def test_a_released_lock_next_to_a_spread_cell_leaves_the_other_cell_its_first_course():
    """QUESTIONS.md 5 (decided 2026-11-23: A): the office locked 95-888 and 94-700 at the same time, so the build
    releases 95-888; Python 2 or DFP is "Either: fill by seats" and gives 90-819. Python 1 or DFP, settled by the
    released lock before, now takes its first course, 90-812, once 95-888 is not placed again."""
    secs = _sections()
    secs["94-700 A"] = replace(secs["94-700 A"], meetings=secs["95-888 A"].meetings)
    ds = Dataset(sections=secs, students={"s1": Student("s1", "MSISPM")},
                 programs={"MSISPM": Program("MSISPM", ["90-812", "90-819", "95-888", "94-700"])},
                 exemptions={}, placements={"s1": {PY2.id: FILL_BY_SEATS}}, placement_groups=[PY1, PY2])
    base = Schedule(assignments={("s1", "95-888"): "95-888 A", ("s1", "94-700"): "94-700 A"},
                    locked={("s1", "95-888"), ("s1", "94-700")})
    held, rows = _built(ds, base)
    assert held == {"s1": ["90-812", "90-819", "94-700"]} and rows == {"s1": []}


def test_exempt_rule_only_touches_multi_course_cells_single_course_exempt_is_still_no_course():
    """SINGLE-COURSE requirements are unchanged whatever is saved: exempt from 95-888 (AIM, no group) is no course, even
    with an answer saved for AIM-16 under the HCA python cell's courses (AIM-16 has no such cell), and nothing asks."""
    for rule in (EXEMPT_WHOLE, EXEMPT_FIRST_ONLY):
        ds = _ds("AIM-16", ["95-796", "95-888", "95-703"], marks={"95-888": "EXEMPT"}, exemptions={"95-888"})
        ds.exempt_rules = {exempt_rule_key("AIM-16", PY_HCA.courses): rule}
        assert ds.groups_for("AIM-16") == []  # the HCA python OR is not AIM-16's
        assert ds.required_courses("s1") == ["95-796", "95-703"] and ds.fill_by_seats("s1") == []
        assert ds.exempt_rule_questions() == []


def test_exempt_rule_first_only_distributes_a_cohort_evenly_over_the_remaining_courses():
    """Several students exempt from the first stats course under first-only are spread as evenly as the engine evens
    sections across the two remaining courses (90-711, 90-777), one each, never 90-707 and never both."""
    sections = _sections()
    students = {f"s{i:02d}": Student(f"s{i:02d}", "MSPPM") for i in range(20)}
    placements = {a: {f"{COURSE_MARK}90-707": "EXEMPT"} for a in students}
    ds = Dataset(sections=sections, students=students,
                 programs={"MSPPM": Program("MSPPM", MSPPM_CORES, 36)},
                 exemptions={a: {"90-707"} for a in students},
                 placements=placements, placement_groups=[STATS, ECON, PY_HCA, PY_ISPM],
                 exempt_rules={MSPPM_STATS: EXEMPT_FIRST_ONLY})
    sch = run(ds)
    by_course = {"90-707": 0, "90-711": 0, "90-777": 0}
    for aid in students:
        held = [c for c in ("90-707", "90-711", "90-777") if c in sch.student_sections(aid)]
        assert len(held) == 1, (aid, held)  # exactly one stats course, never two
        by_course[held[0]] += 1
    assert by_course["90-707"] == 0  # nobody in the course they are exempt from
    assert by_course["90-711"] == 10 and by_course["90-777"] == 10  # spread evenly over the remaining two


def _first_only_cohort(cap711: int, cap777: int, n: int = 20) -> tuple[Dataset, dict[str, int]]:
    sections = _sections()
    sections["90-711 A"] = replace(sections["90-711 A"], capacity=cap711)
    sections["90-777 A"] = replace(sections["90-777 A"], capacity=cap777)
    students = {f"s{i:02d}": Student(f"s{i:02d}", "MSPPM") for i in range(n)}
    ds = Dataset(sections=sections, students=students,
                 programs={"MSPPM": Program("MSPPM", MSPPM_CORES, 36)},
                 exemptions={a: {"90-707"} for a in students},
                 placements={a: {f"{COURSE_MARK}90-707": "EXEMPT"} for a in students},
                 placement_groups=[STATS, ECON, PY_HCA, PY_ISPM],
                 exempt_rules={MSPPM_STATS: EXEMPT_FIRST_ONLY})
    sch = run(ds)
    by_course = {"90-707": 0, "90-711": 0, "90-777": 0}
    for aid in students:
        held = [c for c in by_course if c in sch.student_sections(aid)]
        assert len(held) == 1, (aid, held)
        by_course[held[0]] += 1
    return ds, by_course


def test_exempt_rule_first_only_spreads_evenly_not_by_seats():
    """Review, 2026-11-20 (the owner: "auto-filled EVENLY across the remaining courses"; fill-by-seats is not the
    spread): with 60 seats in 90-711 and 20 in 90-777, 20 students go 10 and 10, not 15 and 5 by seats. When one course
    has fewer seats than an even share, it fills and the rest go to the other (nobody is pushed past a max)."""
    assert _first_only_cohort(60, 20)[1] == {"90-707": 0, "90-711": 10, "90-777": 10}
    assert _first_only_cohort(100, 20, n=12)[1] == {"90-707": 0, "90-711": 6, "90-777": 6}
    assert _first_only_cohort(40, 4)[1] == {"90-707": 0, "90-711": 16, "90-777": 4}


def test_an_undecided_cell_met_by_a_locked_member_is_not_asked_for_its_first_course():
    """Review, 2026-11-20: an undecided cell defaults to its first course only for a student who holds no member. A
    student the Master placed (locked) in 90-709, the second course of Economics (90-710; 90-709), has the requirement
    met: the build adds no 90-710 and lists no "already has an alternative" row. A student with no econ row still gets
    90-710."""
    ds = _ds("MSPPM", MSPPM_CORES, picks={STATS.id: "90-711"})  # econ undecided: default 90-710
    assert ds.group_state("s1", ECON) == ("", "") and "90-710" in ds.required_courses("s1")
    base = Schedule()
    base.assignments[("s1", "90-709")] = "90-709 A"
    base.locked.add(("s1", "90-709"))
    sch = run(ds, base=base)
    assert sch.student_sections("s1").get("90-709") == "90-709 A" and "90-710" not in sch.student_sections("s1")
    assert sch.unplaced == []
    from scheduler.overrides import validate_schedule
    assert validate_schedule(ds, sch) == []
    assert run(ds).student_sections("s1").get("90-710") == "90-710 A"  # holds no member: the first course
    # a locked 90-709 the build releases (it clashes with another locked row) is asked for as its own course, so the
    # first course is not asked for on top: one econ course, never both
    clash = Dataset(
        sections={"90-710 A": Section("90-710", "A", "90-710", 12, "F", [Meeting("W", 480, 560)], 40),
                  "90-709 A": Section("90-709", "A", "90-709", 12, "F", [Meeting("M", 480, 560)], 40),
                  "90-709 B": Section("90-709", "B", "90-709", 12, "F", [Meeting("T", 480, 560)], 40),
                  "94-700 A": Section("94-700", "A", "94-700", 12, "F", [Meeting("M", 480, 560)], 40)},
        students={"s1": Student("s1", "MSPPM")}, programs={"MSPPM": Program("MSPPM", ["90-710", "90-709", "94-700"])},
        exemptions={}, placements={}, placement_groups=[ECON])
    base = Schedule(assignments={("s1", "90-709"): "90-709 A", ("s1", "94-700"): "94-700 A"},
                    locked={("s1", "90-709"), ("s1", "94-700")})
    held = run(clash, base=base).student_sections("s1")
    assert held == {"94-700": "94-700 A", "90-709": "90-709 B"}, held


def test_a_pick_of_the_exempt_course_follows_the_exempt_answer_in_the_engine():
    """Review, 2026-11-20: a placement that names the course the student is exempt from (Erin's pick or a Master cell)
    is not a pick. Unanswered (whole): nothing is required and nothing is missing. First-only: the student is moved to
    one of the others, as the TS gate (requirementsOf) expects, so Mark final has nothing missing."""
    from scheduler.overrides import validate_schedule

    ds = _ds("MSPPM", MSPPM_CORES, picks={STATS.id: "90-707"}, exemptions={"90-707"})
    assert ds.group_state("s1", STATS) == ("exempt", "")
    assert not {"90-707", "90-711", "90-777"} & set(ds.required_courses("s1"))
    ds.exempt_rules = {MSPPM_STATS: EXEMPT_FIRST_ONLY}
    assert ds.group_state("s1", STATS) == ("remaining", "") and ds.fill_options("s1", STATS) == ["90-711", "90-777"]
    sch = run(ds)
    held = set(sch.student_sections("s1"))
    assert len(held & {"90-711", "90-777"}) == 1 and "90-707" not in held
    assert validate_schedule(ds, sch) == []


def test_validators_count_an_undecided_cell_as_satisfied_by_any_member_not_the_default_first():
    """2026-11-20 (the owner): an undecided multi-course cell defaults to its FIRST course for the engine, but the
    requirement is met by ANY member. A hand-moved or reimported student holding another alternative (90-711) is NOT
    reported "missing required course 90-707" and gets no spurious unplaced row, matching the TS gate
    (final-check.missingRequiredDetail, which counts the cell satisfied by any alternative). A student holding none of
    the alternatives is still flagged, as one requirement."""
    from scheduler.overrides import mark_missing_as_unplaced, validate_schedule

    ds = _ds("MSPPM", MSPPM_CORES)  # s1 undecided for stats (default 90-707) and econ (default 90-710)
    assert ds.group_state("s1", STATS) == ("", "") and "90-707" in ds.required_courses("s1")
    # holds a non-default alternative of each either-or cell plus the plain core: a complete schedule, no false positive
    held = {"90-711": "90-711 A", "90-709": "90-709 A", "94-700": "94-700 A"}
    sch = Schedule(assignments={("s1", c): k for c, k in held.items()})
    assert validate_schedule(ds, sch) == []
    mark_missing_as_unplaced(ds, sch)
    assert sch.unplaced == []  # no spurious Unplaced(s1, 90-707) for the default-first
    # holds no stats course: the cell IS flagged, satisfied-by-any (every alternative named, counted once)
    bare = Schedule(assignments={("s1", "90-710"): "90-710 A", ("s1", "94-700"): "94-700 A"})
    assert validate_schedule(ds, bare) == ["s1: missing one of 90-707 / 90-711 / 90-777"]
    mark_missing_as_unplaced(ds, bare)
    assert [(u.course, u.reason) for u in bare.unplaced] == [
        ("90-707", "not assigned in imported schedule (either of 90-707 / 90-711 / 90-777)")]
    # a first-only "remaining" student is spread over the remaining members (fill_by_seats), already checked
    # satisfied-by-any; holding one of them is not "missing" anything
    ds.exempt_rules = {MSPPM_STATS: EXEMPT_FIRST_ONLY}
    ds.placements = {"s1": {f"{COURSE_MARK}90-707": "EXEMPT"}}
    ds.exemptions = {"s1": {"90-707"}}
    assert ds.group_state("s1", STATS) == ("remaining", "")
    rem = Schedule(assignments={("s1", "90-777"): "90-777 A", ("s1", "90-710"): "90-710 A", ("s1", "94-700"): "94-700 A"})
    assert validate_schedule(ds, rem) == []
    # review (2026-11-21): holding no stats course, the first-only student is told the courses they may take, never
    # 90-707 (the one they are exempt from): the unplaced row names 90-711, so its fix offers a seat they can have
    rem_bare = Schedule(assignments={("s1", "90-710"): "90-710 A", ("s1", "94-700"): "94-700 A"})
    assert validate_schedule(ds, rem_bare) == ["s1: missing one of 90-711 / 90-777"]
    mark_missing_as_unplaced(ds, rem_bare)
    assert [(u.course, u.reason) for u in rem_bare.unplaced] == [
        ("90-711", "not assigned in imported schedule (either of 90-711 / 90-777)")]


def test_dropping_a_first_only_students_course_by_hand_lists_a_course_they_may_take():
    """Review, 2026-11-21: the build moves a first-only student (exempt from 90-707) to 90-711; Erin drops it in Review
    (apply_move to=None). The needs-attention row names 90-711, never 90-707. Round 5 (review, 2026-11-22): the row a
    hand change writes for what it leaves with no course is the reconcile's "requirement not met" row, and its fix is no
    search (a search offered courses Review then refused), so it offers no section at all, 90-707 A least of all."""
    import json

    from scheduler.webapi import UNMET_SAVED_FIX, dataset_to_json, dispatch

    ds = _ds("MSPPM", MSPPM_CORES, marks={"90-707": "EXEMPT"}, exemptions={"90-707"})
    ds.exempt_rules = {MSPPM_STATS: EXEMPT_FIRST_ONLY}
    wire = json.loads(json.dumps(dataset_to_json(ds)))
    built = dispatch({"op": "schedule", "dataset": wire, "settings": {}, "locks": "keep"})
    held = {a[1]: a[2] for a in built["assignments"] if a[0] == "s1"}
    assert held.get("90-711") == "90-711 A" and "90-707" not in held
    dropped = dispatch({"op": "apply_move", "dataset": wire, "assignments": built["assignments"],
                        "unplaced": built["unplaced"], "andrew_id": "s1", "course": "90-711", "to": None})
    rows = [u for u in dropped["unplaced"] if u[0] == "s1"]
    assert rows == [["s1", "90-711", "requirement not met: this student still needs 90-711 or 90-777, and had no course "
                                     "for it when a change was saved."]]
    [fix] = dropped["suggest_fix"]  # one per unplaced row, in order
    assert fix == UNMET_SAVED_FIX


# ---- 12. one saved answer per program AND cell (2026-11-20, the owner: "tied to that cell's exact course list") ------

def _two_cell_student(rules: dict[str, str]) -> Dataset:
    """An MSPPM student marked exempt from the first course of BOTH multi-course cells (stats 90-707, econ 90-710)."""
    ds = _ds("MSPPM", MSPPM_CORES, marks={"90-707": "EXEMPT", "90-710": "EXEMPT"}, exemptions={"90-707", "90-710"})
    ds.exempt_rules = dict(rules)
    return ds


def test_two_cells_of_one_program_follow_their_own_answers():
    """Stats answered "just the named course" and econ "all of them": the student moves up in stats (one of 90-711 /
    90-777) and takes no econ course. Swapped, the other way round. One program, two cells, two answers."""
    ds = _two_cell_student({MSPPM_STATS: EXEMPT_FIRST_ONLY, MSPPM_ECON: EXEMPT_WHOLE})
    assert ds.group_state("s1", STATS) == ("remaining", "") and ds.group_state("s1", ECON) == ("exempt", "")
    held = set(run(ds).student_sections("s1"))
    assert len(held & {"90-711", "90-777"}) == 1 and "90-707" not in held
    assert not held & {"90-710", "90-709"}
    ds = _two_cell_student({MSPPM_STATS: EXEMPT_WHOLE, MSPPM_ECON: EXEMPT_FIRST_ONLY})
    assert ds.group_state("s1", STATS) == ("exempt", "") and ds.group_state("s1", ECON) == ("remaining", "")
    held = set(run(ds).student_sections("s1"))
    assert not held & {"90-707", "90-711", "90-777"}
    assert "90-709" in held and "90-710" not in held
    assert ds.exempt_rule_questions() == []  # both cells answered: nothing asked


def test_each_unanswered_cell_is_its_own_question_naming_the_exempt_course():
    """No answers: one question per cell, each naming the course the exemption names."""
    ds = _two_cell_student({})
    assert ds.exempt_rule_questions() == [
        (MSPPM_STATS, "MSPPM", STATS.courses, [("90-707", 1)]),
        (MSPPM_ECON, "MSPPM", ECON.courses, [("90-710", 1)]),
    ]
    # answering one cell leaves only the other asked; a scope without the program asks nothing
    ds.exempt_rules = {MSPPM_STATS: EXEMPT_FIRST_ONLY}
    assert [q[0] for q in ds.exempt_rule_questions()] == [MSPPM_ECON]
    assert ds.exempt_rule_questions(["MSISPM"]) == []


def test_a_cell_the_map_changed_asks_again_and_an_unchanged_cell_keeps_its_answer():
    """The answers saved last term: stats for 90-707;90-711 (the map has since added 90-777) and econ for 90-710;90-709
    (unchanged). The changed stats cell no longer matches, so its old answer does not apply (whole requirement until
    answered) and it is asked again; the unchanged econ cell keeps "just the named course"."""
    old_stats = exempt_rule_key("MSPPM", ("90-707", "90-711"))
    ds = _two_cell_student({old_stats: EXEMPT_FIRST_ONLY, MSPPM_ECON: EXEMPT_FIRST_ONLY})
    assert ds.exempt_rule_for("MSPPM", STATS.courses) == EXEMPT_WHOLE  # the old key never applies to the new cell
    assert ds.group_state("s1", STATS) == ("exempt", "")
    assert ds.group_state("s1", ECON) == ("remaining", "")  # unchanged cell: answer kept
    assert ds.exempt_rule_questions() == [(MSPPM_STATS, "MSPPM", STATS.courses, [("90-707", 1)])]
    # answered under the new key: it applies
    ds.exempt_rules[MSPPM_STATS] = EXEMPT_FIRST_ONLY
    assert ds.group_state("s1", STATS) == ("remaining", "") and ds.exempt_rule_questions() == []


def test_another_programs_answer_for_the_same_courses_does_not_apply():
    """The key holds the program: MSISPM's answer for 90-707;90-711;90-777 never decides an MSPPM student's cell."""
    ds = _two_cell_student({exempt_rule_key("MSISPM", STATS.courses): EXEMPT_FIRST_ONLY})
    assert ds.group_state("s1", STATS) == ("exempt", "")
    assert [q[0] for q in ds.exempt_rule_questions()] == [MSPPM_STATS, MSPPM_ECON]


def test_dataset_json_keeps_the_per_cell_answers_and_refuses_a_key_that_is_not_one():
    """The wire (webapi.dataset_to_json / dataset_from_json, TS twin store.ts checkDataset): per-cell keys round-trip
    sorted; a value that is neither word is dropped; a key that is not "program|course;course" (a bare program, as
    the answers were keyed before) or a value that is not text refuses the dataset."""
    from scheduler.webapi import PayloadError, dataset_from_json, dataset_to_json, dispatch

    ds = _two_cell_student({MSPPM_STATS: EXEMPT_FIRST_ONLY, MSPPM_ECON: EXEMPT_WHOLE})
    wire = dataset_to_json(ds)
    assert wire["exempt_rules"] == {MSPPM_ECON: EXEMPT_WHOLE, MSPPM_STATS: EXEMPT_FIRST_ONLY}
    assert list(wire["exempt_rules"]) == sorted(wire["exempt_rules"])
    back = dataset_from_json(json.loads(json.dumps(wire)))
    assert back.exempt_rules == ds.exempt_rules
    assert back.group_state("s1", STATS) == ("remaining", "") and back.group_state("s1", ECON) == ("exempt", "")
    assert dataset_from_json({**wire, "exempt_rules": {MSPPM_STATS: "sometimes"}}).exempt_rules == {}
    for bad in ({"MSPPM": EXEMPT_FIRST_ONLY}, {"MSPPM|90-707": EXEMPT_FIRST_ONLY}, {MSPPM_STATS: 1}):
        with pytest.raises(PayloadError, match="not a valid dataset"):
            dataset_from_json({**wire, "exempt_rules": bad})
    # the engine op reads the per-cell answers off the wire: stats moved up, econ waived
    out = dispatch({"op": "schedule", "dataset": json.loads(json.dumps(wire)), "settings": {}, "locks": "keep"})
    held = {a[1] for a in out["assignments"] if a[0] == "s1"}
    assert len(held & {"90-711", "90-777"}) == 1 and not held & {"90-707", "90-710", "90-709"}


def test_a_program_whose_cell_lists_the_same_courses_in_another_order_keeps_its_own_default_and_key():
    """Review, 2026-11-20: MSPPM's map cell is Economics (90-710; 90-709) and MS-DA's is (90-709; 90-710). Each program
    gets its own group, so MS-DA's default is its own first course (90-709) and its key its own cell; taking MSPPM's
    cell away does not change MS-DA's key. A Conflict Sheets OR run with those courses still joins a group."""
    from scheduler.school_bundle import OrGroup, UnresolvedChoice, _groups_from_choices

    msppm = UnresolvedChoice("MSPPM", "Economics", ["90-710", "90-709"])
    msda = UnresolvedChoice("MS-DA", "Economics", ["90-709", "90-710"])
    groups = _groups_from_choices([msppm, msda], [])
    assert [(g.courses, g.programs) for g in groups] == [(("90-710", "90-709"), ("MSPPM",)), (("90-709", "90-710"), ("MS-DA",))]
    ds = Dataset(sections={}, students={"d1": Student("d1", "MS-DA"), "p1": Student("p1", "MSPPM")},
                 programs={"MS-DA": Program("MS-DA", ["90-709", "90-710"]), "MSPPM": Program("MSPPM", ["90-710", "90-709"])},
                 exemptions={}, placements={}, placement_groups=groups)
    assert ds.required_courses("d1") == ["90-709"] and ds.required_courses("p1") == ["90-710"]
    [own] = ds.groups_for("MS-DA")
    assert exempt_rule_key("MS-DA", own.courses) == "MS-DA|90-709;90-710"
    assert [exempt_rule_key("MS-DA", g.courses) for g in _groups_from_choices([msda], [])] == ["MS-DA|90-709;90-710"]
    # the same order in two programs is still one group; an OR run with the same courses joins the first one
    joined = _groups_from_choices([msppm, UnresolvedChoice("MS-DA", "Economics", ["90-710", "90-709"])],
                                  [OrGroup(sheet="HCA", label="90710 OR", members=["90-709 A", "90-710 A"])])
    assert [(g.courses, g.programs) for g in joined] == [(("90-710", "90-709"), ("MSPPM", "MS-DA", "HCA"))]


@pytest.mark.parametrize("reverse_blocks", [False, True])
def test_curriculum_uses_aim_programs_own_order_without_dropping_shared_cores(reverse_blocks):
    from io import BytesIO
    from openpyxl import Workbook
    from scheduler.school_bundle import load_school_bundle

    wb = Workbook()
    ws = wb.active
    blocks = [("AIM", "90-819 or 95-888"), ("AIM-16", "95-888 or 90-819")]
    for program, courses in (list(reversed(blocks)) if reverse_blocks else blocks):
        ws.append([program, courses, "94-700"])
    ws.append(["AIM and AIM-16", "95-888 or 90-819", "95-703"])
    ws.append(["AIM", "90-710 or 90-709"])
    book = BytesIO()
    wb.save(book)
    book.seek(0)
    bundle = load_school_bundle(curriculum_map=book)
    assert bundle.report.ok
    options = {p: [g.courses for g in bundle.placement_groups if p in g.programs] for p, _ in blocks}
    assert options == {
        "AIM": [("90-819", "95-888"), ("90-710", "90-709")],
        "AIM-16": [("95-888", "90-819"), ("90-710", "90-709")],
    }
    items = {i["program"]: i for i in bundle.choice_items if set(i["courses"]) == {"90-819", "95-888"}}
    assert items["AIM"]["courses"] == ["90-819", "95-888"]
    assert items["AIM-16"]["courses"] == ["95-888", "90-819"]
    assert not any(g["type"] == "either_or_repeat" for g in bundle.warning_groups)
    cores = {p: list(bundle.programs.loc[bundle.programs["program"] == p, "course"]) for p, _ in blocks}
    assert all({"94-700", "95-703"} <= set(courses) for courses in cores.values())
    ds = Dataset(sections=_sections(), students={"a1": Student("a1", "AIM"), "a2": Student("a2", "AIM-16")},
                 programs={p: Program(p, courses) for p, courses in cores.items()}, exemptions={},
                 placement_groups=bundle.placement_groups)
    assert "90-819" in ds.required_courses("a1") and "95-888" not in ds.required_courses("a1")
    assert "95-888" in ds.required_courses("a2") and "90-819" not in ds.required_courses("a2")
    assigned = run(ds).assignments
    assert {(student, course) for student, course in assigned if course in {"90-819", "95-888"}} == {
        ("a1", "90-819"), ("a2", "95-888"),
    }


def test_one_program_listing_a_cells_courses_again_in_another_order_is_one_requirement():
    """Review, 2026-11-22: HCA's map lists "Python 2 or DFP (90-819; 95-888)" and, further down, "DFP or Python 2
    (95-888; 90-819)". Map cells are matched by their order (the test above), so the second cell made a second group for
    HCA; each undecided group adds its first course, and a student with no placement was placed in BOTH courses of one
    cell. One program has one requirement per set of courses: the cell listed first, with a warning that names the
    program and both cells. Two programs in two orders still get a group each."""
    from scheduler import validator
    from scheduler.school_bundle import UnresolvedChoice, _groups_from_choices, group_warnings

    first = UnresolvedChoice("HCA", "Python 2 or DFP (90-819; 95-888)", ["90-819", "95-888"], row=16)
    again = UnresolvedChoice("HCA", "DFP or Python 2 (95-888; 90-819)", ["95-888", "90-819"], row=18)
    notes: list[str] = []
    groups = _groups_from_choices([first, again], [], notes)
    assert [(g.courses, g.programs) for g in groups] == [(("90-819", "95-888"), ("HCA",))]
    assert notes == [
        "Curriculum map [HCA]: row 18 'DFP or Python 2 (95-888; 90-819)' lists the same courses as row 16 'Python 2 or "
        "DFP (90-819; 95-888)', in another order. They are one either-or requirement for HCA, so the order listed first "
        "is used: 90-819 is the first course, the one a student takes by default. List the requirement once on the "
        "Curriculum map, in the order you mean, and convert again."]
    ds = Dataset(sections=_sections(), students={"h1": Student("h1", "HCA")},
                 programs={"HCA": Program("HCA", ["90-819", "95-888", "94-700"])}, exemptions={}, placements={},
                 placement_groups=groups)
    assert [exempt_rule_key("HCA", g.courses) for g in ds.groups_for("HCA")] == ["HCA|90-819;95-888"]  # one key to ask
    assert ds.required_courses("h1") == ["94-700", "90-819"]
    sch = run(ds)
    assert sorted(c for (_a, c) in sch.assignments) == ["90-819", "94-700"] and sch.unplaced == []
    assert validator.second_alternative_pairs(ds, sch) == []
    # the warning has a group of its own on Upload (a warning, never a stop), and the convert needs no list to write to
    [group] = [g for g in group_warnings([], notes) if g["type"] == "either_or_repeat"]
    assert (group["label"], group["level"], group["count"], group["examples"]) == (
        "Either-or requirement listed twice", "warn", 1, notes)
    assert group["message"] == (
        "1 cell on the Curriculum map lists the courses of an either-or requirement its program already has, in another "
        "order. The order listed first is used. List each requirement once, in the order you mean, and convert again.")
    assert [g["type"] for g in group_warnings([], notes)] == ["either_or_repeat"]  # in no other group, not "Other notes"
    assert [g.courses for g in _groups_from_choices([first, again], [])] == [("90-819", "95-888")]

    # the same order twice is the same cell: one group, as before, and nothing to say
    notes = []
    same = _groups_from_choices([first, UnresolvedChoice("HCA", "Python 2 or DFP", ["90-819", "95-888"], row=18)], [], notes)
    assert [(g.courses, g.programs) for g in same] == [(("90-819", "95-888"), ("HCA",))] and notes == []

    # the second order matches ANOTHER program's cell: HCA (95-888; 90-819), MS-DA (90-819; 95-888), then HCA again as
    # (90-819; 95-888). HCA must not join MS-DA's group on top of its own (it did, and took both first courses)
    notes = []
    groups = _groups_from_choices([UnresolvedChoice("HCA", "DFP or Python 2", ["95-888", "90-819"], row=16),
                                   UnresolvedChoice("MS-DA", "Python 2 or DFP", ["90-819", "95-888"], row=10),
                                   UnresolvedChoice("HCA", "Python 2 or DFP", ["90-819", "95-888"], row=18)], [], notes)
    assert [(g.courses, g.programs) for g in groups] == [(("95-888", "90-819"), ("HCA",)), (("90-819", "95-888"), ("MS-DA",))]
    assert len(notes) == 1 and notes[0].startswith(
        "Curriculum map [HCA]: row 18 'Python 2 or DFP' lists the same courses as row 16 'DFP or Python 2', in another order.")
    assert "95-888 is the first course" in notes[0]
    ds = Dataset(sections=_sections(), students={"h1": Student("h1", "HCA"), "d1": Student("d1", "MS-DA")},
                 programs={p: Program(p, ["90-819", "95-888", "94-700"]) for p in ("HCA", "MS-DA")},
                 exemptions={}, placements={}, placement_groups=groups)
    sch = run(ds)
    assert sorted(c for (a, c) in sch.assignments if a == "h1") == ["94-700", "95-888"]  # HCA's own first course
    assert sorted(c for (a, c) in sch.assignments if a == "d1") == ["90-819", "94-700"]  # MS-DA's own first course
    assert validator.second_alternative_pairs(ds, sch) == []

    # A joint AIM/AIM-16 block lists the same set twice in different orders. Both programs get a warning.
    cells = [UnresolvedChoice(p, label, courses, row=row)
             for label, courses, row in (("Python 2 or DFP", ["90-819", "95-888"], 40), ("DFP or Python 2", ["95-888", "90-819"], 47))
             for p in ("AIM", "AIM-16")]
    notes = []
    groups = _groups_from_choices(cells, [], notes)
    assert [(g.courses, g.programs) for g in groups] == [(("90-819", "95-888"), ("AIM", "AIM-16"))]
    assert [n.split(":")[0] for n in notes] == ["Curriculum map [AIM]", "Curriculum map [AIM-16]"]
    assert all("row 47 'DFP or Python 2' lists the same courses as row 40 'Python 2 or DFP'" in n for n in notes)
    two = [g for g in group_warnings([], notes) if g["type"] == "either_or_repeat"][0]
    assert two["count"] == 2 and two["message"] == (
        "2 cells on the Curriculum map list the courses of an either-or requirement their program already has, in another "
        "order (a cell read for two programs is counted once for each). The order listed first is used. List each "
        "requirement once, in the order you mean, and convert again.")

    # Older inputs can contain duplicate expanded rows. They still get one warning per program and repeated cell.
    twice = [c for c in cells for _ in range(2)]
    notes = []
    assert [(g.courses, g.programs) for g in _groups_from_choices(twice, [], notes)] == [
        (("90-819", "95-888"), ("AIM", "AIM-16"))]
    assert [n.split(":")[0] for n in notes] == ["Curriculum map [AIM]", "Curriculum map [AIM-16]"]
    assert [g["count"] for g in group_warnings([], notes) if g["type"] == "either_or_repeat"] == [2]
    # a program whose block repeats the cell in two later rows has two repeated cells: two warnings, each naming its row
    notes = []
    _groups_from_choices([first, again, UnresolvedChoice("HCA", "DFP or Python 2 (95-888; 90-819)", ["95-888", "90-819"],
                                                         row=20)], [], notes)
    assert [n.split(" lists ")[0] for n in notes] == [
        "Curriculum map [HCA]: row 18 'DFP or Python 2 (95-888; 90-819)'",
        "Curriculum map [HCA]: row 20 'DFP or Python 2 (95-888; 90-819)'"]

    # a choice kept on file from an earlier map has no row: the warning names the cells by their text
    notes = []
    _groups_from_choices([UnresolvedChoice("HCA", "Python 2 or DFP", ["90-819", "95-888"], on_file=True),
                          UnresolvedChoice("HCA", "DFP or Python 2", ["95-888", "90-819"], on_file=True)], [], notes)
    assert len(notes) == 1 and notes[0].startswith(
        "Curriculum map on file [HCA]: 'DFP or Python 2' lists the same courses as 'Python 2 or DFP', in another order.")


def test_a_map_cell_repeated_in_another_order_builds_one_course_through_the_ops():
    """Review, 2026-11-22: the same through the app's own steps (the school_bundle, validate and schedule ops) on the
    synthetic workbooks: HCA's "Python 2 or DFP (90-819; 95-888)" is listed again in the next column as "DFP or Python 2
    (95-888; 90-819)", and one HCA student has no placement in either course. The convert keeps one requirement for HCA
    and says so; the build gives that student 90-819 only. Before, the convert said nothing and the build placed them
    in both courses."""
    import base64
    import importlib.util

    import openpyxl

    from scheduler import school_synth
    from scheduler.webapi import dataset_from_json, dispatch

    spec = importlib.util.spec_from_file_location(
        "compare_fill_by_seats", Path(__file__).parents[1] / "scripts" / "compare_fill_by_seats.py")
    browser = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(browser)  # the browser's convert-then-validate steps, in Python

    books = school_synth.workbooks_as_bytes(n_students=24)
    wb = openpyxl.load_workbook(io.BytesIO(books["curriculum_map"]))
    ws, block, at = wb.active, "", 0
    for r in range(1, ws.max_row + 1):
        block = ws.cell(r, 1).value or block
        if block == "HCA" and ws.cell(r, 2).value == "Python 2 or DFP (90-819; 95-888)":
            at = r
            ws.cell(r, 3, "DFP or Python 2 (95-888; 90-819)")
    assert at, "the synthetic map's HCA block lists Python 2 or DFP"
    out = io.BytesIO()
    wb.save(out)
    books["curriculum_map"] = out.getvalue()
    wb = openpyxl.load_workbook(io.BytesIO(books["master_sheet"]))
    ws = wb["Students"]
    head = [str(c.value or "").split("\n")[0] for c in ws[1]]
    for r in range(2, ws.max_row + 1):
        if ws.cell(r, 1).value == "test019":  # an HCA student: no cell under either course, so no placement
            assert ws.cell(r, head.index("Degree Program Track Code") + 1).value == "MSHCAIT"
            for course in ("95888", "90819"):
                ws.cell(r, head.index(course) + 1).value = None
    out = io.BytesIO()
    wb.save(out)
    books["master_sheet"] = out.getvalue()

    bundle = dispatch({"op": "school_bundle", "files": {
        k: {"name": f"{k}.xlsx", "data": base64.b64encode(v).decode()} for k, v in books.items()}})
    assert bundle["ok"] and bundle["errors"] == []
    [warning] = [w for w in bundle["warnings"] if "lists the same courses as" in w]
    assert warning.startswith(f"Curriculum map [HCA]: row {at} 'DFP or Python 2 (95-888; 90-819)' lists the same courses "
                              f"as row {at} 'Python 2 or DFP (90-819; 95-888)', in another order.")
    assert [(g["level"], g["count"]) for g in bundle["warning_groups"] if g["type"] == "either_or_repeat"] == [("warn", 1)]
    mine = [g for g in bundle["placement_groups"] if "HCA" in g["programs"] and set(g["courses"]) == {"90-819", "95-888"}]
    assert [g["courses"] for g in mine] == [["90-819", "95-888"]]  # one group names HCA, in the order listed first
    assert [(i["id"], i["courses"]) for i in bundle["choice_items"] if i["program"] == "HCA"] == [
        ("HCA|90-819+95-888", ["90-819", "95-888"])]
    checked = browser.validate(bundle)
    assert checked["ok"], checked["errors"][:3]
    ds = dataset_from_json(json.loads(json.dumps(checked["dataset"])))
    assert ds.students["test019"].program == "HCA" and [g.courses for g in ds.groups_for("HCA")] == [("90-819", "95-888")]
    built = dispatch({"op": "schedule", "dataset": checked["dataset"], "settings": {"place_tba": True}, "programs": [],
                      "assignments": [], "unplaced": []})
    held = {a: sorted(c for (x, c, _k, _l) in built["assignments"] if x == a and c in ("90-819", "95-888"))
            for a in ("test007", "test019")}
    assert held == {"test007": ["95-888"], "test019": ["90-819"]}  # the Master's own placement; the first course


def test_aim_and_aim_16_get_one_warning_each_for_a_repeated_cell_through_the_reader():
    """Review, 2026-11-22, round 2: AIM and AIM-16 through the real reader (the school_bundle op) on the synthetic
    workbooks. The reader gives each program the cells of the other's block (program_aliases.RELATED).

    One block headed "AIM and AIM-16" that lists a set in two orders: each program is given every cell twice, and the
    convert said each warning twice (four lines, and Upload's group counted 4 for one repeated cell). One warning per
    program now, and the group counts the repeated cells per program: 2.

    Separate AIM and AIM-16 blocks each keep their own order without repeat warnings. Equal orders share one group."""
    import base64

    import openpyxl

    from scheduler import school_synth
    from scheduler.webapi import dispatch

    first, again = "Python 2 or DFP (90-819; 95-888)", "DFP or Python 2 (95-888; 90-819)"

    def convert(change) -> tuple[list[str], list[tuple[int, str]], list[tuple[list[str], list[str]]], dict[str, int]]:
        books = school_synth.workbooks_as_bytes(n_students=12)
        wb = openpyxl.load_workbook(io.BytesIO(books["curriculum_map"]))
        ws = wb.active
        at = {ws.cell(r, 1).value: r for r in range(1, ws.max_row + 1) if ws.cell(r, 1).value in ("AIM", "AIM-16")}
        assert sorted(at) == ["AIM", "AIM-16"] and at["AIM"] < at["AIM-16"], "the synthetic map has a block for each"
        change(ws, at)
        out = io.BytesIO()
        wb.save(out)
        books["curriculum_map"] = out.getvalue()
        bundle = dispatch({"op": "school_bundle", "files": {
            k: {"name": f"{k}.xlsx", "data": base64.b64encode(v).decode()} for k, v in books.items()}})
        assert bundle["ok"] and bundle["errors"] == []
        return ([w for w in bundle["warnings"] if "lists the same courses as" in w],
                [(g["count"], g["message"]) for g in bundle["warning_groups"] if g["type"] == "either_or_repeat"],
                [(g["courses"], [p for p in g["programs"] if p.startswith("AIM")]) for g in bundle["placement_groups"]
                 if set(g["courses"]) == {"90-819", "95-888"} and any(p.startswith("AIM") for p in g["programs"])],
                at)

    def one_block(ws, at):
        ws.cell(at["AIM"], 1, "AIM and AIM-16")
        ws.cell(at["AIM"] + 1, 2, first)
        ws.cell(at["AIM"] + 1, 3, again)  # the next column of the same row

    notes, group, groups, at = convert(one_block)
    row = at["AIM"] + 1
    assert [n.split(", in another order.")[0] for n in notes] == [
        f"Curriculum map [{p}]: row {row} '{again}' lists the same courses as row {row} '{first}'" for p in ("AIM", "AIM-16")]
    assert group == [(2, "2 cells on the Curriculum map list the courses of an either-or requirement their program already "
                         "has, in another order (a cell read for two programs is counted once for each). The order "
                         "listed first is used. List each requirement once, in the order you mean, and convert again.")]
    assert groups == [(["90-819", "95-888"], ["AIM", "AIM-16"])]

    def two_blocks(ws, at):
        ws.cell(at["AIM"] + 1, 2, first)
        ws.cell(at["AIM-16"] + 1, 2, again)

    notes, group, groups, _at = convert(two_blocks)
    assert notes == [] and group == []
    assert groups == [(["90-819", "95-888"], ["AIM"]), (["95-888", "90-819"], ["AIM-16"])]

    def same_order(ws, at):
        ws.cell(at["AIM"] + 1, 2, first)
        ws.cell(at["AIM-16"] + 1, 2, first)

    notes, group, groups, _at = convert(same_order)
    assert notes == [] and group == [] and groups == [(["90-819", "95-888"], ["AIM", "AIM-16"])]


def test_an_or_run_never_puts_a_program_in_a_second_group_of_its_own_cell():
    """Review, 2026-11-21: a Conflict Sheets OR run with courses a program's own group already holds (its map cell in
    another order, or a cell that shares some of them) leaves that program in its own group only. Joining another
    group too would make two undecided requirements of one, each adding its first course, so a student with no
    exemption or pick would be placed in two courses of one cell (model rule 6)."""
    from scheduler.school_bundle import OrGroup, UnresolvedChoice, _groups_from_choices

    # (a) the same courses in another order: MSPPM (90-710; 90-709), MS-DA (90-709; 90-710), and an OR on the DA tab
    msppm = UnresolvedChoice("MSPPM", "Economics", ["90-710", "90-709"])
    msda = UnresolvedChoice("MS-DA", "Economics", ["90-709", "90-710"])
    da_run = OrGroup(sheet="DA", label="90709 OR", members=["90-709 A", "90-710 A"])
    groups = _groups_from_choices([msppm, msda], [da_run])
    assert [(g.courses, g.programs) for g in groups] == [(("90-710", "90-709"), ("MSPPM",)), (("90-709", "90-710"), ("MS-DA",))]
    notes: list[str] = []
    _groups_from_choices([msppm, msda], [da_run], notes)
    assert notes == []  # the same courses: nothing to say
    ds = Dataset(sections=_sections(), students={"d1": Student("d1", "MS-DA")},
                 programs={"MS-DA": Program("MS-DA", ["90-709", "90-710"])}, exemptions={}, placements={},
                 placement_groups=groups)
    assert len(ds.groups_for("MS-DA")) == 1 and ds.required_courses("d1") == ["90-709"]
    held = {c for (aid, c) in run(ds).assignments if aid == "d1"}
    assert held == {"90-709"}  # one course of the cell, its own first one
    # (b) an OR run that overlaps the program's own cell but lists another course too: the map cell is the requirement
    msppm_stats = UnresolvedChoice("MSPPM", "Statistics", ["90-707", "90-711", "90-777"])
    ispm_stats = UnresolvedChoice("MSISPM", "Statistics", ["90-711", "90-777"])
    run_b = OrGroup(sheet="MSISPM", label="90707 OR", members=["90-707 A", "90-711 A", "90-777 A"])
    notes = []
    groups = _groups_from_choices([msppm_stats, ispm_stats], [run_b], notes)
    ds = Dataset(sections=_sections(), students={"i1": Student("i1", "MSISPM")},
                 programs={"MSISPM": Program("MSISPM", ["90-711", "90-777"])}, exemptions={}, placements={},
                 placement_groups=groups)
    assert [g.courses for g in ds.groups_for("MSISPM")] == [("90-711", "90-777")]
    assert ds.required_courses("i1") == ["90-711"]
    assert {c for (aid, c) in run(ds).assignments if aid == "i1"} == {"90-711"}
    assert len(notes) == 1 and "MSISPM already has the either-or requirement (90-711; 90-777)" in notes[0]
    # a program with no group of its own still joins the group with the same courses (PR #131 review)
    other = _groups_from_choices([msppm_stats], [OrGroup(sheet="MAM", label="90707 OR",
                                                        members=["90-707 A", "90-711 A", "90-777 A"])])
    assert [(g.courses, g.programs) for g in other] == [(("90-707", "90-711", "90-777"), ("MSPPM", "MAM"))]


def test_an_or_run_left_out_for_a_program_is_never_offered_to_it_as_a_choice():
    """Review (2026-11-21): Upload's override items follow the convert's groups (build_choice_items gets
    _groups_from_choices' groups). An OR run on MSISPM's Conflict Sheets tab that overlaps MSISPM's own map cell with
    another course too (90-812 or 95-888 or 90-819, against Python 1 or DFP (90-812; 95-888)) is left out for MSISPM,
    and no override is offered on it: a pick there would put MSISPM in a second group of one cell, and its students in
    two courses of it (model rule 6). Synthetic workbooks."""
    import openpyxl
    from scheduler.school_synth import workbooks_as_bytes

    books = workbooks_as_bytes(n_students=12)
    wb = openpyxl.load_workbook(io.BytesIO(books["conflict_sheets"]))
    # a third OR block touching "90812 OR" and "95888 OR" on the MSISPM tab (90-819 A as the HCAIT tab has it)
    hca = next(r for r in wb["HCAIT"].iter_rows(values_only=True) if r[1] == "90-819")
    wb["MSISPM"].insert_rows(5)
    for col, value in enumerate(["90819 OR", *hca[1:]], start=1):
        wb["MSISPM"].cell(row=5, column=col, value=value)
    sheets = io.BytesIO()
    wb.save(sheets)
    sheets.seek(0)
    b = load_school_bundle(conflict_sheets=sheets, curriculum_map=io.BytesIO(books["curriculum_map"]))
    assert any("this OR is not added for MSISPM" in w for w in b.report.warnings)
    assert [i["id"] for i in b.choice_items if i["program"] == "MSISPM"] == ["MSISPM|90-707+90-711+90-777",
                                                                           "MSISPM|90-812+95-888"]
    # every item offered is a group of its program with exactly those courses, so a pick applies to that group only
    for item in b.choice_items:
        assert any(item["program"] in g.programs and set(g.courses) == set(item["courses"])
                   for g in b.placement_groups), item["id"]


def test_sets_for_is_the_program_sets_plus_a_crossed_mark():
    msppm = _ds("MSPPM", MSPPM_CORES)
    assert STATS in msppm.sets_for("s1") and ECON in msppm.sets_for("s1")
    own = _ds("MS-DA", ["90-777", "95-888"], marks={"90-711": "90-711"})
    own.placement_groups = [STATS]
    assert own.sets_for("s1") == []
    sheet = _ds("MS-DA", ["90-777", "95-888"], marks={"90-777": "90-711"})
    sheet.placement_groups = [STATS]
    assert sheet.sets_for("s1") == [STATS]
    mapped = _ds("MS-DA", ["90-777", "95-888"], marks={"90-711": "90-777"})
    mapped.placement_groups = [STATS]
    assert mapped.sets_for("s1") == [STATS]
    # sets_for never changes what a build requires
    assert sheet.required_courses("s1") == ["95-888", "90-711"]
    assert mapped.required_courses("s1") == ["90-777", "95-888"]
    assert _ds("MS-DA", ["90-777", "95-888"]).sets_for("nobody") == []


def test_a_pick_and_a_released_lock_of_another_course_of_the_cell_never_give_two_courses():
    """Review, 2026-11-21 (pre-existing; model rule 6): a student with a pick of 90-711 holds a locked 90-707 row that
    clashes Monday to Thursday with another locked row, so the build releases it. The pick is placed and the released
    row is listed (never retried), never both. Through engine.run as a direct caller sends the clashing rows."""
    sections = {
        "90-707 A": Section("90-707", "A", "S", 12, "F", [Meeting("M", 480, 560)], 40),
        "90-707 B": Section("90-707", "B", "S", 12, "F", [Meeting("T", 480, 560)], 40),
        "90-711 A": Section("90-711", "A", "S", 12, "F", [Meeting("W", 480, 560)], 40),
        "90-777 A": Section("90-777", "A", "S", 12, "F", [Meeting("R", 480, 560)], 40),
        "94-700 A": Section("94-700", "A", "O", 12, "F", [Meeting("M", 480, 560)], 40),
    }
    for placements in ({"s1": {f"{COURSE_MARK}90-711": "90-711"}}, {"s1": {STATS.id: "90-711"}}):
        ds = Dataset(sections=sections, students={"s1": Student("s1", "MSPPM")},
                     programs={"MSPPM": Program("MSPPM", ["90-707", "90-711", "90-777", "94-700"])},
                     exemptions={}, placements=placements, placement_groups=[STATS])
        base = Schedule(assignments={("s1", "90-707"): "90-707 A", ("s1", "94-700"): "94-700 A"},
                        locked={("s1", "90-707"), ("s1", "94-700")})
        sch = run(ds, base=base)
        held = {c for (a, c) in sch.assignments if a == "s1"}
        assert held & set(STATS.courses) == {"90-711"}, held
        [row] = [u for u in sch.unplaced if u.andrew_id == "s1"]
        assert row.course == "90-707" and row.reason.startswith("already has an alternative: the files give this student 90-711")


def test_first_only_students_past_the_maxes_are_spread_evenly_too():
    """Review, 2026-11-21: 20 students exempt from 90-707 under first-only; 90-711 A and 90-777 A each have max 4 in a
    60-seat room. The 8 seats under the maxes and the 12 past them are shared evenly (10 / 10, as two sections of one
    course split), not 6 / 14 with the course placed last taking every student past the max."""
    def sec(course, day, cap):
        return Section(course, "A", course, 12, "F", [Meeting(day, 600, 680)], cap, room=f"R{day}", room_capacity=60,
                       max_enrollment=cap)
    students = {f"s{i:02d}": Student(f"s{i:02d}", "MSPPM") for i in range(20)}
    ds = Dataset(sections={s.key: s for s in (sec("90-707", "M", 40), sec("90-711", "T", 4), sec("90-777", "W", 4))},
                 students=students, programs={"MSPPM": Program("MSPPM", list(STATS.courses))},
                 exemptions={a: {"90-707"} for a in students},
                 placements={a: {f"{COURSE_MARK}90-707": "EXEMPT"} for a in students},
                 placement_groups=[STATS], exempt_rules={MSPPM_STATS: EXEMPT_FIRST_ONLY})
    sch = run(ds)
    counts = {c: sum(1 for a in students if c in sch.student_sections(a)) for c in STATS.courses}
    assert counts == {"90-707": 0, "90-711": 10, "90-777": 10} and sch.unplaced == []


def test_programs_that_share_a_cell_spread_their_first_only_students_evenly_together():
    """Review, 2026-11-21: Statistics (90-707; 90-711; 90-777) is one group for four programs, each answered first-only.
    One student per program exempt from 90-707 used to land all four in 90-711 (each program counted on its own and
    broke the tie to the cell's first remaining course); the tie now goes to the course with fewer of them from every
    program, so the cell splits 2 / 2 and each program stays even within one."""
    secs = {}
    for i, c in enumerate(STATS.courses):
        for j, letter in enumerate("AB"):
            s = Section(c, letter, c, 6, "1", [Meeting("MW" if j == 0 else "TR", 600 + 100 * i, 680 + 100 * i)], 60, 0)
            secs[s.key] = s
    for per_program, want in (({"MSPPM": 1, "MSISPM": 1, "MAM": 1, "MEIM": 1}, (2, 2)),
                              ({"MSPPM": 3, "MSISPM": 3, "MAM": 3, "MEIM": 3}, (6, 6)),
                              ({"MSPPM": 7, "MSISPM": 5, "MAM": 1, "MEIM": 1}, (7, 7))):
        students = {f"{p.lower()}{k:02d}": Student(f"{p.lower()}{k:02d}", p) for p, n in per_program.items() for k in range(n)}
        g = PlacementGroup("choice_X_1", STATS.courses, tuple(per_program))
        ds = Dataset(dict(secs), students, {p: Program(p, list(STATS.courses), 6, 0) for p in per_program},
                     {a: {"90-707"} for a in students}, {}, [g])
        ds.exempt_rules = {exempt_rule_key(p, STATS.courses): EXEMPT_FIRST_ONLY for p in per_program}
        sch = run(ds)
        assert (sum(c == "90-711" for (_a, c) in sch.assignments), sum(c == "90-777" for (_a, c) in sch.assignments)) == want
        for p in per_program:
            mine = [c for (a, c) in sch.assignments if ds.students[a].program == p]
            assert abs(mine.count("90-711") - mine.count("90-777")) <= 1, (p, mine)


# ---- 13. the build's last step: a requirement with no course and no row is listed (review, 2026-11-22) -------------

Q4_CELLS = (PlacementGroup("g1", ("90-713", "90-812", "90-819"), ("MSISPM",)),  # undecided; holds the spread's course
            PlacementGroup("g2", ("90-711", "90-819"), ("MSISPM",)),  # exempt from 90-711, "Just the named course"
            PlacementGroup("g3", ("90-713", "90-812"), ("MSISPM",)))  # undecided, the same first course as g1
# Round 2: a row states facts only, never what a person can do (the first words, "A person can add X in Review" and "To
# switch, drop H and add X", were refused by Review for a clash, a full room or a second held alternative). How a
# sentence about one course, or several, that are alternatives to a course the student holds ends:
ONE_HELD = ", which the student already takes, so it would be a second course of one requirement."
EACH_HELD = ", which the student already takes, so each would be a second course of one requirement."
Q4_ROW = ("90-713", "requirement not met: this student still needs 90-713 or 90-812, and the build added no course for "
                    "it. 90-713 and 90-812 are alternatives to 90-819" + EACH_HELD)
Q5_ROW = ("90-812", "requirement not met: this student still needs 90-812 or 95-888, and the build added no course for "
                    "it. 95-888 is an alternative to 90-819" + ONE_HELD + " The student's locked 95-888 row met this "
                    "requirement, but it clashed with another locked row, was left to the scheduler and was not placed "
                    "again.")
# what no row may hold, a hand change named as possible: checked on the rows the tests below read back and on every row
# of the random terms at the end
ADVICE = ("A person can", "can add", "To switch", "drop ", "in Review", "so a person decides")


def _question_4(groups=Q4_CELLS, cores=("90-713", "90-812", "90-819", "90-711", "94-700"),
                marks: dict[str, str] | None = None) -> Dataset:
    """QUESTIONS.md, question 4: one MSISPM student exempt from 90-711 under "Just the named course", so the second
    cell leaves 90-819, which also meets the first; `marks` adds placements (a pick, a Master cell)."""
    return Dataset(sections=_sections(), students={"s1": Student("s1", "MSISPM")},
                   programs={"MSISPM": Program("MSISPM", list(cores))}, exemptions={"s1": {"90-711"}},
                   placements={"s1": {f"{COURSE_MARK}90-711": "EXEMPT", **(marks or {})}}, placement_groups=list(groups),
                   exempt_rules={exempt_rule_key("MSISPM", Q4_CELLS[1].courses): EXEMPT_FIRST_ONLY})


def _question_5() -> tuple[Dataset, Schedule]:
    """QUESTIONS.md, question 5: the office locked the student into 95-888 A and into 94-700 A at the same time, so a
    build given both rows releases 95-888; "Either: fill by seats" on Python 2 or DFP, nothing decided for Python 1 or
    DFP. (dataset, the base with both rows locked)."""
    secs = _sections()
    secs["95-888 A"] = replace(secs["95-888 A"], meetings=secs["94-700 A"].meetings)  # a Monday to Thursday clash
    ds = Dataset(sections=secs, students={"s1": Student("s1", "MSISPM")},
                 programs={"MSISPM": Program("MSISPM", ["90-812", "90-819", "95-888", "94-700"])},
                 exemptions={"s1": set()}, placements={"s1": {PY2.id: FILL_BY_SEATS}}, placement_groups=[PY1, PY2])
    return ds, Schedule(assignments={("s1", "95-888"): "95-888 A", ("s1", "94-700"): "94-700 A"},
                        locked={("s1", "95-888"), ("s1", "94-700")})


def test_a_cell_left_with_no_course_and_no_row_is_listed_for_a_person():
    """Review, 2026-11-22 (QUESTIONS.md, questions 4 and 5). A cell could end with no course AND no Needs attention row:
    the version then had a requirement nobody could see, and Mark final refused it ("neither placed nor listed").
    Question 4 lists the student. Question 5 tries the undecided cell's first course after a released lock fails."""
    # question 4: 90-819 meets the first two cells, and 90-713 is held back for the first, so nothing asked for the third
    held, rows = _built(_question_4())  # _built: every requirement placed or listed, nobody in two courses of one cell
    assert held == {"s1": ["90-819", "94-700"]} and rows == {"s1": [Q4_ROW]}
    # Question 5: the released 95-888 is not placed again, so the first cell takes its available first course.
    ds, base = _question_5()
    held, rows = _built(ds, base)
    assert held == {"s1": ["90-812", "90-819", "94-700"]} and rows == {"s1": []}
    # the Build pages release the clashing lock themselves (build-schedule-seed.ts lockedStart), so the row reaches the
    # engine unlocked: the first cell takes its first course, as it always did, and nothing is left to list
    held, rows = _built(ds, Schedule(dict(base.assignments), {("s1", "94-700")}))
    assert held == {"s1": ["90-812", "90-819", "94-700"]} and rows == {"s1": []}
    # two cells only, nothing else owes the course held back: the one course meets both and there is no row
    held, rows = _built(_question_4(groups=Q4_CELLS[:2]))
    assert held == {"s1": ["90-819", "94-700"]} and rows == {"s1": []}


def test_a_pick_or_a_replacement_dropped_with_a_cells_first_course_is_listed_too():
    """The same gap for anything else that owes the course held back (review, 2026-11-22): an Upload pick of it in a
    third cell whose first course is another one, and a Master cell that replaces a definite core with it. The row is
    under the course owed. Mark final counted both as missing while overrides.validate_schedule saw nothing."""
    cells = (PlacementGroup("g1", ("90-713", "90-819"), ("MSISPM",)), Q4_CELLS[1])
    owed = ("90-713", "requirement not met: this student still needs 90-713, and the build added no course for it. "
                      "90-713 is an alternative to 90-819" + ONE_HELD)
    picked = PlacementGroup("g3", ("90-812", "90-713"), ("MSISPM",))
    held, rows = _built(_question_4(groups=(*cells, picked), marks={"g3": "90-713"}))
    assert held == {"s1": ["90-819", "94-700"]} and rows == {"s1": [owed]}
    replaced = _question_4(groups=cells, cores=("90-713", "90-819", "90-711", "95-703", "94-700"),
                           marks={f"{COURSE_MARK}95-703": "90-713"})
    assert replaced.requirements("s1") == (["94-700", "90-713"], list(cells))
    held, rows = _built(replaced)
    assert held == {"s1": ["90-819", "94-700"]} and rows == {"s1": [owed]}


@pytest.mark.parametrize("blocked", [False, True])
def test_master_replacement_can_also_satisfy_an_undecided_choice(blocked):
    ds = Dataset(
        sections=_sections(),
        students={"s1": Student("s1", "P")},
        programs={"P": Program("P", ["90-707", "90-711", "94-700"])},
        exemptions={},
        placements={"s1": {f"{COURSE_MARK}94-700": "90-711"}},
        placement_groups=[PlacementGroup("choice", ("90-707", "90-711"), ("P",))],
    )
    if blocked:
        ds.sections["90-711 A"].enrolled = ds.sections["90-711 A"].capacity

    built = _op_build(ds)
    courses = {row[1] for row in built["assignments"]}
    assert courses == ({"90-707"} if blocked else {"90-711"})
    assert {row[1] for row in built["unplaced"]} == ({"90-711"} if blocked else set())
    assert _mark_final_misses(ds, built) == []


def _op_build(ds: Dataset, base: Schedule | None = None, rows: list | None = None) -> dict:
    """The schedule op on a dataset, the base's rows sent as the app sends them (locks kept); or `rows`, the
    assignments of an earlier answer, as they are."""
    from scheduler.webapi import dataset_to_json, dispatch

    if base is not None:
        rows = [[a, c, k, (a, c) in base.locked] for (a, c), k in sorted(base.assignments.items())]
    return dispatch({"op": "schedule", "dataset": dataset_to_json(ds), "settings": {"place_tba": True}, "locks": "keep",
                     "assignments": rows or [], "unplaced": []})


def _op_move(ds: Dataset, version: dict, course: str, to: str | None, **more) -> dict | str:
    """Review's move op (apply_move) for s1 on a built or saved version: its answer, or the refusal's words."""
    from scheduler.webapi import PayloadError, dataset_to_json, dispatch

    try:
        return dispatch({"op": "apply_move", "dataset": dataset_to_json(ds), "settings": {"place_tba": True},
                         "programs": [], "assignments": version["assignments"], "unplaced": version["unplaced"],
                         "andrew_id": "s1", "course": course, "to": to, **more})
    except PayloadError as exc:
        return f"REFUSED: {exc}"


def test_the_row_for_an_unmet_cell_names_the_course_that_would_be_a_second_one():
    """Two cells with the same first course, and the office's locked row in the other course of one: (90-713; 90-812)
    with 90-812 A locked, and (90-713; 90-819). 90-713 is an alternative to the 90-812 held and 90-819 is not, so the
    row is under 90-819, and its words say which course is the alternative and that the build gives only the first
    course of a cell nothing is decided for. Review agrees with what the row says: 90-713 is refused as a second
    course. Here 90-819 happens to be accepted and that clears the row; the row never says so (the test below)."""
    cells = [PlacementGroup("a", ("90-713", "90-812"), ("MSISPM",)), PlacementGroup("b", ("90-713", "90-819"), ("MSISPM",))]
    ds = Dataset(sections=_sections(), students={"s1": Student("s1", "MSISPM")},
                 programs={"MSISPM": Program("MSISPM", ["90-713", "90-812", "90-819", "94-700"])},
                 exemptions={}, placements={}, placement_groups=cells)
    base = Schedule(assignments={("s1", "90-812"): "90-812 A"}, locked={("s1", "90-812")})
    held, rows = _built(ds, base)
    assert held == {"s1": ["90-812", "94-700"]}
    assert rows == {"s1": [("90-819", "requirement not met: this student still needs 90-713 or 90-819, and the build "
                                      "added no course for it. 90-713 is an alternative to 90-812" + ONE_HELD
                                      + " Nothing is decided for this requirement, so the build gives only its first "
                                        "course, 90-713.")]}
    version = {"assignments": [["s1", "90-812", "90-812 A", True], ["s1", "94-700", "94-700 A", False]],
               "unplaced": [["s1", *rows["s1"][0]]]}
    assert "90-713 and 90-812 are one requirement, so a student takes one of them, not two" in _op_move(
        ds, version, "90-713", "90-713 A")
    saved = _op_move(ds, version, "90-819", "90-819 A")
    assert sorted(a[1] for a in saved["assignments"]) == ["90-812", "90-819", "94-700"] and saved["unplaced"] == []


def test_the_row_promises_no_hand_change_and_review_may_refuse_its_course():
    """Review, 2026-11-22, round 2. The row first said "A person can add X in Review" or "To switch, drop H and add X",
    from two facts only (X has a section the build may fill, and X is no alternative to a course held). Review reads the
    student's week, the seats and every held alternative, and refused both in the four cases below. The row now states
    what is known for certain and gives no advice; its suggested fix promises nothing either. Each case is one section
    or one lock away from question 4 or 5, built through the schedule op and tried through the move op."""
    from scheduler.webapi import UNMET_FIX

    def row(out: dict) -> tuple[str, str]:
        [(aid, course, reason)] = out["unplaced"]
        assert aid == "s1" and out["suggest_fix"] == [UNMET_FIX] and not any(w in reason for w in ADVICE), reason
        return course, reason

    # A. question 5, with 90-812 A at the time of the locked 94-700 A: the same row as question 5, and a hand add of
    #    90-812 is refused for the clash
    ds, base = _question_5()
    ds.sections["90-812 A"] = replace(ds.sections["90-812 A"], meetings=ds.sections["94-700 A"].meetings)
    out = _op_build(ds, base)
    assert row(out) == Q5_ROW
    assert _op_move(ds, out, "90-812", "90-812 A").startswith("REFUSED: 90-812 A conflicts with 94-700 A.")
    # B. question 5, with 90-812 A full to its 40-seat room: the same row again, and the add is refused for the room
    ds, base = _question_5()
    ds.sections["90-812 A"] = replace(ds.sections["90-812 A"], capacity=40, enrolled=40, room="HBH 9001", room_capacity=40)
    out = _op_build(ds, base)
    assert row(out) == Q5_ROW
    assert _op_move(ds, out, "90-812", "90-812 A").startswith("REFUSED: 90-812 A has no seat left in its room (40 / 40")
    # C. question 4 with nothing locked (the Build pages' path) and 90-713 A at the time of 94-700 A: the same row as
    #    question 4, and the switch it used to name (drop 90-819, add 90-713) is refused for the clash
    ds = _question_4()
    ds.sections["90-713 A"] = replace(ds.sections["90-713 A"], meetings=ds.sections["94-700 A"].meetings)
    out = _op_build(ds)
    assert row(out) == Q4_ROW
    assert _op_move(ds, out, "90-713", "90-713 A", also_drop="90-819").startswith("REFUSED: 90-713 A conflicts with 94-700 A.")
    # D. three cells with the same first course, the office's locks in the other course of two of them, and the third
    #    cell's other course not offered. 90-713 is an alternative to BOTH locked courses: the row names both (it named
    #    the first only), and dropping either one for it is refused because of the other
    cells = [PlacementGroup("a", ("90-713", "90-812"), ("MSISPM",)), PlacementGroup("b", ("90-713", "90-819"), ("MSISPM",)),
             PlacementGroup("c", ("90-713", "90-714"), ("MSISPM",))]
    ds = Dataset(sections={k: s for k, s in _sections().items() if s.course != "90-714"},
                 students={"s1": Student("s1", "MSISPM")},
                 programs={"MSISPM": Program("MSISPM", ["90-713", "90-812", "90-819", "90-714", "94-700"])},
                 exemptions={}, placements={}, placement_groups=cells)
    base = Schedule(assignments={("s1", "90-812"): "90-812 A", ("s1", "90-819"): "90-819 A"},
                    locked={("s1", "90-812"), ("s1", "90-819")})
    out = _op_build(ds, base)
    assert row(out) == ("90-713", "requirement not met: this student still needs 90-713 or 90-714, and the build added "
                                  "no course for it. 90-713 is an alternative to 90-812 and 90-819" + ONE_HELD
                                  + " 90-714 has no section this build may fill.")
    assert "s1 already takes 90-819 (90-819 A)" in _op_move(ds, out, "90-713", "90-713 A", also_drop="90-812")
    assert "s1 already takes 90-812 (90-812 A)" in _op_move(ds, out, "90-713", "90-713 A", also_drop="90-819")


def test_the_last_step_places_nothing_and_reads_requirements_as_mark_final_does(monkeypatch):
    """engine._list_unmet on its own. It never changes a placement, nor an earlier row of any kind (it only adds rows:
    the tests on rows whose words differ, below); a row under any course of a cell lists the cell; one row lists every
    unmet cell that holds its course; a student outside the build gets no row."""
    from scheduler import engine
    from scheduler.engine import UNMET, Settings, _list_unmet, _State
    from scheduler.models import Unplaced

    # the build's placements with the step off are the placements with it on
    ds, base = _question_5()
    ds.sections["90-812 A"] = replace(ds.sections["90-812 A"], meetings=ds.sections["94-700 A"].meetings)
    for dataset, start in ((_question_4(), None), (ds, base)):
        on = run(dataset, base=start and Schedule(dict(start.assignments), set(start.locked)))
        with monkeypatch.context() as m:
            m.setattr(engine, "_list_unmet", lambda *a, **k: None)
            off = run(dataset, base=start and Schedule(dict(start.assignments), set(start.locked)))
        assert off.assignments == on.assignments and off.locked == on.locked and off.unplaced == []
        assert [u.reason.startswith(UNMET) for u in on.unplaced] == [True]

    fourth = PlacementGroup("g4", ("90-713", "90-714"), ("MSISPM",))  # one more cell with the same first course
    q4 = _question_4(groups=(*Q4_CELLS, fourth), cores=("90-713", "90-812", "90-819", "90-711", "90-714", "94-700"))
    q4.students["out"] = Student("out", "MSISPM")  # not in the build: no row, whatever they owe

    def after(rows: list[Unplaced], held: tuple[str, ...] = ("90-819", "94-700")) -> list[tuple[str, str, bool]]:
        st = _State(q4, Settings(), Schedule(), load={k: s.enrolled for k, s in q4.sections.items()})
        for c in held:
            st.add("s1", q4.sections[f"{c} A"])
        st.schedule.unplaced = list(rows)
        before = dict(st.schedule.assignments)
        _list_unmet(st, q4, {"s1"})
        assert st.schedule.assignments == before and st.schedule.unplaced[: len(rows)] == rows
        return [(u.andrew_id, u.course, u.reason.startswith(UNMET)) for u in st.schedule.unplaced[len(rows):]]

    # g3 (90-713; 90-812) and g4 (90-713; 90-714) are both unmet. g3's row is under 90-713 (each of its courses is an
    # alternative to the 90-819 held), and that row lists g4 too: one row, not two
    assert after([]) == [("s1", "90-713", True)]
    # a row some other step left under a course of a cell lists that cell: 90-812 for g3, 90-714 for g4
    full = Unplaced("s1", "90-812", "no seat: every section of 90-812 is full — A full (40 / 40)")
    assert after([full]) == [("s1", "90-714", True)]  # g4 only, under its course that is no alternative to a course held
    assert after([full, Unplaced("s1", "90-714", "no sections offered this term")]) == []
    # a definite course with no placement and no row is listed as itself, with nothing else to say about it
    assert after([], held=("90-819",))[0] == ("s1", "94-700", True)

    def words(ds: Dataset, rows: list[Unplaced], held: tuple[str, ...]) -> list[tuple[str, str]]:
        st = _State(ds, Settings(), Schedule(), load={k: s.enrolled for k, s in ds.sections.items()})
        for c in held:
            st.add("s1", ds.sections[f"{c} A"])
        st.schedule.unplaced = list(rows)
        _list_unmet(st, ds, {"s1"})
        added = st.schedule.unplaced[len(rows):]
        assert not any(w in u.reason for u in added for w in ADVICE), added  # facts only, never a hand change
        return [(u.course, u.reason.removeprefix("requirement not met: this student still needs ")) for u in added]

    # nothing is known about why: the words stop at what is not met
    assert words(q4, [], ("90-819",))[0] == ("94-700", "94-700, and the build added no course for it.")
    taken = " 90-713 is an alternative to 90-819" + ONE_HELD
    # g4 with both courses offered: its first course is the alternative, 90-714 is not, and the build gives only the first
    assert words(q4, [full], ("90-819", "94-700")) == [(
        "90-714", "90-713 or 90-714, and the build added no course for it." + taken + " Nothing is decided for this "
                  "requirement, so the build gives only its first course, 90-713.")]
    # a course with no section this build may fill is named as that. 90-714 has none: g4's row is under 90-713, which has
    # one, and the words say that 90-713 is an alternative to the 90-819 held
    without = lambda *gone: replace(q4, sections={k: s for k, s in q4.sections.items() if s.course not in gone})  # noqa: E731
    assert words(without("90-714"), [full], ("90-819", "94-700")) == [(
        "90-713", "90-713 or 90-714, and the build added no course for it." + taken
                  + " 90-714 has no section this build may fill.")]
    # neither course of g4 has one: the row says so, under the course that is no alternative to a course held
    assert words(without("90-713", "90-714"), [full], ("90-819", "94-700")) == [(
        "90-714", "90-713 or 90-714, and the build added no course for it." + taken
                  + " 90-713 and 90-714 have no section this build may fill.")]
    assert words(without("94-700"), [], ("90-819",))[0] == (
        "94-700", "94-700, and the build added no course for it. 94-700 has no section this build may fill.")
    # the time limit left the spread's 90-819 untried, and 90-713 was held back for it (_fall_back lists nothing more for
    # g1: the 90-819 row lists it). g3 and g4 share that first course: one row, which says what was not tried
    untried = Unplaced("s1", "90-819", engine.STOPPED_REASON)
    assert words(q4, [untried], ("94-700",)) == [(
        "90-713", "90-713 or 90-812, and the build added no course for it. 90-819, an alternative to 90-713 in the "
                  "files, was not tried: the build stopped at the time limit.")]
    # a cell the student is moved off a course of names the courses they may take, never the one they are exempt from:
    # with nothing held and no row, g1's row comes first (it lists g3 and g4 too), then g2 (90-711; 90-819), exempt
    # from 90-711 under "Just the named course", which needs 90-819 and nothing else
    assert words(q4, [], ("94-700",)) == [
        ("90-713", "90-713 or 90-812 or 90-819, and the build added no course for it."),
        ("90-819", "90-819, and the build added no course for it.")]


def test_the_row_for_a_cell_another_cells_released_lock_was_counted_for_says_so():
    """Two undecided cells with the same first course, (90-812; 95-888) and (90-812; 90-714), and the office's locked
    95-888 A at the time of its locked 94-700 A. The build releases 95-888, which counts as settling the first cell, so
    90-812 is not asked for, for either cell (engine._settled_defaults). 95-888 cannot be placed again and gets its own
    row, which lists the first cell. The shared default also clashes, so the second cell's row says which lock was released. Nothing
    here is an alternative to a course the student holds, so the row says nothing about second courses."""
    secs = _sections()
    secs["95-888 A"] = replace(secs["95-888 A"], meetings=secs["94-700 A"].meetings)
    secs["90-812 A"] = replace(secs["90-812 A"], meetings=secs["94-700 A"].meetings)
    other = PlacementGroup("x", ("90-812", "90-714"), ("MSISPM",))
    ds = Dataset(sections=secs, students={"s1": Student("s1", "MSISPM")},
                 programs={"MSISPM": Program("MSISPM", ["90-812", "95-888", "90-714", "94-700"])},
                 exemptions={}, placements={}, placement_groups=[PY1, other])
    base = Schedule(assignments={("s1", "95-888"): "95-888 A", ("s1", "94-700"): "94-700 A"},
                    locked={("s1", "95-888"), ("s1", "94-700")})
    held, rows = _built(ds, base)
    assert held == {"s1": ["94-700"]}
    assert rows == {"s1": [
        ("95-888", "none of the 1 section fit around this student's other courses — A blocked by 94-700 A (locked)"),
        ("90-812", "requirement not met: this student still needs 90-812 or 90-714, and the build added no course for it. "
                   "The student's locked 95-888 row, an alternative to 90-812 in the files, clashed with another locked "
                   "row, was left to the scheduler and was not placed again.")]}


def test_a_build_stopped_before_the_spread_course_was_tried_says_what_was_not_tried():
    """Question 4 with the build's time limit reached before anything is placed (a fake clock at its deadline from the
    first reading). The spread's 90-819 is listed as not tried, and 90-713 stays held back for it; the third cell is
    listed by the last step, which names the course that was not tried. Nothing is said about a second course: the
    student holds none."""
    import itertools

    from scheduler.engine import STOPPED_REASON

    reads = itertools.count()
    sch = run(_question_4(), deadline=0, clock=lambda: next(reads), balance_reserve=0)
    assert sch.stopped_early == "place" and sch.assignments == {}
    assert [(u.course, u.reason) for u in sch.unplaced] == [
        ("90-819", STOPPED_REASON), ("94-700", STOPPED_REASON),
        ("90-713", "requirement not met: this student still needs 90-713 or 90-812, and the build added no course for it. "
                   "90-819, an alternative to 90-713 in the files, was not tried: the build stopped at the time limit.")]


def test_the_schedule_op_lists_the_unmet_cell_and_offers_no_search_for_it():
    """The schedule op on question 4: the row is in `unplaced` and counted, and its suggested fix is the fixed one
    (webapi.UNMET_FIX): the ordinary search read seats and clashes only, so here it offered "90-713 A has no
    conflict; assign it in Review", which Review refuses as a second course. The fixed fix promises nothing (round 2).
    Round 6 (review, 2026-11-22): the search itself now gives the plain fix for a course Review refuses
    (overrides.review_refuses). Building again from that result gives the same row, since the first course is held back
    again."""
    from scheduler.overrides import suggest_fix
    from scheduler.webapi import UNMET_FIX, dataset_from_json, dataset_to_json, dispatch, schedule_from_json

    body = {"op": "schedule", "dataset": dataset_to_json(_question_4()), "settings": {}, "locks": "keep"}
    out = dispatch(body)
    assert out["unplaced"] == [["s1", *Q4_ROW]] and out["suggest_fix"] == [UNMET_FIX]
    assert UNMET_FIX == {"kind": "none", "text": "Left for a person. The build adds no course for this requirement."}
    assert not any(w in UNMET_FIX["text"] for w in ADVICE)
    ds = dataset_from_json(body["dataset"])
    searched = suggest_fix(ds, schedule_from_json(out["assignments"], out["unplaced"], ds)[0], "s1", "90-713")
    # round 6: what the search offers for a course Review refuses (it offered "90-713 A has no conflict; assign it in
    # Review" before)
    assert searched == {"kind": "none", "text": "No single move frees a section", "alternates": []}
    assert "one requirement, so a student takes one of them, not two" in _op_move(_question_4(), out, "90-713", "90-713 A")
    assert out["summary"]["unplaced"] == 1 and sorted(a[1] for a in out["assignments"]) == ["90-819", "94-700"]
    again = dispatch({**body, "assignments": out["assignments"], "unplaced": out["unplaced"]})
    assert again["unplaced"] == out["unplaced"] and again["assignments"] == out["assignments"]
    # a later report of the stored rows gives the same fix, also when the browser put a released Master row's clash in
    # front of the engine's words (build-schedule-seed.ts markReleasedUnplaced)
    stored = {"op": "report", "dataset": body["dataset"], "settings": {}, "assignments": out["assignments"]}
    assert dispatch({**stored, "unplaced": out["unplaced"]})["suggest_fix"] == [UNMET_FIX]
    front = f"90-713 A from the Master sheet clashed with 94-700 A (T 2:00PM-3:20PM) and was not kept; {Q4_ROW[1]}"
    assert dispatch({**stored, "unplaced": [["s1", "90-713", front]]})["suggest_fix"] == [UNMET_FIX]


def test_rows_of_one_course_whose_words_differ_each_keep_their_whole_reason():
    """Round 4 (review, 2026-11-22). A row's words are its own student's. Round 3 cut the "requirement not met" rows of
    one course to their first sentence when their words differed, so that one Needs attention line could not show a
    student under another's words. The table now puts two such rows on one line only when their whole reasons agree
    (problems.ts groupProblems), so the cut is gone: every row keeps all of its sentences, whatever the other rows of
    its course say. The three shapes the cut was written for, each with both rows whole."""
    from scheduler import engine
    from scheduler.engine import UNMET_HEAD_END, unmet_reason

    assert not hasattr(engine, "unmet_first_sentence") and not hasattr(engine, "GROUP_KEY_CHARS"), "no cut is left"
    head = "requirement not met: this student still needs 90-713 or 90-714, and the build added no course for it."
    assert head.endswith(UNMET_HEAD_END) and unmet_reason(["90-713", "90-714"]) == head

    def built(cells: list[PlacementGroup], locks: dict[str, tuple[str, ...]],
              programs: dict[str, str] | None = None) -> dict[str, list[tuple[str, str]]]:
        cores = {"MSISPM": ["90-713", "90-714", "90-812", "90-819", "95-888", "94-700"],
                 "HCA": ["90-819", "90-714", "90-812", "94-700"]}
        ds = Dataset(sections=_sections(), students={a: Student(a, (programs or {}).get(a, "MSISPM")) for a in locks},
                     programs={name: Program(name, list(cs)) for name, cs in cores.items()},
                     exemptions={}, placements={}, placement_groups=cells)
        base = Schedule(assignments={(a, c): f"{c} A" for a, mine in locks.items() for c in mine},
                        locked={(a, c) for a, mine in locks.items() for c in mine})
        return _built(ds, base)[1]

    # 1. Two rows that differ INSIDE the first 200 characters, at character 135: (90-713; 90-812; 90-819) is met by the
    #    office's locked 90-812 for s1 and by its locked 90-819 for s2, so (90-713; 90-714) is unmet for both and
    #    90-713 is an alternative to a different held course for each. Each row says its own student's course
    early = [PlacementGroup("a", ("90-713", "90-812", "90-819"), ("MSISPM",)), PlacementGroup("b", ("90-713", "90-714"), ("MSISPM",))]
    own = lambda held: (head + f" 90-713 is an alternative to {held}" + ONE_HELD + " Nothing is decided for this "  # noqa: E731
                        "requirement, so the build gives only its first course, 90-713.")
    assert [i for i, (x, y) in enumerate(zip(own("90-812"), own("90-819"))) if x != y][0] == 135
    assert built(early, {"s1": ("90-812",)}) == {"s1": [("90-714", own("90-812"))]}
    assert built(early, {"s2": ("90-819",)}) == {"s2": [("90-714", own("90-819"))]}
    assert built(early, {"s1": ("90-812",), "s2": ("90-819",)}) == {
        "s1": [("90-714", own("90-812"))], "s2": [("90-714", own("90-819"))]}
    # three students, two of them with the same words: nothing is cut, and the two still have the same words
    assert built(early, {"s1": ("90-812",), "s2": ("90-819",), "s3": ("90-812",)}) == {
        "s1": [("90-714", own("90-812"))], "s2": [("90-714", own("90-819"))], "s3": [("90-714", own("90-812"))]}

    # 2. Rows that agree for 200 characters and differ after. s1 holds 90-819 and s2 holds 95-888, each an alternative
    #    to 90-714, and the rows differ only in that course. Both stay whole (the table keeps them on two lines: a long
    #    reason's id carries a digest of all of it, src/lib/problem-id.ts)
    late = [PlacementGroup("g", ("90-713", "90-714"), ("MSISPM",)),  # undecided, and unmet for both students
            PlacementGroup("c1", ("90-713", "90-812"), ("MSISPM",)),  # met by the locked 90-812, so 90-713 is not asked for
            PlacementGroup("c2", ("90-714", "90-819", "95-888"), ("MSISPM",))]  # met by the locked 90-819 or 95-888
    whole = lambda held: head + " 90-713 is an alternative to 90-812" + ONE_HELD + f" 90-714 is an alternative to {held}" + ONE_HELD  # noqa: E731
    assert whole("90-819")[:200] == whole("95-888")[:200] and whole("90-819") != whole("95-888")
    assert built(late, {"s1": ("90-812", "90-819"), "s2": ("90-812", "95-888")}) == {
        "s1": [("90-713", whole("90-819"))], "s2": [("90-713", whole("95-888"))]}

    # 3. Rows of one course that name different courses in the first sentence itself: two programs, each with two cells
    #    whose second course is 90-714. Each row keeps its own sentences; no row says another student's courses
    two = [PlacementGroup("a", ("90-713", "90-812"), ("MSISPM",)), PlacementGroup("b", ("90-713", "90-714"), ("MSISPM",)),
           PlacementGroup("c", ("90-819", "90-812"), ("HCA",)), PlacementGroup("d", ("90-819", "90-714"), ("HCA",))]
    other = ("requirement not met: this student still needs 90-819 or 90-714, and the build added no course for it."
             " 90-819 is an alternative to 90-812" + ONE_HELD + " Nothing is decided for this requirement, so the build "
             "gives only its first course, 90-819.")
    assert built(two, {"s2": ("90-812",)}, {"s2": "HCA"}) == {"s2": [("90-714", other)]}
    assert built(two, {"s1": ("90-812",), "s2": ("90-812",)}, {"s2": "HCA"}) == {
        "s1": [("90-714", own("90-812"))], "s2": [("90-714", other)]}


def _kept_and_new(kept_reason: str | None = None) -> tuple[dict, dict, dict]:
    """Two programs with the same three cells, s1 in P and s2 in Q. (90-713; 90-714) is unmet for both: 90-713 is an
    alternative to the 90-812 each holds, and 90-714 to s1's 90-819 or s2's 95-888. Built for Q alone, then for P alone
    from that answer, so s2's row is KEPT from the earlier build while s1's is new. `kept_reason` replaces s2's row
    before the second build (what a page stored for it). Returns (the dataset, the first answer, the second)."""
    from scheduler.webapi import dataset_to_json, dispatch

    cells = [PlacementGroup("g", ("90-713", "90-714"), ()), PlacementGroup("c1", ("90-713", "90-812"), ()),
             PlacementGroup("c2", ("90-714", "90-819", "95-888"), ())]
    cores = ["90-713", "90-714", "90-812", "90-819", "95-888", "94-700"]
    ds = dataset_to_json(Dataset(sections=_sections(), students={"s1": Student("s1", "P"), "s2": Student("s2", "Q")},
                                 programs={"P": Program("P", list(cores)), "Q": Program("Q", list(cores))},
                                 exemptions={}, placements={}, placement_groups=cells))
    rows = [["s1", "90-812", "90-812 A", True], ["s1", "90-819", "90-819 A", True],
            ["s2", "90-812", "90-812 A", True], ["s2", "95-888", "95-888 A", True]]
    build = lambda programs, assignments, unplaced: dispatch({  # noqa: E731
        "op": "schedule", "dataset": ds, "settings": {"place_tba": True}, "locks": "keep", "programs": programs,
        "assignments": assignments, "unplaced": unplaced})
    one = build(["Q"], rows, [])
    unplaced = [[a, c, kept_reason if a == "s2" and kept_reason else r] for a, c, r in one["unplaced"]]
    return ds, one, build(["P"], one["assignments"], unplaced)


def test_a_row_kept_from_an_earlier_build_is_never_changed():
    """Round 4 (review, 2026-11-22). A build for one program keeps the placements and the rows of every other student
    as they are. Round 3 cut a kept "requirement not met" row to its first sentence when a new row of its course had
    other words. Nothing reads the kept rows any more: s2's row comes back byte for byte, whatever the page stored for
    it and whatever s1's new row says, and s1's new row is whole too."""
    from scheduler.engine import UNMET, Settings, _list_unmet, _State
    from scheduler.models import Unplaced

    head = "requirement not met: this student still needs 90-713 or 90-714, and the build added no course for it."
    whole = lambda held: head + " 90-713 is an alternative to 90-812" + ONE_HELD + f" 90-714 is an alternative to {held}" + ONE_HELD  # noqa: E731
    _ds, one, two = _kept_and_new()
    # the build for Q wrote s2's row: it is the only row of the course, and s1 is not in that build
    assert one["unplaced"] == [["s2", "90-713", whole("95-888")]]
    assert sorted(a[1] for a in one["assignments"] if a[0] == "s1") == ["90-812", "90-819"]  # kept, nothing added
    # the build for P adds s1's row, whose words differ (90-819, not 95-888): s2's kept row is as it was
    assert two["unplaced"] == [["s2", "90-713", whole("95-888")], ["s1", "90-713", whole("90-819")]]
    assert two["assignments"] != one["assignments"] and [a for a in two["assignments"] if a[0] == "s2"] == [
        a for a in one["assignments"] if a[0] == "s2"], "s2 is outside the build: nothing of theirs changed"

    # a kept row as a Build page stored it, the clash of a released Master row in front of the engine's words (and,
    # from the page as it was before round 3, a line of sections after them); one with the same words as the new row;
    # one cut to its first sentence by a build of round 3; and a row of the same course that is no "requirement not
    # met" row. Each comes back exactly as it was sent
    front = "90-713 A from the Master sheet clashed with 94-700 A (both meet T 8:00 AM–9:20 AM) and was not kept; "
    for stored in (front + whole("95-888"), front + whole("95-888") + ". Sections of 90-713 that fit this student's week: B.",
                   front + whole("90-819"), head, front + head, "no seat: every section of 90-713 is full"):
        _ds, _one, two = _kept_and_new(stored)
        assert two["unplaced"] == [["s2", "90-713", stored], ["s1", "90-713", whole("90-819")]], stored

    # the step on its own: the kept row is the same object, with the same words
    cells = [PlacementGroup("g", ("90-713", "90-714"), ()), PlacementGroup("c1", ("90-713", "90-812"), ()),
             PlacementGroup("c2", ("90-714", "90-819", "95-888"), ())]
    cores = ["90-713", "90-714", "90-812", "90-819", "95-888", "94-700"]
    ds = Dataset(sections=_sections(), students={"s1": Student("s1", "P"), "s2": Student("s2", "Q")},
                 programs={"P": Program("P", list(cores)), "Q": Program("Q", list(cores))},
                 exemptions={}, placements={}, placement_groups=cells)
    kept = Unplaced("s2", "90-713", whole("95-888"))
    st = _State(ds, Settings(), Schedule(), load={k: s.enrolled for k, s in ds.sections.items()})
    for course in ("90-812", "90-819", "94-700"):
        st.add("s1", ds.sections[f"{course} A"])
    st.schedule.unplaced = [kept]
    _list_unmet(st, ds, {"s1"})
    assert st.schedule.unplaced[0] is kept and kept.reason == whole("95-888")
    assert [(u.andrew_id, u.course, u.reason) for u in st.schedule.unplaced] == [
        ("s2", "90-713", whole("95-888")), ("s1", "90-713", whole("90-819"))]
    assert all(u.reason.startswith(UNMET) for u in st.schedule.unplaced)


def test_a_held_alternative_that_only_a_crossed_master_mark_makes_one_is_named():
    """Round 3 (review, 2026-11-22; the reviewer's first surviving mutant). The courses a row names as alternatives to a
    course the student holds are read from Dataset.sets_for, the definition the save gate uses: the program's own cells,
    plus a set its curriculum lists ONE course of when the student's Master mark crosses inside it. Reading the
    program's own cells alone (groups_for) passed every test before. Here P lists 90-777 only, of another program's set
    (90-711; 90-777), and the student's Master cell under 90-777 names 90-711; P's own cell is (90-711; 90-812; 90-819).
    The office locked the student into 90-812 and into 90-777. 90-711 is owed (the replacement) and is an alternative
    to BOTH: to 90-812 in P's own cell, and to 90-777 through the crossed mark. The row names both, and Review refuses
    each switch because of the other one."""
    from scheduler.engine import _taken_alternatives

    stats = PlacementGroup("stats", ("90-711", "90-777"), ("Q",))  # another program's set
    own = PlacementGroup("own", ("90-711", "90-812", "90-819"), ("P",))
    ds = Dataset(sections=_sections(), students={"s1": Student("s1", "P")},
                 programs={"P": Program("P", ["90-777", "90-812", "90-819", "94-700"])}, exemptions={},
                 placements={"s1": {f"{COURSE_MARK}90-777": "90-711"}}, placement_groups=[stats, own])
    assert ds.groups_for("P") == [own] and ds.sets_for("s1") == [own, stats]  # the crossed set is no cell of P's
    # 90-711 is owed as itself (it replaces the core 90-777); P's own cell is met by the locked 90-812
    assert ds.requirements("s1") == (["94-700", "90-711"], [own])
    owed = "requirement not met: this student still needs 90-711, and the build added no course for it. "
    base = Schedule(assignments={("s1", "90-812"): "90-812 A", ("s1", "90-777"): "90-777 A"},
                    locked={("s1", "90-812"), ("s1", "90-777")})
    out = _op_build(ds, base)
    assert sorted(a[1] for a in out["assignments"]) == ["90-777", "90-812", "94-700"]
    assert out["unplaced"] == [["s1", "90-711", owed + "90-711 is an alternative to 90-812 and 90-777" + ONE_HELD]]
    mine = {a[1]: ds.sections[a[2]] for a in out["assignments"]}
    assert _taken_alternatives(ds, "s1", "90-711", mine) == ["90-812", "90-777"]  # the sets' order, each once
    # Review agrees with every word: a plain add is refused for 90-812, and each switch for the course it leaves held
    assert "s1 already takes 90-812 (90-812 A)" in _op_move(ds, out, "90-711", "90-711 A")
    assert "s1 already takes 90-777 (90-777 A). 90-711 and 90-777 are one requirement" in _op_move(
        ds, out, "90-711", "90-711 A", also_drop="90-812")
    assert "s1 already takes 90-812 (90-812 A). 90-711, 90-812 and 90-819 are one requirement" in _op_move(
        ds, out, "90-711", "90-711 A", also_drop="90-777")
    # with 90-812 locked alone the student holds no 90-777, and the row names 90-812 only
    alone = _op_build(ds, Schedule(assignments={("s1", "90-812"): "90-812 A"}, locked={("s1", "90-812")}))
    assert sorted(a[1] for a in alone["assignments"]) == ["90-812", "94-700"]
    assert alone["unplaced"] == [["s1", "90-711", owed + "90-711 is an alternative to 90-812" + ONE_HELD]]


# Round 4 (review, 2026-11-22): the row a saved hand change writes for a requirement it left with no course and no row
# (overrides.reconcile_requirements, engine.unmet_saved_reason), in question 4 after the switch its refusal names
Q4_SWITCHED = ("90-819", "requirement not met: this student still needs 90-819, and had no course for it when a change "
                         "was saved. 90-819 is an alternative to 90-713" + ONE_HELD)


def _mark_final_misses(ds: Dataset, version: dict, aid: str = "s1") -> list[tuple[str, ...]]:
    """The student's requirements neither placed nor listed, read as Mark final reads them (Dataset.requirements, the
    twin of final-check.ts requirementsOf): a course or a row under any course of a requirement meets it."""
    have = {r[1] for r in [*version["assignments"], *version["unplaced"]] if r[0] == aid}
    definite, cells = ds.requirements(aid)
    return [m for m in [(c,) for c in definite] + [tuple(g.courses) for g in cells] if not set(m) & have]


def test_a_hand_switch_that_leaves_another_cell_with_no_course_lists_that_cell():
    """Round 4 (review, 2026-11-22; QUESTIONS.md, question 4). It was a known limit: Review refuses each course of the
    third cell as a second course of the first, and the switch its refusal names (drop 90-819, add 90-713 in one
    change) is saved; but 90-819 was the second cell's course too, the move op listed nothing for the course it drops
    in a switch, and Mark final refused the version. Now the saved change reads the student as Mark final does
    (overrides.reconcile_requirements): the second cell gets a "requirement not met" row. It states facts true when
    the change was saved (90-819 is an alternative to the 90-713 the student now takes) and offers no search: the
    search could only offer 90-819, which Review refuses. Nothing is placed. Building again from the version still
    gives question 4's own result back."""
    from scheduler.webapi import UNMET_SAVED_FIX

    ds = _question_4()
    out = _op_build(ds)
    assert [tuple(u[1:]) for u in out["unplaced"]] == [Q4_ROW]
    for course in ("90-713", "90-812"):
        assert "90-713, 90-812 and 90-819 are one requirement, so a student takes one of them, not two" in _op_move(
            ds, out, course, f"{course} A")
    switched = _op_move(ds, out, "90-713", "90-713 A", also_drop="90-819")
    assert sorted(a[1] for a in switched["assignments"]) == ["90-713", "94-700"], "nothing placed for the second cell"
    assert [tuple(u[1:]) for u in switched["unplaced"]] == [Q4_SWITCHED]
    assert switched["suggest_fix"] == [UNMET_SAVED_FIX] and not any(w in Q4_SWITCHED[1] for w in ADVICE)
    assert _mark_final_misses(ds, switched) == [], "Mark final finds nothing missing"
    assert _mark_final_misses(ds, {**switched, "unplaced": []}) == [("90-711", "90-819")], "without the row: the cell"
    # what the row says is what Review does: 90-819 back is a second course of the first cell
    assert "s1 already takes 90-713 (90-713 A)" in _op_move(ds, switched, "90-819", "90-819 A")
    # the switch back: the row's cell is met by 90-819 again, so the saved row goes, and the third cell, which 90-713
    # met, is listed again (90-713 and 90-812 are each a second course of the first cell with 90-819)
    back = _op_move(ds, switched, "90-819", "90-819 A", also_drop="90-713")
    assert sorted(a[1] for a in back["assignments"]) == ["90-819", "94-700"]
    assert [tuple(u[1:]) for u in back["unplaced"]] == [
        ("90-713", "requirement not met: this student still needs 90-713 or 90-812, and had no course for it when a "
                   "change was saved. 90-713 and 90-812 are alternatives to 90-819" + EACH_HELD)]
    assert _mark_final_misses(ds, back) == []
    again = _op_build(ds, rows=switched["assignments"])
    assert sorted(a[1] for a in again["assignments"]) == ["90-819", "94-700"]
    assert [tuple(u[1:]) for u in again["unplaced"]] == [Q4_ROW]


def test_a_row_goes_once_a_hand_change_meets_its_cell_with_another_course():
    """Round 4 (review, 2026-11-22). It was a known limit, so for every row before the last step existed: a hand move
    took a row out only when the row's own course was placed (overrides.apply_move). Question 5's row is under 90-812,
    the first course of (90-812; 95-888). A person meets that cell with 95-888 instead: they free the Monday slot and
    switch 90-819 for 95-888, which meets both cells. The row stayed as the build wrote it, and adding its course was
    refused as a second course, so it could not be cleared by hand until the next build. Now the saved change takes
    out every row of the student whose requirements they hold a course of; the row of the course they dropped by hand
    (94-700, still owed) stays. Round 5: that row is the reconcile's own "requirement not met" row (the drop's "dropped
    by a manual change" row offered a search for its fix)."""
    ds, base = _question_5()
    first = ds.sections["90-812 A"]
    ds.sections["90-812 A"] = replace(first, meetings=ds.sections["94-700 A"].meetings)
    out = _op_build(ds, base)
    assert [tuple(u[1:]) for u in out["unplaced"]] == [Q5_ROW]
    freed = _op_move(ds, out, "94-700", None)  # the class 95-888 A meets with
    owed = ("94-700", "requirement not met: this student still needs 94-700, and had no course for it when a change was "
                      "saved.")
    assert [tuple(u[1:]) for u in freed["unplaced"]] == [Q5_ROW, owed]
    met = _op_move(ds, freed, "95-888", "95-888 A", also_drop="90-819")
    assert sorted(a[1] for a in met["assignments"]) == ["95-888"]
    assert [tuple(u[1:]) for u in met["unplaced"]] == [owed]
    _definite, cells = ds.requirements("s1")
    assert all("95-888" in g.courses for g in cells), "both cells are met by 95-888"
    assert _mark_final_misses(ds, met) == []
    ds.sections["90-812 A"] = first
    rebuilt = _op_build(ds, rows=met["assignments"])
    assert sorted(a[1] for a in rebuilt["assignments"]) == ["90-812", "90-819", "94-700"] and rebuilt["unplaced"] == []


def test_a_saved_change_reads_the_student_as_mark_final_does_and_leaves_everyone_else_alone():
    """Round 4 (review, 2026-11-22): overrides.reconcile_requirements on its own, and the move op's other rows.

    A. A switch away from a pick (xa: the stats pick 90-711, switched to 90-707) meets the cell with 90-707: no row.
       validate_schedule, the export pre-flight and Mark final agree now: before, validate_schedule called the pick
       missing ("missing required course 90-711"), so the Exports page held Mark final back, and the next hand change
       to ANY student listed the pick again ("not assigned in imported schedule"), the move op reading every student.
    B. Another student's rows go back as they came, byte for byte, also a row of theirs that lists nothing missing.
    C. The step itself: a row whose requirements are all met goes, whatever wrote it ("already has an alternative",
       a row the time limit left), a row under a course no requirement holds stays, and a requirement with no course
       and no row gets a row under its first course that is no alternative to a course held."""
    from scheduler.engine import STOPPED_REASON, unmet_saved_reason
    from scheduler.overrides import reconcile_requirements, row_for_met_requirement, validate_schedule
    from scheduler.webapi import UNMET_SAVED_FIX, dataset_from_json, dispatch, schedule_from_json

    mk = lambda c, s, d: {"course": c, "section": s, "title": c, "units": 6, "mini": "F",  # noqa: E731
                          "meetings": [{"days": d, "start": 540, "end": 620}], "capacity": 0, "enrolled": 0}
    wire = {"v": 1, "sections": [mk("90-707", "A", "M"), mk("90-707", "B", "W"), mk("90-711", "A", "T"),
                                 mk("90-777", "A1", "R"), mk("10-001", "A", "F"), mk("10-001", "B", "F")],
            "students": [{"andrew_id": "xa", "program": "P"}, {"andrew_id": "xb", "program": "P"}],
            "programs": [{"name": "P", "core_courses": ["90-707", "90-711", "90-777", "10-001"], "core_unit_target": 12,
                          "elective_units": 0, "advisor_emails": "", "director_emails": ""}],
            "exemptions": {}, "placements": {"xa": {"stats": "90-711"}},
            "placement_groups": [{"id": "stats", "courses": ["90-707", "90-711", "90-777"], "programs": []}]}
    rows = [["xa", "90-711", "90-711 A", False], ["xa", "10-001", "10-001 A", False],
            ["xb", "90-707", "90-707 A", False], ["xb", "10-001", "10-001 A", False]]
    xb_row = ["xb", "95-999", "an elective row nobody owes"]
    move = lambda version, **c: dispatch({"op": "apply_move", "dataset": wire, "settings": {}, "programs": [],  # noqa: E731
                                          "assignments": version["assignments"], "unplaced": version["unplaced"], **c})
    switched = move({"assignments": rows, "unplaced": [xb_row]}, andrew_id="xa", course="90-707", to="90-707 A",
                    also_drop="90-711")
    assert [a[:3] for a in switched["assignments"] if a[0] == "xa"] == [["xa", "10-001", "10-001 A"], ["xa", "90-707", "90-707 A"]]
    assert switched["unplaced"] == [xb_row]
    ds = dataset_from_json(wire)
    sch, _ = schedule_from_json(switched["assignments"], switched["unplaced"], ds)
    assert validate_schedule(ds, sch) == []
    run_meta = {"term": "T", "number": 1, "label": "x", "status": "draft", "practice": False, "data_mode": "synthetic"}
    exported = dispatch({"op": "export", "dataset": wire, "assignments": switched["assignments"],
                         "unplaced": switched["unplaced"], "settings": {}, "run": run_meta})
    assert [c["status"] for c in exported["preflight"]["checks"] if c["id"] == "integrity"] == ["ok"]
    # B. a change to xb lists nothing for xa, and xa's rows (none) and xb's elective row are as they were
    later = move(switched, andrew_id="xb", course="10-001", to="10-001 B")
    assert later["unplaced"] == [xb_row] and [a for a in later["assignments"] if a[0] == "xa"] == [
        a for a in switched["assignments"] if a[0] == "xa"]
    # a pick dropped by hand is listed under the pick. Round 5: by the reconcile's "requirement not met" row, whose fix
    # is no search (the drop's "not assigned in imported schedule" row offered one, which can name a course Review
    # refuses)
    dropped = move(switched, andrew_id="xa", course="90-707", to=None)
    assert dropped["unplaced"] == [xb_row, ["xa", "90-711", "requirement not met: this student still needs 90-711, and had "
                                                            "no course for it when a change was saved."]]
    assert dropped["suggest_fix"][1] == UNMET_SAVED_FIX
    # C. the step on its own, on a version the build might have left
    sch, _ = schedule_from_json(rows[:1], [["xa", "90-707", "already has an alternative: 90-711, an alternative to 90-707 in "
                                            "the files, is already placed (locked)"], ["xa", "90-777", STOPPED_REASON],
                                           ["xa", "95-999", "an elective row nobody owes"], xb_row], ds)
    assert [row_for_met_requirement(ds, sch, "xa", c) for c in ("90-707", "90-777", "95-999", "10-001")] == [
        True, True, False, False]
    reconcile_requirements(ds, sch, "xa")
    assert [[u.andrew_id, u.course, u.reason] for u in sch.unplaced] == [
        ["xa", "95-999", "an elective row nobody owes"], xb_row,
        ["xa", "10-001", "requirement not met: this student still needs 10-001, and had no course for it when a change "
                         "was saved."]]
    assert unmet_saved_reason(["10-001"]) == sch.unplaced[-1].reason
    # the twin's words (src/lib/reconcile-parity.test.mjs pins the same strings for advisor-scope.ts unmetSavedReason)
    assert unmet_saved_reason(["90-713", "90-812", "90-777"], [(["90-713", "90-812"], ["90-819"]), (["90-777"], ["90-711", "90-707"])]) == (
        "requirement not met: this student still needs 90-713 or 90-812 or 90-777, and had no course for it when a change "
        "was saved. 90-713 and 90-812 are alternatives to 90-819" + EACH_HELD + " 90-777 is an alternative to 90-711 and "
        "90-707" + ONE_HELD)
    reconcile_requirements(ds, sch, "nobody")  # a student not in the dataset: nothing changes
    assert len(sch.unplaced) == 3


# ---- round 5 (review, 2026-11-22): a changed student's rows are true of what they name, and offer nothing Review refuses

Q4_PLUS = (*Q4_CELLS, PlacementGroup("g4", ("90-713", "90-714"), ("MSISPM",)))  # a fourth cell, the held-back course first
SAVED = "requirement not met: this student still needs {}, and had no course for it when a change was saved."


def test_after_a_change_every_requirement_not_met_row_is_true_of_the_requirement_it_names():
    """Round 5 (review, 2026-11-22). Question 4's cells and a fourth, (90-713; 90-714), that shares the first course the
    build held back. The build's row under 90-713 names the third cell ("still needs 90-713 or 90-812 ... alternatives
    to 90-819") and lists the fourth by its course. The switch from 90-819 to 90-812 meets the third cell, and the row
    stayed word for word: false (the student holds 90-812 now, not 90-819), and the fourth cell named nowhere. The
    reconcile took a row out only when every requirement holding its course was met. Now a "requirement not met" row
    goes when it is not true of the requirement it names, and every requirement with no course gets a row naming it."""
    from scheduler.webapi import UNMET_SAVED_FIX

    ds = _question_4(groups=Q4_PLUS, cores=("90-713", "90-812", "90-819", "90-711", "90-714", "94-700"))
    out = _op_build(ds)
    assert [tuple(u[1:]) for u in out["unplaced"]] == [Q4_ROW]
    switched = _op_move(ds, out, "90-812", "90-812 A", also_drop="90-819")
    assert sorted(a[1] for a in switched["assignments"]) == ["90-812", "94-700"], "nothing placed"
    assert [tuple(u[1:]) for u in switched["unplaced"]] == [
        ("90-819", SAVED.format("90-819") + " 90-819 is an alternative to 90-812" + ONE_HELD),
        ("90-714", SAVED.format("90-713 or 90-714") + " 90-713 is an alternative to 90-812" + ONE_HELD)]
    assert switched["suggest_fix"] == [UNMET_SAVED_FIX, UNMET_SAVED_FIX]
    assert _mark_final_misses(ds, switched) == []
    # what the rows say is what Review does: 90-713 and 90-819 are second courses, 90-714 is taken and meets its cell
    for course in ("90-713", "90-819"):
        assert "s1 already takes 90-812 (90-812 A)" in _op_move(ds, switched, course, f"{course} A")
    added = _op_move(ds, switched, "90-714", "90-714 A")
    assert [tuple(u[1:]) for u in added["unplaced"]] == [tuple(switched["unplaced"][0][1:])]
    # a drop: both rows said the student takes 90-812, so both go, and every cell with no course gets a row naming it,
    # each under a course of its own (the cells with fewer courses first: 90-819, then 90-713, then 90-714), listed in
    # the cells' order
    dropped = _op_move(ds, switched, "90-812", None)
    assert [tuple(u[1:]) for u in dropped["unplaced"]] == [
        ("90-812", SAVED.format("90-713 or 90-812 or 90-819")), ("90-819", SAVED.format("90-819")),
        ("90-713", SAVED.format("90-713 or 90-812")), ("90-714", SAVED.format("90-713 or 90-714"))]
    assert dropped["suggest_fix"] == [UNMET_SAVED_FIX] * 4 and _mark_final_misses(ds, dropped) == []


def test_a_hand_change_that_is_no_switch_writes_no_row_review_refuses():
    """Round 5 (review, 2026-11-22). Two cells share 90-777: (90-707; 90-777) and (90-777; 90-710), and the office placed
    the student in 90-707 and 90-710 (locked). Dropping 90-710 leaves the second cell with no course. The drop wrote a
    row under 90-777 ("not assigned in imported schedule (either of 90-777 / 90-710)") with the search's fix "90-777 A
    has no conflict; assign it in Review", and Review refused it: 90-777 would be a second course of the first cell. The
    row is now the reconcile's: under 90-710, the course of the cell that is no second course, stating facts, with no
    search for its fix. Review takes 90-710 back."""
    from scheduler.webapi import UNMET_SAVED_FIX

    cells = [PlacementGroup("c1", ("90-707", "90-777"), ("MSPPM",)), PlacementGroup("c2", ("90-777", "90-710"), ("MSPPM",))]
    ds = Dataset(sections=_sections(), students={"s1": Student("s1", "MSPPM")},
                 programs={"MSPPM": Program("MSPPM", ["90-707", "90-777", "90-710", "94-700"])}, exemptions={},
                 placements={}, placement_groups=cells)
    built = _op_build(ds, Schedule(assignments={("s1", "90-707"): "90-707 A", ("s1", "90-710"): "90-710 A"},
                                   locked={("s1", "90-707"), ("s1", "90-710")}))
    assert sorted(a[1] for a in built["assignments"]) == ["90-707", "90-710", "94-700"] and built["unplaced"] == []
    dropped = _op_move(ds, built, "90-710", None)
    assert [tuple(u[1:]) for u in dropped["unplaced"]] == [
        ("90-710", SAVED.format("90-777 or 90-710") + " 90-777 is an alternative to 90-707" + ONE_HELD)]
    assert dropped["suggest_fix"] == [UNMET_SAVED_FIX]
    assert "s1 already takes 90-707 (90-707 A)" in _op_move(ds, dropped, "90-777", "90-777 A")
    back = _op_move(ds, dropped, "90-710", "90-710 A")
    assert back["unplaced"] == [] and _mark_final_misses(ds, back) == []
    # a move and an add list nothing they did not leave with no course; a swap for a course of no requirement lists
    # what it dropped, the same way
    moved = _op_move(ds, built, "94-700", "94-700 A")
    assert moved["unplaced"] == []
    swapped = _op_move(ds, built, "95-703", "95-703 A", also_drop="90-707")
    assert [tuple(u[1:]) for u in swapped["unplaced"]] == [("90-707", SAVED.format("90-707 or 90-777") + " 90-777 is an "
                                                                       "alternative to 90-710" + ONE_HELD)]


def test_the_reconcile_keeps_a_true_row_whatever_wrote_it_and_takes_out_one_review_would_refuse():
    """Round 5 (review, 2026-11-22): overrides.reconcile_takes_out row by row, then reconcile_requirements on the same
    rows (TS twin: src/lib/reconcile-parity.test.mjs pins the same cases). The student holds 90-707, which meets
    (90-707; 90-777); (90-777; 90-710) and 94-700 have no course. Round 8 (review, 2026-11-23): they hold 95-703 A,
    locked, too: the Build page's row names it as the locked row its released 90-710 A clashed with, and a change now
    reads that name as it reads a blocker, so the row is true only while they hold it ("the clash partner gone")."""
    from scheduler.engine import STOPPED_REASON
    from scheduler.models import Unplaced
    from scheduler.overrides import reconcile_requirements, reconcile_takes_out

    cells = [PlacementGroup("c1", ("90-707", "90-777"), ("MSPPM",)), PlacementGroup("c2", ("90-777", "90-710"), ("MSPPM",))]
    ds = Dataset(sections=_sections(), students={"s1": Student("s1", "MSPPM"), "s2": Student("s2", "MSPPM")},
                 programs={"MSPPM": Program("MSPPM", ["90-707", "90-777", "90-710", "94-700"])}, exemptions={},
                 placements={}, placement_groups=cells)
    head = ("requirement not met: this student still needs 90-777 or 90-710, and the build added no course for it. 90-777 "
            "is an alternative to 90-707")
    released = (" The student's locked 90-710 row met this requirement, but it clashed with another locked row, was left "
                "to the scheduler and was not placed again.")
    seed = "90-710 A from the Master sheet clashed with 95-703 A (Mon 9:00) and was not kept; "
    true_build = seed + head + ONE_HELD + released  # a Build page's clash in front, the build's own facts after
    rows = {"search under a second course": ("90-777", "no seat: every section of 90-777 is full — A full (40 / 40)"),
            "the time limit": ("94-700", STOPPED_REASON),
            "an elective": ("95-999", "an elective row nobody owes"),
            "true, with more after": ("90-710", true_build),
            "held course no longer held": ("90-710", head.replace("90-707", "90-711") + ONE_HELD),
            "one alternative too many": ("90-710", head + ONE_HELD + " 90-710 is an alternative to 90-707" + ONE_HELD),
            "a met requirement": ("90-707", SAVED.format("90-707 or 90-777")),
            "not the courses of one": ("90-710", SAVED.format("90-710")),
            "an older wording": ("90-710", "requirement not met: a person can add 90-710 in Review")}
    sch = Schedule(assignments={("s1", "90-707"): "90-707 A", ("s1", "95-703"): "95-703 A"}, locked={("s1", "95-703")})
    out = {why: reconcile_takes_out(ds, sch, "s1", course, reason) for why, (course, reason) in rows.items()}
    assert out == {"search under a second course": True, "the time limit": False, "an elective": False,
                   "true, with more after": False, "held course no longer held": True, "one alternative too many": True,
                   "a met requirement": True, "not the courses of one": True, "an older wording": True}
    # round 8 (J7): the same row once the locked row it says the released one clashed with is not theirs: it goes
    gone = true_build.replace("clashed with 95-703 A", "clashed with 94-700 A")
    assert reconcile_takes_out(ds, sch, "s1", "90-710", gone)
    assert not reconcile_takes_out(ds, sch, "nobody", "90-710", rows["an older wording"][1])
    # the reconcile on them: what stays is as it was, and the second cell has its row already (the true one)
    other = Unplaced("s2", "90-710", rows["held course no longer held"][1])  # another student's row: never read
    sch.unplaced = [Unplaced("s1", *rows[k]) for k in rows] + [other]
    reconcile_requirements(ds, sch, "s1")
    assert [(u.andrew_id, u.course, u.reason) for u in sch.unplaced] == [
        ("s1", "94-700", STOPPED_REASON), ("s1", "95-999", "an elective row nobody owes"), ("s1", "90-710", true_build),
        ("s2", "90-710", other.reason)]
    # without the true row the second cell gets the reconcile's own, under 90-710 (90-777 is a second course)
    sch.unplaced = [u for u in sch.unplaced if u.reason != true_build]
    reconcile_requirements(ds, sch, "s1")
    assert [(u.course, u.reason) for u in sch.unplaced if u.andrew_id == "s1"][-1] == (
        "90-710", SAVED.format("90-777 or 90-710") + " 90-777 is an alternative to 90-707" + ONE_HELD)


def _held_term() -> Dataset:
    """Round 6: the review's case (synthetic). s1 is locked in 90-703 A, which meets (90-703; 90-701); the other cell,
    (90-701; 90-702), is undecided, so its first course, 90-701, would be a second course of the first cell."""
    def sec(course, letter, day):
        return Section(course, letter, course, 12, "F", [Meeting(day, 480, 560)], 40)

    sections = [sec("90-701", "A", "M"), sec("90-702", "A", "T"), sec("90-703", "A", "W"), sec("90-703", "B", "F"),
                sec("94-700", "A", "R"), sec("94-700", "B", "F")]
    return Dataset(sections={x.key: x for x in sections}, students={"s1": Student("s1", "P")},
                   programs={"P": Program("P", ["90-701", "90-702", "90-703", "94-700"])}, exemptions={}, placements={},
                   placement_groups=[PlacementGroup("c1", ("90-701", "90-702"), ("P",)),
                                     PlacementGroup("c2", ("90-703", "90-701"), ("P",))])


HELD_ROW = ("90-701", "already has an alternative: 90-703 A, an alternative to 90-701 in the files, is already placed "
                      "(locked), so 90-701 was not added: a student takes one of them. To switch, drop 90-703 A and add "
                      "90-701 in Review.")


# Round 7: the build's own row for (90-701; 90-702), the requirement the held row under 90-701 is not about
HELD_TERM_UNMET = ("90-702", "requirement not met: this student still needs 90-701 or 90-702, and the build added no "
                             "course for it. 90-701 is an alternative to 90-703" + ONE_HELD + " Nothing is decided for "
                             "this requirement, so the build gives only its first course, 90-701.")


def test_a_held_alternative_row_goes_once_a_change_makes_it_false_and_stays_while_it_is_true():
    """Round 6 (review, 2026-11-22). The build's row under 90-701 says 90-703 A is placed and locked. It was kept word
    for word after a change dropped 90-703 or moved it to another section, so it was false, and as a row under a course
    of (90-703; 90-701), the cell the drop left with no course, it kept that cell from a row of its own (Mark final read
    it as listed). Now a row that says the student holds a section or course goes once that is not true, and the
    reconcile names what it left; its fix offers nothing Review refuses (90-701 would be a second course of one
    requirement: the plain fix).

    Round 7 (review, 2026-11-22): the held row is about (90-703; 90-701), which 90-703 meets. The build gives (90-701;
    90-702), the undecided cell it was asked for, its own row under 90-702 (engine._list_unmet), and Review takes the
    switch here. After an unrelated change, both explanations remain accurate and stay visible."""
    from scheduler.overrides import NO_MOVE_FIX
    from scheduler.webapi import UNMET_FIX, UNMET_SAVED_FIX

    ds = _held_term()
    built = _op_build(ds, Schedule(assignments={("s1", "90-703"): "90-703 A"}, locked={("s1", "90-703")}))
    assert built["unplaced"] == [["s1", *HELD_ROW], ["s1", *HELD_TERM_UNMET]]
    assert built["suggest_fix"] == [NO_MOVE_FIX, UNMET_FIX] and _mark_final_misses(ds, built) == []
    # The change leaves both explanations true.
    kept = _op_move(ds, built, "94-700", "94-700 B")
    assert kept["unplaced"] == [["s1", *HELD_ROW], ["s1", *HELD_TERM_UNMET]]
    assert kept["suggest_fix"] == [NO_MOVE_FIX, UNMET_FIX]
    assert _mark_final_misses(ds, kept) == []
    # the drop: both rows go (the build's row says the student takes 90-703), and each cell the student has no course
    # for now gets the reconcile's row
    dropped = _op_move(ds, built, "90-703", None)
    assert [tuple(u[1:]) for u in dropped["unplaced"]] == [("90-701", SAVED.format("90-701 or 90-702")),
                                                           ("90-703", SAVED.format("90-703 or 90-701"))]
    assert dropped["suggest_fix"] == [UNMET_SAVED_FIX] * 2 and _mark_final_misses(ds, dropped) == []
    # a move of 90-703 to B: the held row named A, so it goes; the build's row is still true of the cell it names
    moved = _op_move(ds, built, "90-703", "90-703 B", lock=True)
    assert moved["unplaced"] == [["s1", *HELD_TERM_UNMET]]
    assert moved["suggest_fix"] == [UNMET_FIX] and _mark_final_misses(ds, moved) == []


def test_held_claim_reads_each_engine_row_that_says_the_student_holds_a_section_or_course():
    """Round 6 (review, 2026-11-22): overrides.held_claim on the engine's three such rows (held_alternative_reason, the
    fire limit's, released_alternative_reason), with a Build page's clash in front, true and false, and the
    reconcile on each (TS twin: src/lib/reconcile-parity.test.mjs pins the same strings for advisor-scope.ts
    heldClaim). True only while the student holds that section locked, or a section of that course."""
    from scheduler.engine import held_alternative_reason, released_alternative_reason
    from scheduler.models import Unplaced
    from scheduler.overrides import held_claim, reconcile_requirements, reconcile_takes_out

    fire = ("already has an alternative: 90-703 A, an alternative to 90-701 in the files, is already placed (locked); add "
            "90-701 by hand only if this student should take both")
    given = released_alternative_reason("90-703", "90-701")
    front = "90-701 A from the Master sheet clashed with 94-700 A (M 8:00AM-9:20AM) and was not kept; "
    assert held_alternative_reason("90-703 A", "90-701") == HELD_ROW[1]
    week, locked = {"90-703": "90-703 A", "94-700": "94-700 A"}, {"90-703"}
    for reason in (HELD_ROW[1], fire, front + HELD_ROW[1] + ". 90-701: A has a seat"):
        assert held_claim(week, locked, "90-701", reason) is True
        assert held_claim(week, set(), "90-701", reason) is False  # not locked
        assert held_claim({**week, "90-703": "90-703 B"}, locked, "90-701", reason) is False  # another section
        assert held_claim({"94-700": "94-700 A"}, set(), "90-701", reason) is False  # dropped
        assert held_claim(week, locked, "90-702", reason) is None  # a row under another course: not its words
    for reason in (given, front + given):
        assert held_claim({"90-703": "90-703 B"}, set(), "90-701", reason) is True
        assert held_claim({"94-700": "94-700 A"}, set(), "90-701", reason) is False
    for reason in ("no seat: every section of 90-701 is full — A full (40 / 40), blocked by 90-703 A (locked)",
                   SAVED.format("90-701 or 90-702"), "already has an alternative"):
        assert held_claim(week, locked, "90-701", reason) is None
    ds = _held_term()
    # Facts remain while true. The older fire wording gives invalid advice and is removed.
    sch = Schedule(assignments={("s1", "90-703"): "90-703 A"}, locked={("s1", "90-703")})
    assert [reconcile_takes_out(ds, sch, "s1", "90-701", r) for r in (HELD_ROW[1], fire, given)] == [False, True, False]
    sch = Schedule(assignments={("s1", "90-703"): "90-703 B"}, locked={("s1", "90-703")})
    assert [reconcile_takes_out(ds, sch, "s1", "90-701", r) for r in (HELD_ROW[1], fire, given)] == [True, True, False]
    assert reconcile_takes_out(ds, Schedule(), "s1", "90-701", given) is True
    # round 7: a true held row under a course no requirement of theirs holds stays while Review takes its switch, and
    # goes when it advises what Review refuses. Both cells are waived for s1 (a group-wide EXEMPT each), so 90-701 is
    # owed by no requirement; the fire limit's old words ask to add 90-701 on top of 90-703: a second course. Round 8
    # (review, 2026-11-23): a row of a course no requirement owes is never taken out (it is a request of its own
    # course); the fire limit's old words say instead what the engine writes for that request now (request_reason):
    # the held row, with the switch Review takes
    waived = replace(ds, placements={"s1": {"c1": "EXEMPT", "c2": "EXEMPT"}})
    assert waived.requirements("s1") == (["94-700"], [])
    sch = Schedule(assignments={("s1", "90-703"): "90-703 A", ("s1", "94-700"): "94-700 A"}, locked={("s1", "90-703")})
    assert [reconcile_takes_out(waived, sch, "s1", "90-701", r) for r in (HELD_ROW[1], given, fire)] == [False, False, False]
    sch.unplaced = [Unplaced("s1", "90-701", r) for r in (HELD_ROW[1], given, fire)]
    reconcile_requirements(waived, sch, "s1")
    assert [u.reason for u in sch.unplaced] == [HELD_ROW[1], given, HELD_ROW[1]]
    # with 90-704 A held, an alternative to 90-701 in a third waived cell, the switch too would be a second course: the
    # rows stay (round 7 took them out), each with the engine's words for the request now: the held row's facts, with
    # no switch (the released row's switch is refused too)
    third = replace(waived, placements={"s1": {"c1": "EXEMPT", "c2": "EXEMPT", "c3": "EXEMPT"}},
                    placement_groups=[*ds.placement_groups, PlacementGroup("c3", ("90-701", "90-704"), ("P",))],
                    programs={"P": Program("P", ["90-701", "90-702", "90-703", "90-704", "94-700"])},
                    sections={**ds.sections, "90-704 A": Section("90-704", "A", "90-704", 12, "F", [Meeting("T", 480, 560)], 40)})
    sch.assignments[("s1", "90-704")] = "90-704 A"
    assert third.requirements("s1") == (["94-700"], [])
    assert [reconcile_takes_out(third, sch, "s1", "90-701", r) for r in (HELD_ROW[1], given, fire)] == [False, False, False]
    sch.unplaced = [Unplaced("s1", "90-701", r) for r in (HELD_ROW[1], given, fire)]
    reconcile_requirements(third, sch, "s1")
    no_switch = HELD_ROW[1].removesuffix(" To switch, drop 90-703 A and add 90-701 in Review.")
    assert [u.reason for u in sch.unplaced] == [no_switch, no_switch, no_switch]


def test_no_fix_offers_a_course_review_refuses():
    """Round 6 (review, 2026-11-22). The review's case (synthetic): a cell under a group-wide EXEMPT mark, and a row
    under 96-701 the build left for a clash with the locked 94-700 A. Once the student dropped 94-700 and took 96-702 of
    the same cell, the row stayed (no rule took it out) and its fix was "96-701 A has no conflict; assign it in
    Review", which Review then refused as a second course of one requirement. A fix is now made only for a course
    Review would take: a course Review refuses whatever the section (exempt from it, or a second course of one
    requirement: overrides.review_refuses, the move op's own check) gets the plain fix. The build's fix is as
    before. Round 7: the drop takes that row out, as its words name the dropped 94-700 A as what blocks 96-701; the
    row kept true (the student takes 96-702 and keeps 94-700 A) gets the plain fix. Round 8 (review, 2026-11-23): 96-701
    is owed by no requirement of theirs (the cell is waived), so nothing listed it once that row went: the request of an
    office-locked course was neither placed nor listed. Now the row stays, with what the engine writes for that request
    on the week the drop leaves (overrides.request_reason: A is free now), and its fix offers what the move op takes."""
    from scheduler.overrides import NO_MOVE_FIX, review_refuses
    from scheduler.webapi import UNMET_SAVED_FIX, dataset_to_json, dispatch

    def sec(course, day):
        return Section(course, "A", course, 12, "F", [Meeting(day, 480, 560)], 40)

    ds = Dataset(sections={x.key: x for x in (sec("96-701", "M"), sec("96-702", "T"), sec("94-700", "M"))},
                 students={"s1": Student("s1", "P")}, programs={"P": Program("P", ["96-701", "96-702", "94-700"])},
                 exemptions={}, placements={"s1": {"g0": "EXEMPT"}},
                 placement_groups=[PlacementGroup("g0", ("96-701", "96-702"), ("P",))])
    built = _op_build(ds, Schedule(assignments={("s1", "96-701"): "96-701 A", ("s1", "94-700"): "94-700 A"},
                                   locked={("s1", "96-701"), ("s1", "94-700")}))
    row = ["s1", "96-701", "none of the 1 section fit around this student's other courses — A blocked by 94-700 A (locked)"]
    assert built["unplaced"] == [row] and built["suggest_fix"][0]["text"] == "Unlock 94-700 A and re-run"
    # round 7: the drop of 94-700 took the row out, as it names 94-700 A, which the student no longer holds, as what
    # blocks 96-701 (overrides.named_blockers), and nothing was added for 96-701, owed by no requirement of theirs.
    # Round 8: the row stays, with the engine's words for the request on the week now, and its fix is one Review takes
    v1 = _op_move(ds, built, "94-700", None, confirm_over_capacity=True)
    assert v1["unplaced"] == [["s1", "96-701", "section A is free now"], ["s1", "94-700", SAVED.format("94-700")]]
    assert [f["text"] for f in v1["suggest_fix"]] == ["96-701 A has no conflict; assign it in Review", UNMET_SAVED_FIX["text"]]
    assert _op_move(ds, v1, "96-701", "96-701 A")["unplaced"] == [["s1", "94-700", SAVED.format("94-700")]]
    # once the student takes 96-702 of the same cell the row is still true (A is free), and its fix is the plain one
    v2 = _op_move(ds, v1, "96-702", "96-702 A", lock=True)
    assert v2["unplaced"] == v1["unplaced"] and v2["suggest_fix"] == [NO_MOVE_FIX, UNMET_SAVED_FIX]
    assert "96-701 and 96-702 are one requirement" in _op_move(ds, v2, "96-701", "96-701 A")
    # the row kept true (94-700 A still blocks 96-701) once the student takes 96-702: its fix was "Unlock 94-700 A and
    # re-run", for a course Review now refuses them, so it is the plain fix
    kept = _op_move(ds, built, "96-702", "96-702 A", lock=True)
    assert kept["unplaced"] == [row] and kept["suggest_fix"] == [NO_MOVE_FIX]
    assert review_refuses(ds, "s1", "96-701", {"96-702": "96-702 A"}) and not review_refuses(ds, "s1", "96-701", {})
    # an exempt course gets the plain fix too, and so does a TBA row's "place the student by hand" (webapi._reports)
    exempt = replace(ds, exemptions={"s1": {"96-701"}})
    assert review_refuses(exempt, "s1", "96-701", {})
    tba = dispatch({"op": "report", "dataset": dataset_to_json(ds), "settings": {"place_tba": False},
                    "assignments": v2["assignments"],
                    "unplaced": [["s1", "96-701", "96-701 has no set time this term, and this build does not place "
                                                   "students in classes with no time"]]})
    assert tba["suggest_fix"] == [NO_MOVE_FIX]


def test_on_random_terms_every_accepted_hand_change_leaves_the_student_as_mark_final_reads_them():
    """Round 4 (review, 2026-11-22): the property behind reconcile_requirements. On 400 random small terms (seeds 0 to
    399; tests/reconcile_cases.py: overlapping either-or cells, exemptions answered "Just the named course",
    picks, "Either: fill by seats", Master replacements, locked rows that clash), built through the schedule op and then
    changed by hand six times each through the move op (moves, adds, drops, switches to another course of a set,
    swaps; 1,420 accepted and 980 refused), after every accepted change: Mark final finds 0 requirements of that student neither placed nor listed, no row of theirs
    lists only requirements they hold a course of, and every other student's rows are byte for byte the ones before.
    The same generator at 74b6164, on 1,000 terms (3,595 changes accepted), left 207 changes with a requirement
    neither placed nor listed, 439 with a row for a met requirement and 89 that changed another student's rows. The
    counts at the end keep it from passing empty. src/lib/reconcile-parity.test.mjs reads the same changes with final-check.ts."""
    from scheduler.engine import UNMET_SAVED_END
    from scheduler.overrides import reconcile_requirements
    from scheduler.webapi import UNMET_SAVED_FIX, schedule_from_json
    from tests.reconcile_cases import changes

    seen = {"accepted": 0, "refused": 0, "switches": 0, "rows changed": 0, "saved rows": 0, "rows added": 0}
    # round 5: seed 284 is in again. Its term's own build failed (a KeyError in the engine's repair step, on main too);
    # tests/test_engine.py pins that build now
    for seed in range(400):
        for case in changes(seed):
            if "refused" in case:
                seen["refused"] += 1
                continue
            seen["accepted"] += 1
            ds = dataset_from_json_cached(case["dataset"])
            aid, before, after = case["change"]["andrew_id"], case["before"], case["after"]
            assert _mark_final_misses(ds, after, aid) == [], (seed, case["change"], after)
            have = {r[1] for r in after["assignments"] if r[0] == aid}
            definite, cells = ds.requirements(aid)
            owed = [(c,) for c in definite] + [tuple(g.courses) for g in cells]
            for u in after["unplaced"]:
                holders = [m for m in owed if u[1] in m]
                assert u[0] != aid or not holders or not all(set(m) & have for m in holders), (seed, case["change"], u)
            assert [u for u in before["unplaced"] if u[0] != aid] == [u for u in after["unplaced"] if u[0] != aid]
            # round 5: the rows are a fixed point of the reconcile (every row of the student true, none under a course
            # Review refuses them, every requirement with no course named or listed), and every row the change added
            # is the reconcile's own, with no search for its fix
            sch, _ = schedule_from_json(after["assignments"], after["unplaced"], ds)
            reconcile_requirements(ds, sch, aid, case["reconciled"]["place_tba"])
            assert [[u.andrew_id, u.course, u.reason] for u in sch.unplaced] == after["unplaced"], (seed, case["change"])
            for u, fix in zip(after["unplaced"], case["suggest_fix"]):
                if u[0] == aid and u not in before["unplaced"]:
                    seen["rows added"] += 1
                    assert UNMET_SAVED_END in u[2] and fix == UNMET_SAVED_FIX, (seed, case["change"], u, fix)
            seen["switches"] += "also_drop" in case["change"]
            seen["rows changed"] += case["reconciled"]["given"] != case["reconciled"]["left"]
            seen["saved rows"] += any(u[0] == aid and "had no course for it when a change was saved" in u[2]
                                      for u in after["unplaced"])
    assert seen["accepted"] >= 1000 and seen["refused"] >= 500 and seen["switches"] >= 300, seen
    assert seen["rows changed"] >= 150 and seen["saved rows"] >= 150 and seen["rows added"] >= 500, seen


_DS_CACHE: dict[str, Dataset] = {}


def dataset_from_json_cached(wire: dict) -> Dataset:
    """dataset_from_json once per term (the six changes of a term share it)."""
    import json

    from scheduler.webapi import dataset_from_json

    key = json.dumps(wire, sort_keys=True)
    if key not in _DS_CACHE:
        _DS_CACHE.clear()
        _DS_CACHE[key] = dataset_from_json(wire)
    return _DS_CACHE[key]


# ---- every "requirement not met" row on random terms: each sentence true, and the move op agrees ----------------------

_TIGHT_POOL = ["90-701", "90-702", "90-703", "90-704"]
_TIGHT_SLOTS = [("M", 480), ("T", 480), ("W", 480), ("M", 480), ("MW", 600)]


def _tight_term(seed: int) -> dict:
    """A small random term as a schedule op body (synthetic ids): one program, four either-or courses in two or three
    cells that overlap by design, one core, one or two students with exemptions (most cells answered "Just the named
    course"), picks, "Either: fill by seats" and Master replacements, and office rows, most of them locked, at a few
    times so that locks clash. Now and then a course with no section, only a Z section, no set time, one seat or a
    small room."""
    import random

    rng = random.Random(seed)
    sections, keys_of = [], {}
    for course in [*_TIGHT_POOL, "94-700"]:
        if rng.random() < 0.06:
            continue
        for letter in ["A", "B"][: rng.choice([1, 1, 1, 2])] if rng.random() > 0.04 else ["Z1"]:
            days, start = rng.choice(_TIGHT_SLOTS)
            cap = rng.choice([40, 40, 40, 1])
            sec = {"course": course, "section": letter, "title": course, "units": 12, "mini": "F",
                   "meetings": [] if rng.random() < 0.05 else [{"days": days, "start": start, "end": start + 80}],
                   "capacity": cap, "enrolled": rng.choice([0, 0, 0, cap])}
            if rng.random() < 0.2 and sec["meetings"]:
                sec["room"], sec["room_capacity"] = "R1", rng.choice([2, 50])
            sections.append(sec)
            keys_of.setdefault(course, []).append(f"{course} {letter}")
    groups = [{"id": f"c{i}", "courses": rng.sample(_TIGHT_POOL, rng.choice([2, 2, 3])), "programs": ["P"]}
              for i in range(rng.choice([2, 3, 3]))]
    students, exemptions, placements = [], {}, {}
    for n in range(rng.choice([1, 2])):
        aid = f"s{n}"
        students.append({"andrew_id": aid, "program": "P", "name": ""})
        marks = {}
        if rng.random() < 0.45:
            course = rng.choice(_TIGHT_POOL)
            exemptions[aid] = [course]
            marks[f"{COURSE_MARK}{course}"] = "EXEMPT"
        for g in groups:
            roll = rng.random()
            if roll < 0.25:
                marks[g["id"]] = FILL_BY_SEATS
            elif roll < 0.35:
                marks[g["id"]] = rng.choice(g["courses"])
        if rng.random() < 0.12:
            marks[f"{COURSE_MARK}94-700"] = rng.choice(_TIGHT_POOL)
        if marks:
            placements[aid] = marks
    rules = {exempt_rule_key("P", g["courses"]): EXEMPT_FIRST_ONLY for g in groups if rng.random() < 0.8}
    rows = []
    for st in students:
        gone = set(exemptions.get(st["andrew_id"], []))
        for course in rng.sample([*_TIGHT_POOL, "94-700"], rng.choice([0, 1, 2, 2, 3])):
            if course in keys_of and course not in gone:
                rows.append([st["andrew_id"], course, rng.choice(keys_of[course]), rng.random() < 0.85])
    program = {"name": "P", "core_courses": [*_TIGHT_POOL, "94-700"], "core_unit_target": 0, "elective_units": 0,
               "advisor_emails": "", "director_emails": ""}
    dataset = {"v": 1, "sections": sections, "students": students, "programs": [program], "exemptions": exemptions,
               "placements": placements, "placement_groups": groups, "exempt_rules": rules}
    return {"op": "schedule", "dataset": dataset, "locks": "keep", "settings": {"place_tba": rng.random() < 0.8},
            "programs": [], "assignments": rows, "unplaced": []}


def _unmet_sentences(reason: str) -> tuple[list[str], list[tuple[str, dict[str, str]]]]:
    """A "requirement not met" reason read back: (the courses it says the student still needs, its sentences as (kind,
    the courses named)). Every character must belong to a sentence the engine writes (engine.unmet_reason)."""
    import re

    course, courses = r"[0-9A-Za-z-]+", r"[0-9A-Za-z-]+(?:, [0-9A-Za-z-]+)*(?: and [0-9A-Za-z-]+)?"
    head = re.match(rf"requirement not met: this student still needs ({course}(?: or {course})*), and the build added "
                    r"no course for it\.", reason)
    assert head, reason
    kinds = {
        "taken": rf" (?P<these>{courses}) (?:is an alternative|are alternatives) to (?P<held>{courses}), which the "
                 r"student already takes, so (?:it|each) would be a second course of one requirement\.",
        "released": rf" The student's locked (?P<gone>{course}) row met this requirement, but it clashed with another "
                    r"locked row, was left to the scheduler and was not placed again\.",
        "released elsewhere": rf" The student's locked (?P<gone>{course}) row, an alternative to (?P<asked>{course}) in "
                              r"the files, clashed with another locked row, was left to the scheduler and was not "
                              r"placed again\.",
        "untried": rf" (?P<gone>{course}), an alternative to (?P<asked>{course}) in the files, was not tried: the build "
                   r"stopped at the time limit\.",
        "default": rf" Nothing is decided for this requirement, so the build gives only its first course, "
                   rf"(?P<asked>{course})\.",
        "closed": rf" (?P<these>{courses}) (?:has|have) no section this build may fill\.",
    }
    rest, found = reason[head.end():], []
    while rest:
        for kind, pattern in kinds.items():
            m = re.match(pattern, rest)
            if m:
                found.append((kind, m.groupdict()))
                rest = rest[m.end():]
                break
        else:
            raise AssertionError(f"words no sentence of the engine's explains: {rest!r} in {reason!r}")
    return head.group(1).split(" or "), found


def _names(text: str) -> list[str]:
    """"A", "A and B", "A, B and C" back to the courses."""
    return text.replace(" and ", ", ").split(", ")


def _check_unmet_rows(body: dict, assignments: list, unplaced: list, seen: dict[str, int]) -> None:
    """Every "requirement not met" row of one built version against what is independently true: the dataset, the rows
    the build was given, the placements it answered and Review's move op (apply_move). Each sentence must hold, and
    the row must tell exactly which of its courses Review refuses as a second course. Counts what it saw in `seen`."""
    from scheduler import validator
    from scheduler.engine import STOPPED_REASON, UNMET
    from scheduler.models import build_may_fill
    from scheduler.webapi import PayloadError, dataset_from_json, dispatch

    ds = dataset_from_json(body["dataset"])
    place_tba = body["settings"]["place_tba"]
    locked = {(a, c): key for a, c, key, lock in body["assignments"] if lock}
    # round 4: every row keeps its whole reason, also when the rows of its course do not all have the same words (the
    # cut of round 3 is gone: Needs attention keeps such rows on lines of their own, problems.ts groupProblems). Each
    # row is read in full below; a course whose rows differ is counted so the run shows it met some
    by_course: dict[str, set[str]] = {}
    for _a, c, r in unplaced:
        if UNMET in r:
            by_course.setdefault(c, set()).add(r)
    seen["courses whose rows differ"] = seen.get("courses whose rows differ", 0) + sum(len(r) > 1 for r in by_course.values())
    for aid, course, reason in unplaced:
        if UNMET not in reason:
            continue
        seen["rows"] = seen.get("rows", 0) + 1
        assert not any(w in reason for w in ADVICE), reason  # facts only, never a hand change
        options, sentences = _unmet_sentences(reason)
        for kind, _named in sentences:
            seen[kind] = seen.get(kind, 0) + 1
        week = {c: key for a, c, key, _lock in assignments if a == aid}
        # the first sentence: the row is under a course that meets the requirement, and the student holds none of the
        # courses it names
        assert course in options and not set(options) & set(week), (reason, week)
        sets = [set(g.courses) for g in ds.sets_for(aid)]
        cells = ds.groups_for(ds.students[aid].program)
        alternatives = lambda c: {h for s in sets if c in s for h in s if h != c and h in week}  # noqa: E731
        # "X is an alternative to H, which the student already takes": exactly the courses with a held alternative,
        # each with every one of them
        said = {c: set(_names(n["held"])) for kind, n in sentences if kind == "taken" for c in _names(n["these"])}
        assert said == {c: alternatives(c) for c in options if alternatives(c)}, (reason, week)
        # ... and Review's move op refuses exactly those as a second course, in any section
        for c in options:
            for sec in ds.sections_for(c):
                try:
                    dispatch({"op": "apply_move", "dataset": body["dataset"], "settings": body["settings"],
                              "programs": [], "assignments": assignments, "unplaced": unplaced, "andrew_id": aid,
                              "course": c, "to": sec.key})
                    refusal = ""
                except PayloadError as exc:
                    refusal = str(exc)
                assert ("one requirement, so a student takes one of them, not two" in refusal) == (c in said), (c, refusal)
                seen["moves tried"] = seen.get("moves tried", 0) + 1
        for kind, n in sentences:
            if kind in ("released", "released elsewhere"):
                # a locked row of the student the build was given, that met another of their locked rows Monday to
                # Thursday, and whose course the answer does not hold
                gone = n["gone"]
                assert (aid, gone) in locked and gone not in week, (reason, sorted(locked))
                mine = [ds.sections[key] for (a, c), key in locked.items() if a == aid and c != gone]
                assert any(validator.clash(ds.sections[locked[(aid, gone)]], other) for other in mine), reason
                if kind == "released":  # it met this requirement: the course owed itself, or a course of its cell
                    assert gone in options or any(gone in g.courses and set(options) <= set(g.courses) for g in cells)
            if kind in ("released elsewhere", "untried"):  # an undecided cell holds both, the asked course first
                assert n["asked"] == options[0] and any(
                    g.courses[0] == n["asked"] and n["gone"] in g.courses[1:] and ds.group_state(aid, g)[0] == ""
                    for g in cells), reason
            if kind == "untried":
                assert [aid, n["gone"], STOPPED_REASON] in [list(u) for u in unplaced], reason
            if kind == "default":  # the cell with these courses is undecided, and this is its first course
                assert n["asked"] == options[0] and options[0] in said and any(
                    list(g.courses) == options and ds.group_state(aid, g)[0] == "" for g in cells), reason
        # "has no section this build may fill": exactly the courses with none
        closed = [c for kind, n in sentences if kind == "closed" for c in _names(n["these"])]
        assert closed == [c for c in options if not any(build_may_fill(s, place_tba) for s in ds.sections_for(c))]


def test_on_random_terms_every_unmet_row_states_only_facts_and_the_move_op_agrees():
    """Review, 2026-11-22, round 2: the property behind the new words. On 600 random small terms built through the
    schedule op, and on the same terms stopped by a fake clock at three points each (2,400 builds), every "requirement
    not met" row is read back sentence by sentence (_unmet_sentences: no words but the engine's own) and checked
    against the dataset, the rows the build was given, its answer and Review's real move op (_check_unmet_rows). No
    row names a hand change, so there is no advice for Review to refuse; and what a row does say about second courses
    is exactly what the move op enforces: 0 rows name a course the op takes as a first course, or leave out one it
    refuses as a second. The seeds are a window in which the two rare sentences (a lock released in another cell, a
    course the time limit left untried) each come up at least twice; the counts at the end keep it from passing empty.
    Round 3: two more seeds, in which two students' rows of one course differ (in 5691 in the first sentence itself, in
    5902 after it, inside the first 200 characters). Round 4: such rows are no longer cut to their first sentence, so
    every sentence of theirs is checked too, and the run must meet such courses."""
    import itertools
    import random

    from scheduler.webapi import UNMET_FIX, dataset_from_json, dispatch, schedule_from_json, settings_from_json

    seen: dict[str, int] = {}
    for seed in [*range(1500, 2100), 5691, 5902]:
        body = _tight_term(seed)
        out = dispatch(body)
        assert [f for u, f in zip(out["unplaced"], out["suggest_fix"]) if "requirement not met" in u[2]] == [
            UNMET_FIX for u in out["unplaced"] if "requirement not met" in u[2]]
        _check_unmet_rows(body, out["assignments"], out["unplaced"], seen)
        ds = dataset_from_json(body["dataset"])
        base, _dropped = schedule_from_json(body["assignments"], [], ds, drop_unknown=True)
        rng = random.Random(seed)
        for n in (rng.randrange(1, 12), rng.randrange(12, 60), rng.randrange(60, 400)):
            reads = itertools.count()
            sch = run(ds, settings_from_json(body["settings"]),
                      base=Schedule(dict(base.assignments), set(base.locked)) if base.assignments else None,
                      deadline=n, clock=lambda: next(reads), balance_reserve=0)
            _check_unmet_rows(body, [[a, c, key, (a, c) in sch.locked] for (a, c), key in sch.assignments.items()],
                              [[u.andrew_id, u.course, u.reason] for u in sch.unplaced], seen)
    # the run saw every kind of sentence, so none of the checks above passed for want of a row
    assert seen["rows"] >= 100 and seen["moves tried"] >= 100 and seen.get("courses whose rows differ", 0) >= 4, seen
    for kind in ("taken", "released", "released elsewhere", "untried", "default", "closed"):
        assert seen.get(kind, 0) >= 2, (kind, seen)


# ---- round 7 (review, 2026-11-22): held rows, rows that name a section no longer held ---------------------------------

def _r7_sec(course: str, letter: str, day: str, cap: int = 40, room: str = "", seats: int = 0) -> Section:
    return Section(course, letter, course, 12, "F", [Meeting(day, 480, 560)], cap, 0, room, seats)


def _r7_ds(sections, cores, groups, students=("s1",), **more) -> Dataset:
    return Dataset(sections={x.key: x for x in sections}, students={a: Student(a, "P") for a in students},
                   programs={"P": Program("P", list(cores))}, exemptions=more.pop("exemptions", {}),
                   placements=more.pop("placements", {}),
                   placement_groups=[PlacementGroup(f"c{i}", tuple(g), ("P",)) for i, g in enumerate(groups)], **more)


def test_a_held_row_writes_its_switch_only_when_review_takes_it():
    """Round 7 (review, 2026-11-22; the review's held_switch case, synthetic). s1 is locked in 90-703 A, and 90-701 is
    an alternative to 90-703 in one cell and to 90-704, the build's own pick, in another. The build's row said "To
    switch, drop 90-703 A and add 90-701 in Review.", and Review refused that switch as a second course with 90-704; it
    stayed word for word after a change, as the only row under a course of (90-701; 90-702). Now the switch is written
    only when Review takes it for the student as the build leaves them (validator.switch_refused), so this row ends
    with its facts, and (90-701; 90-702) gets its own row, under 90-702. An unrelated change keeps both rows."""
    from scheduler.validator import switch_refused
    ds = _r7_ds([_r7_sec("90-701", "A", "M"), _r7_sec("90-702", "A", "T"), _r7_sec("90-703", "A", "W"),
                 _r7_sec("90-704", "A", "R"), _r7_sec("94-700", "A", "F"), _r7_sec("94-700", "B", "M")],
                ["90-701", "90-702", "90-703", "90-704", "94-700"],
                [("90-703", "90-701"), ("90-704", "90-701"), ("90-701", "90-702")])
    built = _op_build(ds, Schedule(assignments={("s1", "90-703"): "90-703 A"}, locked={("s1", "90-703")}))
    assert [a[1:] for a in built["assignments"]] == [["90-703", "90-703 A", True], ["90-704", "90-704 A", False],
                                                     ["94-700", "94-700 A", False]]
    own = ["s1", "90-702", "requirement not met: this student still needs 90-701 or 90-702, and the build added no "
                           "course for it. 90-701 is an alternative to 90-703 and 90-704" + ONE_HELD + " Nothing is "
                           "decided for this requirement, so the build gives only its first course, 90-701."]
    assert built["unplaced"] == [["s1", "90-701", HELD_ROW[1].removesuffix(" To switch, drop 90-703 A and add 90-701 in "
                                                                             "Review.")], own]
    week = {a[1]: a[2] for a in built["assignments"]}
    assert switch_refused(ds, "s1", "90-701", week, "90-703")  # 90-704 is held: a second course
    assert not switch_refused(ds, "s1", "90-701", {"90-703": "90-703 A", "94-700": "94-700 A"}, "90-703")
    moved = _op_move(ds, built, "94-700", "94-700 B", lock=True)
    assert moved["unplaced"] == built["unplaced"] and moved["suggest_fix"] == built["suggest_fix"]
    assert _mark_final_misses(ds, moved) == []
    assert "90-704 and 90-701 are one requirement" in _op_move(ds, moved, "90-701", "90-701 A", also_drop="90-703")


def test_the_fire_limits_held_row_states_its_facts():
    """Round 7 (review, 2026-11-22; the review's fire case, synthetic). The fire limit takes s1's locked 90-701 A out
    of R1 (1 seat, s2 is locked there too), and s1 holds 90-703 A, locked, an alternative to 90-701. The row said "add
    90-701 by hand only if this student should take both", which Review always refuses (a second course of one
    requirement). Now it states its facts. Both the held explanation and the clash remain after an unrelated edit."""
    from scheduler.engine import fire_held_reason

    ds = _r7_ds([_r7_sec("90-701", "A", "M", room="R1", seats=1), _r7_sec("90-702", "A", "W"),
                 _r7_sec("90-703", "A", "W"), _r7_sec("94-700", "A", "R"), _r7_sec("94-700", "B", "F")],
                ["90-701", "90-702", "90-703", "94-700"], [("90-702", "90-701"), ("90-703", "90-701")],
                students=("s1", "s2"))
    built = _op_build(ds, rows=[["s1", "90-703", "90-703 A", True], ["s1", "90-701", "90-701 A", True],
                                ["s2", "90-701", "90-701 A", True]])
    clash = ["s1", "90-702", "none of the 1 section fit around this student's other courses — A blocked by 90-703 A "
                             "(locked)"]
    assert fire_held_reason("90-703 A", "90-701") == (
        "already has an alternative: 90-703 A, an alternative to 90-701 in the files, is already placed (locked), so the "
        "locked 90-701 row (taken out of a full room) was not added again: a student takes one of them.")
    assert built["unplaced"] == [["s1", "90-701", fire_held_reason("90-703 A", "90-701")], clash]
    assert not any(w in u[2] for u in built["unplaced"] for w in ADVICE)
    moved = _op_move(ds, built, "94-700", "94-700 B", lock=True)
    assert moved["unplaced"] == built["unplaced"] and _mark_final_misses(ds, moved) == []


def test_two_held_rows_under_one_course_are_each_settled():
    """Round 7 (review of fixer G's harness, 2026-11-22; g1 seed 317 of the round 5 review's generator, synthetic). s1's
    pick in (90-703; 90-701) is 90-701, and s1 holds 90-703 A locked, so the pick gets a held row. The fire limit also
    takes s1's locked 90-701 A out of R1 (1 seat, s2 is locked there too), so 90-701 gets the fire limit's row as well:
    two held rows under one course. The build kept one row's words per course, so only the second was settled and the
    first kept "To switch, drop 90-703 A and add 90-701 in Review.", which Review refuses: 90-701 would be a second
    course of (90-702; 90-701) with 90-702 A. Now each row is settled on its own words."""
    from scheduler.engine import fire_held_reason, held_alternative_reason

    ds = _r7_ds([_r7_sec("90-701", "A", "M", room="R1", seats=1), _r7_sec("90-702", "A", "T"),
                 _r7_sec("90-703", "A", "W"), _r7_sec("94-700", "A", "R"), _r7_sec("94-700", "B", "F")],
                ["90-701", "90-702", "90-703", "94-700"], [("90-702", "90-701"), ("90-703", "90-701")],
                students=("s1", "s2"), placements={"s1": {"c1": "90-701"}})
    built = _op_build(ds, rows=[["s1", "90-703", "90-703 A", True], ["s1", "90-701", "90-701 A", True],
                                ["s2", "90-701", "90-701 A", True]])
    assert [a for a in built["assignments"] if a[0] == "s1"] == [
        ["s1", "90-702", "90-702 A", False], ["s1", "90-703", "90-703 A", True], ["s1", "94-700", "94-700 A", False]]
    assert built["unplaced"] == [["s1", "90-701", held_alternative_reason("90-703 A", "90-701", switch=False)],
                                 ["s1", "90-701", fire_held_reason("90-703 A", "90-701")]]
    assert not any(w in u[2] for u in built["unplaced"] for w in ADVICE)
    refused = _op_move(ds, built, "90-701", "90-701 A", also_drop="90-703", confirm_over_room=True)
    assert "90-702 and 90-701 are one requirement" in refused


def test_a_definite_course_and_a_pick_of_it_get_one_row_of_their_own():
    """Round 7 (review of fixer G's harness, 2026-11-22; g1 seed 4106 and mine seed 12450, synthetic). The Master mark
    course_90-701 = 90-704 makes 90-704 a definite course of s1 (it replaces 90-701 in (90-701; 90-702)) and the pick
    of (90-704; 90-701). s1's locked 90-704 A clashed with the locked 90-703 A, an alternative to it in (90-703;
    90-704), so 90-704 has two held rows, one for each. The definite course gets its own row in place of one held row;
    the pick's own row would say the same words, so that row is about the pick too and the other held row stays (one
    version of this pass gave the pick a second copy of that row in its place)."""
    from scheduler.engine import held_alternative_reason

    ds = _r7_ds([_r7_sec("90-701", "A", "T"), _r7_sec("90-702", "A", "W"), _r7_sec("90-703", "A", "M"),
                 _r7_sec("90-704", "A", "M"), _r7_sec("94-700", "A", "R")],
                ["90-701", "90-702", "90-703", "90-704", "94-700"],
                [("90-703", "90-704"), ("90-704", "90-701"), ("90-701", "90-702")],
                placements={"s1": {"course_90-701": "90-704"}})
    assert ds.requirements("s1")[0] == ["94-700", "90-704"]
    assert ds.group_state("s1", ds.placement_groups[1]) == ("pick", "90-704")
    built = _op_build(ds, rows=[["s1", "90-703", "90-703 A", True], ["s1", "90-704", "90-704 A", True]])
    assert built["assignments"] == [["s1", "90-703", "90-703 A", True], ["s1", "94-700", "94-700 A", False]]
    own = ("requirement not met: this student still needs 90-704, and the build added no course for it. 90-704 is an "
           "alternative to 90-703" + ONE_HELD + " The student's locked 90-704 row met this requirement, but it clashed "
           "with another locked row, was left to the scheduler and was not placed again.")
    assert built["unplaced"] == [["s1", "90-704", held_alternative_reason("90-703 A", "90-704")], ["s1", "90-704", own]]
    assert _mark_final_misses(ds, built) == []
    assert _op_move(ds, built, "90-704", "90-704 A", also_drop="90-703", lock=True)["assignments"][0] == [
        "s1", "90-704", "90-704 A", True]


def test_a_requirement_whose_only_row_is_a_held_row_about_another_gets_its_own():
    """Round 7 (review, 2026-11-22; c4 seed 9 of the round 5 review's generator, synthetic). s1's pick in (90-705;
    90-703) is 90-703, and 90-703 is an alternative to the locked 90-704 A in (90-704; 90-703). The build's only row
    under 90-703 was the held row, about (90-704; 90-703), which 90-704 meets: the pick's requirement was listed by a
    row about another. 90-703 is its only course, so the held row gives way to the requirement's own row, which says
    the same fact without advice."""
    ds = _r7_ds([_r7_sec("90-703", "A", "M"), _r7_sec("90-704", "A", "T"), _r7_sec("90-705", "A", "W"),
                 _r7_sec("94-700", "A", "R")], ["90-703", "90-704", "90-705", "94-700"],
                [("90-705", "90-703"), ("90-704", "90-703")], placements={"s1": {"c0": "90-703"}})
    built = _op_build(ds, Schedule(assignments={("s1", "90-704"): "90-704 A"}, locked={("s1", "90-704")}))
    assert built["unplaced"] == [["s1", "90-703", "requirement not met: this student still needs 90-703, and the build "
                                                  "added no course for it. 90-703 is an alternative to 90-704" + ONE_HELD]]
    assert _mark_final_misses(ds, built) == []


def test_named_blockers_reads_every_blocked_by_list():
    """Round 7 (review, 2026-11-22): overrides.named_blockers, the section keys a reason names as what blocks its course
    (engine._unplaced_reason and _blocker_name), on each shape. TS twin: advisor-scope.ts namedBlockers
    (src/lib/reconcile-parity.test.mjs pins the same strings). Round 8 (review, 2026-11-23): first, the locked row a Build
    page's released row says it clashed with (build-schedule-seed.ts markReleasedUnplaced), a Master letter or a head's
    lock; never the words of the engine's own sentence about a released lock ("clashed with another locked row")."""
    from scheduler.overrides import named_blockers

    keys = ["90-701 A", "90-701 A1", "90-702 B", "94-700 C", "95-703 Z1"]
    cases = {
        "none of the 2 sections fit around this student's other courses — A blocked by 90-701 A; B blocked by 90-702 B "
        "(locked), 94-700 C": ["90-701 A", "90-702 B", "94-700 C"],
        "no seat: every section of 90-705 is full — A full (1 / 1), blocked by 90-701 A1 (an 'either' pick; 90-706, "
        "90-707 don't fit either), 90-702 B; B full (2 / 2)": ["90-701 A1", "90-702 B"],
        "no seat for this student in 90-705 — A blocked by 90-701 A; B full (3 / 3), blocked by 95-703 Z1 (locked); the "
        "alternatives (90-701) don't fit either": ["90-701 A", "95-703 Z1"],
        "none of the 1 section fit around this student's other courses — A blocked by 94-700 C (not used by this build: "
        "Z1 is a Z section)": ["94-700 C"],
        "none of the 1 section fit around this student's other courses — A blocked by 90-701 A2, 90-702 B": [],
        "90-701 A from the Master sheet clashed with 94-700 C (M 8:00AM) and was not kept; none of the 1 section fit "
        "around this student's other courses — A blocked by 90-702 B. No other section fits": ["94-700 C", "90-702 B"],
        "the locked 90-701 A clashed with 90-702 B (both meet M 8:00 AM–9:20 AM) and was not kept; requirement not met: "
        "this student still needs 90-701, and the build added no course for it.": ["90-702 B"],
        "requirement not met: this student still needs 90-701, and the build added no course for it. The student's locked "
        "90-701 row met this requirement, but it clashed with another locked row, was left to the scheduler and was not "
        "placed again.": [],
        "no seat: every section of 90-705 is full — A full (40 / 40)": [],
        "requirement not met: this student still needs 90-705, and the build added no course for it.": [],
    }
    for reason, want in cases.items():
        assert named_blockers(keys, reason) == want, reason


def test_a_change_takes_out_a_row_that_names_a_section_the_student_no_longer_holds():
    """Round 7 (review, 2026-11-22; the review's repro_9_6 shape, synthetic). s1 and s2 are locked in 90-705 B on
    Monday, when 90-701 A and 90-702 A meet, so each has a clash row for both: "A blocked by 90-705 B (locked)". s1
    swaps 90-705 B for 94-702 A. Round 6 kept s1's two rows word for word, naming a section s1 no longer holds. Now
    they go, and each requirement left with no course gets the reconcile's own row; s2's rows, which name s2's own
    90-705 B, stay as they were."""
    from scheduler.webapi import UNMET_SAVED_FIX

    ds = _r7_ds([_r7_sec("90-701", "A", "M"), _r7_sec("90-702", "A", "M"), _r7_sec("90-705", "B", "M"),
                 _r7_sec("94-702", "A", "T")], ["90-701", "90-702", "90-705"], [], students=("s1", "s2"))
    built = _op_build(ds, rows=[["s1", "90-705", "90-705 B", True], ["s2", "90-705", "90-705 B", True]])
    clash = "none of the 1 section fit around this student's other courses — A blocked by 90-705 B (locked)"
    assert sorted(built["unplaced"]) == sorted([[a, c, clash] for a in ("s1", "s2") for c in ("90-701", "90-702")])
    swapped = _op_move(ds, built, "94-702", "94-702 A", also_drop="90-705", lock=True)
    assert [u for u in swapped["unplaced"] if u[0] == "s2"] == [u for u in built["unplaced"] if u[0] == "s2"]
    assert [u[1:] for u in swapped["unplaced"] if u[0] == "s1"] == [
        ["90-701", SAVED.format("90-701")], ["90-702", SAVED.format("90-702")], ["90-705", SAVED.format("90-705")]]
    assert [f for u, f in zip(swapped["unplaced"], swapped["suggest_fix"]) if u[0] == "s1"] == [UNMET_SAVED_FIX] * 3
    assert _mark_final_misses(ds, swapped) == []


# ---- round 8 (review, 2026-11-23): released rows at the end of a build, rows of a course nobody owes, Build page rows --

def test_a_released_row_never_says_the_student_holds_a_course_they_do_not():
    """Round 8 (review, 2026-11-23; the review's released_false case, synthetic). s1's locked 90-702 A clashed with the
    locked 94-700 A, so the build released it; the files gave s1 90-701 in its cell (the spread of (90-701; 90-703)),
    so 90-702 was not asked for, and the row said "the files give this student 90-701 in the same requirement". A repair
    then took s1 off 90-701 (it meets 90-709 A at once) and onto 90-703: the row said s1 held a course they did not,
    (90-701; 90-702) had no course and that row was its only row, and the first change took it out (held_claim reads it
    as false). Now the build reads the row on its end state (engine._released_words): it is that requirement's own row,
    under 90-702, and says the locked 90-702 row met it and was not placed again. A saved change reads it as the build
    wrote it."""
    from scheduler.overrides import held_claim

    ds = _r7_ds([_r7_sec("90-701", "A", "M"), _r7_sec("90-702", "A", "W"),
                 replace(_r7_sec("90-702", "B", "R", cap=1), enrolled=1),
                 _r7_sec("90-703", "A", "T"), _r7_sec("90-709", "A", "M"), _r7_sec("94-700", "A", "W"),
                 _r7_sec("95-800", "A", "F")],
                ["90-701", "90-702", "90-703", "90-709", "94-700"], [("90-701", "90-702"), ("90-701", "90-703")],
                placements={"s1": {"c1": "ANY"}})
    built = _op_build(ds, rows=[["s1", "90-702", "90-702 A", True], ["s1", "94-700", "94-700 A", True]])
    assert [a[1:3] for a in built["assignments"]] == [["90-703", "90-703 A"], ["90-709", "90-709 A"], ["94-700", "94-700 A"]]
    row = ["s1", "90-702", "requirement not met: this student still needs 90-701 or 90-702, and the build added no course "
                           "for it. 90-701 is an alternative to 90-703" + ONE_HELD + " The student's locked 90-702 row met "
                           "this requirement, but it clashed with another locked row, was left to the scheduler and was "
                           "not placed again. Nothing is decided for this requirement, so the build gives only its first "
                           "course, 90-701."]
    assert built["unplaced"] == [row] and _mark_final_misses(ds, built) == []
    assert held_claim({"90-703": "90-703 A"}, set(), "90-702", row[2]) is None
    # a change that leaves the requirement as it was keeps the row word for word
    added = _op_move(ds, built, "95-800", "95-800 A", lock=True)
    assert added["unplaced"] == [row] and _mark_final_misses(ds, added) == []


def test_a_released_row_names_the_course_held_or_becomes_the_requests_own():
    """Round 8 (review, 2026-11-23), the two other ends of engine._released_words (synthetic). (1) The files gave s1
    90-704 in the cell (90-703; 90-704; 90-702) of the released 90-703, through the spread of (90-704; 90-701), and the
    build could place neither, but s1 holds 90-702, the pick of that cell: the row names 90-702, the course s1 holds, so
    it is true. (2) s1 is exempt from 90-702, so its cell is waived: the released 90-702 is owed by no requirement. The
    files gave 90-703 in that cell (the spread of (90-703; 90-707)), and a repair took s1 onto 90-707: the row is
    90-702's own, as a request of its course (the engine's words for its sections now), and a change keeps it. Round 9
    changed what (2) expects, on purpose: the row first says that the build never tried 90-702 in another section,
    because the files gave 90-703, which it did not place (engine.released_not_tried_reason)."""
    from scheduler.engine import released_alternative_reason, released_not_tried_reason

    ds = _r7_ds([_r7_sec("90-702", "A", "T"), _r7_sec("90-703", "A", "M"), _r7_sec("90-703", "B", "F"),
                 _r7_sec("90-704", "A", "M"), _r7_sec("90-701", "A", "M"), _r7_sec("94-702", "A", "M"),
                 _r7_sec("94-700", "A", "R")], ["90-702", "90-703", "90-704", "90-701", "94-700"],
                [("90-703", "90-704", "90-702"), ("90-704", "90-701")], placements={"s1": {"c0": "90-702", "c1": "ANY"}})
    built = _op_build(ds, rows=[["s1", "94-702", "94-702 A", True], ["s1", "90-703", "90-703 A", True]])
    assert [a[1] for a in built["assignments"]] == ["90-702", "94-700", "94-702"]
    assert built["unplaced"][0] == ["s1", "90-703", released_alternative_reason("90-702", "90-703")]
    assert _mark_final_misses(ds, built) == []
    waived = _r7_ds([_r7_sec("90-702", "A", "M"), _r7_sec("90-702", "B", "F"), _r7_sec("90-704", "A", "M"),
                     _r7_sec("90-703", "A", "M"), _r7_sec("90-707", "A", "W", cap=2), _r7_sec("90-706", "A", "R")],
                    ["90-703", "90-702", "90-707", "90-706", "90-704"], [("90-703", "90-702"), ("90-703", "90-707")],
                    exemptions={"s1": {"90-702"}}, placements={"s1": {"c1": "ANY"}})
    assert waived.requirements("s1") == (["90-706", "90-704"], [waived.placement_groups[1]])
    built = _op_build(waived, rows=[["s1", "90-702", "90-702 A", True], ["s1", "90-704", "90-704 A", True]])
    assert [a[1] for a in built["assignments"]] == ["90-704", "90-706", "90-707"]
    assert built["unplaced"] == [["s1", "90-702", released_not_tried_reason("90-703", "90-702", "section B is free now")]]
    assert _op_move(waived, built, "90-706", "90-706 A", lock=True)["unplaced"] == built["unplaced"]


def test_a_released_row_made_a_requirements_own_row_lists_only_that_requirement():
    """Round 8 (fixer J's own harness, generator H seed 147, made small; synthetic). s1's locked 90-701 A and 90-702 A
    each meet the locked 90-707 A at once, so the build released both; the files give s1 90-701 in (90-701; 90-702),
    so the released 90-702 was not asked for, and 90-701 met 90-707 A again. (90-702; 90-704) has the pick 90-704, an
    alternative to 90-707 in (90-707; 90-704), so 90-704 got a held row about that cell. At be13ce6 the 90-702 row said
    s1 held 90-701, which they did not. Round 8 made it the own row of (90-701; 90-702) (engine._released_words), and
    then (90-702; 90-704) was left with rows about other requirements only: the second pass of engine._list_unmet read
    the new row as about every requirement its course is in. It reads it as a row of its own now (_State.req_rows), so
    (90-702; 90-704) gets its own row in place of the held row, as at be13ce6, and a saved change keeps every row."""
    ds = _r7_ds([_r7_sec("90-707", "A", "M"), _r7_sec("90-701", "A", "M"), _r7_sec("90-701", "B", "M"),
                     _r7_sec("90-702", "A", "M"), replace(_r7_sec("90-702", "B", "T", cap=1), enrolled=1),
                     _r7_sec("90-704", "A", "W"),
                 _r7_sec("94-700", "A", "R")],
                ["90-701", "90-702", "90-704", "90-707", "94-700"],
                [("90-701", "90-702"), ("90-702", "90-704"), ("90-707", "90-704")], placements={"s1": {"c1": "90-704"}})
    built = _op_build(ds, rows=[["s1", "90-707", "90-707 A", True], ["s1", "90-701", "90-701 A", True],
                                ["s1", "90-702", "90-702 A", True]])
    assert [a[1:] for a in built["assignments"]] == [["90-707", "90-707 A", True], ["94-700", "94-700 A", False]]
    gone = (" The student's locked {} row met this requirement, but it clashed with another locked row, was left to the "
            "scheduler and was not placed again.")
    cell0 = ("requirement not met: this student still needs 90-701 or 90-702, and the build added no course for it."
             + gone.format("90-701") + gone.format("90-702"))
    cell1 = ("requirement not met: this student still needs 90-704, and the build added no course for it. 90-704 is an "
             "alternative to 90-707" + ONE_HELD + gone.format("90-702"))
    clash = ("none of the 2 sections fit around this student's other courses — A blocked by 90-707 A (locked); B "
             "blocked by 90-707 A (locked)")
    assert built["unplaced"] == [["s1", "90-704", cell1], ["s1", "90-702", cell0], ["s1", "90-701", clash]]
    assert _mark_final_misses(ds, built) == []
    # a change that leaves those requirements as they were keeps each of their rows word for word
    moved = _op_move(ds, built, "94-700", None)
    assert moved["unplaced"] == built["unplaced"] + [["s1", "94-700", SAVED.format("94-700")]]


def test_a_change_never_drops_a_row_of_a_course_no_requirement_owes():
    """Round 8 (review, 2026-11-23; the review's elective_gone case, synthetic). The office locked s1 in the elective
    95-800 A, which met the locked 94-700 A at once, so the build released it and asked for it as a request of its own
    course; its other section, B, meets 90-701 A. Dropping 90-701 by hand took the row out (its words name 90-701 A as
    what blocks B, and s1 no longer holds it), and nothing took its place: the request was neither placed nor listed
    (round 7). Now a row of a course no requirement owes is never taken out by a change; once its words are not true it
    says what the engine writes for that request on the week now (overrides.request_reason), and its fix is one the move
    op takes."""
    from scheduler.overrides import request_reason
    from scheduler.webapi import schedule_from_json

    ds = _r7_ds([_r7_sec("90-701", "A", "R"), _r7_sec("94-700", "A", "M"), _r7_sec("95-800", "A", "M"),
                 _r7_sec("95-800", "B", "R"), _r7_sec("90-702", "A", "T")], ["90-701", "94-700", "90-702"], [])
    built = _op_build(ds, rows=[["s1", "95-800", "95-800 A", True], ["s1", "94-700", "94-700 A", True]])
    clash = ("none of the 2 sections fit around this student's other courses — A blocked by 94-700 A (locked); B blocked "
             "by 90-701 A")
    assert built["unplaced"] == [["s1", "95-800", clash]]
    dropped = _op_move(ds, built, "90-701", None)
    assert dropped["unplaced"] == [["s1", "95-800", "section B is free now"], ["s1", "90-701", SAVED.format("90-701")]]
    assert dropped["suggest_fix"][0]["text"] == "95-800 B has no conflict; assign it in Review"
    assert [u[1] for u in _op_move(ds, dropped, "95-800", "95-800 B", lock=True)["unplaced"]] == ["90-701"]
    # a change that leaves its words true keeps it word for word
    assert _op_move(ds, built, "90-702", "90-702 A", lock=True)["unplaced"] == built["unplaced"]
    # the engine's words for the request, on each week: free, blocked (a locked one says so), full
    sch, _ = schedule_from_json(dropped["assignments"], [], ds)
    assert request_reason(ds, sch, "s1", "95-800") == "section B is free now"
    full = replace(ds, sections={**ds.sections, "95-800 B": replace(ds.sections["95-800 B"], capacity=1, enrolled=1)})
    assert request_reason(full, sch, "s1", "95-800") == ("no seat for this student in 95-800 — A blocked by 94-700 A "
                                                         "(locked); B full (1 / 1)")
    assert request_reason(ds, sch, "s1", "95-999") == "no sections offered this term"


def test_a_change_reads_a_build_pages_released_row_again():
    """Round 8 (review, 2026-11-23; fixer G's notFixed 5, synthetic). A Build page puts the clash of a released Master
    letter in front of the engine's words and a sentence after them (build-schedule-seed.ts markReleasedUnplaced). After
    a change that sentence was kept as the build wrote it, though it read the week then, and its old "move one of the
    clashing courses instead" named no move Review takes; and the clash's locked row was not read (named_blockers read
    "blocked by" lists only). Now a change reads the clash's locked row as it reads a blocker, and reads the sentence
    again on the week it leaves: the sections that fit now, or that none does, and none when Review refuses every
    section of the course."""
    from scheduler.webapi import UNMET_SAVED_FIX

    ds = _r7_ds([_r7_sec("90-713", "A", "T"), _r7_sec("90-713", "B", "W"), _r7_sec("94-700", "A", "T"),
                 _r7_sec("90-702", "A", "W"), _r7_sec("90-702", "B", "R"), _r7_sec("90-703", "A", "M")],
                ["90-713", "94-700", "90-702", "90-703"], [], students=("s1", "s2"))
    front = "90-713 A from the Master sheet clashed with 94-700 A (both meet T 8:00 AM–9:20 AM) and was not kept; "
    reason = front + "none of the 2 sections fit around this student's other courses — A blocked by 94-700 A (locked); B " \
                     "blocked by 90-702 A. No other section of 90-713 fits this student's week; move one of the clashing " \
                     "courses instead."
    rows = [["s1", "94-700", "94-700 A", True], ["s1", "90-702", "90-702 A", True], ["s1", "90-703", "90-703 A", True],
            ["s2", "94-700", "94-700 A", True]]
    page = {"assignments": rows, "unplaced": [["s1", "90-713", reason], ["s2", "90-713", front + "none fit"]]}
    # a change that leaves every name in the row held: the row stays, its sentence read again (still none fits) with
    # no advice
    kept = _op_move(ds, page, "90-703", None)
    words = reason.replace("; move one of the clashing courses instead.", ".")
    assert kept["unplaced"] == [["s1", "90-713", words], page["unplaced"][1], ["s1", "90-703", SAVED.format("90-703")]]
    # 90-702 A moves to B: the row named 90-702 A as what blocks 90-713 B, so it goes, and its requirement gets the
    # reconcile's own row
    moved = _op_move(ds, page, "90-702", "90-702 B", lock=True)
    assert moved["unplaced"] == [page["unplaced"][1], ["s1", "90-713", SAVED.format("90-713")]]
    assert moved["suggest_fix"][1] == UNMET_SAVED_FIX
    # 94-700 dropped: the clash's locked row is gone, so the row goes too (round 7 kept it: no "blocked by" in front)
    clash_only = {**page, "unplaced": [["s1", "90-713", front + "none fit. No other section of 90-713 fits this "
                                                              "student's week."], page["unplaced"][1]]}
    gone = _op_move(ds, clash_only, "94-700", None)
    assert [u[1:] for u in gone["unplaced"] if u[0] == "s1"] == [["90-713", SAVED.format("90-713")],
                                                                  ["94-700", SAVED.format("94-700")]]
    # the sentence names the sections that fit now: once 90-702 A goes, 90-713 B fits
    named = {**page, "unplaced": [["s1", "90-713", front + "none fit. No other section of 90-713 fits this student's "
                                                         "week."], page["unplaced"][1]]}
    freed = _op_move(ds, named, "90-702", None)
    assert freed["unplaced"][0] == ["s1", "90-713", front + "none fit. Sections of 90-713 that fit this student's week: B "
                                                            "(W 8:00AM-9:20AM)."]
    assert page["unplaced"][1] in freed["unplaced"], "another student's row is never read"
    with_untimed = _r7_ds([*ds.sections.values(), Section("90-713", "C", "90-713", 12, "F", [], 40, 0)],
                         ["90-713", "94-700", "90-702", "90-703"], [], students=("s1", "s2"))
    still_blocked = _op_move(with_untimed, page, "90-703", None, settings={"place_tba": False})
    assert still_blocked["unplaced"][0] == ["s1", "90-713", words]



# ---- round 9 (review, 2026-11-23): a row that calls a section free, a released lock the build never tried, Ask batches -

def test_a_change_rewrites_a_row_that_calls_a_section_free_once_it_is_not():
    """Round 9 (the round 8 review's freenow case, synthetic). The office locked s1 in the elective 95-800, which no
    requirement owes; its row named 90-702 A as what blocks 95-800 B. Moving 90-702 A to B made the row "section B is
    free now" (round 8: the engine's words for that request on the week now). Moving 90-702 B on to C, which meets
    95-800 B at once, kept those words, so the row called a section free that the student could not take. Now a change
    reads such a row again: once a section it calls free meets the student's week Monday to Thursday or has no seat, it
    says what the engine writes for that request now (overrides.request_reason). A row of a required course that does
    so goes, and its requirement gets the reconcile's own row, as a row that names a blocker the student no longer
    holds does (round 7)."""
    ds = _r7_ds([_r7_sec("94-700", "A", "T"), _r7_sec("90-702", "A", "W"), _r7_sec("90-702", "B", "R"),
                 _r7_sec("90-702", "C", "W"), _r7_sec("95-800", "A", "T"), _r7_sec("95-800", "B", "W")],
                ["94-700", "90-702"], [])
    saved = {"assignments": [["s1", "94-700", "94-700 A", True], ["s1", "90-702", "90-702 A", False]],
             "unplaced": [["s1", "95-800", "none of the 2 sections fit around this student's other courses — A blocked "
                                           "by 94-700 A (locked); B blocked by 90-702 A"]]}
    freed = _op_move(ds, saved, "90-702", "90-702 B", lock=True)
    assert freed["unplaced"] == [["s1", "95-800", "section B is free now"]]
    clashed = _op_move(ds, freed, "90-702", "90-702 C", lock=True)
    assert clashed["unplaced"] == [["s1", "95-800", "none of the 2 sections fit around this student's other courses — A "
                                                    "blocked by 94-700 A (locked); B blocked by 90-702 C (locked)"]]
    assert clashed["suggest_fix"][0]["text"] == "Unlock 94-700 A and re-run"
    # a section it calls free that a change leaves with no seat: 95-800 B and 90-702 F meet on Friday in R1 (one seat),
    # and a Friday overlap is no clash
    room = _r7_ds([_r7_sec("94-700", "A", "T"), _r7_sec("90-702", "A", "W"), _r7_sec("90-702", "F", "F", room="R1", seats=1),
                   _r7_sec("95-800", "A", "T"), _r7_sec("95-800", "B", "F", room="R1", seats=1)], ["94-700", "90-702"], [])
    free = {**saved, "unplaced": [["s1", "95-800", "section B is free now"]]}
    full = _op_move(room, free, "90-702", "90-702 F", lock=True)
    assert full["unplaced"] == [["s1", "95-800", "no seat for this student in 95-800 — A blocked by 94-700 A (locked); B "
                                                 "full (1 / 1)"]]
    # a change that leaves the section free keeps the row word for word
    kept = _op_move(_r7_ds([*ds.sections.values(), _r7_sec("90-703", "A", "M")], ["94-700", "90-702"], []), freed,
                    "90-703", "90-703 A", lock=True)
    assert kept["unplaced"] == [["s1", "95-800", "section B is free now"]]
    # a row of a required course: 90-703 is a core, and its row called B free; once B meets 90-702 C it goes, and the
    # requirement gets the reconcile's own row
    core = _r7_ds([*ds.sections.values(), _r7_sec("90-703", "A", "T"), _r7_sec("90-703", "B", "W")],
                  ["94-700", "90-702", "90-703"], [])
    owed = {"assignments": freed["assignments"], "unplaced": [["s1", "90-703", "section B is free now"]]}
    moved = _op_move(core, owed, "90-702", "90-702 C", lock=True)
    assert moved["unplaced"] == [["s1", "90-703", SAVED.format("90-703")]] and _mark_final_misses(core, moved) == []
    assert _op_move(core, owed, "90-702", "90-702 B", lock=True)["unplaced"] == owed["unplaced"]


def test_a_change_reads_the_terms_tba_answer_when_it_writes_a_requests_words():
    """Round 9 (the round 8 review's tba case, synthetic). The term answered "no" to the TBA question, so the build does
    not use 95-800 C, which has no set time, and the build's row says so. The office's 95-800 A met the locked 94-700 A,
    so the build released it; once 90-702 A moved to B, the row's blocker was gone and a change wrote the engine's words
    for the request on the week now (overrides.request_reason), but read every section but a Z section: "sections B, C
    are free now". Now a change reads the term's answer (the move op's place_tba, as the build does): the row calls B
    free and says C is not used, and a row that calls such a section free is read as not true."""
    from scheduler.overrides import request_reason
    from scheduler.webapi import dataset_to_json, dispatch, schedule_from_json

    tba = Section("95-800", "C", "95-800", 12, "F", [], 40, 0)
    ds = _r7_ds([_r7_sec("94-700", "A", "M"), _r7_sec("90-702", "A", "W"), _r7_sec("90-702", "B", "R"),
                 _r7_sec("95-800", "A", "M"), _r7_sec("95-800", "B", "W"), tba], ["94-700", "90-702"], [])
    no = {"place_tba": False}
    built = dispatch({"op": "schedule", "dataset": dataset_to_json(ds), "settings": no, "locks": "keep", "programs": [],
                      "assignments": [["s1", "95-800", "95-800 A", True], ["s1", "94-700", "94-700 A", True],
                                      ["s1", "90-702", "90-702 A", True]], "unplaced": []})
    left_out = " (not used by this build: C has no set time)"
    assert built["unplaced"] == [["s1", "95-800", "none of the 2 sections fit around this student's other courses — A "
                                                  "blocked by 94-700 A (locked); B blocked by 90-702 A (locked)" + left_out]]
    moved = _op_move(ds, built, "90-702", "90-702 B", lock=True, settings=no)
    assert moved["unplaced"] == [["s1", "95-800", "section B is free now"]]
    # once B meets the week too, the words name the left-out section as the build does
    clashed = _op_move(_r7_ds([*ds.sections.values(), _r7_sec("90-702", "C", "W")], ["94-700", "90-702"], []), moved,
                       "90-702", "90-702 C", lock=True, settings=no)
    assert clashed["unplaced"] == [["s1", "95-800", "none of the 2 sections fit around this student's other courses — A "
                                                    "blocked by 94-700 A (locked); B blocked by 90-702 C (locked)" + left_out]]
    # the term answered "yes": C is a section like any other
    yes = _op_move(ds, built, "90-702", "90-702 B", lock=True, settings={"place_tba": True})
    assert yes["unplaced"] == [["s1", "95-800", "sections B, C are free now"]]
    # a row that calls C free in a term that answered "no" is not true: the next change writes the engine's words
    sch, _ = schedule_from_json(moved["assignments"], [], ds)
    assert request_reason(ds, sch, "s1", "95-800", place_tba=False) == "section B is free now"
    assert request_reason(ds, sch, "s1", "95-800") == "sections B, C are free now"
    stale = {**moved, "unplaced": [["s1", "95-800", "sections B, C are free now"]]}
    extra = _r7_ds([*ds.sections.values(), _r7_sec("90-703", "A", "T")], ["94-700", "90-702"], [])
    again = _op_move(extra, stale, "90-703", "90-703 A", lock=True, settings=no)
    assert again["unplaced"] == [["s1", "95-800", "section B is free now"]]
    assert _op_move(extra, stale, "90-703", "90-703 A", lock=True, settings={"place_tba": True})["unplaced"] == \
        stale["unplaced"]
    # a row of a cell's course that called C free goes when the term answered "no", and the cell gets its own row,
    # under its other course (the save gate reads the run's answer too: src/lib/reconcile-parity.test.mjs)
    cell = _r7_ds([*extra.sections.values(), _r7_sec("90-705", "A", "M")], ["94-700", "90-702", "90-705", "95-800"],
                  [("90-705", "95-800")])
    owed = _op_move(cell, stale, "90-703", "90-703 A", lock=True, settings=no)
    assert owed["unplaced"] == [["s1", "90-705", SAVED.format("90-705 or 95-800")]] and _mark_final_misses(cell, owed) == []
    assert _op_move(cell, stale, "90-703", "90-703 A", lock=True, settings={"place_tba": True})["unplaced"] == \
        stale["unplaced"]
    # a course whose every other section has no set time
    only = _r7_ds([_r7_sec("94-700", "A", "M"), _r7_sec("95-800", "A", "M"), tba], ["94-700"], [])
    sch, _ = schedule_from_json([["s1", "94-700", "94-700 A", True]], [], only)
    assert request_reason(only, sch, "s1", "95-800", place_tba=False) == ("none of the 1 section fit around this "
                                                                          "student's other courses — A blocked by 94-700 "
                                                                          "A (locked)" + left_out)
    gone = _r7_ds([_r7_sec("94-700", "A", "M"), tba], ["94-700"], [])
    assert request_reason(gone, sch, "s1", "95-800", place_tba=False) == ("95-800 has no set time this term, and this "
                                                                          "build does not place students in classes "
                                                                          "with no time")


@pytest.mark.parametrize("fallback", ["available", "full", "shared room full", "exempt", "remote"])
def test_released_lock_tries_original_course_after_preferred_course_fails(fallback):
    from scheduler.engine import NOT_TRIED

    original = "90-705"
    picked = "90-703"
    kept = "90-704"
    letter = "Z" if fallback == "remote" else "B"
    alternate = _r7_sec(original, letter, "T")
    other_sections = [_r7_sec(original, "A", "M"), _r7_sec(picked, "A", "M"), _r7_sec(kept, "A", "M")]
    if fallback == "full":
        alternate = replace(alternate, enrolled=alternate.capacity)
    if fallback == "shared room full":
        alternate = _r7_sec(original, "B", "T", cap=10, room="R1", seats=20)
        other_sections.append(replace(_r7_sec("90-708", "A", "T", cap=20, room="R1", seats=20), enrolled=20))
    ds = _r7_ds(
        [alternate, *other_sections],
        [original, picked, kept], [(original, picked)],
        exemptions={"s1": {original}} if fallback == "exempt" else {},
        placements={"s1": {"c0": picked}},
    )
    built = _op_build(ds, rows=[["s1", original, f"{original} A", True], ["s1", kept, f"{kept} A", True]])
    if fallback == "available":
        assert built["assignments"] == [["s1", kept, f"{kept} A", True], ["s1", original, f"{original} B", False]]
        assert built["unplaced"] == []
    else:
        assert built["assignments"] == [["s1", kept, f"{kept} A", True]]
        [reason] = [reason for _, course, reason in built["unplaced"] if course == original]
        assert (NOT_TRIED in reason) == (fallback == "exempt")
    assert _mark_final_misses(ds, built) == []


def test_a_released_lock_the_build_never_tried_says_so():
    """Round 9 (the round 8 review's problem 2, synthetic). s1 is exempt from 90-702, so its cell is waived and no
    requirement owes the office's 90-702 A, which met the locked 90-704 A at once: the build released it. The files give
    s1 90-703 in its cell (the spread of (90-703; 90-707)), so the build asked for 90-703, never for 90-702; a repair took
    s1 onto 90-707, so 90-703 was not placed either. Round 8 made the row 90-702's own, with the engine's words for its
    sections ("section B is free now"), and the Build pages' warning said such a row "could not be placed in another
    section": 90-702 was never tried there. Whether the build should try it is QUESTIONS.md question 15; nothing is
    placed. Now the row says what happened (engine.released_not_tried_reason): the files give 90-703, which the build did
    not place, so the locked 90-702 row was not tried in another section; then the engine's words for its sections. A
    change keeps it while those words are true, and once a section it calls free is not, it says the engine's words for
    the request now."""
    from scheduler.engine import NOT_TRIED, released_not_tried_reason

    waived = _r7_ds([_r7_sec("90-702", "A", "M"), _r7_sec("90-702", "B", "T"), _r7_sec("90-704", "A", "M"),
                     _r7_sec("90-703", "A", "M"), _r7_sec("90-707", "A", "W", cap=2), _r7_sec("90-706", "A", "R")],
                    ["90-703", "90-702", "90-707", "90-706", "90-704"], [("90-703", "90-702"), ("90-703", "90-707")],
                    exemptions={"s1": {"90-702"}}, placements={"s1": {"c1": "ANY"}})
    built = _op_build(waived, rows=[["s1", "90-702", "90-702 A", True], ["s1", "90-704", "90-704 A", True]])
    assert [a[1] for a in built["assignments"]] == ["90-704", "90-706", "90-707"]
    words = ("the files give this student 90-703 in the same requirement, which the build did not place, so the locked "
             "90-702 row (left to the scheduler for a clash) was not tried in another section; section B is free now")
    assert built["unplaced"] == [["s1", "90-702", words]] and NOT_TRIED in words
    assert released_not_tried_reason("90-703", "90-702", "section B is free now") == words
    assert _mark_final_misses(waived, built) == []
    # a change that leaves its words true keeps it; once a section it calls free meets the week, it says the engine's
    # words for the request now
    assert _op_move(waived, built, "90-706", "90-706 A", lock=True)["unplaced"] == built["unplaced"]
    more = replace(waived, sections={**waived.sections, "95-800 A": _r7_sec("95-800", "A", "T")})
    moved = _op_move(more, built, "95-800", "95-800 A", lock=True)
    assert moved["unplaced"] == [["s1", "90-702", "none of the 2 sections fit around this student's other courses — A "
                                                  "blocked by 90-704 A (locked); B blocked by 95-800 A (locked)"]]


@pytest.mark.parametrize("closed_choice", ["NONE", "EXEMPT", "replaced"])
def test_released_lock_does_not_use_a_preference_from_a_different_cell(closed_choice):
    mark = {f"{COURSE_MARK}90-705": "90-707"} if closed_choice == "replaced" else {"c0": closed_choice}
    ds = _r7_ds([_r7_sec("90-705", "A", "M"), _r7_sec("90-705", "B", "T"), _r7_sec("90-703", "A", "M"),
                 _r7_sec("90-704", "A", "M"), _r7_sec("90-706", "A", "W"), _r7_sec("90-707", "A", "R")],
                ["90-705", "90-703", "90-704", "90-706"], [("90-705", "90-703"), ("90-703", "90-706")],
                placements={"s1": {**mark, "c1": "90-703"}})
    built = _op_build(ds, rows=[["s1", "90-705", "90-705 A", True], ["s1", "90-704", "90-704 A", True]])
    expected = [["s1", "90-704", "90-704 A", True]]
    if closed_choice == "replaced":
        expected.append(["s1", "90-707", "90-707 A", False])
    assert built["assignments"] == expected
    if closed_choice == "NONE":
        assert any(reason.startswith("neither option offered") for _, _, reason in built["unplaced"])
    assert _mark_final_misses(ds, built) == []


def test_released_lock_fallback_uses_the_active_cell_regardless_of_workbook_order():
    original, other, picked = "90-705", "90-703", "90-706"
    for order in ((0, 1, 2), (1, 0, 2)):
        choices = [((original, other), "EXEMPT"), ((original, picked), picked), ((other, "90-707"), other)]
        ds = _r7_ds([_r7_sec(original, "A", "M"), _r7_sec(original, "B", "T"), _r7_sec(other, "A", "M"),
                     _r7_sec(picked, "A", "M"), _r7_sec("90-704", "A", "M")],
                    [original, other, picked, "90-704", "90-707"], [choices[i][0] for i in order],
                    placements={"s1": {f"c{j}": choices[i][1] for j, i in enumerate(order)}})
        built = _op_build(ds, rows=[["s1", original, f"{original} A", True], ["s1", "90-704", "90-704 A", True]])
        assert built["assignments"] == [["s1", "90-704", "90-704 A", True], ["s1", original, f"{original} B", False]]
        assert [course for _, course, _ in built["unplaced"]] == [other]
        assert _mark_final_misses(ds, built) == []


def test_one_released_lock_fallback_clears_two_satisfied_choices():
    ds = _r7_ds([_r7_sec("90-705", "A", "M"), _r7_sec("90-705", "B", "T"), _r7_sec("90-703", "A", "M"),
                 _r7_sec("90-706", "A", "M"), _r7_sec("90-704", "A", "M")],
                ["90-705", "90-703", "90-706", "90-704"], [("90-705", "90-703"), ("90-705", "90-706")],
                placements={"s1": {"c0": "90-703", "c1": "90-706"}})
    built = _op_build(ds, rows=[["s1", "90-705", "90-705 A", True], ["s1", "90-704", "90-704 A", True]])
    assert built["assignments"] == [["s1", "90-704", "90-704 A", True], ["s1", "90-705", "90-705 B", False]]
    assert built["unplaced"] == []
    assert _mark_final_misses(ds, built) == []


def _batch(ds: Dataset, version: dict, actions: list) -> list[list[str]]:
    """A batch made as the save makes it (assistant-plan.ts applyAssistantActions: a move keeps the row's lock, a place
    is locked, each takes out the row of its own course; a drop takes out the course and its row), then the rows read
    again as the save reads them (overrides.reconcile_batch)."""
    from scheduler.overrides import reconcile_batch
    from scheduler.webapi import schedule_from_json

    before, _ = schedule_from_json(version["assignments"], version["unplaced"], ds)
    after, _ = schedule_from_json(version["assignments"], version["unplaced"], ds)
    for kind, aid, course, to in actions:
        after.unplaced = [u for u in after.unplaced if not (u.andrew_id == aid and u.course == course)]
        if kind == "drop":
            after.assignments.pop((aid, course), None)
            after.locked.discard((aid, course))
            continue
        if kind == "place":
            after.locked.add((aid, course))
        after.assignments[(aid, course)] = to
    reconcile_batch(ds, before, after)
    return [[u.andrew_id, u.course, u.reason] for u in after.unplaced]


def test_a_batch_takes_out_the_rows_it_made_false_and_keeps_every_true_one():
    """Round 9 (the round 8 review of PR 166, problem 1; synthetic). A batch (an Ask plan, the check's suggestion,
    Review's room fix or swap with another student, Results' drop) was saved as the actions left it, and nothing read
    its rows: a "requirement not met ... still needs 90-706 or 90-702" row stayed once the student held 90-702, and a
    row that named 95-703 C as what blocks its course stayed once the student moved to 95-703 B. Now the save reads
    each changed student's rows again (overrides.reconcile_batch; TS twin advisor-scope.ts reconcileBatch, which the
    versions route reads): a row whose words are not true goes, as the move op's reconcile takes it out, and a
    requirement it listed gets its own row; a row of a course nobody owes is rewritten. A true row stays, also one the
    move op would replace with its requirement's own row, and no row is written for a requirement the batch leaves with
    no course and no row (QUESTIONS.md question 13: an Ask drop may mean to drop a requirement)."""
    from scheduler.check import score
    from scheduler.engine import Settings
    from scheduler.webapi import schedule_from_json

    # a row names as its blocker a section the batch moved the student out of: it goes, and the course gets its own row
    moved = _r7_ds([_r7_sec("95-703", "B", "W"), _r7_sec("95-703", "C", "T"), _r7_sec("95-891", "A", "T")],
                   ["95-703", "95-891"], [])
    clash = "none of the 1 section fit around this student's other courses — A blocked by 95-703 C"
    version = {"assignments": [["s1", "95-703", "95-703 C", False]], "unplaced": [["s1", "95-891", clash]]}
    assert _batch(moved, version, [("move", "s1", "95-703", "95-703 B")]) == [["s1", "95-891", SAVED.format("95-891")]]
    # the same through Review's move op, which reads the student the same way here
    assert _op_move(moved, version, "95-703", "95-703 B")["unplaced"] == [["s1", "95-891", SAVED.format("95-891")]]
    # a "requirement not met" row for a requirement the batch met with its other course goes
    cell = _r7_ds([_r7_sec("90-706", "A", "M"), _r7_sec("90-702", "A", "T"), _r7_sec("90-702", "B", "W"),
                   _r7_sec("94-700", "A", "R")], ["90-706", "90-702", "94-700"], [("90-706", "90-702")])
    unmet = "requirement not met: this student still needs 90-706 or 90-702, and the build added no course for it."
    rows = {"assignments": [["s1", "94-700", "94-700 A", True]],
            "unplaced": [["s1", "90-706", unmet], ["s1", "90-702", "section B is free now"]]}
    assert _batch(cell, rows, [("place", "s1", "90-702", "90-702 B")]) == []
    # the check's score counts the rows the save keeps: placing 90-702 B leaves no row, not the 90-706 row
    sch, _ = schedule_from_json(rows["assignments"], rows["unplaced"], cell)
    scored = score(cell, sch, Settings(), [{"id": "p", "changes": [{"andrew_id": "s1", "course": "90-702",
                                                                    "to": "90-702 B"}]}])
    assert scored["base"]["unplaced"] == 2 and [a["after"]["unplaced"] for a in scored["accepted"]] == [0]
    # A true held row stays on either save path (QUESTIONS.md question 12).
    held = _r7_ds([_r7_sec("90-703", "A", "M"), _r7_sec("90-701", "A", "M"), _r7_sec("90-702", "A", "M"),
                   _r7_sec("94-700", "A", "T"), _r7_sec("94-700", "B", "W")], ["90-703", "90-701", "90-702", "94-700"],
                  [("90-703", "90-701"), ("90-701", "90-702")])
    row = ("already has an alternative: 90-703 A, an alternative to 90-701 in the files, is already placed (locked), so "
           "90-701 was not added: a student takes one of them.")
    v = {"assignments": [["s1", "90-703", "90-703 A", True], ["s1", "94-700", "94-700 A", False]],
         "unplaced": [["s1", "90-701", row]]}
    assert _batch(held, v, [("move", "s1", "94-700", "94-700 B")]) == [["s1", "90-701", row]]
    assert _op_move(held, v, "94-700", "94-700 B")["unplaced"] == [["s1", "90-701", row]]
    # An unconfirmed drop leaves a missing requirement, and a row of a course nobody
    # owes that named the dropped section as its blocker says the engine's words for the request now
    drop = _r7_ds([_r7_sec("90-701", "A", "R"), _r7_sec("94-700", "A", "M"), _r7_sec("95-800", "A", "M"),
                   _r7_sec("95-800", "B", "R")], ["90-701", "94-700"], [])
    elective = ("none of the 2 sections fit around this student's other courses — A blocked by 94-700 A (locked); B "
                "blocked by 90-701 A")
    v = {"assignments": [["s1", "90-701", "90-701 A", False], ["s1", "94-700", "94-700 A", True]],
         "unplaced": [["s1", "95-800", elective]]}
    assert _batch(drop, v, [("drop", "s1", "90-701", None)]) == [
        ["s1", "95-800", "section B is free now"], ["s1", "90-701", SAVED.format("90-701")],
    ]
    assert _mark_final_misses(drop, {"assignments": [v["assignments"][1]], "unplaced": [["s1", "95-800", "x"]]}) == \
        [("90-701",)]
    # a batch that changes nothing of the student reads nothing
    assert _batch(moved, version, []) == version["unplaced"]
