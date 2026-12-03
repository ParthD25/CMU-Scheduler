"""Round 8 (W07, W08, W10, W11, W12, F16, U02): the courses tab's max column by any of its names, email-shaped IDs
counted once, rows without a program as an error-level group, unreadable section cells, term words, TBA sections,
and how sure the program-code mapping is. Synthetic data only."""
from __future__ import annotations

import base64
import io

from openpyxl import Workbook

from scheduler.ingest import ImportReport
from scheduler.program_aliases import guess_program_map, guess_program_map_detailed
from scheduler.school_bundle import (
    group_warnings,
    load_school_bundle,
    parse_master_course,
    parse_master_students,
    term_hints_in,
    term_hints_in_name,
)
from scheduler.school_synth import write_school_workbooks

COURSES_HEADER = ["Course", "Units (Course)", "Long Title", "New enrollment", "Actual Enrollment", "Maximum Enrollment",
                  "over/under", "room\nCapacity", "enrolled", "", "Day", "Begin Time", "End Time", "Building Id",
                  "Room Number"]


def _xlsx(sheets: dict[str, list[list]], name: str = "upload.xlsx") -> io.BytesIO:
    wb = Workbook()
    first = True
    for title, rows in sheets.items():
        ws = wb.active if first else wb.create_sheet(title)
        if first:
            ws.title = title
            first = False
        for row in rows:
            ws.append(row)
    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    buf.name = name
    return buf


def _course_row(key, max_enr=50, day="MW", begin="11:00AM", end="12:20PM", room=1002):
    return [key, 12, "DB", 0, 8, max_enr, "", 63, 8, "", day, begin, end, "HBH", room]


def test_max_column_by_any_name_or_one_warning_when_missing():
    header = list(COURSES_HEADER)
    header[5] = "Maximum Enrolment"  # the spelling the QA copy had
    df = parse_master_course(_xlsx({"courses": [header, _course_row("95703 A")]}), ImportReport())
    assert int(df["capacity"].iloc[0]) == 50
    header[5] = "Max Enrl"
    df = parse_master_course(_xlsx({"courses": [header, _course_row("95703 A")]}), ImportReport())
    assert int(df["capacity"].iloc[0]) == 50

    without = [h for h in COURSES_HEADER if h != "Maximum Enrollment"]
    row = _course_row("95703 A")
    del row[5]
    report = ImportReport()
    df = parse_master_course(_xlsx({"courses": [without, row]}), report)
    assert int(df["capacity"].iloc[0]) == 0
    assert report.warnings.count(
        "courses tab: no Maximum Enrollment column found (looked for Maximum Enrollment, Max Enrollment, Enrl Cap, "
        "Enrollment Cap, Class Capacity); every section's max is unknown"
    ) == 1
    # Through the bundle the typed room Capacity (63) becomes the limit, and says so.
    bundle = load_school_bundle(master_sheet=_xlsx({
        "courses": [without, row],
        "Students": [["Andrew ID", "Name", "Program"], ["test001", "Test Student 001", "MISMBI"]],
    }))
    assert int(bundle.sections["capacity"].iloc[0]) == 63 and int(bundle.sections["room_capacity"].iloc[0]) == 63
    assert "95-703 A has no Maximum Enrollment; using the room's 63 seats" in bundle.report.warnings


def test_a_typed_zero_max_is_a_max_not_a_blank():
    """A typed 0 is not a blank: the warning says what the sheet has, not "no Maximum Enrollment". The engine reads a
    limit of 0 as "no max", so the room's seats stay the limit (keeping 0 would open a closed section to everyone)."""
    bundle = load_school_bundle(master_sheet=_xlsx({
        "courses": [COURSES_HEADER, _course_row("95703 A"), _course_row("95703 C", max_enr=0, day="TR"),
                    _course_row("95703 D", max_enr=None, day="F")],
        "Students": [["Andrew ID", "Name", "Program"], ["test001", "Test Student 001", "MISMBI"]],
    }))
    caps = {r.section: (int(r.capacity), int(r.room_capacity)) for r in bundle.sections.itertuples()}
    assert caps == {"A": (50, 63), "C": (63, 63), "D": (63, 63)}
    assert ("95-703 C has a Maximum Enrollment of 0. A limit of 0 would mean no max, so the room's seats are used "
            "until the sheet is fixed. If the section is closed, take it off the courses tab.") in bundle.report.warnings
    assert "95-703 D has no Maximum Enrollment; using the room's 63 seats" in bundle.report.warnings
    assert not any("95-703 C has no Maximum Enrollment" in w for w in bundle.report.warnings)
    assert not any("no max and no known room" in w for w in bundle.report.warnings)
    group = next(g for g in bundle.warning_groups if g["type"] == "zero_max")
    assert group["count"] == 1 and group["level"] == "warn"


