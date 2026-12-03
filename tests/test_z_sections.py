"""Z sections (2026-11-20, the build plan's section 7): a section whose letter starts with Z is never placed
automatically, by section letter only. A person can still place a student there by hand.

* The engine never places, repairs, balances, shortens a day or relieves a full section INTO a Z section
  (models.build_may_fill; engine._State.options). Kept rows there stay (a locked row, a student outside the build).
* Z sections leave the targets, the evenness, the free-seat counts and the spread (balance.SPREAD_MEASURE 3).
* No suggestion offers one (overrides.alternates_for, suggest_fix, the move preview's Best fit and targets).
* A required course with only Z sections lists its students under needs attention with one plain reason.
* One run note names the students kept in a Z section (webapi.z_kept_note).
The TypeScript twin of the rule is pinned with the same cases in src/lib/section-kind.test.mjs. Synthetic ids only.
"""
from __future__ import annotations

from scheduler import balance
from scheduler.engine import (Settings, _rebalance, _relieve_capacity, _shorten_days, _State, clashing_locks_to_release,
                              run)
from scheduler.metrics import Z_SECTION_NOTE, capacity_reason, section_report, summarize
from scheduler.models import (FILL_BY_SEATS, Z_ONLY, Dataset, Meeting, PlacementGroup, Program, Schedule, Section,
                              Student, build_may_fill, is_z_letter, z_only_reason)
from scheduler.overrides import Z_ONLY_FIX, alternates_for, suggest_fix
from scheduler.webapi import (UNFILLABLE_CHECK_WARNING, Z_PICK_NOTE, dataset_to_json, dispatch,
                              rows_the_build_may_not_add, schedule_to_json, z_kept_note)

MW, TR, F = ("MW", 570, 650), ("TR", 570, 650), ("F", 570, 650)


def sec(course, letter, cap=40, *meetings, room="", seats=0):
    """A section with a typed max of `cap`, meeting at each (days, start, end); none: no set time."""
    return Section(course, letter, f"Course {course}", 12, "F", [Meeting(*m) for m in meetings], cap, 0, room, seats,
                   max_enrollment=cap)


def term(sections, cores, n=4, program="MS-DA", either=None):
    students = {f"s{i}": Student(f"s{i}", program) for i in range(n)}
    groups = [PlacementGroup("g1", tuple(either), (program,))] if either else []
    placements = {a: {"g1": FILL_BY_SEATS} for a in students} if either else {}
    return Dataset(sections={s.key: s for s in sections}, students=students,
                   programs={program: Program(program, cores)}, exemptions={}, placements=placements,
                   placement_groups=groups, records_max=True)


def state(ds, where, locked=()):
    st = _State(ds, Settings(), Schedule(), load={k: s.enrolled for k, s in ds.sections.items()})
    for aid, key in where.items():
        st.add(aid, ds.sections[key])
    st.schedule.locked |= set(locked)
    st.fixed = {k: s.enrolled for k, s in ds.sections.items()}
    return st


def test_the_rule_is_the_letter_only():
    for letter in ("Z", "Z1", "Z2", "ZA", "ZB", "ZC", " z1 ", "z"):
        assert is_z_letter(letter), letter
    for letter in ("A", "AZ", "W1", "L", "A1Z", ""):
        assert not is_z_letter(letter), letter
    timed_z, untimed_z = sec("95-874", "Z1", 30, MW), sec("95-796", "Z1", 30)
    assert timed_z.z_section and untimed_z.z_section and not sec("90-872", "W1", 30).z_section
    for place_tba in (True, False):
        assert not build_may_fill(timed_z, place_tba) and not build_may_fill(untimed_z, place_tba)
    # a remote section with another letter is an ordinary section: the room never decides
    remote = sec("90-872", "A1", 30, MW, room="CMU REMOTE")
    assert not remote.z_section and build_may_fill(remote)


def test_a_build_never_places_a_student_in_a_z_section():
    """A1 (max 3) and Z1 (max 30), 6 students. Before 2026-11-20 the split by max put 1 in A1 and 5 in Z1. Now A1 takes
    3 and the other 3 are listed under needs attention, the reason naming Z1 as not used."""
    ds = term([sec("95-898", "A1", 3, MW), sec("95-898", "Z1", 30)], ["95-898"], n=6)
    sch = run(ds)
    assert sch.section_counts() == {"95-898 A1": 3}
    assert len(sch.unplaced) == 3
    for u in sch.unplaced:
        assert u.reason.startswith("no seat: every section of 95-898 is full")
        assert u.reason.endswith("(not used by this build: Z1 is a Z section)")
    two = term([sec("95-898", "A1", 1, MW), sec("95-898", "Z1", 30), sec("95-898", "Z2", 30, TR)], ["95-898"], n=2)
    assert run(two).unplaced[0].reason.endswith("(not used by this build: Z1 and Z2 are Z sections)")


