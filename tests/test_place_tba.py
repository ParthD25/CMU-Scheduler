"""The TBA question (the owner, 2026-11-19 late): before a build the app asks once per term whether to place students in
classes with no set time (TBA). Settings.place_tba holds the answer.

* True (and a term that has not answered): today's behaviour, a TBA section takes students like any section.
* False: the build puts nobody new in a section with no meeting time (models.build_may_fill). Kept rows there stay.
  Each request left out reads "<course> has no set time this term, and this build does not place students in classes
  with no time" (one text per course, so Needs attention shows one line per class), the run says which classes were
  left out, and the op's independent check (webapi.rows_the_build_may_not_add) names a row the build should not have.
The TypeScript twin of the predicate and the check is pinned with the same cases in src/lib/section-kind.test.mjs.
"""
from __future__ import annotations

import pytest

from scheduler import balance
from scheduler.engine import TBA_LEFT_OUT, Settings, run
from scheduler.metrics import TBA_NOT_FILLED_NOTE, section_report
from scheduler.models import FILL_BY_SEATS, Dataset, Meeting, PlacementGroup, Program, Schedule, Section, Student, build_may_fill
from scheduler.webapi import (TBA_FIX, TBA_PICK_NOTE, UNFILLABLE_CHECK_WARNING, PayloadError, dataset_to_json, dispatch,
                              rows_the_build_may_not_add, schedule_to_json, settings_from_json, tba_note)

NO = Settings(place_tba=False)


def timed(course, letter, cap=40, slot=("MW", 570, 650)):
    return Section(course, letter, f"Course {course}", 12, "F", [Meeting(*slot)], cap, 0, max_enrollment=cap)


def tba(course, letter, cap=40):
    return Section(course, letter, f"Course {course}", 12, "F", [], cap, 0, max_enrollment=cap)


def term(sections, cores, n=4, program="MS-DA", either=None):
    """`either`: the courses of one "either, fill by seats" group every student has (Erin's choice on the Master)."""
    students = {f"s{i}": Student(f"s{i}", program) for i in range(n)}
    groups = [PlacementGroup("g1", tuple(either), (program,))] if either else []
    placements = {a: {"g1": FILL_BY_SEATS} for a in students} if either else {}
    return Dataset(sections={s.key: s for s in sections}, students=students,
                   programs={program: Program(program, cores)}, exemptions={}, placements=placements,
                   placement_groups=groups)


def reason(course):
    return f"{course} {TBA_LEFT_OUT}"


def test_the_predicate():
    a, b = timed("90-777", "A"), tba("93-861", "A")
    assert build_may_fill(a) and build_may_fill(b)  # the default is today's behaviour
    assert build_may_fill(a, True) and build_may_fill(b, True)
    assert build_may_fill(a, False) and not build_may_fill(b, False)


def test_settings_carry_the_answer_and_refuse_a_non_boolean():
    assert Settings().place_tba is True
    assert Settings.from_dict(Settings(place_tba=False).to_dict()).place_tba is False
    assert settings_from_json({"place_tba": False}).place_tba is False
    assert settings_from_json({}).place_tba is True  # the parser default (display / interaction ops)
    # 2026-11-20 external review: the build op passes place_tba_default=False, so no answer on the wire excludes
    assert settings_from_json({}, place_tba_default=False).place_tba is False
    assert settings_from_json({"place_tba": True}, place_tba_default=False).place_tba is True  # an explicit answer wins
    for bad in ("no", 0, None, 1):
        with pytest.raises(PayloadError, match="setting 'place_tba' must be true or false"):
            settings_from_json({"place_tba": bad})


def test_a_default_settings_or_explicit_yes_places_students_in_a_tba_class():
    # the engine's dataclass default stays True, so a Settings() or an explicit yes places in the TBA class. A build
    # that omits the answer on the wire excludes instead (op_schedule forces absent to False); that is the op-level test.
    ds = term([tba("93-861", "A"), timed("90-777", "A")], ["93-861", "90-777"])
    for settings in (Settings(), Settings(place_tba=True)):
        sch = run(ds, settings)
        assert not sch.unplaced
        assert sum(1 for k in sch.assignments.values() if k == "93-861 A") == 4