def test_email_shaped_andrew_ids_are_counted_once_per_parser_and_grouped():
    raw = _xlsx({
        "Students": [
            ["Andrew ID", "Name", "Program", "95-703"],
            ["test001@andrew.cmu.edu", "Test Student 001", "MISMBI", "95703 A"],
            ["TEST002@ANDREW.CMU.EDU", "Test Student 002", "MISMBI", ""],
            ["test003", "Test Student 003", "MISMBI", ""],
        ],
        "90711 exemptions": [
            ["Andrew ID", "Last", "First", "Degree Program Track Code", "exempt/placement"],
            ["test003@andrew.cmu.edu", "Student", "Test 003", "MS", "exempt"],
        ],
    })
    bundle = load_school_bundle(master_sheet=raw)
    assert list(bundle.students["andrew_id"]) == ["test001", "test002", "test003"]
    assert bundle.placements["test003"]["course_90-711"] == "EXEMPT"  # kept per course; the group is read at Build
    assert "master sheet: 2 Andrew ID(s) were email addresses; the part before @ was kept" in bundle.report.warnings
    assert "master exemption tabs: 1 Andrew ID(s) were email addresses; the part before @ was kept" in bundle.report.warnings
    group = next(g for g in bundle.warning_groups if g["type"] == "email_ids")
    assert group["message"] == "3 Andrew ID(s) were email addresses; the part before @ was kept."
    assert group["level"] == "warn"
    assert not any("andrew.cmu.edu" in w for w in bundle.report.warnings + bundle.report.errors)


def test_rows_without_a_program_are_an_error_level_group_naming_the_rows():
    raw = _xlsx({
        "Students": [
            ["Andrew ID", "Name", "Program", "95-703"],
            ["test001", "Test Student 001", "MISMBI", "95703 A"],
            ["test002", "Test Student 002", "", "95703 A"],
            ["test003", "Test Student 003", "MISMBI", ""],
            ["test004", "Test Student 004", None, ""],
        ],
    })
    bundle = load_school_bundle(master_sheet=raw)
    assert list(bundle.students["andrew_id"]) == ["test001", "test003"]
    assert bundle.report.ok  # rows left out are warnings to the parser; the group is what the page asks about
    # the line names the Andrew ID, so the office can find the row (round 8.1, B1)
    assert "master sheet row 3: test002 has no program / track; row left out" in bundle.report.warnings
    assert "master sheet row 5: test004 has no program / track; row left out" in bundle.report.warnings
    group = next(g for g in bundle.warning_groups if g["type"] == "missing_program")
    assert group["count"] == 2 and group["level"] == "error"
    assert group["message"] == "2 student rows have no program/track and were left out (rows 3, 5)"
    assert all(g["level"] in ("warn", "error") for g in bundle.warning_groups)
    assert all(g["level"] == "warn" for g in bundle.warning_groups if g["type"] not in ("error", "missing_program"))
    errors = group_warnings(["x"], [])
    assert errors[0]["type"] == "error" and errors[0]["level"] == "error"
    many = [f"master sheet row {n}: no program / track; row left out" for n in range(2, 16)]
    assert group_warnings([], many)[0]["message"].endswith("(rows 2, 3, 4, 5, 6, 7, 8, 9, 10, 11 and 4 more)")
    assert group["examples"][0] == "master sheet row 3: test002 has no program / track; row left out"


def test_a_placeholder_row_without_a_program_keeps_the_row_wording():
    """A Test term's blank-ID row gets a placeholder ID; that ID is not the office's, so the line names the row only."""
    raw = _xlsx({
        "Students": [
            ["Andrew ID", "Name", "Program"],
            ["test001", "Test Student 001", "MISMBI"],
            [None, "Test Student 002", None],
        ],
    })
    bundle = load_school_bundle(master_sheet=raw, placeholder_ids=True)
    assert "master sheet row 3: no program / track; row left out" in bundle.report.warnings
    assert not any("row0003 has" in w for w in bundle.report.warnings)
    group = next(g for g in bundle.warning_groups if g["type"] == "missing_program")
    assert group["count"] == 1 and group["level"] == "error"


