"""Round 2 (2026-10-31, #114, audit section 7): a room's seats are a physical limit, counted apart from section
enrollment, in the engine, the move preview and apply, the final check and the reports. Synthetic data only.
TypeScript twin: src/lib/over-max.test.mjs and the parity test in src/lib/rooms.test.mjs."""
import pytest

from scheduler import engine
from scheduler.engine import Settings, _free_seats, _State
from scheduler.exports import section_capacity_rows
from scheduler.metrics import over_max_count, section_report, summarize
from scheduler.models import Dataset, Meeting, Program, Schedule, Section, Student
from scheduler.occupancy import Occupancy, over_max_check, shared_room_groups
from scheduler.overrides import preview_move, validate_schedule
from scheduler.webapi import PayloadError, dispatch

MW9 = [Meeting("MW", 540, 620)]


def sec(course, s, room="HBH 1002", meetings=MW9, mini="F", cap=10, enrolled=0, room_cap=10):
    return Section(course, s, title=course, mini=mini, meetings=list(meetings), capacity=cap, enrolled=enrolled,
                   room=room, room_capacity=room_cap, max_enrollment=cap)


def ds_of(*secs, students=(), programs=None):
    return Dataset({s.key: s for s in secs}, {a.andrew_id: a for a in students}, programs or {}, {})


def report(ds, sch=None):
    rep = section_report(ds, sch or Schedule())
    return rep.set_index(rep["course"] + " " + rep["section"])


def test_six_and_six_in_a_ten_seat_room_is_over_in_every_check_and_names_the_room():
    a, b = sec("90-401", "A1", enrolled=6), sec("90-801", "A1", room="hbh-1002", enrolled=6)
    ds = ds_of(a, b)
    occ, load = Occupancy(ds), {a.key: 6, b.key: 6}
    assert occ.limit == {a.key: 10, b.key: 10}  # the room's 10 seats, not 10 + 10
    assert [occ.binding(load, k) for k in (a.key, b.key)] == [(12, 10, [b.key]), (12, 10, [a.key])]
    assert [occ.has_seat(load, k) for k in load] == [False, False] and [occ.over_by(load, k) for k in load] == [2, 2]
    assert validate_schedule(ds, Schedule()) == [
        "90-401 A1: over capacity (12/10, shared with 90-801 A1 in HBH 1002 (10 seats))",
        "90-801 A1: over capacity (12/10, shared with 90-401 A1 in hbh-1002 (10 seats))",
    ]
    row = report(ds).loc["90-401 A1"]
    assert (int(row["group_load"]), int(row["seat_load"]), int(row["seat_max"]), int(row["over_by"]), int(row["shared_max"]),
            row["shared_with"], bool(row["room_seats_unknown"]), bool(row["check_data"])) == (12, 12, 10, 2, 10, "90-801 A1", False, False)
    # PR 4a.1 (GAP 2): a room event, so OVER ROOM, its Why naming the room first
    assert row["capacity_status"] == "over_room"
    assert row["capacity_note"] == "OVER ROOM: 12 / 10 in HBH 1002 (+2), with 90-801 A1 at the same time."
    rows = {f"{r['Course']} {r['Section']}": r for r in section_capacity_rows(ds, Schedule())}
    assert (rows["90-401 A1"]["Max"], rows["90-401 A1"]["Seats left"], rows["90-401 A1"]["Status"]) == (10, -2, "OVER ROOM")


def test_the_move_preview_and_apply_ask_before_the_eleventh_seat_and_name_the_room():
    a, b = sec("90-401", "A1", enrolled=5), sec("90-801", "A1", enrolled=5)
    ds = ds_of(a, b, students=[Student("x1", "P1")], programs={"P1": Program("P1", ["90-401"])})
    pv = preview_move(ds, Schedule(), "x1", "90-401", a.key)
    assert pv.message() == "OK: 90-401 A1 load becomes 11 / cap 10 (OVER CAPACITY), shared with 90-801 A1 in HBH 1002 (10 seats)"
    mk = lambda course, enrolled: {"course": course, "section": "A1", "title": course, "units": 12, "mini": "F",  # noqa: E731
                                   "meetings": [{"days": "MW", "start": 540, "end": 620}], "capacity": 10, "enrolled": enrolled,
                                   "room": "HBH 1002", "room_capacity": 10}
    data = {"v": 1, "sections": [mk("90-401", 5), mk("90-801", 5)], "students": [{"andrew_id": "x1", "program": "P1"}],
            "programs": [{"name": "P1", "core_courses": ["90-401"], "core_unit_target": 12, "elective_units": 0,
                          "advisor_emails": "", "director_emails": ""}], "exemptions": {}}
    body = {"op": "apply_move", "dataset": data, "assignments": [], "unplaced": [["x1", "90-401", "no seat"]], "settings": {},
            "andrew_id": "x1", "course": "90-401", "to": "90-401 A1"}
    # 2026-11-20 (re-pinned once; build plan 8.2 and 10): the room is full, and the move asks before the eleventh seat.
    # The section-max confirmation never answers for a room (2026-11-09: a room was refused whatever was confirmed);
    # the room has its own confirmation, and with it the move is saved and the room still reads as over
    for confirm in (False, True):
        with pytest.raises(PayloadError) as e:
            dispatch({**body, "confirm_over_capacity": confirm})
        assert str(e.value) == ("90-401 A1 has no seat left in its room (10 / 10 seats in HBH 1002, with 90-801 A1). "
                                "Confirm that you want to go past the room's seats.")
    with pytest.raises(PayloadError, match="'confirm_over_room' must be true or false"):
        dispatch({**body, "confirm_over_room": "yes"})
    # the preview shows the room and its numbers before the save: picked by a person only, never the best fit
    pv = dispatch({**body, "op": "preview_move"})
    [cand] = [c for c in pv["candidates"] if c["section_key"] == "90-401 A1"]
    assert cand["room_full"] and cand["verdict"] == "warn"
    assert cand["notes"] == ["Room full (10 / 10 seats in HBH 1002)"] and pv["best"] is None
    saved = dispatch({**body, "confirm_over_room": True})
    assert saved["to"] == "90-401 A1" and ["x1", "90-401", "90-401 A1", False] in saved["assignments"]
    after = validate_schedule(ds, Schedule({("x1", "90-401"): a.key}))
    assert after[0] == "90-401 A1: over capacity (11/10, shared with 90-801 A1 in HBH 1002 (10 seats))"


