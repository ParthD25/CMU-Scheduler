"""The live F26 Set B term (tests/fixtures/setb_f26: the four school workbooks, synthetic data), built exactly as the
Upload page builds it (scripts/live_setb.py: convert, program map, check, the 14 "Either: fill by seats" picks, the
Master sheet's letters as locked rows, engine.run). 2026-11-05 (the Builder's live QA): the synthetic term the engine
was tuned on (scripts/synth_setb.py, 15,794 / 166) did not show that the hard ceiling (30f1b7d) took this term from
3,788 / 1 to 3,720 / 69, so these headlines are pinned here. (Both settings of "Allow seats over the max" were pinned
until 2026-11-10; the switch is gone, and the last test pins that its old flag changes nothing.)

What the figures mean (measured on the Master seed, 3,708 locked rows): the Master sheet's OWN placements plus prior
enrollment fill every section of 95-896 (54 / 45, 53, 52, 56, 56), 95-703 (48 / 40, 49, 49, 48, 44) and 90-777 A1
(39 + 1 / 40) to or past the max. The Builder's room-seat rule (2026-11-06, occupancy.raise_to_room, broadened the same
day): once a section's max is full, whoever filled it, students with no seat under a max may take it up to its ROOM's
seats, never past the room, never past a shared moment and never into the seats the room's other classes keep. 95-896,
95-703 and 90-777 students are seated that way (3,780 / 3,789); 8 MS-DA students stay no-seat rows because 90-777 A1 is
at HBH 1202's 50 seats, with the known BIDA 95-703 Mon-Thu deadlock. With the switch on (until 2026-11-10), the engine
seated past rooms too (3,788 / 1, the 90fa8bcc figure), flagged over the max.

2026-11-09 (the owner's two rules, Parth): re-measured and re-pinned. The placement totals did not move (3,780 / 9 off,
3,788 / 1 on; 0 Monday-to-Thursday clashes; all 3,708 Master locks kept); the rooms and the spread did:
  * Room moves (room_moves.py). The Master sheet's own rows put 96 students in HBH 1206 (60 seats) at MW 9:30 in Mini 1
    (95-796 D1 42 + 95-896 A 54) and 36 in HBH 1007 (35 seats; 90-713 A). Before placement the engine moves 95-796 D1's
    MW meeting to HBH A301 (the smaller class, 44 seats needed; the only room with 44 free then) and 90-713 A's to HBH
    1214 (40 seats, a room only the Room capacity sheet names). HBH A301 on Friday 11:00 in Mini 1 (90-710 A + B and
    94-804 B1, 163 in 150) has no free room with 60 seats then, so it stays and is flagged for Erin. With the switch on
    (removed 2026-11-10), the last resort's 58 in 90-777 A1 move its MW meeting to HBH A301 after placement; its Friday meeting in HBH 1202
    has no free room for 58 and is flagged. Room events: 3 -> 1 off, 4 -> 2 on (the same-moment count; origin/main
    counted 1 / 1 under the old clamped rule).
  * Balancing order (engine.proportional_targets, _rebalance). 95-896 is past every max on the Master rows alone; its
    extra students used to stay where placement put them (54 / 66 / 65 / 63 / 56). Now the targets past the max are as
    even as the rooms allow and the rebalance may move a student into a section past its max when its room has the seat:
    60 / 63 / 63 / 62 / 56 (95-896 A takes 6 once HBH 1206 is its own; E is held by its students' clashes).

2026-11-10 (PR 3, balancing in the owner's order: targets by typed max, the gap from target, no soft-cost veto, untimed
sections in the split): re-measured against main d8c7c31 and nothing a student holds moved: 3,780 / 9, 3,708 locks,
0 Monday-to-Thursday clashes, the one room flagged above, 298 students with a long day (598 long days), 42 Friday
overlaps and 23 "avoid if" notes broken, all as on main. Of the 3,780 rows only 72 are not the Master sheet's; the
first placement and the balancing put them exactly where main did. 30 courses stay above the band, each explained:
28 by the Master sheet's rows (95-796 among them: its timed sections are all locked, and 95-796 Z1, the untimed
section, holds its 4 prior seats and test0561, the released D1 row the first placement put there, as on main), and
95-896 / 95-703 by their students' Monday-to-Thursday classes. No student moved into an untimed section.

2026-11-11 (PR 4b-1, the owner's rules: no silent automatic moves; a room is never filled past its seats, not even by
Master-locked rows). Re-pinned against main 87ee1ab. The engine no longer moves a room: the two moves above are the
room check's RECOMMENDATIONS (the same rooms, in the same order), and they move a room only once Erin accepts them (the
Build page's "Accept recommendations and build"). Accepted, they give main's rooms and limits exactly (90-713 A in
HBH 1214, limit 30; 95-796 D1's MW meeting in HBH A301, limit 44; 95-896 A back to its 6 at 60 / 60). HBH A301 on
Friday 11:00 in Mini 1 (90-710 A 49 + 90-710 B 49 + 94-804 B1 65 = 163 / 150, the Master rows alone; no room fits) is
kept at its 150 seats by the fire limit: 13 of 94-804 B1's Master rows (the section furthest past its max, 65 of 40;
none has another section free then) are left unplaced and named. So "accept all" is 3,767 placed / 22 needs attention /
3,695 locks kept (main: 3,780 / 9 / 3,708, with that room at 163 / 150) and no room past its seats. Accepting nothing
leaves HBH 1007 and HBH 1206 to the fire limit too: 3,766 / 23 / 3,658 Master locks kept where they were (95-896 A
down to 30, 24 of its Master rows transferred to 95-896 B, C, D and E; 95-796 D1's 12 to 95-796 Z1, the untimed section,
under its max; one 90-713 row left out). EGM review (the same day): the fire limit runs on the kept rows before anyone is
placed, and a transferred row stays locked in its new section (3,694 of the Master pairs locked in all).

2026-11-20 (the owner's decision after the 2026-11-17 meeting; build plan 8.2: the system shows an overage and must
not silently remove the office's existing placements to make the numbers fit). Re-pinned once, measured on the final
code. The fire limit is gone: a build keeps every Master row where it is, also in a room those rows fill past its
seats, adds nobody to such a room, and names it with its amount (Schedule.room_flags, webapi.kept_over_note).
  * Both recommendations accepted. Before: 3,767 placed / 22 left for a person / 3,695 Master locks kept, 13 rows of
    94-804 B1 taken out, no room past its seats. After: 3,780 / 9 / 3,708, nobody taken out, one room kept past its
    seats: HBH A301 on Friday 11:00 in Mini 1 at 163 / 150, 13 over (90-710 A 49, 90-710 B 49, 94-804 B1 65). 95-896
    is 60 / 63 / 63 / 62 / 56 both before and after; 51 sections over their max (as before), 0 Monday to Thursday
    clashes, 42 Friday overlaps, spread 27.8.
  * Nothing accepted. Before: 3,766 / 23 / 3,658 locks kept at their section, 14 rows taken out and 36 transferred, no
    room past its seats, 95-896 at 30 / 76 / 75 / 63 / 60. After: 3,780 / 9 / 3,708, nobody taken out or transferred,
    three rooms kept past their seats: HBH A301 163 / 150 (13 over), HBH 1007 36 / 35 (1 over; 90-713 A) and HBH 1206
    96 / 60 (36 over; 95-796 D1 42 + 95-896 A 54). 95-896 is 54 / 66 / 65 / 63 / 56.
The 9 left for a person are the 8 MS-DA rows with no seat in 90-777 and the BIDA 95-703 deadlock, as on 2026-11-10.

2026-11-20, later (the build plan's section 7: Z sections are never placed automatically, by letter only). Re-pinned
once, measured on the final code. 95-796 Z1 is a Z section, so the build puts nobody there: test0561, the released
95-796 D1 row the first placement used to put in Z1, goes to 95-796 F1 instead. Nothing else a student holds moves:
3,780 placed / 9 needs attention / 3,708 locks kept, with every recommendation accepted or with none. The rows in a
section with no set time are the 38 kept Master rows of 93-861 A (39 with test0561 before). The spread is read over
the sections a build may fill (balance.SPREAD_MEASURE 3): 21.0 (95-702), where it was 27.8 (measure 2, set by 95-796,
whose Z1 kept a target of 26.2 it never held). 27 courses are above the band (30 before): 25 by the Master sheet's
rows (95-796 among them, gap 8.0 over its six timed sections) and 95-896 / 95-703 by their students' classes.

2026-11-20, the exemptions slice (the build plan 3.1, 3.5 and 13.7). Re-pinned once, measured on the final code. The
Master sheet gives 19 MS-DA students a 90-711 letter while the MS-DA Curriculum map lists 90-777 only. Upload now asks
Erin about them (one question, two choices) and the build waits for her answer; live_setb.build_dataset gives every
such question one answer (``msda_answer``), the way the QA term records its picks. The cell reader finds no unreadable
cell and no two tabs that disagree on Set B (its exemption tabs are empty), so there are no other questions.
  * Answer "map" (the fixture: they take 90-777; their 90-711 letters are not used). Before: 3,780 placed / 9 needs
    attention / 3,708 locks kept, 11 MS-DA students in both 90-711 and 90-777. After: 3,761 / 9 / 3,689 (the 19 letters
    left out; 3,761 / 3,770 requests), 0 students in both; the 9 are still the 8 MS-DA rows with no seat in 90-777 and the BIDA 95-703 deadlock.
    49 sections over their max (51 before: two 90-711 sections are under it now) and 36 Friday overlaps (42).
  * Answer "sheet" (they take 90-711; the build reads it as a replacement of 90-777): 3,769 / 1 / 3,708, 90-777 A1 at
    39, 0 students in both; the one left is the BIDA 95-703 deadlock.

2026-11-20, the owner's later decision (the kept rows narrowed). Past a room's seats a build keeps only the Master
sheet's own placements and rows a person saved with the room confirmed (room_keep.protected_pairs); every other locked
row in such a room goes to the fire limit again (engine.py step 7). Every lock of a first build is the Master sheet's
own, so the figures above do not move: the tests pass the seed as the Master sheet's (`master`, and `master_seed`
through the op). The same locks read as hand locks with no room confirm (a rebuild's or an Ask lock would read the
same) are pinned once, measured on the final code:
  * Nothing accepted: 3,747 placed / 23 needs attention, 36 rows moved and kept locked in another section of their
    course, 14 left for a person, no room past its seats, 51 sections over their max, 0 Monday to Thursday clashes.
  * Every recommendation accepted: 3,748 / 22, nobody moved, the 13 rows of 94-804 B1 left out of HBH A301's Friday
    block (none has another 94-804 section free then), no room past its seats.
"""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

