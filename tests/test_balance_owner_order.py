"""PR 3 (2026-11-10): balancing in the owner's order (scheduler/balance.py). Rooms at one moment are never passed, then
the sections of a course are even (the gap from target at most 2), then the max is the planning target: below the
maxes a course splits by each section's typed max (20 / 40 -> 10 / 20), past them still by max up to each room. The
sections here carry a typed max and rooms smaller than it (conftest's `sec` sets neither), so the weight is the typed
max, not `capacity` (the smaller of the max and the room)."""
from __future__ import annotations

import pytest

from scheduler import balance, engine, webapi
from scheduler.balance import (BALANCE_BAND, HOLDERS_CLASH, LOCKED_FLOOR, MOVABLE, NEEDS_CHAIN, ROOM_FULL, STOPPED, Uneven,
                               balance_seat, balance_weights, course_gap, move_targets, targets, uneven_reasons,
                               uneven_summary)
from scheduler.engine import (BALANCE_SWEEPS, Settings, _flag_balance_moves, _rebalance, _relieve_capacity,
                              _shorten_days, _State, proportional_targets, run)
from scheduler.metrics import section_report, summarize
from scheduler.models import Dataset, Meeting, Program, Schedule, Section, SoftConstraint, Student
from scheduler.occupancy import Occupancy


def section(course, letter, room, seats, max_, *meetings, enrolled=0):
    """A section with a typed max in `room` (its seats; 0 unknown), meeting at each (days, start, end); none: untimed."""
    cap = min(max_, seats) if seats and max_ else (max_ or seats)
    return Section(course, letter, f"Course {course}", 12, "F", [Meeting(*m) for m in meetings], cap, enrolled, room,
                   seats, max_enrollment=max_)


def dataset(sections, students=(), courses=("70-700",), soft=()):
    return Dataset({s.key: s for s in sections}, {a: Student(a, "P") for a in students},
                   {"P": Program("P", list(courses), 0, 0)}, {}, records_max=True, soft_constraints=list(soft))


def ids(prefix, n):
    return [f"{prefix}{i:03d}" for i in range(n)]


def state(ds, where, locked=(), fixed=None, **settings):
    """An engine state with `where` (andrew -> section key) placed; `locked` pairs locked; `fixed` the move floors."""
    st = _State(ds, Settings(**settings), Schedule(), load={k: s.enrolled for k, s in ds.sections.items()})
    for aid, key in where.items():
        st.add(aid, ds.sections[key])
    st.schedule.locked |= set(locked)
    st.fixed = dict(fixed) if fixed is not None else {k: s.enrolled for k, s in ds.sections.items()}
    return st


MW, TR, F = ("MW", 570, 650), ("TR", 570, 650), ("F", 570, 650)


# ---------- 1. the weight and the two-stage target ----------

def test_below_the_maxes_a_course_splits_by_typed_max_not_by_the_room():
    """Maxes 20 / 40 in rooms of 50 / 30. By `capacity` (20 / 30) the split was 12 / 18; by typed max it is 10 / 20.
    With 50 students B can never reach 33.3 (its room has 30 seats): it is capped there and A takes the other 20."""
    a, b = section("70-700", "A", "R1", 50, 20, MW), section("70-700", "B", "R2", 30, 40, TR)
    ds = dataset([a, b])
    occ = Occupancy(ds)
    assert balance_weights([a, b], occ) == {"70-700 A": 20.0, "70-700 B": 40.0}
    assert proportional_targets([a, b], {"70-700 A": 15, "70-700 B": 15}, occ) == {"70-700 A": 10.0, "70-700 B": 20.0}
    assert proportional_targets([a, b], {"70-700 A": 25, "70-700 B": 25}, occ) == {"70-700 A": 20.0, "70-700 B": 30.0}


def test_the_two_stages_meet_at_the_switch_over_and_past_it_the_split_stays_by_max_up_to_the_rooms():
    """Stage 1 caps each section at min(typed max, reach); stage 2 shares the rest by max between that cap and the
    reach. A's room (60 seats) is raised past its max; B's (90) too. 60 students: 20 / 40, the caps. 61: A 20.3 /
    B 40.7, no jump (the old rule went from 20 / 40 to about 31 / 30). 90: 30 / 60 by max. 140: B's room stops it at 90
    and A takes the other 50."""
    a, b = section("70-700", "A", "R1", 60, 20, MW), section("70-700", "B", "R2", 90, 40, TR)
    ds = dataset([a, b])
    occ = Occupancy(ds)
    occ.raise_to_room(ds, {"70-700 A": 0, "70-700 B": 0})
    assert occ.ceiling == {"70-700 A": 60, "70-700 B": 90}

    def t(na, nb):
        return {k: round(v, 2) for k, v in targets([a, b], {"70-700 A": na, "70-700 B": nb}, occ).items()}

    assert t(30, 30) == {"70-700 A": 20.0, "70-700 B": 40.0}
    assert t(30, 31) == {"70-700 A": 20.33, "70-700 B": 40.67}
    assert t(45, 45) == {"70-700 A": 30.0, "70-700 B": 60.0}
    assert t(60, 80) == {"70-700 A": 50.0, "70-700 B": 90.0}


