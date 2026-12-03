"""The owner's rules (Parth): a room past its seats at one moment is RECOMMENDED a move to a free room that fits, and
only Erin's accepted decisions move a room (scheduler/room_moves.py; PR 4b-1, 2026-11-11: the engine moved rooms on its
own from 2026-11-09, which broke "no silent automatic moves"); the build never adds a student to a room at or past its
seats, and it keeps the Master sheet's own placements and rows saved with the room confirmed where they are, also in
a room they fill past its seats (engine.py step 7); a course's students are spread as evenly as the rooms allow, the max being the planning target
(engine.proportional_targets, engine._rebalance). Set B's own figures are pinned in test_live_setb.py.

Re-pinned once on 2026-11-20 (the owner's decision after the 2026-11-17 meeting; build plan 8.2: the system shows an
overage and must not silently remove the office's existing placements to make the numbers fit). From 2026-11-11 a
"fire limit" took kept rows out of a room past its seats (transferred to another section, or left for a person), and
sixteen tests here pinned who it took and in what order. Each keeps its scenario and, passing its rows as the Master
sheet's own (as_master), pins the outcome for protected rows: every protected row stays locked where it was,
Schedule.fire_limit is empty, the room is listed in Schedule.room_flags with its numbers, nobody new is in it, and the
run's note names it (kept_whole, over, kept_note below). The fire-limit tests further down pin the narrowed rule
(2026-11-20) for every other lock: it is moved to another section of the course with space, or left for a person."""
from __future__ import annotations

import hashlib
import hmac

from scheduler import audit_chain
from scheduler.engine import (BALANCE_BAND, FIRE_REASON, HELD_ALTERNATIVE, Settings, _rebalance, _State, proportional_targets,
                              room_check, run)
from scheduler.metrics import hard_conflicts
from scheduler.models import Dataset, Meeting, PlacementGroup, Program, Schedule, Section, Student
from scheduler.occupancy import Occupancy
from scheduler.room_keep import protected_pairs
from scheduler.room_moves import (APPLIES, DONE, NO_FIT, STALE, Decision, apply_decisions, decision_id, plan_room_moves,
                                  room_table, with_sheet_seats)
from scheduler.webapi import ROOM_CHECK_WARNING, dataset_to_json, dispatch, room_check_digest, schedule_to_json

MW930 = ("MW", 570, 650)


def section(course, letter, room, seats, max_, *meetings, mini="F", enrolled=0):
    """A section with a typed max in `room` (its seats), meeting at each (days, start, end[, own room, own seats])."""
    ms = [Meeting(m[0], m[1], m[2], *(m[3:] if len(m) > 3 else ())) for m in meetings]
    cap = min(max_, seats) if seats else max_
    return Section(course, letter, f"Course {course}", 12 if mini == "F" else 6, mini, ms, cap, enrolled, room, seats,
                   max_enrollment=max_)


def dataset(sections, students=(), programs=None, rooms=()):
    return Dataset({s.key: s for s in sections}, {a: Student(a, "P") for a in students},
                   programs or {"P": Program("P", [], 0, 0)}, {}, records_max=True, rooms=list(rooms))


def locked_in(sch: Schedule, key: str, ids):
    course = key.split()[0]
    for aid in ids:
        sch.assignments[(aid, course)] = key
        sch.locked.add((aid, course))


def ids(prefix, n):
    return [f"{prefix}{i:03d}" for i in range(n)]


def accepted(ds, plan, load):
    """The dataset with every recommendation of `plan` accepted (what Accept recommendations and build gives)."""
    return apply_decisions(ds, [d for r in plan.recommendations for d in r.decisions()], load)[0]


def moves(plan):
    return [(r.sections[0], r.to_room) for r in plan.recommendations]


def seed_of(base: Schedule) -> list[list[str]]:
    """Every row of the base as a Master seed row, as the app sends the dataset's stored masterSeed."""
    return [[a, c, k] for (a, c), k in sorted(base.assignments.items())]


def as_master(base: Schedule) -> frozenset[tuple[str, str]]:
    """2026-11-20 (the owner): the base's locks read as the Master sheet's own placements, the rows a room past its
    seats keeps (room_keep.protected_pairs). The tests below that pass it pin the #160 rule for those rows; the fire-limit
    tests further down pass nothing and pin what happens to every other lock."""
    return protected_pairs(base, seed_of(base), [])


def kept_whole(sch: Schedule, base: Schedule) -> bool:
    """2026-11-20: every locked row of the base (read as the Master sheet's own) is still locked in its section, and the
    build took nobody out."""
    assert all(sch.assignments.get(p) == base.assignments[p] and p in sch.locked for p in base.locked), "a kept row moved"
    assert sch.fire_limit == [] and sch.fire_outside == [], "the build takes nobody out of a room"
    return True


def over(sch: Schedule):
    """The rooms the result leaves past their seats: (room, students at that moment, seats)."""
    return [(f.room, f.students, f.seats) for f in sch.room_flags]


def kept_note(ds, base, **more):
    """The schedule op's answer and its one line about the rooms kept past their seats (webapi.kept_over_note)."""
    body = {"op": "schedule", "dataset": dataset_to_json(ds), "settings": {}, "locks": "keep", "master_seed": seed_of(base),
            **more}
    body["assignments"], body["unplaced"] = schedule_to_json(base)
    answer = dispatch(body)
    assert not [w for w in answer["warnings"] if w.startswith("Fire limit:") or w == ROOM_CHECK_WARNING]
    assert answer["fire_limit"] == [] and answer["fire_outside"] == []
    notes = [w for w in answer["warnings"] if "more students than" in w and "OVER ROOM" in w]
    assert len(notes) <= 1, "one line, however many rooms"
    return answer, (notes[0] if notes else None)


# ---------- rule A: room recommendations (report only) ----------

def test_the_class_needing_fewer_seats_is_recommended_the_smallest_room_that_fits_and_nothing_moves():
    """Set B's HBH 1206 in small: 42 + 54 in 60 seats. The smaller class (need 44) is recommended; of the free rooms
    with 44 seats the smallest (48, not 63 or 150). Re-pinned 2026-11-11 (PR 4b-1): this pinned the engine MOVING the
    meeting; now it is a recommendation on a scratch copy, and the dataset passed in, and every section in it, stay."""
    d1 = section("95-796", "D1", "HBH A301", 150, 44, ("F", 570, 650), MW930 + ("HBH 1206", 60), mini="1", enrolled=2)
    a = section("95-896", "A", "HBH 1206", 60, 45, MW930)
    rooms = [("HBH 1005", 48), ("HBH 1002", 63), ("HBH 1004", 30)]
    ds = dataset([d1, a], ids("d", 40) + ids("a", 54), rooms=rooms)
    load = {"95-796 D1": 42, "95-896 A": 54}
    plan = plan_room_moves(ds, load)
    [r] = plan.recommendations
    assert (r.sections, r.from_room, r.to_room, r.to_seats, r.need, r.students, r.clears) == (
        ["95-796 D1"], "HBH 1206", "HBH 1005", 48, 44, 96, True)
    assert r.alternatives == (("HBH 1002", 63), ("HBH A301", 150)), "the other rooms that fit, best first (not 30 seats)"
    assert r.id == decision_id("95-796 D1", "MW", 570, 650, "1", "HBH 1206") == "95-796 D1|MW|570|650|1|HBH1206"
    assert not plan.flags and ds.sections["95-796 D1"].meetings[1].room == "HBH 1206", "the input is never changed"
    # accepting it: per meeting, the Friday meeting and the section's own room stay
    m = accepted(ds, plan, load).sections["95-796 D1"]
    assert [(x.days, x.start, x.end, x.room) for x in m.meetings] == [("F", 570, 650, ""), ("MW", 570, 650, "HBH 1005")]
    assert m.room == "HBH A301" and m.capacity == 44
    assert r.words() == ("Move 95-796 D1's MW 9:30AM-10:50AM (Mini 1) meeting from HBH 1206 to HBH 1005 (48 seats): 96 "
                         "students meet in HBH 1206 then (95-796 D1 42, 95-896 A 54) and it has 60 seats; HBH 1005 has "
                         "room for this class's 44.")
    [d] = r.decisions()
    assert d == Decision("95-796 D1", "MW", 570, 650, "1", "HBH 1206", "HBH 1005") and d.id == r.id


def test_the_larger_class_is_recommended_when_only_it_fits_and_its_section_room_follows_its_only_meeting():
    """No free room holds the smaller class's need at that moment, one holds the larger: the larger is recommended.
    Its only meeting was in the section's own room, so accepting it moves that room too and the limit is worked out
    from the new seats (re-pinned 2026-11-14: read on the dataset accepting it gives, apply_decisions, never on the
    dataset passed in)."""
    small = section("10-100", "A", "R 1", 60, 40, MW930)
    big = section("20-200", "A", "R 1", 60, 50, MW930)
    busy = section("30-300", "A", "R 2", 80, 30, MW930)  # R 2 has 80 - 30 = 50 free then
    ds = dataset([small, big, busy])
    load = {"10-100 A": 30, "20-200 A": 45, "30-300 A": 30}
    # the needs are 40 (small's max) and 50 (big's): R 2 has 50 free, so both fit and the smaller is recommended
    assert moves(plan_room_moves(ds, load)) == [("10-100 A", "R 2")]
    # a smaller class that needs 56 (its max) fits no room; the larger one's 50 fits R 3 (55 seats), not R 4 (45)
    small = section("10-100", "A", "R 1", 60, 56, MW930)
    ds = dataset([small, big, busy], rooms=[("R 3", 55), ("R 4", 45)])
    load = {"10-100 A": 30, "20-200 A": 45, "30-300 A": 30}
    plan = plan_room_moves(ds, load)
    assert [(r.sections[0], r.to_room, r.need) for r in plan.recommendations] == [("20-200 A", "R 3", 50)] and not plan.flags
    b = accepted(ds, plan, load).sections["20-200 A"]
    assert b.room == "R 3" and b.room_capacity == 55 and b.capacity == 50 and b.meetings[0].room == "R 3"
    assert ds.sections["20-200 A"].room == "R 1"


def test_a_room_tie_goes_to_the_same_building_then_to_name_order():
    a = section("10-100", "A", "HBH 1", 40, 30, MW930)
    b = section("20-200", "A", "HBH 1", 40, 30, MW930)
    ds = dataset([a, b], rooms=[("WEH 9", 35), ("HBH 7", 35), ("HBH 5", 35), ("HBH 9", 50)])
    assert moves(plan_room_moves(ds, {"10-100 A": 25, "20-200 A": 25})) == [("10-100 A", "HBH 5")]
    ds = dataset([a, b], rooms=[("WEH 9", 35), ("HBH 9", 36)])  # the smallest room wins over the same building
    assert [r.to_room for r in plan_room_moves(ds, {"10-100 A": 25, "20-200 A": 25}).recommendations] == ["WEH 9"]


def test_a_move_that_clears_the_overage_comes_before_the_class_that_needs_fewer_seats():
    """PR 4b-1 (pinned, the plan's EGM review): the order from before, with one rule first: prefer a move that clears
    the overage (the room is within its seats at that moment once the class is out). When both clear, the class that
    needs fewer seats; when the smaller one leaves the room still over, the one that clears goes first."""
    a = section("10-100", "A", "R 1", 70, 40, MW930)
    b = section("20-200", "A", "R 1", 70, 30, MW930)
    c = section("30-300", "A", "R 1", 70, 20, MW930)
    ds = dataset([a, b, c], rooms=[("R 2", 80)])
    # 40 + 30 + 8 = 78 in 70: moving 30-300 A (need 20) leaves 70 (clears); moving 20-200 A (need 30) leaves 48 (clears)
    plan = plan_room_moves(ds, {"10-100 A": 40, "20-200 A": 30, "30-300 A": 8})
    assert moves(plan) == [("30-300 A", "R 2")] and plan.recommendations[0].clears, "both clear: the smaller need"
    # 40 + 30 + 5 = 75 in 64: moving 30-300 A leaves 70 (still over), moving 20-200 A leaves 45: 20-200 A, although
    # 30-300 A needs fewer seats (the old order would recommend it and then a second move)
    ds = dataset([section("10-100", "A", "R 1", 64, 40, MW930), section("20-200", "A", "R 1", 64, 30, MW930),
                  section("30-300", "A", "R 1", 64, 20, MW930)], rooms=[("R 2", 80)])
    plan = plan_room_moves(ds, {"10-100 A": 40, "20-200 A": 30, "30-300 A": 5})
    assert [(r.sections[0], r.clears) for r in plan.recommendations] == [("20-200 A", True)]


def test_a_room_counts_its_classes_at_their_full_need_and_every_moment_of_the_meeting():
    """A room with 70 seats and a class of 10 students but a max of 40 there leaves 30, not 60: a move never takes seats
    a partner may still fill. A class there for only the second half of the meeting counts too, Friday included."""
    a = section("10-100", "A", "R 1", 40, 30, ("MWF", 570, 650))
    b = section("20-200", "A", "R 1", 40, 30, ("MWF", 570, 650))
    partner = section("30-300", "A", "R 2", 70, 40, ("F", 600, 700))  # Friday from 10:00, inside the meeting
    roomy = section("40-400", "A", "R 3", 64, 30, ("T", 570, 650))  # R 3 is free on MWF
    ds = dataset([a, b, partner, roomy])
    load = {"10-100 A": 25, "20-200 A": 25, "30-300 A": 10, "40-400 A": 0}
    assert moves(plan_room_moves(ds, load)) == [("10-100 A", "R 3")], "R 2 is busy at 10:00 on Friday"


def test_mini_1_and_mini_2_never_meet_at_once_and_a_full_semester_class_needs_both_halves():
    """Parth (2026-11-11): Mini 1 and Mini 2 at the same clock time never overlap; a full-semester section meets in
    both halves, so a room it moves to must be free in both. R 2 (50 seats) holds a Mini 2 class of 45 at that time: a
    Mini 1 class needing 40 may go there (its half is free), a full-semester one may not; R 3, free in both halves, is
    the full-semester class's room."""
    m1 = section("10-100", "A1", "R 1", 60, 40, MW930, mini="1")
    full = section("20-200", "A", "R 1", 60, 40, MW930)
    busy2 = section("30-300", "A2", "R 2", 50, 45, MW930, mini="2")
    ds = dataset([m1, full, busy2], rooms=[("R 3", 55)])
    plan = plan_room_moves(ds, {"10-100 A1": 35, "20-200 A": 35, "30-300 A2": 45})
    [r] = plan.recommendations
    assert (r.sections, r.to_room, r.alternatives) == (["10-100 A1"], "R 2", (("R 3", 55),)), "R 2's Mini 2 class is no partner"
    # the Mini 1 class too big for any room: the full-semester class is the one to move, and R 2 is busy in Mini 2
    ds = dataset([section("10-100", "A1", "R 1", 60, 56, MW930, mini="1"), full, busy2], rooms=[("R 3", 41)])
    [r] = plan_room_moves(ds, {"10-100 A1": 35, "20-200 A": 35, "30-300 A2": 45}).recommendations
    assert (r.sections, r.to_room, r.alternatives) == (["20-200 A"], "R 3", ())


