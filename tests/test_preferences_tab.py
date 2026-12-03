"""The Master sheet's preferences tabs (2026-11-20, the build plan 4): a tab whose name contains "preference" is read
with the same cell reader as the exemptions tabs, never as an exemptions tab, and each row is used only when no
exemption, no placement and no question on Upload decides its requirement. Synthetic tabs added to the synthetic
workbooks only (fake ids test00N and zz999); the Set B fixture has no such tab, so nothing changes there.
"""
from __future__ import annotations

from io import BytesIO
from pathlib import Path

import openpyxl

from scheduler import school_synth
from scheduler.school_bundle import load_school_bundle

SETB = Path(__file__).parent / "fixtures" / "setb_f26"
HEADER = ["Andrew ID", "Last", "First", "Degree Program Track Code", "Preference"]


def _master(extra_tabs: dict[str, list[list]] | None = None, hidden: dict[str, list[list]] | None = None) -> bytes:
    wb = openpyxl.load_workbook(BytesIO(school_synth.workbooks_as_bytes(n_students=24)["master_sheet"]))
    students = wb["Students"]
    header = [c.value for c in students[1]]
    col = header.index("90707\nStats") + 1
    for r in range(2, students.max_row + 1):
        if students.cell(r, 1).value == "test004":
            students.cell(r, col).value = None  # test004 has no stats placement
    for name, rows in (extra_tabs or {}).items():
        ws = wb.create_sheet(name)
        for row in rows:
            ws.append(row)
    for name, rows in (hidden or {}).items():
        ws = wb.create_sheet(name)
        for row in rows:
            ws.append(row)
        ws.sheet_state = "hidden"
    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _bundle(master: bytes):
    books = school_synth.workbooks_as_bytes(n_students=24)
    books["master_sheet"] = master
    return load_school_bundle(**{k: BytesIO(v) for k, v in books.items()})


TABS = {
    "Statistics preferences": [
        HEADER,
        ["test004", "Student", "Test 004", "MS", "90-711 B"],
        ["test016", "Student", "Test 016", "MS", "90-711"],
        ["test001", "Student", "Test 001", "MISMBI", "90-707"],
        ["test003", "Student", "Test 003", "MSAISM16", "90-707"],
        ["zz999", "Nobody", "X", "MS", "90-707"],
        ["test004", "Student", "Test 004", "MS", "90-711 B"],
        ["test010", "Student", "Test 010", "MSAISM", "90-707"],
        ["", "", "", "", "90-707"],
        ["test011", "Student", "Test 011", "MPM  PT", ""],
    ],
    "95-710 Preferences": [
        ["Andrew ID", "Last", "First", "Degree Program Track Code", "exempt/placement"],
        ["test005", "Student", "Test 005", "MS-DA", "exempt"],
    ],
    "Preferences (old)": [["Student", "Wish"], ["test007", "90-707"]],
    "90711 preferences": [
        HEADER,
        ["test010", "Student", "Test 010", "MSAISM", "90-777"],
        ["test006", "Student", "Test 006", "MSISPM", "maybe 90-707?"],
    ],
    "94700 preferences": [HEADER, ["TEST002@andrew.cmu.edu", "Student", "Test 002", "MISM16", "94-700 Z9"]],
}
HIDDEN = {"Hidden preferences": [HEADER, ["test009", "Student", "Test 009", "MAM", "90-707"]]}


def _notes(b) -> dict[tuple[str, str, int], dict]:
    return {(n["andrew_id"], n["sheet"], n["row"]): n for n in b.preference_notes}


