"""PR 4a.1 (Parth's rule, 2026-11-10): a room's seats can never be overridden. A section in a room past its seats at some
moment (the figure's room events, Occupancy.room_events: the Dashboard's rule, never the binding side, which mixes in the
sum of the pooled sections' maxes) says OVER ROOM, first and in red, in the Section capacity export, the schedule
workbook's Sections sheet and the program workbook's Section loads; the export pre-flight has its own "Room seats" check
that nothing acknowledges and that keeps the run from being marked final. Synthetic data only. TypeScript twin:
src/lib/room-fix.test.mjs (capacityRows) and src/lib/room-overage.test.mjs (Mark final)."""
import base64
import io

import pandas as pd

from scheduler.exports import program_workbook, schedule_workbook, section_capacity_rows, section_capacity_workbook
from scheduler.metrics import section_report
from scheduler.models import Dataset, Meeting, Program, Schedule, Section, Student
from scheduler.webapi import dataset_to_json, dispatch
from scheduler.webapi import schedule_to_json as _sch_json

TR1 = [Meeting("TR", 780, 860)]
RUN = {"term": "Fall 2027", "number": 3, "status": "draft", "practice": False, "data_mode": "real"}


def sec(course, s, room, room_cap, cap=40, enrolled=0, meetings=TR1):
    return Section(course, s, title=course, mini="F", meetings=list(meetings), capacity=min(cap, room_cap) if room_cap else cap,
                   enrolled=enrolled, room=room, room_capacity=room_cap, max_enrollment=cap)


def lowered_world():
    """90-777 A1: 44 enrolled elsewhere + 6 placed = 50, max 40, in HBH 1202 lowered to 45; A2 in HBH 1204 (60), empty."""
    a1 = sec("90-777", "A1", "HBH 1202", 45, enrolled=44)
    a2 = sec("90-777", "A2", "HBH 1204", 60, meetings=[Meeting("TR", 900, 980)])
    studs = [Student(f"x{i}", "MISM") for i in range(6)]
    ds = Dataset({a1.key: a1, a2.key: a2}, {s.andrew_id: s for s in studs}, {"MISM": Program("MISM", ["90-777"])}, {})
    sch = Schedule({(s.andrew_id, "90-777"): a1.key for s in studs})
    return ds, sch


def pooled_world():
    """Two cross-listed sections of 7 against maxes of 5 in a 20-seat room at the same time: each over its own max, the
    pool (14) past the sum of their maxes (10), but within the room's 20 seats: no room event."""
    a = sec("94-704", "A", "HBH 1002", 20, cap=5, enrolled=7)
    b = sec("94-804", "A", "HBH 1002", 20, cap=5, enrolled=7)
    return Dataset({a.key: a, b.key: b}, {}, {}, {}), Schedule()


def schedule_to_json(sch):
    assignments, unplaced = _sch_json(sch)
    return {"assignments": assignments, "unplaced": unplaced}


def by_key(rep):
    return rep.set_index(rep["course"] + " " + rep["section"])


def test_a_lone_section_in_a_lowered_room_is_over_room_first_with_its_own_overage_after_it():
    ds, sch = lowered_world()
    row = by_key(section_report(ds, sch)).loc["90-777 A1"]
    assert row["capacity_status"] == "over_room" and row["room_event"] == "HBH 1202 · 90-777 A1"
    # the course's other notes (uneven, balancing) follow it, never replace it
    assert row["capacity_note"].startswith("OVER ROOM: 50 / 45 in HBH 1202 (+5); also over the max 50 / 40 (+10).")
    rows = section_capacity_rows(ds, sch)
    assert [(r["Course"], r["Section"], r["Status"]) for r in rows][0] == ("90-777", "A1", "OVER ROOM")
    assert rows[0]["Why"].startswith("OVER ROOM: 50 / 45 in HBH 1202 (+5)")
    # red and bold in the workbook, like OVER MAX
    from openpyxl import load_workbook
    ws = load_workbook(io.BytesIO(section_capacity_workbook(ds, sch)))["Section capacity"]
    assert ws["L2"].value == "OVER ROOM" and ws["A2"].fill.fgColor.rgb.endswith("F8C9C9") and ws["A2"].font.bold