def test_sections_of_one_course_meeting_together_move_as_one_unit_and_two_courses_never_do():
    """PR 4b-1 (the plan's correction 1): sections of the SAME course meeting together in one room at the same times
    are one unit, moved whole with their needs added; two courses in one room at once (an over-full room) never are."""
    a = section("90-710", "A", "R 1", 100, 45, ("F", 660, 740))
    b = section("90-710", "B", "R 1", 100, 45, ("F", 660, 740))
    other = section("94-804", "B1", "R 1", 100, 40, ("F", 660, 740), mini="1")
    ds = dataset([a, b, other], rooms=[("R 2", 95), ("R 3", 100)])
    plan = plan_room_moves(ds, {"90-710 A": 45, "90-710 B": 45, "94-804 B1": 30})
    # 120 in 100: 94-804 B1 alone (need 40) clears it and needs fewer than the unit (90): it is the one
    assert [(r.sections, r.to_room) for r in plan.recommendations] == [(["94-804 B1"], "R 2")]
    # with 94-804 B1 needing more than R 2 or R 3 can hold beside nothing... make it 120: only the unit can move
    ds = dataset([a, b, section("94-804", "B1", "R 1", 100, 120, ("F", 660, 740), mini="1")], rooms=[("R 2", 95)])
    [r] = plan_room_moves(ds, {"90-710 A": 45, "90-710 B": 45, "94-804 B1": 30}).recommendations
    assert (r.sections, r.need, r.to_room) == (["90-710 A", "90-710 B"], 90, "R 2")
    assert [d.unit for d in r.decisions()] == [tuple(r.ids)] * 2 and len(r.ids) == 2
    assert r.words().startswith("Move 90-710 A and 90-710 B's shared F 11:00AM-12:20PM meeting from R 1 to R 2 (95 seats)")


def test_a_unit_partner_with_no_typed_max_is_a_problem_never_a_guess():
    """PR 4b-1 (the plan's correction 1): before the build there is no demand, so a partner with no typed max can't be
    sized: the room check says "set a max for X first" instead of recommending the unit."""
    a = section("90-710", "A", "R 1", 60, 45, ("F", 660, 740))
    b = Section("90-710", "B", "Course 90-710", 12, "F", [Meeting("F", 660, 740)], 60, 0, "R 1", 60)  # no typed max
    ds = dataset([a, b], rooms=[("R 2", 200)])
    plan = plan_room_moves(ds, {"90-710 A": 40, "90-710 B": 30})
    assert not plan.recommendations
    assert [(p.sections, p.missing) for p in plan.problems] == [(("90-710 A", "90-710 B"), ("90-710 B",))]
    assert "set a max for 90-710 B first (Rooms › Sections)" in plan.problems[0].words()


def test_no_room_fits_nothing_is_recommended_and_the_office_rows_stay_with_the_room_flagged():
    """Re-pinned 2026-11-20 (the owner's decision: the build keeps the office's placements). From 2026-11-11 this
    pinned the fire limit bringing HBH 1206 back to its 60 seats (24 transferred to 20-200 B, 12 of 10-100 A left for a
    person). Now, as before 2026-11-11, the room is left at 96 in 60 seats by the office's own locked rows: every one
    stays locked where it was, the room is flagged with its numbers, nothing is recommended (no room fits), and the
    build adds nobody to it: the five students who still need 20-200 go to B."""
    a = section("10-100", "A", "HBH 1206", 60, 44, MW930)
    b = section("20-200", "A", "HBH 1206", 60, 45, MW930)
    c = section("20-200", "B", "HBH 1", 30, 45, ("TR", 570, 650))
    remote = section("50-500", "A", "CMU REMOTE", 999, 999, ("T", 0, 30))
    progs = {"P": Program("P", ["20-200"], 12, 0), "Q": Program("Q", [], 0, 0)}
    ds = dataset([a, b, c, remote], ids("x", 5), progs, rooms=[("HBH 2", 40), ("ONLINE", 500)])
    ds.students.update({aid: Student(aid, "Q") for aid in ids("a", 42) + ids("b", 54)})  # the office's rows only
    base = Schedule()
    locked_in(base, "10-100 A", ids("a", 42))
    locked_in(base, "20-200 A", ids("b", 54))
    sch = run(ds, base=base, keep_past_room=as_master(base))
    assert not sch.room_recommendations and sch.moved_dataset is None, "no physical room has 44 free at that moment"
    assert [f.words() for f in sch.unfit_rooms] == [
        "HBH 1206, MW 9:30AM-10:50AM: 96 students in 60 seats (10-100 A 42, 20-200 A 54) and no free room with 44 seats "
        "at that time. Move a class to a larger room or lower a max."]
    counts = sch.section_counts()
    assert kept_whole(sch, base) and (counts["10-100 A"], counts["20-200 A"]) == (42, 54), "nobody taken out"
    assert over(sch) == [("HBH 1206", 96, 60)] and not sch.unplaced
    assert ("a000", "10-100") in sch.locked
    # the five students who still need 20-200 are never put into the full room: B (30 seats) takes them
    assert all(sch.assignments[(x, "20-200")] == "20-200 B" for x in ids("x", 5))
    assert "CMUREMOTE" not in room_table(ds) and "ONLINE" not in room_table(ds), "placeholders are never candidates"
    # the op says so to the admin, with the amount
    answer, note = kept_note(ds, base)
    assert note == (
        "1 room holds more students than it has seats. They are the Master sheet's own placements, rows a person saved "
        "with the room confirmed, students outside this build's programs or students enrolled before, so the build left "
        "them where they are and added nobody to this room: HBH 1206, MW 9:30AM-10:50AM: 96 students in 60 seats, 36 over (10-100 A 42, 20-200 A 54). It shows as OVER "
        "ROOM. Mark final will ask about it. To fix it, move a class to a larger room or move students to another "
        "section.")
    assert answer["kept_locked"] == 96 and answer["unfit_rooms"][0]["room"] == "HBH 1206"
    assert [(f["room"], f["students"], f["seats"]) for f in answer["room_flags"]] == [("HBH 1206", 96, 60)]


def test_nobody_is_taken_from_the_section_furthest_past_its_max_and_prior_enrollment_is_never_moved():
    """Re-pinned 2026-11-20. This pinned the fire limit's order (the section furthest past its own max first: B1, 65 of
    40; the movable students into B2, then by Andrew ID). Set B's own shape (HBH A301: 90-710 A 49 with 94-804 B1 65 in
    a 100-seat room here): now all 114 stay locked where the office put them, whether B2 has room or not, and the room
    is flagged at 114 in 100. A room its prior enrollment alone fills past its seats keeps them and is flagged, as
    before: nobody can move enrolled seats."""
    a = section("90-710", "A", "R 1", 100, 50, ("F", 660, 740))
    b1 = section("94-804", "B1", "R 1", 100, 40, ("F", 660, 740), mini="1")
    b2 = section("94-804", "B2", "R 2", 40, 40, ("M", 660, 740), mini="1")
    progs = {"Q": Program("Q", [], 0, 0)}
    ds = dataset([a, b1, b2], (), progs)
    ds.students.update({aid: Student(aid, "Q") for aid in ids("a", 49) + ids("z", 65)})
    base = Schedule()
    locked_in(base, "90-710 A", ids("a", 49))
    locked_in(base, "94-804 B1", ids("z", 65))
    clash = section("11-111", "A", "R 9", 99, 99, ("M", 660, 740))  # z000 and z001 are busy when B2 meets
    ds.sections[clash.key] = clash
    locked_in(base, "11-111 A", ["z000", "z001"])
    sch = run(ds, base=base, keep_past_room=as_master(base))
    assert kept_whole(sch, base) and over(sch) == [("R 1", 114, 100)]
    assert sch.section_counts() == {"90-710 A": 49, "94-804 B1": 65, "11-111 A": 2}, "B2 has 40 free seats and takes nobody"
    [flag] = sch.room_flags
    assert (flag.days, flag.mini, flag.members) == ("F", "1", (("90-710 A", 49), ("94-804 B1", 65)))
    # B2 nearly full: the same
    base2 = Schedule()
    locked_in(base2, "90-710 A", ids("a", 49))
    locked_in(base2, "94-804 B1", ids("z", 65))
    locked_in(base2, "11-111 A", ["z000", "z001"])
    ds.sections["94-804 B2"] = section("94-804", "B2", "R 2", 5, 5, ("M", 660, 740), mini="1")
    sch = run(ds, base=base2, keep_past_room=as_master(base2))
    assert kept_whole(sch, base2) and over(sch) == [("R 1", 114, 100)] and not sch.unplaced
    # prior enrollment alone past the seats: kept, and flagged
    ds = dataset([section("10-100", "A", "R 1", 20, 30, MW930, enrolled=25)])
    sch = run(ds)
    assert not sch.fire_limit and over(sch) == [("R 1", 25, 20)]


def test_a_kept_row_in_a_full_room_holds_its_choice_group_and_the_student_never_ends_with_neither_alternative():
    """Re-pinned 2026-11-20. EGM review (2026-11-11) found the fire limit taking s1's locked 30-301 row away after
    30-302 had read "already has an alternative: 30-301 A (locked)": neither. It was moved before the choice groups so
    30-302 was placed and 30-301 left out. Now nothing is taken out, so the first answer is the true one again: s1
    keeps the locked 30-301 A row (in a room the office filled to 3 in 2 seats, flagged), and 30-302 says it is held by
    that row. One of the two, never neither and never both."""
    group = PlacementGroup("g", ("30-301", "30-302"), ("P",))
    alt = section("30-301", "A", "R 1", 2, 5, MW930)
    pick = section("30-302", "A", "R 2", 30, 30, ("TR", 570, 650))
    progs = {"P": Program("P", ["30-301", "30-302"], 24, 0), "Q": Program("Q", [], 0, 0)}
    ds = dataset([alt, pick], ["s1"], progs)
    ds.placement_groups.append(group)
    ds.placements["s1"] = {"g": "30-302"}
    ds.students.update({aid: Student(aid, "Q") for aid in ("t1", "t2")})
    base = Schedule()
    locked_in(base, "30-301 A", ["s1", "t1", "t2"])  # 3 in 2 seats; 30-301 has no other section
    sch = run(ds, base=base, keep_past_room=as_master(base))
    assert kept_whole(sch, base) and sch.student_sections("s1") == {"30-301": "30-301 A"}
    [left] = [u for u in sch.unplaced if u.andrew_id == "s1"]
    assert left.course == "30-302" and left.reason.startswith(f"{HELD_ALTERNATIVE}: 30-301 A"), left.reason
    assert "can't be overfilled" not in left.reason, "a protected row never gets the fire limit's words"
    assert sch.section_counts() == {"30-301 A": 3} and over(sch) == [("R 1", 3, 2)]


def test_a_kept_row_in_a_fill_by_seats_group_holds_the_group_and_leaves_no_needs_attention_row():
    """Re-pinned 2026-11-20. Codex review (#144) found a student the fire limit took out of a course in an "either,
    fill by seats" group seated in the group's other course with no needs-attention row for the first, so saving the run
    was refused (store.ts checkFireLimit). Now the locked row stays: s1 keeps 30-301 A, which answers the group, so the
    other course is never asked for, nothing is listed for s1, and the build sends no fire-limit record to match."""
    group = PlacementGroup("g", ("30-301", "30-302"), ("P",))
    alt = section("30-301", "A", "R 1", 2, 5, MW930)
    other = section("30-302", "A", "R 2", 30, 30, ("TR", 570, 650))
    progs = {"P": Program("P", ["30-301", "30-302"], 24, 0), "Q": Program("Q", [], 0, 0)}
    ds = dataset([alt, other], ["s1"], progs)
    ds.placement_groups.append(group)
    ds.placements["s1"] = {"g": "ANY"}  # Erin's "either, fill by seats" (models.FILL_BY_SEATS)
    ds.students.update({aid: Student(aid, "Q") for aid in ("t1", "t2")})
    base = Schedule()
    locked_in(base, "30-301 A", ["s1", "t1", "t2"])  # 3 in 2 seats; 30-301 has no other section
    sch = run(ds, base=base, keep_past_room=as_master(base))
    assert kept_whole(sch, base) and sch.student_sections("s1") == {"30-301": "30-301 A"}, "the locked row holds the group"
    assert not sch.unplaced and over(sch) == [("R 1", 3, 2)]
    assert "30-302 A" not in sch.section_counts(), "never both courses of one group"


def test_a_room_a_decision_emptied_stays_a_candidate_for_the_next_recommendation():
    """Codex review (#144): the recommendations were worked out on the dataset with Erin's decisions applied, whose
    room catalogue holds only the rooms its sections still name, so a room known only through the class a decision
    moved out of it was no longer a candidate. R 2 (40 seats) is emptied by the decision moving 30-300 A to R 3; R 1
    (30 seats) holds 40 locked students in two classes at that time. R 2 must be recommended for one of them."""
    a = section("10-100", "A", "R 1", 30, 20, MW930)
    b = section("20-200", "A", "R 1", 30, 20, MW930)
    x = section("30-300", "A", "R 2", 40, 40, MW930)
    ds = dataset([a, b, x], rooms=[("R 3", 50)])
    ds.students.update({aid: Student(aid, "P") for aid in ids("a", 20) + ids("b", 20)})
    base = Schedule()
    locked_in(base, "10-100 A", ids("a", 20))
    locked_in(base, "20-200 A", ids("b", 20))
    d = Decision("30-300 A", "MW", 570, 650, "F", "R 2", "R 3")
    check = room_check(ds, base, None, [d])
    assert [s.status for s in check.statuses] == [APPLIES]
    assert moves(check.plan) == [("10-100 A", "R 2")] and not check.plan.flags, "the emptied room is a candidate"
    sch = run(ds, base=base, decisions=[d])
    assert [(r.sections[0], r.to_room) for r in sch.room_recommendations] == [("10-100 A", "R 2")]
    assert not sch.unfit_rooms


def test_a_room_a_decision_emptied_is_offered_only_at_the_seats_its_decision_will_be_judged_on():
    """Verify review (#144): once a decision moved 30-300 A out of R 2, the dataset with the decisions read R 2's seats
    from the Room capacity sheet (60) instead of its section row (40, which wins), so 20-200 A (42) was recommended
    into R 2, and accepting it read "no longer fits" (apply_decisions judges on the files' 40): the same recommendation
    came back on every click. The catalogue is now the files' before the decisions."""
    x = section("30-300", "A", "R 2", 40, 40, MW930)
    a = section("10-100", "A", "R 1", 50, 45, MW930)
    b = section("20-200", "A", "R 1", 50, 42, MW930)
    ds = dataset([a, b, x], rooms=[("R 2", 60), ("R 3", 50)])
    ds.students.update({aid: Student(aid, "P") for aid in ids("a", 45) + ids("b", 42)})
    base = Schedule()
    locked_in(base, "10-100 A", ids("a", 45))
    locked_in(base, "20-200 A", ids("b", 42))
    d = Decision("30-300 A", "MW", 570, 650, "F", "R 2", "R 3")
    check = room_check(ds, base, None, [d])
    assert [s.status for s in check.statuses] == [APPLIES]
    assert not check.plan.recommendations, "never R 2 at the sheet's 60 seats: its files say 40"
    assert [(f.room, f.seats, f.students) for f in check.plan.flags] == [("R 1", 50, 87)]