import live_setb as L  # noqa: E402
from scheduler.engine import FULL_REASON, Settings, room_check, run  # noqa: E402
from scheduler.metrics import friday_overlaps, hard_conflicts, over_max_events, unresolved_times  # noqa: E402
from scheduler.occupancy import Occupancy, _room_of, room_seats  # noqa: E402
from scheduler.room_keep import protected_pairs  # noqa: E402
from scheduler.webapi import (ROOM_CHECK_WARNING, dataset_to_json, dispatch, kept_over_note, locked_full_note,  # noqa: E402
                              room_raised_note, schedule_to_json)

FIXTURES = ROOT / "tests" / "fixtures" / "setb_f26"
pytestmark = pytest.mark.skipif(not (FIXTURES / "Master_F26_synthetic_SetB.xlsx").exists(), reason="Set B fixtures absent")


@pytest.fixture(scope="module")
def term():
    ds, notes, base = L.build_dataset(FIXTURES)
    return ds, notes, base


# the 13 Master rows of 94-804 B1 the fire limit took out of HBH A301's Friday 11:00 block from 2026-11-11 to 2026-11-20
# (by Andrew ID: none of them has another 94-804 section free then). They stay locked in 94-804 B1 now
ONCE_TAKEN_OUT = ["test0472", "test0474", "test0478", "test0482", "test0483", "test0484", "test0488", "test0489", "test0491",
                  "test0494", "test0498", "test0500", "test0501"]
