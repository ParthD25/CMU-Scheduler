import pytest

from scheduler.engine import BALANCE_BAND, Settings, _personal_cost, run
from scheduler.metrics import hard_conflicts, section_report, summarize
from scheduler.models import Dataset, Meeting, Schedule
from scheduler.occupancy import Occupancy
from tests.conftest import sec


def test_conflict_detection_edges():
    a = sec("1", "A", "MW", 600, 680)
    assert a.conflicts_with(sec("2", "A", "M", 650, 700))  # overlap
    assert not a.conflicts_with(sec("2", "A", "MW", 680, 760))  # back-to-back
    assert not a.conflicts_with(sec("2", "A", "TR", 600, 680))  # different days
    m1 = sec("3", "A", "MW", 600, 680, mini="1")
    m2 = sec("3", "B", "MW", 600, 680, mini="2")
    assert not m1.conflicts_with(m2)  # different minis
    assert a.conflicts_with(m1) and a.conflicts_with(m2)  # full semester overlaps both minis
    assert Meeting("MW", 600, 680).overlaps(Meeting("WF", 670, 700))


def test_tiny_case_forced_choices(tiny_ds):
    sch = run(tiny_ds)
    assert not hard_conflicts(tiny_ds, sch)
    assert not sch.unplaced
    for aid in tiny_ds.students:
        mine = sch.student_sections(aid)
        assert mine["95-891"] == "95-891 B"  # A clashes with the only 15-112 section
        assert mine["94-700"] in ("94-700 B1", "94-700 A2")  # A1 clashes with 95-891 B


def test_unplaceable_reports_reason(tiny_ds):
    tiny_ds.sections["95-891 B"].meetings = [Meeting("MW", 600, 640)]  # now both sections clash with 15-112
    sch = run(tiny_ds)
    assert len(sch.unplaced) == len(tiny_ds.students)
    for u in sch.unplaced:
        assert u.course == "95-891"
        assert "none of the 2 sections fit" in u.reason
        assert "blocked by 15-112 A" in u.reason
        # Alternatives of the same course are not schedule conflicts — don't list sibling keys as blockers.
        assert "95-891 A" not in u.reason and "95-891 B" not in u.reason


def test_unplaced_reason_three_alts_are_not_same_course_conflicts(tiny_ds):
    """Needs attention must not read like 'you conflict with A, B, and C' of the unplaced course."""
    from scheduler.engine import _State, _unplaced_reason, Settings
    from scheduler.models import Schedule

    # Third alternative for 95-891, also blocked by the fixed 15-112 slot.
    tiny_ds.sections["95-891 C"] = sec("95-891", "C", "MW", 9 * 60 + 30, 10 * 60 + 50)
    tiny_ds.sections["95-891 B"].meetings = [Meeting("MW", 600, 640)]
    st = _State(tiny_ds, Settings(), Schedule(), load={k: s.enrolled for k, s in tiny_ds.sections.items()})
    st.add("stu00", tiny_ds.sections["15-112 A"])
    reason = _unplaced_reason(st, "stu00", "95-891")
    assert reason.startswith("none of the 3 sections fit around this student's other courses")
    assert "A blocked by 15-112 A" in reason
    assert "B blocked by 15-112 A" in reason
    assert "C blocked by 15-112 A" in reason
    for sibling in ("95-891 A", "95-891 B", "95-891 C"):
        assert sibling not in reason
    # Old phrasing sounded like the student was in every section at once.
    assert "every section conflicts" not in reason
    assert "Sec A conflicts with" not in reason


def test_no_sections_offered(tiny_ds):
    tiny_ds.programs["AIM"].core_courses.append("99-999")
    sch = run(tiny_ds)
    assert {u.reason for u in sch.unplaced if u.course == "99-999"} == {"no sections offered this term"}


def test_exemptions_reduce_load(tiny_ds):
    tiny_ds.exemptions = {"stu00": {"94-700"}}
    sch = run(tiny_ds)
    assert "94-700" not in sch.student_sections("stu00")
    assert "94-700" in sch.student_sections("stu01")


def test_pilot_quality(sample_ds):
    sch = run(sample_ds)
    s = summarize(sample_ds, sch)
    assert s.hard_conflicts == 0
    assert s.unplaced == 0
    assert s.max_section_spread <= 2  # epic acceptance: even sections
    assert s.over_capacity_sections == 0
    expected = sum(len(sample_ds.required_courses(a)) for a in sample_ds.students)
    assert s.assignments == expected


def test_not_sequential_fill(sample_ds):
    """Regression for the old script that filled A, then B, then C."""
    rep = section_report(sample_ds, run(sample_ds))
    intro = rep[rep["course"] == "95-891"]["assigned"].tolist()
    assert max(intro) - min(intro) <= 1


def test_deterministic(sample_ds):
    assert run(sample_ds).assignments == run(sample_ds).assignments


def test_mini_balance_preference():
    s = Settings()
    two_two = [sec("a", "1", "M", 600, 680, "1"), sec("b", "1", "T", 600, 680, "1"),
               sec("c", "2", "M", 600, 680, "2"), sec("d", "2", "T", 600, 680, "2")]
    three_one = [sec("a", "1", "M", 600, 680, "1"), sec("b", "1", "T", 600, 680, "1"),
                 sec("c", "1", "W", 600, 680, "1"), sec("d", "2", "T", 600, 680, "2")]
    assert _personal_cost(two_two, s) < _personal_cost(three_one, s)


def test_long_day_penalised():
    s = Settings()
    long_day = [sec("a", "A", "M", 9 * 60 + 30, 10 * 60 + 50), sec("b", "A", "M", 17 * 60 + 10, 18 * 60 + 30)]
    short_day = [sec("a", "A", "M", 9 * 60 + 30, 10 * 60 + 50), sec("b", "A", "W", 17 * 60 + 10, 18 * 60 + 30)]
    assert _personal_cost(long_day, s) > _personal_cost(short_day, s)


def test_over_capacity_is_flagged_when_unavoidable(tiny_ds):
    """2026-11-05 (the owner's rule): the max is a ceiling here (no room is known), so the seven students the single
    15-112 section cannot hold go to needs-attention with the section's numbers. Re-pinned 2026-11-10: the old
    allow_over_capacity switch seated them past it; an old caller's flag is now ignored and the run is the same."""
    for s in tiny_ds.sections.values():
        s.capacity = 5  # 12 students but only 5 seats per section
    sch = run(tiny_ds)
    short = [u for u in sch.unplaced if u.course == "15-112"]
    assert len(short) == 7 and all(u.reason.startswith("no seat: every section of 15-112 is full — A full (5 / 5)") for u in short)
    assert not section_report(tiny_ds, sch)["over_capacity"].any()
    flagged = run(tiny_ds, Settings.from_dict({"allow_over_capacity": True}))
    assert flagged.assignments == sch.assignments and flagged.unplaced == sch.unplaced


def test_existing_enrollment_counts_toward_balance(tiny_ds):
    tiny_ds.sections["94-700 B1"].enrolled = 20  # other schools already fill B1
    sch = run(tiny_ds)
    counts = sch.section_counts()
    assert counts.get("94-700 A2", 0) > counts.get("94-700 B1", 0)


def test_locks_kept_and_program_scoped_run(sample_ds):
    first = run(sample_ds)
    aid = next(a for a, s in sample_ds.students.items() if s.program == "BIDA")
    course = "95-891"
    current = first.assignments[(aid, course)]
    other = next(s.key for s in sample_ds.sections_for(course) if s.key != current)
    base = first.copy()
    base.assignments[(aid, course)] = other
    base.locked.add((aid, course))
    mism_before = {k: v for k, v in first.assignments.items() if sample_ds.students[k[0]].program == "MISM"}

    second = run(sample_ds, base=base, programs={"BIDA"})
    assert second.assignments[(aid, course)] == other
    assert (aid, course) in second.locked
    mism_after = {k: v for k, v in second.assignments.items() if sample_ds.students[k[0]].program == "MISM"}
    assert mism_after == mism_before  # out-of-scope programs untouched
    assert not hard_conflicts(sample_ds, second)


