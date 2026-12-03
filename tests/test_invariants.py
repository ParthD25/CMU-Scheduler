"""The owner's placement invariants (2026-11-05), pinned as engine tests. Synthetic data only.

1. Students are spread evenly across a course's sections (in proportion to seats) before load is concentrated.
2. The max is a hard ceiling: the smaller of the typed max and the room's seats, and a shared room's seats for every
   section in it at once. Nothing is seated past a room on any setting (the "Allow seats over the max" switch is gone,
   2026-11-10; an old caller's allow_over_capacity is ignored); when every section a student could take is full, the
   student goes to needs-attention with the full sections named.
3. A student's day times are spread: a long day is shortened by a move to a sibling seat when that keeps the course
   within the balance band, or by a swap.
Friday overlaps stay permitted; Monday to Thursday an overlap is a hard conflict (tests/test_friday_tba.py).
"""
from __future__ import annotations

from collections import Counter

import pytest

from scheduler.engine import (
    BALANCE_BAND,
    FULL_REASON,
    Settings,
    _place_course,
    _shorten_days,
    _State,
    _try_repair,
    proportional_targets,
    run,
)
from scheduler.metrics import hard_conflicts, over_max_events, section_report, summarize
from scheduler.models import Dataset, Meeting, Program, Schedule, Section, Student
from scheduler.occupancy import Occupancy
from tests.conftest import sec


def _ds(sections, programs: dict[str, tuple[list[str], int]]) -> Dataset:
    """programs: name -> (core courses, how many students)."""
    students: dict[str, Student] = {}
    progs: dict[str, Program] = {}
    for name, (cores, n) in programs.items():
        progs[name] = Program(name, cores, 0, 0)
        for i in range(n):
            aid = f"{name.lower()}{i:03d}"
            students[aid] = Student(aid, name)
    return Dataset(sections={s.key: s for s in sections}, students=students, programs=progs, exemptions={})


def _state(ds: Dataset, **settings) -> _State:
    # from_dict, as the op reads settings: the retired allow_over_capacity a test passes is dropped
    return _State(ds, Settings.from_dict(settings), Schedule(), load={k: s.enrolled for k, s in ds.sections.items()})


def _requests(ds: Dataset) -> int:
    return sum(len(ds.required_courses(a)) for a in ds.students)


# ---------- invariant 2: no over-cap seat while a within-capacity placement exists ----------

def _repair_case():
    """X A is full (prior enrollment) and conflict-free; X B is free but clashes with the student's Y A; Y B is free and
    clashes with nothing. The only seat-respecting placement moves Y to B and takes X B."""
    xa = sec("10-100", "A", "MW", 570, 650, capacity=5, enrolled=5)
    xb = sec("10-100", "B", "TR", 570, 650, capacity=5)
    ya = sec("20-200", "A", "TR", 570, 650, capacity=5)
    yb = sec("20-200", "B", "MW", 780, 860, capacity=5)
    return _ds([xa, xb, ya, yb], {"P": (["10-100", "20-200"], 1)})


@pytest.mark.parametrize("allow", [False, True])
def test_a_within_capacity_repair_beats_a_full_seat(allow):
    """Pinned counterexample: before 2026-11-05 _place_course called _best_section with allow_over=True first, so the
    full X A was taken at once and the student sat 6 / 5 while moving Y to B would have kept every seat within its max.
    With or without the old switch's key (ignored since 2026-11-10), the repair comes first."""
    ds = _repair_case()
    st = _state(ds, allow_over_capacity=allow)
    st.add("p000", ds.sections["20-200 A"])
    assert _place_course(st, "p000", "10-100", ds.sections_for("10-100"))
    assert st.schedule.student_sections("p000") == {"10-100": "10-100 B", "20-200": "20-200 B"}
    assert st.load["10-100 A"] == 5 and st.occ.over_by(st.load, "10-100 A") == 0


