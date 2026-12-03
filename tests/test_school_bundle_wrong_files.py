"""Round 8 (W01-W06): a workbook in the wrong slot is one plain error naming the slot and its tabs, and no cell of
that workbook is echoed in any error, warning, note or group. Hidden tabs are skipped and named. Synthetic data only:
the sentinel strings below stand in for whatever a real cell might hold."""
from __future__ import annotations

import io

import pytest
from openpyxl import Workbook

from scheduler import xlsx
from scheduler.ingest import ImportReport
from scheduler.school_bundle import (
    SCHOOL_FILE_LABELS,
    group_warnings,
    load_school_bundle,
    parse_conflict_sheets,
    parse_curriculum_map,
    parse_master_students,
    parse_room_capacity,
)
from scheduler.school_synth import workbooks_as_bytes

SLOTS = ("conflict_sheets", "curriculum_map", "room_capacity", "master_sheet")
# Cell strings a wrong file could leak: a person-shaped name, a note, a room, a course title, a code.
SENTINELS = ("Zqx Sentinelname", "zqx sentinel note see below", "ZQX-ROOM 9901", "Zqx Sentinel Title", "ZQXCODE")


def _xlsx(sheets: dict[str, list[list]], hidden: dict[str, str] | None = None) -> io.BytesIO:
    """``hidden``: sheet name -> "hidden" / "veryHidden"."""
    wb = Workbook()
    first = True
    for name, rows in sheets.items():
        ws = wb.active if first else wb.create_sheet(name)
        if first:
            ws.title = name
            first = False
        for row in rows:
            ws.append(row)
        if hidden and name in hidden:
            ws.sheet_state = hidden[name]
    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    buf.name = "upload.xlsx"
    return buf


def _sentinel_workbook(kind: str) -> io.BytesIO:
    """A plausible copy of each school workbook with sentinel cells where a real file would carry data."""
    name, note, room, title, code = SENTINELS
    if kind == "master_sheet":
        return _xlsx({
            "courses": [
                ["Course", "Units (Course)", "Long Title", "New enrollment", "Actual Enrollment", "Maximum Enrollment",
                 "over/under", "room\nCapacity", "enrolled", "", "Day", "Begin Time", "End Time", "Building Id", "Room Number"],
                ["95703 A", 12, title, 0, 8, 50, 42, 63, 8, "", "MW", "11:00AM", "12:20PM", "HBH", 1002],
                ["95703 B", 12, title, 0, 8, 50, 42, 63, 8, "", "TR", "11:00AM", "12:20PM", room, ""],
            ],
            "Students": [
                ["Andrew ID", "Last", "First", "Degree Program Track Code", "95-703"],
                ["test001", name, name, code, "95703 A"],
                ["test002", name, name, "MISMBI", note],
            ],
            "90711 exemptions": [["Andrew ID", "Last", "First", "Degree Program Track Code", "exempt/placement"],
                                 ["test001", name, name, code, note]],
        })
    if kind == "conflict_sheets":
        header = ["", "Course No", "Section", "Course Title", "Units", "Day", "Begin Time", "End Time",
                  "Review Day", "Review Begin Time", "Review End Time"]
        return _xlsx({
            "MISM": [header,
                     [note, "95-703", "A", title, 12, "MW", "11:00AM", "12:20PM", "", "", ""],
                     ["", "", "", note, "", "", "", "", "", "", ""]],
            # column A holds OR labels and notes (echoed as reminders in the right slot), never a name
            "BIDA": [header, [note, "95-891", "A", title, 12, "TR", "02:00PM", "03:20PM", "F", "9:00AM", "10:20AM"]],
        })
    if kind == "curriculum_map":
        return _xlsx({"Sheet1": [
            [f"*This curriculum map applies to students starting at Heinz in F26. {note}"],
            [None, "Fall 1"],
            ["MISM", f"Python (95-896) {title}"],
            [None, f"Database (95-703) {name}"],
            ["BIDA", "Statistics (95-796)"],
        ]})
    if kind == "room_capacity":
        return _xlsx({"Sheet1": [
            ["OLD\nNumber", "Room Number", "Capacity"],
            ["NEW", room, 63],
            [name, "HBH 1004", 30],
        ]})
    raise AssertionError(kind)