# the rooms the Master rows alone fill past their seats: (room, students at that moment, seats)
A301 = ("HBH A301", 163, 150)
H1007 = ("HBH 1007", 36, 35)
H1206 = ("HBH 1206", 96, 60)


def seed_rows(base):
    """The Master seed as the app sends it to the schedule op (the dataset's stored masterSeed: one row per letter)."""
    return [[a, c, k] for (a, c), k in sorted(base.assignments.items())]


def master(base):
    """2026-11-20 (the owner): the seed's locks are the Master sheet's own, so a room past its seats keeps them
    (room_keep.protected_pairs, as op_schedule works it out from `master_seed`)."""
    return protected_pairs(base, seed_rows(base), [])


def kept_everything(sch, base):
    """2026-11-20: every Master lock is still locked in its own section and the build took nobody out of a room."""
    assert all(sch.assignments.get(p) == base.assignments[p] and p in sch.locked for p in base.locked), "a Master row moved"
    assert sch.fire_limit == [] and sch.fire_outside == []
    assert not [u for u in sch.unplaced if "can't be overfilled" in u.reason], "no build writes the fire limit's words"
    return True


def no_room_grew(ds, sch):
    """No room moment holds more than max(its seats, the kept rows there): the build added nobody to a room at or past
    its seats, shared moments included. And no row the build placed itself sits in a section of a room past its
    seats."""
    counts, locked = sch.section_counts(), office_loads(sch)
    load = {k: s.enrolled + counts.get(k, 0) for k, s in ds.sections.items()}
    kept = {k: s.enrolled + locked.get(k, 0) for k, s in ds.sections.items()}
    seats = room_seats(ds)
    for k, s in ds.sections.items():
        for m in s.meetings:
            r = _room_of(s, m)
            assert not (r and seats.get(r) and load[k] > max(seats[r], kept[k])), f"{k} past {r}"
    for pools in Occupancy(ds).pools.values():
        for members, _limit, room, room_seats_, _name in pools:
            now = sum(load[m] for m in members)
            if room_seats_ and now > room_seats_:
                assert all(load[m] == kept[m] for m in members), (room, members, "a new student in a room past its seats")
    return True


def accept_all(ds, base):
    """Every recommendation the room check gives, as Erin's decisions (the Build page's one click)."""
    return [d for r in room_check(ds, base).plan.recommendations for d in r.decisions()]


def office_loads(sch):
    """section key -> the rows locked in it (the office's placements the run kept)."""
    out = {}
    for pair, key in sch.assignments.items():
        if pair in sch.locked:
            out[key] = out.get(key, 0) + 1
    return out


def test_the_files_convert_and_seed_as_on_upload(term):
    ds, notes, base = term
    assert notes["students"] == 666 and notes["programs"] == 12
    assert notes["students_by_program"]["MSPPM"] == 46, "MS / MS-DC / MS3 are MSPPM"
    assert notes["choice_items"] == 14 and notes["students_picked"] == 0, "every choice is settled by a Master letter"
    assert notes["placement_impact"] == 223, "#119: Master placements the Curriculum map makes moot"
    assert notes["master_rows"] == 3709 and notes["seeded_locked"] == 3689 and notes["seeded_released"] == 1
    # the one released pair the Build dialog shows: 95-796 D1 left to the scheduler, 95-888 B1 stays locked
    released = [k for (a, c), k in base.assignments.items() if (a, c) not in base.locked]
    assert released == ["95-796 D1"]
    assert L.programs_ready(ds) is None, "every program has students and a core list"