def test_the_engine_never_fills_a_full_room_while_another_section_has_seats():
    """The audit's engine case: 90-801 A1 holds 6 taken elsewhere + 4 placed, so HBH 1002 at MW 9:00 is full; the 8
    students who need 90-401 all go to A2 (other room), none to A1 (on HEAD: 4 of them, 14 people in 10 seats)."""
    studs = [Student(f"s{i}", "P1" if i < 8 else "P2") for i in range(12)]
    progs = {"P1": Program("P1", ["90-401"]), "P2": Program("P2", ["90-801"])}
    a1, b1 = sec("90-401", "A1"), sec("90-801", "A1", enrolled=6)
    a2 = sec("90-401", "A2", room="HBH 2001", meetings=[Meeting("TR", 540, 620)])
    ds = ds_of(a1, b1, a2, students=studs, programs=progs)
    assert engine.run(ds).section_counts() == {"90-801 A1": 4, "90-401 A2": 8}
    # fill-by-seats reads the same rule: the room's last seats, not 90-401 A1's own max
    st = _State(ds, Settings(), Schedule(), load={"90-401 A1": 0, "90-801 A1": 9, "90-401 A2": 0})
    assert _free_seats(st, "90-401", {}) == 1 + 10


def test_only_sections_meeting_at_the_same_moment_share_the_room():
    at = lambda d, s, e: [Meeting(d, s, e)]  # noqa: E731
    cases = {
        "overlapping times": (sec("90-401", "A", enrolled=6), sec("90-801", "A", meetings=at("MW", 570, 650), enrolled=6), True),
        "full semester vs mini 1": (sec("90-401", "A", enrolled=6), sec("90-801", "A1", mini="1", enrolled=6), True),
        "another day": (sec("90-401", "A", enrolled=6), sec("90-801", "A", meetings=at("TR", 540, 620), enrolled=6), False),
        "back to back": (sec("90-401", "A", enrolled=6), sec("90-801", "A", meetings=at("MW", 620, 700), enrolled=6), False),
        "mini 1 vs mini 2": (sec("90-401", "A", mini="1", enrolled=6), sec("90-801", "A", mini="2", enrolled=6), False),
        "TBA": (sec("90-401", "A", room="TBA", enrolled=6), sec("90-801", "A", room="TBA", enrolled=6), False),
    }
    for why, (a, b, shared) in cases.items():
        ds = ds_of(a, b)
        assert bool(shared_room_groups(ds)) is shared, why
        assert Occupancy(ds).has_seat({a.key: 6, b.key: 6}, a.key) is (not shared), why
    # a chain: A (17:00-18:00) and C (18:00-19:00) never meet together, so B's busiest moment holds 8, not 12
    a = sec("44-001", "A", meetings=at("MW", 1020, 1080), enrolled=4)
    b = sec("44-002", "A", meetings=at("MW", 1050, 1110), enrolled=4)
    c = sec("44-003", "A", meetings=at("MW", 1080, 1140), enrolled=4)
    ds = ds_of(a, b, c)
    occ, load = Occupancy(ds), {a.key: 4, b.key: 4, c.key: 4}
    assert shared_room_groups(ds) == {a.key: [b.key], b.key: [a.key, c.key], c.key: [b.key]}
    assert [occ.seats_left(load, k) for k in load] == [2, 2, 2]


def test_unknown_or_disagreeing_seats_and_a_partner_without_a_max():
    # nobody knows the room's seats: round 9's sum of the maxes, flagged "room seats unknown"
    a, b = sec("90-401", "A1", cap=15, enrolled=10, room_cap=0), sec("90-801", "A1", cap=5, enrolled=11, room_cap=0)
    row = report(ds_of(a, b)).loc["90-401 A1"]
    assert (int(row["seat_load"]), int(row["seat_max"]), int(row["over_by"]), bool(row["room_seats_unknown"])) == (21, 20, 1, True)
    assert row["capacity_note"] == ("Over the shared max by 1 (21 / 20): it is cross-listed with 90-801 A1 (same room, same "
                                    "time, room seats unknown), counted together against the sum of their maxes.")
    # the room sheet says 12 on one row, an edit 8 on the other: the smaller
    a, b = sec("90-401", "A1", enrolled=4, room_cap=12), sec("90-801", "A1", enrolled=4, room_cap=8)
    assert Occupancy(ds_of(a, b)).binding({a.key: 4, b.key: 4}, a.key) == (8, 8, [b.key])
    # a partner with no max on file no longer switches the room off when its seats are known
    a, b = sec("90-401", "A1", enrolled=6), sec("90-801", "A1", cap=0, enrolled=6, room_cap=0)
    assert Occupancy(ds_of(a, b)).over_by({a.key: 6, b.key: 6}, b.key) == 2
    # a small room whose seats are known is a real limit, not "check the data" (the maxes add up to 4)
    a, b = sec("90-401", "A1", cap=2, enrolled=1, room_cap=3), sec("90-801", "A1", cap=2, enrolled=2, room_cap=3)
    row = report(ds_of(a, b)).loc["90-401 A1"]
    assert (bool(row["check_data"]), int(row["seat_load"]), int(row["seat_max"]), row["capacity_status"]) == (False, 3, 3, "full")


# Round 2 review (2026-10-31, #114): each meeting row keeps its own room. The pool was built from the first row's room
# for every meeting, so 90-711 A / 94-879 B2 / 95-703 E pooled in HBH 1002 on TR 14:00 (they are in 1204, 1206, 1002
# then), and 94-431 A2 + 94-834 A2 in HBH 1500 on F 9:00 were missed. Synthetic rows only.
MULTI_ROOM_CSV = """course,section,mini,days,start,end,max_enrollment,enrolled,room,room_capacity
90-711,A,F,F,15:30,16:50,40,10,HBH 1002,20
90-711,A,F,TR,14:00,15:20,40,10,HBH 1204,60
94-879,B2,2,F,14:00,15:20,40,10,HBH 1002,20
94-879,B2,2,TR,14:00,15:20,40,10,HBH 1206,60
95-703,E,F,TR,14:00,15:20,40,10,HBH 1002,20
94-431,A2,2,MW,9:00,10:20,40,6,HBH 2000,80
94-431,A2,2,F,9:00,10:20,40,6,HBH 1500,10
94-834,A2,2,F,9:00,10:20,40,6,hbh-1500,10
"""


def _multi_room_ds():
    import io

    from scheduler.ingest import load_sections

    return ds_of(*load_sections(io.StringIO(MULTI_ROOM_CSV)).values())