def test_run_never_seats_past_the_ceiling_by_default_and_names_the_full_sections():
    """Twelve students, a single 5-seat section: five are seated, seven are listed with the section's numbers; the
    course next to it keeps everyone (its seats suffice). Nothing is ever over by the engine's doing."""
    a = sec("10-100", "A", "MW", 570, 650, capacity=5)
    b = sec("20-200", "A", "TR", 570, 650, capacity=6)
    c = sec("20-200", "B", "TR", 780, 860, capacity=6)
    ds = _ds([a, b, c], {"P": (["10-100", "20-200"], 12)})
    sch = run(ds)
    assert len(sch.assignments) == 5 + 12 and len(sch.unplaced) == 7
    assert {u.course for u in sch.unplaced} == {"10-100"}
    assert all(u.reason == f"{FULL_REASON}: every section of 10-100 is full — A full (5 / 5)" for u in sch.unplaced)
    rep = section_report(ds, sch)
    assert not rep["over_capacity"].any() and not hard_conflicts(ds, sch)
    assert len(sch.assignments) + len(sch.unplaced) == _requests(ds)


def test_a_mixed_row_names_the_full_section_and_the_blocked_one():
    """X A is full, X B clashes with the student's only Y: the row says both, so nobody tries to fix the clash alone."""
    xa = sec("10-100", "A", "MW", 570, 650, capacity=1, enrolled=1)
    xb = sec("10-100", "B", "TR", 570, 650, capacity=5)
    y = sec("20-200", "A", "TR", 570, 650, capacity=5)
    ds = _ds([xa, xb, y], {"P": (["10-100", "20-200"], 1)})
    sch = run(ds)
    assert sch.student_sections("p000") == {"20-200": "20-200 A"}
    [u] = sch.unplaced
    assert u.reason == f"{FULL_REASON} for this student in 10-100 — A full (1 / 1); B blocked by 20-200 A"


def test_the_old_switch_no_longer_seats_past_the_room():
    """Re-pinned 2026-11-10 (PR 2): this used to pin the switch's last resort (all twelve seated, 12 / 5, flagged). The
    switch is gone: passed as an old client would, it is ignored, the five seats are filled and seven students are
    listed with the section's numbers, exactly as with no setting."""
    a = sec("10-100", "A", "MW", 570, 650, capacity=5)
    ds = _ds([a], {"P": (["10-100"], 12)})
    sch = run(ds, Settings.from_dict({"allow_over_capacity": True}))
    assert len(sch.assignments) == 5 and len(sch.unplaced) == 7
    assert not section_report(ds, sch)["over_capacity"].any()
    assert sch.assignments == run(ds).assignments and sch.unplaced == run(ds).unplaced
    assert "allow_over_capacity" not in Settings.__dataclass_fields__