def _stats_choice_ds(tiny_ds):
    from scheduler.models import PlacementGroup
    from tests.conftest import sec

    tiny_ds.programs["AIM"].core_courses.extend(["90-707", "90-711"])
    tiny_ds.placement_groups = [PlacementGroup("stats", ("90-707", "90-711"), ("AIM",))]
    tiny_ds.sections["90-707 A"] = sec("90-707", "A", "F", 14 * 60, 15 * 60 + 20)
    tiny_ds.sections["90-711 A"] = sec("90-711", "A", "MW", 9 * 60 + 30, 10 * 60 + 50)
    return tiny_ds


def test_engine_defaults_an_undecided_or_choice_to_the_first_course(tiny_ds):
    """2026-11-20 (the owner): a student with no exemption, no placement and no preference takes the FIRST course in
    the cell (90-707), automatically, with no asking. The engine never invents a non-first alternative, and no
    "choice needed" row is left."""
    ds = _stats_choice_ds(tiny_ds)
    sch = run(ds)
    for aid in ds.students:
        assert (aid, "90-707") in sch.assignments and (aid, "90-711") not in sch.assignments, aid
        assert not [u for u in sch.unplaced if u.andrew_id == aid and u.course in ("90-707", "90-711")], aid


def test_recorded_choice_is_scheduled(tiny_ds):
    ds = _stats_choice_ds(tiny_ds)
    ds.placements = {aid: {"stats": "90-707"} for aid in ds.students}
    sch = run(ds)
    for aid in ds.students:
        assert (aid, "90-707") in sch.assignments and (aid, "90-711") not in sch.assignments
    assert not [u for u in sch.unplaced if u.course in ("90-707", "90-711")]


def test_capacity_is_hard_when_a_feasible_placement_exists(tiny_ds):
    """Seats exist elsewhere, so no section may end over its max."""
    for s in tiny_ds.sections.values():
        s.capacity = 8
    tiny_ds.sections["95-891 B"].capacity = 20  # 95-891 can take everyone; the rest of the courses are single-fit
    tiny_ds.sections["15-112 A"].capacity = 12
    sch = run(tiny_ds)
    rep = section_report(tiny_ds, sch)
    assert not sch.unplaced
    assert not rep["over_capacity"].any(), rep[rep["over_capacity"]]


def test_an_over_capacity_section_is_explained(tiny_ds):
    """Re-pinned 2026-11-10: the over-capacity schedule this reads was the old switch's build (the seven placed past
    the max). No build makes one now, so it is the build plus the seven rows written in by hand, as the office's own
    locked rows could leave it; the report still says why."""
    for s in tiny_ds.sections.values():
        s.capacity = 5  # 12 students need the single 15-112 section: 7 can't avoid it
    sch = run(tiny_ds)
    for u in [u for u in sch.unplaced if u.course == "15-112"]:
        sch.assignments[(u.andrew_id, "15-112")] = "15-112 A"
    sch.unplaced = [u for u in sch.unplaced if u.course != "15-112"]
    rep = section_report(tiny_ds, sch)
    row = rep[(rep["course"] == "15-112")].iloc[0]
    assert row["over_capacity"] and row["over_by"] == 7
    assert "only section of 15-112" in row["capacity_note"]
    assert not rep[~rep["over_capacity"]]["capacity_note"].any()


def test_retry_unplaced_places_a_now_free_section(tiny_ds):
    from scheduler.engine import Settings, _State, _retry_unplaced
    from scheduler.models import Schedule, Unplaced

    st = _State(tiny_ds, Settings(), Schedule(), load={k: s.enrolled for k, s in tiny_ds.sections.items()})
    st.add("stu00", tiny_ds.sections["15-112 A"])
    st.schedule.unplaced.append(Unplaced("stu00", "95-891", "section B is free now — assign in Review"))
    _retry_unplaced(st, {"stu00"})
    assert st.schedule.assignments[("stu00", "95-891")] == "95-891 B"
    assert not st.schedule.unplaced


def test_run_does_not_leave_free_sections_unplaced(tiny_ds):
    tiny_ds.sections["95-891 B"].meetings = [Meeting("MW", 600, 640)]
    blocked = run(tiny_ds)
    assert any(u.course == "95-891" for u in blocked.unplaced)
    assert all("free now" not in u.reason and "assign in Review" not in u.reason for u in blocked.unplaced)
    tiny_ds.sections["95-891 B"].meetings = [Meeting("TR", 14 * 60, 15 * 60 + 20)]
    placed = run(tiny_ds, base=blocked)
    assert not any(u.course == "95-891" for u in placed.unplaced)
    assert all((aid, "95-891") in placed.assignments for aid in tiny_ds.students)


def test_settings_roundtrip():
    s = Settings(weight_mini=5)
    assert Settings.from_dict(s.to_dict()) == s


def test_empty_schedule_metrics(sample_ds):
    s = summarize(sample_ds, Schedule())
    assert s.assignments == 0 and s.hard_conflicts == 0


def test_shorten_days_preserves_loads_scope_and_locks(tmp_path, monkeypatch):
    import scheduler.engine as engine
    from scheduler.synth import write
    from scheduler.ingest import load_folder
    ds, _ = load_folder(write(tmp_path, seed=20261011, counts={'BIDA': 142, 'MISM': 188}))
    optimizer = engine._shorten_days
    monkeypatch.setattr(engine, '_shorten_days', lambda *args: 0)
    baseline = run(ds)
    monkeypatch.setattr(engine, '_shorten_days', optimizer)
    improved = run(ds)
    assert summarize(ds, improved).students_with_long_days < summarize(ds, baseline).students_with_long_days
    # 2026-11-05: the pass also moves a student to a sibling seat inside the balance band, so section counts may
    # differ by a seat; the spread stays within the band and nobody is over (tests/test_invariants.py)
    assert summarize(ds, improved).max_section_spread <= max(BALANCE_BAND, summarize(ds, baseline).max_section_spread)
    assert not section_report(ds, improved)["over_capacity"].any()
    assert set(improved.assignments) == set(baseline.assignments)
    assert {(u.andrew_id, u.course) for u in improved.unplaced} == {(u.andrew_id, u.course) for u in baseline.unplaced}
    assert not hard_conflicts(ds, improved)
    assert run(ds).assignments == improved.assignments
    baseline.locked = set(list(baseline.assignments)[:30])
    scoped = run(ds, base=baseline, programs={'BIDA'})
    for pair, key in baseline.assignments.items():
        if pair in baseline.locked or ds.students[pair[0]].program != 'BIDA':
            assert scoped.assignments[pair] == key


# ---------- P0-2 / B2 / B3: "either, fill by seats", "neither", locked seats first, shared rooms ----------

def _either_ds(n: int = 6, cap_a: int = 2, cap_b: int = 10):
    """One program whose only requirement is "90-707 or 90-711" (fill by seats); 90-707 A has `cap_a` seats."""
    from scheduler.models import FILL_BY_SEATS, PlacementGroup, Program, Student
    from tests.conftest import sec

    sections = [sec("90-707", "A", "MW", 9 * 60 + 30, 10 * 60 + 50, capacity=cap_a),
                sec("90-711", "A", "TR", 9 * 60 + 30, 10 * 60 + 50, capacity=cap_b)]
    students = {f"stu{i:02d}": Student(f"stu{i:02d}", "PPM") for i in range(n)}
    ds = Dataset(sections={s.key: s for s in sections}, students=students,
                 programs={"PPM": Program("PPM", ["90-707", "90-711"], 12, 0)}, exemptions={},
                 placements={aid: {"stats": FILL_BY_SEATS} for aid in students},
                 placement_groups=[PlacementGroup("stats", ("90-707", "90-711"), ("PPM",))])
    return ds