def test_a_required_course_with_only_z_sections_lists_one_reason_for_every_student():
    ds = term([sec("95-898", "Z1", 30), sec("95-898", "Z2", 30, MW), sec("90-777", "A", 40, TR)], ["95-898", "90-777"])
    sch = run(ds)
    assert sch.section_counts() == {"90-777 A": 4}
    assert {(u.course, u.reason) for u in sch.unplaced} == {("95-898", z_only_reason("95-898", ["Z1", "Z2"]))}
    assert len(sch.unplaced) == 4
    assert z_only_reason("95-898", ["Z1"]) == ("95-898 has only Z sections this term (Z1), and the scheduler does not "
                                               "place students in Z sections")
    assert z_only_reason("95-898", ["Z1"]).endswith(Z_ONLY)
    # the op gives the plain fix, and nothing searches for a section
    body = {"op": "schedule", "dataset": dataset_to_json(ds), "settings": {}, "locks": "keep"}
    answer = dispatch(body)
    assert answer["suggest_fix"] == [Z_ONLY_FIX] * 4
    assert Z_ONLY_FIX["text"] == "Place the student in the Z section by hand in Review if they should take it."
    assert UNFILLABLE_CHECK_WARNING not in answer["warnings"]


def test_a_z_section_is_never_a_balancing_target():
    a, z = sec("70-700", "A", 20, MW), sec("70-700", "Z1", 20, TR)
    people = [f"s{i:02d}" for i in range(20)]
    ds = term([a, z], ["70-700"], n=0)
    ds.students.update({p: Student(p, "MS-DA") for p in people})
    st = state(ds, {p: "70-700 A" for p in people})
    assert _rebalance(st, set(people)) == 0
    assert (st.load["70-700 A"], st.load["70-700 Z1"]) == (20, 0)


def test_a_z_section_is_never_where_a_long_day_is_shortened():
    a, z = sec("70-700", "A", 20, ("M", 1080, 1160)), sec("70-700", "Z1", 20, ("T", 570, 650))
    early = Section("71-100", "A", "Early", 12, "F", [Meeting("M", 480, 560)], 0)
    ds = term([a, z, early], ["70-700", "71-100"], n=1)
    st = state(ds, {"s0": "70-700 A"})
    st.add("s0", early)  # Monday 8:00 to 19:20, a long day; Z1 on Tuesday would end it
    _shorten_days(st, {"s0"})
    assert st.placed["s0"]["70-700"].key == "70-700 A"


def test_a_full_section_is_never_relieved_into_a_z_section():
    a, z = sec("70-700", "A", 2, MW), sec("70-700", "Z1", 20, TR)
    ds = term([a, z], ["70-700"], n=4)
    st = state(ds, {f"s{i}": "70-700 A" for i in range(4)})
    assert st.occ.over_by(st.load, "70-700 A")
    assert _relieve_capacity(st, {f"s{i}" for i in range(4)}) == 0
    assert st.load["70-700 Z1"] == 0


def test_z_seats_are_never_free_seats_for_fill_by_seats():
    """An "either, fill by seats" pick between 95-119 (A with 1 seat, Z1 with 40) and 94-125 (A with 3), 4 students.
    Counting Z1, 95-119 had 41 free seats and took 3 of the 4 (2 of them into Z1). Without it the split is by 1 / 3
    seats: one student in 95-119 A, three in 94-125 A, nobody in Z1 and nobody left out."""
    ds = term([sec("95-119", "A", 1, MW), sec("95-119", "Z1", 40), sec("94-125", "A", 3, TR)], ["95-119", "94-125"],
              n=4, either=["95-119", "94-125"])
    assert ds.fill_by_seats("s0")
    sch = run(ds)
    assert sch.section_counts() == {"95-119 A": 1, "94-125 A": 3} and not sch.unplaced


def test_a_kept_locked_row_in_a_z_section_stays_counts_as_the_course_and_is_still_clash_checked():
    ds = term([sec("95-874", "Z1", 30, MW), sec("95-874", "A", 30, F), sec("90-777", "A", 40, MW),
               sec("90-777", "B", 40, TR)], ["95-874", "90-777"], n=2)
    base = Schedule(assignments={("s0", "95-874"): "95-874 Z1"}, locked={("s0", "95-874")})
    sch = run(ds, base=base)
    assert sch.assignments[("s0", "95-874")] == "95-874 Z1" and ("s0", "95-874") in sch.locked
    assert sch.assignments[("s0", "90-777")] == "90-777 B", "Z1 meets MW 9:30: 90-777 A would clash"
    assert sch.assignments[("s1", "95-874")] == "95-874 A", "the build adds nobody to Z1"
    assert not sch.unplaced
    assert rows_the_build_may_not_add(ds, sch, base, set()) == []
    assert z_kept_note(ds, sch) == ("1 student is in a Z section, kept as placed: s0 (95-874 Z1). The scheduler does "
                                    "not place students in Z sections.")
    # an unlocked row in a Z section is not kept: the build places that student elsewhere
    loose = run(ds, base=Schedule(assignments={("s0", "95-874"): "95-874 Z1"}))
    assert loose.assignments[("s0", "95-874")] == "95-874 A" and z_kept_note(ds, loose) is None