def test_no_places_nobody_in_a_tba_class_and_lists_one_reason_per_course():
    ds = term([tba("93-861", "A"), timed("90-777", "A")], ["93-861", "90-777"])
    sch = run(ds, NO)
    assert "93-861 A" not in sch.assignments.values()
    assert sorted(u.andrew_id for u in sch.unplaced) == ["s0", "s1", "s2", "s3"]
    assert {(u.course, u.reason) for u in sch.unplaced} == {("93-861", reason("93-861"))}
    assert reason("93-861") == ("93-861 has no set time this term, and this build does not place students in classes "
                                "with no time")
    assert sum(1 for k in sch.assignments.values() if k == "90-777 A") == 4  # the timed course is placed as before


def test_no_keeps_the_kept_rows_in_a_tba_class():
    ds = term([tba("93-861", "A"), timed("90-777", "A")], ["93-861", "90-777"])
    base = Schedule(assignments={("s0", "93-861"): "93-861 A", ("s1", "93-861"): "93-861 A"},
                    locked={("s0", "93-861")})
    sch = run(ds, NO, base=base)
    assert sch.assignments[("s0", "93-861")] == "93-861 A" and ("s0", "93-861") in sch.locked
    # s1's row was not locked: it is not kept, so the build does not put it back
    assert ("s1", "93-861") not in sch.assignments
    assert sorted(u.andrew_id for u in sch.unplaced) == ["s1", "s2", "s3"]
    assert rows_the_build_may_not_add(ds, sch, base, set(), False) == []
    # a row of a student outside the build's programs is kept too
    ds.students["o1"] = Student("o1", "OTHER")
    ds.programs["OTHER"] = Program("OTHER", [])
    base.assignments[("o1", "93-861")] = "93-861 A"
    sch = run(ds, NO, base=base, programs={"MS-DA"})
    assert sch.assignments[("o1", "93-861")] == "93-861 A"
    assert rows_the_build_may_not_add(ds, sch, base, {"MS-DA"}, False) == []


def test_a_course_with_a_timed_and_a_tba_section_uses_the_timed_one_only():
    ds = term([timed("95-119", "A", cap=10), tba("95-119", "B", cap=10)], ["95-119"], n=6)
    sch = run(ds)
    assert sorted(sch.assignments.values()).count("95-119 B") == 3  # yes: split evenly as before
    sch = run(ds, NO)
    assert set(sch.assignments.values()) == {"95-119 A"} and len(sch.assignments) == 6 and not sch.unplaced
    rows = section_report(ds, sch, place_tba=False).set_index("section")
    assert rows.loc["A", "target"] == 6 and rows.loc["B", "target"] == 0  # B's target is its own load
    assert rows.loc["A", "course_spread"] == 0
    assert TBA_NOT_FILLED_NOTE in rows.loc["B", "capacity_note"]
    assert TBA_NOT_FILLED_NOTE not in rows.loc["A", "capacity_note"]
    assert balance.uneven_reasons(ds, sch, place_tba=False) == {}
    # read as if the build had used B, A at 6 / B at 0 is uneven: the answer changes how the report reads the course
    assert "95-119" in balance.uneven_reasons(ds, sch)


def test_a_full_timed_section_names_the_tba_section_it_did_not_use():
    ds = term([timed("95-119", "A", cap=2), tba("95-119", "B", cap=10)], ["95-119"], n=4)
    sch = run(ds, NO)
    assert len(sch.unplaced) == 2
    for u in sch.unplaced:
        assert u.reason.startswith("no seat") and u.reason.endswith("(not used by this build: B has no set time)")


def test_fill_by_seats_takes_the_option_with_a_set_time():
    ds = term([tba("95-119", "A", cap=40), timed("94-125", "A", cap=2)], ["95-119", "94-125"], n=3, either=["95-119", "94-125"])
    assert ds.fill_by_seats("s0")
    sch = run(ds, NO)
    assert "95-119 A" not in sch.assignments.values()
    assert sorted(sch.assignments.values()) == ["94-125 A", "94-125 A"]


def test_only_tba_options_of_a_fill_by_seats_group_read_as_left_out():
    ds = term([tba("95-119", "A"), tba("94-125", "A")], ["95-119", "94-125"], n=2, either=["95-119", "94-125"])
    assert ds.fill_by_seats("s0")
    sch = run(ds, NO)
    assert not sch.assignments and len(sch.unplaced) == 2
    assert all(u.reason.endswith(TBA_LEFT_OUT) for u in sch.unplaced)