def test_the_preferences_tabs_are_read_and_each_row_not_used_says_why():
    b = _bundle(_master(TABS, HIDDEN))
    notes = _notes(b)
    assert b.preferences == {"test004": ["90-711 B"]}
    stats = "Statistics preferences"
    assert notes[("test004", stats, 2)]["why"] == "used"
    assert ("test004", stats, 7) not in notes  # the same value again: stored once, and not a note
    # review (2026-11-21): test016 (MSPPM) is exempt from 90-777 only and placed in 90-707 on the Students tab, so the
    # placement decides the requirement; test001 (BIDA) is exempt from 90-711, which no cell of BIDA's lists
    assert (notes[("test016", stats, 3)]["why"], notes[("test016", stats, 3)]["placed"]) == ("placed", "90-707")
    assert notes[("test001", stats, 4)]["why"] == "exempt"
    placed = notes[("test003", stats, 5)]
    assert (placed["why"], placed["where"], placed["placed"]) == ("placed", "90711 exemptions row 3", "90-711")
    assert notes[("zz999", stats, 6)]["why"] == "unknown_student"
    # one student, one requirement, two different values on two tabs: neither is used
    assert notes[("test010", stats, 8)]["why"] == "two_values"
    assert notes[("test010", "90711 preferences", 2)]["why"] == "two_values"
    assert notes[("test010", stats, 8)]["other_row"] == 2
    assert notes[("test010", stats, 8)]["other_sheet"] == "90711 preferences"
    assert (notes[("test010", "90711 preferences", 2)]["other_sheet"], notes[("test010", "90711 preferences", 2)]["other_row"]) == (stats, 8)
    assert "test010" not in b.preferences
    exempt_word = notes[("test005", "95-710 Preferences", 2)]
    assert exempt_word["why"] == "is_exempt_word"
    unreadable = notes[("test006", "90711 preferences", 3)]
    assert (unreadable["why"], unreadable["cell_why"]) == ("unreadable", "question")
    assert notes[("test002", "94700 preferences", 2)]["why"] == "no_section"
    # a blank Andrew ID or a blank value gives nothing; a hidden tab is never read nor named
    assert not any(n["row"] in (9, 10) and n["sheet"] == stats for n in b.preference_notes)
    assert not any(n["sheet"] == "Hidden preferences" for n in b.preference_notes)
    assert b.preference_tabs_not_read == [{"sheet": "Preferences (old)", "why": "no_id"}]
    assert "Hidden preferences" not in b.preference_tabs and "Preferences (old)" not in b.preference_tabs
    assert set(b.preference_tabs) == {stats, "95-710 Preferences", "90711 preferences", "94700 preferences"}
    # no cell text in any note
    assert not any("maybe" in str(v) for n in b.preference_notes for v in n.values())
    s = b.summary()
    assert s["preferences"] == 1
    assert s["preferences_not_used"] == sum(n["why"] != "used" for n in b.preference_notes) == 9
    extras = b.response_extras()
    assert extras["preferences"] == {"test004": ["90-711 B"]}
    assert len(extras["preference_notes"]) == len(b.preference_notes)


def test_a_preferences_tab_is_never_an_exemptions_tab_and_changes_no_other_rule():
    with_tabs = _bundle(_master(TABS))  # (a hidden tab adds its own "hidden tab skipped" line, as any hidden tab does)
    without = _bundle(_master())
    assert with_tabs.placements == without.placements
    assert "course_95-710" not in with_tabs.placements.get("test005", {})
    assert with_tabs.exemptions.equals(without.exemptions)
    assert not ((with_tabs.exemptions["andrew_id"] == "test005") & (with_tabs.exemptions["course"] == "95-710")).any()
    assert with_tabs.sheet_questions == without.sheet_questions
    assert with_tabs.report.warnings == without.report.warnings
    assert without.preferences == {} and without.preference_notes == [] and without.preference_tabs == []


def test_a_tab_with_no_value_column_is_named_as_not_read():
    b = _bundle(_master({"Preferences": [["Andrew ID", "Last", "First", "Notes", "Other"], ["test004", "S", "T", "x", "y"]]}))
    assert b.preference_tabs_not_read == [{"sheet": "Preferences", "why": "no_value"}]
    assert b.preferences == {}


def test_a_question_on_upload_comes_first():
    # test006's 90711 exemptions cell is unreadable, so Upload asks about the stats requirement: the preference waits
    master = _master({
        "Stats preferences": [HEADER, ["test006", "Student", "Test 006", "MSISPM", "90-707"]],
    })
    wb = openpyxl.load_workbook(BytesIO(master))
    wb["90711 exemptions"].append(["test006", "Student", "Test 006", "MSISPM", "see note"])
    buf = BytesIO()
    wb.save(buf)
    b = _bundle(buf.getvalue())
    assert any(q["andrew_id"] == "test006" for q in b.sheet_questions)
    assert [n["why"] for n in b.preference_notes if n["andrew_id"] == "test006"] == ["asked"]
    assert "test006" not in b.preferences


def _first_only_master(pref: str) -> bytes:
    """test018 (MSISPM, Statistics (90-707; 90-711; 90-777)) marked exempt from 90-707 on a 90707 exemptions tab, with
    no stats cell on the Students tab, preferring `pref` on a Statistics preferences tab."""
    wb = openpyxl.load_workbook(BytesIO(school_synth.workbooks_as_bytes(n_students=24)["master_sheet"]))
    students = wb["Students"]
    header = [c.value for c in students[1]]
    for r in range(2, students.max_row + 1):
        if students.cell(r, 1).value == "test018":
            for name in ("90711\nStats w/R", "90707\nStats", "90777\nInter\nStats"):
                students.cell(r, header.index(name) + 1).value = None
    tab = wb.create_sheet("90707 exemptions")
    tab.append(["Andrew ID", "Last", "First", "Degree Program Track Code", "exempt/placement"])
    tab.append(["test018", "Student", "Test 018", "MSISPM", "Exempt"])
    prefs = wb.create_sheet("Statistics preferences")
    prefs.append(HEADER)
    prefs.append(["test018", "Student", "Test 018", "MSISPM", pref])
    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()