def test_bulk_pick_overloads_one_course_but_fill_by_seats_spreads_students():
    """P0-2 root cause, reproduced: a pick of 90-707 for everyone exceeds its seats (the engine cannot avoid it),
    while "either, fill by seats" puts each student where a seat is."""
    from scheduler.metrics import section_report

    ds = _either_ds(n=6, cap_a=2, cap_b=10)
    picked = _either_ds(n=6, cap_a=2, cap_b=10)
    picked.placements = {aid: {"stats": "90-707"} for aid in picked.students}
    # 2026-11-05: by default the max is a ceiling, so the pick leaves four students without a seat. Re-pinned
    # 2026-11-10: the old switch seated them past it; now the report is read on those four written in by hand
    short = run(picked)
    assert len(short.assignments) == 2 and [u.reason[:30] for u in short.unplaced] == ["no seat: every section of 90-7"] * 4
    for u in short.unplaced:
        short.assignments[(u.andrew_id, u.course)] = "90-707 A"
    rep = section_report(picked, short).set_index("section")
    assert int(rep.loc["A"].iloc[0]["total_load"]) == 6 and bool(rep[rep["course"] == "90-707"]["over_capacity"].iloc[0])

    sch = run(ds)
    counts = sch.section_counts()
    # split by available seats (2 : 10), so one student lands in A and five in B; nobody is over a max
    assert counts.get("90-707 A", 0) == 1 and counts.get("90-711 A", 0) == 5
    assert not sch.unplaced and all(sum((aid, c) in sch.assignments for c in ("90-707", "90-711")) == 1 for aid in ds.students)
    assert not section_report(ds, sch)["over_capacity"].any()


def test_fill_by_seats_never_double_counts_existing_enrollment():
    """Enrolled = seats taken elsewhere + placed by this run, each once; free seats respect the existing ones."""
    from scheduler.metrics import section_report

    ds = _either_ds(n=4, cap_a=5, cap_b=5)
    ds.sections["90-707 A"].enrolled = 4  # one seat left there
    sch = run(ds)
    rep = section_report(ds, sch).set_index("course")
    assert int(rep.loc["90-707"]["existing_enrolled"]) == 4 and int(rep.loc["90-707"]["assigned"]) == 1
    assert int(rep.loc["90-707"]["total_load"]) == 5 and int(rep.loc["90-711"]["assigned"]) == 3
    assert not rep["over_capacity"].any()


def test_fill_by_seats_tries_the_other_option_when_the_first_clashes():
    ds = _either_ds(n=1, cap_a=10, cap_b=10)
    from tests.conftest import sec
    ds.sections["15-112 A"] = sec("15-112", "A", "MW", 9 * 60 + 30, 10 * 60 + 50)  # clashes with 90-707 A
    ds.programs["PPM"].core_courses.append("15-112")
    sch = run(ds)
    assert ("stu00", "90-711") in sch.assignments and ("stu00", "90-707") not in sch.assignments and not sch.unplaced


def _blocked_core_ds(cap_a: int = 10, cap_b: int = 10, enrolled_b: int = 0):
    """Issue #115: one student, "90-707 or 90-711" (fill by seats) plus the single-section core 93-861 A at the same
    time as 90-707 A. The pick lands on 90-707 (both options free, curriculum order) and `course_order` places it
    BEFORE the core: both have one section and one request, and '90-707' < '93-861' on the tie. That ordering is
    the artefact the fix is about, so the tests assert it rather than rely on it."""
    from tests.conftest import sec

    ds = _either_ds(n=1, cap_a=cap_a, cap_b=cap_b)
    ds.sections["90-711 A"].enrolled = enrolled_b
    ds.sections["93-861 A"] = sec("93-861", "A", "MW", 9 * 60 + 30, 10 * 60 + 50)
    ds.programs["PPM"].core_courses.append("93-861")
    assert "90-707" < "93-861", "the pick's course must sort before the core or this fixture no longer pins #115"
    return ds


def test_repair_switches_the_either_pick_so_a_single_section_core_fits():
    """Pins issue #115. On HEAD 2cc7177 the repair moved a blocker only among its own sections, so 93-861 stayed
    unplaced with "none of the 1 section fit ... A blocked by 90-707 A"; now the pick is switched to 90-711."""
    ds = _blocked_core_ds()
    sch = run(ds)
    assert ("stu00", "93-861") in sch.assignments and sch.assignments[("stu00", "90-711")] == "90-711 A"
    assert ("stu00", "90-707") not in sch.assignments and not sch.unplaced
    assert not hard_conflicts(ds, sch)
    assert sum((aid, c) in sch.assignments for aid in ds.students for c in ("90-707", "90-711")) == 1


def test_repair_never_switches_the_either_pick_into_a_full_section():
    """The switch only takes a seat with room (the allow_over pass this once named is gone, 2026-11-10).
    Counterexample pinned: 90-711 A has 1 seat and 1 enrolled; a switch there would put the student at 2/1 and move
    the row from Needs attention to Sections over the max. HEAD keeps the seats the same way (it never switched);
    a fix that adds the group's seats to the allow_over pass unfiltered breaks it. Also pins the Why column, which
    HEAD fails: the blocker is named as an 'either' pick whose alternative was tried."""
    from scheduler.metrics import section_report

    ds = _blocked_core_ds(cap_b=1, enrolled_b=1)
    sch = run(ds)
    assert sch.assignments == {("stu00", "90-707"): "90-707 A"}
    assert not section_report(ds, sch)["over_capacity"].any()
    assert [u.course for u in sch.unplaced] == ["93-861"]
    reason = sch.unplaced[0].reason
    assert "A blocked by 90-707 A (an 'either' pick; 90-711 doesn't fit either)" in reason and len(reason) < 200
    assert "93-861 A" not in reason


def test_a_switched_pick_keeps_its_remaining_alternatives_for_the_next_repair():
    """The alternatives key must follow the pick. Counterexample pinned: a three-course group (90-707, 90-711,
    90-777) and two cores, 93-861 A (clashes with 90-707 A) and 93-862 A (clashes with 90-711 A). The first repair
    switches the pick to 90-711; with the key still on (stu00, '90-707') the second repair sees no alternative for
    90-711 and 93-862 stays unplaced. With the key moved it switches again, to 90-777. A failed attempt puts the key
    back where it was."""
    from scheduler.engine import _State, _try_repair
    from tests.conftest import sec

    ds = _blocked_core_ds()
    # 90-777 A stacks on 93-861's days, so the first repair prefers 90-711 A (lower day-stack cost)
    ds.sections["90-777 A"] = sec("90-777", "A", "MW", 14 * 60, 15 * 60 + 20, capacity=10)
    ds.sections["93-862 A"] = sec("93-862", "A", "TR", 9 * 60 + 30, 10 * 60 + 50)
    ds.programs["PPM"].core_courses.append("93-862")
    ds.placement_groups[0].courses = ("90-707", "90-711", "90-777")
    sch = run(ds)
    assert not sch.unplaced and not hard_conflicts(ds, sch)
    assert sch.student_sections("stu00") == {"93-861": "93-861 A", "93-862": "93-862 A", "90-777": "90-777 A"}

    # the key itself, through one repair call: moved on success, restored on rollback
    st = _State(ds, Settings(), Schedule(), load={k: s.enrolled for k, s in ds.sections.items()})
    st.add("stu00", ds.sections["90-707 A"])
    st.alternatives[("stu00", "90-707")] = ["90-711", "90-777"]
    assert _try_repair(st, "stu00", "93-861")
    assert st.alternatives == {("stu00", "90-711"): ["90-707", "90-777"]}
    st.add("stu00", ds.sections["93-862 A"])
    ds.sections["93-863 A"] = sec("93-863", "A", "TR", 9 * 60 + 30, 10 * 60 + 50)  # blocked by 90-711 A and 93-862 A
    st.load["93-863 A"] = 0
    st.occ = Occupancy(ds)  # the seat rule is built from the dataset once: a section added after needs it rebuilt
    before = dict(st.schedule.assignments)
    assert not _try_repair(st, "stu00", "93-863")  # the pick could switch to 90-777, but 93-862 has nowhere to go
    assert st.schedule.assignments == before and st.alternatives == {("stu00", "90-711"): ["90-707", "90-777"]}


def test_repair_never_switches_a_locked_either_pick():
    """A kept Master letter (locked) is never switched: 93-861 stays unplaced and the Why column says so. Guard, not
    a counterexample: HEAD skips locked blockers already; this pins that the wider repair kept the lock check."""
    ds = _blocked_core_ds()
    base = Schedule({("stu00", "90-707"): "90-707 A"}, locked={("stu00", "90-707")})
    sch = run(ds, base=base)
    assert sch.assignments == {("stu00", "90-707"): "90-707 A"} and ("stu00", "90-707") in sch.locked
    assert [u.course for u in sch.unplaced] == ["93-861"] and "90-707 A (locked)" in sch.unplaced[0].reason


