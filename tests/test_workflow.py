import io
import zipfile

import pandas as pd
import pytest

from scheduler import assistant
from scheduler.cli import main as cli_main
from scheduler.engine import run
from scheduler.exports import (
    CONFLICT_SHEETS_REGENERATED,
    assignments_frame,
    conflict_sheets_workbook,
    export_bundle,
    import_assignments,
    program_workbook,
    s3_rosters_text,
    s3_rosters_workbook,
    schedule_workbook,
)
from scheduler.history import History
from scheduler.overrides import apply_move, preview_move, set_lock, validate_schedule
from scheduler.privacy import anonymize_frame, check_password, is_pii, pseudonym


@pytest.fixture
def ran(sample_ds):
    return sample_ds, run(sample_ds)


def test_preview_and_apply_move(ran):
    ds, sch = ran
    aid = next(a for a, s in ds.students.items() if s.program == "BIDA")
    cur = sch.assignments[(aid, "95-891")]
    for target in ds.sections_for("95-891"):
        if target.key == cur:
            continue
        pv = preview_move(ds, sch, aid, "95-891", target.key)
        if pv.ok:
            apply_move(ds, sch, aid, "95-891", target.key)
            assert sch.assignments[(aid, "95-891")] == target.key
            assert (aid, "95-891") in sch.locked
        else:
            with pytest.raises(ValueError):
                apply_move(ds, sch, aid, "95-891", target.key)
    with pytest.raises(ValueError):
        preview_move(ds, sch, aid, "95-891", "95-703 A")  # wrong course


def test_lock_unlock(ran):
    ds, sch = ran
    key = next(iter(sch.assignments))
    set_lock(sch, *key, True)
    assert key in sch.locked
    set_lock(sch, *key, False)
    assert key not in sch.locked


def test_s3_exports(ran):
    ds, sch = ran
    text = s3_rosters_text(ds, sch)
    assert "### 95-891 A" in text
    wb = pd.read_excel(io.BytesIO(s3_rosters_workbook(ds, sch)), sheet_name=None)
    assert "Index" in wb and "95-891 A" in wb
    assert wb["Index"]["students"].sum() == len(sch.assignments)


def test_program_workbook(ran):
    ds, sch = ran
    wb = pd.read_excel(io.BytesIO(program_workbook(ds, sch, "BIDA")), sheet_name=None)
    assert {"Timetable", "Details", "Units & flags", "Needs attention", "Section loads", "Contacts"} <= set(wb)
    assert set(wb["Details"]["program"]) == {"BIDA"}
    assert "bida-director@example.edu" in wb["Contacts"]["value"].tolist()


def test_conflict_sheets_workbook(ran):
    ds, _sch = ran
    from openpyxl import load_workbook

    wb = load_workbook(io.BytesIO(conflict_sheets_workbook(ds)))
    assert "BIDA" in wb.sheetnames and "MISM" in wb.sheetnames
    bida = wb["BIDA"]
    headers = [bida.cell(1, c).value for c in range(2, 12)]
    assert headers[0] == "Course No" and headers[-1] == "Review End Time"
    assert bida.cell(2, 2).value  # at least one core section row
    # Overlapping sections share a non-empty fill on the course cell when a cluster exists.
    fills = {bida.cell(r, 2).fill.fgColor.rgb for r in range(2, bida.max_row + 1) if bida.cell(r, 2).value}
    assert fills  # rows present; color may be theme/default or conflict palette