def test_each_meeting_row_keeps_its_room_and_pools_only_there():
    ds = _multi_room_ds()
    assert ds.sections["90-711 A"].room == "HBH 1002"
    assert ds.sections["90-711 A"].meetings == [Meeting("F", 930, 1010), Meeting("TR", 840, 920, "HBH 1204", 60)]
    assert ds.sections["94-431 A2"].meetings == [Meeting("MW", 540, 620), Meeting("F", 540, 620, "HBH 1500", 10)]
    # the false pool is gone and the real one is found, in its own room with its own seats
    assert shared_room_groups(ds) == {"94-431 A2": ["94-834 A2"], "94-834 A2": ["94-431 A2"]}
    load = {k: s.enrolled for k, s in ds.sections.items()}
    occ = Occupancy(ds)
    assert [occ.binding(load, k) for k in ("90-711 A", "94-879 B2", "95-703 E")] == [(10, 20, []), (10, 20, []), (10, 20, [])]
    assert occ.binding(load, "94-431 A2") == (12, 10, ["94-834 A2"])
    assert validate_schedule(ds, Schedule()) == [
        "94-431 A2: over capacity (12/10, shared with 94-834 A2 in HBH 1500 (10 seats))",
        "94-834 A2: over capacity (12/10, shared with 94-431 A2 in hbh-1500 (10 seats))",
    ]
    row = report(ds).loc["94-431 A2"]
    assert row["capacity_note"] == "OVER ROOM: 12 / 10 in HBH 1500 (+2), with 94-834 A2 at the same time."
    assert int(report(ds).loc["90-711 A"]["over_by"]) == 0


def test_a_meetings_room_travels_through_dataset_json_both_ways():
    from scheduler.webapi import dataset_from_json, dataset_to_json

    ds = _multi_room_ds()
    by = {f"{s['course']} {s['section']}": s for s in dataset_to_json(ds)["sections"]}
    assert by["90-711 A"]["meetings"] == [{"days": "F", "start": 930, "end": 1010},
                                          {"days": "TR", "start": 840, "end": 920, "room": "HBH 1204", "room_capacity": 60}]
    assert by["95-703 E"]["meetings"] == [{"days": "TR", "start": 840, "end": 920}]  # one room: the JSON (and id) as before
    back = dataset_from_json(dataset_to_json(ds))
    assert back.sections["94-431 A2"].meetings == ds.sections["94-431 A2"].meetings
    assert shared_room_groups(back) == shared_room_groups(ds)


# Round 2 re-review (2026-10-31, #114): a later row with a blank Room cell is no room (load_sections does not
# forward-fill merged cells), so its meeting is TBA and never pools in the first row's room. Typed TBA is the same.
BLANK_ROOM_CSV = """course,section,mini,days,start,end,max_enrollment,enrolled,room,room_capacity
94-431,A2,2,MW,9:00,10:20,40,6,HBH 1002,10
94-431,A2,2,F,9:00,10:20,40,6,,
94-834,A2,2,F,9:00,10:20,40,6,HBH 1002,10
"""


@pytest.mark.parametrize("cell", ["", "TBA"])
def test_a_later_row_with_no_room_never_pools_in_the_first_rows_room(cell):
    import io

    from scheduler.ingest import load_sections

    ds = ds_of(*load_sections(io.StringIO(BLANK_ROOM_CSV.replace("6,,\n", f"6,{cell},\n"))).values())
    assert ds.sections["94-431 A2"].meetings == [Meeting("MW", 540, 620), Meeting("F", 540, 620, "TBA", 0)]
    assert shared_room_groups(ds) == {}
    load = {k: s.enrolled for k, s in ds.sections.items()}
    assert Occupancy(ds).binding(load, "94-834 A2") == (6, 10, [])
    assert validate_schedule(ds, Schedule()) == []


# Round 2 re-review: a dataset stored before meetings kept their rooms has no `meeting_rooms` mark; its later meetings
# read as TBA (the convert dropped their rooms), so the false TR 14:00 pool in HBH 1002 is gone without a re-convert.
# A dataset written now marks a later meeting in the section's room, so that one still pools.
def test_a_dataset_stored_before_meeting_rooms_reads_later_meetings_as_tba():
    from scheduler.webapi import dataset_from_json, dataset_to_json

    tr, f = {"days": "TR", "start": 840, "end": 920}, lambda t: {"days": "F", "start": t, "end": t + 80}
    def wire(course, s, meetings):
        return {"course": course, "section": s, "title": course, "units": 6, "mini": "F", "meetings": meetings,
                "capacity": 40, "enrolled": 10, "room": "HBH 1002", "room_capacity": 20}
    legacy = {"v": 1, "records_max": True, "students": [], "programs": [], "exemptions": {},
              "sections": [wire("90-711", "A", [f(930), tr]), wire("94-879", "B2", [f(840), tr]), wire("95-703", "E", [tr])]}
    old = dataset_from_json(legacy)
    assert old.sections["90-711 A"].meetings == [Meeting("F", 930, 1010), Meeting("TR", 840, 920, "TBA", 0)]
    assert old.sections["95-703 E"].meetings == [Meeting("TR", 840, 920)]  # one meeting: the section's room, as typed
    assert shared_room_groups(old) == {}
    assert validate_schedule(old, Schedule()) == []
    assert "meeting_rooms" not in dataset_to_json(old)  # read back the same: TBA is typed out now
    assert dataset_from_json(dataset_to_json(old)).sections == old.sections
    marked = dataset_from_json({**legacy, "meeting_rooms": True})
    assert marked.sections["90-711 A"].meetings == [Meeting("F", 930, 1010), Meeting("TR", 840, 920)]
    assert shared_room_groups(marked) == {"90-711 A": ["94-879 B2", "95-703 E"], "94-879 B2": ["90-711 A", "95-703 E"],
                                          "95-703 E": ["90-711 A", "94-879 B2"]}
    assert dataset_to_json(marked)["meeting_rooms"] is True


SAME_ROOM_CSV = """course,section,mini,days,start,end,max_enrollment,enrolled,room,room_capacity
94-431,A2,2,MW,9:00,10:20,40,6,HBH 1002,10
94-431,A2,2,F,9:00,10:20,40,6,HBH 1002,10
94-834,A2,2,F,9:00,10:20,40,6,HBH 1002,10
95-100,A,2,TR,9:00,10:20,40,6,HBH 2000,80
95-100,A,2,TR,9:00,10:20,40,6,HBH 3000,30
"""


