"""Which rows a build keeps past a room's seats (the owner, 2026-11-20; build plan 8.2: the system shows an overage and
must not silently remove the office's existing placements merely to make the numbers fit).

The rule, pinned here on synthetic data only (Set B's own figures are in test_live_setb.py, the fire-limit scenarios in
test_room_moves.py, and the server's half with the shared Python and TypeScript case in
src/lib/build-keeps-placements.test.mjs and tests/fixtures/room_keep_vectors.json):

* a protected row (room_keep.protected_pairs: the Master sheet's own placement, or a row a person saved with the room
  confirmed) stays in its section, locked, also in a room it fills past its seats; so does every row of a student
  outside the build's programs;
* any other locked row in a room past its seats is moved, still locked, to another section of its course with space
  and no Monday to Thursday clash, or is left for a person with the fire limit's reason (engine.FIRE_REASON);
* the build itself never adds a student to a room at or past its seats: a room moment past its seats ends holding only
  protected rows, rows of students outside the build and prior enrollment;
* the room is listed with its numbers (Schedule.room_flags) and the run's note names it (webapi.kept_over_note);
* the op's independent check (webapi.rooms_the_build_grew) says so when a result breaks the rule.
"""
from __future__ import annotations

import random

import pytest

from scheduler.engine import FIRE_REASON, kept_rows, run
from scheduler.metrics import hard_conflicts, over_max_events
from scheduler.models import Dataset, Meeting, Program, Schedule, Section, Student
from scheduler.room_keep import protected_pairs
from scheduler.room_moves import over_moments, with_sheet_seats
from scheduler.webapi import (ROOM_CHECK_WARNING, dataset_to_json, dispatch, fire_limit_note, kept_over_note,
                              rooms_the_build_grew, schedule_to_json)

SLOTS = [("MW", 540, 620), ("MW", 630, 710), ("TR", 540, 620), ("TR", 630, 710), ("F", 540, 620)]


def section(course, letter, room, seats, max_, slot, mini="F"):
    return Section(course, letter, f"Course {course}", 12 if mini == "F" else 6, mini, [Meeting(*slot)],
                   min(max_, seats) if seats else max_, 0, room, seats, max_enrollment=max_)


def random_term(seed: int) -> tuple[Dataset, Schedule, set[str] | None, list[tuple[str, str, str]]]:
    """A small term with rooms shared at a time, two programs, and locked rows that put some rooms past their seats.
    The last item is a Master seed: about half the base rows, so a random part of the locks is protected."""
    rng = random.Random(seed)
    rooms = [(f"R {i}", rng.choice([4, 6, 8, 12])) for i in range(5)]
    sections = []
    for c in range(6):
        for letter in "ABC"[: rng.choice([1, 2, 3])]:
            room, seats = rng.choice(rooms)
            sections.append(section(f"{10 + c}-{100 + c}", letter, room, seats, rng.choice([4, 6, 10]), rng.choice(SLOTS),
                                    mini=rng.choice(["F", "F", "1", "2"])))
    courses = sorted({s.course for s in sections})
    programs = {"P": Program("P", rng.sample(courses, 3), 0, 0), "Q": Program("Q", rng.sample(courses, 3), 0, 0)}
    students = {f"{p.lower()}{i:02d}": Student(f"{p.lower()}{i:02d}", p) for p in programs for i in range(rng.choice([10, 16, 22]))}
    ds = Dataset({s.key: s for s in sections}, students, programs, {}, records_max=True)
    base = Schedule()
    for aid in students:  # the office's rows: any section of any course, seats or not, some locked and some not
        for course in rng.sample(courses, rng.choice([0, 1, 2, 3])):
            key = rng.choice([s.key for s in sections if s.course == course])
            base.assignments[(aid, course)] = key
            if rng.random() < 0.8:
                base.locked.add((aid, course))
    seed_rows = [(a, c, k) for (a, c), k in sorted(base.assignments.items()) if rng.random() < 0.5]
    return ds, base, rng.choice([None, None, {"P"}, {"Q"}]), seed_rows


