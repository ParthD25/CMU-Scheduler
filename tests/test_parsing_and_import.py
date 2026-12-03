import io

import pytest

from scheduler.ingest import (
    PROGRAM_ALIASES,
    SECTION_ALIASES,
    STUDENT_ALIASES,
    ImportReport,
    load_exemptions,
    load_folder,
    load_programs,
    load_sections,
    load_students,
    normalize_course,
    read_table,
    suggest_mapping,
)
from scheduler.models import Meeting
from scheduler.timeparse import fmt_time, parse_days, parse_mini, parse_time


@pytest.mark.parametrize("raw,expected", [("MW", "MW"), ("TR", "TR"), ("M W", "MW"), ("TuTh", "TR"),
                                          ("Mon/Wed", "MW"), ("T,Th", "TR"), ("MWF", "MWF"), ("f", "F")])
def test_parse_days(raw, expected):
    assert parse_days(raw) == expected


@pytest.mark.parametrize("raw,expected", [("8:00AM", 480), ("08:00", 480), ("1:30 PM", 810), ("1330", 810),
                                          ("12:00PM", 720), ("12:30am", 30), ("6:30 p.m.", 1110), (13.5, 810)])
def test_parse_time(raw, expected):
    assert parse_time(raw) == expected


def test_parse_time_rejects_garbage():
    with pytest.raises(ValueError):
        parse_time("noonish")
    with pytest.raises(ValueError):
        parse_time("13:00PM")


@pytest.mark.parametrize("raw,expected", [("A3", "1"), ("A4", "2"), ("1", "1"), ("2", "2"), ("", "F"),
                                          ("Full", "F"), ("mini 1", "1"), ("AA", "F"),
                                          # 2026-11-05: one table with the section-letter rule (tests/test_mini_rule.py)
                                          ("A1", "1"), ("A2", "2"), ("B1", "1"), ("H2", "2"), ("M2", "2")])
def test_parse_mini(raw, expected):
    assert parse_mini(raw) == expected


def test_parse_mini_raises_on_a_value_it_cannot_read():
    with pytest.raises(ValueError):
        parse_mini("Session 3")


def test_fmt_time():
    assert fmt_time(480) == "8:00AM"
    assert fmt_time(1110) == "6:30PM"


def test_normalize_course():
    assert normalize_course("95703") == "95-703"
    assert normalize_course("95 703") == "95-703"
    assert normalize_course("95-703") == "95-703"


def test_sections_aliases_bad_rows_and_multi_meeting():
    csv = io.StringIO(
        "Course Number,Sec,Course Title,Units,Meeting Days,Begin Time,End Time,Session,Room Capacity,Enrollment\n"
        "95703,A,Database Management,12,TR,9:30AM,10:50AM,,70,5\n"
        "95703,A,Database Management,12,F,9:00AM,9:50AM,,70,5\n"
        "95-891,B,Intro to AI,12,XYZ,2:00PM,3:20PM,,50,0\n"
        "94-700,A1,ODI,6,MW,8:00AM,9:20AM,A3,40,12\n"
    )
    rep = ImportReport()
    secs = load_sections(csv, rep)
    assert set(secs) == {"95-703 A", "94-700 A1"}
    assert len(secs["95-703 A"].meetings) == 2  # recitation merged into the section
    assert secs["94-700 A1"].mini == "1" and secs["94-700 A1"].enrolled == 12
    assert len(rep.errors) == 1 and "row 4" in rep.errors[0]


def test_sections_time_range_column():
    csv = io.StringIO("course,section,days,time\n95-891,A,MW,9:30AM - 10:50AM\n")
    secs = load_sections(csv)
    assert secs["95-891 A"].meetings == [Meeting("MW", 570, 650)]