def test_conflict_sheets_tabs_use_the_office_names(ran):
    """#111: a tab is named by Program.sheet; programs sharing a tab share one worksheet (the union of their core
    sections, no duplicate key); Excel's 31-character cut and a duplicate after it are written on the Cover. Fails
    before: tabs were program codes and _safe_sheet cut silently."""
    import copy
    from openpyxl import load_workbook
    from scheduler.models import Program

    ds = copy.deepcopy(ran[0])
    rows = lambda ws: [ws.cell(r, 2).value + " " + ws.cell(r, 3).value for r in range(2, ws.max_row + 1)]  # noqa: E731
    ds.programs["BIDA"].sheet = "BIDA Office Tab"
    wb = load_workbook(io.BytesIO(conflict_sheets_workbook(ds)))
    assert "BIDA Office Tab" in wb.sheetnames and "BIDA" not in wb.sheetnames and "MISM" in wb.sheetnames
    only_bida = rows(wb["BIDA Office Tab"])
    ds.programs["MISM"].sheet = "BIDA Office Tab"
    wb = load_workbook(io.BytesIO(conflict_sheets_workbook(ds)))
    assert "MISM" not in wb.sheetnames
    merged = rows(wb["BIDA Office Tab"])
    cores = set(ds.programs["BIDA"].core_courses) | set(ds.programs["MISM"].core_courses)
    assert len(merged) == len(set(merged)) == sum(1 for s in ds.sections.values() if s.course in cores)
    assert set(only_bida) < set(merged) and merged == sorted(merged)
    cover = lambda wb: [wb["Cover"].cell(r, 1).value for r in range(1, wb["Cover"].max_row + 1)]  # noqa: E731
    assert cover(wb) == [CONFLICT_SHEETS_REGENERATED]
    # 40 characters -> 31, said on the Cover
    ds.programs["MISM"].sheet = "M" * 40
    wb = load_workbook(io.BytesIO(conflict_sheets_workbook(ds)))
    assert "M" * 31 in wb.sheetnames and cover(wb)[1].startswith("Tabs renamed for Excel") and "M" * 40 in cover(wb)[1]
    # two tabs alike after the cut: the later one gets " 2", said on the Cover
    ds.programs["BIDA"].sheet = "M" * 31 + "BIDA"
    wb = load_workbook(io.BytesIO(conflict_sheets_workbook(ds)))
    assert "M" * 31 in wb.sheetnames and "M" * 29 + " 2" in wb.sheetnames and "written as '" + "M" * 29 + " 2'" in cover(wb)[1]
    # names alike but for case, or an office tab named "Cover": " 2" and a Cover line (Excel ignores case)
    ds.programs["BIDA"].sheet, ds.programs["MISM"].sheet = "abc", "ABC"
    wb = load_workbook(io.BytesIO(conflict_sheets_workbook(ds)))
    assert "abc" in wb.sheetnames and "ABC 2" in wb.sheetnames and "'ABC' written as 'ABC 2'" in cover(wb)[1]
    ds.programs["BIDA"].sheet, ds.programs["MISM"].sheet = "cover", ""
    wb = load_workbook(io.BytesIO(conflict_sheets_workbook(ds)))
    assert "cover 2" in wb.sheetnames and "'cover' written as 'cover 2'" in cover(wb)[1]
    # a program named by its code equal to another program's office tab does not share that tab: it gets " 2"
    ds.programs["X"] = Program("X", core_courses=["95-703"])
    ds.programs["BIDA"].sheet = "X"
    wb = load_workbook(io.BytesIO(conflict_sheets_workbook(ds)))
    assert wb.sheetnames == ["Cover", "X", "MISM", "X 2"] and set(only_bida) == set(rows(wb["X"]))
    assert cover(wb)[1:] == ["Tabs renamed for Excel (31 characters, no two alike): 'X' written as 'X 2'"]


def test_roundtrip_import(ran, tmp_path):
    ds, sch = ran
    p = tmp_path / "schedule.xlsx"
    p.write_bytes(schedule_workbook(ds, sch))
    back, problems = import_assignments(p, ds)
    assert not problems
    assert back.assignments == sch.assignments
    assert validate_schedule(ds, back) == []

    df = assignments_frame(ds, sch)
    df.loc[0, "section"] = "ZZ"
    csv = tmp_path / "edited.csv"
    df.to_csv(csv, index=False)
    _, problems = import_assignments(csv, ds)
    assert any("unknown section" in p for p in problems)


def test_validate_detects_conflict(ran):
    ds, sch = ran
    aid = next(iter(ds.students))
    mine = sch.student_sections(aid)
    for course, key in mine.items():
        for other in ds.sections_for(course):
            if preview_move(ds, sch, aid, course, other.key).conflicts:
                # written straight into the schedule (2026-11-10: apply_move has no `force` any more), as a stored
                # past year or a hand-edited sheet could carry it
                sch.assignments[(aid, course)] = other.key
                assert any("conflicts with" in p for p in validate_schedule(ds, sch))
                return
    pytest.skip("no conflicting alternative for this student")


def test_export_bundle(ran, tmp_path):
    ds, sch = ran
    paths = export_bundle(ds, sch, tmp_path)
    names = {p.name for p in paths}
    assert {"schedule.xlsx", "s3_rosters.xlsx", "assignments.xlsx", "conflict_sheets.xlsx",
            "advisor_BIDA.xlsx", "advisor_MISM.xlsx", "all_exports.zip"} <= names
    assert "s3_rosters.txt" not in names and "assignments.csv" not in names
    assert len(zipfile.ZipFile(tmp_path / "all_exports.zip").namelist()) == len(paths) - 1


