"""scheduler/validator.py: one test per rule and reason code, the guard that no other module keeps its own copy of a
rule, the hand-move seat refusal against the formula it replaced, and parity with the engine on the live Set B term.

The validator is the one place a placement is judged (docs/HANDOFF.md "The validator"): the engine, a hand move, an
Ask-proposed change and the repair search to come all read these codes.
"""
from __future__ import annotations

import random
import re
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

from scheduler import validator as V  # noqa: E402
from scheduler.engine import Settings, room_check, run  # noqa: E402
from scheduler.metrics import friday_overlaps, hard_conflicts, unresolved_times  # noqa: E402
from scheduler.models import Dataset, Meeting, Program, Schedule, Section, Student  # noqa: E402
from scheduler.occupancy import Occupancy  # noqa: E402
from scheduler.room_keep import protected_pairs  # noqa: E402
from scheduler.overrides import preview_move, validate_schedule  # noqa: E402
from scheduler.webapi import PayloadError, dataset_to_json, dispatch, schedule_to_json  # noqa: E402

FIXTURES = ROOT / "tests" / "fixtures" / "setb_f26"


def S(course, s, days="MW", start=540, end=620, mini="F", cap=0, enrolled=0, room="", room_cap=0):
    """A section; days="" is a TBA section (no meeting time)."""
    meetings = [Meeting(days, start, end)] if days else []
    return Section(course, s, title=course, mini=mini, meetings=meetings, capacity=cap, enrolled=enrolled, room=room,
                   room_capacity=room_cap, max_enrollment=cap)


def D(*secs, students=("s1",), exemptions=None):
    courses = sorted({s.course for s in secs})
    return Dataset({s.key: s for s in secs}, {a: Student(a, "P") for a in students}, {"P": Program("P", courses)},
                   exemptions or {})


def placed(**rows):
    """Schedule from s1={"10-100": "10-100 A"} keyword rows."""
    return Schedule({(aid, c): k for aid, week in rows.items() for c, k in week.items()})


# --- the codes are the contract ---------------------------------------------------------------------------------------

def test_the_codes_are_stable_strings_and_every_code_is_blocking_or_informational():
    assert V.BLOCKING == ("unknown_student", "unknown_section", "wrong_course", "clash_mon_thu", "over_room",
                          "over_max", "locked", "exempt", "second_alternative")
    assert V.INFORMATIONAL == ("friday_overlap", "time_tba", "past_max_within_room")
    assert V.CODES == V.BLOCKING + V.INFORMATIONAL and len(set(V.CODES)) == len(V.CODES)


# --- what cannot be read ----------------------------------------------------------------------------------------------

def test_an_unknown_section_a_section_of_another_course_and_an_unknown_student_each_end_the_check():
    ds = D(S("10-100", "A"), S("20-200", "A", days="TR"))
    assert V.check_placement(ds, Schedule(), "s1", "10-100 Z").codes == (V.UNKNOWN_SECTION,)
    assert V.check_placement(ds, Schedule(), "s1", "20-200 A", course="10-100").codes == (V.WRONG_COURSE,)
    assert V.check_placement(ds, Schedule(), "nobody", "10-100 A").codes == (V.UNKNOWN_STUDENT,)
    assert V.check_placement(ds, Schedule(), "s1", "10-100 A").ok


# --- time -------------------------------------------------------------------------------------------------------------

def test_a_monday_to_thursday_overlap_is_a_clash_and_names_what_it_meets():
    ds = D(S("10-100", "A"), S("20-200", "A", days="W", start=600, end=680), S("20-200", "B", days="TR"))
    sch = placed(s1={"10-100": "10-100 A"})
    v = V.check_placement(ds, sch, "s1", "20-200 A")
    assert not v.ok and v.codes == (V.CLASH_MON_THU,)
    assert v.reasons[0].keys == ("20-200 A", "10-100 A") and v.keys(V.CLASH_MON_THU) == ["10-100 A"]
    assert V.check_placement(ds, sch, "s1", "20-200 B").ok
    # nobody may allow a clash: a person's own move is refused the same
    assert V.check_placement(ds, sch, "s1", "20-200 A", policy=V.staff_policy(confirm_over=True)).codes == (V.CLASH_MON_THU,)


def test_a_friday_overlap_is_allowed_and_said():
    ds = D(S("10-100", "A", days="F"), S("20-200", "A", days="F"))
    v = V.check_placement(ds, placed(s1={"10-100": "10-100 A"}), "s1", "20-200 A")
    assert v.ok and v.note_codes == (V.FRIDAY_OVERLAP,) and v.keys(V.FRIDAY_OVERLAP) == ["10-100 A"]


def test_a_section_meeting_monday_and_friday_clashes_on_the_monday():
    ds = D(S("10-100", "A", days="MF"), S("20-200", "A", days="MF"))
    v = V.check_placement(ds, placed(s1={"10-100": "10-100 A"}), "s1", "20-200 A")
    assert v.codes == (V.CLASH_MON_THU,)


def test_mini_1_and_mini_2_at_the_same_clock_never_meet_and_a_full_semester_section_meets_both():
    ds = D(S("10-100", "A1", mini="1"), S("20-200", "A2", mini="2"), S("30-300", "A", mini="F"))
    sch = placed(s1={"10-100": "10-100 A1"})
    v = V.check_placement(ds, sch, "s1", "20-200 A2")
    assert v.ok and not v.notes
    assert V.check_placement(ds, sch, "s1", "30-300 A").codes == (V.CLASH_MON_THU,)


def test_a_section_with_no_time_yet_never_clashes_and_is_noted():
    ds = D(S("10-100", "A"), S("20-200", "A", days=""))
    v = V.check_placement(ds, placed(s1={"10-100": "10-100 A"}), "s1", "20-200 A")
    assert v.ok and v.note_codes == (V.TIME_TBA,)