def _everything_said(bundle) -> str:
    parts = list(bundle.report.errors) + list(bundle.report.warnings) + list(bundle.notes)
    for g in bundle.warning_groups:
        parts.append(g["message"])
        parts.extend(g["examples"])
    parts.extend(c.label for c in bundle.unresolved_choices)
    parts.extend(i["id"] for i in bundle.choice_items)
    if not bundle.programs.empty:
        parts.extend(str(p) for p in bundle.programs["program"])
    parts.extend(bundle.unknown_tracks)
    parts.extend(bundle.program_map)
    return "\n".join(parts)


def test_sentinel_workbooks_parse_in_their_own_slots():
    """The fixtures are real enough: in the right slot each one converts (names stay inside the students table)."""
    bundle = load_school_bundle(**{slot: _sentinel_workbook(slot) for slot in SLOTS})
    assert bundle.report.ok, bundle.report.errors
    assert len(bundle.students) == 2 and len(bundle.rooms) == 2 and not bundle.sections.empty
    assert "ZQXCODE" in bundle.unknown_tracks  # the code is data, shown for mapping
    said = "\n".join(bundle.report.errors + bundle.report.warnings + bundle.notes)
    assert "Zqx Sentinelname" not in said  # a name never leaves the students table
    assert bundle.tabs_found["master_sheet"] == ["courses", "Students", "90711 exemptions"]
    assert bundle.hidden_tabs == {}


@pytest.mark.parametrize("slot", SLOTS)
@pytest.mark.parametrize("wrong", SLOTS)
def test_wrong_workbook_in_a_slot_is_one_plain_error_without_cell_text(slot, wrong):
    if slot == wrong:
        pytest.skip("the right file")
    bundle = load_school_bundle(**{slot: _sentinel_workbook(wrong)})
    label = SCHOOL_FILE_LABELS[slot]
    slot_errors = [e for e in bundle.report.errors if e.startswith(label) and "right workbook for this slot" in e]
    assert len(slot_errors) == 1, bundle.report.errors
    assert "tabs:" in slot_errors[0]
    said = _everything_said(bundle)
    for sentinel in SENTINELS:
        assert sentinel not in said, (slot, wrong, sentinel)
    # nothing of the wrong file became data either
    assert bundle.sections.empty and bundle.programs.empty and bundle.students.empty and bundle.rooms.empty
    assert bundle.tabs_found[slot]  # the tabs are still reported so the browser can name the other slot


@pytest.mark.parametrize("wrong", SLOTS)
def test_the_four_synthetic_workbooks_are_refused_in_every_other_slot(wrong):
    books = workbooks_as_bytes(n_students=4)
    for slot in SLOTS:
        if slot == wrong:
            continue
        src = io.BytesIO(books[wrong])
        src.name = f"{wrong}.xlsx"
        bundle = load_school_bundle(**{slot: src})
        label = SCHOOL_FILE_LABELS[slot]
        assert any(e.startswith(label) and "right workbook for this slot" in e for e in bundle.report.errors), (
            slot, wrong, bundle.report.errors)
        assert not any("Test Student" in w or "Test 00" in w for w in bundle.report.warnings + bundle.report.errors)


def test_conflict_sheets_tab_counts_only_with_course_section_day_headers():
    header = ["", "Course No", "Section", "Course Title", "Units", "Day", "Begin Time", "End Time"]
    raw = _xlsx({
        "Notes": [["Zqx Sentinelname", "zqx sentinel note see below"], ["Zqx Sentinelname", "95-703", "A"]],
        "MISM": [header, ["", "95-703", "A", "DB", 12, "MW", "11:00AM", "12:20PM"]],
        "Blank": [],
    })
    report = ImportReport()
    sections, _groups, notes, _constraints, _cores = parse_conflict_sheets(raw, report)
    assert list(zip(sections["course"], sections["section"])) == [("95-703", "A")]
    assert report.ok
    assert report.warnings == ["Conflict Sheets: 2 tab(s) skipped (no Course No / Section / Day headers): Notes, Blank"]
    assert not any("Zqx" in n or "zqx" in n for n in notes + report.warnings)

    none = _xlsx({"Notes": [["Zqx Sentinelname", "x"]], "Rooms": [["Room Number", "Capacity"], ["HBH 1002", 63]]})
    report = ImportReport()
    sections, *_ = parse_conflict_sheets(none, report)
    assert sections.empty
    assert report.errors == [
        "Conflict Sheets: no tab has Course No / Section / Day headers (tabs: Notes, Rooms). "
        "Is this the right workbook for this slot?"
    ]
    assert report.warnings == []