def test_section_cells_that_are_not_course_letter_are_counted_with_an_example():
    """2026-11-20 (the build plan, 3.1): re-pinned once for the one exemptions cell reader. "waived by advisor" now
    reads as an exemption (an exempt word with trailing words); "94700 C1 or B1" and "95703 A or B" are unreadable, so
    the build uses neither and Upload asks. The two old count lines are replaced by one line per tab, with rows."""
    raw = _xlsx({
        "Students": [
            ["Andrew ID", "Name", "Program", "94700\nODI", "95-703", "90-711"],
            ["test001", "Test Student 001", "MS", "94700 C1 or B1", "95703", "waived by advisor"],
            ["test002", "Test Student 002", "MS", "94700 A1", "95703 A or B", ""],
        ],
    })
    report = ImportReport()
    parsed = parse_master_students(raw, report)
    assert parsed.section_refs == [("test002", "94-700 A1")]
    # each cell is kept against its column (2026-11-05); the bundle drops a plain course cell outside every group
    assert parsed.placements.get("test001", {}) == {"course_95-703": "95-703", "course_90-711": "EXEMPT"}
    assert not any("could not be read" in w or "neither a section" in w for w in report.warnings)
    bundle = load_school_bundle(master_sheet=_xlsx({
        "Students": [
            ["Andrew ID", "Name", "Program", "94700\nODI", "95-703", "90-711"],
            ["test001", "Test Student 001", "MS", "94700 C1 or B1", "95703", "waived by advisor"],
            ["test002", "Test Student 002", "MS", "94700 A1", "95703 A or B", ""],
        ],
    }))
    warnings = bundle.report.warnings
    assert "Students tab: 2 cell(s) could not be read (rows 2 and 3). Upload asks about each one." in warnings
    for text in ("waived by advisor", "94700 C1 or B1", "95703 A or B"):  # free text is counted, not echoed
        assert not any(text in w for w in warnings)
    group = next(g for g in group_warnings([], warnings) if g["type"] == "unreadable_cell")
    assert group["count"] == 1 and group["message"].startswith("2 cell(s) on the Master sheet could not be read.")
    questions = {q["id"]: q for q in bundle.sheet_questions}
    assert set(questions) == {"test001|94-700", "test002|95-703"}
    assert [c["text"] for c in questions["test001|94-700"]["cells"]] == ["94700 C1 or B1"]
    assert [o["id"] for o in questions["test002|95-703"]["options"]] == ["exempt", "takes:95-703", "not_listed"]
    assert bundle.exemptions.to_dict("records") == [{"andrew_id": "test001", "course": "90-711"}]


def test_term_hints_from_banners_headers_and_file_names(tmp_path):
    assert term_hints_in("*This curriculum map applies to students starting at Heinz in F26.") == ["Fall 2026"]
    assert term_hints_in("Fall 2025 Conflict Sheets") == ["Fall 2025"]
    assert term_hints_in("spring2027 and Spring 2027 and S27") == ["Spring 2027"]
    assert term_hints_in("MS3 F1 Fall 1 95-703") == []  # no year: not a term
    assert term_hints_in(None) == []

    conflict = _xlsx({
        "MISM Fall 2025": [["", "Course No", "Section", "Course Title", "Units", "Day", "Begin Time", "End Time"],
                           ["", "95-703", "A", "DB", 12, "MW", "11:00AM", "12:20PM"]],
    }, name="Conflict Sheets.xlsx")
    master = _xlsx({
        "courses": [COURSES_HEADER, _course_row("95703 A")],
        "Students": [["Andrew ID", "Name", "Program"], ["test001", "Test Student 001", "MISMBI"]],
    }, name="Spring 2027 Master sheet.xlsx")
    files = write_school_workbooks(tmp_path, n_students=2)
    bundle = load_school_bundle(conflict_sheets=conflict, curriculum_map=files["curriculum_map"], master_sheet=master)
    assert bundle.term_hints == [
        {"source": "Master sheet file name", "text": "Spring 2027"},
        {"source": "Conflict Sheets", "text": "Fall 2025"},
        {"source": "Curriculum map", "text": "Fall 2026"},
    ]
    assert bundle.response_extras()["term_hints"] == bundle.term_hints


def test_term_hints_in_file_names_take_every_usual_shape():
    """Round 8.1 (B2): a file name says the term with underscores, hyphens, short codes and the year first."""
    spring_2025 = ["Master_Spring2025", "Master_Spring_2025", "Spring-2025", "SP25 Master", "Master_SP25", "Spring 25",
                   "2025 Spring", "Spring2025.xlsx", "Spring 2025.xlsx", "MasterSheet-Spring2025.xlsx",
                   "MasterSP25.xlsx", "sp25 master.xlsx"]
    for name in spring_2025:
        assert term_hints_in_name(name) == ["Spring 2025"], name
    for name in ("Fall_2025", "Master_F25", "FA25", "Fall25", "Master sheet F25.xlsx", "Autumn '25.xlsx"):
        assert term_hints_in_name(name) == ["Fall 2025"], name
    assert term_hints_in_name("SU25") == ["Summer 2025"]
    assert term_hints_in_name("Master M26.xlsx") == ["Summer 2026"]  # M is summer, capitals only
    assert term_hints_in_name("Spring 2027 Master sheet.xlsx") == ["Spring 2027"]
    assert term_hints_in_name("C:\\Users\\staff\\Fall_2025 Master.xlsx") == ["Fall 2025"]
    for name in ("Conflict Sheets.xlsx", "Master sheet 2026.xlsx", "Room capacity HBH 1002.xlsx",
                 "MS3 F1 Fall 1 95-703.xlsx", "Section S01 list.xlsx", "Students 26.xlsx", "MISMBI-ARMY.xlsx",
                 "Master sheet.xlsx", "2025 Springfield.xlsx", "Summary 25.xlsx", "Fall 2019.xlsx", None, ""):
        assert term_hints_in_name(name) == [], name
    # the cell parser is unchanged: a banner's "F26" still reads, an underscore name is the file-name parser's
    assert term_hints_in("Master_Spring2025") == []