@pytest.mark.parametrize("seed", range(40))
def test_a_build_keeps_only_protected_rows_past_a_room_and_moves_or_leaves_every_other_lock(seed):
    ds, base, programs, seed_rows = random_term(seed)
    protected = protected_pairs(base, seed_rows, [])
    sch = run(ds, base=base, programs=programs, keep_past_room=protected)
    ds = with_sheet_seats(ds)
    in_scope = {a for a, s in ds.students.items() if programs is None or s.program in programs}
    released, locked, kept = kept_rows(ds, base, in_scope)
    # a protected row (not released for a clash) and every row outside the build stay where they were, as they were
    stays = {pair: key for pair, key in kept if pair[0] not in in_scope or pair in protected}
    assert all(sch.assignments.get(pair) == key for pair, key in stays.items()), "a protected or outside row moved"
    assert all(pair in sch.locked for pair in stays if pair in locked and pair[0] in in_scope), "a protected lock was released"
    # every other kept lock stays put, or the fire limit moved it (locked, same course, another section) or left it
    fire = {(f.andrew_id, f.course): f for f in sch.fire_limit}
    assert len(fire) == len(sch.fire_limit), "one fire record per row"
    reasons = {(u.andrew_id, u.course): u.reason for u in sch.unplaced}
    for pair, key in kept:
        if pair in stays:
            assert pair not in fire, "the fire limit chose a protected or outside row"
            continue
        f = fire.get(pair)
        if f is None:
            assert sch.assignments.get(pair) == key and pair in sch.locked, (seed, pair, "an unprotected lock vanished")
            continue
        assert f.from_key == key
        if f.to_key is not None:
            assert sch.assignments[pair] == f.to_key != key and pair in sch.locked
            assert ds.sections[f.to_key].course == pair[1]
        else:
            assert pair not in sch.assignments and FIRE_REASON in reasons[pair], (seed, pair)
    # no Monday to Thursday clash for a student the build covers; the rows of a student outside it are kept as they are
    assert all(c[0] not in in_scope for c in hard_conflicts(ds, sch)), "a clash the build made or kept"
    assert released <= base.locked and not (released & sch.locked), "a released lock is the build's to place, unlocked"
    # a room moment past its seats holds only protected rows and rows outside the build (no prior enrollment here)
    final = {k: s.enrolled for k, s in ds.sections.items()}
    for key in sch.assignments.values():
        final[key] += 1
    for room, _seats, _d, _half, members, _start, _end in over_moments(ds, final):
        keys = {k for k, _ in members}
        other = [pair for pair, key in sch.assignments.items() if key in keys and stays.get(pair) != key]
        assert not other, (seed, room, "a row that is not protected sits in a room past its seats", other)
    # the engine's list, the report's events and the notes agree
    flagged = sorted({f.room for f in sch.room_flags})
    assert flagged == sorted({e.room for e in over_max_events(ds, sch)[1]})
    assert (kept_over_note(sch) is None) == (not flagged)
    assert (fire_limit_note(sch) is None) == (not sch.fire_limit and not sch.fire_outside)
    assert rooms_the_build_grew(ds, sch, base, programs or set(), protected) == []


def _full_room():
    """10-100 A meets in R 1 (3 seats); B meets elsewhere with room. `n1` needs the course and holds nothing."""
    a = section("10-100", "A", "R 1", 3, 10, SLOTS[0])
    b = section("10-100", "B", "R 2", 10, 10, SLOTS[2])
    progs = {"P": Program("P", ["10-100"], 12, 0)}
    students = {aid: Student(aid, "P") for aid in ("s1", "s2", "s3", "s4", "n1")}
    return Dataset({a.key: a, b.key: b}, students, progs, {}, records_max=True)


def _four_in_a() -> Schedule:
    base = Schedule()
    for aid in ("s1", "s2", "s3", "s4"):
        base.assignments[(aid, "10-100")] = "10-100 A"
        base.locked.add((aid, "10-100"))
    return base


MASTER_3 = [(a, "10-100", "10-100 A") for a in ("s1", "s2", "s3")]