def test_a_pick_placed_on_its_second_option_by_place_any_is_still_switched_by_a_later_repair():
    """The key must follow the pick whichever placer moved it. Counterexample pinned: the core 80-100 A sorts before
    the pick and clashes with 90-707 A, so _place_any lands the pick on 90-711 A straight away; 93-861 A then clashes
    with 90-711 A while 90-777 A is free. With the key left on (stu00, '90-707') the repair saw an ordinary blocker
    and 93-861 stayed unplaced ("A blocked by 90-711 A"); with the key moved the pick switches to 90-777."""
    from scheduler.engine import _State, _place_any
    from tests.conftest import sec

    ds = _either_ds(n=1, cap_a=10, cap_b=10)
    ds.sections["90-777 A"] = sec("90-777", "A", "MW", 14 * 60, 15 * 60 + 20, capacity=10)
    ds.placement_groups[0].courses = ("90-707", "90-711", "90-777")
    ds.sections["80-100 A"] = sec("80-100", "A", "MW", 9 * 60 + 30, 10 * 60 + 50)
    ds.sections["93-861 A"] = sec("93-861", "A", "TR", 9 * 60 + 30, 10 * 60 + 50)
    ds.programs["PPM"].core_courses += ["80-100", "93-861"]
    sch = run(ds, Settings(seed=42))
    assert not sch.unplaced and not hard_conflicts(ds, sch)
    assert sch.student_sections("stu00") == {"80-100": "80-100 A", "93-861": "93-861 A", "90-777": "90-777 A"}

    # the key itself: _place_any takes the second option and the alternatives move with it
    st = _State(ds, Settings(), Schedule(), load={k: s.enrolled for k, s in ds.sections.items()})
    st.add("stu00", ds.sections["80-100 A"])
    st.alternatives[("stu00", "90-707")] = ["90-711", "90-777"]
    assert _place_any(st, "stu00", "90-707") and st.schedule.assignments[("stu00", "90-711")] == "90-711 A"
    assert st.alternatives == {("stu00", "90-711"): ["90-707", "90-777"]}


def test_neither_offered_is_a_recorded_placement_issue_not_a_block():
    """B3.1: Erin marks "neither" when no option has sections; Build proceeds and the gap is listed, never retried."""
    from scheduler.models import NEITHER_OFFERED, NEITHER_REASON

    ds = _either_ds(n=2)
    del ds.sections["90-707 A"]
    del ds.sections["90-711 A"]
    ds.placements = {aid: {"stats": NEITHER_OFFERED} for aid in ds.students}
    sch = run(ds)
    rows = [u for u in sch.unplaced if u.course == "90-707"]
    assert len(rows) == 2 and all(u.reason.startswith(NEITHER_REASON) and "marked by staff" in u.reason for u in rows)
    assert not sch.assignments


def test_locked_students_take_seats_first():
    """B2.5: a locked placement from the base keeps its seat; newcomers get what is left."""
    from scheduler.models import Program, Student
    from tests.conftest import sec

    sections = [sec("95-703", "A", "MW", 9 * 60 + 30, 10 * 60 + 50, capacity=1),
                sec("95-703", "B", "TR", 9 * 60 + 30, 10 * 60 + 50, capacity=5)]
    students = {f"stu{i:02d}": Student(f"stu{i:02d}", "AIM") for i in range(3)}
    ds = Dataset(sections={s.key: s for s in sections}, students=students,
                 programs={"AIM": Program("AIM", ["95-703"], 12, 0)}, exemptions={})
    base = Schedule(assignments={("stu02", "95-703"): "95-703 A"}, locked={("stu02", "95-703")})
    sch = run(ds, base=base)
    assert sch.assignments[("stu02", "95-703")] == "95-703 A"
    assert all(sch.assignments[(a, "95-703")] == "95-703 B" for a in ("stu00", "stu01"))


def test_sections_sharing_a_room_count_once_toward_the_shared_max():
    """B2.3: cross-listed = same room, same time. 90-707 A (max 2) and 95-888 A (max 3) are one class; round 9 (QA
    D1): their shared max is the sum of their maxes, 5, so 6 students are 1 over, on both rows."""
    from scheduler.metrics import section_report
    from scheduler.models import Program, Student
    from tests.conftest import sec

    a = sec("90-707", "A", "MW", 9 * 60 + 30, 10 * 60 + 50, capacity=2)
    b = sec("95-888", "A", "MW", 9 * 60 + 30, 10 * 60 + 50, capacity=3)
    a.room = b.room = "HBH 1006"
    students = {f"p{i}": Student(f"p{i}", "PPM") for i in range(3)} | {f"d{i}": Student(f"d{i}", "DA") for i in range(3)}
    ds = Dataset(sections={a.key: a, b.key: b}, students=students,
                 programs={"PPM": Program("PPM", ["90-707"], 12, 0), "DA": Program("DA", ["95-888"], 12, 0)}, exemptions={})
    # 2026-11-05: by default the shared max is a ceiling too: five are seated, the sixth row names the full class
    short = run(ds)
    assert len(short.assignments) == 5 and len(short.unplaced) == 1
    assert short.unplaced[0].reason.startswith("no seat: every section of ") and "full (" in short.unplaced[0].reason
    # re-pinned 2026-11-10: the sixth was the old switch's seat; now written in by hand, as a locked row could be
    (u,) = short.unplaced
    short.assignments[(u.andrew_id, u.course)] = ds.sections_for(u.course)[0].key
    rep = section_report(ds, short).set_index("course")
    assert int(rep.loc["90-707"]["total_load"]) == 3 and int(rep.loc["90-707"]["group_load"]) == 6
    assert rep.loc["90-707"]["shared_with"] == "95-888 A" and bool(rep.loc["90-707"]["over_capacity"])
    assert [int(rep.loc[c]["shared_max"]) for c in ("90-707", "95-888")] == [5, 5]
    assert [int(rep.loc[c]["over_by"]) for c in ("90-707", "95-888")] == [1, 1]
    assert int(rep.loc["90-707"]["capacity"]) == 2  # the section's own max is still reported
    assert rep.loc["95-888"]["capacity_note"] == ("Over the shared max by 1 (6 / 5): it is cross-listed with 90-707 A "
                                                  "(same room, same time, room seats unknown), counted together against the sum of their "
                                                  "maxes.")


def _cross_listed(pairs):
    """Round 9 (QA D1): a dataset of cross-listed pairs, each in its own room at its own hour, with the seats already
    taken (`enrolled`) and nobody placed. pairs: [((course, section, max, enrolled), (course, section, max, enrolled))]."""
    from scheduler.models import Program, Student
    from tests.conftest import sec

    sections = {}
    for i, pair in enumerate(pairs):
        for course, section, cap, enrolled in pair:
            s = sec(course, section, "MW", 8 * 60 + 60 * i, 8 * 60 + 60 * i + 50, capacity=cap, enrolled=enrolled)
            s.room = f"HBH {1001 + i}"
            sections[s.key] = s
    return Dataset(sections=sections, students={"s1": Student("s1", "P")},
                   programs={"P": Program("P", [], 12, 0)}, exemptions={})


def test_the_shared_max_is_the_sum_of_the_groups_maxes_for_the_qa_pairs():
    """Round 9 (QA D1): QA saw 94-431 B2 "33 / 2 … Over by 31", 95-443 A 35 / 5, 94-431 C2 27 / 2 and 94-423 A 22 / 3:
    the group's load held against one section's max. Synthetic partners: with the shared max (the sum of the maxes)
    none of them is over, and the report never says "Over by"."""
    from scheduler.metrics import section_report, summarize

    ds = _cross_listed([
        (("94-431", "B2", 2, 0), ("94-834", "B2", 31, 33)),
        (("95-443", "A", 5, 3), ("95-843", "A", 35, 32)),
        (("94-431", "C2", 2, 0), ("94-834", "C2", 25, 27)),
        (("94-423", "A", 3, 1), ("94-823", "A", 20, 21)),
    ])
    sch = Schedule()
    rep = section_report(ds, sch)
    rep = rep.set_index(rep["course"] + " " + rep["section"])
    got = {k: (int(rep.loc[k, "group_load"]), int(rep.loc[k, "shared_max"]), rep.loc[k, "capacity_status"])
           for k in ("94-431 B2", "95-443 A", "94-431 C2", "94-423 A")}
    assert got == {"94-431 B2": (33, 33, "full"), "95-443 A": (35, 40, "ok"), "94-431 C2": (27, 27, "full"),
                   "94-423 A": (22, 23, "near")}
    qa = ["94-431 B2", "95-443 A", "94-431 C2", "94-423 A"]
    assert not rep.loc[qa, "over_capacity"].any() and (rep.loc[qa, "over_by"] == 0).all() and not rep["check_data"].any()
    assert (rep.loc[qa, "capacity_note"] == "").all()
    # issue #114: the made-up partners 94-834 B2 (33 / 31), 94-834 C2 (27 / 25) and 94-823 A (21 / 20) hold more than
    # their OWN max while their pool is only at or under its limit: over on their own side, with their own numbers
    # and no partner (before #114 the report read the pool alone and called the whole room 0 over)
    over = rep[rep["over_capacity"]]
    assert {k: (int(r.seat_load), int(r.seat_max), int(r.over_by), r.capacity_status) for k, r in over.iterrows()} == {
        "94-834 B2": (33, 31, 2, "over"), "94-834 C2": (27, 25, 2, "over"), "94-823 A": (21, 20, 1, "over")}
    assert over["capacity_note"].str.startswith("Over its max by").all() and not over["capacity_note"].str.contains("shared").any()
    assert summarize(ds, sch).over_capacity_sections == 3