def test_with_the_switch_off_full_sections_take_students_up_to_their_rooms_and_never_past(term):
    ds, _, base = term
    # re-pinned 2026-11-11 (PR 4b-1): the engine moved these two meetings on its own; now the room check recommends
    # them (the same rooms, in the same order) and the build moves them only as Erin's accepted decisions
    check = room_check(ds, base)
    assert [(r.sections, r.days, r.start, r.end, r.from_room, r.to_room, r.need, r.students, r.depends_on)
            for r in check.plan.recommendations] == [
        (["90-713 A"], "MW", 840, 920, "HBH 1007", "HBH 1214", 36, 36, ()),
        (["95-796 D1"], "MW", 570, 650, "HBH 1206", "HBH A301", 44, 96, ())]
    assert check.plan.recommendations[1].words() == (
        "Move 95-796 D1's MW 9:30AM-10:50AM (Mini 1) meeting from HBH 1206 to HBH A301 (150 seats): 96 students meet in "
        "HBH 1206 then (95-796 D1 42, 95-896 A 54) and it has 60 seats; HBH A301 has room for this class's 44.")
    assert [f.words() for f in check.plan.flags] == [
        "HBH A301, F 11:00AM-12:20PM (Mini 1): 163 students in 150 seats (90-710 A 49, 90-710 B 49, 94-804 B1 65) and no "
        "free room with 60 seats at that time. Move a class to a larger room or lower a max."]
    assert not check.plan.problems and not check.statuses and check.dataset is ds, "the check changes nothing"
    sch = run(ds, Settings(), base=base, decisions=accept_all(ds, base), keep_past_room=master(base))
    assert [d.status for d in sch.room_decisions] == ["applies", "applies"] and not sch.room_recommendations
    # re-pinned 2026-11-20 (the owner's decision): the 13 rows of 94-804 B1 the fire limit left out stay locked where
    # the Master sheet put them; nobody is taken out, and HBH A301's Friday block is kept at 163 / 150 and named
    assert kept_everything(sch, base)
    assert all(sch.assignments[(a, "94-804")] == "94-804 B1" and (a, "94-804") in sch.locked for a in ONCE_TAKEN_OUT)
    assert len(sch.assignments) == 3761 and len(sch.unplaced) == 9
    assert sum(1 for p in base.locked if p in sch.locked) == 3689, "every Master lock is kept"
    assert [(f.room, f.students, f.seats) for f in sch.room_flags] == [A301]
    assert not [u for u in sch.unplaced if u.course == "94-804"]
    uploaded, ds = ds, sch.moved_dataset
    assert ds is not None and ds is not uploaded and uploaded.sections["95-796 D1"].meetings[1].room == "HBH 1206"
    # accepted, they give main's rooms and limits exactly
    a713 = ds.sections["90-713 A"]
    assert (a713.room, a713.room_capacity, a713.capacity, [m.room for m in a713.meetings]) == ("HBH 1214", 40, 30, ["HBH 1214"])
    # only the meeting's room changed: the times, the section's own room and every locked row are as they were
    d1 = ds.sections["95-796 D1"]
    assert d1.meetings[1].room == "HBH A301" and d1.room == uploaded.sections["95-796 D1"].room and d1.capacity == 44
    assert [(m.days, m.start, m.end) for m in d1.meetings] == [(m.days, m.start, m.end) for m in uploaded.sections["95-796 D1"].meetings]
    assert all(sch.assignments[p] == base.assignments[p] for p in base.locked)
    by_program = {}
    for u in sch.unplaced:
        by_program[ds.students[u.andrew_id].program] = by_program.get(ds.students[u.andrew_id].program, 0) + 1
    assert by_program == {"BIDA": 1, "MS-DA": 8}, "the 13 AIM and AIM-16 rows the fire limit left out are placed again"
    assert not hard_conflicts(ds, sch)
    assert len(friday_overlaps(ds, sch)) == 36, "Friday overlaps are allowed"
    # 2026-11-20: 38, the kept Master rows of 93-861 A; test0561 no longer goes to 95-796 Z1, a Z section
    assert len(unresolved_times(ds, sch)) == 38, "TBA offerings (93-861 A) are kept"
    # the room-seat rule: 95-896, 95-703 and 90-777 fill past their maxes up to their rooms. 90-777 A1 (HBH 1202, 50
    # seats) is raised to 50 and reached it. 95-896 A was not raised while 95-796 D1 shared HBH 1206 (60 seats less D1's
    # max of 44 left 16, under its own max); with D1's meeting moved out the room is its own, so it is raised to 60
    assert sch.room_ceilings["90-777 A1"] == (50, 39)
    assert {k for k in sch.room_ceilings if k.startswith("95-896")} == {f"95-896 {x}" for x in "ABCDE"}
    assert {k for k in sch.room_ceilings if k.startswith("95-703")} == {f"95-703 {x}" for x in "ABCDE"}
    assert sch.room_ceilings["95-896 A"] == (60, 54)
    assert Occupancy(uploaded).room_ceiling_for(uploaded, "95-896 A", {"95-896 A": 54, "95-796 D1": 42})[1] == "partners"
    assert sch.room_ceilings["95-896 D"] == (63, 56)
    assert not [u for u in sch.unplaced if u.course in ("95-896", "95-703") and u.reason.startswith(FULL_REASON)], "no seat is no longer the reason for either course"
    assert {u.course for u in sch.unplaced if u.reason.startswith(FULL_REASON)} == {"90-777"}
    # the build never adds a student to a room at or past its seats, shared moments included (2026-11-20: it was "never
    # past the physical room"; the office's own rows may be, and then nobody else is in it)
    assert no_room_grew(ds, sch)
    counts, locked = sch.section_counts(), office_loads(sch)
    load = {k: s.enrolled + counts.get(k, 0) for k, s in ds.sections.items()}
    seats = room_seats(ds)
    assert (load["90-710 A"], load["90-710 B"], load["94-804 B1"]) == (49, 49, 65), "163 in HBH A301's 150 seats, all Master rows"
    assert locked["94-804 B1"] + ds.sections["94-804 B1"].enrolled == 65 and seats["HBHA301"] == 150
    assert load["90-777 A1"] == 50 == seats["HBH1202"], "90-777 A1 filled to the room and stopped"
    assert load["95-896 A"] == 60 == seats["HBH1206"] and locked["95-896 A"] == 54, "HBH 1206 is 95-896 A's alone now"
    # the owner's balancing order (2026-11-09): 95-896 is past every max on the Master rows; its extra students are spread
    # as evenly as the rooms and their clashes allow (54 / 66 / 65 / 63 / 56 before)
    assert [load[f"95-896 {x}"] for x in "ABCDE"] == [60, 63, 63, 62, 56]
    # a section not raised never passes its max; a raised one never passes its ceiling
    for k, s in ds.sections.items():
        if s.capacity and k not in sch.room_ceilings:
            assert load[k] <= max(s.capacity, locked.get(k, 0) + s.enrolled), k
        elif k in sch.room_ceilings:
            assert load[k] <= max(sch.room_ceilings[k][0], locked.get(k, 0) + s.enrolled), k
    # the max is the planning target: no section went past its max while a sibling still had a seat under its own max
    for u in sch.unplaced:
        if not u.reason.startswith(FULL_REASON):
            continue
        mine = [ds.sections[k] for (a, c), k in sch.assignments.items() if a == u.andrew_id]
        for s in ds.sections_for(u.course):
            assert not (s.capacity and load[s.key] < s.capacity and not any(s.conflicts_with(o) for o in mine)), (u.andrew_id, s.key)
    assert [u.course for u in sch.unplaced if not u.reason.startswith(FULL_REASON)] == ["95-703"], "the BIDA deadlock"
    assert all("50 / 50 in HBH 1202 (50 seats; the max is 40)" in u.reason for u in sch.unplaced if u.course == "90-777")
    secs, rooms = over_max_events(ds, sch)
    # 2026-11-09: two of the three rooms the Master rows overfilled got a class moved out and the third was flagged at
    # 163 / 150; PR 4b-1: the decisions move the two; 2026-11-20: the third is kept as the office left it, one room
    # event with its amount (the Dashboard, the section report, Export and Mark final read the same event)
    assert len(secs) == 49
    assert [(e.room, e.members, e.load, e.seats, e.over_by) for e in rooms] == [
        ("HBH A301", ("90-710 A", "90-710 B", "94-804 B1"), 163, 150, 13)]
    # the run's two warnings
    raised = room_raised_note(ds, sch)
    assert raised and raised.startswith("9 section(s) whose max was full took students up to the room's seats, never past the room")
    assert "90-777 A1 (max 40): 50 / 50 seats in HBH 1202" in raised and "95-896 A (max 45): 60 / 60 seats in HBH 1206" in raised
    note = locked_full_note(ds, sch, base)
    assert note and note.startswith("8 request(s) have no seat because every section of 90-777 is full")
    assert "A1 39 locked + 11 / 40: room full (HBH 1202, 50 seats)" in note
    body = {"op": "schedule", "dataset": dataset_to_json(uploaded), "settings": {}, "locks": "keep",
            "room_decisions": [d.as_dict() for d in accept_all(uploaded, base)], "master_seed": seed_rows(base)}
    body["assignments"], body["unplaced"] = schedule_to_json(base)
    answer = dispatch(body)
    assert any(w.startswith("9 section(s) whose max was full") for w in answer["warnings"])
    assert any(w.startswith("8 request(s) have no seat") for w in answer["warnings"])
    assert len(answer["unplaced"]) == 9 and answer["kept_locked"] == 3689
    # the op names the room kept past its seats in plain words, with its amount, and sends the decided sections back for
    # the stored run's dataset; nothing is left to recommend, and its own room check finds nothing the build grew
    assert not [w for w in answer["warnings"] if w.startswith("Fire limit:")] and ROOM_CHECK_WARNING not in answer["warnings"]
    [note] = [w for w in answer["warnings"] if "OVER ROOM" in w]
    assert note == kept_over_note(sch) == (
        "1 room holds more students than it has seats. They are the Master sheet's own placements, rows a person saved "
        "with the room confirmed, students outside this build's programs or students enrolled before, so the build left "
        "them where they are and added nobody to this room: HBH A301, F 11:00AM-12:20PM (Mini 1): 163 students in 150 seats, 13 over (90-710 A 49, 90-710 B 49, "
        "94-804 B1 65). It shows as OVER ROOM. Mark final will ask about it. To fix it, move a class to a larger room "
        "or move students to another section.")
    assert answer["room_recommendations"] == [] and answer["fire_limit"] == [] and answer["fire_outside"] == []
    assert [(f["room"], f["students"], f["seats"]) for f in answer["room_flags"]] == [A301]
    assert [s["course"] + " " + s["section"] for s in answer["moved_sections"]] == ["90-713 A", "95-796 D1"]
    assert answer["moved_sections"][1]["meetings"][1]["room"] == "HBH A301"