def test_a_row_of_a_student_outside_the_build_stays_in_a_z_section():
    ds = term([sec("95-874", "Z1", 30, MW), sec("95-874", "A", 30, F)], ["95-874"], n=1)
    ds.students["o1"] = Student("o1", "OTHER")
    ds.programs["OTHER"] = Program("OTHER", [])
    base = Schedule(assignments={("o1", "95-874"): "95-874 Z1"})
    sch = run(ds, base=base, programs={"MS-DA"})
    assert sch.assignments[("o1", "95-874")] == "95-874 Z1"
    assert sch.assignments[("s0", "95-874")] == "95-874 A"
    assert rows_the_build_may_not_add(ds, sch, base, {"MS-DA"}) == []


def test_the_z_run_note_names_each_kept_student():
    ds = term([sec("95-796", "Z1", 30), sec("95-866", "Z2", 30, MW), sec("95-866", "A", 30, TR)], [], n=0)
    sch = Schedule(assignments={("test0001", "95-796"): "95-796 Z1", ("test0002", "95-866"): "95-866 Z2"})
    assert z_kept_note(ds, sch) == ("2 students are in Z sections, kept as placed: test0001 (95-796 Z1), test0002 "
                                    "(95-866 Z2). The scheduler does not place students in Z sections.")
    assert z_kept_note(ds, Schedule()) is None


def test_the_report_reads_the_targets_and_the_spread_without_the_z_section():
    a, b, z = sec("70-700", "A", 40, MW), sec("70-700", "B", 40, TR), sec("70-700", "Z1", 40, F)
    ds = term([a, b, z], ["70-700"], n=40)
    sch = Schedule(assignments={(f"s{i}", "70-700"): "70-700 A" if i < 20 else "70-700 B" for i in range(40)})
    rows = section_report(ds, sch).set_index("section")
    assert list(rows["target"]) == [20.0, 20.0, 0.0] and set(rows["course_spread"]) == {0.0}
    assert rows.loc["Z1", "capacity_note"].startswith(Z_SECTION_NOTE)
    assert Z_SECTION_NOTE == "Z section: the scheduler does not place students here."
    assert Z_SECTION_NOTE not in rows.loc["A", "capacity_note"]
    assert balance.uneven_reasons(ds, sch) == {}
    s = summarize(ds, sch)
    assert (s.max_section_spread, s.spread_measure) == (0.0, 3) and balance.SPREAD_MEASURE == 3
    # a kept row in Z1: its target is its own load, and the Why counts it
    sch.assignments[("s0", "70-700")] = "70-700 Z1"
    rows = section_report(ds, sch).set_index("section")
    assert rows.loc["Z1", "target"] == 1.0
    assert rows.loc["Z1", "capacity_note"].startswith(f"{Z_SECTION_NOTE} Kept as placed: 1 student.")


def test_over_the_max_never_counts_a_z_section_as_a_place_to_move_to():
    a, z = sec("70-700", "A", 2, MW), sec("70-700", "Z1", 20, TR)
    ds = term([a, z], ["70-700"], n=3)
    sch = Schedule(assignments={(f"s{i}", "70-700"): "70-700 A" for i in range(3)})
    why = capacity_reason(ds, sch, a)
    assert why == ("Over its max by 1 (3 / 2). The other sections of 70-700 are Z sections, where the scheduler does "
                   "not place students.")


def test_no_suggestion_offers_a_z_section():
    ds = term([sec("90-777", "A", 40, MW), sec("90-777", "Z1", 40, TR), sec("90-777", "B", 40, F),
               sec("95-703", "A", 40, MW)], ["90-777", "95-703"], n=1)
    sch = Schedule(assignments={("s0", "95-703"): "95-703 A"}, unplaced=[])
    keys = [a["key"] for a in alternates_for(ds, sch, "s0", "90-777")]
    assert keys == ["90-777 B", "90-777 A"], "Z1 is never an alternate"
    fix = suggest_fix(ds, sch, "s0", "90-777")
    assert fix["text"] == "90-777 B has no conflict; assign it in Review"
    assert all(a["key"] != "90-777 Z1" for a in fix["alternates"])
    # a course with only Z sections: the plain fix, no search
    only = term([sec("95-898", "Z1", 30, TR)], ["95-898"], n=1)
    assert suggest_fix(only, Schedule(), "s0", "95-898") == Z_ONLY_FIX
    assert alternates_for(only, Schedule(), "s0", "95-898") == []