def test_a_shared_max_under_five_says_check_the_data_and_a_group_without_a_max_is_never_over():
    """Round 9 (QA D1): two sections of 2 seats in one room make a shared max of 4: "check the data", not "Over by 6".
    A group where one section has no max on file has no shared max at all; issue #114: then the own max alone decides,
    so 90-802 A at 12 / 10 is over by 2 (before #114 the report read the pool alone and the pair was never over)."""
    from scheduler.exports import section_capacity_rows
    from scheduler.metrics import SHARED_MAX_MIN, section_report

    ds = _cross_listed([(("90-801", "A1", 2, 7), ("90-901", "A1", 2, 3)), (("90-802", "A", 10, 12), ("90-902", "A", 0, 4))])
    rep = section_report(ds, Schedule())
    rep = rep.set_index(rep["course"] + " " + rep["section"])
    assert SHARED_MAX_MIN == 5
    row = rep.loc["90-801 A1"]
    assert (int(row["group_load"]), int(row["shared_max"]), bool(row["check_data"])) == (10, 4, True)
    assert row["capacity_note"] == ("Shared max of 4 looks wrong — check the data: it is cross-listed with 90-901 A1 "
                                    "(same room, same time, room seats unknown) and their maxes add up to 4 (10 / 4).")
    assert "Over" not in row["capacity_note"]
    # a suspect pool does not gate (issue #114), but its rows keep the round 9 "check the data" reading whole: 10 / 4, 6 over
    assert [(int(rep.loc[k, "over_by"]), int(rep.loc[k, "seat_load"]), int(rep.loc[k, "seat_max"])) for k in ("90-801 A1", "90-901 A1")] == [(6, 10, 4)] * 2
    # no shared max: the pool does not count, so the own max decides: 90-802 A is over (12 / 10) with its own numbers,
    # 90-902 A (no max of its own either) is unknown
    assert (rep.loc["90-802 A", "capacity_status"], bool(rep.loc["90-802 A", "over_capacity"]), int(rep.loc["90-802 A", "over_by"]),
            int(rep.loc["90-802 A", "seat_load"]), int(rep.loc["90-802 A", "seat_max"])) == ("over", True, 2, 12, 10)
    assert rep.loc["90-802 A", "capacity_note"].startswith("Over its max by 2 (12 / 10).")
    assert (rep.loc["90-902 A", "capacity_status"], bool(rep.loc["90-902 A", "over_capacity"]), int(rep.loc["90-902 A", "over_by"])) == (
        "unknown", False, 0)
    for k in ("90-802 A", "90-902 A"):
        assert rep.loc[k, "shared_max"] is None or rep.loc[k, "shared_max"] != rep.loc[k, "shared_max"]
    rows = {f"{r['Course']} {r['Section']}": r for r in section_capacity_rows(ds, Schedule())}
    assert (rows["90-801 A1"]["Max"], rows["90-801 A1"]["Seats left"], rows["90-801 A1"]["Status"]) == (4, -6, "OVER MAX")
    assert (rows["90-802 A"]["Max"], rows["90-802 A"]["Seats left"], rows["90-802 A"]["Status"]) == (10, -2, "OVER MAX")
    assert (rows["90-902 A"]["Max"], rows["90-902 A"]["Status"]) == (None, "Max unknown")
    # the advisor workbook's "Over max" sheet: the load and the max the row is counted with, and why
    import io

    from openpyxl import load_workbook

    from scheduler.exports import program_workbook
    ds.programs["P"].core_courses = ["90-801"]
    ws = load_workbook(io.BytesIO(program_workbook(ds, Schedule(), "P")))["Over max"]
    head = [c.value for c in ws[1]]
    (only,) = list(ws.iter_rows(min_row=2, values_only=True))
    got = {h: only[head.index(h)] for h in ("Course", "Enrolled", "Max", "Over by", "Cross-listed with")}
    assert got == {"Course": "90-801", "Enrolled": 10, "Max": 4, "Over by": 6, "Cross-listed with": "90-901 A1"}
    assert only[head.index("Why")].startswith("Shared max of 4 looks wrong — check the data")


def test_fill_by_seats_leaves_seats_for_students_who_must_take_that_course():
    """P0-A (round 3): "either, fill by seats" counts the definite demand first. 90-777 A is also a plain core of
    another program (HCA); the undecided PPM students must not take the seats HCA needs, or HCA ends over the max."""
    from scheduler.metrics import section_report
    from scheduler.models import FILL_BY_SEATS, PlacementGroup, Program, Student
    from tests.conftest import sec

    sections = [sec("90-707", "A", "MW", 9 * 60 + 30, 10 * 60 + 50, capacity=20),
                sec("90-777", "A", "TR", 9 * 60 + 30, 10 * 60 + 50, capacity=10)]
    students = {f"ppm{i:02d}": Student(f"ppm{i:02d}", "PPM") for i in range(8)}
    students |= {f"hca{i:02d}": Student(f"hca{i:02d}", "HCA") for i in range(9)}
    ds = Dataset(sections={s.key: s for s in sections}, students=students,
                 programs={"PPM": Program("PPM", ["90-707", "90-777"], 12, 0), "HCA": Program("HCA", ["90-777"], 12, 0)},
                 exemptions={},
                 placements={aid: {"stats": FILL_BY_SEATS} for aid in students if aid.startswith("ppm")},
                 placement_groups=[PlacementGroup("stats", ("90-707", "90-777"), ("PPM",))])
    sch = run(ds)
    rep = section_report(ds, sch).set_index("course")
    assert not sch.unplaced
    assert int(rep.loc["90-777"]["total_load"]) <= 10 and not rep["over_capacity"].any()
    # 9 HCA students need 90-777 (1 seat left of 10): at most one undecided student goes there, the rest to 90-707
    assert int(rep.loc["90-707"]["total_load"]) >= 7


def test_placeholder_rooms_never_make_sections_share_a_max():
    """Three mini sections listed in room "TBA" at the same hour are three classes, not one over-full room."""
    from scheduler.metrics import is_placeholder_room, section_report, shared_room_groups
    from scheduler.models import Program, Student
    from tests.conftest import sec

    secs = [sec("90-884", s, "F", 9 * 60 + 30, 10 * 60 + 50, capacity=6) for s in ("U2", "V2", "W2")]
    for x in secs:
        x.room = "TBA"
        x.enrolled = 6
    ds = Dataset(sections={x.key: x for x in secs}, students={"s1": Student("s1", "P")},
                 programs={"P": Program("P", [], 12, 0)}, exemptions={})
    assert shared_room_groups(ds) == {}
    rep = section_report(ds, run(ds))
    assert list(rep["group_load"]) == [6, 6, 6] and not rep["over_capacity"].any()
    assert is_placeholder_room("CMU REMOTE") and is_placeholder_room(" ") and not is_placeholder_room("HBH 1002")
    secs[0].room = secs[1].room = "HBH 1002"
    assert shared_room_groups(ds) == {"90-884 U2": ["90-884 V2"], "90-884 V2": ["90-884 U2"]}