def test_pooled_sections_within_the_rooms_seats_but_past_the_sum_of_their_maxes_are_not_over_room():
    ds, sch = pooled_world()
    # beside them, a third class alone in a room lowered below its load: the room event that IS over room
    c = sec("90-777", "A1", "HBH 1202", 45, enrolled=50)
    ds.sections[c.key] = c
    rep = by_key(section_report(ds, sch))
    assert [rep.loc[k, "capacity_status"] for k in ("94-704 A", "94-804 A", "90-777 A1")] == ["over", "over", "over_room"]
    assert [rep.loc[k, "room_event"] for k in ("94-704 A", "94-804 A")] == ["", ""]
    assert {f"{r['Course']} {r['Section']}": r["Status"] for r in section_capacity_rows(ds, sch)} == {
        "90-777 A1": "OVER ROOM", "94-704 A": "OVER MAX", "94-804 A": "OVER MAX"}


def test_the_schedule_and_program_workbooks_say_over_room_too():
    ds, sch = lowered_world()
    sections = pd.read_excel(io.BytesIO(schedule_workbook(ds, sch)), sheet_name="Sections")
    a1 = sections[(sections["course"] == "90-777") & (sections["section"] == "A1")].iloc[0]
    assert a1["status"] == "OVER ROOM"
    book = pd.read_excel(io.BytesIO(program_workbook(ds, sch, "MISM")), sheet_name=None)
    loads = book["Section loads"]
    assert loads[(loads["course"] == "90-777") & (loads["section"] == "A1")].iloc[0]["status"] == "OVER ROOM"
    assert list(book["Over max"]["Section"]) == ["A1"], "advisors must not promise a seat there"


def test_the_preflight_room_seats_check_is_its_own_and_warns_with_each_room_and_how_far_over():
    """2026-11-19 (build plan 8.2): the office can approve a room past its seats, so the check warns and names the room
    and the amount. It used to block."""
    ds, sch = lowered_world()
    body = {"op": "export", "dataset": dataset_to_json(ds), **schedule_to_json(sch), "settings": {}, "run": RUN}
    out = dispatch(body)
    checks = {c["id"]: c for c in out["preflight"]["checks"]}
    assert (checks["over_room"]["title"], checks["over_room"]["status"]) == ("Room seats", "warn")
    assert checks["over_room"]["detail"] == (
        "1 room has more students than seats at the same moment: HBH 1202 · 90-777 A1 (50 / 45 seats, +5). "
        "Mark final asks you to accept each room.")
    assert (checks["over_capacity"]["status"], checks["over_capacity"]["detail"]) == (
        "warn", "1 section(s) past Maximum Enrollment: 90-777 A1 (50 / 40)")
    assert out["preflight"]["ok"] is True, "Mark final asks; the server checks the rooms by key"
    # a run that is FINAL was asked already: it is not told Mark final will ask (still a warning, still named)
    final = {c["id"]: c for c in dispatch({**body, "run": {**RUN, "status": "final"}})["preflight"]["checks"]}
    assert (final["over_room"]["status"], final["over_room"]["detail"]) == (
        "warn", "1 room has more students than seats at the same moment: HBH 1202 · 90-777 A1 (50 / 45 seats, +5).")
    # the room is still listed in the files as OVER ROOM (test above): the warning hides nothing
    # two rooms: the count first, then each room with its numbers
    two_ds, two_sch = lowered_world()
    a2 = two_ds.sections["90-777 A2"]
    two_ds.sections["90-777 A2"] = sec("90-777", "A2", "HBH 1204", 60, cap=a2.capacity, enrolled=61, meetings=list(a2.meetings))
    two = {c["id"]: c for c in dispatch({**body, "dataset": dataset_to_json(two_ds), **schedule_to_json(two_sch)})["preflight"]["checks"]}
    assert (two["over_room"]["status"], two["over_room"]["detail"]) == (
        "warn",
        "2 rooms have more students than seats at the same moment: HBH 1202 · 90-777 A1 (50 / 45 seats, +5), "
        "HBH 1204 · 90-777 A2 (61 / 60 seats, +1). Mark final asks you to accept each room.")
    # once five students are in A2 the room is within its seats: the check passes, the section max still warns
    moved = Schedule({k: ("90-777 A2" if i < 5 else v) for i, (k, v) in enumerate(sch.assignments.items())})
    fixed = {c["id"]: c for c in dispatch({**body, **schedule_to_json(moved)})["preflight"]["checks"]}
    assert fixed["over_room"]["status"] == "ok" and fixed["over_capacity"]["status"] == "warn"
    # a pool within its room's seats is never a room problem
    pds, psch = pooled_world()
    pooled = {c["id"]: c for c in dispatch({**body, "dataset": dataset_to_json(pds), **schedule_to_json(psch)})["preflight"]["checks"]}
    assert pooled["over_room"]["status"] == "ok"