def test_a_decision_never_hands_the_other_classes_in_its_room_more_seats():
    """Verify review (#144): R 1 is typed 30 seats by 10-100 A and 40 by 40-400 A, so it has 30 (the smaller, round 2).
    A decision moving only 10-100 A's meeting to R 3 took the 30 with it, and the build then read R 1 as 40 seats:
    35 students stayed in a 30-seat room and the recommendation for 40-400 A vanished. A room keeps its seats whatever
    a decision moved out of it (Dataset.room_seats_before). Re-pinned 2026-11-20: the 35 are the office's locked rows
    and stay (the fire limit took 5 out before); what the scenario guards is that R 1 still reads 30 seats with the
    decision in, so it is flagged at 35 in 30 and 40-400 A is still recommended a move, both ways."""
    tr = ("TR", 570, 650)
    ds = dataset([section("10-100", "A", "R 1", 30, 30, MW930), section("40-400", "A", "R 1", 40, 40, tr)],
                 rooms=[("R 3", 50)])
    ds.students.update({aid: Student(aid, "P") for aid in ids("c", 35)})
    base = Schedule()
    locked_in(base, "40-400 A", ids("c", 35))
    d = Decision("10-100 A", "MW", 570, 650, "F", "R 1", "R 3")
    for decisions in ([], [d]):
        check = room_check(ds, base, None, decisions)
        assert moves(check.plan) == [("40-400 A", "R 3")], decisions
        sch = run(ds, base=base, decisions=decisions, keep_past_room=as_master(base))
        assert kept_whole(sch, base) and sch.section_counts()["40-400 A"] == 35, decisions
        assert over(sch) == [("R 1", 35, 30)], decisions


def test_an_older_decision_that_no_longer_fits_never_pushes_out_a_newer_one_that_does():
    """Verify review (#144): Erin's older decision moves 20-200 A to R 1 (30 seats), and its max has since been raised to
    50, so it no longer fits. The room check recommended 10-100 A (24) into R 1; once accepted, both were applied, both
    failed, and the newer one was dropped first, so the same recommendation came back on every click of Accept
    recommendations and build. Decisions are kept oldest first now, each judged beside the ones kept before it, so
    the older one is the one left out."""
    a = section("10-100", "A", "R 0", 40, 20, MW930)
    b = section("20-200", "A", "R 0", 40, 50, MW930)
    ds = dataset([a, b], rooms=[("R 1", 30)])
    ds.students.update({aid: Student(aid, "P") for aid in ids("a", 24) + ids("b", 27)})
    base = Schedule()
    locked_in(base, "10-100 A", ids("a", 24))
    locked_in(base, "20-200 A", ids("b", 27))
    old = Decision("20-200 A", "MW", 570, 650, "F", "R 0", "R 1")
    check = room_check(ds, base, None, [old])
    assert [s.status for s in check.statuses] == [NO_FIT] and moves(check.plan) == [("10-100 A", "R 1")]
    new = check.plan.recommendations[0].decisions()
    again = room_check(ds, base, None, [old, *new])
    assert [s.status for s in again.statuses] == [NO_FIT, APPLIES] and not again.plan.recommendations
    sch = run(ds, base=base, decisions=[old, *new])
    assert not sch.fire_limit and not sch.room_recommendations


def test_decisions_are_kept_oldest_first_and_one_that_no_longer_fits_never_pushes_out_a_newer_one():
    """A fuzz of accept-and-build (#144): 10-100 A's Monday meeting was moved to R 4 (kept) and 20-200 A's MW meeting
    was later decided into R 4 too, which no longer fits beside it (NO_FIT). Erin then accepted 10-100 A's Wednesday
    meeting into R 4. Dropping "the last failing decision" first dropped that newest one (it failed beside 20-200 A,
    the one that was never going to fit), so the same move was recommended again on every click. Decisions are now
    kept oldest first, each judged against the ones kept before it."""
    x = section("10-100", "A", "R 3", 60, 60, ("M", 570, 650), ("W", 570, 650, "R 5", 60))
    y = section("20-200", "A", "R 5", 60, 40, MW930)
    ds = dataset([x, y], rooms=[("R 4", 60)])
    ds.students.update({aid: Student(aid, "P") for aid in ids("x", 50) + ids("y", 30)})
    base = Schedule()
    locked_in(base, "10-100 A", ids("x", 50))
    locked_in(base, "20-200 A", ids("y", 30))
    monday = Decision("10-100 A", "M", 570, 650, "F", "R 3", "R 4")
    older = Decision("20-200 A", "MW", 570, 650, "F", "R 5", "R 4")
    wednesday = Decision("10-100 A", "W", 570, 650, "F", "R 5", "R 4")
    _, statuses, applied = apply_decisions(ds, [monday, older, wednesday], {"10-100 A": 50, "20-200 A": 30})
    assert [s.status for s in statuses] == [APPLIES, NO_FIT, APPLIES]
    assert [d for d, _ in applied] == [monday, wednesday]


def test_accepting_every_recommendation_applies_every_one_even_when_it_lets_an_older_decision_fit_again():
    """A fuzz of accept-and-build (#144): Erin's older decision moving 13-103 B into R 3 no longer fit (10-100 A filled
    R 3). The check recommended 10-100 A out to X 0 and 14-104 B into R 3, which it had just freed; accepted together,
    the older decision fit again and took R 3 first, so 14-104 B's move read "no longer fits" the moment it was saved.
    The recommendations are now checked the way accepting them will be judged (room_moves.recommend): 14-104 B goes to
    X 0 instead, and every accepted move applies."""
    z = section("10-100", "A", "R 3", 60, 61, MW930)
    b = section("13-103", "B", "R 0", 40, 50, MW930)
    # R 5 is looked at after R 3 (room-name order), so R 3 is already freed when 14-104 B's room is planned
    w = section("14-104", "B", "R 5", 40, 20, ("MW", 600, 680))
    v = section("12-102", "A", "R 5", 40, 23, ("MW", 600, 680))
    ds = dataset([z, b, w, v], rooms=[("X 0", 100)])
    ds.students.update({aid: Student(aid, "P") for aid in ids("z", 61) + ids("b", 32) + ids("w", 20) + ids("v", 23)})
    base = Schedule()
    for key, prefix, n in (("10-100 A", "z", 61), ("13-103 B", "b", 32), ("14-104 B", "w", 20), ("12-102 A", "v", 23)):
        locked_in(base, key, ids(prefix, n))
    older = Decision("13-103 B", "MW", 570, 650, "F", "R 0", "R 3")
    check = room_check(ds, base, None, [older])
    assert [s.status for s in check.statuses] == [NO_FIT]
    assert sorted(moves(check.plan)) == [("10-100 A", "X 0"), ("14-104 B", "X 0")], "never R 3, which 13-103 B retakes"
    new = sorted((d for r in check.plan.recommendations for d in r.decisions()), key=lambda d: d.id)
    again = room_check(ds, base, None, [older, *new])
    assert all(s.status == APPLIES for s in again.statuses) and not again.plan.recommendations
    sch = run(ds, base=base, decisions=[older, *new])
    assert not sch.fire_limit and not sch.room_recommendations


def test_a_decision_dropped_beside_one_that_is_later_dropped_gets_its_chance_back():
    """Review of #144: E (into R) counted on M (C out of R into S), and S has since filled, so neither fits; L (into R)
    fits on its own (C 30 + L 20 = 50). Judging L beside an E that was then dropped left L "no longer fits" for good,
    the room check said no room fits, and the fire limit moved ten locked students. What is kept is now never taken
    back, and a decision that did not fit is tried again once something is kept."""
    e = section("10-100", "A", "P", 40, 30, MW930)
    c = section("30-300", "A", "R", 50, 30, MW930)
    f = section("40-400", "A", "S", 30, 30, MW930)
    lq = section("20-200", "A", "Q", 40, 20, MW930)
    g = section("50-500", "A", "Q", 40, 30, MW930)
    ds = dataset([e, c, f, lq, g])
    load = {"10-100 A": 30, "30-300 A": 30, "40-400 A": 30, "20-200 A": 20, "50-500 A": 30}
    E = Decision("10-100 A", "MW", 570, 650, "F", "P", "R")
    M = Decision("30-300 A", "MW", 570, 650, "F", "R", "S")
    L = Decision("20-200 A", "MW", 570, 650, "F", "Q", "R")
    for order in ([E, M, L], [E, L, M], [L, E, M]):
        statuses = {s.section: s.status for s in apply_decisions(ds, order, load)[1]}
        assert statuses == {"10-100 A": NO_FIT, "30-300 A": NO_FIT, "20-200 A": APPLIES}, order


def test_a_decision_accepted_with_the_one_it_depends_on_applies_whichever_comes_first():
    """A recommendation that fits only once another, accepted in the same click, takes a class out of its room: the
    two share one accepted time and are listed by id, so the dependent one may come first. It is tried again once the
    other is kept."""
    a = section("10-100", "A", "R 1", 40, 30, MW930)   # into R 2 once 20-200 A has left it
    b = section("20-200", "A", "R 2", 30, 25, MW930)   # out of R 2 into R 3
    ds = dataset([a, b], rooms=[("R 3", 40)])
    load = {"10-100 A": 30, "20-200 A": 25}
    first = Decision("10-100 A", "MW", 570, 650, "F", "R 1", "R 2")
    then = Decision("20-200 A", "MW", 570, 650, "F", "R 2", "R 3")
    assert [s.status for s in apply_decisions(ds, [first, then], load)[1]] == [APPLIES, APPLIES]


def test_units_whose_lists_overlap_stand_or_fall_as_one_group_and_never_crash():
    """Review of #144: B was re-decided with C as a unit while A's saved decision still named B as its partner (the
    store rewrites only the ids accepted). B was then in two groups: a KeyError in every room check and build, or C
    applied with no fit check into a room it overfilled. Linked units are one group now."""
    ds = dataset([section("10-100", x, "R", 100, 20, MW930) for x in "ABC"], rooms=[("T1", 100), ("T2", 30)])
    load = {"10-100 A": 20, "10-100 B": 20, "10-100 C": 20}
    a, b, c = (decision_id(f"10-100 {x}", "MW", 570, 650, "F", "R") for x in "ABC")
    A = Decision("10-100 A", "MW", 570, 650, "F", "R", "T1", (a, b))
    B = Decision("10-100 B", "MW", 570, 650, "F", "R", "T2", (b, c))
    C = Decision("10-100 C", "MW", 570, 650, "F", "R", "T2", (b, c))
    moved, statuses, applied = apply_decisions(ds, [A, B, C], load)
    assert [s.status for s in statuses] == [NO_FIT, NO_FIT, NO_FIT] and not applied, "T2 can't hold B and C (40 in 30)"
    roomy = dataset([section("10-100", x, "R", 100, 20, MW930) for x in "ABC"], rooms=[("T1", 100), ("T2", 40)])
    assert [s.status for s in apply_decisions(roomy, [A, B, C], load)[1]] == [APPLIES, APPLIES, APPLIES]


def test_with_no_typed_max_a_later_decision_raising_a_limit_never_pushes_out_an_earlier_one():
    """Review of #144: a later decision moving one of 10-100 A's meetings gives the section its new room's 40 seats as
    its limit, and that need counts on Friday in T, where an earlier decision put 20-200 A (20 + 30 = 50 seats). The
    later one is checked in every room its raised limit counts in, so the earlier one stays."""
    s = Section("10-100", "A", "S", 12, "F", [Meeting("MW", 570, 650), Meeting("F", 570, 650, "T", 50)], 20, 0, "A", 20)
    c = Section("20-200", "A", "C", 12, "F", [Meeting("F", 570, 650)], 30, 0, "P", 35)
    ds = Dataset({x.key: x for x in (s, c)}, {}, {"P": Program("P", [], 0, 0)}, {}, rooms=[("B", 40)])
    load = {"10-100 A": 15, "20-200 A": 30}
    earlier = Decision("20-200 A", "F", 570, 650, "F", "P", "T")
    later = Decision("10-100 A", "MW", 570, 650, "F", "A", "B")
    assert [s.status for s in apply_decisions(ds, [earlier, later], load)[1]] == [APPLIES, NO_FIT]


def test_a_thousand_decisions_are_checked_in_well_under_a_second():
    """Review of #144: rebuilding the dataset for every try took about 22 s at the store's 1,000-decision cap (the build
    has about 50). Tries now change the working state in place."""
    import time
    times = [("MW", 570, 650), ("TR", 570, 650), ("MW", 660, 740), ("TR", 660, 740), ("F", 570, 650)]
    secs, rooms, decisions, load = [], [], [], {}
    for i in range(1000):
        days, start, end = times[i % len(times)]
        x = section(f"{10 + i // 100:02d}-{i:03d}", "A", f"A {i}", 50, 40, (days, start, end))
        secs.append(x)
        rooms.append((f"B {i}", 50))
        load[x.key] = 40
        decisions.append(Decision(x.key, days, start, end, "F", f"A {i}", f"B {i}"))
    ds = dataset(secs, rooms=rooms)
    began = time.perf_counter()
    _moved, _statuses, applied = apply_decisions(ds, decisions, load)
    assert len(applied) == 1000 and time.perf_counter() - began < 2.0


def test_a_build_with_thousands_of_locked_students_in_a_small_room_takes_seconds_not_minutes():
    """Codex review (#144): 3,000 students locked in a 10-seat section of a 500-section term took about 71 s in the fire
    limit alone (past the hosted engine's 60 s). Re-pinned 2026-11-20: the 3,000 are the Master sheet's own and stay
    locked where they are and the room is flagged at 3,000 in 10. The time bound stays: a room that far past its seats must
    not slow the build."""
    import time
    secs = [section(f"{10 + i // 100:02d}-{i:03d}", "A", f"R {i}", 40, 40, MW930) for i in range(499)]
    full = section("90-999", "A", "R full", 10, 10, ("TR", 570, 650))
    ds = dataset([*secs, full])
    ds.students.update({aid: Student(aid, "P") for aid in ids("s", 3000)})
    base = Schedule()
    locked_in(base, "90-999 A", ids("s", 3000))
    began = time.perf_counter()
    sch = run(ds, base=base, keep_past_room=as_master(base))
    assert time.perf_counter() - began < 15.0
    assert kept_whole(sch, base) and sch.section_counts()["90-999 A"] == 3000
    assert over(sch) == [("R full", 3000, 10)] and not sch.unplaced