def _shared_room_ds(n_students: int, a_cap=3, a_enrolled=2, b_cap=35, b_enrolled=36, c_cap=50):
    """Issue #114: course 95-452 has A (room HBH 1206, MW 17:00) and C (another room); 95-752 A (another program's
    course) meets in A's room at A's time, so A and 95-752 A are one class. By default A alone has a seat (2 / 3)
    while the pair is full (38 / 38)."""
    from scheduler.models import Program, Student
    from tests.conftest import sec

    a = sec("95-452", "A", "MW", 17 * 60, 18 * 60 + 20, capacity=a_cap, enrolled=a_enrolled)
    c = sec("95-452", "C", "MW", 17 * 60, 18 * 60 + 20, capacity=c_cap)
    b = sec("95-752", "A", "MW", 17 * 60, 18 * 60 + 20, capacity=b_cap, enrolled=b_enrolled)
    a.room = b.room = "HBH 1206"
    c.room = "HBH 1007"
    students = {f"s{i:02d}": Student(f"s{i:02d}", "P") for i in range(n_students)}
    return Dataset(sections={s.key: s for s in (a, c, b)}, students=students,
                   programs={"P": Program("P", ["95-452"], 12, 0), "Q": Program("Q", ["95-752"], 12, 0)}, exemptions={})


def test_the_engine_never_fills_the_empty_side_of_a_full_shared_room():
    """Issue #114. 95-452 A has one seat of its own (2 / 3) but its room is full (38 / 38 with 95-752 A). Pinned
    counterexample: on HEAD _has_room(A) read the own max alone, so once C was fuller than A by fill ratio (34 of its
    50 seats) _best_section took A's seat and the pair read 39 / 38 over on both rows (in a full build the rebalance
    happened to undo it). Now A is only ever an over-max fallback: with C roomy every student lands in C and the pair
    stays at its shared max."""
    from scheduler.engine import _State, _best_section
    from scheduler.metrics import section_report

    ds = _shared_room_ds(40)
    st = _State(ds, Settings(), Schedule(), load={k: s.enrolled for k, s in ds.sections.items()})
    st.load["95-452 C"] = 34  # fuller than A's 2 / 3 by fill ratio: the balance cost now prefers A's last seat
    assert _best_section(st, "s00", [ds.sections["95-452 A"], ds.sections["95-452 C"]]).key == "95-452 C"
    sch = run(ds)
    assert not sch.unplaced and not hard_conflicts(ds, sch)
    assert all(k == "95-452 C" for (_, course), k in sch.assignments.items() if course == "95-452")
    rep = section_report(ds, sch)
    rep = rep.set_index(rep["course"] + " " + rep["section"])
    assert (int(rep.loc["95-452 A", "group_load"]), int(rep.loc["95-452 A", "shared_max"])) == (38, 38)
    assert not rep.loc["95-452 A", "over_capacity"]
    # the fixture's 95-752 A holds 36 against its own max of 35: over by 1 on its own side (issue #114; the pool, 38 / 38,
    # is only at its limit, and before #114 the report read the pool alone)
    assert (int(rep.loc["95-752 A", "over_by"]), int(rep.loc["95-752 A", "seat_load"]), int(rep.loc["95-752 A", "seat_max"])) == (1, 36, 35)


def test_the_report_reads_the_side_that_binds_like_the_gates():
    """Issue #114, the counterexample for the reports. 95-452 A holds 4 against its max of 3 while its room is under
    its pooled limit (36 / 67): the report lists it over by 1 with its own numbers and no partner (the pool is not the
    side that binds), as the version-write gate refuses it; before #114 the report read the pool alone and listed
    nothing. The mirror (2 / 3 alone, 53 / 38 pooled) still reads the pool: "53 / 38, +15 over" with its partner. The
    exports and the preflight print the same numbers (seat_load / seat_max)."""
    from scheduler.exports import section_capacity_rows
    from scheduler.metrics import section_report, summarize

    ds = _shared_room_ds(1, a_cap=3, a_enrolled=4, b_cap=64, b_enrolled=32)
    rep = section_report(ds, Schedule())
    rep = rep.set_index(rep["course"] + " " + rep["section"])
    a = rep.loc["95-452 A"]
    assert (int(a["total_load"]), int(a["group_load"]), int(a["shared_max"]), a["shared_with"]) == (4, 36, 67, "95-752 A")
    assert (bool(a["over_capacity"]), int(a["over_by"]), int(a["seat_load"]), int(a["seat_max"]), a["capacity_status"]) == (True, 1, 4, 3, "over")
    assert a["capacity_note"].startswith("Over its max by 1 (4 / 3).") and "cross-listed" not in a["capacity_note"]
    assert not rep.loc["95-752 A", "over_capacity"] and rep.loc["95-752 A", "capacity_status"] == "ok"
    assert summarize(ds, Schedule()).over_capacity_sections == 1
    rows = {f"{r['Course']} {r['Section']}": r for r in section_capacity_rows(ds, Schedule())}
    assert (rows["95-452 A"]["Enrolled"], rows["95-452 A"]["Max"], rows["95-452 A"]["Seats left"], rows["95-452 A"]["Status"]) == (4, 3, -1, "OVER MAX")
    # its room-mate's own side has 32 seats left, the pool 31: the pool is the tighter side there
    assert (rows["95-752 A"]["Max"], rows["95-752 A"]["Seats left"], rows["95-752 A"]["Status"], rows["95-752 A"]["Cross-listed with"]) == (67, 31, "OK", "95-452 A")
    # the mirror: own under, pool over
    ds = _shared_room_ds(1, a_cap=3, a_enrolled=2, b_cap=35, b_enrolled=51)
    rep = section_report(ds, Schedule())
    rep = rep.set_index(rep["course"] + " " + rep["section"])
    a, b = rep.loc["95-452 A"], rep.loc["95-752 A"]
    assert (int(a["over_by"]), int(a["seat_load"]), int(a["seat_max"]), a["capacity_status"]) == (15, 53, 38, "over")
    assert a["capacity_note"].startswith("Over the shared max by 15 (53 / 38): it is cross-listed with 95-752 A")
    assert (int(b["over_by"]), int(b["seat_load"]), int(b["seat_max"])) == (16, 51, 35)  # its own max is the tighter side
    rows = {f"{r['Course']} {r['Section']}": r for r in section_capacity_rows(ds, Schedule())}
    assert (rows["95-452 A"]["Max"], rows["95-452 A"]["Seats left"], rows["95-452 A"]["Cross-listed with"]) == (38, -15, "95-752 A")


def test_has_room_reads_the_own_max_and_the_pool_and_lets_the_pool_go_when_it_cannot_gate():
    """Issue #114, the rule itself through the engine's seat check. The own max still binds inside a roomy pool (pins
    pure pooling, which would open a 2-seat section to 16 students); a partner without a max or a suspect shared max
    (under SHARED_MAX_MIN) leaves the own max alone to decide, as before."""
    from scheduler.engine import _State, _has_room
    from scheduler.metrics import section_report

    def state(**kw):
        ds = _shared_room_ds(1, **kw)
        return ds, _State(ds, Settings(), Schedule(), load={k: s.enrolled for k, s in ds.sections.items()})

    ds, st = state()  # the issue's pair: 2 / 3 alone, 38 / 38 pooled
    assert not _has_room(st, ds.sections["95-452 A"]) and _has_room(st, ds.sections["95-452 C"])
    assert st.occ.over_by(st.load, "95-452 A") == 0 and st.occ.seats_left(st.load, "95-452 A") == 0
    ds, st = state(b_enrolled=35)  # 37 / 38 pooled, 2 / 3 alone: a seat (one left, a tie read as the own max)
    assert _has_room(st, ds.sections["95-452 A"]) and st.occ.binding(st.load, "95-452 A") == (2, 3, [])
    ds, st = state(a_cap=2, a_enrolled=2, b_cap=30, b_enrolled=14)  # 2 / 2 alone, 16 / 32 pooled
    assert not _has_room(st, ds.sections["95-452 A"]) and st.occ.binding(st.load, "95-452 A") == (2, 2, [])
    ds, st = state(a_enrolled=2, b_cap=0, b_enrolled=90)  # no shared max: the own max alone, 2 / 3 has a seat
    assert _has_room(st, ds.sections["95-452 A"]) and st.occ.limit == {"95-452 A": 0, "95-752 A": 0}
    ds, st = state(a_cap=2, a_enrolled=1, b_cap=2, b_enrolled=9)  # shared max 4: "check the data", own max alone
    assert _has_room(st, ds.sections["95-452 A"]) and st.occ.limit == {"95-452 A": 0, "95-752 A": 0}
    rep = section_report(ds, Schedule())
    assert bool(rep.set_index(rep["course"] + " " + rep["section"]).loc["95-452 A", "check_data"])