def test_the_section_capacity_export_ranks_over_room_ahead_of_over_max():
    ds, sch = lowered_world()
    c = sec("95-703", "A", "HBH 2001", 100, cap=2, enrolled=5, meetings=[Meeting("MW", 540, 620)])
    ds.sections[c.key] = c
    statuses = [r["Status"] for r in section_capacity_rows(ds, sch)]
    assert statuses[:2] == ["OVER ROOM", "OVER MAX"]
    file = dispatch({"op": "export", "dataset": dataset_to_json(ds), **schedule_to_json(sch), "settings": {}, "run": RUN,
                     "file": "section_capacity.xlsx"})["file"]
    table = pd.read_excel(io.BytesIO(base64.b64decode(file["data"])), sheet_name="Section capacity")
    assert list(table["Status"][:2]) == ["OVER ROOM", "OVER MAX"]


def cover_text(xlsx: bytes) -> str:
    from openpyxl import load_workbook
    return " ".join(str(c.value) for row in load_workbook(io.BytesIO(xlsx))["Cover"].iter_rows() for c in row if c.value)


def test_the_program_workbooks_over_max_sheet_says_which_and_its_cover_counts_rooms_apart():
    """PR 4a.1 review (minor 10): the program workbook's 'Over max' sheet mixed OVER ROOM and OVER MAX rows under one
    count. Each row now says which in a Status column (OVER ROOM first), and the Cover counts the two apart."""
    ds, sch = lowered_world()
    c = sec("95-703", "A", "HBH 2001", 100, cap=2, enrolled=5, meetings=[Meeting("MW", 540, 620)])
    ds.sections[c.key] = c
    ds.programs["MISM"].core_courses.append("95-703")
    xlsx = program_workbook(ds, sch, "MISM")
    over = pd.read_excel(io.BytesIO(xlsx), sheet_name="Over max", engine="openpyxl")
    assert list(over.columns[:4]) == ["Course", "Section", "Title", "Status"]
    assert [(r["Course"], r["Section"], r["Status"]) for _, r in over.iterrows()] == [
        ("90-777", "A1", "OVER ROOM"), ("95-703", "A", "OVER MAX")]
    assert "1 section(s) over the max; 1 section(s) over their room's seats — see the 'Over max' sheet" in cover_text(xlsx)
    # a room alone says only the room
    room_only = cover_text(program_workbook(*lowered_world(), "MISM"))
    assert "1 section(s) over their room's seats — see the 'Over max' sheet" in room_only
    assert "over the max" not in room_only