def test_the_move_preview_lists_a_z_section_with_a_note_and_never_as_best_fit():
    ds = term([sec("95-119", "A", 10, MW), sec("95-119", "Z1", 10, TR)], ["95-119"], n=2)
    sch = run(ds)
    assert sch.section_counts() == {"95-119 A": 2}
    assignments, unplaced = schedule_to_json(sch)
    body = {"op": "preview_move", "dataset": dataset_to_json(ds), "assignments": assignments, "unplaced": unplaced,
            "settings": {}, "andrew_id": "s0", "course": "95-119"}
    answer = dispatch(body)
    cands = {c["section_key"]: c for c in answer["candidates"]}
    assert set(cands) == {"95-119 A", "95-119 Z1"}, "a person can still pick it"
    assert Z_PICK_NOTE in cands["95-119 Z1"]["notes"] and cands["95-119 Z1"]["verdict"] == "warn"
    assert "Best fit" not in cands["95-119 Z1"]["notes"] and answer["best"] != "95-119 Z1"
    assert "95-119 Z1" not in answer["targets"]
    assert Z_PICK_NOTE == "Z section. The scheduler does not place students here. You can still pick it."
    # a hand move there is still allowed
    move = {**body, "op": "apply_move", "to": "95-119 Z1", "reason": "the student asked for the remote section"}
    moved = dispatch(move)
    assert [a for a in moved["assignments"] if a[0] == "s0"][0][2] == "95-119 Z1"


def test_a_clashing_lock_pair_counts_no_z_section_as_somewhere_to_go():
    """95-873 has A (MW 9:30) and Z1 (TR 2:00); 90-711 has A and B, both MW 9:30. Counting Z1, the two courses tie and
    95-873 (the later key) was released, Z1 being the section that "fits". Without it 90-711 has more sections, so 90-711
    is released (neither side has a real section that fits: the plain rule stands). TS twin: releaseLockedClashes."""
    am, pm = ("MW", 570, 650), ("TR", 840, 920)
    ds = Dataset(sections={s.key: s for s in [sec("95-873", "A", 20, am), sec("95-873", "Z1", 20, pm),
                                              sec("90-711", "A", 20, am), sec("90-711", "B", 20, am)]},
                 students={"s0": Student("s0", "MSPPM")}, programs={"MSPPM": Program("MSPPM", ["95-873", "90-711"])},
                 exemptions={})
    base = Schedule({("s0", "95-873"): "95-873 A", ("s0", "90-711"): "90-711 A"},
                    locked={("s0", "95-873"), ("s0", "90-711")})
    assert clashing_locks_to_release(ds, base, {"s0"}) == {("s0", "90-711")}


def test_the_independent_check_names_a_planted_row_in_a_z_section_whatever_the_tba_answer():
    ds = term([sec("95-874", "Z1", 30, MW), sec("95-874", "A", 30, F)], ["95-874"], n=2)
    base = Schedule(assignments={("s0", "95-874"): "95-874 Z1"}, locked={("s0", "95-874")})
    planted = Schedule(assignments={("s0", "95-874"): "95-874 Z1", ("s1", "95-874"): "95-874 Z1"},
                       locked={("s0", "95-874")})
    for place_tba in (True, False):
        assert rows_the_build_may_not_add(ds, planted, base, set(), place_tba) == ["s1 in 95-874 Z1"]
    assert UNFILLABLE_CHECK_WARNING == ("The independent check found a student this build placed in a Z section or a "
                                        "class with no set time it does not use; do not export it.")


def test_the_schedule_op_names_the_kept_z_rows_in_one_note():
    ds = term([sec("95-874", "Z1", 30, MW), sec("95-874", "A", 30, F)], ["95-874"], n=2)
    base = Schedule(assignments={("s0", "95-874"): "95-874 Z1"}, locked={("s0", "95-874")})
    body = {"op": "schedule", "dataset": dataset_to_json(ds), "settings": {}, "locks": "keep"}
    body["assignments"], body["unplaced"] = schedule_to_json(base)
    answer = dispatch(body)
    notes = [w for w in answer["warnings"] if "Z section" in w]
    assert notes == ["1 student is in a Z section, kept as placed: s0 (95-874 Z1). The scheduler does not place "
                     "students in Z sections."]
    assert answer["summary"]["spread_measure"] == 3