def test_the_students_own_section_of_the_course_is_the_seat_being_replaced_never_a_clash():
    a, b, other = S("10-100", "A"), S("10-100", "B"), S("20-200", "A")
    ds = D(a, b, other)
    week = {"10-100": a, "20-200": other}
    assert V.clashing(b, week) == [other]
    assert V.clashing(b, week, ignore=("20-200",)) == []
    assert V.clashing_keys(ds, b, {"10-100": "10-100 A"}) == []
    assert V.check_placement(ds, placed(s1={"10-100": "10-100 A"}), "s1", "10-100 B").ok


# --- seats: the max, then the room ------------------------------------------------------------------------------------

def test_a_full_section_with_no_room_known_is_over_max_and_a_confirmed_hand_move_carries_it_as_a_note():
    ds = D(S("10-100", "A", cap=2, enrolled=2))
    v = V.check_placement(ds, Schedule(), "s1", "10-100 A")
    assert v.codes == (V.OVER_MAX,) and v.reasons[0].keys == ("10-100 A",)
    assert V.check_placement(ds, Schedule(), "s1", "10-100 A", policy=V.staff_policy()).codes == (V.OVER_MAX,)
    confirmed = V.check_placement(ds, Schedule(), "s1", "10-100 A", policy=V.staff_policy(confirm_over=True))
    assert confirmed.ok and confirmed.note_codes == (V.OVER_MAX,)


def test_a_section_with_no_max_always_has_a_seat():
    ds = D(S("10-100", "A", cap=0, enrolled=500))
    v = V.check_placement(ds, Schedule(), "s1", "10-100 A")
    assert v.ok and not v.notes


def test_a_shared_room_is_one_room_everyone_in_it_at_that_moment_counts():
    a = S("10-100", "A", cap=6, enrolled=5, room="HBH 1002", room_cap=10)
    b = S("20-200", "A", cap=6, enrolled=5, room="HBH 1002", room_cap=10)
    ds = D(a, b)
    v = V.check_placement(ds, Schedule(), "s1", "10-100 A")
    assert v.codes == (V.OVER_ROOM,) and v.reasons[0].keys == ("10-100 A", "20-200 A")
    assert "10 / 10" in v.reasons[0].detail
    # at another time the same room is another moment: the seat under the max is there
    c = S("20-200", "A", days="TR", cap=6, enrolled=5, room="HBH 1002", room_cap=10)
    assert V.check_placement(D(a, c), Schedule(), "s1", "10-100 A").ok


def test_a_full_section_takes_a_student_up_to_its_room_once_the_build_raised_it_and_never_past():
    a = S("10-100", "A", cap=10, enrolled=10, room="HBH 1206", room_cap=14)
    ds = D(a)
    # as it stands (no build has raised it) the max holds
    assert V.check_placement(ds, Schedule(), "s1", a.key).codes == (V.OVER_MAX,)
    occ = Occupancy(ds)
    assert occ.raise_to_room(ds, {a.key: 10}) == {a.key: (14, 10)}
    v = V.check_placement(ds, Schedule(), "s1", a.key, occ=occ)
    assert v.ok and v.note_codes == (V.PAST_MAX_WITHIN_ROOM,)
    assert V.seat(occ, {a.key: 9}, a.key) == ""
    assert V.seat(occ, {a.key: 13}, a.key) == V.PAST_MAX_WITHIN_ROOM
    assert V.seat(occ, {a.key: 14}, a.key) == V.OVER_ROOM
    assert V.within_max(occ, {a.key: 9}, a.key) and not V.within_max(occ, {a.key: 10}, a.key)
    assert V.has_seat(occ, {a.key: 13}, a.key) and not V.has_seat(occ, {a.key: 14}, a.key)


def test_a_full_room_is_the_room_whatever_the_max_says():
    """2026-11-09 (owner's rule): when a room with known seats has none left at a moment the section meets, the code is
    over_room with the room's numbers, even when the max runs out at the same time (a tie used to read as the max).
    Only a section whose max ran out while its rooms still have seats is over_max."""
    # alone in a room no bigger than its max
    lone = D(S("10-100", "A", cap=4, enrolled=4, room="HBH 1002", room_cap=4))
    r = V.check_placement(lone, Schedule(), "s1", "10-100 A").reasons[0]
    assert (r.code, r.keys, r.detail) == (V.OVER_ROOM, ("10-100 A",), "10-100 A: 4 / 4 seats in HBH 1002")
    # a shared room that fills at the same moment the section does (4 + 1 in 5 seats)
    tie = D(S("10-100", "A", cap=4, enrolled=4, room="HBH 1002", room_cap=5),
            S("20-200", "A", cap=4, enrolled=1, room="HBH 1002", room_cap=5))
    r = V.check_placement(tie, Schedule(), "s1", "10-100 A").reasons[0]
    assert (r.code, r.keys, r.detail) == (V.OVER_ROOM, ("10-100 A", "20-200 A"), "10-100 A: 5 / 5 seats in HBH 1002")
    # a full room whose partner still has seats under its own larger max: still the room (20 in 20 seats)
    ds = D(S("10-100", "A", cap=10, enrolled=10, room="HBH 1002", room_cap=20),
           S("20-200", "A", cap=15, enrolled=10, room="HBH 1002", room_cap=20))
    for key, others in (("10-100 A", ("20-200 A",)), ("20-200 A", ("10-100 A",))):
        r = V.check_placement(ds, Schedule(), "s1", key).reasons[0]
        assert (r.code, r.keys, r.detail) == (V.OVER_ROOM, (key, *others), f"{key}: 20 / 20 seats in HBH 1002")
    # the max ran out, the room has seats: over_max with the max's numbers
    roomy = D(S("10-100", "A", cap=4, enrolled=4, room="HBH 1002", room_cap=9))
    r = V.check_placement(roomy, Schedule(), "s1", "10-100 A").reasons[0]
    assert (r.code, r.keys, r.detail) == (V.OVER_MAX, ("10-100 A",), "10-100 A: 4 / 4")
    # the whole-schedule check names the same side for a section past it
    over = V.over_seats(lone, Occupancy(lone), {"10-100 A": 5})
    assert [(x.code, x.keys, x.detail) for x in over] == [(V.OVER_ROOM, ("10-100 A",), "10-100 A: 5 / 4 seats in HBH 1002")]
    assert [x.code for x in V.over_seats(roomy, Occupancy(roomy), {"10-100 A": 5})] == [V.OVER_MAX]