def test_history_save_load_diff_audit(ran, tmp_path):
    ds, sch = ran
    h = History(tmp_path / "h.db")
    rid = h.save_run(sch, "Fall 2027", "pilot", ["BIDA"], ds, {"seed": 7}, {"unplaced": 0})
    runs = h.list_runs("Fall 2027")
    assert runs[0]["id"] == rid and runs[0]["metrics"] == {"unplaced": 0} and runs[0]["inputs_hash"]
    loaded = h.load_run(rid)
    assert loaded.assignments == sch.assignments
    changed = loaded.copy()
    k = next(iter(changed.assignments))
    changed.assignments[k] = "X"
    assert len(History.diff(loaded, changed)) == 1
    h.log_edit("abc", "95-891", "95-891 A", "95-891 B", user="erin", term="Fall 2027", reason="S3 conflict")
    assert h.audit_log(andrew_id="abc")[0]["reason"] == "S3 conflict"
    with pytest.raises(KeyError):
        h.load_run(9999)
    h.delete_run(rid)
    assert h.list_runs() == []


def test_assistant(ran):
    ds, sch = ran
    aid = next(iter(ds.students))
    assert "summary" in assistant.ask("help", ds, sch).text
    assert aid in assistant.ask(f"schedule {aid}", ds, sch).text
    assert "fully placed" in assistant.ask("unplaced BIDA", ds, sch).text
    assert assistant.ask("sections 95891", ds, sch).table is not None
    assert "No time conflicts" in assistant.ask("any conflicts?", ds, sch).text
    assert "Preview" in assistant.ask(f"move {aid} {next(iter(sch.student_sections(aid)))} to A", ds, sch).text \
        or "not a section" in assistant.ask(f"move {aid} {next(iter(sch.student_sections(aid)))} to A", ds, sch).text
    assert assistant.ask("summary MISM", ds, sch).table is not None
    assert "didn't understand" in assistant.ask("what's the weather", ds, sch).text
    before = dict(sch.assignments)
    assistant.ask(f"move {aid} 95-703 to B", ds, sch)
    assert sch.assignments == before  # assistant never mutates


def test_privacy(monkeypatch):
    df = pd.DataFrame({"Andrew ID": ["abc1", "xyz2"], "Name": ["A B", "C D"], "Program": ["BIDA", "MISM"]})
    key = "a term secret of 16+"
    out = anonymize_frame(df, secret=key)
    assert "Name" not in out.columns
    assert out["Andrew ID"].tolist() == [pseudonym("abc1", key), pseudonym("xyz2", key)]
    assert pseudonym("ABC1 ", key) == pseudonym("abc1", key)
    monkeypatch.delenv("SCHEDULER_ANON_SECRET", raising=False)
    with pytest.raises(ValueError):
        anonymize_frame(df)
    with pytest.raises(ValueError, match="at least 16"):
        anonymize_frame(df, secret="short")
    assert all(map(is_pii, ("student_name", "legal_name", "personal_email", "birth_date", "dob", "phone_number")))
    assert not any(map(is_pii, ("andrew_id", "program", "course")))
    assert is_pii("gender")
    monkeypatch.delenv("SCHEDULER_PASSWORD", raising=False)
    assert check_password("")
    monkeypatch.setenv("SCHEDULER_PASSWORD", "s3cret")
    assert not check_password("nope") and check_password("s3cret")


def test_cli_end_to_end(sample_dir, tmp_path, capsys):
    out = tmp_path / "out"
    db = tmp_path / "h.db"
    assert cli_main(["run", "--data", str(sample_dir), "--out", str(out), "--term", "Fall 2027", "--db", str(db)]) == 0
    assert (out / "s3_rosters.xlsx").exists() and (out / "assignments.xlsx").exists()
    assert not (out / "s3_rosters.txt").exists() and not (out / "assignments.csv").exists()
    assert cli_main(["validate", str(out / "assignments.xlsx"), "--data", str(sample_dir)]) == 0
    assert cli_main(["run", "--data", str(sample_dir), "--out", str(out), "--programs", "BIDA",
                     "--base", str(out / "assignments.xlsx")]) == 0
    assert cli_main(["history", "--db", str(db)]) == 0
    assert "Fall 2027" in capsys.readouterr().out