def test_a_room_over_on_one_day_keeps_its_rows_and_takes_nobody_new_on_any_day_it_is_full():
    """EGM review of round 4 (#144): R 1 (20 seats) holds 30-300 A (MW) with 20-200 B on Monday and 20-200 X on
    Wednesday. Monday is 24. The fire limit took b000 and a000 out and moved b001 to X. Re-pinned 2026-11-20: all 32
    locked rows stay, Monday is flagged at 24 in 20, and the two students who want 20-200 and hold no lock are never
    put in the room: B is past its seats on Monday and X is full on Wednesday (12 + 8), so both are left for a
    person."""
    a = section("30-300", "A", "R 1", 20, 10, ("MW", 540, 620))
    b = section("20-200", "B", "R 1", 20, 10, ("M", 540, 620))
    x = section("20-200", "X", "R 1", 20, 10, ("W", 540, 620))
    progs = {"P": Program("P", [], 0, 0), "Q": Program("Q", ["20-200"], 12, 0)}
    ds = dataset([a, b, x], ids("b", 12) + ids("a", 12) + ids("x", 8), progs)
    ds.students.update({aid: Student(aid, "Q") for aid in ("z0", "z1")})  # want 20-200 and hold no lock
    base = Schedule()
    locked_in(base, "20-200 B", ids("b", 12))
    locked_in(base, "30-300 A", ids("a", 12))
    locked_in(base, "20-200 X", ids("x", 8))
    sch = run(ds, base=base, keep_past_room=as_master(base))
    assert kept_whole(sch, base) and sch.assignments[("b001", "20-200")] == "20-200 B"
    assert sch.section_counts() == {"20-200 B": 12, "30-300 A": 12, "20-200 X": 8}, "nobody new in R 1"
    [flag] = sch.room_flags
    assert (flag.room, flag.days, flag.students, flag.seats) == ("R 1", "M", 24, 20)
    assert sorted((u.andrew_id, u.course) for u in sch.unplaced) == [("z0", "20-200"), ("z1", "20-200")]
    assert all(u.reason.startswith("no seat") for u in sch.unplaced)


def test_a_student_with_two_kept_rows_in_one_full_room_keeps_both():
    """EGM review of round 4 (#144): b1 holds 30-300 A (MF) and 20-200 B (F) in R 1 at once (Friday is 24 in 20 seats).
    The fire limit took b1 out of A and then moved b1's 20-200 row to X. Re-pinned 2026-11-20: both rows stay locked
    where the office put them (a Friday overlap is the office's to keep), nobody goes to X, and Friday is flagged."""
    a = section("30-300", "A", "R 1", 20, 10, ("MF", 540, 620))
    b = section("20-200", "B", "R 1", 20, 10, ("F", 540, 620))
    x = section("20-200", "X", "R 2", 40, 10, ("M", 540, 620))
    y = section("40-400", "Y", "R 3", 40, 10, ("M", 540, 620))
    ds = dataset([a, b, x, y], [f"b{i}" for i in range(12)] + ["c0"])
    base = Schedule()
    locked_in(base, "20-200 B", [f"b{i}" for i in range(12)])
    locked_in(base, "30-300 A", [f"b{i}" for i in range(1, 12)] + ["c0"])
    locked_in(base, "40-400 Y", ["b0"])
    sch = run(ds, base=base, keep_past_room=as_master(base))
    assert kept_whole(sch, base)
    assert sch.student_sections("b1") == {"20-200": "20-200 B", "30-300": "30-300 A"}
    assert "20-200 X" not in sch.section_counts() and not hard_conflicts(ds, sch)
    [flag] = sch.room_flags
    assert (flag.room, flag.days, flag.students, flag.seats) == ("R 1", "F", 24, 20)


def test_a_room_known_only_from_the_room_sheet_is_flagged_at_the_sheets_seats_and_the_build_ends():
    """EGM review of round 4 (#144): R's seats (10) are only on the Room capacity sheet; its sections carry none, and
    the fire limit traded students between Monday and Tuesday without end. Re-pinned 2026-11-20: nothing trades. Both
    sections keep their 15 locked rows, the build ends, and each moment is flagged at the SHEET's 10 seats (the seats
    are on the rows: room_moves.with_sheet_seats), so the room is never read as having no limit."""
    a = section("20-200", "A", "R", 0, 20, MW930)
    b = section("20-200", "B", "R", 0, 20, ("TR", 570, 650))
    ds = dataset([a, b], ids("a", 15) + ids("b", 15), rooms=[("R", 10)])
    base = Schedule()
    locked_in(base, "20-200 A", ids("a", 15))
    locked_in(base, "20-200 B", ids("b", 15))
    sch = run(ds, base=base, keep_past_room=as_master(base))
    assert kept_whole(sch, base) and sch.section_counts() == {"20-200 A": 15, "20-200 B": 15}
    assert sorted(over(sch)) == [("R", 15, 10), ("R", 15, 10)] and {f.days for f in sch.room_flags} == {"MW", "TR"}
    assert not sch.unplaced


def test_a_room_only_the_sheet_seats_gets_those_seats_on_its_rows_and_the_rows_win_elsewhere():
    """Codex review (#144): with_sheet_seats writes the sheet's seats onto the rows of a room no row seats (a limit
    worked out from the room follows), leaves a room some row seats as the rows say, skips placeholders, keeps a
    limit that was not worked out from the room, and changes nothing twice."""
    a = section("20-200", "A", "R", 0, 20, MW930)                       # sheet-only R: 10 seats, limit 20 -> 10
    b = section("30-300", "A", "S", 0, 20, MW930, ("F", 570, 650, "R", 0))  # a meeting's own row in R
    c = section("40-400", "A", "T", 25, 30, MW930)                      # T is seated by its row (25): the sheet's 99 ignored
    d = section("50-500", "A", "TBA", 0, 20, MW930)                     # a placeholder: never a room
    e = Section("60-600", "A", "Course 60-600", 12, "F", [Meeting(*MW930)], 7, 0, "R", 0, max_enrollment=20)
    ds = dataset([a, b, c, d, e], rooms=[("R", 10), ("T", 99), ("TBA", 50)])
    out = with_sheet_seats(ds)
    assert (out.sections["20-200 A"].room_capacity, out.sections["20-200 A"].capacity) == (10, 10)
    assert out.sections["30-300 A"].meetings[1].room_capacity == 10 and out.sections["30-300 A"].room_capacity == 0
    assert out.sections["40-400 A"] is ds.sections["40-400 A"] and out.sections["50-500 A"] is ds.sections["50-500 A"]
    assert (out.sections["60-600 A"].room_capacity, out.sections["60-600 A"].capacity) == (10, 7), "its own limit stays"
    assert with_sheet_seats(out) is out
    # EGM review of round 5: once one row of a room carries seats (a decision moved a class there), the room's other
    # rows get them too; and a row whose own spelling is a placeholder never does, whatever the sheet spells
    seated = dataset([section("20-200", "A", "R", 30, 40, MW930), section("30-300", "A", "R", 0, 40, ("TR", 570, 650))])
    assert with_sheet_seats(seated).sections["30-300 A"].capacity == 30
    online = dataset([section("70-700", "A", "Online 1", 0, 120, MW930)], rooms=[("ONLINE1", 99)])
    assert with_sheet_seats(online) is online


def test_a_sibling_with_room_takes_nobody_from_a_kept_section_and_the_build_stays_fast():
    """EGM review of round 4 (#144): with a sibling that has room and half the students clashing with it, each
    take-out searched again from the first Andrew ID (about a million checks). Re-pinned 2026-11-20: there is no
    transfer search. The 3,000 locked rows stay in 90-999 A though B has 1,500 free seats (the office moves them, or
    accepts the room), and the build is still done in seconds."""
    import time
    secs = [section(f"{10 + i // 100:02d}-{i:03d}", "A", f"R {i}", 40, 40, MW930) for i in range(499)]
    full = section("90-999", "A", "R full", 10, 10, ("TR", 570, 650))
    sibling = section("90-999", "B", "R sib", 1500, 1500, ("TR", 660, 740))
    other = section("80-800", "A", "R other", 5000, 5000, ("TR", 660, 740))
    ds = dataset([*secs, full, sibling, other], ids("s", 3000))
    base = Schedule()
    locked_in(base, "90-999 A", ids("s", 3000))
    locked_in(base, "80-800 A", ids("s", 3000)[0::2])  # every other student clashes with B
    began = time.perf_counter()
    sch = run(ds, base=base, keep_past_room=as_master(base))
    assert time.perf_counter() - began < 15.0
    assert kept_whole(sch, base)
    assert sch.section_counts()["90-999 A"] == 3000 and "90-999 B" not in sch.section_counts()
    assert over(sch) == [("R full", 3000, 10)]


def test_kept_rows_in_a_full_room_are_one_row_each_and_a_new_student_goes_elsewhere():
    """Verify review (#144): R 2's seats are known only from the room sheet (10); s1 was transferred into 30-301 B and
    then taken out of R 2 again (listed twice). Re-pinned 2026-11-20: nobody is transferred. s1 and s2 keep their
    locked 30-301 A rows (4 in R 1's 2 seats, flagged), which answer their "either" group, so neither has a second row
    or a needs-attention row; 30-301 B stays at its 9; and a0, who holds no row of the group, is seated in the group's
    other course, never in the full room."""
    x = section("30-301", "A", "R 1", 2, 5, MW930)
    y = section("30-301", "B", "R 2", 0, 20, ("TR", 570, 650))
    other = section("30-302", "A", "R 3", 30, 30, ("F", 570, 650))
    e = section("40-401", "A", "R 4", 40, 40, ("TR", 570, 650))
    progs = {"P": Program("P", ["30-301", "30-302"], 24, 0), "Q": Program("Q", [], 0, 0)}
    ds = dataset([x, y, other, e], ["a0", "s1", "s2"], progs, rooms=[("R 2", 10)])
    ds.placement_groups.append(PlacementGroup("g", ("30-301", "30-302"), ("P",)))
    for aid in ("a0", "s1", "s2"):
        ds.placements[aid] = {"g": "ANY"}
    ds.students.update({aid: Student(aid, "Q") for aid in ["u1", "u2"] + ids("y", 9)})
    base = Schedule()
    locked_in(base, "30-301 A", ["s1", "s2", "u1", "u2"])
    locked_in(base, "30-301 B", ids("y", 9))
    locked_in(base, "40-401 A", ["a0"])
    sch = run(ds, base=base, programs={"P"}, keep_past_room=as_master(base))
    assert kept_whole(sch, base) and over(sch) == [("R 1", 4, 2)]
    assert sch.section_counts() == {"30-301 A": 4, "30-301 B": 9, "40-401 A": 1, "30-302 A": 1}
    assert sch.student_sections("a0") == {"40-401": "40-401 A", "30-302": "30-302 A"}
    assert sch.student_sections("s1") == {"30-301": "30-301 A"} and sch.student_sections("s2") == {"30-301": "30-301 A"}
    assert not sch.unplaced, "one row per student and course, and no row left for a person"


def test_a_room_kept_past_its_seats_by_students_inside_and_outside_the_build_is_one_note_and_nobody_moves():
    """EGM review (2026-11-11): the fire limit moved students outside the build's programs; it was narrowed to the
    build's own (P) and reported the rest apart (fire_outside). Re-pinned 2026-11-20: a scoped build treats a room kept
    past its seats by students outside its programs (Q's four rows) the same way as one kept by its own locked rows
    (P's two): all six stay, there is one note for the room with its amount, and nothing is reported apart."""
    a = section("30-301", "A", "R 1", 3, 10, MW930)
    progs = {"P": Program("P", ["30-301"], 12, 0), "Q": Program("Q", ["30-301"], 12, 0)}
    ds = dataset([a], ["p1", "p2"], progs)
    ds.students.update({aid: Student(aid, "Q") for aid in ("q1", "q2", "q3", "q4")})
    base = Schedule()
    locked_in(base, "30-301 A", ["p1", "p2", "q1", "q2", "q3", "q4"])
    sch = run(ds, base=base, programs={"P"}, keep_past_room=as_master(base))
    assert kept_whole(sch, base) and over(sch) == [("R 1", 6, 3)] and not sch.unplaced
    assert all(sch.assignments[(q, "30-301")] == "30-301 A" for q in ("q1", "q2", "q3", "q4")), "outside rows kept"
    answer, note = kept_note(ds, base, programs=["P"])
    assert "R 1, MW 9:30AM-10:50AM: 6 students in 3 seats, 3 over (30-301 A 6)" in note
    assert "outside this build's programs, which it never moves" not in " ".join(answer["warnings"])
    assert answer["kept_locked"] == 6 and answer["unplaced"] == []
    # the same room kept past its seats by the outside rows alone (P's two rows not there): the same single note
    base2 = Schedule()
    locked_in(base2, "30-301 A", ["q1", "q2", "q3", "q4"])
    sch2 = run(ds, base=base2, programs={"P"}, keep_past_room=as_master(base2))
    assert kept_whole(sch2, base2) and over(sch2) == [("R 1", 4, 3)]
    assert sorted(u.andrew_id for u in sch2.unplaced) == ["p1", "p2"], "the build adds nobody to it"
    _answer, note2 = kept_note(ds, base2, programs=["P"])
    assert "R 1, MW 9:30AM-10:50AM: 4 students in 3 seats, 1 over (30-301 A 4)" in note2


def test_a_kept_row_is_never_transferred_into_a_friday_overlap_to_empty_a_room():
    """EGM review (2026-11-11): a fire-limit transfer into a Friday overlap was never named; it was then named
    (b000 moved to 20-200 B, over their locked Friday class). Re-pinned 2026-11-20: nobody is transferred, so there is
    no overlap to name. The three rows stay in 20-200 A (3 in R 1's 2 seats), B takes nobody, and the note names the
    room instead."""
    a = section("20-200", "A", "R 1", 2, 5, MW930)
    b = section("20-200", "B", "R 2", 10, 10, ("F", 660, 740))
    friday = section("30-300", "A", "R 3", 10, 10, ("F", 690, 770))
    progs = {"Q": Program("Q", [], 0, 0)}
    ds = dataset([a, b, friday], (), progs)
    ds.students.update({aid: Student(aid, "Q") for aid in ids("b", 3)})
    base = Schedule()
    locked_in(base, "20-200 A", ids("b", 3))
    locked_in(base, "30-300 A", ["b000"])
    sch = run(ds, base=base, keep_past_room=as_master(base))
    assert kept_whole(sch, base) and sch.assignments[("b000", "20-200")] == "20-200 A"
    assert "20-200 B" not in sch.section_counts() and over(sch) == [("R 1", 3, 2)]
    assert not hard_conflicts(ds, sch) and not sch.balance_flags
    answer, note = kept_note(ds, base)
    assert "R 1, MW 9:30AM-10:50AM: 3 students in 2 seats, 1 over (20-200 A 3)" in note
    assert "Friday overlap" not in " ".join(answer["warnings"])