def test_the_run_note_with_and_without_rows_left_out():
    ds = term([tba("93-861", "A"), tba("94-125", "A"), timed("90-777", "A")], ["93-861", "94-125", "90-777"], n=3)
    sch = run(ds, NO)
    assert tba_note(sch, NO) == ("This build does not place students in classes with no set time (TBA). Left out: "
                                 "93-861 (3 students), 94-125 (3 students). Needs attention lists them, one line per "
                                 "class.")
    assert tba_note(sch, Settings()) is None
    ds = term([timed("90-777", "A")], ["90-777"])
    assert tba_note(run(ds, NO), NO) == ("This build does not place students in classes with no set time (TBA). No "
                                         "required class was left out.")


def test_the_schedule_op_echoes_the_answer_and_gives_the_plain_fix():
    ds = term([tba("93-861", "A"), timed("90-777", "A")], ["93-861", "90-777"], n=2)
    body = {"op": "schedule", "dataset": dataset_to_json(ds), "settings": {"place_tba": False}, "locks": "keep"}
    answer = dispatch(body)
    assert answer["settings"]["place_tba"] is False
    assert [u[2] for u in answer["unplaced"]] == [reason("93-861")] * 2
    assert answer["suggest_fix"] == [TBA_FIX, TBA_FIX]
    assert TBA_FIX["text"] == "Place the student by hand in Review if they should take it."
    assert any(w.startswith("This build does not place students in classes with no set time") for w in answer["warnings"])
    assert UNFILLABLE_CHECK_WARNING not in answer["warnings"]
    sec = {r["key"]: r for r in answer["section_report"]}
    assert TBA_NOT_FILLED_NOTE in sec["93-861 A"]["capacity_note"]
    # yes: placed, no note
    body["settings"] = {"place_tba": True}
    answer = dispatch(body)
    assert answer["settings"]["place_tba"] is True and not answer["unplaced"]
    assert not any("no set time (TBA)" in w for w in answer["warnings"])
    # no answer on the wire (the key missing): the build excludes, as an explicit no (2026-11-20 external review)
    body["settings"] = {}
    answer = dispatch(body)
    assert answer["settings"]["place_tba"] is False
    assert [u[2] for u in answer["unplaced"]] == [reason("93-861")] * 2
    assert answer["suggest_fix"] == [TBA_FIX, TBA_FIX]
    assert any(w.startswith("This build does not place students in classes with no set time") for w in answer["warnings"])


def test_the_schedule_op_with_no_settings_key_at_all_excludes_tba():
    # the build wire omits 'settings' entirely: op_schedule reads an absent place_tba as exclude, lists the students one
    # line per class and echoes place_tba False.
    ds = term([tba("93-861", "A"), timed("90-777", "A")], ["93-861", "90-777"], n=3)
    answer = dispatch({"op": "schedule", "dataset": dataset_to_json(ds), "locks": "keep"})
    assert answer["settings"]["place_tba"] is False
    assert "93-861 A" not in [a[2] for a in answer["assignments"]]
    assert sorted(u[0] for u in answer["unplaced"]) == ["s0", "s1", "s2"]
    assert all(u[2] == reason("93-861") for u in answer["unplaced"])
    assert any(w == ("This build does not place students in classes with no set time (TBA). Left out: "
                     "93-861 (3 students). Needs attention lists them, one line per class.")
               for w in answer["warnings"])


def test_the_independent_check_names_a_planted_row():
    ds = term([tba("93-861", "A"), timed("90-777", "A")], ["93-861", "90-777"], n=2)
    base = Schedule(assignments={("s0", "93-861"): "93-861 A"}, locked={("s0", "93-861")})
    planted = Schedule(assignments={("s0", "93-861"): "93-861 A", ("s1", "93-861"): "93-861 A"},
                       locked={("s0", "93-861")})
    assert rows_the_build_may_not_add(ds, planted, base, set(), False) == ["s1 in 93-861 A"]
    assert rows_the_build_may_not_add(ds, planted, base, set(), True) == []
    # the locked row moved to another section is not a kept row
    assert rows_the_build_may_not_add(ds, planted, Schedule(), set(), False) == ["s0 in 93-861 A", "s1 in 93-861 A"]