def test_curriculum_without_program_cores_is_an_error_and_notes_are_not_banners():
    report = ImportReport()
    programs, _choices = parse_curriculum_map(_sentinel_workbook("conflict_sheets"), report)
    assert programs.empty
    assert report.errors == [
        "Curriculum map: no program cores parsed (tabs: MISM, BIDA). Is this the right workbook for this slot?"
    ]
    # A real banner shape still works, including a code the alias table does not know yet.
    report = ImportReport()
    programs, _choices = parse_curriculum_map(_xlsx({"Sheet1": [
        ["MSDS", "Python (95-896)"], ["Health Care Analytics (HCA)", "Database (95-703)"], ["see below", "Stats (95-796)"],
    ]}), report)
    assert report.ok
    assert set(programs["program"]) == {"MSDS", "Health Care Analytics (HCA)"}  # "see below" is not a program
    assert set(programs.loc[programs["program"] == "Health Care Analytics (HCA)", "course"]) == {"95-703", "95-796"}


def test_a_merged_block_with_a_heading_in_words_ends_the_previous_program():
    """A merged column-A block is a program boundary even when its label is written in words: its courses are not
    given to the program above it, and one warning names the row (never the heading's text)."""
    wb = Workbook()
    ws = wb.active
    ws.title = "Sheet1"
    for row in (["*This curriculum map applies to students starting at Heinz in F26."], [None, "Fall 1"],
                ["MISM", "Python (95-896)"], [None, "Database (95-703)"],
                ["Zqx Words Program", "Arts Finance (93-801)"], [None, "Arts Policy (93-802)"],
                [None, "Prof Seminar (0 units)"],
                ["BIDA", "Statistics (95-796)"], [None, "ODI (94-700)"]):
        ws.append(row)
    ws.merge_cells("A3:A4")
    ws.merge_cells("A5:A7")
    ws.merge_cells("A8:A9")
    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    report = ImportReport()
    programs, _choices = parse_curriculum_map(buf, report)
    assert report.ok
    by_program = {p: set(g["course"]) for p, g in programs.groupby("program")}
    assert by_program == {"MISM": {"95-896", "95-703"}, "BIDA": {"95-796", "94-700"}}
    assert report.warnings == [
        "Curriculum map row 5: the program heading was not recognised, so 2 course row(s) under it were not read. "
        "Start the heading with the program code (for example MAM) and convert again."
    ]
    group = next(g for g in group_warnings([], report.warnings) if g["type"] == "curriculum_heading")
    assert group["message"] == report.warnings[0] and group["level"] == "warn"


def test_room_capacity_needs_both_headers_and_never_reads_by_position():
    report = ImportReport()
    rooms = parse_room_capacity(_xlsx({"Sheet1": [["Zqx Sentinelname", "zqx note", 63], ["HBH 1002", "x", 63]]}), report)
    assert rooms.empty
    assert report.errors == [
        "Room capacity: no Room Number and Capacity headers found on the first tab (tabs: Sheet1). "
        "Is this the right workbook for this slot?"
    ]
    # A courses tab has Room Number and room Capacity columns too; it is still not a room list.
    report = ImportReport()
    rooms = parse_room_capacity(_sentinel_workbook("master_sheet"), report)
    assert rooms.empty and len(report.errors) == 1 and "right workbook" in report.errors[0]
    report = ImportReport()
    rooms = parse_room_capacity(_xlsx({"Sheet1": [["Room", "Seats"], ["HBH 1002", 63]]}), report)
    assert report.ok and list(rooms["room"]) == ["HBH 1002"]


_SUBJECT_LAYOUT = [  # the other courses-tab layout parse_master_course reads
    ["Subject", "Catalog Nbr", "Class Section", "Long Title", "Enrl Cap", "Mtg Pattern", "Facility", "Room Capacity"],
    ["95", "703", "A", "Zqx Sentinel Title", 50, "MW 11:00AM-12:20PM", "ZQX-ROOM 9901", 63],
    ["95", "703", "B", "Zqx Sentinel Title", 50, "TR 11:00AM-12:20PM", "HBH 1004", 30],
]
_COURSE_NO_LAYOUT = [
    ["Course No", "Section", "Course Title", "Units", "Maximum Enrollment", "Day", "Begin Time", "End Time",
     "Building Id", "Room Number"],
    ["95-703", "A", "Zqx Sentinel Title", 12, 50, "MW", "11:00AM", "12:20PM", "HBH", 1002],
    ["93-847", "A", "Zqx Sentinel Title", 0, 50, "F", "11:00AM", "12:20PM", "HBH", 1002],
]
_STUDENTS = [["Andrew ID", "Last", "First", "Degree Program Track Code", "95-703"],
             ["test001", "Zqx Sentinelname", "Zqx Sentinelname", "MISMBI", "95703 A"]]