def test_the_old_allow_seats_over_the_max_flag_is_ignored_and_never_passes_a_room(term):
    """2026-11-10 (PR 2; production bug P1, "Prod QA 9d596ace"). With "Allow seats over the max" on, 90-777 A1 ended at
    58 students in HBH 1202 (50 seats): the switch's last resort seated the 8 MS-DA rows past the room (3,788 placed /
    1 left, a room event 58 / 50 and an "after" room move of A1's MW meeting). The switch is gone. Passed as an old client
    or a stored term still sends it, it is ignored and the build is the switch-off build exactly: 3,708 Master locks
    kept, 3,780 placed / 9 needs attention, 0 Monday-to-Thursday clashes, 90-777 A1 at its room's 50 seats with 8 rows
    listed, and the only room moment past its seats is HBH A301's Friday block, which the Master sheet's own rows
    overfill (flagged, never refilled; from 2026-11-11 to 2026-11-20 the fire limit took 13 of them out and this pinned
    3,767 / 22 / 3,695 with no room past its seats; re-pinned 2026-11-20, the rows stay). Re-pins the switch-on figures this file held (3,788 / 1; 46 Friday overlaps; room
    events "HBH A301" + "HBH 1202 · 90-777 A1"; three room moves), which the owner's rule no longer allows."""
    ds, _, base = term
    decisions = accept_all(ds, base)  # re-pinned 2026-11-11 (PR 4b-1): the rooms move as Erin's decisions only
    plain = run(ds, Settings(), base=base, decisions=decisions, keep_past_room=master(base))
    sch = run(ds, Settings.from_dict({"allow_over_capacity": True}), base=base, decisions=decisions, keep_past_room=master(base))
    assert "allow_over_capacity" not in Settings.__dataclass_fields__
    assert (sch.assignments, sch.locked, sch.unplaced) == (plain.assignments, plain.locked, plain.unplaced)
    assert len(sch.assignments) == 3761 and len(sch.unplaced) == 9
    assert sum(1 for p in base.locked if p in sch.locked) == 3689 and kept_everything(sch, base), "every Master lock is kept"
    uploaded, ds = ds, sch.moved_dataset
    assert not hard_conflicts(ds, sch)
    assert not sch.room_recommendations, "nothing is moved on its own"
    assert [(f.room, f.students, f.seats) for f in sch.room_flags] == [A301], "the one room the Master rows overfill"
    counts, locked = sch.section_counts(), office_loads(sch)
    load = {k: s.enrolled + counts.get(k, 0) for k, s in ds.sections.items()}
    assert load["90-777 A1"] == 50 == room_seats(ds)["HBH1202"], "90-777 A1 at most its room's seats"
    assert sum(1 for u in sch.unplaced if u.course == "90-777") == 8
    # the old flag never passes a room: the only room moment past its seats is HBH A301's Friday block, on the Master
    # rows alone, and the build added nobody to it
    _secs, rooms = over_max_events(ds, sch)
    assert [(e.room, e.load, e.seats) for e in rooms] == [A301] and locked
    assert no_room_grew(ds, sch)
    note = locked_full_note(uploaded, sch, base)
    assert note and note.startswith("8 request(s) have no seat because every section of 90-777 is full")
    # through the op, as the Build page sends a stored term's settings: accepted (never a 400), dropped, the same answer
    body = {"op": "schedule", "dataset": dataset_to_json(uploaded), "settings": {"allow_over_capacity": True}, "locks": "keep",
            "room_decisions": [d.as_dict() for d in decisions], "master_seed": seed_rows(base)}
    body["assignments"], body["unplaced"] = schedule_to_json(base)
    answer = dispatch(body)
    assert len(answer["unplaced"]) == 9 and answer["kept_locked"] == 3689
    assert "allow_over_capacity" not in answer["settings"]


