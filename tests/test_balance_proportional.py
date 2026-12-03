"""Round 8, the owner's rule: sections of one course fill in proportion to their seats ("if one class has 2x the
seats we go with that ratio"); a section without a max makes the course fall back to equal counts. The report's
spread measures the same thing: the largest distance from that proportional target."""
import pandas as pd

from scheduler.engine import Settings, proportional_targets, run
from scheduler.metrics import section_report, summarize
from scheduler.models import Dataset, Program, Schedule, Student
from tests.conftest import sec


def _ds(caps=(20, 40), n=30):
    """One course, two sections at different times (no conflicts possible), `n` students who all need it."""
    a = sec("95-703", "A", "MW", 9 * 60 + 30, 10 * 60 + 50, capacity=caps[0])
    b = sec("95-703", "B", "TR", 9 * 60 + 30, 10 * 60 + 50, capacity=caps[1])
    students = {f"stu{i:03d}": Student(f"stu{i:03d}", "AIM") for i in range(n)}
    return Dataset({a.key: a, b.key: b}, students, {"AIM": Program("AIM", ["95-703"], 12, 0)}, {})


def test_two_sections_fill_in_proportion_to_their_seats():
    ds = _ds((20, 40), 30)
    sch = run(ds)
    counts = sch.section_counts()
    assert not sch.unplaced
    assert abs(counts["95-703 A"] - 10) <= 1 and abs(counts["95-703 B"] - 20) <= 1
    rep = section_report(ds, sch).set_index("section")
    assert float(rep.loc["A", "target"]) == 10.0 and float(rep.loc["B", "target"]) == 20.0
    # both sections are about half full: the fill ratio, not the head count, is what is level
    assert abs(float(rep.loc["A", "fill_ratio"]) - 0.5) <= 0.06 and abs(float(rep.loc["B", "fill_ratio"]) - 0.5) <= 0.03
    assert not rep["over_capacity"].any()


def test_a_section_without_a_max_falls_back_to_equal_counts():
    ds = _ds((0, 40), 30)
    sch = run(ds)
    counts = sch.section_counts()
    assert counts["95-703 A"] == 15 and counts["95-703 B"] == 15
    rep = section_report(ds, sch).set_index("section")
    assert float(rep.loc["A", "target"]) == 15.0 and pd.isna(rep.loc["A", "fill_ratio"])  # no max: no fill ratio
    assert float(rep.loc["B", "fill_ratio"]) == 0.38
    assert proportional_targets(list(ds.sections.values()), {"95-703 A": 15, "95-703 B": 15}) == {"95-703 A": 15.0, "95-703 B": 15.0}


def test_spread_is_the_largest_distance_from_the_proportional_target():
    ds = _ds((20, 40), 30)
    sch = Schedule()  # by hand, 15 / 15: the small section is 5 over its share and the large one 5 under
    for i, aid in enumerate(sorted(ds.students)):
        sch.assignments[(aid, "95-703")] = "95-703 A" if i < 15 else "95-703 B"
    rep = section_report(ds, sch)
    # re-pinned 2026-11-10 (PR 3): the spread is the course's gap from target, +5 less -5 (it was the largest |dev|, 5)
    assert set(rep["course_spread"]) == {10.0}
    assert summarize(ds, sch).max_section_spread == 10.0 and summarize(ds, sch).spread_measure == 3
    assert proportional_targets(list(ds.sections.values()), {"95-703 A": 15, "95-703 B": 15}) == {"95-703 A": 10.0, "95-703 B": 20.0}
    # the engine's own result sits within a seat of the target
    assert summarize(ds, run(ds)).max_section_spread <= 1


def test_locks_are_kept_and_the_max_is_never_crossed():
    ds = _ds((20, 40), 30)
    base = Schedule()
    office = sorted(ds.students)[:14]  # the office put 14 in the small section (target 10): kept, never moved out
    for aid in office:
        base.assignments[(aid, "95-703")] = "95-703 A"
        base.locked.add((aid, "95-703"))
    sch = run(ds, base=base)
    assert all(sch.assignments[(aid, "95-703")] == "95-703 A" and (aid, "95-703") in sch.locked for aid in office)
    counts = sch.section_counts()
    assert counts["95-703 A"] == 14 and counts["95-703 B"] == 16 and not sch.unplaced
    # seats are the hard limit: 5 + 40 seats for 45 students fill both exactly, nobody over
    full = _ds((5, 40), 45)
    rep = section_report(full, run(full)).set_index("section")
    assert int(rep.loc["A", "total_load"]) == 5 and int(rep.loc["B", "total_load"]) == 40
    assert not rep["over_capacity"].any()


