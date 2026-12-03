"""scheduler/check.py, the check after a build (2026-11-20): the figures read with the engine's own measures, the facts
the app turns into the model's prompt, and the greedy score that keeps a candidate only when no figure gets worse and
one gets better. Small synthetic fixtures only: no real students.
"""
from __future__ import annotations

import copy
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from scheduler import check  # noqa: E402
from scheduler.engine import Settings  # noqa: E402
from scheduler.models import Dataset, Meeting, Program, Schedule, Section, Student, Unplaced  # noqa: E402
from scheduler.webapi import PayloadError, dataset_to_json, dispatch, schedule_to_json  # noqa: E402

import pytest  # noqa: E402


def S(course, s, days="MW", start=540, end=620, mini="F", cap=0, room="", room_cap=0, enrolled=0):
    """A section; days="" is a TBA section (no meeting time)."""
    meetings = [Meeting(days, start, end)] if days else []
    return Section(course, s, title=course, mini=mini, meetings=meetings, capacity=cap, enrolled=enrolled, room=room,
                   room_capacity=room_cap, max_enrollment=cap)


def D(*secs, students=("s1",)):
    courses = sorted({s.course for s in secs})
    return Dataset({s.key: s for s in secs}, {a: Student(a, "P") for a in students}, {"P": Program("P", courses)}, {})


def sched(rows, unplaced=(), locked=()):
    return Schedule(dict(rows), set(locked), [Unplaced(a, c, r) for a, c, r in unplaced])


SET = Settings()


def test_unmet_requirement_is_factual_in_review_and_checked_for_an_available_seat():
    ds = D(S("10-100", "A", "M", cap=1), S("10-100", "B", "T", cap=1),
           S("10-100", "C", "W", cap=1, enrolled=1), S("10-200", "A", "M", cap=1))
    reason = "requirement not met: this student still needs 10-100, and the build added no course for it."
    assignments, unplaced = schedule_to_json(sched({("s1", "10-200"): "10-200 A"},
                                                   unplaced=[("s1", "10-100", reason)]))
    state = {"dataset": dataset_to_json(ds), "assignments": assignments, "unplaced": unplaced}
    assert dispatch({"op": "report", **state})["suggest_fix"][0]["kind"] == "none"
    [row] = dispatch({"op": "check", "mode": "facts", **state})["facts"]["unplaced"]
    assert row["reason"] == reason
    assert [option["key"] for option in row["options"]] == ["10-100 B"]


@pytest.mark.parametrize("reason", ["choice needed: staff must pick", "neither option offered: recorded by staff"])
def test_check_does_not_offer_a_closed_choice_with_a_released_lock_note(reason):
    ds = D(S("10-100", "A", "M", cap=5), S("10-100", "B", "T", cap=5), S("10-200", "A", "M", cap=5))
    explanation = "the locked 10-100 A clashed with 10-200 A (Monday) and was not kept; " + reason
    assignments, unplaced = schedule_to_json(sched({("s1", "10-200"): "10-200 A"},
                                                   unplaced=[("s1", "10-100", "requirement not met: still needs 10-100"),
                                                             ("s1", "10-100", explanation)]))
    state = {"dataset": dataset_to_json(ds), "assignments": assignments, "unplaced": unplaced}
    assert dispatch({"op": "check", "mode": "facts", **state})["facts"]["unplaced"] == []