@pytest.mark.parametrize("courses", [_SUBJECT_LAYOUT, _COURSE_NO_LAYOUT], ids=["subject", "course_no"])
@pytest.mark.parametrize("slot", ["room_capacity", "conflict_sheets"])
def test_master_sheets_in_either_courses_layout_are_refused_in_the_room_and_conflict_slots(slot, courses):
    bundle = load_school_bundle(**{slot: _xlsx({"courses": courses, "Students": _STUDENTS})})
    label = SCHOOL_FILE_LABELS[slot]
    assert bundle.report.errors == [
        f"{label}: this looks like the Master sheet, not {'a room list' if slot == 'room_capacity' else 'the Conflict Sheets'}"
        " (tabs: courses, Students). Is this the right workbook for this slot?"
    ]
    assert bundle.rooms.empty and bundle.sections.empty and bundle.programs.empty  # no program named "courses"
    said = _everything_said(bundle)
    assert "Zqx" not in said and "ZQX" not in said


def test_a_courses_list_alone_is_not_a_room_list_and_a_courses_tab_is_never_a_program():
    report = ImportReport()
    rooms = parse_room_capacity(_xlsx({"Sheet1": _SUBJECT_LAYOUT}), report)  # no Master tab name, refused by headers
    assert rooms.empty and len(report.errors) == 1 and report.errors[0].startswith("Room capacity: no Room Number")
    # a Conflict Sheets workbook with a stray courses tab: that tab is skipped, never a program called "courses"
    header = ["", "Course No", "Section", "Course Title", "Units", "Day", "Begin Time", "End Time"]
    report = ImportReport()
    sections, _groups, _notes, _constraints, cores = parse_conflict_sheets(_xlsx({
        "MISM": [header, ["", "95-703", "A", "DB", 12, "MW", "11:00AM", "12:20PM"]],
        "courses": _COURSE_NO_LAYOUT,
    }), report)
    assert report.ok and list(zip(sections["course"], sections["section"])) == [("95-703", "A")]
    assert cores == [] and "Conflict Sheets: 1 Master sheet tab(s) skipped: courses" in report.warnings
    report = ImportReport()
    sections, *_ = parse_conflict_sheets(_xlsx({"courses": _COURSE_NO_LAYOUT}), report)
    assert sections.empty and report.errors == [
        "Conflict Sheets: this looks like the Master sheet, not the Conflict Sheets (tabs: courses). "
        "Is this the right workbook for this slot?"
    ]


def test_students_tab_error_names_the_tabs_found():
    report = ImportReport()
    parse_master_students(_xlsx({"Sheet1": [["Zqx Sentinelname"]], "Rooms": [["Room Number"]]}), report)
    assert report.errors == [
        "Master sheet: no Students tab found (looked for a tab named Students or Student; tabs: Sheet1, Rooms). "
        "Is this the right workbook for this slot?"
    ]


def _hidden_master() -> io.BytesIO:
    return _xlsx({
        "courses": [
            ["Course", "Units (Course)", "Long Title", "New enrollment", "Actual Enrollment", "Maximum Enrollment",
             "over/under", "room\nCapacity", "enrolled", "", "Day", "Begin Time", "End Time", "Building Id", "Room Number"],
            ["95703 A", 12, "DB", 0, 8, 50, 42, 63, 8, "", "MW", "11:00AM", "12:20PM", "HBH", 1002],
        ],
        "Students (old)": [["Andrew ID", "Name", "Program", "95-703"], ["test009", "Zqx Sentinelname", "MISMBI", "95703 Z"]],
        "Students": [["Andrew ID", "Name", "Program", "95-703"], ["test001", "Test Student 001", "MISMBI", "95703 A"]],
        "Scratch": [["zqx sentinel note see below"]],
    }, hidden={"Students (old)": "hidden", "Scratch": "veryHidden"})


