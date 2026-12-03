"""One mini rule for every import path (2026-11-05, the owner's decisions 2 and 3).

The half of the semester comes from the SECTION LETTER: a trailing digit right after a letter, odd for the first half
(A1, A3, B3), even for the second (A2, A4, H2, AA2); no digit is the full semester ("F", never Friday). A Session /
Mini column is the fallback for a letter with no digit only, never over it. The school workbooks (a Drive import or an
Excel upload: parse_master_course, parse_conflict_sheets) and a sections CSV (ingest.load_sections) read the same
offerings into the same halves and units (nothing in the browser infers a mini, so there is no TypeScript twin).
Synthetic data only.
"""
from __future__ import annotations

import io

import pytest
from openpyxl import Workbook

from scheduler.ingest import ImportReport, load_sections
from scheduler.school_bundle import _mini_from_section, parse_conflict_sheets, parse_master_course
from scheduler.timeparse import mini_of, parse_mini, section_mini, session_mini

# every letter form the owner named, with the half the rule gives and the default units of that half
LETTERS = [("A", "F", 12), ("A1", "1", 6), ("A2", "2", 6), ("A3", "1", 6), ("A4", "2", 6), ("B2", "2", 6),
           ("H3", "1", 6), ("I2", "2", 6), ("AA2", "2", 6), ("Z", "F", 12)]
TIMES = [("MW", "9:30AM", "10:50AM"), ("TR", "11:00AM", "12:20PM"), ("MW", "2:00PM", "3:20PM"), ("TR", "3:30PM", "4:50PM"),
         ("MW", "5:00PM", "6:20PM"), ("TR", "9:30AM", "10:50AM"), ("MW", "11:00AM", "12:20PM"), ("TR", "2:00PM", "3:20PM"),
         ("MW", "3:30PM", "4:50PM"), ("TR", "5:00PM", "6:20PM")]


def _xlsx(sheets: dict[str, list[list]]) -> io.BytesIO:
    wb = Workbook()
    first = True
    for name, rows in sheets.items():
        ws = wb.active if first else wb.create_sheet(name)
        if first:
            ws.title = name
            first = False
        for row in rows:
            ws.append(row)
    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return buf


@pytest.mark.parametrize("letter,half,units", LETTERS)
def test_the_letter_rule_on_every_form(letter, half, units):
    assert mini_of(letter) == half
    assert _mini_from_section(letter) == half  # the school bundle's name for the same function
    assert mini_of(letter.lower()) == half and mini_of(f" {letter} ") == half


@pytest.mark.parametrize("section,expected", [("A5", "1"), ("A6", "2"), ("A7", "1"), ("A8", "2"), ("A9", "1"),
                                              ("A12", "F"), ("A3b", "F"), ("1", "F"), ("", "F"), (None, "F"), ("F", "F")])
def test_other_digits_follow_the_parity_and_a_digit_not_after_a_letter_is_no_mini(section, expected):
    """Extended consistently: an odd trailing digit is the first half, an even one the second. Two trailing digits
    (A12), a letter after the digit (A3b) and a bare number are not a mini letter: the full semester."""
    assert mini_of(section) == expected


@pytest.mark.parametrize("cell,expected", [
    ("Mini 1", "1"), ("mini 2", "2"), ("M1", "1"), ("M2", "2"), ("1", "1"), ("2", "2"), (1, "1"), (2.0, "2"), ("1.0", "1"),
    ("Mini-2", "2"), ("Fall Mini 1", "1"), ("Half 2", "2"), ("first half", "1"), ("2nd half", "2"),
    ("A3", "1"), ("A4", "2"), ("B3", "1"), ("C4", "2"), ("A1", "1"), ("A2", "2"),
    ("A", "F"), ("AA", "F"), ("F", "F"), ("Full", "F"), ("Full Semester", "F"), ("Full Semester (15 weeks)", "F"), ("nan", "F"),
    ("", None), (None, None), ("3", None), ("Session 3", None), ("Mini 3", None), ("1/13/2026-3/6/2026", None), ("TBA", None),
    ("Mini 1 (7 weeks)", None),
    # PR #131 review: an S3 session code is not a half, and only MINI / HALF (or a bare M) is the mini word
    ("S1", None), ("S3", None), ("Term 1", None), ("Room 2", None), ("SM1", None), ("Fall Half 2", "2"),
])
def test_a_session_cell_is_read_only_when_unambiguous(cell, expected):
    assert session_mini(cell) == expected