def test_withdrawal_preview_removes_every_row_and_limits_rebalance_to_affected_courses():
    ds, rows = _uneven_world()
    rows = {(aid, course): ("10-100 A" if int(aid[1:]) < 5 else "10-100 B") for aid, course in rows}
    rows[("s5", "10-200")] = "10-200 A"
    sch = sched(rows, unplaced=[("s5", "10-200", "no seat"), ("s0", "10-200", "no seat")],
                locked=[("s0", "10-100"), ("s5", "10-100")])
    assignments, unplaced = schedule_to_json(sch)
    body = {"op": "check", "mode": "withdrawals", "dataset": dataset_to_json(ds), "assignments": assignments, "unplaced": unplaced,
            "withdrawals": ["s5", "s6", "s7", "s8", "s8", "unknown"]}
    preview = dispatch(body)
    assert preview["matched"] == ["s5", "s6", "s7", "s8"]
    assert preview["unmatched"] == ["unknown"]
    assert (preview["removed_assignments"], preview["removed_requests"]) == (5, 1)
    assert preview["moves"] == []
    assert next(row for row in preview["sections"] if row["key"] == "10-100 B") == {
        "key": "10-100 B", "before": 5, "after_removal": 1, "after_rebalance": 1,
    }
    proposed = dispatch({**body, "rebalance": True})
    assert len(proposed["moves"]) == 1
    move = proposed["moves"][0]
    assert move["andrew_id"] in {"s1", "s2", "s3", "s4"}
    assert (move["from"], move["to"]) == ("10-100 A", "10-100 B")
    assert next(row for row in proposed["sections"] if row["key"] == "10-100 B")["after_rebalance"] == 2
    assert schedule_to_json(sch) == (assignments, unplaced)


def test_withdrawal_rebalance_respects_shared_rooms_and_existing_timetables():
    ds = D(S("10-100", "A", "M", 540, 620, cap=10),
           S("10-100", "B", "T", 540, 620, cap=10, room="R1", room_cap=4),
           S("10-200", "A", "T", 540, 620, cap=10),
           S("10-300", "A", "T", 540, 620, cap=10, room="R1", room_cap=4, enrolled=4),
           students=tuple(f"s{i}" for i in range(1, 9)))
    rows = {(f"s{i}", "10-100"): "10-100 A" for i in range(1, 8)}
    rows[("s8", "10-100")] = "10-100 B"
    rows.update({(aid, "10-200"): "10-200 A" for aid in ("s1", "s2")})
    sch = sched(rows, locked=[(f"s{i}", "10-100") for i in range(3, 8)])
    full_room = check.withdrawal_preview(ds, sch, SET, ["s8"], [], True)
    assert full_room["rooms_over"] == [1, 0, 0]
    assert full_room["moves"] == []
    ds.sections["10-300 A"].enrolled = 0
    timetable_conflict = check.withdrawal_preview(ds, sch, SET, ["s8"], [], True)
    assert timetable_conflict["moves"] == []
    del sch.assignments[("s1", "10-200")]
    assert [move["andrew_id"] for move in check.withdrawal_preview(ds, sch, SET, ["s8"], [], True)["moves"]] == ["s1"]


def test_withdrawal_rebalance_does_not_trade_one_friday_overlap_for_another():
    ds = D(S("10-100", "A", "F", 540, 620, cap=10), S("10-100", "B", "F", 720, 800, cap=10),
           S("10-200", "A", "F", 540, 620, cap=10), S("10-300", "A", "F", 720, 800, cap=10),
           students=tuple(f"s{i}" for i in range(1, 9)))
    rows = {(f"s{i}", "10-100"): "10-100 A" for i in range(1, 8)}
    rows[("s8", "10-100")] = "10-100 B"
    for aid in ("s1", "s2"):
        rows.update({(aid, "10-200"): "10-200 A", (aid, "10-300"): "10-300 A"})
    sch = sched(rows, locked=[(f"s{i}", "10-100") for i in range(3, 8)])
    assert check.withdrawal_preview(ds, sch, SET, ["s8"], [], True)["moves"] == []
    del sch.assignments[("s1", "10-300")]
    assert check.withdrawal_preview(ds, sch, SET, ["s8"], [], True)["moves"] == [
        {"andrew_id": "s1", "course": "10-100", "from": "10-100 A", "to": "10-100 B"},
    ]


@pytest.mark.parametrize("ids", [[], [" ".join(("s1", "s2"))], ["s1"] * 201, [None]])
def test_withdrawal_preview_rejects_invalid_id_batches(ids):
    ds, rows = _uneven_world()
    assignments, unplaced = schedule_to_json(sched(rows))
    with pytest.raises(PayloadError, match="1 to 200 student IDs"):
        dispatch({"op": "check", "mode": "withdrawals", "dataset": dataset_to_json(ds),
                  "assignments": assignments, "unplaced": unplaced, "withdrawals": ids})