def test_term_hints_in_file_names_never_invent_a_term():
    """Round 8.1 review: a name with two terms gives those two; the year between them is not read again as "2026
    Spring" (a term the name never says)."""
    for name in ("Curriculum map Fall 2026 - Spring 2027.xlsx", "Curriculum_Map_Fall2026-Spring2027.xlsx",
                 "Fall 2026_Spring 2027.xlsx", "Fall 2026 - Spring 2027"):
        assert term_hints_in_name(name) == ["Fall 2026", "Spring 2027"], name
    assert term_hints_in_name("Spring 2027 - Fall 2026 comparison.xlsx") == ["Spring 2027", "Fall 2026"]
    # a year first still reads when no season before it owns the year
    assert term_hints_in_name("Map Fall 2026 2027 Spring.xlsx") == ["Fall 2026", "Spring 2027"]
    assert term_hints_in_name("Master 2026 Fall.xlsx") == ["Fall 2026"]
    # through the bundle: the Curriculum map's name says Fall 2026 and Spring 2027, never Spring 2026
    curriculum = _xlsx({"Sheet1": [["Program", "Course"]]}, name="Curriculum map Fall 2026 - Spring 2027.xlsx")
    bundle = load_school_bundle(curriculum_map=curriculum)
    assert [h for h in bundle.term_hints if h["source"] == "Curriculum map file name"] == [
        {"source": "Curriculum map file name", "text": "Fall 2026"},
        {"source": "Curriculum map file name", "text": "Spring 2027"},
    ]


def test_term_hints_in_file_names_read_lowercase_f_and_s_codes():
    """Round 8.1 review: the lowercase "f26" / "s25" the cell reader caught still read in a file name, standing alone
    and touching the year, so a section or a room is never a term. Lowercase m is not summer."""
    for name, want in (("Master sheet f26.xlsx", ["Fall 2026"]), ("master s25.xlsx", ["Spring 2025"]),
                       ("master-s25.xlsx", ["Spring 2025"]), ("master_f26_v2.xlsx", ["Fall 2026"]),
                       ("f'26 conflict sheets.xlsx", ["Fall 2026"])):
        assert term_hints_in_name(name) == want, name
    for name in ("section s01 list.xlsx", "Section S01 list.xlsx", "rooms 25.xlsx", "room s202.xlsx", "ms3 f1 fall 1.xlsx",
                 "master m26.xlsx", "Masterf26.xlsx", "f 26 master.xlsx"):
        assert term_hints_in_name(name) == [], name
    master = _xlsx({
        "courses": [COURSES_HEADER, _course_row("95703 A")],
        "Students": [["Andrew ID", "Name", "Program"], ["test0004", "Test Student 0004", "MISMBI"]],
    }, name="master s25.xlsx")
    bundle = load_school_bundle(master_sheet=master)
    assert {"source": "Master sheet file name", "text": "Spring 2025"} in bundle.term_hints


def test_a_file_name_naming_another_term_is_a_hint():
    master = _xlsx({
        "courses": [COURSES_HEADER, _course_row("95703 A")],
        "Students": [["Andrew ID", "Name", "Program"], ["test001", "Test Student 001", "MISMBI"]],
    }, name="Master_SP25.xlsx")
    bundle = load_school_bundle(master_sheet=master)
    assert bundle.term_hints == [{"source": "Master sheet file name", "text": "Spring 2025"}]
    conflict = _xlsx({"MISM": [["", "Course No", "Section", "Course Title", "Units", "Day", "Begin Time", "End Time"],
                               ["", "95-703", "A", "DB", 12, "MW", "11:00AM", "12:20PM"]]}, name="Conflict_FA26.xlsx")
    assert load_school_bundle(conflict_sheets=conflict).term_hints == [
        {"source": "Conflict Sheets file name", "text": "Fall 2026"}]


def test_tba_sections_are_listed_kept_and_their_placements_stand():
    # 2026-11-05: a TBA offering (93-861 A, MEIM) is kept as a section with no meeting time, so the student's placement
    # in it is kept too; before, it was dropped and the course read "no sections offered this term"
    raw = _xlsx({
        "courses": [COURSES_HEADER, _course_row("95703 A"),
                    _course_row("93861 A", day="TBA", begin="TBA    ", end="TBA    ", room="TBA")],
        "Students": [
            ["Andrew ID", "Name", "Program", "95-703", "93-861", "10-601"],
            ["test001", "Test Student 001", "MEIM", "95703 A", "93861 A", "10601 A"],
        ],
    })
    bundle = load_school_bundle(master_sheet=raw)
    assert bundle.tba_sections == ["93-861 A"]
    assert bundle.response_extras()["tba_sections"] == ["93-861 A"]
    assert bundle.schedule_unknown == ["10-601 A"]
    tba = bundle.sections[(bundle.sections["course"] == "93-861") & (bundle.sections["section"] == "A")]
    assert tba["days"].tolist() == ["TBA"]
    assert "unknown section 10-601 A (student placement; not invented)" in bundle.report.warnings
    assert not any("unknown section 93-861 A" in w for w in bundle.report.warnings)
    tba_group = next(g for g in bundle.warning_groups if g["type"] == "tba")
    assert tba_group["count"] == 1 and "kept with no meeting time" in tba_group["message"]