def test_capacity_relief_lifts_students_out_of_a_shared_room_over_its_shared_max():
    """Issue #114. Two students sit in 95-452 A (2 / 3 alone) while the pair is 40 / 38 with 95-752 A, and C is free.
    Pinned counterexample: on HEAD _relieve_capacity skipped A because its own load was within its own max, so the
    pair stayed 2 over. Now both are lifted into C (a seat-respecting placement) and the pair reads 38 / 38."""
    from scheduler.engine import _State, _relieve_capacity

    ds = _shared_room_ds(2, a_enrolled=0, b_enrolled=38)
    st = _State(ds, Settings(), Schedule(), load={k: s.enrolled for k, s in ds.sections.items()})
    for aid in ("s00", "s01"):
        st.add(aid, ds.sections["95-452 A"])
    assert st.occ.over_by(st.load, "95-452 A") == 2
    assert _relieve_capacity(st, {"s00", "s01"}) == 2
    assert st.schedule.assignments == {("s00", "95-452"): "95-452 C", ("s01", "95-452"): "95-452 C"}
    assert st.occ.over_by(st.load, "95-452 A") == 0


def _repair_state(st) -> tuple:
    """Everything a repair changes: placed, schedule.assignments, the loads and the alternatives map."""
    return ({a: {c: x.key for c, x in m.items()} for a, m in st.placed.items() if m}, dict(st.schedule.assignments),
            dict(st.load), {k: list(v) for k, v in st.alternatives.items()})


def _assert_covered_without_new_second_courses(body, out):
    """Check membership against the input requirements and locks, regardless of the placement order."""
    from scheduler.validator import second_alternative_pairs
    from scheduler.webapi import dataset_from_json, schedule_from_json

    ds = dataset_from_json(body["dataset"])
    sch, _ = schedule_from_json(out["assignments"], out["unplaced"], ds)
    original_locks = {(aid, course) for aid, course, _key, locked in body["assignments"] if locked}
    for aid, courses, _keys in second_alternative_pairs(ds, sch):
        assert all((aid, course) in original_locks for course in courses), (aid, courses)
    accounted = set(sch.assignments) | {(u.andrew_id, u.course) for u in sch.unplaced}
    for aid in ds.students:
        definite, cells = ds.requirements(aid)
        assert all((aid, c) in accounted for c in definite), (aid, definite)
        assert all(any((aid, c) in accounted for c in cell.courses) for cell in cells), (aid, cells)


def _watch_repairs(monkeypatch) -> dict:
    """Round 6 (review, 2026-11-22): every repair that fails (engine._try_repair answers False) must leave the state as
    it found it, checked on each one. Counts the failed repairs, and the adds inside them that replaced a seat the
    student held (State.add keeps one section a course), so a test can see the case it is about was met."""
    from scheduler import engine

    seen = {"failed": 0, "replaced in a failed repair": 0}
    inside: list[int] = []
    real_try, real_add = engine._try_repair, engine._State.add

    def add(self, aid, sec):
        if inside and sec.course in self.placed.get(aid, {}):
            inside[-1] += 1
        return real_add(self, aid, sec)

    def try_repair(st, aid, course):
        before = _repair_state(st)
        inside.append(0)
        try:
            ok = real_try(st, aid, course)
        finally:
            replaced = inside.pop()
        if not ok:
            seen["failed"] += 1
            seen["replaced in a failed repair"] += replaced
            assert _repair_state(st) == before, (aid, course)
        return ok

    monkeypatch.setattr(engine._State, "add", add)
    monkeypatch.setattr(engine, "_try_repair", try_repair)
    return seen


def test_a_repair_that_put_a_pick_on_a_course_the_student_holds_rolls_back_exactly(monkeypatch):
    """Round 6 (review, 2026-11-22). A build failed with a KeyError in the repair's rollback (engine._undo), on main too,
    on seed 284 of tests/reconcile_cases.py (kept here as a fixture; synthetic ids). Its s0 has two cells spread over
    seats that share 90-701 (90-702 or 90-701, for an exemption answered "Just the named course"; 90-704 or 90-701,
    "Either: fill by seats"), and 90-701's two sections have one seat each. To place 90-701 the repair lifted the
    90-704 pick in its way and put s0 in 90-701 A. The pick's way out was its other course, 90-701, in B, which
    clashed with one more course, so the second level tried it: its probe put s0 in 90-701 B, which took the place of
    the A just added (State.add keeps one section a course), found no other section that course could move to, and
    took 90-701 out again. The rollback then took 90-701 out once more. Round 5 stopped any switch onto a course the student holds; on
    20,000 random terms 14 then built differently from 58cdb5d, one more request was left unplaced in 9 of them, and in
    one a student got two courses of one cell. Round 6 takes that out (a repair that works is 58cdb5d's again) and
    makes the rollback exact: a seat an add replaced, and one a probe replaced and took out, come back as they were.
    Every repair of this build that fails leaves the state as it found it. The explicit repair probes below exercise
    replacement of a held seat even when this full build takes a different route under the newer cell rules."""
    import json
    from pathlib import Path

    from scheduler.webapi import dispatch

    body = json.loads((Path(__file__).parent / "fixtures" / "repair_held_course_term.json").read_text())
    seen = _watch_repairs(monkeypatch)
    out = dispatch(body)
    assert seen["failed"] > 0, seen
    _assert_covered_without_new_second_courses(body, out)


@pytest.mark.parametrize("case", ["the same section", "the other section", "a second-level probe", "a chain of switches"])
def test_a_failed_repair_puts_back_the_seat_a_switch_replaced(case, monkeypatch):
    """Round 6 (review, 2026-11-22): one student, 90-702 an "either" pick whose other course is 90-701, and a repair that
    places 90-701 and fails after the pick's way out landed on 90-701 itself. The state before the repair (placed,
    schedule.assignments, the loads, the alternatives) is snapshotted and compared after it: all of it as it was. At
    58cdb5d each case failed with a KeyError in the rollback. "the same section": the way out is the 90-701 A the
    repair just placed, so that seat was counted twice. "the other section": 90-701 A is full once placed, so the way
    out is B, which takes A's place. "a second-level probe": B clashes with one more course (90-705), so the second
    level puts the student in B (in A's place) and takes 90-701 out again when 90-705 has nowhere to go. "a chain of
    switches": here the pick's other course is 90-703, a course the repair lifted; the pick switches onto it (B), then
    the lifted 90-703 switches onto the pick's course (90-702 B, as B is full), and 90-704 has no way out. The
    alternatives were put back first switch first, so the second switch's key was gone: KeyError ('s1', '90-703')."""
    from scheduler import engine
    from scheduler.engine import _State
    from scheduler.models import Program, Student

    M, T, W, F = ("M", 480, 560), ("T", 480, 560), ("W", 480, 560), ("F", 480, 560)
    sections, held = {
        "the same section": ([sec("90-701", "A", *M, capacity=5), sec("90-702", "A", *M, capacity=5),
                              sec("90-703", "A", *M, capacity=5)], ["90-702 A", "90-703 A"]),
        "the other section": ([sec("90-701", "A", "MT", 480, 560, capacity=1), sec("90-701", "B", *T, capacity=5),
                               sec("90-702", "A", *M, capacity=5), sec("90-703", "A", *M, capacity=5),
                               sec("90-704", "A", *T, capacity=5)], ["90-702 A", "90-703 A", "90-704 A"]),
        "a second-level probe": ([sec("90-701", "A", *M, capacity=1), sec("90-701", "B", *W, capacity=5),
                                  sec("90-702", "A", *M, capacity=5), sec("90-705", "A", *W, capacity=5)],
                                 ["90-702 A", "90-705 A"]),
        "a chain of switches": ([sec("90-701", "A", *M, capacity=5), sec("90-702", "A", *M, capacity=5),
                                 sec("90-702", "B", *F, capacity=5), sec("90-703", "A", *M, capacity=5),
                                 sec("90-703", "B", *T, capacity=1), sec("90-704", "A", *M, capacity=5),
                                 sec("90-705", "A", *F, capacity=5)], ["90-702 A", "90-703 A", "90-704 A", "90-705 A"]),
    }[case]
    ds = Dataset(sections={x.key: x for x in sections}, students={"s1": Student("s1", "P")},
                 programs={"P": Program("P", sorted({x.course for x in sections}))}, exemptions={})
    st = _State(ds, Settings(), Schedule(), load={k: x.enrolled for k, x in ds.sections.items()})
    for key in held:
        st.add("s1", ds.sections[key])
    st.alternatives[("s1", "90-702")] = ["90-703" if case == "a chain of switches" else "90-701"]
    st.deep_repair = case == "a second-level probe"
    adds = []
    real_add = engine._State.add

    def add(self, aid, x):
        adds.append((self.placed[aid][x.course].key if x.course in self.placed.get(aid, {}) else None, x.key))
        return real_add(self, aid, x)

    before = _repair_state(st)
    monkeypatch.setattr(engine._State, "add", add)
    assert engine._try_repair(st, "s1", "90-701") is False
    assert _repair_state(st) == before
    # what the repair did before it failed: the add that replaced a held seat (None: the seat was new)
    assert adds[:3] == {"the same section": [(None, "90-701 A"), ("90-701 A", "90-701 A"), (None, "90-703 A")],
                        "the other section": [(None, "90-701 A"), ("90-701 A", "90-701 B"), (None, "90-704 A")],
                        "a second-level probe": [(None, "90-701 A"), ("90-701 A", "90-701 B"), (None, "90-705 A")],
                        "a chain of switches": [(None, "90-701 A"), (None, "90-703 B"), (None, "90-702 B")]}[case]