# ---------- figures ----------

def test_figures_count_unplaced_a_monday_clash_a_room_past_its_seats_a_long_day_and_a_friday_overlap():
    ds = D(
        S("10-100", "A", "MW", 540, 620),
        S("10-200", "A", "M", 560, 640),  # clashes with 10-100 A on Monday
        S("10-300", "A", "F", 540, 620),
        S("10-400", "A", "F", 560, 640),  # overlaps 10-300 A on Friday: permitted, counted on its own
        S("10-500", "A", "T", 480, 540, room="R1", room_cap=1),
        S("10-600", "A", "T", 1020, 1110),  # Tue 8:00 to 18:30 with 10-500 A: a long day
        S("10-700", "A", "W", 900, 960),
        students=("s1", "s2"),
    )
    rows = {("s1", "10-100"): "10-100 A", ("s1", "10-200"): "10-200 A", ("s1", "10-300"): "10-300 A",
            ("s1", "10-400"): "10-400 A", ("s1", "10-500"): "10-500 A", ("s1", "10-600"): "10-600 A",
            ("s2", "10-500"): "10-500 A"}
    f = check.figures(ds, sched(rows, unplaced=[("s2", "10-700", "no seat")]), SET)
    # the engine's own long-day measure counts per mini: a whole-semester long Tuesday is a long day in mini 1 and mini 2
    assert f == {"unplaced": 1, "clashes": 1, "uneven": 0.0, "room_over": 1, "max_over": 0, "long_days": 2, "friday": 1}


def test_a_ten_twenty_split_read_by_typed_max_is_even_and_a_lopsided_one_is_not():
    secs = [S("10-100", "A", "MW", 540, 620, cap=10), S("10-100", "B", "TR", 540, 620, cap=20)]
    students = [f"s{i}" for i in range(30)]
    ds = D(*secs, students=students)
    even = {(a, "10-100"): ("10-100 A" if i < 10 else "10-100 B") for i, a in enumerate(students)}
    assert check.figures(ds, sched(even), SET)["uneven"] == 0.0
    lopsided = {(a, "10-100"): ("10-100 A" if i < 2 else "10-100 B") for i, a in enumerate(students)}
    f = check.figures(ds, sched(lopsided), SET)
    assert f["uneven"] > 0
    assert f["max_over"] == 8  # 28 in B against a max of 20


# ---------- score ----------

def _uneven_world():
    """10-100 A (max 10) holds 9, B (max 10) holds 1: one move evens it. s0 also takes 10-200 at Monday 13:00."""
    secs = [S("10-100", "A", "MW", 540, 620, cap=10), S("10-100", "B", "TR", 540, 620, cap=10),
            S("10-200", "A", "T", 1020, 1110, cap=10), S("10-200", "B", "M", 780, 860, cap=10)]
    students = [f"s{i}" for i in range(10)]
    ds = D(*secs, students=students)
    ds.programs["P"].core_courses.remove("10-200")
    rows = {(a, "10-100"): ("10-100 A" if i < 9 else "10-100 B") for i, a in enumerate(students)}
    return ds, rows


def test_score_keeps_a_move_that_evens_a_course():
    ds, rows = _uneven_world()
    out = check.score(ds, sched(rows), SET, [{"id": "p1", "changes": [{"andrew_id": "s0", "course": "10-100", "to": "10-100 B"}]},
                                             {"id": "p2", "changes": [{"andrew_id": "s1", "course": "10-100", "to": "10-100 B"}]},
                                             {"id": "p3", "changes": [{"andrew_id": "s2", "course": "10-100", "to": "10-100 B"}]}])
    assert out["base"]["uneven"] > 0
    assert [a["id"] for a in out["accepted"]][:2] == ["p1", "p2"]
    assert out["accepted"][0]["after"]["uneven"] < out["accepted"][0]["before"]["uneven"]
    gap = out["accepted"][0]["gaps"][0]
    assert gap["course"] == "10-100" and gap["after"] < gap["before"]