def test_a_student_exempt_from_one_course_of_the_cell_keeps_a_preference_for_another():
    """Review, 2026-11-21 (the owner's model, point 4): test018 is marked exempt from 90-707 and prefers 90-777. The
    preference is kept (why "if_moved"): under "Just the named course" the build tries 90-777 first, under "All of
    them" the cell is waived and the preference is not used. A preference for the exempt course itself is still not
    used. Through the convert, the check and the engine, as the browser builds."""
    import json

    from scheduler.engine import Settings, run
    from scheduler.models import EXEMPT_FIRST_ONLY, EXEMPT_WHOLE, exempt_rule_key
    from scheduler.webapi import dataset_from_json, dispatch

    b = _bundle(_first_only_master("90-777"))
    [note] = [n for n in b.preference_notes if n["andrew_id"] == "test018"]
    assert note["why"] == "if_moved" and b.preferences == {"test018": ["90-777"]}
    assert b.summary()["preferences_not_used"] == 0
    exempt = _bundle(_first_only_master("90-707"))
    assert [n["why"] for n in exempt.preference_notes if n["andrew_id"] == "test018"] == ["exempt"]
    assert "test018" not in exempt.preferences
    # the build: the convert op, then the check with the convert's preferences (as prepare.ts sends them), then the engine
    import base64
    import importlib.util

    spec = importlib.util.spec_from_file_location(
        "compare_fill_by_seats", Path(__file__).parents[1] / "scripts" / "compare_fill_by_seats.py")
    browser = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(browser)  # the browser's program mapping, in Python
    books = school_synth.workbooks_as_bytes(n_students=24)
    books["master_sheet"] = _first_only_master("90-777")
    bundle = dispatch({"op": "school_bundle",
                       "files": {k: {"name": f"{k}.xlsx", "data": base64.b64encode(v).decode()} for k, v in books.items()}})
    assert bundle["ok"], bundle["errors"][:3]
    assert bundle["preferences"] == {"test018": ["90-777"]}
    files = {kind: {"name": f"{kind}.csv", "data": base64.b64encode(text.encode()).decode()} for kind, text in (
        ("sections", bundle["sections_csv"]), ("programs", bundle["programs_csv"]), ("exemptions", bundle["exemptions_csv"]),
        ("students", browser.apply_program_map(bundle["students_csv"], bundle.get("program_map") or {})))}
    checked = dispatch({"op": "validate", "files": files, "placements": bundle["placements"],
                        "placement_groups": bundle["placement_groups"], "preferences": bundle["preferences"]})
    assert checked["ok"], checked["errors"][:3]
    ds = dataset_from_json(json.loads(json.dumps(checked["dataset"])))
    [g] = [g for g in ds.groups_for("MSISPM") if "90-707" in g.courses]
    held = lambda sch: {c for (a, c) in sch.assignments if a == "test018"} & set(g.courses)  # noqa: E731
    ds.exempt_rules = {exempt_rule_key("MSISPM", g.courses): EXEMPT_FIRST_ONLY}
    assert ds.group_state("test018", g) == ("remaining", "")
    assert held(run(ds, Settings(use_preferences=True))) == {"90-777"}
    ds.exempt_rules = {exempt_rule_key("MSISPM", g.courses): EXEMPT_WHOLE}
    assert held(run(ds, Settings(use_preferences=True))) == set()


def test_the_set_b_fixture_has_no_preferences_tab_so_no_row_changes():
    files = {
        "conflict_sheets": SETB / "Conflict_Sheets_F26.xlsx",
        "curriculum_map": SETB / "Curriculum_Map_F26.xlsx",
        "room_capacity": SETB / "Room_Capacity_F26.xlsx",
        "master_sheet": SETB / "Master_F26_synthetic_SetB.xlsx",
    }
    b = load_school_bundle(**{k: BytesIO(p.read_bytes()) for k, p in files.items()})
    assert b.preferences == {} and b.preference_notes == [] and b.preference_tabs == []
    assert b.preference_tabs_not_read == []
    assert b.summary()["preferences"] == 0 and b.summary()["preferences_not_used"] == 0


def test_a_tab_whose_only_other_column_is_an_email_is_named_as_not_read():
    from scheduler.preferences import parse_preference_tabs

    rows, not_read, read = parse_preference_tabs({"Preferences": [["Andrew ID", "Name", "Email"], ["s1", "x", "s1@x.edu"]]})
    assert (rows, read) == ([], [])
    assert not_read == [{"sheet": "Preferences", "why": "no_value"}]
    # a column with no preference word is still read when its cells read as courses
    rows, not_read, _ = parse_preference_tabs({"Preferences": [["Andrew ID", "Name", "Stats"], ["s1", "x", "90-711"]]})
    assert not_read == [] and [r.read.course for r in rows] == ["90-711"]


def test_a_tab_whose_first_row_is_blank_is_named_as_not_read():
    from scheduler.preferences import parse_preference_tabs

    rows, not_read, read = parse_preference_tabs(
        {"Statistics preferences": [[None, None], ["Andrew ID", "Preference"], ["s1", "90-711"]]})
    assert (rows, read) == ([], [])
    assert not_read == [{"sheet": "Statistics preferences", "why": "no_id"}]
    # a tab with no filled cell at all has nothing to read
    assert parse_preference_tabs({"Preferences": [[None, None], [None]]}) == ([], [], [])