def test_a_section_alone_in_a_room_smaller_than_its_max_is_held_to_the_room():
    """The prod case's shape (2026-11-09): a typed max of 44 in a 40-seat room. The limit is the room, the code
    over_room with the room named, and no confirmation passes it."""
    s = Section("95-796", "D1", title="", mini="1", meetings=[Meeting("MW", 570, 650)], capacity=40, enrolled=40,
                room="HBH 1206", room_capacity=40, max_enrollment=44)
    ds = D(s)
    v = V.check_placement(ds, Schedule(), "s1", s.key, policy=V.staff_policy(confirm_over=True))
    assert v.codes == (V.OVER_ROOM,) and v.reasons[0].detail == "95-796 D1: 40 / 40 seats in HBH 1206"


def test_a_room_whose_seats_nobody_knows_stays_a_confirmable_max():
    """No seats on file: the room is held to the sum of the maxes (round 9), which is not a room's physical limit, so
    a person may confirm past it (over_max)."""
    a = S("10-100", "A", cap=3, enrolled=3, room="HBH 9999")
    b = S("20-200", "A", cap=3, enrolled=3, room="HBH 9999")
    ds = D(a, b)
    assert V.check_placement(ds, Schedule(), "s1", a.key).codes == (V.OVER_MAX,)
    assert V.check_placement(ds, Schedule(), "s1", a.key, policy=V.staff_policy(confirm_over=True)).ok


def test_mini_1_and_mini_2_in_one_room_never_add_up():
    """A moment is a room, a day, a mini half and overlapping minutes: two halves of the term in one room at the same
    clock are two moments, each against the seats."""
    a = S("10-100", "A", mini="1", cap=30, enrolled=30, room="HBH 1206", room_cap=30)
    b = S("20-200", "A", mini="2", cap=40, enrolled=29, room="HBH 1206", room_cap=30)
    v = V.check_placement(D(a, b), Schedule(), "s1", b.key)
    assert v.ok, v


def test_the_room_counts_who_is_in_it_at_the_same_moment_not_per_day():
    """25 students at 8-12 and 30 at 1-3 in a 30-seat room: two moments, each within the room."""
    a = S("10-100", "A", start=480, end=720, cap=30, enrolled=25, room="HBH 1206", room_cap=30)
    b = S("20-200", "A", start=780, end=900, cap=30, enrolled=29, room="HBH 1206", room_cap=30)
    ds = D(a, b)
    assert V.check_placement(ds, Schedule(), "s1", b.key).ok
    assert V.check_schedule(ds, Schedule()).ok


def test_a_confirmation_waives_the_max_never_the_room():
    roomy = D(S("10-100", "A", cap=4, enrolled=4, room="HBH 1002", room_cap=9))
    confirmed = V.check_placement(roomy, Schedule(), "s1", "10-100 A", policy=V.staff_policy(confirm_over=True))
    assert confirmed.ok and confirmed.note_codes == (V.OVER_MAX,)
    full = D(S("10-100", "A", cap=4, enrolled=9, room="HBH 1002", room_cap=9))
    v = V.check_placement(full, Schedule(), "s1", "10-100 A", policy=V.staff_policy(confirm_over=True))
    assert v.codes == (V.OVER_ROOM,)
    # a whole schedule read as it stands (Master rows already past the room) may carry it, by its own policy
    sch = Schedule()
    assert V.check_schedule(full, sch, policy=V.Policy(allow_over_capacity=True)).ok  # 9 / 9: full, not past
    past = D(S("10-100", "A", cap=4, enrolled=10, room="HBH 1002", room_cap=9))
    assert V.check_schedule(past, sch, policy=V.Policy(allow_over_capacity=True)).codes == (V.OVER_ROOM,)
    assert V.check_schedule(past, sch, policy=V.Policy(allow_over_capacity=True, allow_over_room=True)).ok


def test_a_section_the_build_did_not_raise_is_still_read_by_its_max_after_the_raise_ran():
    """raise_to_room notes the room's seats for every section it looks at; only a section it RAISED answers to the
    room. Here the partner's unused seats are reserved, so the full section stays at its max."""
    a = S("10-100", "A", cap=45, enrolled=45, room="HBH 1002", room_cap=60)
    b = S("20-200", "A", cap=15, enrolled=0, room="HBH 1002", room_cap=60)
    ds = D(a, b)
    occ = Occupancy(ds)
    load = {a.key: 45, b.key: 0}
    assert occ.raise_to_room(ds, load) == {}
    assert V.seat(occ, load, a.key) == V.OVER_MAX
    r = V.check_placement(ds, Schedule(), "s1", a.key, occ=occ).reasons[0]
    assert (r.code, r.keys, r.detail) == (V.OVER_MAX, (a.key,), "10-100 A: 45 / 45")
    assert [x.code for x in V.over_seats(ds, occ, {a.key: 46, b.key: 0})] == [V.OVER_MAX]
    # the room itself fills: the room, whatever the raise did
    assert [x.code for x in V.over_seats(ds, occ, {a.key: 46, b.key: 15})] == [V.OVER_ROOM, V.OVER_ROOM]


def test_a_placement_onto_the_section_already_held_changes_no_seat():
    ds = D(S("10-100", "A", cap=1))
    sch = placed(s1={"10-100": "10-100 A"})
    sch.locked.add(("s1", "10-100"))
    v = V.check_placement(ds, sch, "s1", "10-100 A")
    assert v.ok and not v.notes


def test_a_move_within_the_course_gives_the_held_seat_back_first():
    a = S("10-100", "A", cap=6, enrolled=4, room="HBH 1002", room_cap=10)
    b = S("10-100", "B", cap=6, enrolled=5, room="HBH 1002", room_cap=10)
    ds = D(a, b, students=("s1", "s2"))
    sch = placed(s1={"10-100": "10-100 A"})  # the room is 10 / 10 with s1 in it
    assert V.check_placement(ds, sch, "s1", "10-100 B").ok
    assert V.check_placement(ds, sch, "s2", "10-100 B").codes == (V.OVER_ROOM,)
    # the caller's own loads and week read the same as the ones built here
    v = V.check_placement(ds, sch, "s1", "10-100 B", occ=Occupancy(ds), load=V.section_loads(ds, sch),
                          week=sch.student_sections("s1"))
    assert v.ok