def test_tba_sections_from_the_conflict_sheets_alone():
    header = ["", "Course No", "Section", "Course Title", "Units", "Day", "Begin Time", "End Time"]
    bundle = load_school_bundle(conflict_sheets=_xlsx({"MISM": [
        header, ["", "95-703", "A", "DB", 12, "MW", "11:00AM", "12:20PM"], ["", "93-861", "A", "Script", 12, "TBA", "", ""],
    ]}))
    assert bundle.tba_sections == ["93-861 A"]
    assert bundle.response_extras()["tba_sections"] == ["93-861 A"]
    assert ("conflict sheets [MISM] row 3: 93-861 A has a TBA meeting; kept with no meeting time (placeable; never a "
            "time conflict; listed as TBA)") in bundle.report.warnings
    assert "93-861" in set(bundle.sections["course"])


def test_a_tba_row_keeps_what_the_sheet_says_about_its_dates():
    header = ["", "Course No", "Section", "Course Title", "Units", "Day", "Begin Time", "End Time"]
    row = ["", "93-861", "A", "Script", 12, "TBA", "", "", "", "", "", "Meets 9/14 (Mon) and 10/5"]
    bundle = load_school_bundle(conflict_sheets=_xlsx({"MEIM": [header, row]}))
    assert any("93-861 A has a TBA meeting" in w and "the sheet says: Meets 9/14 (Mon) and 10/5" in w
               for w in bundle.report.warnings)


def test_a_section_tba_on_the_master_but_timed_on_the_conflict_sheets_is_a_disagreement():
    master = _xlsx({"courses": [COURSES_HEADER, _course_row("93861 A", day="TBA", begin="TBA", end="TBA")]})
    header = ["", "Course No", "Section", "Course Title", "Units", "Day", "Begin Time", "End Time"]
    conflict = _xlsx({"MEIM": [header, ["", "93-861", "A", "Script", 12, "M", "6:00PM", "8:50PM"]]})
    bundle = load_school_bundle(master_sheet=master, conflict_sheets=conflict)
    group = next(g for g in bundle.warning_groups if g["type"] == "time_disagreement")
    assert group["count"] == 1 and "the courses tab says TBA; using the Conflict Sheets time" in group["examples"][0]


def test_program_map_confidence_exact_guessed_unknown(tmp_path):
    detailed = guess_program_map_detailed(
        ["MISMBI", "MS", "MS-DC", "MSISPM PT", "MISMBI - ARMY extra", "NEWCODE-X", "BIDA", "MPM  PT", "MSDS"],
        ["BIDA", "MSPPM", "MSISPM", "ARMY", "MPM", "MSDS PT"],
    )
    assert detailed["MISMBI"] == ("BIDA", "exact")  # an alias as written
    assert detailed["BIDA"] == ("BIDA", "exact")  # a program named in the files
    assert detailed["MPM PT"] == ("MPM", "exact")  # an alias as written, whitespace collapsed
    assert detailed["MS"] == ("MSPPM", "guessed")  # the short fixed aliases are guesses
    assert detailed["MS-DC"] == ("MSPPM", "guessed")
    assert detailed["MSISPM PT"] == ("MSISPM", "guessed")  # alias plus a qualifier
    assert detailed["MISMBI - ARMY extra"] == ("ARMY", "guessed")
    assert detailed["MSDS"] == ("MSDS PT", "guessed")  # a prefix of a program in the files
    assert detailed["NEWCODE-X"] == ("", "unknown")
    mapping, unmapped = guess_program_map(["MISMBI", "NEWCODE-X"], ["BIDA"])
    assert mapping == {"MISMBI": "BIDA", "NEWCODE-X": ""} and unmapped == ["NEWCODE-X"]

    files = write_school_workbooks(tmp_path, n_students=12)
    bundle = load_school_bundle(curriculum_map=files["curriculum_map"], master_sheet=files["master_sheet"])
    conf = bundle.program_map_confidence
    assert conf["MISMBI"] == "exact" and conf["MSAISM16"] == "exact" and conf["MS-DA"] == "exact"
    assert conf["MS"] == "guessed"
    assert set(bundle.guessed_tracks) == {k for k, c in conf.items() if c != "exact"}
    assert set(bundle.unknown_tracks) == {k for k, c in conf.items() if c == "unknown"}
    assert set(conf) == set(bundle.program_map)