def test_the_owner_order_explains_every_uneven_course_and_moves_nobody_into_a_z_section(term):
    """PR 3 (2026-11-10). The gap from target (balance.course_gap) is the spread now, and every course above the band
    has its reason (balance.uneven_reasons). 95-896: E (TR 9:30) holds only its 56 Master rows and prior seats against a
    target of 61, and every student who could move there has a Monday-to-Thursday class then. 95-796: the timed sections
    are all the Master sheet's, so the move target is the load (gap 0) and the plain gap of 27.8 is theirs; Z1 (DNM, no
    meeting) is targeted by its max of 30 like any section (26.2 of 257) and keeps 5.

    Re-pinned 2026-11-20 (the build plan's section 7). Z1 is a Z section: the build moves nobody into it, it has no
    target (its report row's target is its own load, its 4 prior seats), and the course's gap is read over its six
    timed sections: 8.0, still the Master sheet's. test0561 is in 95-796 F1. 27 courses above the band; the spread is
    21.0, measure 3."""
    from scheduler.balance import HOLDERS_CLASH, LOCKED_FLOOR, course_gap, fixed_loads, targets, uneven_reasons
    from scheduler.metrics import section_report, summarize, target_occupancy

    ds, _, base = term
    # re-pinned 2026-11-11 (PR 4b-1): the rooms are main's once every recommendation is accepted (the moved dataset was
    # the engine's own). 2026-11-20: the 13 rows of 94-804 the fire limit took out stay; 94-804 is not one of the
    # courses below, so nothing here moved
    sch = run(ds, Settings(), base=base, decisions=accept_all(ds, base), keep_past_room=master(base))
    ds = sch.moved_dataset
    assert not sch.balance_flags, "no student was moved against an 'avoid if' note or into a Friday overlap"
    counts = sch.section_counts()
    load = {k: s.enrolled + counts.get(k, 0) for k, s in ds.sections.items()}
    reasons = uneven_reasons(ds, sch, None, load, target_occupancy(ds, sch))
    assert len(reasons) == 27
    assert {c: u.code for c, u in reasons.items() if u.code != LOCKED_FLOOR} == {"95-896": HOLDERS_CLASH,
                                                                                  "95-703": HOLDERS_CLASH}
    assert round(reasons["95-896"].gap, 1) == 7.0 and round(reasons["95-796"].gap, 1) == 8.0
    occ = target_occupancy(ds, sch)
    z = [x for x in ds.sections_for("95-796") if not x.z_section]  # the sections the build may fill
    plain, fixed = targets(z, load, occ), fixed_loads(ds, sch)
    assert "95-796 Z1" not in plain and load["95-796 Z1"] == 4 and fixed["95-796 Z1"] == 4, "Z1: its 4 prior seats only"
    assert round(course_gap(load, targets(z, load, occ, floor=fixed), [x.key for x in z]), 6) == 0.0
    # the scheduler's own rows in untimed sections: none. The released 95-796 D1 row goes to F1, never to Z1
    assert [(a, k) for (a, c), k in sch.assignments.items() if not ds.sections[k].meetings and (a, c) not in sch.locked] == []
    assert sch.assignments[("test0561", "95-796")] == "95-796 F1"
    rep = section_report(ds, sch)
    assert set(rep.loc[rep["course"] == "95-896", "balance_reason"]) == {HOLDERS_CLASH}
    z1 = rep[(rep["course"] == "95-796") & (rep["section"] == "Z1")].iloc[0]
    assert z1["target"] == z1["total_load"] == 4 and z1["capacity_note"].startswith("Z section: the scheduler does not")
    s = summarize(ds, sch)
    assert (s.max_section_spread, s.spread_measure) == (21.0, 3)


def test_accepting_nothing_keeps_every_office_placement_and_the_build_names_the_three_rooms(term):
    """PR 4b-1 (the plan's "accept nothing", measured): with no recommendation accepted the engine moves no room. From
    2026-11-11 the fire limit then brought HBH 1007, HBH 1206 and HBH A301 back to their seats: 3,766 placed / 23 needs
    attention, 3,658 Master locks kept where they were, 36 rows transferred (95-896 A's 24 to B, C, D and E; 95-796
    D1's 12 to Z1) and 14 left out (95-896 at 30 / 76 / 75 / 63 / 60).

    Re-pinned 2026-11-20 (the owner's decision: a build keeps the office's placements and flags the room). Nobody is
    taken out or transferred: 3,780 / 9 / 3,708, the same nine rows left for a person as with every recommendation
    accepted. The three rooms stay as the Master rows fill them and are named with their amounts: HBH A301 163 / 150,
    HBH 1007 36 / 35 and HBH 1206 96 / 60. The build adds nobody to any of them, so 95-896 A stays at its 54 Master
    rows (it shares HBH 1206) and the course's other sections take the rest: 54 / 66 / 65 / 63 / 56."""
    ds, _, base = term
    sch = run(ds, Settings(), base=base, keep_past_room=master(base))
    assert sch.moved_dataset is None and not sch.room_decisions
    assert [(r.sections, r.to_room) for r in sch.room_recommendations] == [(["90-713 A"], "HBH 1214"), (["95-796 D1"], "HBH A301")]
    same = sum(1 for p in base.locked if p in sch.locked and sch.assignments[p] == base.assignments[p])
    assert (len(sch.assignments), len(sch.unplaced), same) == (3761, 9, 3689)
    assert kept_everything(sch, base) and not hard_conflicts(ds, sch)
    assert [(f.room, f.students, f.seats) for f in sch.room_flags] == [H1007, H1206, A301]
    secs, rooms = over_max_events(ds, sch)
    assert len(secs) == 49 and sorted((e.room, e.load, e.seats, e.over_by) for e in rooms) == [
        ("HBH 1007", 36, 35, 1), ("HBH 1206", 96, 60, 36), ("HBH A301", 163, 150, 13)]
    assert no_room_grew(ds, sch), "nobody new in any of the three"
    counts = sch.section_counts()
    z1 = ds.sections["95-796 Z1"]
    # 2026-11-20: Z1 is a Z section and takes nobody: its 4 prior seats only (test0561 used to go there)
    assert not z1.meetings and z1.enrolled + counts.get("95-796 Z1", 0) == 4, "Z1 takes nobody: its 4 prior seats only"
    assert [ds.sections[f"95-896 {x}"].enrolled + counts.get(f"95-896 {x}", 0) for x in "ABCDE"] == [54, 66, 65, 63, 56]
    assert ds.sections["95-796 D1"].enrolled + counts["95-796 D1"] == 42
    assert ds.sections["90-713 A"].enrolled + counts["90-713 A"] == 36
    assert sorted({u.course for u in sch.unplaced}) == ["90-777", "95-703"]
    # one line names the three, each with its amount
    note = kept_over_note(sch)
    assert note.startswith("3 rooms hold more students than they have seats.") and "added nobody to these rooms: " in note
    assert "HBH 1007, MW 2:00PM-3:20PM: 36 students in 35 seats, 1 over (90-713 A 36)" in note
    assert "HBH 1206, MW 9:30AM-10:50AM (Mini 1): 96 students in 60 seats, 36 over (95-796 D1 42, 95-896 A 54)" in note
    assert "HBH A301, F 11:00AM-12:20PM (Mini 1): 163 students in 150 seats, 13 over (90-710 A 49, 90-710 B 49, 94-804 B1 65)" in note
    assert note.endswith("They show as OVER ROOM. Mark final will ask about them. To fix them, move a class to a larger "
                         "room or move students to another section.")
    body = {"op": "schedule", "dataset": dataset_to_json(ds), "settings": {}, "locks": "keep", "master_seed": seed_rows(base)}
    body["assignments"], body["unplaced"] = schedule_to_json(base)
    answer = dispatch(body)
    assert note in answer["warnings"] and ROOM_CHECK_WARNING not in answer["warnings"]
    assert (len(answer["unplaced"]), answer["kept_locked"], answer["fire_limit"]) == (9, 3689, [])