def test_a_section_with_no_max_weighs_the_courses_average_max_or_its_room_whichever_is_smaller():
    a = section("70-700", "A", "R1", 0, 40, MW)
    b = section("70-700", "B", "R2", 20, 0, TR)  # no max, a 20-seat room: min(40, 20)
    c = section("70-700", "C", "R3", 0, 0, F)  # no max, no room: the average max, 40
    assert balance_weights([a, b, c], Occupancy(dataset([a, b, c]))) == {"70-700 A": 40.0, "70-700 B": 20.0, "70-700 C": 40.0}
    x, y = section("70-700", "X", "", 0, 0, MW), section("70-700", "Y", "", 0, 0, TR)
    assert balance_weights([x, y], Occupancy(dataset([x, y]))) == {"70-700 X": 1.0, "70-700 Y": 1.0}, "neither: equal"
    assert targets([x, y], {"70-700 X": 9, "70-700 Y": 1}) == {"70-700 X": 5.0, "70-700 Y": 5.0}


def test_the_build_fills_by_typed_max_when_the_room_is_smaller_than_the_max():
    a, b = section("70-700", "A", "R1", 50, 20, MW), section("70-700", "B", "R2", 30, 40, TR)
    ds = dataset([a, b], ids("s", 30))
    sch = run(ds)
    assert sch.section_counts() == {"70-700 A": 10, "70-700 B": 20}
    rep = section_report(ds, sch).set_index("section")
    assert list(rep["target"]) == [10.0, 20.0] and set(rep["course_spread"]) == {0.0}


# ---------- 2. the move target and its locked floor; 3. the gap ----------

def test_the_move_target_never_goes_below_the_locked_rows_and_the_rest_is_evened_out():
    """Max 40 each, 60 students: A holds 30 locked, B 20, C 10. The plain target is 20 each, which A can never reach,
    so the pass used to stop at A. The move target is 30 / 15 / 15: B gives C four (16 / 14 is a gap of 2, even), and
    the report names the floor."""
    secs = [section("70-700", x, "", 0, 40, d) for x, d in (("A", MW), ("B", TR), ("C", F))]
    people = ids("s", 60)
    ds = dataset(secs, people)
    where = {aid: "70-700 A" if i < 30 else "70-700 B" if i < 50 else "70-700 C" for i, aid in enumerate(people)}
    locked = {(aid, "70-700") for aid in people[:30]}
    st = state(ds, where, locked, fixed={"70-700 A": 30, "70-700 B": 0, "70-700 C": 0})
    assert move_targets(secs, st.load, st.occ, st.fixed) == {"70-700 A": 30.0, "70-700 B": 15.0, "70-700 C": 15.0}
    assert _rebalance(st, set(people)) == 4
    assert [st.load[s.key] for s in secs] == [30, 16, 14]
    plain = targets(secs, st.load, st.occ)
    assert course_gap(st.load, plain, st.load) == 16.0  # +10 / -4 / -6 against 20 each
    why = uneven_reasons(ds, st.schedule)["70-700"]
    assert (why.code, why.gap) == (LOCKED_FLOOR, 16.0) and why.sentence.startswith("Set by the Master sheet")


def test_the_gap_is_measured_from_target_so_a_split_by_max_reads_even():
    assert course_gap({"a": 10, "b": 20}, {"a": 10.0, "b": 20.0}, "ab") == 0.0
    assert course_gap({"a": 12, "b": 18}, {"a": 10.0, "b": 20.0}, "ab") == 4.0
    assert BALANCE_BAND == 2.0