def test_op_school_bundle_returns_the_round8_extras(tmp_path):
    from scheduler.webapi import dispatch

    files = write_school_workbooks(tmp_path, n_students=4)
    res = dispatch({"op": "school_bundle", "files": {
        key: {"name": path.name, "data": base64.b64encode(path.read_bytes()).decode()}
        for key, path in files.items()}})
    assert res["ok"], res["errors"]
    assert set(res["tabs_found"]) == {"conflict_sheets", "curriculum_map", "room_capacity", "master_sheet"}
    assert res["tabs_found"]["master_sheet"][:2] == ["courses", "Students"]
    assert res["hidden_tabs"] == {}
    assert {"source": "Curriculum map", "text": "Fall 2026"} in res["term_hints"]
    assert res["tba_sections"] == ["93-861 A"]  # the synthetic courses tab's padded-TBA row
    assert res["program_map_confidence"]["MISMBI"] == "exact" and res["program_map_confidence"]["MS"] == "guessed"
    assert set(res["program_map_confidence"]) == set(res["program_map"])
    assert all(g["level"] in ("warn", "error") for g in res["warning_groups"])
    assert "track" in res["students_csv"].splitlines()[0].split(",")
    assert "room_capacity" in res["sections_csv"].splitlines()[0].split(",")


def test_a_code_its_own_students_carry_into_the_programs_is_not_exact():
    """A typo (MSIM) or a new code with a filled 0-unit seminar column puts that code in the programs list as a seminar
    core; that alone must not make the code "exact" (the browser would apply it without a pick)."""
    def master():
        return _xlsx({
            "courses": [COURSES_HEADER, _course_row("93847 A"), _course_row("95703 A", day="TR")],
            "Students": [
                ["Andrew ID", "Name", "Degree Program Track Code", "0 units\n93847\nSeminar", "95-703"],
                ["test001", "Test Student 001", "MISMBI", "93847 A", "95703 A"],
                ["test002", "Test Student 002", "MSIM", "93847 A", "95703 A"],
                ["test003", "Test Student 003", "MSPPM-NEW", "93847 A", ""],
            ],
        })

    curriculum = _xlsx({"Sheet1": [["MISM", "Database (95-703)"], ["BIDA", "Database (95-703)"]]})
    bundle = load_school_bundle(master_sheet=master(), curriculum_map=curriculum)
    assert bundle.program_map_confidence == {"MISMBI": "exact", "MSIM": "unknown", "MSPPM-NEW": "unknown"}
    assert bundle.program_map["MSIM"] == "" and bundle.program_map["MSPPM-NEW"] == ""
    assert set(bundle.unknown_tracks) == {"MSIM", "MSPPM-NEW"} == set(bundle.guessed_tracks)
    # without a Curriculum map too: only the code's own students name it
    alone = load_school_bundle(master_sheet=master())
    assert alone.program_map_confidence["MSIM"] == "unknown" and alone.program_map_confidence["MISMBI"] == "exact"
    # a code another file names is still exact
    named = _xlsx({"Sheet1": [["MISM", "Database (95-703)"], ["MSIM", "Database (95-703)"]]})
    assert load_school_bundle(master_sheet=master(), curriculum_map=named).program_map_confidence["MSIM"] == "exact"


def test_a_timed_row_on_a_later_tab_is_kept_after_a_tba_placeholder():
    # PR #131 review: TBA on one Conflict Sheets tab must not hide the real time another tab gives
    header = ["", "Course No", "Section", "Course Title", "Units", "Day", "Begin Time", "End Time"]
    bundle = load_school_bundle(conflict_sheets=_xlsx({
        "MISM": [header, ["", "93-861", "A", "Script", 12, "TBA", "", ""]],
        "MSPPM": [header, ["", "93-861", "A", "Script", 12, "M", "6:00PM", "8:50PM"]],
    }))
    rows = bundle.sections[(bundle.sections["course"] == "93-861") & (bundle.sections["section"] == "A")]
    assert sorted(rows["days"]) == ["M", "TBA"]
    import io

    from scheduler.ingest import load_sections
    from scheduler.models import Meeting
    secs = load_sections(io.StringIO(bundle.sections.to_csv(index=False)))
    assert secs["93-861 A"].meetings == [Meeting("M", 1080, 1250)]


def test_an_or_on_a_second_programs_tab_joins_the_group_the_first_program_made():
    # PR #131 review (Bugbot): groups apply per program, so a Conflict Sheets OR whose courses another program already
    # registered must add its programs to that group, not be skipped
    from scheduler.school_bundle import OrGroup, UnresolvedChoice, _groups_from_choices

    choices = [UnresolvedChoice(program="HCA", label="90-819 or 95-888", courses=["90-819", "95-888"], row=3, sheet="HCA")]
    ors = [OrGroup(sheet="MSISPM", label="90819 OR", members=["90-819 A", "95-888 A"])]
    (group,) = _groups_from_choices(choices, ors)
    assert set(group.courses) == {"90-819", "95-888"}
    assert group.programs == ("HCA", "MSISPM")
    # and the other way round: two tabs with the same OR make one group for both programs
    ors2 = [OrGroup(sheet="HCA", label="90819 OR", members=["90-819 A", "95-888 A"]),
            OrGroup(sheet="MS-DA", label="90819 OR", members=["90-819 B", "95-888 A"])]
    (group2,) = _groups_from_choices([], ors2)
    assert group2.programs == ("HCA", "MS-DA")