def test_the_letter_wins_over_the_session_cell_and_the_cell_is_the_fallback():
    assert mini_of("A1", "Mini 2") == "1" and mini_of("A4", "Full") == "2" and mini_of("A3", "A4") == "1"
    assert mini_of("A", "Mini 2") == "2" and mini_of("B", "A4") == "2" and mini_of("C", "1.0") == "1"
    assert mini_of("Z", "junk") == "F" and mini_of("A", "") == "F" and mini_of("A", None) == "F"


@pytest.mark.parametrize("raw,expected", [("A1", "1"), ("B1", "1"), ("A2", "2"), ("Mini 2", "2"), ("", "F"), ("Full", "F")])
def test_parse_mini_the_column_preview_uses_the_same_table(raw, expected):
    assert parse_mini(raw) == expected


def test_parse_mini_still_raises_on_a_value_it_cannot_read_so_the_preview_shows_a_question_mark():
    with pytest.raises(ValueError):
        parse_mini("Session 3")


def _master(session_column: list | None = None) -> io.BytesIO:
    header = ["Course", "Units (Course)", "Long Title", "Actual Enrollment", "Maximum Enrollment", "Day", "Begin Time",
              "End Time", "Building Id", "Room Number"]
    rows = [header + (["Session"] if session_column is not None else [])]
    for i, ((letter, _half, _units), (days, start, end)) in enumerate(zip(LETTERS, TIMES)):
        row = [f"95700 {letter}", None, "Synthetic Course", 0, 40, days, start, end, "HBH", 1000 + i]
        if session_column is not None:
            row.append(session_column[i])
        rows.append(row)
    return _xlsx({"courses": rows, "Students": [["Andrew ID", "Name", "Degree Program Track Code"]]})


def _conflict_sheets() -> io.BytesIO:
    rows = [["", "Course No", "Section", "Course Title", "Units", "Day", "Begin Time", "End Time"]]
    for (letter, _half, _units), (days, start, end) in zip(LETTERS, TIMES):
        rows.append(["", "95-700", letter, "Synthetic Course", None, days, start, end])
    return _xlsx({"MISM": rows})


def _csv(mini_column: list | None = None) -> io.StringIO:
    lines = ["course,section,title,days,start,end" + (",mini" if mini_column is not None else "")]
    for i, ((letter, _half, _units), (days, start, end)) in enumerate(zip(LETTERS, TIMES)):
        lines.append(f"95-700,{letter},Synthetic Course,{days},{start},{end}" + (f",{mini_column[i]}" if mini_column is not None else ""))
    return io.StringIO("\n".join(lines) + "\n")


def _halves_and_units_workbook(source) -> dict[str, tuple[str, int]]:
    report = ImportReport()
    df = parse_master_course(source, report)
    assert report.ok, report.errors
    return {s: (m, int(u)) for s, m, u in zip(df["section"], df["mini"], df["units"])}


def _halves_and_units_csv(source) -> dict[str, tuple[str, int]]:
    report = ImportReport()
    secs = load_sections(source, report)
    assert report.ok, report.errors
    return {s.section: (s.mini, s.units) for s in secs.values()}


EXPECTED = {letter: (half, units) for letter, half, units in LETTERS}


def test_workbook_path_and_csv_path_give_the_same_halves_and_units_for_every_letter_form():
    """The owner's decision 3: a Drive import or an Excel upload of the school workbooks (parse_master_course, which
    the Drive import feeds after converting the Google Sheet) and a sections CSV of the same offerings, with no mini
    column, read every letter form into the same half and the same default units. Before this the CSV path read the
    mini from its column alone (every A1 / A2 a full-semester section, A3 / A4 a ValueError on the row)."""
    assert _halves_and_units_workbook(_master()) == EXPECTED
    assert _halves_and_units_csv(_csv()) == EXPECTED


def test_the_conflict_sheets_reader_agrees_on_every_letter_form():
    report = ImportReport()
    df, *_ = parse_conflict_sheets(_conflict_sheets(), report)
    assert report.ok, report.errors
    assert {s: (m, int(u)) for s, m, u in zip(df["section"], df["mini"], df["units"])} == EXPECTED


