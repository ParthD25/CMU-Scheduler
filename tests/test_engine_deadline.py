"""Round 10 (L1): the engine's own time limit. A fake clock stops a build at a chosen check: in placement, in the
second pass, or in an improvement stage. Each stop answers a valid schedule (no time conflict, every request either
placed or listed), names its stage in `stopped_early`, and says so in plain words with no seconds.

PR 3 (2026-11-10): balancing has time of its own at the end (engine.BALANCE_RESERVE_S): every other stage stops that
long before the deadline, and the balancing passes (stage "balance") run to the deadline itself. The fake-clock builds
below set no reserve (balance_reserve=0) so a reading's index is the moment the stage stops, as before."""
import itertools
import json
import re
from pathlib import Path

import pytest

from scheduler import limits, webapi
from scheduler.engine import STOPPED_REASON, STOPPED_WARNING, Settings, _State, run
from scheduler.metrics import hard_conflicts
from scheduler.models import Meeting, Schedule
from scheduler.overrides import validate_schedule

ROOT = Path(__file__).resolve().parents[1]


def _checks(ds, monkeypatch, **kw) -> list[str]:
    """The stage of every clock check a whole build makes, in order (the deadline never comes)."""
    stages: list[str] = []
    real = _State.out_of_time

    def spy(self, stage):
        stages.append(stage)
        return real(self, stage)

    with monkeypatch.context() as m:
        m.setattr(_State, "out_of_time", spy)
        assert run(ds, deadline=float("inf"), **kw).stopped_early is None
    return stages


def _stopping_at(ds, n: int, **kw):
    """The same build with a fake clock: its n-th reading (from 0) is the first one at the deadline (no time set aside
    for balancing, so the reading is the stop)."""
    reads = itertools.count()
    return run(ds, deadline=n, clock=lambda: next(reads), balance_reserve=0, **kw)


def _valid(ds, sch) -> None:
    """No time conflict, and every requirement of every student placed or listed as unplaced exactly once."""
    assert not hard_conflicts(ds, sch)
    problems = [p for p in validate_schedule(ds, sch) if "over capacity" not in p]
    assert problems == []
    pairs = [(u.andrew_id, u.course) for u in sch.unplaced]
    assert len(pairs) == len(set(pairs)), "a request listed twice"
    assert not set(pairs) & set(sch.assignments), "a request both placed and listed"


def test_no_deadline_and_a_far_one_build_the_same_schedule(sample_ds):
    plain = run(sample_ds)
    far = run(sample_ds, deadline=float("inf"))
    assert plain.stopped_early is None and far.stopped_early is None
    assert plain.assignments == far.assignments and plain.unplaced == far.unplaced


def test_out_of_time_before_placing_lists_every_request(sample_ds):
    sch = run(sample_ds, deadline=0, clock=lambda: 1.0)
    assert sch.stopped_early == "place"
    assert not sch.assignments
    assert sch.unplaced and {u.reason for u in sch.unplaced} == {STOPPED_REASON}
    _valid(sample_ds, sch)