def test_a_section_with_no_meeting_time_takes_no_kept_row_and_a_new_student_only_while_under_its_own_max():
    """EGM review (2026-11-11; Parth's rule, balance.py / occupancy.lift_untimed / room-fix.ts #143): a section with no
    meeting time was a fire-limit transfer target while under its own max. Re-pinned 2026-11-20: no kept row is
    transferred, so the ten stay in 20-200 A (10 in R 1's 4 seats, flagged) whatever U1's max. What is left of the
    rule: a NEW student of the course is never put in the full room; U1 (untimed, max 3) takes them."""
    a = section("20-200", "A", "R 1", 4, 20, MW930)
    z1 = Section("20-200", "U1", "Course 20-200", 12, "F", [], 3, 0, "", 0, max_enrollment=3)
    progs = {"Q": Program("Q", [], 0, 0), "N": Program("N", ["20-200"], 12, 0)}
    ds = dataset([a, z1], (), progs)
    ds.students.update({aid: Student(aid, "Q") for aid in ids("b", 10)})
    ds.students["n1"] = Student("n1", "N")
    base = Schedule()
    locked_in(base, "20-200 A", ids("b", 10))
    sch = run(ds, base=base, keep_past_room=as_master(base))
    assert kept_whole(sch, base) and sch.section_counts() == {"20-200 A": 10, "20-200 U1": 1}
    assert sch.assignments[("n1", "20-200")] == "20-200 U1" and over(sch) == [("R 1", 10, 4)]
    ds.sections["20-200 U1"] = Section("20-200", "U1", "Course 20-200", 12, "F", [], 0, 0, "", 0, max_enrollment=0)
    sch = run(ds, base=base, keep_past_room=as_master(base))
    assert kept_whole(sch, base) and over(sch) == [("R 1", 10, 4)]
    # with no max on file U1 has no limit at all (no room, no time, no max): the new student still goes there
    assert sch.section_counts() == {"20-200 A": 10, "20-200 U1": 1}, "never the full room"


def test_a_new_student_never_goes_to_a_z_section_when_the_only_other_room_is_full():
    """2026-11-20 (the build plan's section 7): the Z twin of the test above. 20-200 Z1 has no meeting time and room for
    the new student, but it is a Z section: the build never places anyone there. The ten kept rows stay in 20-200 A
    (R 1 past its seats, flagged), and n1 goes to needs attention with a reason that says Z1 was not used."""
    a = section("20-200", "A", "R 1", 4, 20, MW930)
    z1 = Section("20-200", "Z1", "Course 20-200", 12, "F", [], 3, 0, "", 0, max_enrollment=3)
    progs = {"Q": Program("Q", [], 0, 0), "N": Program("N", ["20-200"], 12, 0)}
    ds = dataset([a, z1], (), progs)
    ds.students.update({aid: Student(aid, "Q") for aid in ids("b", 10)})
    ds.students["n1"] = Student("n1", "N")
    base = Schedule()
    locked_in(base, "20-200 A", ids("b", 10))
    sch = run(ds, base=base, keep_past_room=as_master(base))
    assert kept_whole(sch, base) and sch.section_counts() == {"20-200 A": 10} and over(sch) == [("R 1", 10, 4)]
    assert ("n1", "20-200") not in sch.assignments
    [u] = sch.unplaced
    assert (u.andrew_id, u.course) == ("n1", "20-200")
    assert u.reason.startswith("no seat") and u.reason.endswith("(not used by this build: Z1 is a Z section)")


def test_a_room_left_for_later_is_looked_at_again_once_another_move_frees_seats_and_says_it_depends_on_it():
    """Review finding: R 1 is looked at first and has nowhere to send a class; then 40-400 A is recommended R 3, which
    leaves R 2 49 seats free at R 1's moment, so 10-100 A is recommended R 2 instead of R 1 being flagged. PR 4b-1:
    that second recommendation fits only if the first is accepted, and says so (it records the move it depends on)."""
    a = section("10-100", "A", "R 1", 60, 45, ("MW", 570, 700))
    b = section("20-200", "A", "R 1", 60, 45, ("MW", 570, 700))
    c = section("30-300", "A", "R 2", 100, 45, MW930)
    d = section("40-400", "A", "R 2", 100, 45, MW930)
    e = section("50-500", "A", "R 3", 56, 40, ("MW", 660, 700))
    ds = dataset([a, b, c, d, e])
    load = {"10-100 A": 31, "20-200 A": 31, "30-300 A": 51, "40-400 A": 50, "50-500 A": 0}
    plan = plan_room_moves(ds, load)
    assert [(r.sections[0], r.from_room, r.to_room) for r in plan.recommendations] == [
        ("40-400 A", "R 2", "R 3"), ("10-100 A", "R 1", "R 2")]
    first, second = plan.recommendations
    assert not first.depends_on and second.depends_on == ("40-400 A|MW|570|650|F|R2",)
    assert second.words().endswith("It fits only once you accept 40-400 A first.")
    assert not plan.flags and not plan_room_moves(accepted(ds, plan, load), load).recommendations, "nothing left to recommend"
    # accepted together, both apply; the second alone no longer fits (its seats are 40-400 A's until it leaves)
    decisions = [x for r in plan.recommendations for x in r.decisions()]
    moved, statuses, _ = apply_decisions(ds, decisions, load)
    assert [s.status for s in statuses] == [APPLIES, APPLIES] and moved.sections["10-100 A"].meetings[0].room == "R 2"
    _, statuses, _ = apply_decisions(ds, second.decisions(), load)
    assert [(s.status, s.why) for s in statuses] == [(NO_FIT, "no longer fits; decide again")]
    # once 40-400 A's move is a decision, the recommendation for R 1 depends on that decision (revoking it reopens it)
    moved, _, applied = apply_decisions(ds, first.decisions(), load)
    [again] = plan_room_moves(moved, load, applied).recommendations
    assert again.sections == ["10-100 A"] and again.depends_on == ("40-400 A|MW|570|650|F|R2",)


def test_a_meeting_with_nowhere_to_go_never_hides_another_meeting_of_the_same_sections():
    """2026-11-19 (review of #135). 10-100 A and 20-200 A share R 1 (60 seats) on Monday and on Thursday, each day a
    meeting row of its own; R 2 is taken on Monday only. Monday's meetings have nowhere to go. The planner marked the
    room stuck by its sections, not their meetings, so Thursday's were never looked at: nothing was recommended and
    R 1 was flagged for both days, although R 2 is empty on Thursday. Now Thursday's meeting is recommended R 2 and
    only Monday stays flagged, whichever row comes first. One row for both days moves as one meeting, so it has
    nowhere to go and both days stay flagged."""
    mon, thu = ("M", 570, 650), ("R", 570, 650)
    busy = section("30-300", "A", "R 2", 60, 60, mon)
    load = {"10-100 A": 40, "20-200 A": 40, "30-300 A": 60}
    for first, second in ((mon, thu), (thu, mon)):
        a = section("10-100", "A", "R 1", 60, 40, first, second)
        b = section("20-200", "A", "R 1", 60, 40, first, second)
        ds = dataset([a, b, busy])
        plan = plan_room_moves(ds, load)
        assert [(r.sections, r.days, r.from_room, r.to_room, r.clears) for r in plan.recommendations] == [
            (["10-100 A"], "R", "R 1", "R 2", True)], first
        assert [(f.room, f.days, f.students, f.seats) for f in plan.flags] == [("R 1", "M", 80, 60)], first
        # accepted, Thursday is within its seats and nothing more is recommended
        after = plan_room_moves(accepted(ds, plan, load), load)
        assert not after.recommendations and [f.days for f in after.flags] == ["M"]
    # the same classes with only the Thursday rows: the same recommendation, so Monday's rows never changed it
    only = plan_room_moves(dataset([section("10-100", "A", "R 1", 60, 40, thu), section("20-200", "A", "R 1", 60, 40, thu),
                                    busy]), load)
    assert moves(only) == [("10-100 A", "R 2")] and not only.flags
    both = ("MR", 570, 650)
    one_row = plan_room_moves(dataset([section("10-100", "A", "R 1", 60, 40, both), section("20-200", "A", "R 1", 60, 40, both),
                                       busy]), load)
    assert not one_row.recommendations
    assert [(f.room, f.days, f.students, f.seats) for f in one_row.flags] == [("R 1", "MR", 80, 60)]


def test_a_flag_names_each_time_it_is_over_and_the_seats_a_class_that_could_move_needs():
    """Review findings: the same classes over-full on M 9:30 and on W 2:00 are two flags with their own times, and the
    seats named are what a class that could move needs (an empty class, never tried, is not the one named)."""
    a = section("10-100", "A", "R 1", 60, 40, ("M", 570, 650), ("W", 840, 920))
    b = section("20-200", "A", "R 1", 60, 40, ("M", 570, 650), ("W", 840, 920))
    empty = section("30-300", "A", "R 1", 60, 10, ("M", 570, 650))
    ds = dataset([a, b, empty], rooms=[("R 2", 20)])
    load = {"10-100 A": 35, "20-200 A": 35, "30-300 A": 0}
    plan = plan_room_moves(ds, load)
    assert not plan.recommendations
    assert [(f.days, f.start, f.end, f.need) for f in plan.flags] == [("M", 570, 650, 40), ("W", 840, 920, 40)]
    assert plan.flags[1].words() == ("R 1, W 2:00PM-3:20PM: 70 students in 60 seats (10-100 A 35, 20-200 A 35) and no free "
                                     "room with 40 seats at that time. Move a class to a larger room or lower a max.")


def test_a_moved_class_with_no_typed_max_counts_what_its_new_room_lets_it_hold():
    """Review finding: with no typed max a class's need is its limit, and a limit worked out from its room changes with
    the room. 10-100 A goes to R 2 (90 seats) and may then hold 90, so 30-300 A (need 40) no longer fits beside it there
    (counted at its old 50 it did): R 4 is flagged instead of R 2 being promised 130 seats' worth of classes."""
    def plain(course, room, seats, *meetings):
        return Section(course, "A", f"Course {course}", 12, "F", [Meeting(*m) for m in meetings], seats, 0, room, seats)
    a = plain("10-100", "R 1", 50, ("MW", 570, 650))
    b = plain("20-200", "R 1", 50, ("MW", 570, 650))
    c = plain("30-300", "R 4", 40, ("MW", 600, 650))
    d = plain("40-400", "R 4", 40, ("MW", 600, 650))
    ds = Dataset({s.key: s for s in (a, b, c, d)}, {}, {"P": Program("P", [], 0, 0)}, {}, rooms=[("R 2", 90)])
    load = {"10-100 A": 30, "20-200 A": 30, "30-300 A": 25, "40-400 A": 25}
    plan = plan_room_moves(ds, load)
    assert accepted(ds, plan, load).sections["10-100 A"].capacity == 90
    assert moves(plan) == [("10-100 A", "R 2")]
    assert [(f.room, f.need) for f in plan.flags] == [("R 4", 40)]


def test_with_no_typed_max_a_move_is_recommended_only_if_it_fits_as_its_decision_will_count_it():
    """Codex review (#144): with no typed max a class's need is its limit, and a limit worked out from its room is
    worked out again from the room it moves to. The planner judged 10-100 A (limit 20, 25 locked students) into R 2 at
    its old need of 25 beside 20-200 A (10): 35 of 40 seats. Applied, the decision gives it R 2's 40 seats as its limit,
    40 + 10 = 50, so it read "no longer fits" and the same move was recommended again on every click of Accept
    recommendations and build. A candidate move is now judged on the needs it will have once applied."""
    def plain(course, room, seats, limit):
        return Section(course, "A", f"Course {course}", 12, "F", [Meeting(*MW930)], limit, 0, room, seats)
    # 10-100 A's limit is its room's (20); 20-200 A's is its own 10, in a 40-seat room
    ds = Dataset({s.key: s for s in (plain("10-100", "R 1", 20, 20), plain("20-200", "R 2", 40, 10))}, {},
                 {"P": Program("P", [], 0, 0)}, {})
    ds.students.update({aid: Student(aid, "P") for aid in ids("a", 25) + ids("b", 10)})
    base = Schedule()
    locked_in(base, "10-100 A", ids("a", 25))
    locked_in(base, "20-200 A", ids("b", 10))
    check = room_check(ds, base)
    assert ("10-100 A", "R 2") not in moves(check.plan), "R 2 can't hold it once its limit is R 2's 40"
    # whatever is recommended, accepting all of it applies every decision and recommends none of them again
    accepted = [d for r in check.plan.recommendations for d in r.decisions()]
    again = room_check(ds, base, None, accepted)
    assert all(s.status == APPLIES for s in again.statuses)
    assert not {r.id for r in again.plan.recommendations} & {r.id for r in check.plan.recommendations}


# ---------- rule A: Erin's decisions ----------

def test_a_decision_applies_while_its_meeting_matches_and_reads_stale_or_done_once_the_files_change():
    """PR 4b-1: a decision is keyed by the section and the meeting's identity (days, start, end, mini, from-room),
    never the row index. It applies while that meeting is still in that room; a re-upload that moves the meeting's time
    or room leaves it "no longer matches the files" (or "already in" its target), and it is not applied."""
    a = section("10-100", "A", "R 1", 60, 40, ("F", 660, 740), MW930 + ("R 1", 60))
    ds = dataset([a, section("20-200", "A", "R 1", 60, 40, MW930)], rooms=[("R 2", 50)])
    d = Decision("10-100 A", "MW", 570, 650, "F", "R 1", "R 2")
    moved, [st], applied = apply_decisions(ds, [d], {})
    assert (st.status, st.why) == (APPLIES, "moves to R 2") and applied == [(d, 1)]
    assert [m.room for m in moved.sections["10-100 A"].meetings] == ["", "R 2"] and moved.sections["10-100 A"].room == "R 1"
    # the meeting's rows swapped places in the files: the identity still finds it (never the row index)
    swapped = dataset([section("10-100", "A", "R 1", 60, 40, MW930 + ("R 1", 60), ("F", 660, 740)),
                       section("20-200", "A", "R 1", 60, 40, MW930)], rooms=[("R 2", 50)])
    assert apply_decisions(swapped, [d], {})[0].sections["10-100 A"].meetings[0].room == "R 2"
    # a re-upload moved the meeting to 10:00: no longer matches
    later = dataset([section("10-100", "A", "R 1", 60, 40, ("F", 660, 740), ("MW", 600, 680, "R 1", 60))], rooms=[("R 2", 50)])
    same, [st], applied = apply_decisions(later, [d], {})
    assert same is later and (st.status, st.why) == (STALE, "no longer matches the files; decide again") and not applied
    # the files now put it in R 2 themselves: done, nothing to apply
    there = dataset([section("10-100", "A", "R 1", 60, 40, ("F", 660, 740), MW930 + ("R 2", 50))])
    assert apply_decisions(there, [d], {})[1][0].status == DONE


def test_decisions_into_one_room_are_kept_oldest_first_and_the_one_that_no_longer_fits_reads_no_fit():
    """Three decisions into R 2 (80 seats), each needing 40 (30 students, a max of 40): any two fit, all three need
    120. Oldest first, the third is "no longer fits"; the first two stand. A unit's decisions stand or fall together."""
    a = section("10-100", "A", "R 1", 60, 40, MW930)
    b = section("20-200", "A", "R 1", 60, 40, MW930)
    c = section("30-300", "A", "R 1", 60, 40, MW930)
    ds = dataset([a, b, c], rooms=[("R 2", 80)])
    load = {"10-100 A": 30, "20-200 A": 30, "30-300 A": 30}
    da = Decision("10-100 A", "MW", 570, 650, "F", "R 1", "R 2")
    db = Decision("20-200 A", "MW", 570, 650, "F", "R 1", "R 2")
    dc = Decision("30-300 A", "MW", 570, 650, "F", "R 1", "R 2")
    _, statuses, applied = apply_decisions(ds, [da, db, dc], load)
    assert [s.status for s in statuses] == [APPLIES, APPLIES, NO_FIT] and [d for d, _ in applied] == [da, db]
    # a unit: one member gone (its meeting no longer in R 1), the other falls with it
    ua = Decision("10-100 A", "MW", 570, 650, "F", "R 1", "R 2", unit=(da.id, "20-200 A|MW|570|650|F|R9"))
    _, statuses, applied = apply_decisions(ds, [ua], load)
    assert [s.status for s in statuses] == [STALE] and not applied