def test_a_stress_term_has_no_over_cap_seat_and_every_request_is_accounted_for(sample_ds):
    """The pilot sample with every max cut to force shortages: the engine never seats past a max it was not already
    past (prior enrollment), every request is placed or listed, and nothing clashes Monday to Thursday."""
    for s in sample_ds.sections.values():
        if s.capacity:
            s.capacity = max(1, s.capacity // 3)
    sch = run(sample_ds)
    rep = section_report(sample_ds, sch)
    over = rep[rep["over_capacity"]]
    assert all(sample_ds.sections[f"{r.course} {r.section}"].enrolled > r.capacity for r in over.itertuples()), \
        "only a section the Master already filled past its max may read over"
    assert not hard_conflicts(sample_ds, sch)
    assert len(sch.assignments) + len(sch.unplaced) == _requests(sample_ds)
    assert sch.unplaced and all(u.reason.startswith(FULL_REASON) or "fit around" in u.reason for u in sch.unplaced)


# ---------- invariant 2, shared rooms: the room's seats are the ceiling for everyone in it, counted once ----------

def _shared_hall(n_each: int):
    """Two courses' sections (max 100 each) meet in HBH A301 (150 seats) at the same time; n_each students need each."""
    a = Section("30-300", "A", "", 12, "F", [Meeting("MW", 570, 650)], 100, 0, "HBH A301", 150, 100)
    b = Section("40-400", "A", "", 12, "F", [Meeting("MW", 570, 650)], 100, 0, "HBH A301", 150, 100)
    return _ds([a, b], {"P": (["30-300"], n_each), "Q": (["40-400"], n_each)})


def test_a_shared_room_seats_no_more_than_its_seats_in_all_and_the_row_names_the_room():
    ds = _shared_hall(80)
    sch = run(ds)
    counts = sch.section_counts()
    assert counts["30-300 A"] + counts["40-400 A"] == 150 and len(sch.unplaced) == 10
    assert all(u.reason.endswith("full (150 / 150 in HBH A301 (150 seats))") for u in sch.unplaced), sch.unplaced[0].reason
    rep = section_report(ds, sch).set_index("course")
    assert [int(rep.loc[c]["group_load"]) for c in ("30-300", "40-400")] == [150, 150]
    assert not rep["over_capacity"].any()
    assert summarize(ds, sch).over_capacity_sections == 0
    # second engine pass (2026-11-05, finding b): the room's seats are shared by what each course needs from it, so
    # two courses that need 80 each get 75 each and five rows apiece (before, the course placed first took 80 and the
    # other 70: the "known ceiling" of docs/HANDOFF.md)
    assert counts["30-300 A"] == 75 and counts["40-400 A"] == 75
    assert sorted(Counter(u.course for u in sch.unplaced).values()) == [5, 5]
    assert summarize(ds, sch).max_section_spread == 0


def test_a_shared_room_is_split_by_need_and_a_course_that_fits_elsewhere_reserves_nothing():
    """P needs 120 of 30-300 (its only section is in the hall), Q needs 60 of 40-400, whose second section elsewhere
    seats 40: Q needs 20 of the hall. 140 needs fit the 150 seats, so nothing is reserved and everyone is placed.
    With Q's other section cut to 10, Q needs 50: 170 for 150 seats, shared 106 / 44 by need, and the 20 rows left
    are split the same way (14 / 6), not all on the course placed second."""
    a = Section("30-300", "A", "", 12, "F", [Meeting("MW", 570, 650)], 150, 0, "HBH A301", 150, 150)
    b = Section("40-400", "A", "", 12, "F", [Meeting("MW", 570, 650)], 150, 0, "HBH A301", 150, 150)
    c = sec("40-400", "B", "TR", 570, 650, capacity=40)
    ds = _ds([a, b, c], {"P": (["30-300"], 120), "Q": (["40-400"], 60)})
    sch = run(ds)
    assert not sch.unplaced and sch.section_counts()["30-300 A"] == 120
    c.capacity = 10
    sch = run(ds)
    counts = sch.section_counts()
    assert counts["30-300 A"] + counts["40-400 A"] == 150 and counts["40-400 B"] == 10
    assert (counts["30-300 A"], counts["40-400 A"]) == (106, 44)
    assert Counter(u.course for u in sch.unplaced) == {"30-300": 14, "40-400": 6}
    assert not section_report(ds, sch)["over_capacity"].any() and not hard_conflicts(ds, sch)


def test_the_spread_counts_the_seats_a_room_pool_leaves_a_section():
    """Finding (a): X A (58 seats) shares a 150-seat hall that Y has filled to 147, so X A can hold 3; X B holds the
    other 55 students. The old target gave X A a share of 29 (spread 26 the engine could never remove); now X A's
    target is the 3 it can hold and the course reads balanced. Without room data the targets are the typed split."""
    xa = Section("50-500", "A", "", 12, "F", [Meeting("MW", 570, 650)], 58, 0, "HBH A301", 150, 58)
    xb = sec("50-500", "B", "TR", 570, 650, capacity=58)
    y = Section("60-600", "A", "", 12, "F", [Meeting("MW", 570, 650)], 150, 147, "HBH A301", 150, 150)
    ds = _ds([xa, xb, y], {"P": (["50-500"], 58)})
    sch = run(ds)
    counts = sch.section_counts()
    assert (counts["50-500 A"], counts["50-500 B"]) == (3, 55) and not sch.unplaced
    rep = section_report(ds, sch)
    rep = rep[rep["course"] == "50-500"].set_index("section")
    assert float(rep.loc["A", "target"]) == 3.0 and float(rep.loc["B", "target"]) == 55.0
    assert int(rep.loc["A", "course_spread"]) == 0 and summarize(ds, sch).max_section_spread == 0
    loads = {"50-500 A": 3, "50-500 B": 55, "60-600 A": 147}
    assert proportional_targets([xa, xb], loads) == {"50-500 A": 29.0, "50-500 B": 29.0}
    assert proportional_targets([xa, xb], loads, Occupancy(ds)) == {"50-500 A": 3.0, "50-500 B": 55.0}
    # a section whose share is under what the room leaves it keeps the typed split: nothing is clamped
    loads["60-600 A"] = 100
    assert proportional_targets([xa, xb], loads, Occupancy(ds)) == {"50-500 A": 29.0, "50-500 B": 29.0}


def test_a_core_needing_two_coordinated_moves_is_placed_by_the_second_repair_level():
    """Finding 4: the student holds B at 9:30, C at 11:00 and D at 12:30 (Mon/Wed). T's sections are at 9:30 and 11:00,
    so both are blocked; B's alternate is at 12:30 (against D) and C's at 2:00 is full, so the one-level repair fails.
    Moving D to its 3:30 section first frees B's 12:30 section, and T takes the 9:30 slot: two moves of the student's
    own courses, every seat within its max, nothing clashing. With the second level off the row is listed."""
    import scheduler.engine as engine

    slots = {1: (570, 650), 2: (660, 740), 3: (750, 830), 4: (840, 920), 5: (930, 1010)}
    secs = [sec("20-B", "A", "MW", *slots[1], capacity=10), sec("20-B", "B", "MW", *slots[3], capacity=10),
            sec("30-C", "A", "MW", *slots[2], capacity=10), sec("30-C", "B", "MW", *slots[4], capacity=1, enrolled=1),
            sec("40-D", "A", "MW", *slots[3], capacity=10), sec("40-D", "B", "MW", *slots[5], capacity=10),
            sec("50-T", "A", "MW", *slots[1], capacity=10), sec("50-T", "B", "MW", *slots[2], capacity=10)]
    ds = _ds(secs, {"P": (["20-B", "30-C", "40-D", "50-T"], 1)})
    st = _state(ds)
    for key in ("20-B A", "30-C A", "40-D A"):
        st.add("p000", ds.sections[key])
    assert not _try_repair(st, "p000", "50-T"), "one level: B -> 12:30 clashes with D, C -> 2:00 is full"
    assert st.schedule.student_sections("p000") == {"20-B": "20-B A", "30-C": "30-C A", "40-D": "40-D A"}
    st.deep_repair = True
    assert _try_repair(st, "p000", "50-T")
    assert st.schedule.student_sections("p000") == {"20-B": "20-B B", "30-C": "30-C A", "40-D": "40-D B", "50-T": "50-T A"}
    assert not hard_conflicts(ds, st.schedule) and all(st.occ.over_by(st.load, k) == 0 for k in ds.sections)
    # the whole build reaches the same placement (the second level is on from the second pass), and the budget
    # bounds the search
    sch = run(ds)
    assert not sch.unplaced and sch.student_sections("p000")["50-T"] == "50-T A"
    assert engine.REPAIR_BUDGET == 400


def test_a_repair_in_the_retry_does_not_leave_the_course_lopsided():
    """Finding 3: the rows the retry places move their earlier courses to whichever sibling is cheapest for each of
    them; a rebalance follows, so the build ends within the band (before, the retry was the last word on loads)."""
    import scheduler.engine as engine
    from scheduler.synth import write
    from scheduler.ingest import load_folder

    ds, _ = load_folder(write(__import__("tempfile").mkdtemp(), seed=20261105, counts={"BIDA": 142, "MISM": 188}))
    real = engine._rebalance
    calls = []
    engine._rebalance = lambda st, students, **kw: calls.append(1) or real(st, students, **kw)
    try:
        sch = run(ds)
    finally:
        engine._rebalance = real
    assert len(calls) == 2, "once after placement, once after the retry"
    assert summarize(ds, sch).max_section_spread <= BALANCE_BAND and not hard_conflicts(ds, sch)


def test_a_pooled_overage_reads_the_same_on_every_member():
    """The room over its seats is one problem: both rows carry the pooled numbers and the same overage (no seat in
    either), and the figure counts it ONCE (Builder's decision 4, 2026-11-05: a room past its seats is one event however
    many sections meet there; each section is within its own max of 100), as the warnings write it once (over-max.ts).
    Re-pinned 2026-11-10: the overfilled schedule was the old switch's build; a build can no longer make one (the old
    flag is ignored: 150 seated, 10 listed), so the reports are read on the schedule as the office's own rows could
    leave it, written by hand."""
    ds = _shared_hall(80)
    built = run(ds, Settings.from_dict({"allow_over_capacity": True}))
    assert sum(built.section_counts().values()) == 150 and len(built.unplaced) == 10
    sch = Schedule()
    for aid in ds.students:
        for course in ds.required_courses(aid):
            sch.assignments[(aid, course)] = ds.sections_for(course)[0].key
    rep = section_report(ds, sch).set_index("course")
    assert [(int(rep.loc[c]["seat_load"]), int(rep.loc[c]["seat_max"]), int(rep.loc[c]["over_by"])) for c in ("30-300", "40-400")] == [(160, 150, 10)] * 2
    assert summarize(ds, sch).over_capacity_sections == 1
    secs, rooms = over_max_events(ds, sch)
    assert not secs and [(e.label, e.load, e.seats, e.over_by) for e in rooms] == [("HBH A301 · 30-300 A + 40-400 A", 160, 150, 10)]
    assert list(rep["room_event"]) == ["HBH A301 · 30-300 A + 40-400 A"] * 2 and list(rep["own_over_by"]) == [0, 0]


# ---------- invariant 1: even spread under load, and the ceiling stops the fill exactly ----------

def test_spread_stays_within_the_proportional_band_under_load():
    """Sections of 40 and 80 seats: 100 students end 33 / 67 (a seat of the 1 : 2 share); 120 fill both exactly; 130
    leave ten listed, and still nobody over and nothing unbalanced."""
    a = sec("50-500", "A", "MW", 570, 650, capacity=40)
    b = sec("50-500", "B", "TR", 570, 650, capacity=80)
    for n, expect, short in ((100, (33, 67), 0), (120, (40, 80), 0), (130, (40, 80), 10)):
        ds = _ds([a, b], {"P": (["50-500"], n)})
        sch = run(ds)
        counts = sch.section_counts()
        assert abs(counts["50-500 A"] - expect[0]) <= 1 and abs(counts["50-500 B"] - expect[1]) <= 1, (n, counts)
        assert len(sch.unplaced) == short
        s = summarize(ds, sch)
        # re-pinned 2026-11-10 (PR 3): the spread is the gap from target (a seat off each way reads 2, not 1)
        assert s.max_section_spread <= BALANCE_BAND and s.over_capacity_sections == 0


def test_spread_holds_when_some_students_can_only_take_one_section():
    """Thirty students need X (A at 9:30, B at 14:00, 20 seats each); ten of them also take the single Y at 9:30, so
    they can only use X B. The engine still ends X within a seat of 15 / 15: the flexible students fill A."""
    xa = sec("50-500", "A", "MW", 570, 650, capacity=20)
    xb = sec("50-500", "B", "MW", 840, 920, capacity=20)
    y = sec("60-600", "A", "MW", 570, 650, capacity=10)
    ds = _ds([xa, xb], {"P": (["50-500"], 20), "Q": (["50-500", "60-600"], 10)})
    ds.sections[y.key] = y
    sch = run(ds)
    counts = sch.section_counts()
    assert not sch.unplaced and not hard_conflicts(ds, sch)
    assert abs(counts["50-500 A"] - 15) <= 1 and abs(counts["50-500 B"] - 15) <= 1, counts
    assert all(sch.assignments[(a, "50-500")] == "50-500 B" for a in ds.students if a.startswith("q"))


# ---------- invariant 3: long days are shortened by moves inside the balance band, never past a seat ----------

def _long_day_case():
    """X A (9:30) and X B (15:30), 10 seats each, and the single Y at 18:00-19:20: a student in X A has a 9h50 day."""
    xa = sec("70-700", "A", "MW", 570, 650, capacity=10)
    xb = sec("70-700", "B", "MW", 930, 1010, capacity=10)
    y = sec("80-800", "A", "MW", 1080, 1160, capacity=20)
    return _ds([xa, xb, y], {"P": (["70-700", "80-800"], 10)})


def test_a_long_day_move_stays_inside_the_balance_band():
    ds = _long_day_case()
    ids = sorted(ds.students)
    # A holds 6 (target 5): students move to B while both sections stay within the band of their share (B at most
    # 7, A at least 3): the owner's "generally even, ±1–3" lets a shorter day win inside the band, never past it
    st = _state(ds)
    for i, aid in enumerate(ids):
        st.add(aid, ds.sections["70-700 A" if i < 6 else "70-700 B"])
        st.add(aid, ds.sections["80-800 A"])
    moved = _shorten_days(st, set(ids))
    assert 1 <= moved <= 3
    a, b = st.load["70-700 A"], st.load["70-700 B"]
    assert a + b == 10 and abs(a - 5) <= BALANCE_BAND and abs(b - 5) <= BALANCE_BAND
    assert summarize(ds, st.schedule).max_section_spread <= BALANCE_BAND
    # at the edge of the band nothing more moves, however long the day
    assert _shorten_days(st, set(ids)) == 0 and (st.load["70-700 A"], st.load["70-700 B"]) == (a, b)
    assert BALANCE_BAND == 2.0  # the Build page's "within 2 seats"; the owner's ±1–3 (2026-11-05)


def test_a_long_day_move_never_takes_a_seat_past_the_max():
    ds = _long_day_case()
    ds.sections["70-700 B"].capacity = 5
    ids = sorted(ds.students)
    st = _state(ds)
    for i, aid in enumerate(ids):
        st.add(aid, ds.sections["70-700 A" if i < 5 else "70-700 B"])  # B full at its 5; A's five all have long days
        st.add(aid, ds.sections["80-800 A"])
    _shorten_days(st, set(ids))
    assert st.load["70-700 B"] == 5 and st.occ.over_by(st.load, "70-700 B") == 0


def test_the_whole_build_shortens_days_without_a_conflict_or_an_over_cap_seat(tmp_path):
    """The improvement pass as the build runs it: fewer long days than without it, the same students placed, every
    section within its max, nothing clashing Monday to Thursday, and the spread no worse than the balance band."""
    import scheduler.engine as engine
    from scheduler.ingest import load_folder
    from scheduler.synth import write

    ds, _ = load_folder(write(tmp_path, seed=20261105, counts={"BIDA": 142, "MISM": 188}))
    real = engine._shorten_days
    engine._shorten_days = lambda *args: 0
    try:
        baseline = run(ds)
    finally:
        engine._shorten_days = real
    improved = run(ds)
    assert summarize(ds, improved).students_with_long_days < summarize(ds, baseline).students_with_long_days
    assert set(improved.assignments) == set(baseline.assignments)
    assert {(u.andrew_id, u.course) for u in improved.unplaced} == {(u.andrew_id, u.course) for u in baseline.unplaced}
    assert not hard_conflicts(ds, improved)
    assert not section_report(ds, improved)["over_capacity"].any()
    assert summarize(ds, improved).max_section_spread <= max(BALANCE_BAND, summarize(ds, baseline).max_section_spread)
    assert run(ds).assignments == improved.assignments  # deterministic


# ---------- the retired switch on the wire ----------

def test_the_old_switch_is_accepted_and_ignored():
    """Re-pinned 2026-11-10: the switch used to travel through the settings (and a non-boolean was a 400). An old
    client or a term's stored settings may still send it: accepted whatever its value, never a 400, and dropped."""
    from scheduler.webapi import RETIRED_SETTINGS, settings_from_json

    assert "allow_over_capacity" in RETIRED_SETTINGS
    for value in (True, False, 1, "yes"):
        assert settings_from_json({"allow_over_capacity": value}) == Settings()
    assert Settings.from_dict({**Settings().to_dict(), "allow_over_capacity": True}) == Settings()
    assert "allow_over_capacity" not in Settings().to_dict()


def test_a_repair_sees_the_room_seat_its_own_blocker_frees():
    # PR #131 review (Codex): the student's 95-701 A fills a 40-seat room that 95-702 A shares; moving 95-701 to its
    # Tuesday section frees that very seat, so the within-capacity repair must check the room after the blocker is
    # lifted, not before (it used to reject 95-702 A as full and leave 95-702 unplaced)
    from scheduler.engine import Settings, _State, _try_repair
    from scheduler.models import Dataset, Meeting, Program, Schedule, Section, Student

    room = "HBH 1002"
    a = Section("95-701", "A", "", 12, "F", [Meeting("M", 540, 620)], 40, 39, room, room_capacity=40)
    b = Section("95-701", "B", "", 12, "F", [Meeting("T", 540, 620)], 40, 0, "HBH 2008", room_capacity=40)
    c = Section("95-702", "A", "", 12, "F", [Meeting("M", 600, 680)], 40, 0, room, room_capacity=40)
    ds = Dataset(sections={s.key: s for s in (a, b, c)}, students={"s1": Student("s1", "P")},
                 programs={"P": Program("P", ["95-701", "95-702"])}, exemptions={})
    st = _State(ds, Settings(), Schedule(), load={k: s.enrolled for k, s in ds.sections.items()})
    st.add("s1", a)  # the room is now 40 / 40
    assert _try_repair(st, "s1", "95-702")
    assert st.schedule.student_sections("s1") == {"95-701": "95-701 B", "95-702": "95-702 A"}
    assert st.load["95-701 A"] == 39 and st.load["95-702 A"] == 1  # the room is back within its seats


def test_the_second_level_sees_the_room_seat_the_third_course_frees():
    # PR #131 review (Codex): the student holds 95-701 A (Monday) and 95-702 A (Tuesday, the 40th seat of a 40-seat room
    # that 95-701 B shares at that hour). 95-703 meets Monday only and clashes with 95-701 A; 95-701's alternate B has
    # no seat while 95-702 A is in that room, and 95-702's alternate B clashes with 95-701 A. Moving both earlier
    # courses to B seats all three within every limit, but the second level used to check 95-701 B's room before
    # lifting 95-702 A, the very class filling it, and refused the repair; the whole build then listed 95-703.
    room = "HBH 1002"
    a1 = Section("95-701", "A", "", 12, "F", [Meeting("M", 540, 660)], 40, 0, "HBH 2008", room_capacity=40)
    b1 = Section("95-701", "B", "", 12, "F", [Meeting("T", 540, 620)], 40, 0, room, room_capacity=40)
    a2 = Section("95-702", "A", "", 12, "F", [Meeting("T", 540, 620)], 40, 39, room, room_capacity=40)
    b2 = Section("95-702", "B", "", 12, "F", [Meeting("M", 630, 710)], 40, 0, "HBH 2009", room_capacity=40)
    # two sections at one Monday hour, so the build places 95-703 after the two courses it must move around
    c1 = Section("95-703", "A", "", 12, "F", [Meeting("M", 540, 620)], 40, 0, "HBH 2010", room_capacity=40)
    c2 = Section("95-703", "B", "", 12, "F", [Meeting("M", 540, 620)], 40, 0, "HBH 2011", room_capacity=40)
    ds = Dataset(sections={s.key: s for s in (a1, b1, a2, b2, c1, c2)}, students={"s1": Student("s1", "P")},
                 programs={"P": Program("P", ["95-701", "95-702", "95-703"])}, exemptions={})
    st = _state(ds)
    st.add("s1", a1)
    st.add("s1", a2)  # the shared room is now 40 / 40
    st.deep_repair = True
    assert _try_repair(st, "s1", "95-703")
    assert st.schedule.student_sections("s1") == {"95-701": "95-701 B", "95-702": "95-702 B", "95-703": "95-703 A"}
    assert not hard_conflicts(ds, st.schedule) and all(st.occ.over_by(st.load, k) == 0 for k in ds.sections)
    assert st.load["95-702 A"] == 39 and st.load["95-701 B"] == 1  # the room stays within its 40 seats
    sch = run(ds)  # default settings: the seat over the max stays off
    assert not sch.unplaced and sch.student_sections("s1")["95-703"] == "95-703 A"
    assert not hard_conflicts(ds, sch) and not over_max_events(ds, sch)[0] and not over_max_events(ds, sch)[1]


def test_the_rebalance_settles_three_sections_within_the_band_from_both_sides():
    # PR #131 review (Bugbot): 12 / 12 / 6 against 10 / 10 / 10 used to stop at once (the fullest was within the band)
    # and leave a section 4 under its share. Re-pinned 2026-11-10 (PR 3): the pass ends when the course's gap from
    # target is within the band, so 11 / 11 / 8 (+1 / +1 / -2, gap 3) takes one more move: 3 moves, 11 / 10 / 9
    from scheduler.engine import _rebalance
    from scheduler.models import Dataset, Meeting, Program, Schedule, Section, Student

    secs = [Section("70-700", k, "", 12, "F", [Meeting(d, 540, 620)], 20) for k, d in (("A", "M"), ("B", "T"), ("C", "W"))]
    ids = [f"s{i:02d}" for i in range(30)]
    ds = Dataset(sections={s.key: s for s in secs}, students={a: Student(a, "P") for a in ids},
                 programs={"P": Program("P", ["70-700"])}, exemptions={})
    st = _State(ds, Settings(), Schedule(), load={k: 0 for k in ds.sections})
    for i, aid in enumerate(ids):
        st.add(aid, secs[0 if i < 12 else 1 if i < 24 else 2])
    assert _rebalance(st, set(ids)) == 3
    assert sorted(st.load.values()) == [9, 10, 11]
    assert all(abs(v - 10) <= BALANCE_BAND for v in st.load.values())
    assert _rebalance(st, set(ids)) == 0  # within the band: nothing more moves


def test_the_seat_cache_follows_the_reservations():
    # PR #131 review (Bugbot): effective seats read the reservations, so the cache is cleared when they are set and
    # lifted, or the second pass would still see the placement pass's reserved shares as the limit
    from scheduler.engine import _seats
    from scheduler.models import Dataset, Meeting, Program, Schedule, Section, Student

    sec = Section("70-700", "A", "", 12, "F", [Meeting("M", 540, 620)], 40)
    ds = Dataset(sections={sec.key: sec}, students={"s1": Student("s1", "P")}, programs={"P": Program("P", ["70-700"])}, exemptions={})
    st = _State(ds, Settings(), Schedule(), load={sec.key: 0})
    assert _seats(st, sec) == 40
    st.reserve = {sec.key: 5}
    st.seat_cache.clear()
    assert _seats(st, sec) == 5
    st.reserve = {}
    st.seat_cache.clear()
    assert _seats(st, sec) == 40
    # run() clears the cache at both changes: a build on this term seats every student up to the max, not to a share
    ds.students = {f"s{i}": Student(f"s{i}", "P") for i in range(40)}
    sch = run(ds)
    assert len(sch.assignments) == 40 and not sch.unplaced