# --- locks and exemptions ---------------------------------------------------------------------------------------------

def test_a_locked_placement_is_not_moved_unless_the_caller_owns_the_lock():
    ds = D(S("10-100", "A"), S("10-100", "B", days="TR"))
    sch = placed(s1={"10-100": "10-100 A"})
    sch.locked.add(("s1", "10-100"))
    assert V.locked(sch, "s1", "10-100") and not V.locked(sch, "s1", "20-200")
    v = V.check_placement(ds, sch, "s1", "10-100 B")
    assert v.codes == (V.LOCKED,) and v.reasons[0].keys == ("10-100 B", "10-100 A")
    mine = V.check_placement(ds, sch, "s1", "10-100 B", policy=V.staff_policy())
    assert mine.ok and mine.note_codes == (V.LOCKED,)


def test_a_student_is_not_placed_in_a_course_they_are_exempt_from():
    """2026-11-09: a person's own move no longer overrides an exemption (the old "override exemption" is gone); the
    exemption is removed on Upload first. A move within the course places nobody new in it, so it is not refused."""
    ds = D(S("10-100", "A"), S("10-100", "B", days="TR"), S("20-200", "A", days="TR"), exemptions={"s1": {"10-100"}})
    assert V.exempt(ds, "s1", "10-100") and not V.exempt(ds, "s1", "20-200")
    assert V.check_placement(ds, Schedule(), "s1", "10-100 A").codes == (V.EXEMPT,)
    assert V.check_placement(ds, Schedule(), "s1", "20-200 A").ok
    hand = V.check_placement(ds, Schedule(), "s1", "10-100 A", policy=V.staff_policy(confirm_over=True))
    assert hand.codes == (V.EXEMPT,)
    assert hand.reasons[0].detail == "s1 is exempt from 10-100 this term, so it can't be placed there. Remove the exemption on Upload first."
    assert V.check_placement(ds, placed(s1={"10-100": "10-100 A"}), "s1", "10-100 B", policy=V.staff_policy()).ok


def test_a_master_exempt_mark_blocks_like_an_uploaded_exemption():
    ds = D(S("10-100", "A"))
    ds.placements = {"s1": {"course_10-100": "EXEMPT"}}
    assert V.exempt(ds, "s1", "10-100")
    assert V.check_placement(ds, Schedule(), "s1", "10-100 A", policy=V.staff_policy()).codes == (V.EXEMPT,)


def test_every_reason_is_returned_not_only_the_first():
    ds = D(S("10-100", "A"), S("20-200", "A", cap=1, enrolled=1), S("20-200", "B", days="TR"), S("30-300", "A"),
           exemptions={"s1": {"30-300"}})
    sch = placed(s1={"10-100": "10-100 A", "20-200": "20-200 B"})
    sch.locked.add(("s1", "20-200"))
    assert V.check_placement(ds, sch, "s1", "20-200 A").codes == (V.LOCKED, V.CLASH_MON_THU, V.OVER_MAX)
    assert V.check_placement(ds, sch, "s1", "30-300 A").codes == (V.EXEMPT, V.CLASH_MON_THU)


# --- one of, never two (2026-11-20, the build plan 3.6) ---------------------------------------------------------------

def _stats(program="P", cores=("90-707", "90-711", "90-777"), marks=None):
    """s1 in `program` (curriculum `cores`), the term's stats set 90-707 / 90-711 / 90-777, each with a section."""
    from scheduler.models import PlacementGroup

    secs = [S("90-707", "A"), S("90-711", "A", days="TR"), S("90-777", "A1", days="F")]
    ds = Dataset({s.key: s for s in secs}, {"s1": Student("s1", program)}, {program: Program(program, list(cores))}, {},
                 placement_groups=[PlacementGroup("stats", ("90-707", "90-711", "90-777"))])
    if marks:
        ds.placements = {"s1": {f"course_{c}": v for c, v in marks.items()}}
    return ds


SWITCH = ("s1 already takes 90-711 (90-711 A). 90-707, 90-711 and 90-777 are one requirement, so a student takes one of "
          "them, not two. To switch, drop 90-711 and add 90-707 in one change.")


def test_a_second_course_of_one_either_or_set_is_refused_and_no_policy_waives_it():
    ds = _stats()
    sch = placed(s1={"90-711": "90-711 A"})
    v = V.check_placement(ds, sch, "s1", "90-707 A")
    assert v.codes == (V.SECOND_ALTERNATIVE,)
    assert v.reasons[0].keys == ("90-707 A", "90-711 A") and v.reasons[0].detail == SWITCH
    assert V.check_placement(ds, sch, "s1", "90-707 A", policy=V.staff_policy(True, True)).codes == (V.SECOND_ALTERNATIVE,)
    assert V.held_alternative(ds, "s1", "90-707", {"90-711": "90-711 A"}) == ("90-711", "90-711 A",
                                                                             ("90-707", "90-711", "90-777"))
    # a move within the held course places nobody in a second course
    ds.sections["90-711 B"] = S("90-711", "B", days="MW", start=900, end=980)
    assert V.check_placement(ds, sch, "s1", "90-711 B", policy=V.staff_policy()).ok
    # the switch: the held course dropped first, then the add passes
    assert V.check_placement(ds, Schedule(), "s1", "90-707 A").ok


def test_a_set_that_does_not_apply_to_the_student_gives_no_reason():
    # the program lists one member only and no mark crosses inside the set (MS-DA with its own 90-711 letter)
    ds = _stats("MS-DA", ("90-777",), marks={"90-711": "90-711"})
    assert V.check_placement(ds, placed(s1={"90-711": "90-711 A"}), "s1", "90-777 A1").ok
    # an answered "the Curriculum map lists one course, the sheet another" question writes a cross: the set applies
    crossed = _stats("MS-DA", ("90-777",), marks={"90-777": "90-711"})
    assert V.check_placement(crossed, placed(s1={"90-711": "90-711 A"}), "s1", "90-777 A1").codes == (V.SECOND_ALTERNATIVE,)