@pytest.mark.parametrize("max_header,room_header", [
    ("Max Enrollment", "Room Capacity"), ("Enrl Cap", "Room Capacity"), ("Maximum Enrollment", "room Capacity"),
    ("Enrl Cap", "Seats"), ("Capacity", "Room Capacity"),
])
def test_sections_max_is_the_limit_when_a_room_column_is_there_too(max_header, room_header):
    """The owner's rule (round 9): the limit is the smaller of the Maximum Enrollment and the room's seats. The room
    column is read as room_capacity, whichever order the two columns come in."""
    for header, row in ((f"{max_header},{room_header}", "40,63"), (f"{room_header},{max_header}", "63,40")):
        csv = io.StringIO(f"course,section,days,start,end,{header}\n95-703,A,MW,9:30AM,10:50AM,{row}\n"
                          f"95-703,B,TR,9:30AM,10:50AM,{row.replace('40', '')}\n")
        rep = ImportReport()
        secs = load_sections(csv, rep)
        assert (secs["95-703 A"].capacity, secs["95-703 A"].room_capacity) == (40, 63), header
        assert (secs["95-703 B"].capacity, secs["95-703 B"].room_capacity) == (63, 63), header  # max blank: the room
        assert rep.ok and not rep.warnings
    mapping = suggest_mapping(["maximum_enrollment", "room_capacity"], SECTION_ALIASES)
    assert mapping["capacity"] == {"column": "maximum_enrollment", "match": "auto"}
    assert mapping["room_capacity"] == {"column": "room_capacity", "match": "auto"}


def test_sections_typed_zero_max_is_flagged_and_the_room_stays_the_limit():
    csv = io.StringIO("course,section,days,start,end,Max Enrollment,Room Capacity\n"
                      "95-703,A,MW,9:30AM,10:50AM,0,63\n95-703,B,TR,9:30AM,10:50AM,,63\n")
    rep = ImportReport()
    secs = load_sections(csv, rep)
    assert (secs["95-703 A"].capacity, secs["95-703 A"].room_capacity) == (63, 63)  # 0 would be "no max": the room
    assert (secs["95-703 B"].capacity, secs["95-703 B"].room_capacity) == (63, 63)  # a blank max: the room
    assert rep.warnings == ["sections: 1 section(s) have a max of 0 (e.g. 95-703 A). A limit of 0 would mean no max, "
                            "so the room's seats are used where known. If a section is closed, take it off the sheet."]


def test_sections_xlsx_with_maximum_enrollment_and_room_capacity_keeps_the_max(tmp_path):
    from openpyxl import Workbook

    wb = Workbook()
    ws = wb.active
    ws.append(["Course", "Section", "Day", "Begin Time", "End Time", "Maximum Enrollment", "room\nCapacity"])
    ws.append(["95703", "A", "MW", "9:30AM", "10:50AM", 40, 63])
    ws.append(["95703", "B", "TR", "9:30AM", "10:50AM", None, 63])
    path = tmp_path / "sections.xlsx"
    wb.save(path)
    secs = load_sections(path)
    assert (secs["95-703 A"].capacity, secs["95-703 A"].room_capacity) == (40, 63)
    assert (secs["95-703 B"].capacity, secs["95-703 B"].room_capacity) == (63, 63)
    # a sheet with only a room column still uses the room as the limit
    only_room = load_sections(io.StringIO("course,section,days,start,end,Room Capacity\n95-703,A,MW,9:30AM,10:50AM,63\n"))
    assert (only_room["95-703 A"].capacity, only_room["95-703 A"].room_capacity) == (63, 63)


def test_missing_columns_reported():
    rep = ImportReport()
    assert load_sections(io.StringIO("course,days\n95-703,MW\n"), rep) == {}
    assert "missing column" in rep.errors[0]


def test_students_validation():
    csv = io.StringIO(
        "Andrew ID,Program,Gender\n"
        "AbC12,bida,Female\n"
        "abc12@andrew.cmu.edu,BIDA,F\n"
        "9bad,MISM,M\n"
        "zz,MISM,\n"
    )
    rep = ImportReport()
    students = load_students(csv, rep)
    assert set(students) == {"abc12", "zz"}
    assert students["abc12"].program == "BIDA"
    assert not hasattr(students["abc12"], "gender") or students["abc12"].__dict__.get("gender") in (None, "")
    assert any("duplicate" in w for w in rep.warnings)
    assert any("invalid Andrew ID" in e for e in rep.errors)


def test_exemptions_and_programs():
    ex = load_exemptions(io.StringIO("andrew_id,program,course exempted\nabc12,BIDA,95796\n"))
    assert ex == {"abc12": {"95-796"}}
    progs = load_programs(
        io.StringIO("program,course\nBIDA,95-891\nBIDA,95-703\n"),
        io.StringIO("program,core_unit_target,elective_units,advisor_emails\nBIDA,48,6,a@x.edu\n"),
    )
    assert progs["BIDA"].core_courses == ["95-891", "95-703"]
    assert progs["BIDA"].core_unit_target == 48 and progs["BIDA"].advisor_emails == "a@x.edu"