def test_a_later_row_in_the_same_room_is_marked_and_one_time_in_two_rooms_shows_once():
    import io

    from scheduler.exports import student_grid
    from scheduler.ingest import load_sections
    from scheduler.webapi import dataset_from_json, dataset_to_json

    ds = ds_of(*load_sections(io.StringIO(SAME_ROOM_CSV)).values())
    wire = dataset_to_json(ds)
    assert wire["meeting_rooms"] is True
    assert shared_room_groups(dataset_from_json(wire)) == {"94-431 A2": ["94-834 A2"], "94-834 A2": ["94-431 A2"]}
    two = ds.sections["95-100 A"]
    assert two.meetings == [Meeting("TR", 540, 620), Meeting("TR", 540, 620, "HBH 3000", 30)]  # both rooms counted
    assert two.times() == [Meeting("TR", 540, 620)]
    assert two.describe_times() == "TR 9:00AM-10:20AM"
    sch = Schedule({("x00000001", "95-100"): "95-100 A"})
    assert student_grid(ds, sch, "x00000001")[["day", "start", "end"]].values.tolist() == [["Tue", 540, 620], ["Thu", 540, 620]]


def test_a_section_alone_in_a_room_whose_seats_are_known_is_held_to_those_seats():
    """Round 2 review (Codex P2): a later meeting in a smaller room, with no other section there, used to skip the
    room's limit entirely: 10 taken outside in a 5-seat room was never over."""
    a = sec("90-401", "A1", cap=40, enrolled=10, room="HBH 3001", room_cap=5)
    ds = ds_of(a)
    occ, load = Occupancy(ds), {a.key: 10}
    assert occ.binding(load, a.key) == (10, 5, [])
    assert occ.has_seat(load, a.key) is False and occ.over_by(load, a.key) == 5
    assert validate_schedule(ds, Schedule()) == ["90-401 A1: over capacity (10/5 in HBH 3001 (5 seats))"]
    # the move preview refuses the 10th student and names the room
    a9 = sec("90-401", "A1", cap=40, enrolled=9, room="HBH 3001", room_cap=5)
    ds9 = ds_of(a9, students=[Student("x1", "P1")], programs={"P1": Program("P1", ["90-401"])})
    assert preview_move(ds9, Schedule(), "x1", "90-401", a9.key).message() == (
        "OK: 90-401 A1 load becomes 10 / cap 5 (OVER CAPACITY) in HBH 3001 (5 seats)")
    # the later meeting in a smaller room is counted though the first row's room is big
    two = sec("90-401", "A2", cap=40, enrolled=6, room="HBH 1002", room_cap=40,
              meetings=[Meeting("MW", 540, 620), Meeting("F", 540, 620, "HBH 3001", 5)])
    assert Occupancy(ds_of(two)).binding({two.key: 6}, two.key) == (6, 5, [])
    # a room whose seats are unknown still leaves the section's own max in charge
    open_room = sec("90-401", "A3", cap=10, enrolled=6, room="HBH 3002", room_cap=0)
    occ3, load3 = Occupancy(ds_of(open_room)), {open_room.key: 6}
    assert occ3.binding(load3, open_room.key) == (6, 10, []) and occ3.has_seat(load3, open_room.key) is True


# ---------- the over-max figure (Builder's decision 4, 2026-11-05): one count per physical event ----------

def test_the_figure_counts_a_room_past_its_seats_once_and_a_section_past_its_own_max_once_each():
    """6 + 6 in a 10-seat room: both rows are refused by the gates (over_capacity), but the figure is ONE room event
    (neither section is past its own max of 10); a section past its own max is its own event wherever it meets. The
    rows carry both readings: own_over_by, and the room event they are in."""
    a, b = sec("90-401", "A1", enrolled=6), sec("90-801", "A1", room="hbh-1002", enrolled=6)
    c = sec("95-100", "A", room="HBH 2001", cap=2, enrolled=3, room_cap=40)  # 3 / 2 alone in a roomy room
    ds = ds_of(a, b, c)
    occ, load = Occupancy(ds), {a.key: 6, b.key: 6, c.key: 3}
    secs, rooms = occ.over_max_events(load)
    assert [(e.key, e.load, e.capacity, e.over_by) for e in secs] == [(c.key, 3, 2, 1)]
    assert [(e.label, e.members, e.load, e.seats, e.over_by) for e in rooms] == [("HBH 1002 · 90-401 A1 + 90-801 A1", (a.key, b.key), 12, 10, 2)]
    assert occ.over_max_count(load) == 2
    rep = report(ds)
    assert list(rep["over_capacity"]) == [True, True, True], "what a gate refuses: every member of the full room"
    assert list(rep["own_over_by"]) == [0, 0, 1]
    assert list(rep["room_event"]) == ["HBH 1002 · 90-401 A1 + 90-801 A1"] * 2 + [""]
    assert summarize(ds, Schedule()).over_capacity_sections == 2 == over_max_count(ds, Schedule())
    assert over_max_check(ds, load)["by_section"][b.key] == {"own_over_by": 0, "room_events": ["HBH 1002 · 90-401 A1 + 90-801 A1"]}


def test_a_section_meeting_twice_whose_second_room_is_smaller_and_shared_counts_that_room_once():
    """PR #131 review (Bugbot): 90-401 A meets MW in its own 50-seat room and TR in HBH 2010 (20 seats), where 90-801 A
    also meets. Its limit is its main room's (30), so its one-section HBH 2010 pool (the gate's) reads 25 > 20 and the
    shared TR moment reads 25 + 0 > 20: one physical overage, counted once (the shared moment's event)."""
    tr = Meeting("TR", 14 * 60, 15 * 60 + 20, room="HBH 2010", room_capacity=20)
    a = sec("90-401", "A", room="HBH 1000", room_cap=50, cap=30, meetings=[*MW9, tr], enrolled=25)
    b = sec("90-801", "A", room="HBH 2010", room_cap=20, cap=20, meetings=[tr])
    occ, load = Occupancy(ds_of(a, b)), {a.key: 25, b.key: 0}
    secs, rooms = occ.over_max_events(load)
    assert secs == []
    assert [(e.label, e.load, e.seats) for e in rooms] == [("HBH 2010 · 90-401 A + 90-801 A", 25, 20)]
    assert occ.over_max_count(load) == 1
    # alone in that smaller room (nothing shares it), the one-section pool is the room's only event, and still counts
    alone, load_alone = Occupancy(ds_of(a)), {a.key: 25}
    assert [(e.label, e.load, e.seats) for e in alone.over_max_events(load_alone)[1]] == [("HBH 2010 · 90-401 A", 25, 20)]