def test_shortening_a_day_never_widens_a_gap_above_the_band():
    """A student with a long day may move to a sibling only if the course's gap stays within the band, or, above it,
    does not widen. Against 10 / 10: from 10 / 10 the move makes 9 / 11, a gap of 2 (within the band) -> allowed; from
    9 / 11 it would make 8 / 12, a gap of 4 -> refused, and the student swaps with one in B instead (loads unchanged)."""
    a, b = section("70-700", "A", "", 0, 20, ("M", 1080, 1160)), section("70-700", "B", "", 0, 20, ("T", 570, 650))
    early = Section("71-100", "A", "Early", 12, "F", [Meeting("M", 480, 560)], 0)
    people = ids("s", 20)
    ds = dataset([a, b, early], people, courses=("70-700", "71-100"))
    for start_a in (9, 10):
        st = state(ds, {aid: "70-700 A" if i < start_a else "70-700 B" for i, aid in enumerate(people)})
        st.add(people[0], early)  # people[0] is in A: Monday 8:00 to 19:20, a long day
        before = (st.load["70-700 A"], st.load["70-700 B"])
        _shorten_days(st, set(people))
        assert st.placed[people[0]]["70-700"].key == "70-700 B", before
        assert (st.load["70-700 A"], st.load["70-700 B"]) == (9, 11), before


# ---------- 4. soft costs pick who moves, never whether ----------

def test_an_avoid_if_note_no_longer_vetoes_a_balancing_move_and_every_student_moved_against_one_is_flagged():
    """20 students in A, B empty (max 20 each). B carries an "avoid B if in 71-100" note for 16 of them (weight 12,
    above weight_balance 10: until PR 3 that vetoed every move). The four without the note move first, then five with
    it, each flagged: 11 / 9."""
    a, b = section("70-700", "A", "", 0, 20, MW), section("70-700", "B", "", 0, 20, TR)
    other = Section("71-100", "A", "Other", 12, "F", [Meeting("F", 900, 980)], 0)
    note = SoftConstraint("avoid_if", ("70-700 B",), ("71-100",), "avoid B if in 71-100")
    people = ids("s", 20)
    ds = dataset([a, b, other], people, courses=("70-700",), soft=[note])
    st = state(ds, {aid: "70-700 A" for aid in people})
    noted = people[4:]
    for aid in noted:
        st.add(aid, other)
    assert _rebalance(st, set(people)) == 9
    assert (st.load["70-700 A"], st.load["70-700 B"]) == (11, 9)
    moved = {aid for aid in people if st.placed[aid]["70-700"].key == "70-700 B"}
    assert set(people[:4]) <= moved, "the students with no note move first"
    assert not st.schedule.balance_flags, "read once the schedule is final, not per pass"
    _flag_balance_moves(st)
    flags = st.schedule.balance_flags
    assert len(flags) == 5 and all(f.avoid_if and not f.friday and f.andrew_id in noted for f in flags)
    assert st.schedule.balance_costly == 5
    note_text = webapi.balance_flags_note(st.schedule)
    assert note_text.startswith("5 student(s) were moved to even out a course against an 'avoid if' note")
    rep = section_report(ds, st.schedule).set_index("section")
    assert "Balancing moved 5 student(s) here" in rep.loc["B", "capacity_note"]


def test_a_student_whose_day_would_get_longer_is_moved_last():
    a, b = section("70-700", "A", "", 0, 20, ("T", 570, 650)), section("70-700", "B", "", 0, 20, ("R", 1080, 1160))
    early = Section("71-100", "A", "Early", 12, "F", [Meeting("R", 480, 560)], 0)
    people = ids("s", 4)
    ds = dataset([a, b, early], people)
    st = state(ds, {aid: "70-700 A" for aid in people})
    st.add(people[0], early)  # B would give people[0] Thursday 8:00 to 19:20
    st.settings.weight_long_day = 0.0  # so the cost alone would not tell them apart
    assert _rebalance(st, set(people)) == 1
    assert st.placed[people[0]]["70-700"].key == "70-700 A"


# ---------- 8. untimed sections (Parth, 2026-11-10) ----------

def test_an_untimed_section_joins_the_split_by_its_max_never_clashes_and_has_no_room_ceiling():
    """The shape of 95-796 Z1 before 2026-11-20, under a letter that is not Z (a Z section is never filled now): a
    section with no meeting time (room DNM). It is targeted by its typed max like any section; a student with a class
    at every hour still fits it; past the max it has no room to stop it."""
    a = section("70-700", "A", "R1", 50, 40, MW)
    z = section("70-700", "U1", "DNM DNM", 0, 40)
    busy = Section("71-100", "A", "Busy", 12, "F", [Meeting("MTWRF", 480, 1320)], 0)
    people = ids("s", 40)
    ds = dataset([a, z, busy], people)
    st = state(ds, {aid: "70-700 A" for aid in people})
    for aid in people:
        st.add(aid, busy) if aid != people[0] else None
    assert targets([a, z], st.load, st.occ) == {"70-700 A": 20.0, "70-700 U1": 20.0}
    _rebalance(st, set(people))
    assert (st.load["70-700 A"], st.load["70-700 U1"]) == (21, 19)
    # past the max: A's room (40 seats here) stops it, the untimed section takes the rest by max with no ceiling
    full = section("70-700", "A", "R1", 40, 40, MW)
    occ = Occupancy(dataset([full, z]))
    t = targets([full, z], {"70-700 A": 40, "70-700 U1": 50}, occ)
    assert t == {"70-700 A": 40.0, "70-700 U1": 50.0}
    assert balance_seat(occ, {"70-700 A": 40, "70-700 U1": 45}, z, t), "past its max on evenness alone"
    assert not balance_seat(occ, {"70-700 A": 40, "70-700 U1": 45}, z, {"70-700 A": 45.0, "70-700 U1": 40.0})