def test_a_rebuild_keeps_a_confirmed_overflow_and_moves_the_same_row_without_its_confirm():
    """s1 to s3 are the Master sheet's own placements in 10-100 A; a person saved s4 there past R 1's seats with the
    room confirmed (the version's roomConfirmedAt marker). The next build keeps all four: 4 in 3 seats, flagged, and
    the student who still needs the course goes to B. The same s4 lock with no confirm is moved to B, locked, and
    recorded by the fire limit; R 1 ends at its seats. Unlocked, s4 is the build's to place, never back into R 1."""
    ds = _full_room()
    base = _four_in_a()
    confirmed = [("s4", "10-100", "10-100 A")]
    sch = run(ds, base=base, keep_past_room=protected_pairs(base, MASTER_3, confirmed))
    assert all(sch.assignments[(a, "10-100")] == "10-100 A" and (a, "10-100") in sch.locked for a in ("s1", "s2", "s3", "s4"))
    assert sch.assignments[("n1", "10-100")] == "10-100 B" and not sch.unplaced and sch.fire_limit == []
    assert [(f.room, f.students, f.seats) for f in sch.room_flags] == [("R 1", 4, 3)]
    assert "R 1, MW 9:00AM-10:20AM: 4 students in 3 seats, 1 over (10-100 A 4)" in kept_over_note(sch)
    # no confirm: s4 is a hand lock in a room past its seats, so it moves
    sch = run(ds, base=base, keep_past_room=protected_pairs(base, MASTER_3, []))
    assert sch.assignments[("s4", "10-100")] == "10-100 B" and ("s4", "10-100") in sch.locked
    assert [(f.andrew_id, f.from_key, f.to_key) for f in sch.fire_limit] == [("s4", "10-100 A", "10-100 B")]
    assert sch.section_counts() == {"10-100 A": 3, "10-100 B": 2} and not sch.room_flags and kept_over_note(sch) is None
    note = fire_limit_note(sch)
    assert note.startswith("Fire limit: R 1 is full on MW 9:00AM-10:20AM (3 seats). Locked placements that are not the "
                           "Master sheet's own, and were not saved with this room confirmed, put more students there")
    assert "1 student(s) moved to another section of the course with space, kept locked there and flagged in Needs " \
           "attention: s4 10-100 A -> 10-100 B" in note
    assert note.endswith(" To keep a student in a full room, place them by hand and confirm the room.")
    # unlocked: the fourth row is not kept, and R 1 ends at its seats
    base.locked.discard(("s4", "10-100"))
    sch = run(ds, base=base, keep_past_room=protected_pairs(base, MASTER_3, confirmed))
    assert sch.assignments[("s4", "10-100")] == "10-100 B" and ("s4", "10-100") not in sch.locked
    assert sch.section_counts() == {"10-100 A": 3, "10-100 B": 2} and not sch.room_flags and kept_over_note(sch) is None
    # and with no other section to take it, an unlocked row is left for a person, never seated in the full room
    del ds.sections["10-100 B"]
    sch = run(ds, base=base, keep_past_room=protected_pairs(base, MASTER_3, confirmed))
    assert sch.section_counts() == {"10-100 A": 3} and not sch.room_flags
    assert sorted(u.andrew_id for u in sch.unplaced) == ["n1", "s4"] and all(u.reason.startswith("no seat") for u in sch.unplaced)


def test_a_hand_lock_with_no_section_to_take_it_is_left_for_a_person_with_the_fire_limits_reason():
    """The same four hand locks in R 1, no confirm and no other section: one is taken out and left in Needs attention
    with FIRE_REASON. R 1 ends at its seats."""
    ds = _full_room()
    del ds.sections["10-100 B"]
    base = _four_in_a()
    sch = run(ds, base=base)
    assert sch.section_counts() == {"10-100 A": 3} and not sch.room_flags
    assert [(f.andrew_id, f.to_key) for f in sch.fire_limit] == [("s1", None)]
    left = {u.andrew_id: u.reason for u in sch.unplaced}
    assert FIRE_REASON in left["s1"] and "R 1 is full on MW 9:00AM-10:20AM (3 seats)" in left["s1"]
    assert "1 student(s) left for a person in Needs attention: s1 (10-100 A)" in fire_limit_note(sch)