def test_a_room_past_its_seats_is_the_room_s_event_even_when_a_class_in_it_is_past_its_own_max():
    """2026-11-09 (owner's rule; review finding, replacing Builder's decision 4's clamp): the max is the planning
    target and the room the limit, so the room's test is its real occupancy against its seats, the save gate's test.
    94-431 B2 at 33 / 30 with 94-834 B2 at 8 / 10 in a 40-seat room (41 / 40) is two events: the section past its
    max and the room past its seats (it used to be the section's alone, and the Dashboard said no room was over while
    every save into it was refused). Raise its max to 33 and only the room is left. A room whose seats nobody knows is
    held to the sum of the maxes, which is not a room limit: its overages are section events only. A section alone in a
    room smaller than its max is a room event. Two classes meeting together twice a week in one room are one event,
    not two."""
    a = sec("94-431", "B2", room="HBH 1202", cap=30, enrolled=33, room_cap=40)
    b = sec("94-834", "B2", room="HBH 1202", cap=10, enrolled=8, room_cap=40)
    occ, load = Occupancy(ds_of(a, b)), {a.key: 33, b.key: 8}
    assert [occ.over_by(load, k) for k in load] == [3, 1], "both rows are refused by the gates (the pool binds b)"
    secs, rooms = occ.over_max_events(load)
    assert [e.key for e in secs] == [a.key] and occ.over_max_count(load) == 2
    assert [(e.label, e.load, e.seats, e.over_by) for e in rooms] == [("HBH 1202 · 94-431 B2 + 94-834 B2", 41, 40, 1)]
    # alone in a 60-seat room with 70 against a max of 40: the section's event and the room's
    big = sec("96-001", "A", room="HBH 1500", cap=40, enrolled=70, room_cap=60)
    secs0, rooms0 = Occupancy(ds_of(big)).over_max_events({big.key: 70})
    assert [e.key for e in secs0] == [big.key] and [(e.load, e.seats) for e in rooms0] == [(70, 60)]
    raised = sec("94-431", "B2", room="HBH 1202", cap=33, enrolled=33, room_cap=40)
    secs2, rooms2 = Occupancy(ds_of(raised, b)).over_max_events({raised.key: 33, b.key: 8})
    assert secs2 == [] and [(e.label, e.load, e.seats, e.over_by) for e in rooms2] == [("HBH 1202 · 94-431 B2 + 94-834 B2", 41, 40, 1)]
    x = sec("94-804", "A", room="HBH 1002", cap=30, enrolled=30, room_cap=0)  # the staff Ask fixture: pooled 32 / 31
    y = sec("94-704", "A", room="HBH 1002", cap=1, enrolled=2, room_cap=0)
    occ3, load3 = Occupancy(ds_of(x, y)), {x.key: 30, y.key: 2}
    assert [occ3.over_by(load3, k) for k in load3] == [1, 1]
    secs3, rooms3 = occ3.over_max_events(load3)
    assert [e.key for e in secs3] == [y.key] and rooms3 == [] and occ3.over_max_count(load3) == 1
    solo = sec("90-401", "A1", cap=40, enrolled=10, room="HBH 3001", room_cap=5)
    secs4, rooms4 = Occupancy(ds_of(solo)).over_max_events({solo.key: 10})
    assert secs4 == [] and [(e.label, e.load, e.seats) for e in rooms4] == [("HBH 3001 · 90-401 A1", 10, 5)]
    twice = [Meeting("MW", 540, 620), Meeting("TR", 780, 860)]
    p = sec("50-001", "A", room="HBH 1300", meetings=twice, cap=10, enrolled=6, room_cap=10)
    q = sec("50-002", "A", room="HBH 1300", meetings=twice, cap=10, enrolled=6, room_cap=10)
    assert len(Occupancy(ds_of(p, q)).room_events({p.key: 6, q.key: 6})) == 1
    # a suspect shared max ("check the data": maxes of 2 + 2 in a room with unknown seats) is never an event
    s1 = sec("25-001", "A", room="HBH 1211", cap=2, enrolled=1, room_cap=0)
    s2 = sec("25-002", "A", room="HBH 1211", cap=2, enrolled=9, room_cap=0)
    secs5, rooms5 = Occupancy(ds_of(s1, s2)).over_max_events({s1.key: 1, s2.key: 9})
    assert [e.key for e in secs5] == [s2.key] and rooms5 == []


# ---------- the Builder's room-seat rule (2026-11-06): the office's full sections take students up to the room ----------

def _needs(course, *aids, program="MISM"):
    return [Student(a, program) for a in aids], {program: Program(program, [course])}


def test_a_section_the_office_filled_to_its_max_takes_students_up_to_its_room_and_never_past():
    """10 enrolled in a 10-max section whose room holds 14: four more students are seated (14 / 14), the fifth has no
    seat and the reason names the room and the max; the raise is on the answer (room_ceilings)."""
    a = sec("95-896", "A", cap=10, enrolled=10, room="HBH 1206", room_cap=14)
    students, programs = _needs("95-896", "s1", "s2", "s3", "s4", "s5")
    ds = ds_of(a, students=students, programs=programs)
    sch = engine.run(ds, Settings())
    assert sch.room_ceilings == {a.key: (14, 10)}
    assert sch.section_counts()[a.key] == 4 and len(sch.unplaced) == 1
    (u,) = sch.unplaced
    assert u.reason.startswith("no seat") and "A full (14 / 14 in HBH 1206 (14 seats; the max is 10))" in u.reason
    # the rule never counts a raised section's room seats as open seats to split by (the max is the planning guide)
    occ = Occupancy(ds)
    occ.raise_to_room(ds, {a.key: 10})
    assert occ.seats_left({a.key: 10}, a.key) == 4 and occ.seats_under_max({a.key: 10}, a.key) == 0
    assert occ.binding({a.key: 12}, a.key) == (12, 14, [])


def test_a_seat_under_the_max_beats_a_raised_sections_seat_past_it_whatever_the_soft_costs_say():
    """PR #131 review (Codex): 95-896 A (Monday, max 20, 20 enrolled, a 40-seat room: raised) against its Friday sibling
    B (max 40, 39 enrolled) that overlaps the student's other Friday class, a permitted overlap. The Friday penalty
    (5) used to outweigh A's balance gap (5, by key order), so the student sat at 21 / 20 in A while B's legal seat
    stayed empty. A raised section's seats past its max are the last resort (_under_max): B wins, 40 / 40, and A stays
    at its max; the raised seat is taken only once B is full."""
    mon = sec("95-896", "A", cap=20, enrolled=20, room="HBH 1206", room_cap=40)
    fri = sec("95-896", "B", cap=40, enrolled=39, room="HBH 1202", room_cap=40, meetings=[Meeting("F", 540, 620)])
    other = sec("90-700", "A", cap=50, enrolled=0, room="HBH 2011", room_cap=50, meetings=[Meeting("F", 540, 620)])
    students = [Student("s1", "MISM")]
    programs = {"MISM": Program("MISM", ["90-700", "95-896"])}
    ds = ds_of(mon, fri, other, students=students, programs=programs)
    st = _State(ds, Settings(), Schedule(), load={mon.key: 20, fri.key: 39, other.key: 0})
    st.occ.raise_to_room(ds, {mon.key: 20, fri.key: 39})
    st.add("s1", other)
    # the soft costs alone would put the student in A (the tie falls to the key): the partition is what decides
    assert st.cost("s1", mon) <= st.cost("s1", fri)
    assert engine._best_section(st, "s1", [mon, fri]) is fri
    sch = engine.run(ds, Settings())
    assert sch.room_ceilings == {mon.key: (40, 20)}
    assert sch.assignments[("s1", "95-896")] == fri.key and not sch.unplaced
    # a second student finds B full: only then does A's room seat come into play (21 / 20, within the room's 40)
    sch2 = engine.run(ds_of(mon, fri, other, students=[*students, Student("s2", "MISM")], programs=programs), Settings())
    assert sch2.section_counts() == {other.key: 2, fri.key: 1, mon.key: 1} and not sch2.unplaced