def test_the_move_preview_never_rates_a_tba_section_when_the_run_said_no():
    ds = term([timed("95-119", "A", cap=10), tba("95-119", "B", cap=10)], ["95-119"], n=2)
    sch = run(ds, NO)
    assignments, unplaced = schedule_to_json(sch)
    body = {"op": "preview_move", "dataset": dataset_to_json(ds), "assignments": assignments, "unplaced": unplaced,
            "settings": {"place_tba": False}, "andrew_id": "s0", "course": "95-119"}
    answer = dispatch(body)
    cands = {c["section_key"]: c for c in answer["candidates"]}
    assert TBA_PICK_NOTE in cands["95-119 B"]["notes"] and cands["95-119 B"]["verdict"] == "warn"
    assert "Best fit" not in cands["95-119 B"]["notes"] and answer["best"] != "95-119 B"
    assert "95-119 B" not in answer["targets"]
    assert TBA_PICK_NOTE == "No set time. This build did not place students here. You can still pick it."
    # yes: B is an ordinary candidate with a target
    body["settings"] = {}
    answer = dispatch(body)
    cands = {c["section_key"]: c for c in answer["candidates"]}
    assert TBA_PICK_NOTE not in cands["95-119 B"]["notes"] and "95-119 B" in answer["targets"]


def test_review_a_clash_with_the_timed_section_names_the_tba_section_and_the_note_counts_it():
    """Review finding: the only section that would fit has no set time. The reason says the build left it out, and the
    run note counts the class (before, the reason was a plain clash and the note said nothing was left out)."""
    ds = term([timed("95-119", "A"), tba("95-119", "B"), timed("90-777", "A")], ["95-119", "90-777"], n=1)
    assert not run(ds, Settings(place_tba=True)).unplaced
    sch = run(ds, NO)
    assert [(u.course, u.reason) for u in sch.unplaced] == [
        ("95-119", "none of the 1 section fit around this student's other courses — A blocked by 90-777 A "
                   "(not used by this build: B has no set time)")]
    assert tba_note(sch, NO) == ("This build does not place students in classes with no set time (TBA). Left out: "
                                 "95-119 (1 student). Needs attention lists them, one line per class.")


def test_review_a_full_timed_section_counts_in_the_note():
    ds = term([timed("95-119", "A", cap=2), tba("95-119", "B", cap=10)], ["95-119"], n=4)
    assert tba_note(run(ds, NO), NO) == ("This build does not place students in classes with no set time (TBA). Left "
                                         "out: 95-119 (2 students). Needs attention lists them, one line per class.")


def test_review_an_either_group_of_a_z_only_and_a_tba_only_course_names_both():
    z1 = Section("95-119", "Z1", "Course 95-119", 12, "F", [Meeting("MW", 570, 650)], 40, 0, max_enrollment=40)
    ds = term([z1, tba("94-125", "A")], ["95-119", "94-125"], n=1, either=["95-119", "94-125"])
    sch = run(ds, NO)
    assert [u.reason for u in sch.unplaced] == [
        "95-119 has only Z sections this term (Z1), and the scheduler does not place students in Z sections; "
        f"94-125 {TBA_LEFT_OUT}"]
    assert tba_note(sch, NO) == ("This build does not place students in classes with no set time (TBA). Left out: "
                                 "94-125 (1 student). Needs attention lists them, one line per class.")


def test_review_the_fix_never_offers_a_tba_section_when_the_run_said_no():
    """Review finding: A is full, B has no set time. With "no" the Suggested fix never names B as a place to go."""
    from scheduler.overrides import alternates_for, suggest_fix
    ds = term([timed("93-861", "A", cap=1), tba("93-861", "B", cap=10)], ["93-861"], n=2)
    sch = run(ds, NO)
    [u] = sch.unplaced
    fix = suggest_fix(ds, sch, u.andrew_id, u.course, place_tba=False)
    assert "93-861 B" not in fix["text"] and all(a["key"] != "93-861 B" for a in fix.get("alternates", []))
    assert fix["text"].startswith("No conflict, but every section that fits is full: 93-861 A")
    assert [a["key"] for a in alternates_for(ds, sch, u.andrew_id, u.course, place_tba=False)] == ["93-861 A"]
    # yes (and a caller that does not say): B is an ordinary section, as before
    assert suggest_fix(ds, sch, u.andrew_id, u.course)["text"] == "93-861 B has no conflict; assign it in Review"
    # every section closed for this build: the plain fix, no search
    ds = term([tba("93-861", "A")], ["93-861"], n=1)
    assert suggest_fix(ds, run(ds, NO), "s0", "93-861", place_tba=False) == TBA_FIX