def test_score_names_the_room_a_move_brings_back_within_its_seats():
    secs = [S("10-100", "A", "MW", 540, 620, cap=10, room="R1", room_cap=1), S("10-100", "B", "TR", 540, 620, cap=10)]
    ds = D(*secs, students=("s1", "s2"))
    rows = {("s1", "10-100"): "10-100 A", ("s2", "10-100"): "10-100 A"}
    out = check.score(ds, sched(rows), SET, [{"id": "p", "changes": [{"andrew_id": "s2", "course": "10-100", "to": "10-100 B"}]}])
    assert [a["id"] for a in out["accepted"]] == ["p"]
    assert out["accepted"][0]["rooms"] == ["R1 · 10-100 A"]
    assert out["accepted"][0]["after"]["room_over"] == 0


def test_score_refuses_a_move_that_evens_a_course_but_adds_a_long_day():
    ds, rows = _uneven_world()
    rows[("s0", "10-200")] = "10-200 A"  # Tue 17:00 to 18:30: with 10-100 B (Tue 9:00) a long Tuesday
    out = check.score(ds, sched(rows), SET, [{"id": "p1", "changes": [{"andrew_id": "s0", "course": "10-100", "to": "10-100 B"}]}])
    assert out["accepted"] == []
    assert out["rejected"] == [{"id": "p1", "worse": ["long_days"]}]


def test_score_refuses_a_move_that_evens_a_course_but_fills_a_room_past_its_seats():
    secs = [S("10-100", "A", "MW", 540, 620, cap=10), S("10-100", "B", "TR", 540, 620, cap=10, room="R1", room_cap=1)]
    students = [f"s{i}" for i in range(10)]
    ds = D(*secs, students=students)
    rows = {(a, "10-100"): ("10-100 A" if i < 9 else "10-100 B") for i, a in enumerate(students)}
    out = check.score(ds, sched(rows), SET, [{"id": "p1", "changes": [{"andrew_id": "s0", "course": "10-100", "to": "10-100 B"}]}])
    assert out["accepted"] == []
    assert "room_over" in out["rejected"][0]["worse"]


def test_a_swap_is_scored_as_one_candidate():
    # s0 in A has a long Tuesday through 10-200; s9 in B does not mind: swapping them shortens s0's day and keeps the split
    secs = [S("10-100", "A", "TR", 480, 540, cap=10), S("10-100", "B", "MW", 480, 540, cap=10),
            S("10-200", "A", "T", 1020, 1110, cap=10)]
    ds = D(*secs, students=("s0", "s9"))
    ds.programs["P"].core_courses.remove("10-200")
    rows = {("s0", "10-100"): "10-100 A", ("s9", "10-100"): "10-100 B", ("s0", "10-200"): "10-200 A"}
    swap = {"id": "w", "changes": [{"andrew_id": "s0", "course": "10-100", "to": "10-100 B"},
                                   {"andrew_id": "s9", "course": "10-100", "to": "10-100 A"}]}
    out = check.score(ds, sched(rows), SET, [swap])
    assert [a["id"] for a in out["accepted"]] == ["w"]
    assert out["accepted"][0]["after"]["long_days"] == 0


def test_order_is_respected_greedily():
    ds, rows = _uneven_world()
    # moving s0 and then moving s0 back: the second sees the first's result and makes it worse
    out = check.score(ds, sched(rows), SET, [{"id": "a", "changes": [{"andrew_id": "s0", "course": "10-100", "to": "10-100 B"}]},
                                             {"id": "b", "changes": [{"andrew_id": "s0", "course": "10-100", "to": "10-100 A"}]}])
    assert [a["id"] for a in out["accepted"]] == ["a"]
    assert out["rejected"][0]["id"] == "b"
    assert out["accepted"][0]["after"] != out["base"]