def test_the_engine_places_into_the_decided_room_and_keeps_every_master_lock():
    """Re-pinned 2026-11-11 (PR 4b-1): before, the engine MOVED the smaller class out of R 1 on its own. Now it only
    recommends it, and the room moves when Erin's decision is passed in: the placement then reads the true rooms,
    so the class left in R 1 may fill it to its seats. Re-pinned 2026-11-20: without the decision nothing moves and
    nobody is taken out either (the fire limit brought R 1 back to its 60 seats before): the office's 94 rows stay and
    R 1 is flagged at 94 in 60; the ten new students go to 20-200 B, never into R 1."""
    a = section("10-100", "A", "R 1", 60, 44, MW930)
    b = section("20-200", "A", "R 1", 60, 45, MW930)
    b2 = section("20-200", "B", "R 9", 100, 45, ("TR", 570, 650))
    progs = {"P": Program("P", ["20-200"], 12, 0), "Q": Program("Q", [], 0, 0)}
    ds = dataset([a, b, b2], ids("x", 10), progs, rooms=[("R 2", 50)])
    ds.students.update({aid: Student(aid, "Q") for aid in ids("a", 40) + ids("b", 54)})  # the office's rows only
    base = Schedule()
    locked_in(base, "10-100 A", ids("a", 40))
    locked_in(base, "20-200 A", ids("b", 54))
    plain = run(ds, base=base, keep_past_room=as_master(base))
    assert [(r.sections, r.to_room) for r in plain.room_recommendations] == [(["10-100 A"], "R 2")]
    assert plain.moved_dataset is None and kept_whole(plain, base), "nothing moves on its own, room or student"
    assert over(plain) == [("R 1", 94, 60)]
    assert all(plain.assignments[(x, "20-200")] == "20-200 B" for x in ids("x", 10)), "nobody new in the full room"
    decisions = plain.room_recommendations[0].decisions()
    sch = run(ds, base=base, decisions=decisions, keep_past_room=as_master(base))
    assert [d.status for d in sch.room_decisions] == [APPLIES] and not sch.room_recommendations and not sch.fire_limit
    moved = sch.moved_dataset
    assert moved.sections["10-100 A"].meetings[0].room == "R 2" and ds.sections["10-100 A"].meetings[0].room == ""
    assert all(sch.assignments[p] == base.assignments[p] and p in sch.locked for p in base.locked), "Master rows kept"
    assert not hard_conflicts(moved, sch) and not sch.room_flags
    # the same-moment check reads the moved room: R 1 holds 20-200 A alone, R 2 holds 10-100 A
    occ = Occupancy(moved)
    load = {k: s.enrolled + sch.section_counts().get(k, 0) for k, s in moved.sections.items()}
    assert occ.pool(load, "20-200 A")[3] == "R 1" and occ.pool(load, "20-200 A")[2] == []
    assert occ.pool(load, "10-100 A")[3] == "R 2" and not occ.over_max_events(load)[1], "no room past its seats"


def test_with_the_old_flag_no_room_is_filled_past_its_seats_and_nothing_moves_after_placement():
    """Re-pinned 2026-11-10 (PR 2). This used to pin the "after" room move: with the switch on, 50 students filled
    70-700 A past its 40-seat room and the check after placement moved it to R 9. The switch is gone (its flag is
    ignored), so the engine stops at R 1's 40 seats, lists the rest, and nothing is recommended or moved (PR 4b-1:
    nothing ever moves on its own; the office's own rows don't fill R 1). The reason names the room that binds and the
    locked clash."""
    a = section("70-700", "A", "R 1", 40, 30, MW930)
    clash = section("80-800", "A", "R 5", 30, 30, MW930)
    progs = {"P": Program("P", ["70-700"], 12, 0), "Q": Program("Q", ["70-700", "80-800"], 24, 0)}
    ds = dataset([a, clash], ids("s", 50), progs, rooms=[("R 9", 60)])
    ds.students["q000"] = Student("q000", "Q")
    base = Schedule()
    locked_in(base, "80-800 A", ["q000"])
    sch = run(ds, Settings.from_dict({"allow_over_capacity": True}), base=base)
    assert sch.section_counts()["70-700 A"] == 40 and len(sch.unplaced) == 11
    assert not sch.room_recommendations and not sch.room_flags and not sch.fire_limit and sch.moved_dataset is None
    [left] = [u for u in sch.unplaced if u.andrew_id == "q000"]
    assert left.reason.endswith("A full (40 / 40 in R 1 (40 seats; the max is 30)), blocked by 80-800 A (locked)"), left.reason
    assert sch.assignments == run(ds, base=base).assignments


def test_the_schedule_op_recommends_and_sends_back_only_the_decided_sections():
    """Re-pinned 2026-11-11 (PR 4b-1): the op used to send back the sections the engine MOVED. Now it sends the
    recommendations as data (never applied) and, given Erin's decisions (`room_decisions`), the sections they moved.
    Re-pinned 2026-11-20: `kept_locked` was pinned as 94 less the rows the fire limit took out or transferred (60).
    Nobody is taken out now: all 94 are kept at their sections, 20-200 B (20 seats) takes none of them, and the answer
    names R 1 at 94 in 60 seats until the recommendation is accepted."""
    a = section("10-100", "A", "R 1", 60, 44, MW930)
    b = section("20-200", "A", "R 1", 60, 45, MW930)
    b2 = section("20-200", "B", "R 3", 20, 45, ("TR", 570, 650))
    ds = dataset([a, b, b2], ids("a", 40) + ids("b", 54), rooms=[("R 2", 50)])
    base = Schedule()
    locked_in(base, "10-100 A", ids("a", 40))
    locked_in(base, "20-200 A", ids("b", 54))
    body = {"op": "schedule", "dataset": dataset_to_json(ds), "settings": {}, "locks": "keep", "master_seed": seed_of(base)}
    body["assignments"], body["unplaced"] = schedule_to_json(base)
    answer = dispatch(body)
    assert [r["to_room"] for r in answer["room_recommendations"]] == ["R 2"] and answer["moved_sections"] == []
    assert any(w.startswith("1 room recommendation(s) not accepted") for w in answer["warnings"])
    assert answer["fire_limit"] == [] and answer["fire_outside"] == [] and answer["kept_locked"] == 94
    # every locked row is still locked where it was: none went to 20-200 B
    locked_rows = {(r[0], r[2]) for r in answer["assignments"] if r[3]}
    assert locked_rows == {(x, "10-100 A") for x in ids("a", 40)} | {(x, "20-200 A") for x in ids("b", 54)}
    assert [(f["room"], f["students"], f["seats"]) for f in answer["room_flags"]] == [("R 1", 94, 60)]
    [note] = [w for w in answer["warnings"] if "OVER ROOM" in w]
    assert "R 1, MW 9:30AM-10:50AM: 94 students in 60 seats, 34 over (10-100 A 40, 20-200 A 54)" in note
    assert ROOM_CHECK_WARNING not in answer["warnings"]
    decided = dispatch({**body, "room_decisions": answer["room_recommendations"][0]["decisions"]})
    assert decided["room_decisions"] == [{"id": "10-100 A|MW|570|650|F|R1", "section": "10-100 A", "status": "applies",
                                          "why": "moves to R 2"}]
    assert decided["moved_sections"] == [{**dataset_to_json(ds)["sections"][0],
                                          "meetings": [{"days": "MW", "start": 570, "end": 650, "room": "R 2", "room_capacity": 50}],
                                          "room": "R 2", "room_capacity": 50}]
    assert decided["room_recommendations"] == [] and decided["fire_limit"] == [] and decided["kept_locked"] == 94
    assert decided["room_flags"] == [] and not [w for w in decided["warnings"] if "OVER ROOM" in w]


def test_the_room_check_op_answers_before_a_build_with_a_verdict_the_app_can_check():
    """PR 4b-1: room_check runs on what the build will use (the same locks and scope) and answers the decisions'
    statuses, the recommendations and a verdict stamped with its inputs. The engine's handler signs it with a key
    derived from the activity log's (audit_chain.sign_room_verdict; room-decisions-store.ts verdictSig is the
    twin)."""
    a = section("10-100", "A", "R 1", 60, 44, MW930)
    b = section("20-200", "A", "R 1", 60, 45, MW930)
    ds = dataset([a, b], ids("a", 40) + ids("b", 54), rooms=[("R 2", 50), ("R 3", 70)])
    base = Schedule()
    locked_in(base, "10-100 A", ids("a", 40))
    locked_in(base, "20-200 A", ids("b", 54))
    body = {"op": "room_check", "dataset": dataset_to_json(ds), "locks": "keep",
            "stamp": {"term_id": "t1", "dataset_id": "d1", "head_version_id": None, "decisions_key": "k0", "rooms_key": "r0"}}
    body["assignments"], body["unplaced"] = schedule_to_json(base)
    answer = dispatch(body)
    [rec] = answer["recommendations"]
    assert rec["to_room"] == "R 2" and rec["alternatives"] == [{"room": "R 3", "seats": 70}] and answer["decisions"] == []
    v = answer["verdict"]
    digest = room_check_digest("t1", body["dataset"], [], "keep", body["assignments"], body["unplaced"], None)
    assert v == {"v": 1, "term_id": "t1", "dataset_id": "d1", "head_version_id": None, "decisions_key": "k0",
                 "rooms_key": "r0", "locks": "keep", "programs": [], "input_digest": digest,
                 "recommendations": [{"id": rec["id"], "ids": [rec["id"]], "rooms": ["R 2", "R 3"], "depends_on": [],
                                      "decisions": rec["decisions"]}]}
    # EGM review (2026-11-11): the digest covers everything the check ran on, so a doctored input reads as another check
    # (the decision write works it out again from Firestore: room-decisions-store.ts, and refuses a mismatch)
    rows = [r[:3] + [False] for r in body["assignments"]]
    assert dispatch({**body, "assignments": rows})["verdict"]["input_digest"] != digest
    assert dispatch({**body, "stamp": {**body["stamp"], "term_id": "t2"}})["verdict"]["input_digest"] != digest
    # with the locks ignored, the office's rows are gone and nothing is over
    assert dispatch({**body, "locks": "ignore"})["recommendations"] == []
    signed = audit_chain.sign_room_verdict(v, {"AUDIT_HMAC_KEYS": "t1:" + "ab" * 32})
    assert signed["kid"] == "t1" and len(signed["sig"]) == 64
    assert audit_chain.sign_room_verdict(signed, {"AUDIT_HMAC_KEYS": "t1:" + "ab" * 32}) == signed, "kid and sig left out"
    assert audit_chain.sign_room_verdict(v, {})["sig"] is None
    # a known signature (the TypeScript twin is pinned to the same value in room-decisions.test.mjs). EGM review: signed
    # with a key derived from the activity log's (HMAC(key, "room_check:v1")), never the key itself
    small = {"v": 1, "dataset_id": "d1", "head_version_id": None, "decisions_key": "", "rooms_key": "", "locks": "keep",
             "programs": [], "recommendations": []}
    assert audit_chain.sign_room_verdict(small, {"AUDIT_HMAC_KEYS": "t1:" + "ab" * 32})["sig"] == KNOWN_SIG
    text = audit_chain.ROOM_VERDICT_PREFIX + audit_chain.canonical_json(small)
    plain = hmac.new(bytes.fromhex("ab" * 32), text.encode(), hashlib.sha256).hexdigest()
    assert plain != KNOWN_SIG, "not the activity log's key itself"


KNOWN_SIG = "e5e13f135eb0ecaf580a61bcde028adad5bc00dd15ee9ace158484e8d2213c07"


def test_the_room_check_digest_is_the_apps_canonical_json():
    """The digest's twin is room-decisions-store.ts roomCheckDigest (hash.ts canonicalJson over the snake_case body),
    pinned to the same value in room-decisions.test.mjs: a whole float prints as JavaScript prints it, keys sort by
    UTF-16 code unit, text stays as typed."""
    ds = {"sections": [{"course": "95-703", "section": "A", "units": 6.0, "title": "Caf\u00e9 \u00e9t\u00e9",
                        "meetings": [{"days": "MW", "start": 540, "end": 620, "room_capacity": 40}], "z": 0.1, "a": 1.5e-7}],
          "students": [], "b_key": True, "B_key": None}
    decision = {"section": "95-703 A", "days": "MW", "start": 540, "end": 620, "mini": "F", "from_room": "HBH 1002",
                "to_room": "HBH 2000"}
    assert room_check_digest("t1", ds, ["BIDA"], "keep", [["x1", "95-703", "95-703 A", True]],
                             [["x2", "95-703", "no seat"]], [decision]) == KNOWN_DIGEST


KNOWN_DIGEST = "15b2710c53b13db0c3a1c26241c3b8ec12397ce54e3ce72906a76228bb16b571"


# ---------- rule B: the balancing order ----------

def _course(n_students, rooms, maxes, others=()):
    """One course 70-700 with a section per (room, seats); every student needs it."""
    secs = [section("70-700", chr(65 + i), room, seats, mx, (days, 570, 650))
            for i, ((room, seats, days), mx) in enumerate(zip(rooms, maxes))]
    progs = {"P": Program("P", ["70-700"], 12, 0)}
    return dataset(secs + list(others), ids("s", n_students), progs)


def test_a_room_that_caps_one_section_sends_the_rest_to_the_other_never_40_2():
    """61 students, two sections with a max of 40. A's room (50 seats) is shared at its moment with a locked class that
    keeps 26 of them, so A holds 24 at most: it ends at 24, the target its room lets it reach (re-pinned 2026-11-10,
    PR 3: the targets are by typed max capped at the reach, 24 / 37, and the fill cost reads the same weights; it ended
    at 23, within the old per-section band), and B takes the other 37, never past the room. With the
    partner keeping 19, A may hold 31 and the course ends 31 / 30 (29 / 32 before PR 3): a gap of 1 from the even 30.5,
    never lopsided (40 / 2 would be the room's seats taken first). Both also hold on the engine before the
    owner's balancing order (the room ceiling is the seat rule's): regression guards; the new order past the max is
    pinned by the two tests after the next one and by Set B (test_live_setb.py)."""
    for partner, expect in ((26, (24, 37)), (19, (31, 30))):
        other = section("80-800", "A", "R 1", 50, partner, ("MW", 570, 650))
        ds = _course(61, [("R 1", 50, "MW"), ("R 2", 60, "TR")], [40, 40], [other])
        for aid in ids("o", partner):
            ds.students[aid] = Student(aid, "Q")
        ds.programs["Q"] = Program("Q", [], 0, 0)
        base = Schedule()
        locked_in(base, "80-800 A", ids("o", partner))
        sch = run(ds, base=base)
        counts = sch.section_counts()
        assert (counts["70-700 A"], counts["70-700 B"]) == expect and not sch.unplaced, partner
        assert counts["70-700 A"] + partner <= 50