def test_a_build_places_into_an_untimed_section_by_its_max_share():
    a, b = section("70-700", "A", "R1", 50, 40, MW), section("70-700", "U1", "DNM DNM", 0, 20)
    ds = dataset([a, b], ids("s", 30))
    sch = run(ds)
    assert sch.section_counts() == {"70-700 A": 20, "70-700 U1": 10}


# ---------- 6. the reasons ----------

def _hand(ds, rows, locked=()):
    sch = Schedule()
    for aid, key in rows:
        sch.assignments[(aid, ds.sections[key].course)] = key
    sch.locked |= set(locked)
    return sch


def test_every_movable_student_has_a_mon_thu_class_at_the_low_sections_time():
    a, b = section("70-700", "A", "", 0, 20, MW), section("70-700", "B", "", 0, 20, TR)
    lab = Section("71-100", "A", "Lab", 12, "F", [Meeting("TR", 540, 700)], 0)
    people = ids("s", 10)
    ds = dataset([a, b, lab], people)
    sch = _hand(ds, [(p, "70-700 A") for p in people] + [(p, "71-100 A") for p in people],
                locked={(p, "71-100") for p in people})
    why = uneven_reasons(ds, sch)["70-700"]
    assert why.code == HOLDERS_CLASH and why.gap == 10.0
    assert why.sentence == "Every student who could leave 70-700 A has a Mon-Thu class at the time of 70-700 B."


def test_a_single_move_the_build_did_not_make_is_named_for_what_it_is():
    a, b = section("70-700", "A", "", 0, 20, MW), section("70-700", "B", "", 0, 20, TR)
    people = ids("s", 10)
    ds = dataset([a, b], people)
    sch = _hand(ds, [(p, "70-700 A") for p in people])
    assert uneven_reasons(ds, sch)["70-700"].code == MOVABLE  # a hand edit, or balancing turned off
    sch.stopped_early = "balance"
    assert uneven_reasons(ds, sch)["70-700"].code == STOPPED
    assert uneven_reasons(ds, sch)["70-700"].sentence == "The build reached its time limit before balancing finished."
    # PR 3 review (finding 6): a stage that stopped first is the one named, and balancing may have run out after it
    for stage in ("place", "second_pass", "improve"):
        sch.stopped_early = stage
        assert uneven_reasons(ds, sch)["70-700"].code == STOPPED, stage


def test_no_single_move_evens_it_out_when_nobody_in_the_high_section_may_move():
    """Every student in A is outside the rebuild (kept as they were): A's floor is its load, so its move target is the
    load and the course is even against it (the floor's reason), unless the rows are not known as fixed (a stored run
    read back): then nobody may move and no single move helps."""
    a, b = section("70-700", "A", "", 0, 20, MW), section("70-700", "B", "", 0, 20, TR)
    people = ids("s", 10)
    ds = dataset([a, b], people)
    sch = _hand(ds, [(p, "70-700 A") for p in people])
    outside = {(p, "70-700") for p in people}
    assert uneven_reasons(ds, sch, outside=outside)["70-700"].code == LOCKED_FLOOR
    assert balance.NEEDS_CHAIN == NEEDS_CHAIN


def test_the_report_and_the_run_say_why_and_count_the_courses():
    secs = [section("70-700", x, "", 0, 40, d) for x, d in (("A", MW), ("B", TR))]
    people = ids("s", 30)
    ds = dataset(secs, people)
    base = _hand(ds, [(p, "70-700 A") for p in people], locked={(p, "70-700") for p in people})
    sch = run(ds, base=base)
    rep = section_report(ds, sch).set_index("section")
    assert set(rep["balance_reason"]) == {LOCKED_FLOOR} and set(rep["course_spread"]) == {30.0}
    assert all("Uneven by 30.0: Set by the Master sheet" in n for n in rep["capacity_note"])
    assert summarize(ds, sch).spread_measure == balance.SPREAD_MEASURE == 3
    line = uneven_summary(uneven_reasons(ds, sch))
    assert line.startswith("1 course uneven, all explained (Set by the Master sheet: 1)")
    body = {"op": "schedule", "dataset": webapi.dataset_to_json(ds), "settings": {}, "locks": "keep"}
    body["assignments"], body["unplaced"] = webapi.schedule_to_json(base)
    out = webapi.dispatch(body)
    assert line in out["warnings"] and out["summary"]["spread_measure"] == 3