def test_a_room_lowered_after_the_office_placed_its_rows_keeps_master_rows_and_moves_hand_locks():
    """The rows were within R 1 when they were saved; the room has 2 seats now. As the Master sheet's own placements
    they are kept, flagged at 3 in 2, nobody added. As hand locks with no confirm, one moves to B, locked."""
    ds = _full_room()
    ds.sections["10-100 A"] = section("10-100", "A", "R 1", 2, 10, SLOTS[0])
    base = Schedule()
    for aid in ("s1", "s2", "s3"):
        base.assignments[(aid, "10-100")] = "10-100 A"
        base.locked.add((aid, "10-100"))
    sch = run(ds, base=base, keep_past_room=protected_pairs(base, MASTER_3, []))
    assert sch.section_counts() == {"10-100 A": 3, "10-100 B": 2}
    assert [(f.room, f.students, f.seats) for f in sch.room_flags] == [("R 1", 3, 2)] and sch.fire_limit == []
    sch = run(ds, base=base)
    assert sch.section_counts() == {"10-100 A": 2, "10-100 B": 3} and not sch.room_flags
    assert [(f.andrew_id, f.to_key) for f in sch.fire_limit] == [("s1", "10-100 B")] and ("s1", "10-100") in sch.locked


def test_the_ops_independent_check_flags_a_result_the_build_grew_and_never_a_protected_room():
    """The check reads the base, the result and the protected rows alone. The engine's own answer for a protected
    overflow passes it. The same answer with one more row in the room (not in the base, in the base but not locked
    there, or locked but not protected) fails it."""
    ds = _full_room()
    base = _four_in_a()
    protected = protected_pairs(base, MASTER_3, [("s4", "10-100", "10-100 A")])
    sch = run(ds, base=base, keep_past_room=protected)
    assert rooms_the_build_grew(ds, sch, base, set(), protected) == []
    body = {"op": "schedule", "dataset": dataset_to_json(ds), "settings": {}, "locks": "keep",
            "master_seed": [list(r) for r in MASTER_3], "room_confirmed": [["s4", "10-100", "10-100 A"]]}
    body["assignments"], body["unplaced"] = schedule_to_json(base)
    answer = dispatch(body)
    assert ROOM_CHECK_WARNING not in answer["warnings"] and answer["kept_locked"] == 4
    assert answer["fire_limit"] == [] and answer["fire_outside"] == []
    assert [(f["room"], f["students"], f["seats"]) for f in answer["room_flags"]] == [("R 1", 4, 3)]
    # the same body with no confirm: the op moves s4 and its answer passes its own check
    answer = dispatch({**body, "room_confirmed": []})
    assert ROOM_CHECK_WARNING not in answer["warnings"] and answer["kept_locked"] == 3
    assert [(f["andrew_id"], f["from"], f["to"]) for f in answer["fire_limit"]] == [("s4", "10-100 A", "10-100 B")]
    assert answer["room_flags"] == [] and any(w.startswith("Fire limit: R 1 is full") for w in answer["warnings"])
    # one more row in the room that the build did not keep
    grown = Schedule(assignments=dict(sch.assignments), locked=set(sch.locked))
    grown.assignments[("n1", "10-100")] = "10-100 A"
    assert rooms_the_build_grew(ds, grown, base, set(), protected) == ["R 1: 5 students in 3 seats (4 kept)"]
    # all four kept while only three are protected
    assert rooms_the_build_grew(ds, sch, base, set(), protected_pairs(base, MASTER_3, [])) == [
        "R 1: 4 students in 3 seats (3 kept)"]
    # a row the base held unlocked is not a kept row of a student the build covers, whatever the marker says
    loose = Schedule(assignments=dict(base.assignments), locked={p for p in base.locked if p[0] != "s4"})
    same = Schedule(assignments=dict(base.assignments), locked=set(loose.locked))
    marked = protected_pairs(loose, MASTER_3, [("s4", "10-100", "10-100 A")])
    assert rooms_the_build_grew(ds, same, loose, set(), marked) == ["R 1: 4 students in 3 seats (3 kept)"]
    # but it is one of a student OUTSIDE the build's programs: those rows are kept as they are, locked or not
    ds.students["s4"] = Student("s4", "Q")
    ds.programs["Q"] = Program("Q", [], 0, 0)
    assert rooms_the_build_grew(ds, same, loose, {"P"}, marked) == []