def test_a_place_takes_the_request_off_the_unplaced_list_and_a_locked_row_or_unknown_section_is_invalid():
    secs = [S("10-100", "A", "MW", 540, 620, cap=10), S("10-200", "A", "TR", 540, 620, cap=10)]
    ds = D(*secs, students=("s1",))
    sch = sched({("s1", "10-100"): "10-100 A"}, unplaced=[("s1", "10-200", "no seat")], locked=[("s1", "10-100")])
    out = check.score(ds, sch, SET, [{"id": "lock", "changes": [{"andrew_id": "s1", "course": "10-100", "to": "10-100 A"}]},
                                     {"id": "bad", "changes": [{"andrew_id": "s1", "course": "10-200", "to": "10-100 A"}]},
                                     {"id": "place", "changes": [{"andrew_id": "s1", "course": "10-200", "to": "10-200 A"}]}])
    assert [a["id"] for a in out["accepted"]] == ["place"]
    assert out["accepted"][0]["after"]["unplaced"] == 0
    assert {r["id"]: r["worse"] for r in out["rejected"]} == {"lock": ["invalid"], "bad": ["invalid"]}


# ---------- facts ----------

def test_facts_options_never_list_a_z_section_a_tba_class_when_the_answer_is_no_or_a_full_section():
    secs = [S("10-100", "A", "MW", 540, 620, cap=1, enrolled=1),  # full
            S("10-100", "Z1", "TR", 540, 620, cap=10),  # a Z section
            S("10-100", "C", "", cap=10),  # TBA
            S("10-100", "D", "TR", 780, 860, cap=10)]
    ds = D(*secs, students=("s1",))
    sch = sched({}, unplaced=[("s1", "10-100", "no seat")])
    yes = check.facts(ds, sch, Settings(place_tba=True))
    assert [o["key"] for o in yes["unplaced"][0]["options"]] == ["10-100 C", "10-100 D"]
    no = check.facts(ds, sch, Settings(place_tba=False))
    assert [o["key"] for o in no["unplaced"][0]["options"]] == ["10-100 D"]
    assert no["unplaced"][0]["options"][0]["free"] == 10


def test_facts_lists_long_days_friday_overlaps_rooms_uneven_courses_and_questions():
    secs = [S("10-100", "A", "T", 480, 540, cap=10), S("10-100", "B", "W", 480, 540, cap=10),
            S("10-200", "A", "T", 1020, 1110, cap=10),
            S("10-300", "A", "F", 540, 620, cap=10), S("10-400", "A", "F", 560, 640, cap=10),
            S("10-400", "B", "F", 700, 760, cap=10),
            S("10-500", "A", "R", 540, 600, room="R9", room_cap=1)]
    ds = D(*secs, students=("s1", "s2"))
    ds.exemptions["s2"] = {"10-500"}
    rows = {("s1", "10-100"): "10-100 A", ("s1", "10-200"): "10-200 A", ("s1", "10-300"): "10-300 A",
            ("s1", "10-400"): "10-400 A", ("s1", "10-500"): "10-500 A", ("s2", "10-500"): "10-500 A"}
    f = check.facts(ds, sched(rows), SET)
    assert f["long_days"][0]["andrew_id"] == "s1" and f["long_days"][0]["day"] == "Tue"
    assert {"key": "10-100 B", "course": "10-100", "from": "10-100 A"}.items() <= f["long_days"][0]["options"][0].items()
    assert f["friday"][0]["andrew_id"] == "s1"
    assert [o["key"] for o in f["friday"][0]["options"]] == ["10-400 B"]
    assert f["rooms"] == [{"room": "R9", "when": ds.sections["10-500 A"].describe_times(), "seats": 1, "load": 2,
                           "sections": ["10-500 A"]}]
    assert f["questions"] == [{"andrew_id": "s2", "kind": "exempt", "courses": ["10-500"], "sections": ["10-500 A"]}]
    assert f["totals"]["long_days"] == 1


def test_list_caps_hold_and_totals_count_everything():
    secs = [S("10-100", "A", "MW", 540, 620, cap=10)]
    students = [f"s{i:02d}" for i in range(30)]
    ds = D(*secs, students=students)
    sch = sched({}, unplaced=[(a, "10-100", "no seat") for a in students])
    f = check.facts(ds, sch, SET, {"unplaced": 5})
    assert len(f["unplaced"]) == 5 and f["totals"]["unplaced"] == 30
    assert all(len(u["options"]) <= check.OPTIONS_MAX for u in f["unplaced"])


