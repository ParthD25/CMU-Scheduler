"""Round 9: one units formula, units + freed - target (metrics.units_vs_target; the browser's twin is
src/lib/units.ts). An exemption's units count toward the target, so the pre-flight no longer skips students with
exemptions. Synthetic data only."""
from __future__ import annotations

import pytest

from scheduler.metrics import student_report, units_vs_target
from scheduler.models import Dataset, Meeting, Program, Schedule, Section, Student
from scheduler.webapi import dataset_to_json, dispatch, schedule_to_json


@pytest.mark.parametrize("units,freed,target,want", [
    (36, 0, 48, -12), (36, 12, 48, 0), (48, 0, 48, 0), (50, 6, 48, 8), (36, 0, 0, None), (36, 0, None, None),
])
def test_units_vs_target(units, freed, target, want):
    assert units_vs_target(units, freed, target) == want


def units_dataset() -> tuple[Dataset, Schedule]:
    mw = [Meeting("MW", 570, 650)]
    tr = [Meeting("TR", 570, 650)]
    secs = {s.key: s for s in (Section("90-701", "A", "Synthetic", 12, "F", mw, 0),
                                Section("90-702", "A", "Synthetic", 12, "F", tr, 0),
                                Section("90-702", "B", "Synthetic", 9, "F", mw, 0))}
    students = {a: Student(a, "P") for a in ("stu001", "stu002", "stu003")}
    ds = Dataset(secs, students, {"P": Program("P", ["90-701", "90-702"], 24, 0)},
                 {"stu002": {"90-702"}, "stu003": {"90-702"}})
    sch = Schedule()
    sch.assignments[("stu001", "90-701")] = "90-701 A"  # 12 of 24: below by 12
    sch.assignments[("stu002", "90-701")] = "90-701 A"  # 12 + 12 freed (90-702 A, the first section): meets it
    return ds, sch  # stu003: 0 + 12 freed: below by 12, with an exemption


def test_student_report_counts_freed_units():
    ds, sch = units_dataset()
    rep = student_report(ds, sch).set_index("andrew_id")
    assert rep["units_vs_target"].to_dict() == {"stu001": -12, "stu002": 0, "stu003": -12}
    assert rep.loc["stu002", "freed_units_from_exemptions"] == 12


def test_preflight_checks_students_with_exemptions_too():
    ds, sch = units_dataset()
    assignments, unplaced = schedule_to_json(sch)
    run = {"term": "Fall 2027", "number": 1, "status": "draft", "practice": False, "data_mode": "synthetic"}
    out = dispatch({"op": "export", "dataset": dataset_to_json(ds), "assignments": assignments, "unplaced": unplaced,
                    "settings": {}, "run": run})
    check = next(c for c in out["preflight"]["checks"] if c["id"] == "unit_target")
    assert check["status"] == "warn"
    assert check["detail"] == "2 student(s) below their core unit target (exemptions count toward it): stu001, stu003"


def test_advisor_workbook_flags_students_below_the_target():
    import io

    from openpyxl import load_workbook

    from scheduler.exports import BELOW_TARGET_FILL, program_workbook

    ds, sch = units_dataset()
    wb = load_workbook(io.BytesIO(program_workbook(ds, sch, "P", stamp=["Fall 2027 · Run #1 (draft)"])))
    cover = [r[0] for r in wb["Cover"].iter_rows(values_only=True)]
    assert "2 student(s) below the unit target — see 'Units & flags'" in cover
    ws = wb["Units & flags"]
    header = [c.value for c in ws[1]]
    col = header.index("Below target")
    rows = {r[0].value: (r[col].value or "", r[0].fill.fgColor.rgb) for r in ws.iter_rows(min_row=2)}
    assert {k: v[0] for k, v in rows.items()} == {"stu001": "Below by 12", "stu002": "", "stu003": "Below by 12"}
    assert rows["stu001"][1].endswith(BELOW_TARGET_FILL) and rows["stu003"][1].endswith(BELOW_TARGET_FILL)
    assert not rows["stu002"][1].endswith(BELOW_TARGET_FILL)

    # no target on file: no column, no Cover line
    ds.programs["P"].core_unit_target = 0
    wb = load_workbook(io.BytesIO(program_workbook(ds, sch, "P", stamp=["Fall 2027 · Run #1 (draft)"])))
    assert "Below target" not in [c.value for c in wb["Units & flags"][1]]
    assert not any("below the unit target" in str(r[0]) for r in wb["Cover"].iter_rows(values_only=True))