def test_a_session_column_is_the_fallback_on_both_paths_and_never_overrides_a_letter_digit():
    """The same Session / Mini column on the Master variant and on the CSV: for the bare letters A and Z it decides
    (Mini 2 and Full); for every lettered mini it is ignored, even when it says the other half."""
    column = ["Mini 2", "Mini 2", "Mini 1", "A4", "Full", "1", "2", "Mini 1", "1.0", "Full Semester"]
    expected = dict(EXPECTED, A=("2", 6))
    report = ImportReport()
    df = parse_master_course(_master(column), report)
    assert {s: (m, int(u)) for s, m, u in zip(df["section"], df["mini"], df["units"])} == expected
    letter_wins = [w for w in report.warnings if "the letter wins" in w]
    assert len(letter_wins) == 8, report.warnings  # every lettered mini (A1 A2 A3 A4 B2 H3 I2 AA2) was told the other half
    assert "master courses row 3: 95-700 A1: the section letter says mini 1; its Session / Mini cell 'Mini 2' says mini 2; the letter wins" in report.warnings
    report = ImportReport()
    secs = load_sections(_csv(column), report)
    assert {s.section: (s.mini, s.units) for s in secs.values()} == expected
    assert len([w for w in report.warnings if "the letter wins" in w]) == 8, report.warnings
    assert "sections row 3: 95-700 A1: the section letter says mini 1; its Session / Mini cell 'Mini 2' says mini 2; the letter wins" in report.warnings


def test_a_session_value_nobody_understands_leaves_the_full_semester_and_names_the_row_on_both_paths():
    column = ["Session 3", "", "", "", "", "", "", "", "", "1/13/2026-3/6/2026"]
    report = ImportReport()
    df = parse_master_course(_master(column), report)
    assert {s: (m, int(u)) for s, m, u in zip(df["section"], df["mini"], df["units"])} == EXPECTED
    assert [w for w in report.warnings if "not recognised" in w] == [
        "master courses row 2: 95-700 A: Session / Mini 'Session 3' not recognised; read as the full semester",
        "master courses row 11: 95-700 Z: Session / Mini '1/13/2026-3/6/2026' not recognised; read as the full semester",
    ]
    report = ImportReport()
    secs = load_sections(_csv(column), report)
    assert report.ok, report.errors  # no longer a ValueError on the row: the offering is kept, in the full semester
    assert {s.section: (s.mini, s.units) for s in secs.values()} == EXPECTED
    assert [w for w in report.warnings if "not recognised" in w] == [
        "sections row 2: 95-700 A: Session / Mini 'Session 3' not recognised; read as the full semester",
        "sections row 11: 95-700 Z: Session / Mini '1/13/2026-3/6/2026' not recognised; read as the full semester",
    ]


def test_a_session_cell_that_agrees_with_the_letter_says_nothing():
    column = ["", "Mini 1", "Mini 2", "A3", "A4", "2", "1", "M2", "2.0", "Full"]
    report = ImportReport()
    df = parse_master_course(_master(column), report)
    assert {s: (m, int(u)) for s, m, u in zip(df["section"], df["mini"], df["units"])} == EXPECTED
    assert not [w for w in report.warnings if "Session" in w], report.warnings
    report = ImportReport()
    load_sections(_csv(column), report)
    assert not [w for w in report.warnings if "Session" in w], report.warnings


def test_typed_units_are_kept_whatever_the_half():
    """The half only fills in units that are blank (6 for a mini, 12 for the full semester); typed units stay."""
    rows = [["Course", "Units (Course)", "Long Title", "Maximum Enrollment", "Day", "Begin Time", "End Time"],
            ["95700 A1", 9, "Synthetic", 40, "MW", "9:30AM", "10:50AM"],
            ["95700 B", 6, "Synthetic", 40, "TR", "9:30AM", "10:50AM"]]
    df = parse_master_course(_xlsx({"courses": rows}))
    assert dict(zip(df["section"], zip(df["mini"], df["units"].astype(int)))) == {"A1": ("1", 9), "B": ("F", 6)}
    secs = load_sections(io.StringIO("course,section,units,days,start,end\n95-700,A1,9,MW,9:30AM,10:50AM\n95-700,B,6,TR,9:30AM,10:50AM\n"))
    assert {s.section: (s.mini, s.units) for s in secs.values()} == {"A1": ("1", 9), "B": ("F", 6)}


def test_section_mini_is_none_without_a_digit_so_callers_can_tell_a_fallback_from_a_letter():
    assert section_mini("A") is None and section_mini("A1") == "1" and section_mini("AA2") == "2"