def test_a_section_timed_on_the_master_but_tba_on_the_conflict_sheets_is_a_disagreement_too():
    # PR #131 review (Bugbot): the reverse of the TBA-on-the-Master case is listed as well; the courses tab's time wins
    master = _xlsx({"courses": [COURSES_HEADER, _course_row("93861 A", day="M", begin="6:00PM", end="8:50PM")]})
    header = ["", "Course No", "Section", "Course Title", "Units", "Day", "Begin Time", "End Time"]
    conflict = _xlsx({"MEIM": [header, ["", "93-861", "A", "Script", 12, "TBA", "", ""]]})
    bundle = load_school_bundle(master_sheet=master, conflict_sheets=conflict)
    group = next(g for g in bundle.warning_groups if g["type"] == "time_disagreement")
    assert group["count"] == 1 and "Conflict Sheets say TBA, the courses tab says M 6:00PM; using the courses tab" in group["examples"][0]
    rows = bundle.sections[(bundle.sections["course"] == "93-861") & (bundle.sections["section"] == "A")]
    assert rows["days"].tolist() == ["M"]  # the TBA placeholder is not kept beside the timed row


def test_two_touching_or_blocks_are_one_group_and_the_masters_pick_in_it_stays():
    # PR #131 review (Codex): "90819 OR" then "95888 OR" on one tab are one choice for the items, so they are one
    # placement group too; the Master's "90819 A" cell (the pick) is kept on record, not cleaned away as a course in
    # no group, so a later bulk pick never overrides it
    master = _xlsx({
        "courses": [COURSES_HEADER, _course_row("90819 A"), _course_row("95888 A", day="TR")],
        "Students": [["Andrew ID", "Name", "Program", "90-819"], ["test001", "Test Student 001", "MSISPM", "90819 A"]],
    })
    header = ["", "Course No", "Section", "Course Title", "Units", "Day", "Begin Time", "End Time"]
    conflict = _xlsx({"MSISPM": [header,
                                 ["90819 OR", "90-819", "A", "Py", 6, "MW", "9:00AM", "10:20AM"],
                                 ["95888 OR", "95-888", "A", "Py", 6, "TR", "9:00AM", "10:20AM"]]})
    bundle = load_school_bundle(master_sheet=master, conflict_sheets=conflict)
    (group,) = [g for g in bundle.placement_groups if set(g.courses) == {"90-819", "95-888"}]
    assert group.programs == ("MSISPM",)
    assert bundle.placements["test001"]["course_90-819"] == "90-819"
    (item,) = [i for i in bundle.choice_items if set(i["courses"]) == {"90-819", "95-888"}]
    assert item["program"] == "MSISPM"


def test_an_exam_tab_named_for_a_course_records_its_result_as_the_pick():
    # PR #131 review (Codex): "90-711 exam" with a Result column is a course-named tab too; and a result on a tab named
    # for no course is kept against the course it names. EXEMPT on such a tab cannot be attributed and is warned.
    raw = _xlsx({
        "Students": [["Andrew ID", "Name", "Program"], ["test001", "Test Student 001", "MS"],
                     ["test002", "Test Student 002", "MS"], ["test003", "Test Student 003", "MS"]],
        "F26 90711 exam": [["Andrew ID", "Result"], ["test001", "90-711"], ["test002", "EXEMPT"]],  # 90-711, never 26-907
        "Placements": [["Andrew ID", "Result"], ["test003", "90-777"], ["test001", "EXEMPT"]],
    })
    header = ["", "Course No", "Section", "Course Title", "Units", "Day", "Begin Time", "End Time"]
    conflict = _xlsx({"MSPPM": [header,
                                ["90711 OR", "90-711", "A", "Stats", 12, "MW", "9:00AM", "10:20AM"],
                                ["90777 OR", "90-777", "A", "Stats", 12, "TR", "9:00AM", "10:20AM"]]})
    bundle = load_school_bundle(master_sheet=raw, conflict_sheets=conflict)
    assert bundle.placements["test001"]["course_90-711"] == "90-711"  # the pick of the stats group, kept
    assert bundle.placements["test002"]["course_90-711"] == "EXEMPT"
    assert bundle.placements["test003"]["course_90-777"] == "90-777"
    assert any("EXEMPT on a tab named for no course" in w for w in bundle.report.warnings)


# ---------- 2026-11-20: the converter marks the lines about one section's inventory (src/lib/warning-fold.ts) ----------

def _marks(report: ImportReport) -> dict[str, dict]:
    return {m["message"]: m for m in report.inventory}


