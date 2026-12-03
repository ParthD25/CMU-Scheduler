"""The exemptions cell reader and the merge of every exemptions cell (2026-11-20, the owner's build plan 3.1, 3.5 and
5.1). One grammar for the Students tab and every exemptions or placement tab: an exempt word means exempt from that
cell's requirement, a course number or a section places the student, everything else is asked on Upload. Two tabs that
disagree for one student and requirement are asked too, and the build uses neither until Erin picks. Synthetic data."""
from __future__ import annotations

import io
import json
from pathlib import Path

from openpyxl import Workbook

from scheduler.school_bundle import (
    EXEMPTION_TAB_NOTE,
    CellRead,
    SheetCell,
    group_warnings,
    load_school_bundle,
    merge_sheet_cells,
    parse_master_placement_tabs,
    read_exemption_cell,
)

VECTORS = json.loads((Path(__file__).parent / "fixtures" / "exemption_cell_vectors.json").read_text(encoding="utf-8"))
STATS = ("90-707", "90-711", "90-777")
CHOICES = [("MSPPM", STATS, "Statistics (90-707; 90-711; 90-777)")]


def _xlsx(sheets: dict[str, list[list]]) -> io.BytesIO:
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
    buf.name = "master.xlsx"
    return buf


HEADER = ["Andrew ID", "Name", "Program", "90711\nStats w/R", "90707\nStats", "90777\nInter\nStats", "95703\nDB"]


def _student(aid, program="MSPPM", s711="", s707="", s777="", db=""):
    return [aid, f"Test Student {aid[-3:]}", program, s711, s707, s777, db]


def _bundle(students: list[list], tab: list[list] | None = None, tab_name="90711 exemptions"):
    sheets = {"Students": [HEADER, *students]}
    if tab is not None:
        sheets[tab_name] = [["Andrew ID", "Last", "First", "Degree Program Track Code", "exempt/placement"], *tab]
    return load_school_bundle(master_sheet=_xlsx(sheets), choices_on_file=CHOICES)


def test_every_shared_vector_reads_as_written():
    for value, course, sets, want in VECTORS["cases"]:
        got = read_exemption_cell(value, course, [list(s) for s in sets])
        assert got.__dict__ == want, (value, course, got)


def test_exempt_from_a_course_is_never_a_placement_into_it():
    read = read_exemption_cell("exempt from 90711", "90-711")
    assert read.kind == "exempt" and read.section == ""
    assert read_exemption_cell("exempt from 90711", None).kind == "exempt"  # a tab named for no course: exempt too


def _qs(bundle):
    return {q["id"]: q for q in bundle.sheet_questions}


def test_the_merge_asks_about_each_unclear_cell_and_uses_only_the_clear_ones():
    students = [
        _student("test001", s711="90711 A"),
        _student("test003", program="MS-DA", s711="90711 A"),
        _student("test004", s711="Exempt - passed exam"),
        _student("test005", s711="exempt from 90711"),
        _student("test006", s711="90707 or 90777"),
        _student("test007", db="see note"),
        _student("test008", db="pending"),
        _student("test011", s707="Exempt?"),
        _student("test012", s711="90711 A"),
    ]
    tab = [
        ["test001", "S", "T", "MSPPM", "Exempt"],
        ["test002", "S", "T", "MSPPM", ""],
        ["test009", "S", "T", "MSPPM", "exempt from 95-703"],
        ["test010", "S", "T", "MSPPM", "90707"],
        ["test012", "S", "T", "MSPPM", "90711"],
    ]
    bundle = _bundle(students, tab)
    qs = _qs(bundle)
    key = "+".join(STATS)
    # test001: the Students tab places, the tab exempts: a disagreement; the build uses neither
    q = qs[f"test001|{key}"]
    assert q["kind"] == "disagree" and [o["id"] for o in q["options"]] == ["takes:90-711", "exempt"]
    assert q["label"] == "Statistics"
    assert "course_90-711" not in bundle.placements.get("test001", {})
    assert not ((bundle.exemptions["andrew_id"] == "test001").any())
    assert ("test001", "90-711", "90-711 A") in bundle.schedule_rows  # the letter stays; the seed decides from the answer
    # test002: listed on the tab with a blank cell
    q = qs[f"test002|{key}"]
    assert q["kind"] == "unreadable" and q["cells"][0]["why"] == "blank" and q["options"][-1]["id"] == "not_listed"
    # test003: MS-DA with a 90-711 letter is no sheet question (validate's placement_impact makes it a map question)
    assert not [i for i in qs if i.startswith("test003|")]
    # test004 and test005: exempt, never 90-711
    assert bundle.placements["test004"]["course_90-711"] == "EXEMPT"
    assert bundle.placements["test005"]["course_90-711"] == "EXEMPT"
    # test006: two courses; test007 and test008: words; test011: a question mark
    assert qs[f"test006|{key}"]["cells"][0]["why"] == "two_courses"
    assert qs["test007|95-703"]["cells"][0]["why"] == "words"
    assert qs["test008|95-703"]["cells"][0]["why"] == "words"
    assert qs[f"test011|{key}"]["cells"][0]["why"] == "question"
    # test009: exempt from a course outside the tab's requirement
    q = qs[f"test009|{key}"]
    assert q["cells"][0]["why"] == "other_course"
    assert "instead:90-711:95-703" in [o["id"] for o in q["options"]]
    # test010: a placement on the tab and nothing on the Students tab: the build uses it, nobody is asked
    assert bundle.placements["test010"]["course_90-711"] == "90-707"
    assert not [i for i in qs if i.startswith("test010|")]
    # test012: the two tabs agree, so nobody is asked
    assert not [i for i in qs if i.startswith("test012|")]
    assert bundle.placements["test012"]["course_90-711"] == "90-711"