def test_the_tba_answer_no_keeps_every_office_placement_and_places_nobody_new_in_a_class_with_no_time(term):
    """2026-11-20 (the owner, 2026-11-19 late: the TBA question). Set B's untimed sections are 93-861 A (38 Master rows,
    all kept) and 95-796 Z1. With the answer "no" the build moves test0561's released D1 row to a timed section
    instead of Z1, leaves no required class out (every 93-861 request is a kept Master row), keeps every lock, and the
    totals stay 3,780 placed / 9 needs attention. Read over the sections the build filled, the spread is 21.0 (27.8
    with yes) and 25 courses are above the band (30 with yes). Re-pinned 2026-11-20 (Z sections): Z1 is a Z section,
    so "yes" leaves it out too (21.0, 27 courses), and its Why says it is a Z section first."""
    from scheduler.metrics import section_report, summarize
    from scheduler.webapi import rows_the_build_may_not_add, tba_note

    ds, _notes, base = term
    no = Settings(place_tba=False)
    sch = run(ds, no, base=base, keep_past_room=master(base))
    kept_everything(sch, base)
    d = sch.moved_dataset or ds
    assert (len(sch.assignments), len(sch.unplaced)) == (3761, 9)
    untimed = unresolved_times(d, sch)
    assert sorted({k for _, k in untimed}) == ["93-861 A"] and len(untimed) == 38
    assert all(((a, "93-861") in sch.locked) for a, _k in untimed), "only the kept Master rows sit there"
    assert sch.assignments[("test0561", "95-796")] != "95-796 Z1"
    assert not any(u.reason.endswith("does not place students in classes with no time") for u in sch.unplaced)
    assert tba_note(sch, no) == ("This build does not place students in classes with no set time (TBA). No required "
                                 "class was left out.")
    assert rows_the_build_may_not_add(d, sch, base, set(), False) == []
    s = summarize(d, sch, no)
    assert (s.max_section_spread, s.spread_measure) == (21.0, 3)
    rep = section_report(d, sch, place_tba=False)
    assert rep[rep["course_spread"] > 2]["course"].nunique() == 25
    z1 = rep[(rep["course"] == "95-796") & (rep["section"] == "Z1")].iloc[0]
    assert z1["target"] == z1["total_load"] and z1["capacity_note"].startswith("Z section")
    a = rep[(rep["course"] == "93-861") & (rep["section"] == "A")].iloc[0]
    assert a["target"] == a["total_load"] and a["capacity_note"].startswith("No set time")


def test_the_msda_question_answered_sheet_keeps_every_letter_and_nobody_takes_both():
    """2026-11-20 (the build plan 3.5 and 13.7): the one question Upload asks on Set B, answered "they take 90-711":
    each of the 19 students' 90-711 letter stays a locked row and replaces 90-777, so nobody is in both and no 90-777
    request is left without a seat."""
    ds, notes, base = L.build_dataset(FIXTURES, msda_answer="sheet")
    assert (notes["map_questions"], notes["map_question_students"], notes["sheet_questions"]) == (1, 19, 0)
    sch = run(ds, Settings(), base=base, keep_past_room=master(base))
    kept_everything(sch, base)
    assert (len(sch.assignments), len(sch.unplaced), sum(1 for p in base.locked if p in sch.locked)) == (3769, 1, 3708)
    assert [u.course for u in sch.unplaced] == ["95-703"]
    assert sch.section_counts()["90-777 A1"] == 39
    held: dict[str, set[str]] = {}
    for (a, c) in sch.assignments:
        held.setdefault(a, set()).add(c)
    assert not [a for a, cs in held.items() if {"90-711", "90-777"} <= cs]


def test_the_msda_question_answered_map_leaves_nobody_in_both():
    """The fixture's answer ("they take 90-777"): the 19 letters are not seeded, so nobody is in both."""
    ds, notes, base = L.build_dataset(FIXTURES)
    assert notes["seeded_locked"] == 3689 and notes["map_questions"] == 1
    sch = run(ds, Settings(), base=base, keep_past_room=master(base))
    held: dict[str, set[str]] = {}
    for (a, c) in sch.assignments:
        held.setdefault(a, set()).add(c)
    assert not [a for a, cs in held.items() if {"90-711", "90-777"} <= cs]