def test_stopped_mid_placement_keeps_what_it_placed_and_lists_the_rest(sample_ds, monkeypatch):
    stages = _checks(sample_ds, monkeypatch)
    places = [i for i, s in enumerate(stages) if s == "place"]
    sch = _stopping_at(sample_ds, places[len(places) // 2])
    assert sch.stopped_early == "place"
    stopped = [u for u in sch.unplaced if u.reason == STOPPED_REASON]
    assert sch.assignments and stopped, "some placed, some left by the time limit"
    _valid(sample_ds, sch)
    # the rows the limit left keep its words: the final reasons ("none of the 3 sections fit …") are not written over
    assert all(u.reason == STOPPED_REASON for u in stopped)


def test_stopped_in_the_second_pass_lists_the_requests_still_waiting(tiny_ds, monkeypatch):
    tiny_ds.sections["95-891 B"].meetings = [Meeting("MW", 600, 640)]  # every student waits for a second chance
    stages = _checks(tiny_ds, monkeypatch)
    sch = _stopping_at(tiny_ds, stages.index("second_pass"))
    assert sch.stopped_early == "second_pass"
    assert {(u.course, u.reason) for u in sch.unplaced} == {("95-891", STOPPED_REASON)}
    assert len(sch.unplaced) == len(tiny_ds.students)
    _valid(tiny_ds, sch)


def test_stopped_while_improving_answers_the_complete_schedule(sample_ds, monkeypatch):
    stages = _checks(sample_ds, monkeypatch)
    assert {"place", "improve"} <= set(stages)
    whole = run(sample_ds)
    sch = _stopping_at(sample_ds, stages.index("improve"))
    assert sch.stopped_early == "improve"
    assert not [u for u in sch.unplaced if u.reason == STOPPED_REASON]
    assert len(sch.assignments) == len(whole.assignments), "everyone is placed; only less balanced"
    _valid(sample_ds, sch)


@pytest.mark.parametrize("name", ["_rebalance", "_relieve_capacity", "_shorten_days", "_retry_unplaced"])
def test_each_improvement_stage_checks_the_clock_and_keeps_what_it_did(sample_ds, tiny_ds, monkeypatch, name):
    """The time runs out as one improvement stage starts: that stage sees it at its own check and returns, and the
    schedule so far is the answer. The relief pass needs a section over its max (the tiny term's single 15-112 with 5
    seats, six of its students locked there: re-pinned 2026-11-10, it was the old "Allow seats over the max" switch's
    overflow, which no build makes now), the leftovers' retry needs leftovers (the tiny term where nobody fits 95-891)."""
    from scheduler import engine

    base = None
    if name == "_relieve_capacity":
        for s in tiny_ds.sections.values():
            s.capacity = 5
        base = Schedule()
        for aid in sorted(tiny_ds.students)[:6]:  # the office's own rows, one past the max
            base.assignments[(aid, "15-112")] = "15-112 A"
            base.locked.add((aid, "15-112"))
    if name == "_retry_unplaced":
        tiny_ds.sections["95-891 B"].meetings = [Meeting("MW", 600, 640)]
    ds = tiny_ds if name in ("_relieve_capacity", "_retry_unplaced") else sample_ds
    real = getattr(engine, name)
    seen = []

    def stop_inside(st, students, **kw):
        st.deadline = -1.0  # from this stage's first check on, the clock is past it
        out = real(st, students, **kw)
        seen.append(st.stopped)
        return out

    monkeypatch.setattr(engine, name, stop_inside)
    sch = run(ds, Settings(), base=base, deadline=float("inf"))
    # every stage's first call is in the middle of the build, so the stop is "improve" (PR #140 review: the first
    # rebalance stops at the reserve like the others; only the last pass reads the time set aside, under "balance")
    stage = "improve"
    assert seen[0] == stage, "the stage itself found the time up"
    assert sch.stopped_early == stage
    _valid(ds, sch)


def test_a_build_out_of_time_while_improving_still_balances_in_the_time_set_aside(tiny_ds):
    """PR 3 (the brief's item 5): every stage but balancing stops BALANCE_RESERVE_S before the deadline; balancing reads
    the deadline itself. The clock here sits inside the reserve from the start: placement stops at once (stage "place")
    and the balancing passes still run, whatever stopped first."""
    from scheduler import engine

    st = _State(tiny_ds, Settings(), Schedule(), load={k: 0 for k in tiny_ds.sections}, deadline=10.0,
                clock=lambda: 8.0, reserve_s=engine.BALANCE_RESERVE_S)
    assert engine.BALANCE_RESERVE_S == 3.0
    assert st.out_of_time("improve") and st.stopped == "improve"
    assert not st.out_of_time("balance"), "balancing has the last seconds to itself"
    assert st.stopped == "improve", "the stop names the step that was cut first"
    st.clock = lambda: 10.0
    assert st.out_of_time("balance") and st.stopped == "improve"
    fresh = _State(tiny_ds, Settings(), Schedule(), load={k: 0 for k in tiny_ds.sections}, deadline=10.0,
                   clock=lambda: 10.0, reserve_s=3.0)
    assert fresh.out_of_time("balance") and fresh.stopped == "balance", "a stop in balancing alone is named 'balance'"


def test_the_rebalance_in_the_middle_of_the_build_stops_at_the_reserve_and_leaves_it_to_the_last_pass(tiny_ds):
    """PR #140 review (Bugbot): the first balancing pass runs before capacity relief, long-day shortening and the
    retry, so it stops at the reserve like them ("improve"); only the last pass reads the deadline itself."""
    from scheduler import engine

    asked: list[str] = []
    st = _State(tiny_ds, Settings(), Schedule(), load={k: 0 for k in tiny_ds.sections}, deadline=10.0,
                clock=lambda: 8.0, reserve_s=engine.BALANCE_RESERVE_S)
    real = st.out_of_time
    st.out_of_time = lambda stage: (asked.append(stage), real(stage))[1]
    engine._rebalance(st, set(tiny_ds.students), stage="improve")
    assert "improve" in asked and "balance" not in asked
    assert st.stopped == "improve", "inside the reserve the middle pass stops"
    asked.clear()
    engine._rebalance(st, set(tiny_ds.students))
    assert asked and set(asked) == {"balance"}, "the last pass reads the time set aside"


def test_the_budget_leaves_fifteen_seconds_of_the_platform_limit():
    cfg = json.loads((ROOT / "vercel.json").read_text())
    assert limits.ENGINE_BUDGET_S + 15 <= cfg["functions"]["api/engine.py"]["maxDuration"] == 60


def test_the_stop_says_so_without_seconds():
    assert STOPPED_WARNING == ("The build stopped at the time limit; this is the best schedule so far. "
                               "Build again with fewer programs to finish.")
    for words in (STOPPED_WARNING, STOPPED_REASON):
        assert not re.search(r"\d", words), "the limit is named, never in seconds"


def _schedule_body(ds) -> dict:
    return json.loads(json.dumps({"op": "schedule", "dataset": webapi.dataset_to_json(ds), "settings": {},
                                  "programs": [], "locks": "keep", "assignments": [], "unplaced": []}))


def test_op_schedule_reports_the_stop_and_runs_the_independent_check(sample_ds, monkeypatch):
    done = webapi.dispatch(_schedule_body(sample_ds))
    assert done["stopped_early"] is None and STOPPED_WARNING not in done["warnings"]
    monkeypatch.setattr(webapi, "ENGINE_BUDGET_S", 0)  # the deadline is the op's own start: out of time at once
    checked = []
    real = webapi.hard_conflicts
    monkeypatch.setattr(webapi, "hard_conflicts", lambda ds, sch: checked.append(1) or real(ds, sch))
    out = webapi.dispatch(_schedule_body(sample_ds))
    assert out["stopped_early"] == "place"
    assert STOPPED_WARNING in out["warnings"]
    assert out["assignments"] == [] and {u[2] for u in out["unplaced"]} == {STOPPED_REASON}
    assert checked == [1], "the independent conflict check still runs on the stopped schedule"
    assert out["summary"]["unplaced"] == len(out["unplaced"])


def test_streamlit_build_has_the_same_limit_and_says_when_it_stopped(monkeypatch, sample_ds):
    st_testing = pytest.importorskip("streamlit.testing.v1")
    from scheduler.ingest import ImportReport

    monkeypatch.delenv("SCHEDULER_PASSWORD", raising=False)
    monkeypatch.setattr(limits, "ENGINE_BUDGET_S", -1)  # read by the app on each run: the build stops at once
    at = st_testing.AppTest.from_file(str(ROOT / "local" / "streamlit_app.py"), default_timeout=60)
    at.session_state["ds"] = sample_ds
    at.session_state["report"] = ImportReport()
    at.run()
    next(b for b in at.button if b.label == "Run scheduler").click().run()
    assert not at.exception
    assert at.session_state["sch"].stopped_early == "place"
    assert STOPPED_WARNING in [w.value for w in at.warning]


def test_the_reports_after_a_stop_fit_in_what_is_left(tiny_ds, monkeypatch):
    """The reports read the assignments once, not once per student or per unplaced row (a large build's reports grew
    with the square of its size), and a row the build never tried gets its plain fix without a search. The fixes of
    the other rows are the same as one by one."""
    from scheduler.engine import Settings
    from scheduler.models import Schedule, Unplaced
    from scheduler.overrides import suggest_fix

    tiny_ds.sections["95-891 B"].meetings = [Meeting("MW", 600, 640)]  # nobody fits 95-891
    sch = run(tiny_ds)
    sch.locked.add(("stu00", "15-112"))
    sch.unplaced.append(Unplaced("stu01", "94-700", STOPPED_REASON))
    del sch.assignments[("stu01", "94-700")]
    one_by_one = [suggest_fix(tiny_ds, sch, u.andrew_id, u.course) for u in sch.unplaced[:-1]]
    assert {f["kind"] for f in one_by_one} >= {"unlock", "none"}
    monkeypatch.setattr(Schedule, "student_sections", lambda self, aid: pytest.fail("a pass over every assignment per row"))
    reports = webapi._reports(tiny_ds, sch, Settings())
    assert reports["suggest_fix"][:-1] == one_by_one
    assert reports["suggest_fix"][-1] == webapi.STOPPED_FIX
    assert "time limit" in webapi.STOPPED_FIX["text"] and not re.search(r"\d", webapi.STOPPED_FIX["text"])
    assert len(reports["student_report"]) == len(tiny_ds.students)