def test_second_alternative_pairs_lists_every_student_in_two_courses_of_one_set():
    ds = _stats()
    ds.students["s2"] = Student("s2", "P")
    sch = placed(s1={"90-711": "90-711 A", "90-777": "90-777 A1"}, s2={"90-707": "90-707 A"})
    assert V.second_alternative_pairs(ds, sch) == [("s1", ("90-711", "90-777"), ("90-711 A", "90-777 A1"))]
    assert V.second_alternative_pairs(_stats("MS-DA", ("90-777",)), sch) == []


# --- the whole schedule -----------------------------------------------------------------------------------------------

def test_check_schedule_stops_at_rows_it_cannot_read():
    ds = D(S("10-100", "A"), S("20-200", "A"))
    sch = Schedule({("ghost", "10-100"): "10-100 A", ("s1", "10-100"): "10-100 Z", ("s1", "20-200"): "10-100 A"})
    v = V.check_schedule(ds, sch)
    assert v.codes == (V.UNKNOWN_STUDENT, V.UNKNOWN_SECTION, V.WRONG_COURSE) and not v.notes
    assert [r.detail for r in v.reasons] == ["ghost: unknown student", "s1: unknown section 10-100 Z",
                                             "s1: section 10-100 A is not a section of 20-200"]
    assert validate_schedule(ds, sch) == [r.detail for r in v.reasons]  # the old entry point reads the same list


def test_check_schedule_reports_clashes_over_seats_and_the_permitted_things_as_notes():
    ds = D(S("10-100", "A"), S("20-200", "A"), S("30-300", "A", days="F"), S("40-400", "A", days="F"),
           S("50-500", "A", days=""), S("60-600", "A", days="TR", cap=1), students=("s1", "s2", "s3"))
    sch = placed(s1={"10-100": "10-100 A", "20-200": "20-200 A"},
                 s2={"30-300": "30-300 A", "40-400": "40-400 A", "50-500": "50-500 A", "60-600": "60-600 A"},
                 s3={"60-600": "60-600 A"})
    v = V.check_schedule(ds, sch)
    assert v.codes == (V.CLASH_MON_THU, V.OVER_MAX) and v.note_codes == (V.FRIDAY_OVERLAP, V.TIME_TBA)
    assert [(r.andrew_id, r.keys) for r in v.reasons if r.code == V.CLASH_MON_THU] == [("s1", ("10-100 A", "20-200 A"))]
    assert [r.keys for r in v.reasons if r.code == V.OVER_MAX] == [("60-600 A",)]
    assert V.clash_pairs(ds, sch) == hard_conflicts(ds, sch) == [("s1", "10-100 A", "20-200 A")]
    assert V.friday_pairs(ds, sch) == friday_overlaps(ds, sch) == [("s2", "30-300 A", "40-400 A")]
    # an allowed over-seat becomes a note; a clash never does
    allowed = V.check_schedule(ds, sch, policy=V.Policy(allow_over_capacity=True))
    assert allowed.codes == (V.CLASH_MON_THU,) and V.OVER_MAX in allowed.note_codes


def test_check_schedule_names_the_room_when_a_shared_room_is_past_its_seats():
    a = S("10-100", "A", cap=6, room="HBH 1002", room_cap=10)
    b = S("20-200", "A", cap=6, room="HBH 1002", room_cap=10)
    ds = D(a, b, students=tuple(f"s{i}" for i in range(11)))
    sch = Schedule({(f"s{i}", "10-100"): a.key for i in range(6)} | {(f"s{i}", "20-200"): b.key for i in range(6, 11)})
    v = V.check_schedule(ds, sch)
    assert v.codes == (V.OVER_ROOM,) and {r.keys for r in v.reasons} == {(a.key, b.key), (b.key, a.key)}


def test_a_clean_schedule_passes_with_nothing_to_say():
    ds = D(S("10-100", "A", cap=5), S("20-200", "A", days="TR", cap=5))
    sch = placed(s1={"10-100": "10-100 A", "20-200": "20-200 A"})
    v = V.check_schedule(ds, sch)
    assert v.ok and not v.notes and validate_schedule(ds, sch) == []


# --- no second copy of a rule -----------------------------------------------------------------------------------------

def test_no_other_module_keeps_its_own_copy_of_a_rule():
    """The time rule lives in models.Section and is called through the validator; the seat test is Occupancy's and is
    called through the validator. A new caller reaching past it would be a second copy of the rule."""
    time_rule = re.compile(r"\.(conflicts_with|friday_overlap_with)\(")
    seat_rule = re.compile(r"(?<!validator)\.has_seat\(")
    offenders = []
    for path in sorted((ROOT / "scheduler").glob("*.py")):
        text = path.read_text(encoding="utf-8")
        if path.name not in ("models.py", "validator.py") and time_rule.search(text):
            offenders.append(f"{path.name}: time rule")
        if path.name not in ("occupancy.py", "validator.py") and seat_rule.search(text):
            offenders.append(f"{path.name}: seat rule")
    assert offenders == []


# --- the hand move's seat refusal is the validator's ------------------------------------------------------------------

def _random_term(rng):
    rooms = [("", 0), ("R1", rng.choice([0, 6, 8, 12])), ("R2", rng.choice([5, 9])), ("TBA", 0)]
    secs = []
    for c in range(3):
        for s in "AB":
            room, seats = rng.choice(rooms)
            cap = rng.choice([0, 2, 3, 5, 8])
            limit = min(cap, seats) if cap and seats else cap
            days, start = rng.choice([("MW", 540), ("MW", 540), ("TR", 540), ("F", 540), ("", 0)])
            sec = Section(f"{c + 1}0-100", s, mini=rng.choice(["F", "F", "1", "2"]),
                          meetings=[Meeting(days, start, start + 80, room, seats)] if days else [], capacity=limit,
                          enrolled=rng.randrange(0, 4), room=room, room_capacity=seats, max_enrollment=cap)
            secs.append(sec)
    students = [f"s{i}" for i in range(8)]
    ds = D(*secs, students=students)
    sch = Schedule()
    for aid in students:
        for course in ("10-100", "20-100", "30-100"):
            if rng.random() < 0.6:
                sch.assignments[(aid, course)] = f"{course} {rng.choice('AB')}"
    return ds, sch