def test_evenness_past_the_max_never_overflows_a_room():
    """70 students, two sections with a max of 30: the extra ten go past the max only up to each room (A's holds 32),
    so A stops at 32 and B takes 38: as even as the rooms allow, nobody listed, nobody past a room. The placement
    already spreads it this way before the owner's order (a regression guard)."""
    ds = _course(70, [("R 1", 32, "MW"), ("R 2", 60, "TR")], [30, 30])
    sch = run(ds)
    counts = sch.section_counts()
    assert (counts["70-700 A"], counts["70-700 B"]) == (32, 38) and not sch.unplaced
    load = {k: counts.get(k, 0) for k in ds.sections}
    assert not Occupancy(ds).over_max_events(load)[1]


def test_below_the_max_evenness_wins_and_the_max_stays_the_planning_target():
    """50 students in two sections with a max of 30 and rooms of 60: 25 / 25, nobody past a max although the rooms
    have seats. With 10 locked in A first, the engine still ends level. Regression guards: the split below the max is
    the one from before the owner's order."""
    ds = _course(50, [("R 1", 60, "MW"), ("R 2", 60, "TR")], [30, 30])
    counts = run(ds).section_counts()
    assert (counts["70-700 A"], counts["70-700 B"]) == (25, 25)
    base = Schedule()
    locked_in(base, "70-700 A", ids("s", 10))
    counts = run(ds, base=base).section_counts()
    assert (counts["70-700 A"], counts["70-700 B"]) == (25, 25)


def test_targets_past_the_max_are_even_up_to_each_room():
    ds = _course(76, [("R 1", 60, "MW"), ("R 2", 60, "TR")], [30, 30])
    occ = Occupancy(ds)
    occ.raise_to_room(ds, {k: 0 for k in ds.sections})
    secs = list(ds.sections.values())
    # under the maxes the split is the seats' (as before)
    assert proportional_targets(secs, {"70-700 A": 20, "70-700 B": 30}, occ) == {"70-700 A": 25.0, "70-700 B": 25.0}
    # past them: level, each held to what its room lets it reach
    t = proportional_targets(secs, {"70-700 A": 45, "70-700 B": 31}, occ)
    assert abs(t["70-700 A"] - 38) < 1e-6 and abs(t["70-700 B"] - 38) < 1e-6
    ds = _course(76, [("R 1", 33, "MW"), ("R 2", 60, "TR")], [30, 30])
    occ = Occupancy(ds)
    occ.raise_to_room(ds, {k: 0 for k in ds.sections})
    t = proportional_targets(list(ds.sections.values()), {"70-700 A": 30, "70-700 B": 46}, occ)
    assert abs(t["70-700 A"] - 33) < 1e-6 and abs(t["70-700 B"] - 43) < 1e-6
    # (2026-11-10: the `past_rooms` split for the old switch's overflow, 38 / 38 past R 1's seats, is gone with it)


def test_the_rebalance_evens_a_course_past_its_max_into_a_section_whose_room_has_the_seat():
    """45 / 31 past maxes of 30, rooms of 60: before, nobody moved (B was past its max); now B takes students up to
    within the band of 38 / 38. Locked rows never move."""
    ds = _course(76, [("R 1", 60, "MW"), ("R 2", 60, "TR")], [30, 30])
    st = _State(ds, Settings(), Schedule(), load={k: 0 for k in ds.sections})
    st.occ.raise_to_room(ds, {k: 0 for k in ds.sections})
    everyone = ids("s", 76)
    for i, aid in enumerate(everyone):
        st.add(aid, ds.sections["70-700 A" if i < 45 else "70-700 B"])
    st.schedule.locked.add((everyone[0], "70-700"))
    assert _rebalance(st, set(everyone)) > 0
    assert abs(st.load["70-700 A"] - 38) <= BALANCE_BAND and abs(st.load["70-700 B"] - 38) <= BALANCE_BAND
    assert st.schedule.assignments[(everyone[0], "70-700")] == "70-700 A"


# ---------- the fire limit, narrowed (the owner, 2026-11-20) ----------
# Past a room's seats a build keeps only the Master sheet's own placements and rows saved with the room confirmed. The
# tests above pass the base's locks as the Master sheet's own (as_master) and pin that they stay. The tests below are
# the fire-limit scenarios of 2026-11-11 to 2026-11-20, run as they were, with nothing protected: the same locks read as
# hand locks, rebuild locks or Ask locks with no room confirm, so the build moves them or leaves them for a person.


def test_no_room_fits_nothing_is_recommended_and_the_fire_limit_keeps_the_room_at_its_seats():
    """Re-pinned 2026-11-11 (PR 4b-1, Parth: "flag and do not overfill, as that is a fire hazard"). This pinned a room
    left at 96 in 60 seats by the office's own locked rows, flagged and never refilled. It is still flagged (no room
    fits, nothing recommended), and the build now keeps it at its 60 seats: from the section furthest past its own max
    first (20-200 A, 54 of 45), a student with another section of the course free at that time first (20-200 B), then
    by Andrew ID; 10-100 has no other section, so its students are left unplaced with the reason."""
    a = section("10-100", "A", "HBH 1206", 60, 44, MW930)
    b = section("20-200", "A", "HBH 1206", 60, 45, MW930)
    c = section("20-200", "B", "HBH 1", 30, 45, ("TR", 570, 650))
    remote = section("50-500", "A", "CMU REMOTE", 999, 999, ("T", 0, 30))
    progs = {"P": Program("P", ["20-200"], 12, 0), "Q": Program("Q", [], 0, 0)}
    ds = dataset([a, b, c, remote], ids("x", 5), progs, rooms=[("HBH 2", 40), ("ONLINE", 500)])
    ds.students.update({aid: Student(aid, "Q") for aid in ids("a", 42) + ids("b", 54)})  # the office's rows only
    base = Schedule()
    locked_in(base, "10-100 A", ids("a", 42))
    locked_in(base, "20-200 A", ids("b", 54))
    sch = run(ds, base=base)
    assert not sch.room_recommendations and sch.moved_dataset is None, "no physical room has 44 free at that moment"
    assert [f.words() for f in sch.unfit_rooms] == [
        "HBH 1206, MW 9:30AM-10:50AM: 96 students in 60 seats (10-100 A 42, 20-200 A 54) and no free room with 44 seats "
        "at that time. Move a class to a larger room or lower a max."]
    counts = sch.section_counts()
    assert counts["10-100 A"] + counts["20-200 A"] == 60 and not sch.room_flags, "kept at its seats"
    assert (counts["10-100 A"], counts["20-200 A"]) == (30, 30)
    out = [(f.andrew_id, f.from_key, f.to_key) for f in sch.fire_limit]
    assert out[:3] == [("b000", "20-200 A", "20-200 B"), ("b001", "20-200 A", "20-200 B"), ("b002", "20-200 A", "20-200 B")]
    assert sum(1 for x in out if x[2] == "20-200 B") == 24 and [x[0] for x in out if x[2] is None] == ids("a", 12)
    assert all((f.andrew_id, f.course) in base.locked for f in sch.fire_limit), "every one was a locked row"
    left = [u for u in sch.unplaced if u.andrew_id == "a000"]
    assert [u.reason for u in left] == [f"no seat: HBH 1206 is full on MW 9:30AM-10:50AM (60 seats); {FIRE_REASON}"]
    assert ("a000", "10-100") not in sch.locked
    # the five students who still need 20-200 are never put into the full room: B (30 seats) takes them
    assert all(sch.assignments[(x, "20-200")] == "20-200 B" for x in ids("x", 5))
    assert "CMUREMOTE" not in room_table(ds) and "ONLINE" not in room_table(ds), "placeholders are never candidates"
    # the op says so to the admin
    body = {"op": "schedule", "dataset": dataset_to_json(ds), "settings": {}, "locks": "keep"}
    body["assignments"], body["unplaced"] = schedule_to_json(base)
    answer = dispatch(body)
    [fire] = [w for w in answer["warnings"] if w.startswith("Fire limit:")]
    assert "HBH 1206 is full on MW 9:30AM-10:50AM (60 seats)" in fire and "Flagged: 10-100 A, 20-200 A." in fire
    assert "12 student(s) left for a person in Needs attention: a000 (10-100 A)" in fire
    assert len(answer["fire_limit"]) == 36 and answer["unfit_rooms"][0]["room"] == "HBH 1206"


def test_the_fire_limit_takes_the_section_furthest_past_its_max_first_and_never_moves_prior_enrollment():
    """The order of who is left out (Parth, 2026-11-11): the section furthest past its own max first (B1, 65 of 40),
    within it a student with another section of the course free at that time first, then by Andrew ID. A room its
    prior enrollment alone fills past its seats keeps them and is flagged: nobody can move enrolled seats."""
    a = section("90-710", "A", "R 1", 100, 50, ("F", 660, 740))
    b1 = section("94-804", "B1", "R 1", 100, 40, ("F", 660, 740), mini="1")
    b2 = section("94-804", "B2", "R 2", 40, 40, ("M", 660, 740), mini="1")
    progs = {"Q": Program("Q", [], 0, 0)}
    ds = dataset([a, b1, b2], (), progs)
    ds.students.update({aid: Student(aid, "Q") for aid in ids("a", 49) + ids("z", 65)})
    base = Schedule()
    locked_in(base, "90-710 A", ids("a", 49))
    locked_in(base, "94-804 B1", ids("z", 65))
    clash = section("11-111", "A", "R 9", 99, 99, ("M", 660, 740))  # z000 and z001 are busy when B2 meets
    ds.sections[clash.key] = clash
    locked_in(base, "11-111 A", ["z000", "z001"])
    sch = run(ds, base=base)
    out = [(f.andrew_id, f.to_key) for f in sch.fire_limit]
    assert len(out) == 114 - 100 and all(f.from_key == "94-804 B1" for f in sch.fire_limit)
    # the movable ones first (z002, z003, ...), into B2; z000 and z001, who can't, stay as long as others can go
    assert out == [(f"z{i:03d}", "94-804 B2") for i in range(2, 16)]
    # B2 full: the next ones are left out by Andrew ID (z000 first)
    base2 = Schedule()
    locked_in(base2, "90-710 A", ids("a", 49))
    locked_in(base2, "94-804 B1", ids("z", 65))
    locked_in(base2, "11-111 A", ["z000", "z001"])
    ds.sections["94-804 B2"] = section("94-804", "B2", "R 2", 5, 5, ("M", 660, 740), mini="1")
    sch = run(ds, base=base2)
    assert [(f.andrew_id, f.to_key) for f in sch.fire_limit] == (
        [(f"z{i:03d}", "94-804 B2") for i in range(2, 7)] + [("z000", None), ("z001", None)] + [(f"z{i:03d}", None) for i in range(7, 14)])
    # prior enrollment alone past the seats: kept, and flagged
    ds = dataset([section("10-100", "A", "R 1", 20, 30, MW930, enrolled=25)])
    sch = run(ds)
    assert not sch.fire_limit and [(f.room, f.students, f.seats) for f in sch.room_flags] == [("R 1", 25, 20)]


def test_the_fire_limit_runs_before_the_choice_groups_and_never_leaves_a_student_with_neither_alternative():
    """EGM review (2026-11-11): the fire limit ran after everything else, so a student whose files ask for 30-302 but
    whose Master row is locked in 30-301 (its alternative) read "already has an alternative: 30-301 A (locked)" on
    30-302, and then the fire limit took 30-301 away: neither. It now runs on the kept rows before the demand is read,
    so 30-302 is asked for and placed, and 30-301 is left out in the fire limit's words, never retried (never both)."""
    group = PlacementGroup("g", ("30-301", "30-302"), ("P",))
    alt = section("30-301", "A", "R 1", 2, 5, MW930)
    pick = section("30-302", "A", "R 2", 30, 30, ("TR", 570, 650))
    progs = {"P": Program("P", ["30-301", "30-302"], 24, 0), "Q": Program("Q", [], 0, 0)}
    ds = dataset([alt, pick], ["s1"], progs)
    ds.placement_groups.append(group)
    ds.placements["s1"] = {"g": "30-302"}
    ds.students.update({aid: Student(aid, "Q") for aid in ("t1", "t2")})
    base = Schedule()
    locked_in(base, "30-301 A", ["s1", "t1", "t2"])  # 3 in 2 seats; 30-301 has no other section
    sch = run(ds, base=base)
    assert sch.student_sections("s1") == {"30-302": "30-302 A"}
    assert not [u for u in sch.unplaced if u.reason.startswith(HELD_ALTERNATIVE)], "never 'already has 30-301 (locked)'"
    [left] = [u for u in sch.unplaced if u.andrew_id == "s1"]
    assert left.course == "30-301" and left.reason == (
        f"no seat: R 1 is full on MW 9:30AM-10:50AM (2 seats); {FIRE_REASON}; 30-302, its alternative in the files, is "
        "asked for instead")
    assert [(f.andrew_id, f.to_key, f.instead) for f in sch.fire_limit] == [("s1", None, "30-302")]
    assert sch.section_counts()["30-301 A"] == 2 and {("t1", "30-301"), ("t2", "30-301")} <= sch.locked


def test_a_fire_limit_row_in_a_fill_by_seats_group_keeps_a_needs_attention_row_naming_the_course_seated_instead():
    """Codex review (#144): a student the fire limit took out of a course in an "either, fill by seats" group was
    released into the demand, but the group asks for the GROUP, so the placement seated them in the other course and
    no row for the first course was written; the fire limit still recorded it with nowhere to go, and saving the run was
    refused (store.ts checkFireLimit matches each such record to a needs-attention row). Now every student it left out
    has that row, naming the course the build seated them in instead (the explicit-choice branch's words)."""
    group = PlacementGroup("g", ("30-301", "30-302"), ("P",))
    alt = section("30-301", "A", "R 1", 2, 5, MW930)
    other = section("30-302", "A", "R 2", 30, 30, ("TR", 570, 650))
    progs = {"P": Program("P", ["30-301", "30-302"], 24, 0), "Q": Program("Q", [], 0, 0)}
    ds = dataset([alt, other], ["s1"], progs)
    ds.placement_groups.append(group)
    ds.placements["s1"] = {"g": "ANY"}  # Erin's "either, fill by seats" (models.FILL_BY_SEATS)
    ds.students.update({aid: Student(aid, "Q") for aid in ("t1", "t2")})
    base = Schedule()
    locked_in(base, "30-301 A", ["s1", "t1", "t2"])  # 3 in 2 seats; 30-301 has no other section
    sch = run(ds, base=base)
    assert sch.student_sections("s1") == {"30-302": "30-302 A"}, "the group seated s1 in its other course"
    assert [(f.andrew_id, f.course, f.to_key, f.instead) for f in sch.fire_limit] == [("s1", "30-301", None, "30-302")]
    [left] = [u for u in sch.unplaced if u.andrew_id == "s1"]
    assert left.course == "30-301" and left.reason == (
        f"no seat: R 1 is full on MW 9:30AM-10:50AM (2 seats); {FIRE_REASON}; 30-302, its alternative in the files, is "
        "asked for instead")
    # the invariant the run's save checks: every student left out has a needs-attention row for that course
    listed = {(u.andrew_id, u.course) for u in sch.unplaced}
    assert all((f.andrew_id, f.course) in listed for f in sch.fire_limit if f.to_key is None)