def test_the_note_counts_rooms_as_the_dashboard_does_one_room_over_at_two_times_is_one_room():
    """10-100 A meets MW and F, both in R 1 (3 seats), with four protected rows. Two room_flags (one per time), but one
    room event (the Dashboard's count, over-max.ts roomEvents: a room and its classes): the note says 1 room and lists
    both times."""
    a = Section("10-100", "A", "Course 10-100", 12, "F", [Meeting("MW", 540, 620), Meeting("F", 660, 740)], 3, 0, "R 1",
                3, max_enrollment=10)
    b = section("10-100", "B", "R 2", 10, 10, SLOTS[2])
    students = {aid: Student(aid, "P") for aid in ("s1", "s2", "s3", "s4")}
    ds = Dataset({a.key: a, b.key: b}, students, {"P": Program("P", ["10-100"], 12, 0)}, {}, records_max=True)
    base = _four_in_a()
    sch = run(ds, base=base, keep_past_room=protected_pairs(base, [(a_, "10-100", "10-100 A") for a_ in students], []))
    assert len(sch.room_flags) == 2
    events = over_max_events(ds, sch)[1]
    assert len(events) == 1
    note = kept_over_note(sch)
    assert note.startswith(f"{len(events)} room holds more students than it has seats. ")
    assert "R 1, MW 9:00AM-10:20AM: 4 students in 3 seats, 1 over (10-100 A 4)" in note
    assert "R 1, F 11:00AM-12:20PM: 4 students in 3 seats, 1 over (10-100 A 4)" in note
    assert "They are the Master sheet's own placements, rows a person saved with the room confirmed, students outside " \
           "this build's programs or students enrolled before" in note
    assert "It shows as OVER ROOM. Mark final will ask about it." in note


def test_a_fire_limit_move_never_goes_to_a_z_section_or_to_a_class_with_no_set_time_after_a_no():
    """2026-11-20: the fire limit moves a row only to a section the build may fill (models.build_may_fill). Four hand
    locks in R 1 (3 seats); the course's other sections are a Z section with room (Z1) and a class with no set time
    (U1, max 5). With the TBA answer yes, the row goes to U1, locked. With the answer no, neither may take it: it is left
    for a person. It never lands in Z1, and the op's own checks find nothing."""
    from scheduler.engine import Settings
    from scheduler.webapi import rows_the_build_may_not_add

    a = section("10-100", "A", "R 1", 3, 10, SLOTS[0])
    z1 = section("10-100", "Z1", "R 2", 10, 10, SLOTS[2])
    u1 = Section("10-100", "U1", "Course 10-100", 12, "F", [], 5, 0, "", 0, max_enrollment=5)
    students = {aid: Student(aid, "P") for aid in ("s1", "s2", "s3", "s4")}
    ds = Dataset({x.key: x for x in (a, z1, u1)}, students, {"P": Program("P", ["10-100"], 12, 0)}, {}, records_max=True)
    base = _four_in_a()
    sch = run(ds, base=base)
    assert [(f.andrew_id, f.to_key) for f in sch.fire_limit] == [("s1", "10-100 U1")] and ("s1", "10-100") in sch.locked
    assert rows_the_build_may_not_add(ds, sch, base, set(), True) == []
    no = run(ds, Settings(place_tba=False), base=base)
    assert [(f.andrew_id, f.to_key) for f in no.fire_limit] == [("s1", None)]
    assert "10-100 Z1" not in no.section_counts() and ("s1", "10-100") not in no.assignments
    assert rows_the_build_may_not_add(ds, no, base, set(), False) == [] and not no.room_flags