def test_the_max_fills_first_then_the_room_and_the_max_holds_when_the_room_is_unknown_or_no_bigger():
    """The Builder's follow-up (2026-11-06): the office's own load no longer gates the raise. A section at 9 of its max
    10 in a 14-seat room takes its one seat under the max first (the planning target), then the rest up to the room:
    two students, both placed (11 / 10, room 14). A section whose room seats nobody knows, or whose room holds no more
    than the max, keeps the max as its ceiling."""
    short = sec("95-896", "A", cap=10, enrolled=9, room="HBH 1206", room_cap=14)
    unknown = sec("95-703", "A", cap=10, enrolled=10, room="HBH 9999", room_cap=0, meetings=[Meeting("TR", 600, 680)])  # seats nobody knows
    small = sec("95-710", "A", cap=10, enrolled=10, room="HBH 2011", room_cap=10, meetings=[Meeting("MW", 780, 860)])
    ds = ds_of(short, unknown, small)
    occ = Occupancy(ds)
    assert occ.room_ceiling_for(ds, short.key, {short.key: 9}) == (14, "raised")
    assert occ.room_ceiling_for(ds, unknown.key, {unknown.key: 10}) == (None, "no_room")
    assert occ.room_ceiling_for(ds, small.key, {small.key: 10}) == (None, "no_bigger")
    assert occ.raise_to_room(ds, {short.key: 9, unknown.key: 10, small.key: 10}) == {short.key: (14, 9)}
    students, programs = _needs("95-896", "s1", "s2")
    sch = engine.run(ds_of(short, students=students, programs=programs), Settings())
    assert sch.section_counts()[short.key] == 2 and not sch.unplaced, "the seat under the max, then one past it up to the room"
    # a course with only the no-bigger section: the max holds, and the reason names the max
    students, programs = _needs("95-710", "s1")
    sch2 = engine.run(ds_of(small, students=students, programs=programs), Settings())
    assert len(sch2.unplaced) == 1 and "A full (10 / 10" in sch2.unplaced[0].reason


def test_a_raised_section_takes_nobody_when_its_shared_room_is_already_full_at_that_moment():
    """95-896 A (max 10, 10 enrolled) meets in a 20-seat room where 95-796 D1 (max 10, 10 enrolled) meets at the same
    time: the room's seats less the partner's max leave nothing past A's max, so A is not raised (room_ceiling_for:
    "partners") and nobody is added; shared-room occupancy is the ceiling, as the Builder asked."""
    a = sec("95-896", "A", cap=10, enrolled=10, room="HBH 1206", room_cap=20)
    d = sec("95-796", "D1", cap=10, enrolled=10, room="hbh-1206", room_cap=20)
    students, programs = _needs("95-896", "s1", "s2", "s3")
    ds = ds_of(a, d, students=students, programs=programs)
    assert Occupancy(ds).room_ceiling_for(ds, a.key, {a.key: 10, d.key: 10}) == (None, "partners")
    sch = engine.run(ds, Settings())
    assert sch.room_ceilings == {}
    assert sch.section_counts().get(a.key, 0) == 0 and len(sch.unplaced) == 3
    assert "A full (10 / 10)" in sch.unplaced[0].reason
    # the same room at another time is free: a second section of the course there takes them
    b = sec("95-896", "B", cap=10, enrolled=10, room="HBH 1206", room_cap=20, meetings=[Meeting("TR", 600, 680)])
    sch2 = engine.run(ds_of(a, d, b, students=students, programs=programs), Settings())
    assert sch2.section_counts()[b.key] == 3 and not sch2.unplaced


def test_a_raised_section_never_takes_the_seats_a_partner_under_its_max_may_still_need():
    """PR #131 review (Bugbot): 95-896 A (max 10, 10 enrolled) shares a 30-seat room with 95-703 A (max 12, 4
    enrolled), which may fill to 12. The raise stops at 30 - 12 = 18, so 95-896's students take at most 8 more and the
    95-703 students who come later all have their legal seats; the placement pass reserves nothing when every want
    fits, so the cap has to be in the ceiling itself."""
    a = sec("95-896", "A", cap=10, enrolled=10, room="HBH 1206", room_cap=30)
    d = sec("95-703", "A", cap=12, enrolled=4, room="hbh-1206", room_cap=30)
    occ = Occupancy(ds_of(a, d))
    assert occ.room_ceiling_for(ds_of(a, d), a.key, {a.key: 10, d.key: 4}) == (18, "raised")
    assert occ.room_ceiling_for(ds_of(a, d), d.key, {a.key: 10, d.key: 4}) == (20, "raised"), "30 seats less 95-896 A's max of 10"
    # 95-896's 14 students are placed first by key order: 8 take the room up to 18, six have no seat; then 95-703's 8
    # all fit (4 + 8 = 12, the room at 30 / 30)
    students = [Student(f"a{i}", "MISM") for i in range(14)] + [Student(f"b{i}", "BIDA") for i in range(8)]
    programs = {"MISM": Program("MISM", ["95-896"]), "BIDA": Program("BIDA", ["95-703"])}
    sch = engine.run(ds_of(a, d, students=students, programs=programs), Settings())
    counts = sch.section_counts()
    assert counts[d.key] == 8, "every 95-703 student has their legal under-max seat"
    assert counts[a.key] == 8 and len(sch.unplaced) == 6 and all(u.course == "95-896" for u in sch.unplaced)
    # a partner already at its max keeps its max: the raise reaches the rest of the room
    full_partner = sec("95-703", "A", cap=12, enrolled=12, room="hbh-1206", room_cap=30)
    assert Occupancy(ds_of(a, full_partner)).room_ceiling_for(ds_of(a, full_partner), a.key, {a.key: 10, full_partner.key: 12}) == (18, "raised")
    # a partner past its max keeps what it holds
    over_partner = sec("95-703", "A", cap=12, enrolled=15, room="hbh-1206", room_cap=30)
    assert Occupancy(ds_of(a, over_partner)).room_ceiling_for(ds_of(a, over_partner), a.key, {a.key: 10, over_partner.key: 15}) == (15, "raised")
    # a partner whose headroom eats the whole room: no raise, and the note says why
    big = sec("95-703", "A", cap=25, enrolled=4, room="hbh-1206", room_cap=30)
    assert Occupancy(ds_of(a, big)).room_ceiling_for(ds_of(a, big), a.key, {a.key: 10, big.key: 4}) == (None, "partners")