def test_sample_folder_loads_cleanly(sample_dir):
    ds, rep = load_folder(sample_dir)
    assert rep.ok and not rep.warnings
    assert {"BIDA", "MISM"} <= set(ds.programs)
    assert len(ds.sections_for("95-891")) == 3
    assert ds.exemptions


def test_xlsx_import(tmp_path, sample_dir):
    import pandas as pd

    pd.read_csv(sample_dir / "sections.csv").to_excel(tmp_path / "sections.xlsx", index=False)
    assert len(load_sections(tmp_path / "sections.xlsx")) == len(pd.read_csv(sample_dir / "sections.csv"))


def test_tableau_headers_are_mapped():
    """S3 / Tableau export: Subject + Catalog Nbr -> course, Mtg Pattern -> days + time, extra columns ignored."""
    csv = io.StringIO(
        "Subject,Catalog Nbr,Section,Class Descr,Mtg Pattern,Session,Enrl Cap,Tot Enrl,Facility ID,Instructor\n"
        "95,703,A,Database Management,TR 9:30AM-10:50AM,AA,75,3,HBH 1002,Staff\n"
        "94,700,A3,ODI,MW 8:00AM - 9:20AM,A3,40,12,HBH 1206,Staff\n"
    )
    rep = ImportReport()
    secs = load_sections(csv, rep)
    assert rep.ok, rep.errors
    assert secs["95-703 A"].meetings == [Meeting("TR", 570, 650)] and secs["95-703 A"].mini == "F"
    assert secs["95-703 A"].capacity == 75 and secs["95-703 A"].enrolled == 3 and secs["94-700 A3"].mini == "1"
    csv.seek(0)
    df = read_table(csv)
    m = suggest_mapping(df.columns, SECTION_ALIASES, derived=("course", "days", "time"))
    assert m["course"] == {"column": "course", "match": "derived"} and m["time"]["match"] == "derived"
    assert m["title"]["column"] == "class_descr" and m["start"]["match"] == "missing"
    assert "facility_id" not in {v["column"] for v in m.values()}


def test_duplicate_headers_do_not_collide():
    assert list(read_table(io.StringIO("Course,course,Days\n95-703,x,MW\n")).columns) == ["course", "course_2", "days"]


def test_suggest_mapping_fuzzy_and_explicit():
    m = suggest_mapping(["andrew_id", "progam"], STUDENT_ALIASES)
    assert m["program"] == {"column": "progam", "match": "confirm"}
    assert "gender" not in m
    students = load_students(io.StringIO("ID Number,Track\nabc12,bida\n"), mapping={"andrew_id": "id_number",
                                                                                     "program": "track"})
    assert students["abc12"].program == "BIDA"
    named = load_students(io.StringIO("andrew_id,name,program\nabc12,Ada Lovelace,BIDA\n"))
    assert named["abc12"].name == "Ada Lovelace"
    split = load_students(io.StringIO("andrew_id,first,last,program\nabc13,Ada,Lovelace,BIDA\n"))
    assert split["abc13"].name == "Ada Lovelace"


def test_weekend_meetings_are_preserved_and_conflicts_detected():
    from scheduler.models import Meeting, Section
    from scheduler.webapi import dataset_from_json, dataset_to_json
    from scheduler.models import Dataset
    assert parse_days('Saturday') == 'S'
    assert parse_days('Sunday') == 'U'
    assert parse_days('FSU') == 'FSU'
    a = Section('91-801', 'A', meetings=[Meeting(parse_days('R'), 1110, 1280), Meeting(parse_days('S'), 840, 920)])
    b = Section('91-802', 'A', meetings=[Meeting('S', 900, 960)])
    assert a.conflicts_with(b)
    ds = Dataset({a.key: a, b.key: b}, {}, {}, {})
    restored = dataset_from_json(dataset_to_json(ds))
    assert restored.sections[a.key].meetings[1].days == 'S'
    assert restored.sections[a.key].conflicts_with(restored.sections[b.key])