def test_the_runs_line_counts_the_courses_by_reason_and_stays_short_for_a_hundred_of_them():
    """2026-11-19 (review of #140). The clash sentence names its sections, so the run's line had a group per course:
    46 clash-held courses made it longer than the 4,000 characters a run warning keeps, and it was cut mid-sentence.
    The line counts by reason code now, each under its own fixed words. 100 courses, 4 students in every A, each with
    a locked Tue/Thu lab at the time of every B: one group of 100."""
    courses = [f"70-{i}" for i in range(100, 200)]
    secs = [section(c, x, "", 0, 20, d) for c in courses for x, d in (("A", MW), ("B", TR))]
    lab = Section("71-100", "A", "Lab", 12, "F", [Meeting("TR", 540, 700)], 0)
    people = ids("s", 4)
    ds = dataset(secs + [lab], people, courses=courses)
    sch = _hand(ds, [(p, f"{c} A") for p in people for c in courses] + [(p, "71-100 A") for p in people],
                locked={(p, "71-100") for p in people})
    reasons = uneven_reasons(ds, sch)
    assert len(reasons) == 100 and {u.code for u in reasons.values()} == {HOLDERS_CLASH}
    assert reasons["70-100"].sentence == "Every student who could leave 70-100 A has a Mon-Thu class at the time of 70-100 B."
    line = uneven_summary(reasons)
    assert line == ("100 courses uneven, all explained (Students' Mon-Thu classes at the low section's time: 100). The "
                    "section report's note says why for each.")
    assert len(line) < 300
    # every reason code has its words, whatever its sentence names; the groups come in the order the courses do
    codes = (LOCKED_FLOOR, ROOM_FULL, HOLDERS_CLASH, NEEDS_CHAIN, STOPPED, MOVABLE, HOLDERS_CLASH)
    mixed = {str(i): Uneven(str(i), 3.0, code, f"A sentence of its own for course {i} (70-700 A): and more.")
             for i, code in enumerate(codes)}
    assert uneven_summary(mixed) == (
        "7 courses uneven, all explained (Set by the Master sheet: 1; The low section's room is full at that time: 1; "
        "Students' Mon-Thu classes at the low section's time: 2; No single move evens this out: 1; The build reached "
        "its time limit before balancing finished: 1; One move would even this out: 1). The section report's note says "
        "why for each.")


def test_the_move_preview_reads_the_same_targets_and_gap():
    a, b = section("70-700", "A", "R1", 50, 20, MW), section("70-700", "B", "R2", 30, 40, TR)
    people = ids("s", 30)
    ds = dataset([a, b], people)
    sch = _hand(ds, [(p, "70-700 A" if i < 15 else "70-700 B") for i, p in enumerate(people)])
    body = {"op": "preview_move", "dataset": webapi.dataset_to_json(ds), "settings": {}, "andrew_id": people[0],
            "course": "70-700"}
    body["assignments"], body["unplaced"] = webapi.schedule_to_json(sch)
    out = webapi.dispatch(body)
    assert out["targets"] == {"70-700 A": 10.0, "70-700 B": 20.0} and out["gap"] == 10.0
    assert out["best"] == "70-700 B", "the emptier section by its max"