def test_the_build_note_says_why_the_max_held_for_each_section():
    """PR #131 review (Bugbot): every section the rule could not raise says its own reason and names the room that
    bound it: the room no bigger than the max, a meeting's room unknown, or the room's other classes keeping its seats
    (not the section's own room when another meeting's room was the limit)."""
    from scheduler.webapi import locked_full_note
    no_bigger = sec("95-896", "A", cap=10, enrolled=10, room="HBH 2011", room_cap=10)
    unknown = sec("95-896", "B", cap=10, enrolled=10, room="HBH 1206", room_cap=20,
                  meetings=[Meeting("MW", 540, 620), Meeting("F", 540, 620, room="TBA")])
    shared = sec("95-896", "C", cap=10, enrolled=10, room="HBH A301", room_cap=150,
                 meetings=[Meeting("TR", 600, 680), Meeting("F", 600, 680, room="HBH 1204", room_capacity=60)])
    partner = sec("90-710", "A", cap=55, enrolled=0, room="HBH 1204", room_cap=60, meetings=[Meeting("F", 600, 680)])
    students = [Student(f"s{i}", "MISM") for i in range(3)]
    ds = ds_of(no_bigger, unknown, shared, partner, students=students, programs={"MISM": Program("MISM", ["95-896"])})
    base = Schedule({("x", "95-896"): no_bigger.key}, locked={("x", "95-896")})  # a lock, so the note applies
    sch = engine.run(ds, Settings(), base=base)
    assert len(sch.unplaced) == 3 and all(u.reason.startswith("no seat") for u in sch.unplaced)
    note = locked_full_note(ds, sch, base)
    assert note and "A 10 locked + 0 / 10: the room holds no more than the max (HBH 2011 has 10 seats)" in note
    assert "B 10 locked + 0 / 10: a meeting's room seats are unknown, so the max holds" in note
    # C's own room is A301 (150), but its Friday meeting in HBH 1204 shares with 90-710 A, whose max of 55 keeps the seats
    assert "C 10 locked + 0 / 10: the room's other classes may still need its seats up to their maxes (HBH 1204, 60 seats)" in note
    # re-pinned 2026-11-10: the ways out no longer offer "Allow seats over the max" (gone). Re-pinned 2026-11-20: the
    # line said "a room's seats are a hard limit"; a person's own save may now go past a room once the room is
    # confirmed, so it says what is still true of the build, and names the page as the app does (Students)
    assert "the build never adds a student to a room at or past its seats" in note and "hard limit" not in note
    assert "unlock some of the office's placements in Students and build again" in note
    assert "Allow seats over the max" not in note


def test_a_repair_that_frees_a_seat_under_the_max_runs_before_a_raised_seat_is_used():
    """PR #131 review (Bugbot): 95-896 A is at its max 10 in a 30-seat room and conflict-free; 95-896 B has seats under
    its max but meets with the student's 90-710 A, which could move to its free sibling 90-710 B. The within-capacity
    repair (move 90-710, take 95-896 B) must win over seating the student past A's max; the balance and long-day passes
    never move a placed student into a seat past a max either."""
    a = sec("95-896", "A", cap=10, enrolled=10, room="HBH 1206", room_cap=30, meetings=[Meeting("MW", 540, 620)])
    b = sec("95-896", "B", cap=10, enrolled=0, room="HBH 1204", room_cap=60, meetings=[Meeting("TR", 600, 680)])
    ya = sec("90-710", "A", cap=20, enrolled=0, room="HBH 1002", room_cap=63, meetings=[Meeting("TR", 600, 680)])
    yb = sec("90-710", "B", cap=20, enrolled=0, room="HBH 1005", room_cap=48, meetings=[Meeting("MW", 780, 860)])
    ds = ds_of(a, b, ya, yb, students=[Student("s1", "MISM")], programs={"MISM": Program("MISM", ["90-710", "95-896"])})
    base = Schedule({("s1", "90-710"): ya.key})  # the student holds 90-710 A, unlocked, when 95-896 is placed
    sch = engine.run(ds, Settings(), base=base)
    assert sch.student_sections("s1") == {"90-710": yb.key, "95-896": b.key}, "the repair, not the raised seat"
    assert sch.section_counts().get(a.key, 0) == 0 and not sch.unplaced
    # with no repair possible (90-710 B clashes with 95-896 B too), the raised seat is the honest last resort
    yb2 = sec("90-710", "B", cap=20, enrolled=0, room="HBH 1005", room_cap=48, meetings=[Meeting("TR", 600, 680)])
    sch2 = engine.run(ds_of(a, b, ya, yb2, students=[Student("s1", "MISM")], programs={"MISM": Program("MISM", ["90-710", "95-896"])}), Settings(), base=base)
    assert sch2.student_sections("s1")["95-896"] == a.key and not sch2.unplaced


def test_the_last_resort_takes_a_seat_the_room_has_left_and_never_a_room_with_none():
    """PR #131 review (Bugbot): a full section with no room could beat a raised sibling with seats left. 95-896 A is at
    its max 10 in a 10-seat room (no room left); B is at its max 10 in a 30-seat room; both conflict-free: the student
    goes to B (the room has seats), never past A's room. Re-pinned 2026-11-10: this pinned the "Allow seats over the
    max" pass (`allow_over`); the switch and the parameter are gone (the old flag is ignored), and with no raised seat
    left there is no seat at all."""
    a = sec("95-896", "A", cap=10, enrolled=10, room="HBH 2011", room_cap=10, meetings=[Meeting("MW", 540, 620)])
    b = sec("95-896", "B", cap=10, enrolled=10, room="HBH 1206", room_cap=30, meetings=[Meeting("TR", 600, 680)])
    students, programs = _needs("95-896", "s1")
    ds = ds_of(a, b, students=students, programs=programs)
    st = _State(ds, Settings.from_dict({"allow_over_capacity": True}), Schedule(), load={k: s.enrolled for k, s in ds.sections.items()})
    st.schedule.room_ceilings = st.occ.raise_to_room(ds, dict(st.load))
    assert b.key in st.schedule.room_ceilings and a.key not in st.schedule.room_ceilings
    from scheduler.engine import _best_section
    assert _best_section(st, "s1", [a, b]) is None, "without raised_ok, no seat under a max"
    assert _best_section(st, "s1", [a, b], raised_ok=True).key == b.key
    st.load[b.key] = 30  # B's room full too: nothing left anywhere, and nothing past a room
    assert _best_section(st, "s1", [a, b], raised_ok=True) is None