def test_every_term_whose_repair_rollback_failed_at_58cdb5d_builds(monkeypatch):
    """Round 6 (review, 2026-11-22): the eight other random terms whose build failed with that KeyError at 58cdb5d (seven
    of 20,000 terms of one of the round 5 review's generators, one of 10,000 of another; synthetic ids), each in
    tests/fixtures/repair_held_course_terms.json. Each builds with its requirements accounted for and retains the
    original state after each failed repair, including any seat a switch or probe replaced."""
    import json
    from pathlib import Path

    from scheduler.webapi import dispatch

    terms = json.loads((Path(__file__).parent / "fixtures" / "repair_held_course_terms.json").read_text())["terms"]
    assert len(terms) == 8
    failures = 0
    for term in terms:
        seen = _watch_repairs(monkeypatch)
        out = dispatch(term["body"])
        failures += seen["failed"]
        _assert_covered_without_new_second_courses(term["body"], out)
        monkeypatch.undo()
    assert failures > 0


def _watch_loads(monkeypatch) -> dict:
    """Round 7 (review, 2026-11-22): after every State.add, remove and restore, each section it touched has the load of
    the seats really taken in it (prior enrollment plus the students whose section it is), and at the end of the build
    every section of every state does. Counts the adds that replaced a seat the student held."""
    from scheduler import engine

    seen = {"checked": 0, "replaced": 0, "states": []}
    real = {n: getattr(engine._State, n) for n in ("add", "remove", "restore", "__post_init__")}

    def taken(st, key) -> int:
        course = st.ds.sections[key].course
        return st.ds.sections[key].enrolled + sum(1 for m in st.placed.values() if m.get(course) and m[course].key == key)

    def check(st, keys):
        for k in keys:
            if k is not None:
                seen["checked"] += 1
                assert st.load[k] == taken(st, k), (k, st.load[k], taken(st, k))

    def add(self, aid, x):
        before = real["add"](self, aid, x)
        seen["replaced"] += before is not None
        check(self, [x.key, before.key if before else None])
        return before

    def remove(self, aid, course):
        x = real["remove"](self, aid, course)
        check(self, [x.key])
        return x

    def restore(self, aid, x):
        held = self.placed.get(aid, {}).get(x.course)
        real["restore"](self, aid, x)
        check(self, [x.key, held.key if held else None])

    def post(self):
        real["__post_init__"](self)
        seen["states"].append(self)

    for name, f in (("add", add), ("remove", remove), ("restore", restore), ("__post_init__", post)):
        monkeypatch.setattr(engine._State, name, f)
    seen["end"] = lambda: [check(st, list(st.ds.sections)) for st in seen["states"]]
    return seen


def test_a_repair_that_lands_a_pick_on_a_course_the_student_holds_gives_the_replaced_seat_back():
    """Round 7 (review, 2026-11-22). s1 holds 90-702 A, an "either" pick whose other course is 90-701, and 90-703 A. A
    repair places 90-701 A, which both meet at once, so it lifts them; the pick's way out is 90-701 itself, in the
    90-701 A just placed (State.add keeps one section a course: one course meets both), and 90-703 moves to B. The
    repair works. The replaced section kept its load before (round 6 kept it on purpose, so the rollback could be
    exact): 90-701 A read 2 / 2 with s1 alone in it, and said no to the next student. Now the add gives the seat back
    and the rollback takes it again, so a load is always the seats really taken."""
    from scheduler import engine
    from scheduler.engine import _State
    from scheduler.models import Program, Student

    secs = [sec("90-701", "A", "M", 480, 560, capacity=2), sec("90-702", "A", "M", 480, 560, capacity=5),
            sec("90-703", "A", "M", 480, 560, capacity=5), sec("90-703", "B", "T", 480, 560, capacity=5)]
    ds = Dataset(sections={x.key: x for x in secs}, students={"s1": Student("s1", "P"), "s2": Student("s2", "P")},
                 programs={"P": Program("P", ["90-701", "90-702", "90-703"])}, exemptions={})
    st = _State(ds, Settings(), Schedule(), load={k: x.enrolled for k, x in ds.sections.items()})
    st.add("s1", ds.sections["90-702 A"])
    st.add("s1", ds.sections["90-703 A"])
    st.alternatives[("s1", "90-702")] = ["90-701"]
    assert engine._try_repair(st, "s1", "90-701") is True
    assert {c: x.key for c, x in st.placed["s1"].items()} == {"90-701": "90-701 A", "90-703": "90-703 B"}
    assert {k: n for k, n in st.load.items() if n} == {"90-701 A": 1, "90-703 B": 1}
    assert st.alternatives == {("s1", "90-701"): ["90-702"]}
    # the seat is there for the next student: 90-701 A has 1 of its 2 seats taken
    assert engine._best_section(st, "s2", st.options("90-701")).key == "90-701 A"


def test_every_ghost_seat_term_builds_with_every_load_the_seats_really_taken(monkeypatch):
    """Round 7 (review, 2026-11-22): the random terms (synthetic ids) of tests/fixtures/ghost_seat_terms.json, each of
    whose build at 039248a ended with a seat counted for nobody (the review's seed 293: 90-707 C, max 2, 1 prior
    enrollment and nobody placed, six rows said "C full (2 / 2)"). Each builds with every load the seats really taken,
    after every add, remove and restore and at the end. Each requirement is accounted for, and every reported full
    section has the stated occupancy."""
    import json
    import re
    from pathlib import Path

    from scheduler.webapi import dataset_from_json, dispatch

    terms = json.loads((Path(__file__).parent / "fixtures" / "ghost_seat_terms.json").read_text())["terms"]
    assert len(terms) == 5
    for term in terms:
        seen = _watch_loads(monkeypatch)
        out = dispatch(term["body"])
        seen["end"]()
        _assert_covered_without_new_second_courses(term["body"], out)
        ds = dataset_from_json(term["body"]["dataset"])
        assert seen["checked"] > len(ds.sections), term["source"]
        taken = {k: x.enrolled for k, x in ds.sections.items()}
        for row in out["assignments"]:
            taken[row[2]] += 1
        for _aid, course, reason in out["unplaced"]:
            for letter, used in re.findall(r"(?:^|[ ;—])([A-Z0-9]+) full \((\d+) / \d+\)", reason):
                if f"{course} {letter}" in taken:
                    assert int(used) <= taken[f"{course} {letter}"], (term["source"], course, letter, reason)
        monkeypatch.undo()