def test_each_inventory_line_of_the_courses_tab_carries_its_mark():
    row_units = _course_row("90898 A")
    row_units[1] = -1
    raw = _xlsx({"courses": [COURSES_HEADER, _course_row("95703 A"), row_units,
                             _course_row("93861 A", day="TBA", begin="TBA", end="TBA", room="TBA"),
                             _course_row("90727 A", day="", begin="", end="")]})
    bundle = load_school_bundle(master_sheet=raw)
    marks = _marks(bundle.report)
    tba = "master courses row 4: 93-861 A is TBA; kept with no meeting time (placeable; never a time conflict; listed as TBA)"
    units = "master courses row 3: 90-898 A has -1 units (variable); stored as 0"
    none = "master courses row 5: 90-727 A has no meeting time; skipped (not invented)"
    assert marks[tba] == {"message": tba, "kind": "tba", "section": "93-861 A", "room": "", "sections": []}
    assert marks[units]["kind"] == "units" and marks[units]["section"] == "90-898 A"
    assert marks[none]["kind"] == "no_meeting" and marks[none]["section"] == "90-727 A"
    # every mark is a line of the warnings, as written, and nothing else is marked
    assert all(m in bundle.report.warnings for m in marks)
    # with no Room capacity sheet every room is unknown; nothing else is marked
    assert {m for m, v in marks.items() if v["kind"] != "room_unknown"} == {tba, units, none}
    assert bundle.response_extras()["inventory"] == list(bundle.report.inventory)


def test_a_conflict_sheets_tba_line_carries_its_mark():
    header = ["", "Course No", "Section", "Course Title", "Units", "Day", "Begin Time", "End Time"]
    bundle = load_school_bundle(conflict_sheets=_xlsx({"MISM": [
        header, ["", "95-703", "A", "DB", 12, "MW", "11:00AM", "12:20PM"], ["", "93-861", "A", "Script", 12, "TBA", "", ""],
    ]}))
    (mark,) = bundle.report.inventory
    assert mark["kind"] == "tba" and mark["section"] == "93-861 A"
    assert mark["message"].startswith("conflict sheets [MISM] row 3: 93-861 A has a TBA meeting")


def test_a_room_not_on_the_sheet_names_the_sections_in_it_and_groups_carry_their_members():
    raw = _xlsx({"courses": [COURSES_HEADER, _course_row("95703 A", room="A53"), _course_row("95703 B", room="A53"),
                             _course_row("90700 A", room=1002)]})
    rooms = _xlsx({"Rooms": [["Room", "Capacity"], ["HBH 1002", 60]]})
    bundle = load_school_bundle(master_sheet=raw, room_capacity=rooms)
    marks = [m for m in bundle.report.inventory if m["kind"] == "room_unknown"]
    assert len(marks) == 1
    assert marks[0]["sections"] == ["95-703 A", "95-703 B"] and "A53" in marks[0]["room"]
    assert marks[0]["message"] in bundle.report.warnings and marks[0]["section"] == ""
    # each group names its lines by index, so Upload can count what it folds
    for g in bundle.warning_groups:
        if g["type"] == "error":
            continue
        assert [bundle.report.warnings[i] for i in g["members"]][:len(g["examples"])] == g["examples"]
        assert len(g["members"]) == g["count"]


def test_lines_that_name_a_student_or_a_tab_row_are_never_marked():
    raw = _xlsx({
        "courses": [COURSES_HEADER, _course_row("95703 A"), _course_row("93861 A", day="TBA", begin="TBA", end="TBA")],
        "Students": [["Andrew ID", "Name", "Program", "95-703", "10-601"],
                     ["test001", "Test Student 001", "MEIM", "95703 A", "10601 A"],
                     ["test002", "Test Student 002", "", "95703 A", ""]],
    })
    bundle = load_school_bundle(master_sheet=raw)
    marked = {m["message"] for m in bundle.report.inventory}
    for w in bundle.report.warnings:
        if "unknown section" in w or "row left out" in w or "Andrew ID" in w:
            assert w not in marked, w
    assert {m["kind"] for m in bundle.report.inventory} <= {"tba", "room_unknown"}


def test_a_mark_must_be_an_inventory_kind():
    import pytest

    with pytest.raises(ValueError):
        ImportReport().inventory_note("x", "student")


def test_op_school_bundle_sends_the_inventory_marks_and_group_members(tmp_path):
    from scheduler.webapi import dispatch

    files = write_school_workbooks(tmp_path, n_students=4)
    res = dispatch({"op": "school_bundle", "files": {
        key: {"name": path.name, "data": base64.b64encode(path.read_bytes()).decode()}
        for key, path in files.items()}})
    assert res["ok"], res["errors"]
    tba = [m for m in res["inventory"] if m["kind"] == "tba"]
    assert tba and all(m["section"] == "93-861 A" and m["message"] in res["warnings"] for m in tba)
    assert {m["kind"] for m in res["inventory"]} <= {"tba", "units", "room_unknown", "no_meeting"}
    for g in res["warning_groups"]:
        if g["type"] != "error":
            assert len(g["members"]) == g["count"] and all(0 <= i < len(res["warnings"]) for i in g["members"])