def test_raise_to_room_reads_the_room_seats_built_once_so_a_large_term_starts_in_well_under_a_second():
    """PR #131 review (Codex): room_ceiling_for rebuilt the room-seat map per section, so raise_to_room was quadratic
    (about 1.5 s for 1,000 sections, 6 s for 2,000). The map is built once with the Occupancy; 2,000 timed sections in
    known rooms now raise in a fraction of a second."""
    import time
    secs = [sec(f"9{i // 100:01d}-{i % 1000:03d}", "A", cap=20, enrolled=20, room=f"HBH {1000 + i}", room_cap=60,  # a room each: every one raises
                meetings=[Meeting("MW" if i % 2 else "TR", 540 + (i % 8) * 90, 620 + (i % 8) * 90)]) for i in range(2000)]
    ds = ds_of(*secs)
    t = time.perf_counter()
    occ = Occupancy(ds)
    raised = occ.raise_to_room(ds, {s.key: 20 for s in secs})
    assert len(raised) == 2000 and time.perf_counter() - t < 1.0
    assert occ.room_seats["HBH1000"] == 60


def test_the_room_is_the_smallest_known_room_the_section_meets_in_and_a_placeholder_room_blocks_the_raise():
    two = sec("95-896", "A", cap=10, enrolled=10, room="HBH A301", room_cap=150,
              meetings=[Meeting("MW", 540, 620), Meeting("F", 540, 620, room="HBH 2011", room_capacity=16)])
    tba = sec("95-703", "A", cap=10, enrolled=10, room="TBA", room_cap=0, meetings=[Meeting("TR", 600, 680)])
    ds = ds_of(two, tba)
    occ = Occupancy(ds)
    assert occ.raise_to_room(ds, {two.key: 10, tba.key: 10}) == {two.key: (16, 10)}


def test_a_room_smaller_than_the_typed_max_is_the_rooms_event_never_a_sections():
    """PR #131 review (Codex): `capacity` is the LIMIT (rooms.section_limit: the smaller of the typed max and the room's
    seats), so a section in a room smaller than its Maximum Enrollment read as over its max at the room's size, and a
    room past its seats counted twice (the section's event and the room's). The section event and the room's clamped
    test read the typed max when the dataset records one (records_max / max_enrollment), else the limit as before; the
    gates keep reading the limit."""
    tr = [Meeting("TR", 600, 680)]
    a = Section("94-431", "B2", mini="2", meetings=tr, capacity=40, room="HBH 1500", room_capacity=40, max_enrollment=60)
    b = Section("94-834", "B2", mini="2", meetings=tr, capacity=40, room="hbh-1500", room_capacity=40, max_enrollment=60)
    ds = ds_of(a, b)
    ds.records_max = True
    occ = Occupancy(ds)
    secs, rooms = occ.over_max_events({a.key: 41, b.key: 1})  # 41 + 1 in 40 seats, both within their max of 60
    assert secs == [] and [(e.label, e.load, e.seats, e.over_by) for e in rooms] == [("HBH 1500 · 94-431 B2 + 94-834 B2", 42, 40, 2)]
    assert occ.over_max_count({a.key: 41, b.key: 1}) == 1
    assert [occ.over_by({a.key: 41, b.key: 1}, k) for k in (a.key, b.key)] == [2, 2], "the gates still read the limit (the room)"
    # past the typed max: the section's event at the max's numbers, and the room's (60 + 0 clamped > 40), two fixes
    secs2, rooms2 = occ.over_max_events({a.key: 61, b.key: 0})
    assert [(e.key, e.load, e.capacity, e.over_by) for e in secs2] == [(a.key, 61, 60, 1)]
    assert [(e.label, e.load, e.seats, e.over_by) for e in rooms2] == [("HBH 1500 · 94-431 B2 + 94-834 B2", 61, 40, 21)]
    # alone in a room smaller than its max (max 40, 38 seats, limit 38) at 39: the room's event, own_over_by 0
    solo = Section("90-819", "A", meetings=MW9, capacity=38, enrolled=39, room="HBH 1006", room_capacity=38, max_enrollment=40)
    ds_solo = ds_of(solo)
    ds_solo.records_max = True
    occ_solo = Occupancy(ds_solo)
    secs3, rooms3 = occ_solo.over_max_events({solo.key: 39})
    assert secs3 == [] and [(e.label, e.load, e.seats) for e in rooms3] == [("HBH 1006 · 90-819 A", 39, 38)]
    assert occ_solo.own_over_by({solo.key: 39}, solo.key) == 0 and occ_solo.over_by({solo.key: 39}, solo.key) == 1
    rep = report(ds_solo)
    assert list(rep["own_over_by"]) == [0] and list(rep["room_event"]) == ["HBH 1006 · 90-819 A"]
    assert summarize(ds_solo, Schedule()).over_capacity_sections == 1
    # no typed max in a dataset that records one: no max to be over (a room event when the seats are known)
    no_max = Section("90-819", "B", meetings=MW9, capacity=38, enrolled=39, room="HBH 1006", room_capacity=38)
    none = Section("90-819", "C", meetings=MW9, capacity=0, enrolled=50)
    ds_none = ds_of(no_max, none)
    ds_none.records_max = True
    secs4, rooms4 = Occupancy(ds_none).over_max_events({no_max.key: 39, none.key: 50})
    assert secs4 == [] and [e.label for e in rooms4] == ["HBH 1006 · 90-819 B"]
    # a sibling's typed max says the max is on file even without the marker; with neither, the limit reads as before
    secs5, rooms5 = Occupancy(ds_of(no_max, solo)).over_max_events({no_max.key: 39, solo.key: 39})
    assert secs5 == [] and [e.label for e in rooms5] == ["HBH 1006 · 90-819 B + 90-819 A"]
    # (with neither, the section reads its limit, the room's 38, as its max; 2026-11-09: the room past its seats is
    # the room's event too, its real occupancy against its seats, as the save gate reads it)
    secs6, rooms6 = Occupancy(ds_of(no_max)).over_max_events({no_max.key: 39})
    assert [(e.key, e.load, e.capacity) for e in secs6] == [(no_max.key, 39, 38)]
    assert [(e.label, e.load, e.seats) for e in rooms6] == [("HBH 1006 · 90-819 B", 39, 38)]