@pytest.mark.parametrize("reader", ["calamine", "openpyxl"])
def test_hidden_tabs_are_skipped_and_named(reader, monkeypatch):
    if reader == "openpyxl":
        monkeypatch.setattr(xlsx, "_calamine", lambda: None)
    elif xlsx._calamine() is None:
        pytest.skip("python-calamine is not installed")
    assert xlsx.hidden_sheets(_hidden_master()) == ["Students (old)", "Scratch"]
    assert list(xlsx.workbook_rows(_hidden_master())) == ["courses", "Students"]
    bundle = load_school_bundle(master_sheet=_hidden_master())
    assert bundle.report.ok, bundle.report.errors
    assert list(bundle.students["andrew_id"]) == ["test001"]  # the hidden copy of the Students tab is not read
    assert bundle.tabs_found["master_sheet"] == ["courses", "Students"]
    assert bundle.hidden_tabs["master_sheet"] == ["Students (old)", "Scratch"]
    assert "Master sheet: 2 hidden tab(s) skipped: Students (old), Scratch" in bundle.report.warnings
    said = _everything_said(bundle)
    assert "Zqx" not in said and "zqx" not in said and "95-703 Z" not in said
    assert bundle.response_extras()["hidden_tabs"] == {"master_sheet": ["Students (old)", "Scratch"]}
    assert bundle.response_extras()["tabs_found"] == {"master_sheet": ["courses", "Students"]}


def _hide_every_tab(src: io.BytesIO) -> io.BytesIO:
    """Excel and openpyxl will not save a workbook with no visible tab; another tool can. Mark every <sheet> hidden."""
    import re
    import zipfile

    zin = zipfile.ZipFile(src)
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as zout:
        for item in zin.infolist():
            data = zin.read(item.filename)
            if item.filename == "xl/workbook.xml":
                data = re.sub(r"<sheet\b", '<sheet state="hidden"', re.sub(r'\s+state="[^"]*"', "", data.decode())).encode()
            zout.writestr(item, data)
    out.seek(0)
    out.name = "upload.xlsx"
    return out


@pytest.mark.parametrize("reader", ["calamine", "openpyxl"])
@pytest.mark.parametrize("slot", SLOTS)
def test_a_workbook_with_every_tab_hidden_says_so_and_names_the_tabs(slot, reader, monkeypatch):
    if reader == "openpyxl":
        monkeypatch.setattr(xlsx, "_calamine", lambda: None)
    elif xlsx._calamine() is None:
        pytest.skip("python-calamine is not installed")
    raw = _sentinel_workbook(slot)
    tabs = list(xlsx.workbook_rows(raw))
    bundle = load_school_bundle(**{slot: _hide_every_tab(raw)})
    label = SCHOOL_FILE_LABELS[slot]
    assert bundle.report.errors == [
        f"{label}: every tab is hidden (tabs: {', '.join(tabs)}). Unhide a tab or choose another file."
    ]
    assert bundle.tabs_found[slot] == [] and bundle.hidden_tabs[slot] == tabs
    assert bundle.sections.empty and bundle.programs.empty and bundle.students.empty and bundle.rooms.empty
    said = _everything_said(bundle)
    assert not any(s in said for s in SENTINELS) and "tabs: none" not in said


def test_a_workbook_whose_students_tab_is_hidden_is_refused():
    """Excel cannot hide every tab, so the smallest case is a hidden Students tab next to an empty visible one."""
    raw = _xlsx({"Cover": [[]], "Students": [["Andrew ID", "Name", "Program"], ["test001", "Test Student 001", "MISMBI"]]},
                hidden={"Students": "hidden"})
    bundle = load_school_bundle(master_sheet=raw)
    assert not bundle.report.ok
    assert any("no Students tab" in e and "tabs: Cover)" in e for e in bundle.report.errors)
    assert "Master sheet: 1 hidden tab(s) skipped: Students" in bundle.report.warnings
    assert bundle.tabs_found["master_sheet"] == ["Cover"] and bundle.hidden_tabs["master_sheet"] == ["Students"]


def test_a_file_that_is_not_a_workbook_is_one_plain_error():
    src = io.BytesIO(b"course,section\n95-703,A\n")
    src.name = "sections.csv"
    bundle = load_school_bundle(conflict_sheets=src)
    assert bundle.report.errors == [
        "Conflict Sheets: this file is not an Excel workbook (.xlsx). Save it as .xlsx and choose it again."
    ]
    assert bundle.sections.empty and "conflict_sheets" not in bundle.tabs_found