def test_the_hand_move_asks_for_a_confirmation_exactly_where_the_old_formula_did():
    """webapi.op_apply_move refused a seat when the previewed load after the move was past the binding limit. It now
    asks the validator. Over many small random terms (shared rooms, unknown rooms, no max, minis, TBA) the two agree
    for every student, course and target."""
    rng = random.Random(20261109)
    checked = refused = 0
    for _ in range(150):
        ds, sch = _random_term(rng)
        for aid in ds.students:
            for key, sec in ds.sections.items():
                pv = preview_move(ds, sch, aid, sec.course, key)
                old = bool(pv.from_section != key and pv.to_capacity and pv.to_load_after > pv.to_capacity)
                v = V.check_placement(ds, sch, aid, key, course=sec.course, policy=V.staff_policy())
                new = bool({V.OVER_MAX, V.OVER_ROOM} & set(v.codes))
                assert old == new, (aid, key, pv, v)
                # and the clash answer is the rule itself (Section.conflicts_with over the student's other courses),
                # which is also what the preview shows
                want = sorted(k for c, k in sch.student_sections(aid).items()
                              if c != sec.course and sec.conflicts_with(ds.sections[k]))
                assert sorted(v.keys(V.CLASH_MON_THU)) == want == sorted(pv.conflicts), (aid, key)
                checked += 1
                refused += new
    assert checked > 5000 and 100 < refused < checked


def test_the_apply_move_op_refuses_then_takes_a_confirmed_seat_past_the_max():
    ds = D(S("10-100", "A", cap=1, enrolled=1), S("10-100", "B", days="TR", cap=5))
    sch = placed(s1={"10-100": "10-100 B"})
    body = {"op": "apply_move", "dataset": dataset_to_json(ds), "schedule": schedule_to_json(sch), "andrew_id": "s1",
            "course": "10-100", "to": "10-100 A"}
    with pytest.raises(PayloadError, match="over its max"):
        dispatch(body)
    assert dispatch({**body, "confirm_over_capacity": True})["to"] == "10-100 A"


def test_a_room_confirm_is_its_own_flag_off_by_default():
    """2026-11-19 (build plan 8.2): a person's policy can allow a seat past a room's seats, by its own flag. It is off
    by default and confirming a section max never sets it. 2026-11-20: the move op passes it when the person confirmed
    the room (`confirm_over_room`)."""
    full = D(S("10-100", "A", cap=4, enrolled=9, room="HBH 1002", room_cap=9))  # nine in nine seats
    assert V.staff_policy().allow_over_room is False
    assert V.staff_policy(confirm_over=True).allow_over_room is False
    assert V.staff_policy(confirm_room=True) == V.Policy(allow_locked=True, allow_over_room=True)
    assert V.STRICT.allow_over_room is False
    for policy in (V.staff_policy(), V.staff_policy(confirm_over=True), V.STRICT):
        refused = V.check_placement(full, Schedule(), "s1", "10-100 A", policy=policy)
        assert refused.codes == (V.OVER_ROOM,) and not refused.ok
    ok = V.check_placement(full, Schedule(), "s1", "10-100 A", policy=V.staff_policy(confirm_room=True))
    assert ok.ok and ok.codes == () and ok.note_codes == (V.OVER_ROOM,), "allowed, and still returned as a note"
    # a room confirm never waives a section max ...
    roomy = D(S("10-100", "A", cap=4, enrolled=4, room="HBH 1002", room_cap=9))  # the max is full, the room has seats
    assert V.check_placement(roomy, Schedule(), "s1", "10-100 A", policy=V.staff_policy(confirm_room=True)).codes == (V.OVER_MAX,)
    # ... nor a clash
    clashing = D(S("10-100", "A", cap=4, enrolled=9, room="HBH 1002", room_cap=9), S("20-200", "A", days="M", start=600, end=680))
    v = V.check_placement(clashing, placed(s1={"20-200": "20-200 A"}), "s1", "10-100 A", policy=V.staff_policy(confirm_room=True))
    assert v.codes == (V.CLASH_MON_THU,) and v.note_codes == (V.OVER_ROOM,)
    # the apply_move op passes it, and only it: the section-max flag alone still stops at a full room
    ds = D(S("10-100", "A", cap=4, enrolled=4, room="HBH 1002", room_cap=4), S("10-100", "B", days="TR", cap=5))
    body = {"op": "apply_move", "dataset": dataset_to_json(ds), "schedule": schedule_to_json(placed(s1={"10-100": "10-100 B"})),
            "andrew_id": "s1", "course": "10-100", "to": "10-100 A", "confirm_over_capacity": True}
    with pytest.raises(PayloadError, match=r"10-100 A has no seat left in its room \(4 / 4 seats in HBH 1002\)"):
        dispatch(body)
    assert dispatch({**body, "confirm_over_capacity": False, "confirm_over_room": True})["to"] == "10-100 A"