def test_the_same_locks_as_hand_locks_with_no_room_confirm_go_to_the_fire_limit(term):
    """2026-11-20 (the owner): a lock that is not the Master sheet's own and was not saved with the room confirmed is
    not kept past a room. Set B's seed read as hand locks: the build moves or leaves the ones in a room past its seats,
    keeps every other lock, and leaves no room past its seats. Through the op, a body with no `master_seed` is that
    build; with it, the Master build."""
    from scheduler.webapi import fire_limit_note, rooms_the_build_grew

    ds, _, base = term
    sch = run(ds, Settings(), base=base)
    moved = [f for f in sch.fire_limit if f.to_key]
    left = [f for f in sch.fire_limit if not f.to_key]
    assert (len(sch.assignments), len(sch.unplaced), len(moved), len(left)) == (3747, 23, 36, 14)
    assert not sch.room_flags and not over_max_events(ds, sch)[1] and not hard_conflicts(ds, sch)
    assert len(over_max_events(ds, sch)[0]) == 51
    assert all(sch.assignments[(f.andrew_id, f.course)] == f.to_key and (f.andrew_id, f.course) in sch.locked
               and ds.sections[f.to_key].course == f.course for f in moved)
    assert all((f.andrew_id, f.course) not in sch.assignments for f in left)
    fired = {(f.andrew_id, f.course) for f in sch.fire_limit}
    assert all(sch.assignments.get(p) == base.assignments[p] and p in sch.locked for p in base.locked if p not in fired)
    assert rooms_the_build_grew(ds, sch, base, set()) == []
    note = fire_limit_note(sch)
    assert note.startswith("Fire limit: ") and note.endswith(" To keep a student in a full room, place them by hand and "
                                                              "confirm the room.")
    # every recommendation accepted: only HBH A301's Friday block is past its seats, and nobody can move from it
    acc = run(ds, Settings(), base=base, decisions=accept_all(ds, base))
    assert (len(acc.assignments), len(acc.unplaced)) == (3748, 22) and not acc.room_flags
    assert sorted(f.andrew_id for f in acc.fire_limit if not f.to_key) == ONCE_TAKEN_OUT
    assert not [f for f in acc.fire_limit if f.to_key]
    # through the op: no master_seed is this build, the seed is the Master build
    body = {"op": "schedule", "dataset": dataset_to_json(ds), "settings": {}, "locks": "keep"}
    body["assignments"], body["unplaced"] = schedule_to_json(base)
    answer = dispatch(body)
    assert (len(answer["unplaced"]), len(answer["fire_limit"]), answer["room_flags"]) == (23, 50, [])
    assert ROOM_CHECK_WARNING not in answer["warnings"] and any(w.startswith("Fire limit: ") for w in answer["warnings"])
    answer = dispatch({**body, "master_seed": seed_rows(base)})
    assert (len(answer["unplaced"]), answer["fire_limit"], len(answer["room_flags"])) == (9, [], 3)


def test_the_classes_the_programs_use_and_the_notes_upload_folds(term):
    """2026-11-20 (the owner: Erin does not need notes about classes no program uses). On Set B, 42 of the 208 courses
    (90 of the 368 sections) are classes the programs use: on a curriculum, in an either-or set, placed into by a sheet
    cell (95-813 and 95-895 are off the map but placed into), or held by a Master row. Upload folds only the lines the
    converter marks as about one section's inventory, and only for the other classes: 128 TBA lines, 82 -1 units lines
    and 13 rooms not on the sheet at the convert, and 112 TBA lines at the check. Every other line still shows."""
    from scheduler.program_use import program_courses

    ds, notes, base = term
    use = program_courses(ds, seed_rows(base))
    assert {"95-813", "95-895", "93-861"} <= use
    fold = L.fold_figures(ds, notes, base)
    assert (fold["program_courses"], fold["courses"], fold["program_sections"], fold["sections"]) == (42, 208, 90, 368)
    assert fold["convert_folded"] == {"room_unknown": 13, "tba": 128, "units": 82}
    assert fold["check_folded"] == {"tba": 112}
    # the stored counts do not change: every line is still in the convert's and the check's warnings
    assert notes["convert_warnings"] == 274 and notes["check_warnings"] == 172
    marked = {m["message"] for m in notes["convert_inventory"]}
    assert not [m for m in marked if "unknown section" in m or "row left out" in m]


def test_master_seed_keeps_one_letter_of_the_other_courses_for_a_first_only_student():
    """Review, 2026-11-21 (build-schedule-seed.ts settledGroups twin): MSPPM's Statistics (90-707; 90-711; 90-777)
    answered "Just the named course"; a student exempt from 90-707 with Master letters 90-711 A, 90-777 A1 and 90-707 A
    keeps 90-711 A locked (the office's placement), and neither the second letter of the cell nor the exempt course's.
    Under "All of them" no letter of the cell is kept. Synthetic data."""
    from scheduler.models import (COURSE_MARK, EXEMPT_FIRST_ONLY, EXEMPT_WHOLE, Dataset, Meeting, PlacementGroup,
                                  Program, Section, Student, exempt_rule_key)

    stats = PlacementGroup("stats", ("90-707", "90-711", "90-777"), ("MSPPM",))
    secs = {k: Section(k.split(" ")[0], k.split(" ")[1], "S", 12, "F", [Meeting(d, 600, 680)], 40)
            for k, d in (("90-707 A", "M"), ("90-711 A", "T"), ("90-777 A1", "W"), ("95-712 A", "R"))}

    def ds(rule):
        return Dataset(sections=secs, students={"s1": Student("s1", "MSPPM")},
                       programs={"MSPPM": Program("MSPPM", ["90-707", "90-711", "90-777", "95-712"])},
                       exemptions={"s1": {"90-707"}}, placements={"s1": {f"{COURSE_MARK}90-707": "EXEMPT"}},
                       placement_groups=[stats], exempt_rules={exempt_rule_key("MSPPM", stats.courses): rule})

    rows = [["s1", "90-711", "90-711 A"], ["s1", "90-777", "90-777 A1"], ["s1", "90-707", "90-707 A"],
            ["s1", "95-712", "95-712 A"]]
    seeded = L.master_seed(ds(EXEMPT_FIRST_ONLY), rows)
    assert seeded.assignments == {("s1", "90-711"): "90-711 A", ("s1", "95-712"): "95-712 A"}
    assert seeded.locked == set(seeded.assignments)
    assert L.master_seed(ds(EXEMPT_WHOLE), rows).assignments == {("s1", "95-712"): "95-712 A"}