def test_question_ids_stay_and_the_fingerprint_follows_the_cell():
    one = _bundle([_student("test006", s711="90707 or 90777")])
    two = _bundle([_student("test006", s711="90707 or 90777")])
    three = _bundle([_student("test006", s711="90707 or 90711")])
    [a], [b], [c] = one.sheet_questions, two.sheet_questions, three.sheet_questions
    assert a["id"] == b["id"] == c["id"] and a["fingerprint"] == b["fingerprint"] != c["fingerprint"]


def test_cell_text_is_in_the_questions_only_never_in_a_warning():
    bundle = _bundle([_student("test007", db="see note from advisor")])
    [q] = bundle.sheet_questions
    assert q["cells"][0]["text"] == "see note from advisor"
    assert not any("see note" in w for w in bundle.report.warnings)
    assert "Students tab: 1 cell(s) could not be read (row 2). Upload asks about each one." in bundle.report.warnings
    assert bundle.summary()["sheet_questions_unreadable"] == 1
    assert bundle.response_extras()["sheet_questions"][0]["id"] == "test007|95-703"


def test_two_tabs_that_disagree_give_one_plain_line_and_a_group():
    bundle = _bundle([_student("test001", s711="90711 A")], [["test001", "S", "T", "MSPPM", "Exempt"]])
    line = ("test001: Students tab row 2 and 90711 exemptions row 2 disagree about 90-707, 90-711, 90-777. Upload "
            "asks which is right; the build uses neither until you choose.")
    assert line in bundle.report.warnings
    groups = {g["type"]: g for g in bundle.warning_groups}
    assert groups["sheet_disagree"]["message"] == ("1 student(s) have cells on two tabs that disagree. Upload asks "
                                                   "which is right for each; the build uses neither until you choose.")
    assert groups["sheet_disagree"]["level"] == "warn"


def test_group_warnings_name_unread_cells_in_plain_words():
    warnings = ["Students tab: 2 cell(s) could not be read (rows 5 and 9). Upload asks about each one.",
                "90711 exemptions: 1 cell(s) could not be read (row 3). Upload asks about each one."]
    [g] = group_warnings([], warnings)
    assert g["type"] == "unreadable_cell" and g["level"] == "warn"
    assert g["message"] == ("3 cell(s) on the Master sheet could not be read. Upload lists each one by tab, row and "
                            "student under Questions about the exemptions sheet.")


def test_a_tab_named_for_no_course_keeps_its_warning_and_asks():
    bundle = _bundle([_student("test001")], [["test001", "S", "T", "MSPPM", "EXEMPT"]], tab_name="Placements")
    assert any("EXEMPT on a tab named for no course; not applied (name the tab for its course, e.g. '90711 "
               "exemptions')" in w for w in bundle.report.warnings)
    [q] = bundle.sheet_questions
    assert q["cells"][0]["why"] == "no_course" and [o["id"] for o in q["options"]] == ["not_listed"]


def test_two_cells_of_one_sheet_in_one_requirement_are_both_kept_as_before():
    cells = [SheetCell("test001", "Students", 2, "90-711", CellRead("placement", "90-711", "A"), "90711 A"),
             SheetCell("test001", "Students", 2, "90-777", CellRead("placement", "90-777", "A1"), "90777 A1")]
    placements, ex_rows, questions, warnings, kept = merge_sheet_cells(cells, [list(STATS)])
    assert placements == {"test001": {"course_90-711": "90-711", "course_90-777": "90-777"}}
    assert (ex_rows, questions, warnings, len(kept)) == ([], [], [], 2)