def test_the_apply_move_op_takes_a_seat_past_the_room_only_with_the_rooms_own_confirmation():
    """2026-11-20 (re-pinned once; build plan 8.2 and 10: the office can approve an overage, shown before the save).
    Before, 2026-11-09: a room with no seat left was refused confirmed or not. Now the section-max confirmation still
    never answers for a room, the room's own confirmation does, and the preview shows the room and its numbers on the
    section, as a warning a person may pick and never as the best fit."""
    ds = D(S("10-100", "A", cap=4, enrolled=4, room="HBH 1002", room_cap=4), S("10-100", "B", days="TR", cap=5))
    sch = placed(s1={"10-100": "10-100 B"})
    body = {"op": "apply_move", "dataset": dataset_to_json(ds), "schedule": schedule_to_json(sch), "andrew_id": "s1",
            "course": "10-100", "to": "10-100 A"}
    for confirm in (False, True):
        with pytest.raises(PayloadError) as e:
            dispatch({**body, "confirm_over_capacity": confirm})
        assert str(e.value) == ("10-100 A has no seat left in its room (4 / 4 seats in HBH 1002). "
                                "Confirm that you want to go past the room's seats.")
    pv = dispatch({**body, "op": "preview_move"})
    a = next(c for c in pv["candidates"] if c["section_key"] == "10-100 A")
    assert a["room_full"] and a["verdict"] == "warn" and a["notes"][0] == "Room full (4 / 4 seats in HBH 1002)"
    assert pv["best"] != "10-100 A" and "Best fit" not in a["notes"]
    # the room's own confirmation: saved, with or without the section-max flag (the room names the seat that ran out)
    for over in (False, True):
        out = dispatch({**body, "confirm_over_capacity": over, "confirm_over_room": True})
        assert out["to"] == "10-100 A" and any(r[:3] == ["s1", "10-100", "10-100 A"] for r in out["assignments"])
    # the room confirm never answers for a section max inside a roomy room
    roomy = D(S("10-100", "A", cap=4, enrolled=4, room="HBH 1002", room_cap=9), S("10-100", "B", days="TR", cap=5))
    with pytest.raises(PayloadError, match="over its max"):
        dispatch({**body, "dataset": dataset_to_json(roomy), "confirm_over_room": True})


def test_a_room_confirm_never_passes_a_clash_or_an_exempt_course_on_the_move_op():
    """2026-11-20: `confirm_over_room` answers for the room and for nothing else."""
    clashing = D(S("10-100", "A", cap=4, enrolled=4, room="HBH 1002", room_cap=4), S("10-100", "B", days="TR", cap=5),
                 S("20-200", "A", days="M", start=600, end=680))
    assignments, unplaced = schedule_to_json(placed(s1={"10-100": "10-100 B", "20-200": "20-200 A"}))
    body = {"op": "apply_move", "dataset": dataset_to_json(clashing), "assignments": assignments, "unplaced": unplaced,
            "andrew_id": "s1", "course": "10-100", "to": "10-100 A", "confirm_over_capacity": True, "confirm_over_room": True}
    with pytest.raises(PayloadError, match="10-100 A conflicts with 20-200 A"):
        dispatch(body)
    # the same move with the clashing course gone is the room's question alone, and the confirmation answers it
    free = schedule_to_json(placed(s1={"10-100": "10-100 B"}))
    assert dispatch({**body, "assignments": free[0], "unplaced": free[1]})["to"] == "10-100 A"
    exempt = D(S("10-100", "A", cap=4, enrolled=4, room="HBH 1002", room_cap=4), exemptions={"s1": {"10-100"}})
    with pytest.raises(PayloadError, match="s1 is exempt from 10-100 this term"):
        dispatch({"op": "apply_move", "dataset": dataset_to_json(exempt), "schedule": schedule_to_json(Schedule()),
                  "andrew_id": "s1", "course": "10-100", "to": "10-100 A", "confirm_over_capacity": True,
                  "confirm_over_room": True})


def test_the_apply_move_op_takes_a_confirmed_move_within_a_room_already_past_its_seats():
    """Review finding (2026-11-09): A and B share HBH 1002 (4 seats) at one moment and hold 5. Moving s1 from B to A
    leaves 5 there, so the room does not grow: the save gate (validator.ts roomPushes) allows it once the max is
    confirmed, and the move op now does too. Into the room from another moment it is still refused."""
    ds = D(S("10-100", "A", cap=10, enrolled=2, room="HBH 1002", room_cap=4),
           S("10-100", "B", cap=10, enrolled=2, room="HBH 1002", room_cap=4), S("10-100", "C", days="TR", cap=10),
           students=("s1", "s2"))
    sch = placed(s1={"10-100": "10-100 B"}, s2={"10-100": "10-100 C"})
    v = V.check_placement(ds, sch, "s1", "10-100 A", policy=V.staff_policy(confirm_over=True))
    assert v.ok and v.note_codes == (V.OVER_MAX,)
    assignments, unplaced = schedule_to_json(sch)
    body = {"op": "apply_move", "dataset": dataset_to_json(ds), "assignments": assignments, "unplaced": unplaced,
            "andrew_id": "s1", "course": "10-100", "to": "10-100 A", "confirm_over_capacity": True}
    assert any(r[:3] == ["s1", "10-100", "10-100 A"] for r in dispatch(body)["assignments"])
    with pytest.raises(PayloadError, match="has no seat left in its room"):
        dispatch({**body, "andrew_id": "s2"})
    other = V.check_placement(ds, sch, "s2", "10-100 A", policy=V.staff_policy(confirm_over=True))
    assert other.codes == (V.OVER_ROOM,)


def test_the_apply_move_op_refuses_an_exempt_course():
    ds = D(S("10-100", "A", cap=5), exemptions={"s1": {"10-100"}})
    body = {"op": "apply_move", "dataset": dataset_to_json(ds), "schedule": schedule_to_json(Schedule()),
            "andrew_id": "s1", "course": "10-100", "to": "10-100 A"}
    with pytest.raises(PayloadError, match="s1 is exempt from 10-100 this term"):
        dispatch(body)


# --- parity with the engine on the live term --------------------------------------------------------------------------

setb = pytest.mark.skipif(not (FIXTURES / "Master_F26_synthetic_SetB.xlsx").exists(), reason="Set B fixtures absent")


@pytest.fixture(scope="module")
def term():
    import live_setb as L

    ds, _notes, base = L.build_dataset(FIXTURES)
    return ds, base


def _as_the_engine_read_it(ds, sch):
    """An Occupancy with the build's room raises put back (Schedule.room_ceilings is the build's own record)."""
    occ = Occupancy(ds)
    office = {k: load for k, (_seats, load) in sch.room_ceilings.items()}
    occ.raise_to_room(ds, {**{k: s.enrolled for k, s in ds.sections.items()}, **office})
    return occ