@pytest.mark.parametrize("n", [0, 1, 7, 61])
def test_the_targets_always_add_up_to_the_course(n):
    a, b, z = (section("70-700", "A", "R1", 50, 20, MW), section("70-700", "B", "R2", 30, 40, TR),
               section("70-700", "U1", "DNM DNM", 0, 30))
    loads = {"70-700 A": n // 3, "70-700 B": n // 3, "70-700 U1": n - 2 * (n // 3)}
    t = targets([a, b, z], loads, Occupancy(dataset([a, b, z])))
    assert abs(sum(t.values()) - n) < 1e-6


# ---------- PR 3 review ----------

def test_a_build_never_leaves_a_student_unplaced_while_an_untimed_section_could_take_them():
    """Finding 1: A and B (max 10, rooms of unknown size) and U1 (no meeting time, max 5), 40 students. U1 has no room,
    so its max is only the planning target: once every max is full the rest go to U1 as the last resort, nobody is left
    "no seat", and no reason ever names U1 full."""
    a, b = section("70-700", "A", "R1", 0, 10, MW), section("70-700", "B", "R2", 0, 10, TR)
    z = section("70-700", "U1", "DNM DNM", 0, 5)
    sch = run(dataset([a, b, z], ids("s", 40)))
    assert not sch.unplaced
    assert sch.section_counts() == {"70-700 A": 10, "70-700 B": 10, "70-700 U1": 20}
    # with fewer students the max still splits them first: U1 is no sink while a section has a seat under its max
    small = run(dataset([a, b, z], ids("s", 20)))
    assert small.section_counts() == {"70-700 A": 8, "70-700 B": 8, "70-700 U1": 4}


def test_the_capacity_relief_leaves_an_untimed_section_past_its_max_alone():
    """Finding 3: A and B (max 10, 30-seat rooms) and U1 (no meeting time, max 5), 40 students: the split by max is
    16 / 16 / 8. U1 at 8 is past its max but has no room to be past, so _relieve_capacity (which runs between the two
    balancing passes) no longer pulls its students back out; the report still says it is past its max, as it says of
    A and B past theirs."""
    a, b = section("70-700", "A", "R1", 30, 10, MW), section("70-700", "B", "R2", 30, 10, TR)
    z = section("70-700", "U1", "DNM DNM", 0, 5)
    people = ids("s", 40)
    ds = dataset([a, b, z], people)
    sch = run(ds)
    assert sch.section_counts() == {"70-700 A": 16, "70-700 B": 16, "70-700 U1": 8} and not sch.unplaced
    where = {aid: "70-700 A" if i < 16 else "70-700 B" if i < 32 else "70-700 U1" for i, aid in enumerate(people)}
    st = state(ds, where)
    st.occ.raise_to_room(ds, {k: 0 for k in ds.sections})
    st.occ.lift_untimed(ds)
    assert _relieve_capacity(st, set(people)) == 0
    assert st.load["70-700 U1"] == 8
    rep = section_report(ds, sch).set_index("section")
    assert rep.loc["U1", "own_over_by"] == 3


def test_balance_flags_name_the_section_the_student_ends_in_and_each_student_once():
    """Finding 4: the flags are read on the final schedule, from each student's section before balancing to the one
    they end in. Moved against a note: one flag. Moved on by a later pass: judged where they end. Moved back: none."""
    a, b, c = (section("70-700", "A", "", 0, 20, MW), section("70-700", "B", "", 0, 20, TR),
               section("70-700", "C", "", 0, 20, ("MW", 900, 980)))
    other = Section("71-100", "A", "Other", 12, "F", [Meeting("F", 600, 680)], 0)
    note = SoftConstraint("avoid_if", ("70-700 B",), ("71-100",), "avoid B if in 71-100")
    people = ids("s", 3)
    ds = dataset([a, b, c, other], people, courses=("70-700",), soft=[note])
    st = state(ds, {aid: "70-700 A" for aid in people})
    for aid in people:
        st.add(aid, other)
    p0, p1 = people[0], people[1]
    for aid, to in ((p0, "70-700 B"), (p1, "70-700 C")):  # p1 went to B by balancing, then on to C by a later pass
        st.balance_origin[(aid, "70-700")] = "70-700 A"
        st.remove(aid, "70-700")
        st.add(aid, ds.sections[to])
    _flag_balance_moves(st)
    assert [(f.andrew_id, f.from_key, f.to_key) for f in st.schedule.balance_flags] == [(p0, "70-700 A", "70-700 B")]
    st.remove(p0, "70-700")
    st.add(p0, ds.sections["70-700 A"])  # moved back by a shorter-day move
    _flag_balance_moves(st)
    assert not st.schedule.balance_flags


def test_the_clash_reason_names_every_low_section_it_checked():
    """Finding 7: two low sections, both at the Mon-Thu time of every movable student's lab: both are named."""
    a, b, c = (section("70-700", "A", "", 0, 20, MW), section("70-700", "B", "", 0, 20, TR),
               section("70-700", "C", "", 0, 20, ("TR", 600, 680)))
    lab = Section("71-100", "A", "Lab", 12, "F", [Meeting("TR", 540, 700)], 0)
    people = ids("s", 12)
    ds = dataset([a, b, c, lab], people)
    sch = _hand(ds, [(p, "70-700 A") for p in people] + [(p, "71-100 A") for p in people],
                locked={(p, "71-100") for p in people})
    why = uneven_reasons(ds, sch)["70-700"]
    assert why.code == HOLDERS_CLASH
    assert why.sentence == "Every student who could leave 70-700 A has a Mon-Thu class at the time of 70-700 B and C."


def test_a_reopened_scoped_rebuild_counts_the_rows_it_kept_outside_its_programs():
    """Finding 5: a rebuild of program P keeps Q's rows as they were. The fresh run counts them as fixed rows ("Set by
    the Master sheet"); the stored run read back by `report` with the run's programs says the same, not "One move would
    even this out"."""
    a, b = section("70-700", "A", "", 0, 20, MW), section("70-700", "B", "", 0, 20, TR)
    qs = ids("q", 10)
    ds = Dataset({s.key: s for s in (a, b)}, {**{x: Student(x, "Q") for x in qs}, "p000": Student("p000", "P")},
                 {"P": Program("P", ["70-700"], 0, 0), "Q": Program("Q", ["70-700"], 0, 0)}, {}, records_max=True)
    base = _hand(ds, [(x, "70-700 A") for x in qs])
    sch = run(ds, base=base, programs={"P"})
    assert sch.kept_outside == {(x, "70-700") for x in qs}
    assert uneven_reasons(ds, sch, outside=sch.kept_outside)["70-700"].code == LOCKED_FLOOR
    body = {"op": "report", "dataset": webapi.dataset_to_json(ds), "settings": {}}
    body["assignments"], body["unplaced"] = webapi.schedule_to_json(sch)

    def reasons(out):
        return {r["balance_reason"] for r in out["section_report"] if r["course"] == "70-700"}

    assert reasons(webapi.dispatch({**body, "programs": ["P"]})) == {LOCKED_FLOOR}
    assert reasons(webapi.dispatch(body)) == {MOVABLE}, "with no programs (all), nobody is outside the run"


# ---------- 2026-11-19 (review of #140): the sweep over the courses is repeated ----------

def _chain(n):
    """n courses, 30 students in each A. Course i's B meets in a 30-seat room at the time course i + 1's A does, so it
    has no seat until that course has moved students out; the last course's B has a room of its own."""
    names = [f"70-{700 + 10 * i}" for i in range(n)]
    slots = [("TR", 570, 650), ("TR", 700, 780)]
    secs, where = [], {}
    for i, c in enumerate(names):
        secs += [section(c, "A", f"R {i}", 30, 40, slots[i % 2]), section(c, "B", f"R {i + 1}", 30, 40, slots[(i + 1) % 2])]
        where.update({aid: f"{c} A" for aid in ids(f"c{i}s", 30)})
    return dataset(secs, where, courses=names), names, where


def _chain_loads(st, names):
    return [(st.load[f"{c} A"], st.load[f"{c} B"]) for c in names]


def test_balancing_sweeps_the_courses_again_when_a_later_course_frees_a_shared_room():
    """Three courses in a chain, swept in course order. One sweep evens only the last (its B has a room of its own):
    the first two are held by rooms the courses after them still fill. The sweep ran once per pass, so after the
    build's two passes 70-700 was still 30 / 0 and the report said "One move would even this out: build again", which
    a rebuild never did. Now the sweep is repeated until it moves nobody: one pass evens all three, each as far as the
    shared room lets it, no room is past its seats and nothing is left to explain."""
    ds, names, where = _chain(3)
    st = state(ds, where)
    assert _rebalance(st, set(where)) == 12 + 13 + 14
    assert _chain_loads(st, names) == [(18, 12), (17, 13), (16, 14)]
    assert st.load["70-700 B"] + st.load["70-710 A"] <= 30 and st.load["70-710 B"] + st.load["70-720 A"] <= 30
    assert not uneven_reasons(ds, st.schedule)
    assert _rebalance(st, set(where)) == 0, "nothing is left for a second pass"


def test_a_balancing_pass_sweeps_five_times_at_most_and_the_next_pass_goes_on():
    """Seven courses in a chain need seven sweeps, one course from the end each. One pass makes BALANCE_SWEEPS (5), so
    the first two courses wait; the build's second pass evens them."""
    assert BALANCE_SWEEPS == 5
    ds, names, where = _chain(7)
    st = state(ds, where)
    _rebalance(st, set(where))
    assert _chain_loads(st, names) == [(30, 0), (30, 0), (20, 10), (19, 11), (18, 12), (17, 13), (16, 14)]
    _rebalance(st, set(where))
    assert _chain_loads(st, names) == [(22, 8), (21, 9), (20, 10), (19, 11), (18, 12), (17, 13), (16, 14)]
    assert not uneven_reasons(ds, st.schedule)


def test_out_of_time_the_sweeps_stop_and_the_moves_made_so_far_stand(monkeypatch):
    """The time is up once the last course of the chain is even (the end of the first sweep): no later sweep moves
    anyone, the last course keeps its moves and the stop is named. That stop is the per-course check's, which was
    there before the sweeps were repeated. What the sweep's own time check adds is counted here: no second sweep is
    started, so the targets are read three times (once per course), not a fourth time for the first course again."""
    ds, names, where = _chain(3)
    st = state(ds, where)
    st.deadline, st.clock = 0.5, lambda: 1.0 if st.load["70-720 B"] >= 14 else 0.0
    reads = []

    def counted(sections, *rest):
        reads.append(sections[0].course)
        return move_targets(sections, *rest)

    monkeypatch.setattr(engine, "move_targets", counted)
    assert _rebalance(st, set(where)) == 14
    assert _chain_loads(st, names) == [(30, 0), (30, 0), (16, 14)] and st.stopped == "balance"
    assert reads == names, "one read of the targets per course: the time was up, so no second sweep began"


def test_sweeps_that_undo_each_other_end_the_pass():
    """70-710 C and D share a 12-seat room at one time and fill it (4 + 8). A's seven students hold a Tue/Thu class
    and cannot leave, so A sits over its share and B's target is high: the first sweep moves one student from C and
    one from D into B. The room then has two free seats, C's and D's targets go back up, and the second sweep moves
    two students out of B again. The counts are where they started. The pass went on like that to BALANCE_SWEEPS (10
    moves a pass, every pass); now a sweep that ends on counts an earlier one had ends it: 4 moves, and the room is
    never past its seats."""
    mon, late = ("M", 570, 650), ("TR", 700, 780)
    secs = [section("70-710", "A", "R A", 20, 10, mon), section("70-710", "B", "R B", 24, 20, late),
            section("70-710", "C", "R S", 12, 40, late), section("70-710", "D", "R S", 12, 40, late),
            section("70-800", "A", "R X", 40, 40, late)]
    where = {**{f"a{i}": "70-710 A" for i in range(7)}, **{f"b{i}": "70-710 B" for i in range(7)},
             **{f"c{i}": "70-710 C" for i in range(4)}, **{f"d{i}": "70-710 D" for i in range(8)}}
    ds = dataset(secs, where, courses=("70-710", "70-800"))
    st = state(ds, where)
    for i in range(7):
        st.add(f"a{i}", ds.sections["70-800 A"])

    def loads():
        return [st.load[f"70-710 {x}"] for x in "ABCD"]

    assert loads() == [7, 7, 4, 8]
    for _pass in range(2):
        assert _rebalance(st, set(where)) == 4, "there and back once, not BALANCE_SWEEPS times"
        assert loads() == [7, 7, 4, 8]
        assert st.load["70-710 C"] + st.load["70-710 D"] <= 12, "the shared room within its seats"


def test_a_build_never_ends_with_a_move_it_could_have_made_when_two_courses_share_a_room():
    """The same through a whole build (a term found by a random search, 69 students in two programs). 70-700 B and
    70-720 B meet in RS1 (20 seats) at one time and 70-700 is swept first: its B was held by the seats 70-720 B still
    had, 70-720 then moved its students out, and nothing looked at 70-700 again. The build ended with 70-700 at
    30 / 15 / 21 against 30 / 18 / 18 and the report said "One move would even this out: build again"; a rebuild gave
    the same. Now 70-700 ends even (30 / 19 / 17 against 30 / 20 / 16) and the one course still uneven is held by its
    students' own classes."""
    late, later = ("MW", 700, 780), ("MW", 800, 880)
    secs = [section("70-700", "A", "OWN-70-700-A", 30, 40, late), section("70-700", "B", "RS1", 20, 30, TR),
            section("70-700", "C", "RS0", 30, 20, TR), section("70-710", "A", "OWN-70-710-A", 30, 30, later),
            section("70-710", "B", "OWN-70-710-B", 20, 40, TR), section("70-720", "A", "OWN-70-720-A", 30, 30, TR),
            section("70-720", "B", "RS1", 20, 30, TR), section("70-720", "C", "OWN-70-720-C", 20, 30, MW)]
    people = {**{f"p0s{i:02d}": Student(f"p0s{i:02d}", "P0") for i in range(35)},
              **{f"p1s{i:02d}": Student(f"p1s{i:02d}", "P1") for i in range(34)}}
    ds = Dataset({s.key: s for s in secs}, people, {"P0": Program("P0", ["70-710", "70-720", "70-700"], 0, 0),
                                                    "P1": Program("P1", ["70-720", "70-710", "70-700"], 0, 0)},
                 {}, records_max=True)
    sch = run(ds)
    counts = sch.section_counts()
    assert [counts.get(f"70-700 {x}", 0) for x in "ABC"] == [30, 19, 17]
    assert counts.get("70-700 B", 0) + counts.get("70-720 B", 0) <= 20, "RS1 within its seats"
    reasons = uneven_reasons(ds, sch)
    assert {c: u.code for c, u in reasons.items()} == {"70-720": HOLDERS_CLASH}
    assert MOVABLE not in {r["balance_reason"] for r in section_report(ds, sch).to_dict("records")}