def test_the_fire_limit_on_thousands_of_locked_students_takes_seconds_not_minutes():
    """Codex review (#144): 3,000 students locked in a 10-seat section of a 500-section term took about 71 s in the fire
    limit alone (past the hosted engine's 60 s): every removal rebuilt the room index and searched every student
    against the whole section list. Now one pass per over-full moment, the room index built once."""
    import time
    secs = [section(f"{10 + i // 100:02d}-{i:03d}", "A", f"R {i}", 40, 40, MW930) for i in range(499)]
    full = section("90-999", "A", "R full", 10, 10, ("TR", 570, 650))
    ds = dataset([*secs, full])
    ds.students.update({aid: Student(aid, "P") for aid in ids("s", 3000)})
    base = Schedule()
    locked_in(base, "90-999 A", ids("s", 3000))
    began = time.perf_counter()
    sch = run(ds, base=base)
    assert time.perf_counter() - began < 15.0
    assert sch.section_counts()["90-999 A"] == 10 and len(sch.fire_limit) == 2990
    assert [f.andrew_id for f in sch.fire_limit[:2]] == ["s000", "s001"], "still by Andrew ID"


def test_a_take_out_that_frees_a_seat_in_a_sibling_lets_the_next_student_move_there():
    """EGM review of round 4 (#144): R 1 (20 seats) holds 30-300 A (MW) with 20-200 B on Monday and 20-200 X on
    Wednesday. Monday is 24: B is taken from first and b000 has nowhere to go (X is full on Wednesday, 12 + 8); then
    a000 is taken out of A, which frees a Wednesday seat in X, so b001 moves to X and stays locked there. A memo of
    "B's students can't go anywhere" took b001 out instead, and an unlocked student took the seat."""
    a = section("30-300", "A", "R 1", 20, 10, ("MW", 540, 620))
    b = section("20-200", "B", "R 1", 20, 10, ("M", 540, 620))
    x = section("20-200", "X", "R 1", 20, 10, ("W", 540, 620))
    progs = {"P": Program("P", [], 0, 0), "Q": Program("Q", ["20-200"], 12, 0)}
    ds = dataset([a, b, x], ids("b", 12) + ids("a", 12) + ids("x", 8), progs)
    ds.students.update({aid: Student(aid, "Q") for aid in ("z0", "z1")})  # want 20-200 and hold no lock
    base = Schedule()
    locked_in(base, "20-200 B", ids("b", 12))
    locked_in(base, "30-300 A", ids("a", 12))
    locked_in(base, "20-200 X", ids("x", 8))
    sch = run(ds, base=base)
    assert ("b001", "20-200 B", "20-200 X") in [(f.andrew_id, f.from_key, f.to_key) for f in sch.fire_limit]
    assert sch.assignments[("b001", "20-200")] == "20-200 X" and ("b001", "20-200") in sch.locked


def test_a_take_out_that_ends_a_students_own_clash_lets_them_move():
    """EGM review of round 4 (#144): b1 holds 30-300 A (MF) and 20-200 B (F) in R 1 at once. B's sibling X meets on
    Monday when A does, so b1 can't go there while in A; once the fire limit takes b1 out of A, b1 can go to X."""
    a = section("30-300", "A", "R 1", 20, 10, ("MF", 540, 620))
    b = section("20-200", "B", "R 1", 20, 10, ("F", 540, 620))
    x = section("20-200", "X", "R 2", 40, 10, ("M", 540, 620))
    y = section("40-400", "Y", "R 3", 40, 10, ("M", 540, 620))
    ds = dataset([a, b, x, y], [f"b{i}" for i in range(12)] + ["c0"])
    base = Schedule()
    locked_in(base, "20-200 B", [f"b{i}" for i in range(12)])
    locked_in(base, "30-300 A", [f"b{i}" for i in range(1, 12)] + ["c0"])
    locked_in(base, "40-400 Y", ["b0"])
    sch = run(ds, base=base)
    assert ("b1", "20-200 B", "20-200 X") in [(f.andrew_id, f.from_key, f.to_key) for f in sch.fire_limit]
    assert sch.assignments[("b1", "20-200")] == "20-200 X" and ("b1", "20-200") in sch.locked


def test_a_room_known_only_from_the_room_sheet_is_kept_at_its_seats_and_the_pass_ends():
    """EGM review of round 4 (#144): R's seats (10) are only on the Room capacity sheet; its sections carry none, so the
    seat rule the transfers use did not know them, and the fire limit traded students between Monday and Tuesday
    without end (3ab06e3 stopped after a fixed count and left R past its seats). A transfer must fit the seats the fire
    limit counts: both moments end at 10."""
    a = section("20-200", "A", "R", 0, 20, MW930)
    b = section("20-200", "B", "R", 0, 20, ("TR", 570, 650))
    ds = dataset([a, b], ids("a", 15) + ids("b", 15), rooms=[("R", 10)])
    base = Schedule()
    locked_in(base, "20-200 A", ids("a", 15))
    locked_in(base, "20-200 B", ids("b", 15))
    sch = run(ds, base=base)
    # Codex review (#144): and the placement after it no longer seats them straight back (the sheet's seats are on the
    # rows: room_moves.with_sheet_seats), so the room ends at its seats, the ten in needs attention
    assert sch.section_counts() == {"20-200 A": 10, "20-200 B": 10} and len(sch.fire_limit) == 10
    assert len(sch.unplaced) == 10 and not sch.room_flags


def test_the_transfer_search_never_retries_every_student_who_could_not_move():
    """EGM review of round 4 (#144): with a sibling that has room and half the students clashing with it, each take-out
    searched again from the first Andrew ID (about a million checks). Each student's clash-free sections are kept
    until they move, and a section with no sibling to take one more is not searched at all."""
    import time
    secs = [section(f"{10 + i // 100:02d}-{i:03d}", "A", f"R {i}", 40, 40, MW930) for i in range(499)]
    full = section("90-999", "A", "R full", 10, 10, ("TR", 570, 650))
    sibling = section("90-999", "B", "R sib", 1500, 1500, ("TR", 660, 740))
    other = section("80-800", "A", "R other", 5000, 5000, ("TR", 660, 740))
    ds = dataset([*secs, full, sibling, other], ids("s", 3000))
    base = Schedule()
    locked_in(base, "90-999 A", ids("s", 3000))
    locked_in(base, "80-800 A", ids("s", 3000)[0::2])  # every other student clashes with B
    began = time.perf_counter()
    sch = run(ds, base=base)
    assert time.perf_counter() - began < 15.0
    assert sch.section_counts()["90-999 A"] == 10 and sch.section_counts()["90-999 B"] == 1500


def test_a_fire_limit_transfer_never_refills_a_room_and_each_student_is_one_record():
    """Verify review (#144): R 2's seats are known only from the room sheet (10), which the seat rule of _has_room does
    not read, so s1 was transferred into 30-301 B and then taken out of R 2 again (listed twice), and on other data the
    pass traded students between two moments without end. Re-pinned (EGM review of round 4): a transfer must fit the
    seats the fire limit counts, so s1 goes to B (R 2 then at its 10), s2 can't and is left out with the group's other
    course asked for instead, and every student has one record."""
    x = section("30-301", "A", "R 1", 2, 5, MW930)
    y = section("30-301", "B", "R 2", 0, 20, ("TR", 570, 650))
    other = section("30-302", "A", "R 3", 30, 30, ("F", 570, 650))
    e = section("40-401", "A", "R 4", 40, 40, ("TR", 570, 650))
    progs = {"P": Program("P", ["30-301", "30-302"], 24, 0), "Q": Program("Q", [], 0, 0)}
    ds = dataset([x, y, other, e], ["a0", "s1", "s2"], progs, rooms=[("R 2", 10)])
    ds.placement_groups.append(PlacementGroup("g", ("30-301", "30-302"), ("P",)))
    for aid in ("a0", "s1", "s2"):
        ds.placements[aid] = {"g": "ANY"}
    ds.students.update({aid: Student(aid, "Q") for aid in ["u1", "u2"] + ids("y", 9)})
    base = Schedule()
    locked_in(base, "30-301 A", ["s1", "s2", "u1", "u2"])
    locked_in(base, "30-301 B", ids("y", 9))
    locked_in(base, "40-401 A", ["a0"])
    sch = run(ds, base=base, programs={"P"})
    assert [(f.andrew_id, f.from_key, f.to_key, f.instead) for f in sch.fire_limit] == [
        ("s1", "30-301 A", "30-301 B", None), ("s2", "30-301 A", None, "30-302")]
    assert sch.section_counts()["30-301 B"] == 10 and ("s1", "30-301") in sch.locked and not sch.room_flags
    [row] = [u for u in sch.unplaced if (u.andrew_id, u.course) == ("s2", "30-301")]
    assert row.reason.endswith("30-302, its alternative in the files, is asked for instead")


def test_the_fire_limit_never_moves_a_student_outside_the_build_and_says_the_room_is_still_full():
    """EGM review (2026-11-11): the fire limit moved and unplaced students outside the build's programs (the engine
    keeps those as they are). It takes only the build's own students (P); Q's four rows stay where they are, and the
    room they alone put past its seats is reported, by name, not changed."""
    a = section("30-301", "A", "R 1", 3, 10, MW930)
    progs = {"P": Program("P", ["30-301"], 12, 0), "Q": Program("Q", ["30-301"], 12, 0)}
    ds = dataset([a], ["p1", "p2"], progs)
    ds.students.update({aid: Student(aid, "Q") for aid in ("q1", "q2", "q3", "q4")})
    base = Schedule()
    locked_in(base, "30-301 A", ["p1", "p2", "q1", "q2", "q3", "q4"])
    sch = run(ds, base=base, programs={"P"})
    assert [(f.andrew_id, f.to_key) for f in sch.fire_limit] == [("p1", None), ("p2", None)]
    assert all(sch.assignments[(q, "30-301")] == "30-301 A" for q in ("q1", "q2", "q3", "q4")), "outside rows kept"
    [o] = sch.fire_outside
    assert (o.room, o.seats, o.students) == ("R 1", 3, tuple((q, "30-301 A") for q in ("q1", "q2", "q3", "q4")))
    assert {u.andrew_id for u in sch.unplaced} == {"p1", "p2"}
    body = {"op": "schedule", "dataset": dataset_to_json(ds), "settings": {}, "locks": "keep", "programs": ["P"]}
    body["assignments"], body["unplaced"] = schedule_to_json(base)
    answer = dispatch(body)
    [fire] = [w for w in answer["warnings"] if w.startswith("Fire limit:")]
    assert ("R 1 is still past its 3 seats on MW 9:30AM-10:50AM: the rows past them are students outside this build's "
            "programs, which it never moves (q1 (30-301 A), q2 (30-301 A), q3 (30-301 A), q4 (30-301 A))") in fire
    assert answer["fire_outside"] == [{"room": "R 1", "seats": 3, "days": "MW", "start": 570, "end": 650, "mini": "F",
                                       "students": [{"andrew_id": q, "section": "30-301 A"} for q in ("q1", "q2", "q3", "q4")]}]


def test_a_fire_limit_transfer_into_a_friday_overlap_is_allowed_kept_locked_and_named():
    """EGM review (2026-11-11): the balance flags were read before the fire limit moved anyone, so a transfer into a
    Friday overlap was never named. A Friday overlap is allowed (never a Monday-to-Thursday clash): b000 goes to 20-200 B
    (F 11:00), which overlaps their locked 30-300 A, stays locked there, and the transfer says so."""
    a = section("20-200", "A", "R 1", 2, 5, MW930)
    b = section("20-200", "B", "R 2", 10, 10, ("F", 660, 740))
    friday = section("30-300", "A", "R 3", 10, 10, ("F", 690, 770))
    progs = {"Q": Program("Q", [], 0, 0)}
    ds = dataset([a, b, friday], (), progs)
    ds.students.update({aid: Student(aid, "Q") for aid in ids("b", 3)})
    base = Schedule()
    locked_in(base, "20-200 A", ids("b", 3))
    locked_in(base, "30-300 A", ["b000"])
    sch = run(ds, base=base)
    [f] = sch.fire_limit
    assert (f.andrew_id, f.from_key, f.to_key, f.friday, f.avoid_if) == ("b000", "20-200 A", "20-200 B", True, False)
    assert ("b000", "20-200") in sch.locked and sch.assignments[("b000", "20-200")] == "20-200 B"
    assert not hard_conflicts(ds, sch)
    body = {"op": "schedule", "dataset": dataset_to_json(ds), "settings": {}, "locks": "keep"}
    body["assignments"], body["unplaced"] = schedule_to_json(base)
    answer = dispatch(body)
    [fire] = [w for w in answer["warnings"] if w.startswith("Fire limit:")]
    assert "b000 20-200 A -> 20-200 B (into a Friday overlap)" in fire
    assert answer["fire_limit"][0]["friday"] is True


def test_a_section_with_no_meeting_time_takes_fire_limit_students_only_while_under_its_own_max():
    """EGM review (2026-11-11; Parth's rule, balance.py / occupancy.lift_untimed / room-fix.ts #143): a section with no
    meeting time has no room or time limits, so it is a transfer target, but only while under its own max (its lifted
    ceiling would take the whole room). 20-200 U1 (untimed, max 3) takes 3 of the 6 past R 1's seats; the other 3 are
    left out, and the placement never seats them there past its max either (the admin's override to make). An untimed
    section with no max on file is never a target."""
    a = section("20-200", "A", "R 1", 4, 20, MW930)
    u1 = Section("20-200", "U1", "Course 20-200", 12, "F", [], 3, 0, "", 0, max_enrollment=3)
    progs = {"Q": Program("Q", [], 0, 0)}
    ds = dataset([a, u1], (), progs)
    ds.students.update({aid: Student(aid, "Q") for aid in ids("b", 10)})
    base = Schedule()
    locked_in(base, "20-200 A", ids("b", 10))
    sch = run(ds, base=base)
    assert [(f.andrew_id, f.to_key) for f in sch.fire_limit] == (
        [(x, "20-200 U1") for x in ids("b", 3)] + [(x, None) for x in ("b003", "b004", "b005")])
    assert sch.section_counts() == {"20-200 A": 4, "20-200 U1": 3}
    ds.sections["20-200 U1"] = Section("20-200", "U1", "Course 20-200", 12, "F", [], 0, 0, "", 0, max_enrollment=0)
    sch = run(ds, base=base)
    assert all(f.to_key is None for f in sch.fire_limit) and len(sch.fire_limit) == 6