def test_rebalance_moves_toward_the_proportional_target_not_equal_counts():
    """A base that split a 20 / 40 course evenly is corrected to 10 / 20 when nothing is locked."""
    ds = _ds((20, 40), 30)
    base = Schedule()
    for i, aid in enumerate(sorted(ds.students)):
        base.assignments[(aid, "95-703")] = "95-703 A" if i < 15 else "95-703 B"
    sch = run(ds, base=base)  # nothing locked: every row is re-placed
    counts = sch.section_counts()
    assert abs(counts["95-703 A"] - 10) <= 1 and abs(counts["95-703 B"] - 20) <= 1
    assert run(ds).assignments == run(ds).assignments  # still deterministic


def test_a_course_out_of_seats_sends_the_extra_students_to_needs_attention_by_default():
    """2026-11-05 (the owner's rule): 70 students for 20 + 40 seats fill both sections exactly; the ten extra are
    listed with every section's numbers, never seated past the max, and the sections stay level with each other."""
    ds = _ds((20, 40), 70)
    sch = run(ds)
    counts = sch.section_counts()
    assert (counts["95-703 A"], counts["95-703 B"]) == (20, 40) and len(sch.unplaced) == 10
    assert all(u.reason == "no seat: every section of 95-703 is full — A full (20 / 20); B full (40 / 40)" for u in sch.unplaced)
    rep = section_report(ds, sch).set_index("section")
    assert not rep["over_capacity"].any() and summarize(ds, sch).max_section_spread == 0


def test_an_overflow_is_never_seated_past_the_limit_even_with_the_old_flag():
    """Re-pinned 2026-11-10 (PR 2): with the old allow_over_capacity switch, 70 students for 20 + 40 seats were all
    placed, past both maxes, in seat ratio. The switch is gone and an old caller's flag is ignored: the 60 seats are
    filled (no room is known, so the max is the limit), the ten extra students are listed, and nothing is over."""
    ds = _ds((20, 40), 70)
    sch = run(ds, Settings.from_dict({"allow_over_capacity": True}))
    counts = sch.section_counts()
    assert (counts["95-703 A"], counts["95-703 B"], len(sch.unplaced)) == (20, 40, 10)
    assert not section_report(ds, sch)["over_capacity"].any()
    assert sch.assignments == run(ds).assignments


def test_an_overflow_left_by_locks_moves_toward_the_ratio_but_locks_stay():
    """The office locked 26 students into the 20-seat section; 44 more need the course and the 40-seat section fills.
    The locked rows never move. Re-pinned 2026-11-10: the old switch seated the four left over past a max; its flag is
    now ignored, so the run is the default one."""
    ds = _ds((20, 40), 70)
    base = Schedule()
    office = sorted(ds.students)[:26]
    for aid in office:
        base.assignments[(aid, "95-703")] = "95-703 A"
        base.locked.add((aid, "95-703"))
    flagged = run(ds, Settings.from_dict({"allow_over_capacity": True}), base=base)
    assert all(flagged.assignments[(aid, "95-703")] == "95-703 A" for aid in office)
    # the locked overflow stays where the office put it and B fills to its max: 4 students are listed
    sch = run(ds, base=base)
    counts = sch.section_counts()
    assert (counts["95-703 A"], counts["95-703 B"], len(sch.unplaced)) == (26, 40, 4)
    assert flagged.assignments == sch.assignments and flagged.unplaced == sch.unplaced


# ---------- the rebalance pass itself (round 8 code review: no test made it move anyone) ----------
from scheduler.engine import _rebalance, _State  # noqa: E402
from tests.conftest import sec as _sec  # noqa: E402


def _placed(ds, where, **settings):
    """An engine state with every student already in a section (nothing locked), as the placement pass leaves it."""
    # from_dict, as the op reads settings: the retired allow_over_capacity a test passes is dropped
    st = _State(ds, Settings.from_dict(settings), Schedule(), load={k: s.enrolled for k, s in ds.sections.items()})
    for aid, key in where.items():
        st.add(aid, ds.sections[key])
    return st