def test_xlsx_cells_read_like_openpyxl_did(tmp_path):
    """The python-calamine path gives the same cells as openpyxl: None for empty, int for whole numbers, datetime for
    dates, time for times; padding columns and trailing empty rows are dropped; a sheet past the column cap is refused."""
    import datetime

    import openpyxl

    from scheduler.ingest import MAX_XLSX_COLUMNS, _calamine_cell, read_table

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.append(["Course", "Units", None, "Start", "When", "Note"])
    ws.append(["95-703", 12, None, datetime.time(9, 30), datetime.datetime(2026, 1, 2), "a"])
    ws.append([None, None, None, None, None, None])
    ws.append(["95-891", 6.5, None, "9:30 AM", datetime.date(2026, 1, 3), None])
    ws.append([None, None, None, None, None, None])
    path = tmp_path / "cells.xlsx"
    wb.save(path)

    df = read_table(path)
    assert list(df.columns) == ["course", "units", "start", "when", "note"]
    assert df.index.tolist() == [0, 2], "empty rows are dropped and the index keeps the spreadsheet row (index + 2)"
    assert df["units"].tolist()[0] == 12 and isinstance(df["units"].tolist()[0], int)
    assert df["units"].tolist()[1] == 6.5
    assert df["start"].tolist()[0] == datetime.time(9, 30)
    assert df["when"].tolist()[0] == datetime.datetime(2026, 1, 2)
    assert df["when"].tolist()[1] == datetime.datetime(2026, 1, 3), "a date-only cell comes back as a datetime, as before"
    assert df["note"].isna().tolist() == [False, True]

    assert _calamine_cell("") is None
    assert _calamine_cell(12.0) == 12 and isinstance(_calamine_cell(12.0), int)
    assert _calamine_cell(6.5) == 6.5
    assert _calamine_cell(datetime.date(2026, 1, 3)) == datetime.datetime(2026, 1, 3)
    assert _calamine_cell("x") == "x"

    wide = openpyxl.Workbook()
    wide.active.append([f"c{i}" for i in range(MAX_XLSX_COLUMNS + 5)])
    wide.active.append(list(range(MAX_XLSX_COLUMNS + 5)))
    wide.save(tmp_path / "wide.xlsx")
    with pytest.raises(ValueError, match="200 columns"):
        read_table(tmp_path / "wide.xlsx")


def test_validate_names_placements_the_curriculum_map_makes_moot():
    """F04: a placement into a group whose courses the program lists fewer than two of is ignored by the engine
    (Dataset.groups_for); validate_dataset says so once per program and course instead of staying silent."""
    from scheduler.ingest import validate_dataset
    from scheduler.models import Dataset, PlacementGroup, Program, Section, Student

    sections = {"95-703 A": Section("95-703", "A", "DB", 12, "F", [Meeting("M", 600, 680)], 30, 0),
                "90-711 A": Section("90-711", "A", "Stats", 12, "F", [Meeting("T", 600, 680)], 30, 0),
                "90-707 A": Section("90-707", "A", "Stats", 12, "F", [Meeting("W", 600, 680)], 30, 0)}
    students = {"test001": Student("test001", "MISM"), "test002": Student("test002", "MISM"),
                "test003": Student("test003", "MSPPM")}
    programs = {"MISM": Program("MISM", ["95-703", "90-711"]),  # lists one member only: the group does not apply
                "MSPPM": Program("MSPPM", ["90-707", "90-711"])}
    groups = [PlacementGroup("ppm_stats", ("90-707", "90-711", "90-777"), ("MSPPM", "MISM"))]
    ds = Dataset(sections, students, programs, {},
                 placements={"test001": {"ppm_stats": "90-711"}, "test002": {"ppm_stats": "90-707"},
                             "test003": {"ppm_stats": "90-707"}},
                 placement_groups=groups)
    report = validate_dataset(ds)
    moot = [w for w in report.warnings if "does not apply" in w or "Upload asks" in w]
    # 2026-11-20 (re-pinned once; the build plan 3.5 and 13.7): a placement into another member than the one the map
    # lists is a question on Upload now; a placement into the listed course itself keeps the old sentence
    assert moot == [
        "1 MISM placement(s) into 90-707: the curriculum map lists only 90-711 of 90-707, 90-711, 90-777 for MISM. "
        "Upload asks which course they take.",
        "1 MISM placement(s) into 90-711 ignored: the curriculum map lists only 90-711 of 90-707, 90-711, 90-777 "
        "for MISM, so the group does not apply.",
    ]
    assert ds.required_courses("test003") == ["90-707"]  # MSPPM lists two: the placement applies, no warning