def test_a_choice_nobody_made_is_never_offered_a_seat():
    ds = D(S("10-100", "A", "MW", 540, 620, cap=10), students=("s1",))
    sch = sched({}, unplaced=[("s1", "10-100", "choice needed: no placement or pick recorded for 10-100 or 10-200")])
    assert check.facts(ds, sch, SET)["unplaced"] == []


# ---------- the op ----------

def _body(ds, sch, **extra):
    a, u = schedule_to_json(sch)
    return {"op": "check", "dataset": dataset_to_json(ds), "assignments": a, "unplaced": u, **extra}


def test_the_op_answers_facts_and_scores_and_never_mutates_its_input():
    ds, rows = _uneven_world()
    sch = sched(rows)
    body = _body(ds, sch, mode="facts")
    before = copy.deepcopy(body)
    out = dispatch(body)
    assert body == before
    assert out["figures"]["uneven"] > 0 and out["facts"]["uneven"][0]["course"] == "10-100"
    body = _body(ds, sch, mode="score", candidates=[{"id": "p", "changes": [{"andrew_id": "s0", "course": "10-100", "to": "10-100 B"}]}])
    before = copy.deepcopy(body)
    out = dispatch(body)
    assert body == before
    assert [a["id"] for a in out["accepted"]] == ["p"]
    # the score never changes the schedule it was given
    assert sch.assignments == rows


def test_score_preserves_signed_off_requirement_drops_from_the_saved_version():
    ds, rows = _uneven_world()
    ds.programs["P"].core_courses.append("10-200")
    candidates = [{"id": "p", "changes": [{"andrew_id": "s0", "course": "10-100", "to": "10-100 B"}]}]
    body = _body(ds, sched(rows), mode="score", candidates=candidates)
    assert dispatch(body)["rejected"] == [{"id": "p", "worse": ["unplaced"]}]
    result = dispatch({**body, "confirmed_requirement_drops": ['["s0",["10-200"]]']})
    assert [row["id"] for row in result["accepted"]] == ["p"]
    assert result["accepted"][0]["after"]["unplaced"] == 0


def test_the_op_refuses_a_bad_mode_and_bad_candidates():
    ds, rows = _uneven_world()
    with pytest.raises(PayloadError):
        dispatch(_body(ds, sched(rows), mode="apply"))
    with pytest.raises(PayloadError):
        dispatch(_body(ds, sched(rows), mode="score", candidates="all"))
    with pytest.raises(PayloadError):
        dispatch(_body(ds, sched(rows), mode="facts", limits=[1]))


def test_uneven_facts_name_an_unlocked_student_and_real_same_time_option():
    ds, rows = _uneven_world()
    sch = sched(rows, locked=[("s0", "10-100")])
    assert all("move" not in item for item in check.facts(ds, sch, SET)["uneven"])
    ds.sections["10-100 B"].meetings = ds.sections["10-100 A"].meetings
    item = next(r for r in check.facts(ds, sch, SET)["uneven"] if r["course"] == "10-100")
    assert item["move"]["andrew_id"] == "s1"
    assert item["move"]["from"] == "10-100 A"
    assert item["move"]["option"]["key"] == "10-100 B"
    assert item["move"]["option"]["free"] > 0


def test_an_uneven_move_keeps_the_title_units_and_mini():
    """2026-11-25 review: two topics can share one course number, so the same-time option keeps the title too, as the
    app's automatic move does (build-check.ts canAutoMove)."""
    ds, rows = _uneven_world()
    sch = sched(rows)
    ds.sections["10-100 B"].meetings = ds.sections["10-100 A"].meetings
    for field, value in (("title", "Special topics: another topic"), ("units", 6), ("mini", "2")):
        ds2 = copy.deepcopy(ds)
        setattr(ds2.sections["10-100 B"], field, value)
        assert all("move" not in item for item in check.facts(ds2, sch, SET)["uneven"]), field
    assert any("move" in item for item in check.facts(ds, sch, SET)["uneven"])