def test_the_rebalance_itself_moves_a_15_15_split_toward_the_seats_proportional_10_20():
    # the targets are 10 / 20; the pass stops once the course's gap from them is within BALANCE_BAND. Re-pinned
    # 2026-11-10 (PR 3): the band is the gap (largest deviation less the smallest), not each section's own distance,
    # so 15 / 15 ends at 11 / 19 (+1 / -1, gap 2) after four moves; 12 / 18 (+2 / -2) was a gap of 4
    from scheduler.balance import course_gap
    from scheduler.engine import BALANCE_BAND

    ds = _ds((20, 40), 30)
    ids = sorted(ds.students)
    st = _placed(ds, {aid: "95-703 A" if i < 15 else "95-703 B" for i, aid in enumerate(ids)})
    assert _rebalance(st, set(ids)) == 4
    assert (st.load["95-703 A"], st.load["95-703 B"]) == (11, 19)
    assert course_gap(st.load, {"95-703 A": 10, "95-703 B": 20}, ["95-703 A", "95-703 B"]) <= BALANCE_BAND


def test_the_rebalance_never_shares_an_overflow_into_a_full_section():
    """2026-11-05: the max is a ceiling here (no room is known), so an overflow (locked rows, prior enrollment) is
    never shared into a full section: B stays at its 40 and A keeps its 30. Re-pinned 2026-11-10: with the old switch
    the overflow was shared in seat ratio past B's max; its flag is now ignored."""
    ds = _ds((20, 40), 70)
    ids = sorted(ds.students)
    where = {aid: "95-703 A" if i < 30 else "95-703 B" for i, aid in enumerate(ids)}  # A 30 / 20, B 40 / 40
    for settings in ({}, {"allow_over_capacity": True}):
        st = _placed(ds, where, **settings)
        assert _rebalance(st, set(ids)) == 0 and (st.load["95-703 A"], st.load["95-703 B"]) == (30, 40)


def test_with_a_section_without_a_max_a_full_section_never_receives_and_the_old_rule_feeds_the_open_one():
    """A (max 40) holds 47, B (max 10) is full at 10, C has no max and holds 33. The equal share is 30, so B is far
    below it, but the course has room in C: nobody may go past B's max (round 8 code review: the rebalance moved A's
    students into B, 22 of 10). Re-pinned 2026-11-10 (PR 3): C (no max) weighs the course's average max, 25, so the
    targets are 40 / 10 / 40 (B capped at its max) and A gives C students until the gap is within the band (41 / 39;
    the build's capacity relief, not this pass, then takes A back under its max)."""
    a = _sec("95-703", "A", "MW", 570, 650, capacity=40)
    b = _sec("95-703", "B", "TR", 570, 650, capacity=10)
    c = _sec("95-703", "C", "F", 570, 650, capacity=0)
    students = {f"stu{i:03d}": Student(f"stu{i:03d}", "AIM") for i in range(90)}
    ds = Dataset({s.key: s for s in (a, b, c)}, students, {"AIM": Program("AIM", ["95-703"], 12, 0)}, {})
    ids = sorted(students)
    where = {aid: ("95-703 A" if i < 47 else "95-703 B" if i < 57 else "95-703 C") for i, aid in enumerate(ids)}
    st = _placed(ds, where)
    _rebalance(st, set(ids))
    assert st.load["95-703 B"] == 10, "never pushed past its max while C has room"
    assert (st.load["95-703 A"], st.load["95-703 C"]) == (41, 39)


def test_the_advisor_workbook_section_loads_sheet_uses_the_same_status_words():
    import io

    from openpyxl import load_workbook

    from scheduler.exports import program_workbook
    ds = _ds((20, 40), 70)
    # re-pinned 2026-11-10: the over-max schedule was the old switch's build; now the ten left over are written in by
    # hand (as the office's own rows could leave them), so the sheet still shows OVER MAX
    sch = run(ds)
    for u in sch.unplaced:
        sch.assignments[(u.andrew_id, u.course)] = "95-703 A"
    sch.unplaced = []
    wb = load_workbook(io.BytesIO(program_workbook(ds, sch, "AIM")))
    ws = wb["Section loads"]
    head = [c.value for c in ws[1]]
    assert "status" in head and "cross_listed_with" in head and "capacity_status" not in head
    words = {r[head.index("status")] for r in ws.iter_rows(min_row=2, values_only=True)}
    assert words <= {"OVER MAX", "At max", "Near max", "OK", "Max unknown"} and "OVER MAX" in words