def test_placement_impact_lists_every_moot_master_placement_without_changing_it():
    """#119 (QA F04's 7-student case, synthetic): MS-DA lists only 90-777 of the ppm_stats group, and the Master places
    7 MS-DA students in 90-711. placement_impact names each one with what each policy would require; the office has not
    chosen, so nothing changes: today the curriculum map wins and the placements stay as written."""
    import copy

    from scheduler.ingest import placement_impact, validate_dataset
    from scheduler.models import Dataset, PlacementGroup, Program, Section, Student

    sections = {f"{c} A": Section(c, "A", "Stats", 12, "F", [Meeting(d, 600, 680)], 60, 0)
                for c, d in (("90-707", "M"), ("90-711", "T"), ("90-777", "W"), ("95-703", "R"))}
    ids = [f"syn{i:03d}" for i in range(1, 10)]
    students = {a: Student(a, "MS-DA") for a in ids}
    programs = {"MS-DA": Program("MS-DA", ["95-703", "90-777"]), "MSPPM": Program("MSPPM", ["90-707", "90-711"])}
    groups = [PlacementGroup("ppm_stats", ("90-707", "90-711", "90-777"), ("MSPPM",))]
    placements = {a: {"ppm_stats": "90-711"} for a in ids[:7]}
    placements[ids[7]] = {"ppm_stats": "90-777"}  # the listed course: same under either policy
    placements[ids[8]] = {"ppm_stats": "EXEMPT"}  # not a course: not a #119 row
    ds = Dataset(sections, students, programs, {ids[6]: {"90-777"}}, placements=placements, placement_groups=groups)
    before = copy.deepcopy(ds.placements)

    rows = placement_impact(ds)
    assert len(rows) == 8 and ds.placements == before
    assert rows[0] == {"andrew_id": "syn001", "program": "MS-DA", "group": "ppm_stats",
                       "options": ["90-707", "90-711", "90-777"], "placed": "90-711", "listed": ["90-777"],
                       "curriculum_wins": ["90-777"], "master_wins": ["90-711"], "differs": True}
    # syn007 is exempt from 90-777: the curriculum requires nothing from the group, and neither would the Master
    # (an exemption on any member waives the group, as required_courses treats a group that applies)
    assert rows[6]["curriculum_wins"] == [] and rows[6]["master_wins"] == [] and rows[6]["differs"] is False
    assert rows[7]["placed"] == "90-777" and rows[7]["differs"] is False
    assert sum(r["differs"] for r in rows) == 6
    # today's behaviour is unchanged: the curriculum map wins
    assert ds.required_courses("syn001") == ["95-703", "90-777"]
    report = validate_dataset(ds)
    # 2026-11-20 (re-pinned once; the build plan 3.5 and 13.7): the 6 that differ are a question on Upload; syn007,
    # exempt from the listed course, keeps the old sentence
    assert "6 MS-DA placement(s) into 90-711: the curriculum map lists only 90-777 of 90-707, 90-711, 90-777 for " \
           "MS-DA. Upload asks which course they take." in report.warnings
    assert "1 MS-DA placement(s) into 90-711 ignored: the curriculum map lists only 90-777 of 90-707, 90-711, 90-777 " \
           "for MS-DA, so the group does not apply." in report.warnings
    assert ds.placements == before


def test_programs_csv_sheet_column():
    """#111: `sheet` is read under its own name only (first row wins per program), "" when the column is absent, and a
    look-alike header (`sheets`) is never guessed into a tab name. Fails before: Program had no `sheet`."""
    progs = load_programs(io.StringIO("program,course,sheet\nHCA,95-703,HCAIT\nHCA,95-877,HCA 2nd tab\nMPM,90-710,\n"))
    assert progs["HCA"].sheet == "HCAIT" and progs["MPM"].sheet == ""
    assert load_programs(io.StringIO("program,course\nHCA,95-703\n"))["HCA"].sheet == ""
    assert load_programs(io.StringIO("program,course,sheets\nHCA,95-703,HCAIT\n"))["HCA"].sheet == ""
    assert suggest_mapping(["program", "course", "sheets"], PROGRAM_ALIASES)["sheet"]["match"] == "missing"