@setb
# re-pinned 2026-11-10 (PR 2): the second case was the "Allow seats over the max" build (3,788 / 1, 46 Friday overlaps,
# seats past rooms); the switch is gone, so its flag is passed as an old client would and the build is the plain one.
# Re-pinned 2026-11-11 (PR 4b-1): the engine no longer moves rooms on its own, so the build is given Erin's decisions
# (every recommendation accepted, the Build page's one click). From 2026-11-11 to 2026-11-20 the fire limit kept HBH
# A301's Friday block at its 150 seats (13 of 94-804 B1's Master rows left out: 3,767 / 22, no room past its seats).
# Re-pinned 2026-11-20 (the owner's decision: a build keeps the office's placements): 3,780 / 9 again, and that one
# room is past its seats on the Master rows alone, 163 / 150. Re-pinned 2026-11-20 (the exemptions slice): the 19 MS-DA
# 90-711 letters are a question on Upload, answered "they take 90-777" in live_setb.build_dataset, so they are not
# seeded: 3,761 / 9 and 36 Friday overlaps (tests/test_live_setb.py has both answers). 2026-11-20, later (the owner:
# past a room only the Master sheet's own placements and rows saved with the room confirmed are kept): the seed is passed
# as the Master sheet's own (room_keep.protected_pairs), as the app does on a first build, so nothing here moved
@pytest.mark.parametrize("allow, placed_n, left_n, fridays", [(False, 3761, 9, 36), (True, 3761, 9, 36)])
def test_the_engines_final_set_b_schedule_and_the_validator_agree(term, allow, placed_n, left_n, fridays):
    ds, base = term
    decisions = [d for r in room_check(ds, base).plan.recommendations for d in r.decisions()]
    # 2026-11-20 (the owner): the seed's locks are the Master sheet's own, so HBH A301 keeps them past its seats
    master = protected_pairs(base, [(a, c, k) for (a, c), k in base.assignments.items()], [])
    sch = run(ds, Settings.from_dict({"allow_over_capacity": allow}), base=base, decisions=decisions, keep_past_room=master)
    assert (len(sch.assignments), len(sch.unplaced)) == (placed_n, left_n)
    # the decisions moved meetings out of rooms the locked rows overfilled, so the schedule is read against the dataset
    # with those rooms, as the stored run is
    ds = sch.moved_dataset or ds
    # read with no room allowed past its seats, the validator names exactly the moment the Master rows overfill: HBH
    # A301's Friday block (its three sections, each with the room and the numbers), and nothing else
    strict = V.check_schedule(ds, sch, occ=_as_the_engine_read_it(ds, sch),
                              policy=V.Policy(allow_over_capacity=True, allow_over_room=False))
    room_reasons = [r for r in strict.reasons if r.code == V.OVER_ROOM]
    assert not strict.ok and room_reasons and {r.code for r in strict.reasons} == {V.OVER_ROOM}
    assert {k for r in room_reasons for k in r.keys} == {"90-710 A", "90-710 B", "94-804 B1"}
    assert all("HBH A301" in r.detail and "163" in r.detail and "150" in r.detail for r in room_reasons)
    # read as the build left it (the office's own rows may be past a room; allow_over_room is needed again, as before
    # PR 4b-1): everything else is legal
    v = V.check_schedule(ds, sch, occ=_as_the_engine_read_it(ds, sch),
                         policy=V.Policy(allow_over_capacity=True, allow_over_room=True))
    # time: the validator and the engine's own figures are one answer
    assert V.CLASH_MON_THU not in v.codes and hard_conflicts(ds, sch) == [] and v.ok
    assert sum(r.code == V.FRIDAY_OVERLAP for r in v.notes) == len(friday_overlaps(ds, sch)) == fridays
    # 2026-11-20: 38, the kept Master rows of 93-861 A (95-796 Z1 is a Z section and takes nobody now)
    assert sum(r.code == V.TIME_TBA for r in v.notes) == len(unresolved_times(ds, sch)) == 38
    # every row the engine chose is a placement the validator calls legal for a caller that may not override a
    # clash: no engine row is refused for time, whatever the switch
    load = V.section_loads(ds, sch)
    engine_rows = [(pair, key) for pair, key in sch.assignments.items() if pair not in sch.locked]
    assert engine_rows
    for (aid, course), key in engine_rows:
        assert not V.clashing_keys(ds, ds.sections[key], sch.student_sections(aid)), (aid, key)
        assert not V.exempt(ds, aid, course), (aid, course)
    # seats: a section the engine added to is never past the room it was read against, whatever the old flag says
    occ = _as_the_engine_read_it(ds, sch)
    added = {key for _pair, key in engine_rows}
    over = {r.keys[0]: r for r in V.over_seats(ds, occ, load)}
    assert not (added & set(over)), sorted(added & set(over))


def test_a_room_refusal_names_the_moment_the_move_grows_not_a_full_room_it_leaves_too():
    """PR #135 review (Bugbot): s1 moves from 10-100 A to B. Monday/Wednesday both meet in HBH 1206, which is far past
    its seats, but the move adds nobody there; Tuesday/Thursday B meets alone in HBH 1002, full. The refusal names
    HBH 1002, the moment the move grows."""
    a = Section("10-100", "A", title="10-100", mini="F", meetings=[Meeting("MW", 540, 620, "HBH 1206", 10)],
                capacity=40, enrolled=20, max_enrollment=40)
    b = Section("10-100", "B", title="10-100", mini="F",
                meetings=[Meeting("MW", 540, 620, "HBH 1206", 10), Meeting("TR", 540, 620, "HBH 1002", 5)],
                capacity=40, enrolled=5, max_enrollment=40)
    ds = D(a, b)
    sch = placed(s1={"10-100": a.key})
    v = V.check_placement(ds, sch, "s1", b.key)
    assert v.codes == (V.OVER_ROOM,)
    assert "HBH 1002" in v.reasons[0].detail and "HBH 1206" not in v.reasons[0].detail
    assert "5 / 5" in v.reasons[0].detail