def test_two_rows_of_one_tab_that_disagree_are_asked_and_neither_is_used():
    # 2026-11-20 review: the first row used to win with only a "kept first" warning
    cells = [SheetCell("test001", "90711 exemptions", 3, "90-711", CellRead("exempt", "90-711"), "Exempt"),
             SheetCell("test001", "90711 exemptions", 9, "90-711", CellRead("placement", "90-777"), "90777")]
    placements, ex_rows, questions, warnings, kept = merge_sheet_cells(cells, [list(STATS)])
    assert (placements, ex_rows, kept) == ({}, [], [])
    [q] = questions
    assert q["kind"] == "disagree" and [o["id"] for o in q["options"]] == ["exempt", "instead:90-711:90-777"]
    assert [(c["sheet"], c["row"]) for c in q["cells"]] == [("90711 exemptions", 3), ("90711 exemptions", 9)]
    assert ("test001: 90711 exemptions row 3 and 90711 exemptions row 9 disagree about 90-707, 90-711, 90-777. Upload "
            "asks which is right; the build uses neither until you choose.") in warnings
    # two rows that agree are not asked
    same = [cells[0], SheetCell("test001", "90711 exemptions", 9, "90-711", CellRead("exempt", "90-711"), "Waived")]
    placements, ex_rows, questions, _w, _k = merge_sheet_cells(same, [list(STATS)])
    assert placements == {"test001": {"course_90-711": "EXEMPT"}} and questions == []


def test_the_tab_note_no_longer_says_chosen_format():
    assert "chosen format" not in EXEMPTION_TAB_NOTE
    assert "Everyone listed is exempt" in EXEMPTION_TAB_NOTE


def test_identity_only_exemption_roster_does_not_infer_a_blank_exam_result():
    headers = ["Andrew ID", "Last", "First"]
    workbook = _xlsx({
        "95796 exemptions": [
            headers, ["test001", "Fictional", "One"], [None, "Missing", "ID"],
            ["test003", "Fictional", "Three", "95-999"],
        ],
        "95703 exemptions": [headers + ["exempt/placement"], ["test001", "Fictional", "One", None]],
        "90711 exam": [headers, ["test002", "Fictional", "Two"]],
    })
    cells = []
    placements, _ = parse_master_placement_tabs(workbook, cells=cells)
    assert placements == {"test001": {"course_95-796": "EXEMPT"}}
    assert [cell.read.kind for cell in cells] == ["exempt", "unreadable", "unreadable", "unreadable"]
    assert [cell.read.why for cell in cells[1:]] == ["words", "blank", "blank"]


def test_an_exempt_cell_naming_another_course_of_the_cell_is_an_exemption_from_that_course():
    """Review, 2026-11-21 (the owner: read whatever course number is given): "Exempt from 90-707" on the 90711 tab, or
    "Exempt 90707" under the Students tab's 90711 column, is an exemption from 90-707, the course it names, never from
    90-711. Under "Just the named course" the student then moves to 90-711 or 90-777, never into 90-707. Two sources
    that both name 90-707 give one exemption, with no second one from 90-711."""
    tab = _bundle([_student("test005")], [["test005", "S", "T", "MSPPM", "Exempt from 90-707"]])
    assert tab.sheet_questions == []
    assert tab.placements["test005"] == {"course_90-707": "EXEMPT"}
    assert tab.exemptions.to_dict("records") == [{"andrew_id": "test005", "course": "90-707"}]
    column = _bundle([_student("test005", s711="Exempt 90707")])
    assert column.placements["test005"] == {"course_90-707": "EXEMPT"}
    both = _bundle([_student("test005", s707="Exempt")], [["test005", "S", "T", "MSPPM", "Exempt from 90-707"]])
    assert both.sheet_questions == []
    assert both.exemptions.to_dict("records") == [{"andrew_id": "test005", "course": "90-707"}]
    # a plain Exempt on the 90711 tab is still an exemption from 90-711
    plain = _bundle([_student("test005")], [["test005", "S", "T", "MSPPM", "Exempt"]])
    assert plain.placements["test005"] == {"course_90-711": "EXEMPT"}


def test_the_exempt_answer_names_the_course_it_marks_for_a_requirement_of_several_courses():
    """Review, 2026-11-21: for a requirement of several courses the "exempt" answer on Upload names the course it marks
    exempt ("Exempt from 90-707"), since the Build page's answer for the cell then decides whether the student takes
    another of its courses; "Exempt from Statistics" read as no Statistics course. A one-course requirement keeps its
    name."""
    b = _bundle([_student("test011")], [["test011", "S", "T", "MSPPM", "Exempt?"]], tab_name="90707 exemptions")
    [q] = b.sheet_questions
    assert q["options"][0] == {"id": "exempt", "label": "Exempt from 90-707"}
    # a disagreement: the exempt cell names 90-707 on the 90711 tab, the Students tab places in 90-711
    d = _bundle([_student("test001", s711="90711 A")], [["test001", "S", "T", "MSPPM", "Exempt from 90-707"]])
    [q] = d.sheet_questions
    assert q["kind"] == "disagree" and {"id": "exempt", "label": "Exempt from 90-707"} in q["options"]
    one = _bundle([_student("test007", db="see note")])
    [q] = one.sheet_questions
    assert q["options"][0] == {"id": "exempt", "label": "Exempt from 95-703"}
