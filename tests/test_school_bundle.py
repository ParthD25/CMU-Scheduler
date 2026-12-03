"""School workbook parsers: preserve reviews, expose OR/alternatives, never invent cores."""
from __future__ import annotations

import os
from pathlib import Path

import pytest

from scheduler.ingest import load_sections, ImportReport
from scheduler.school_bundle import load_school_bundle, parse_curriculum_map
from scheduler.webapi import PayloadError, dispatch

_ROOT = Path(__file__).resolve().parents[1]
# 2026-10-31: SCHOOL_ACCEPTANCE_DIR names a copy kept elsewhere (a mapped drive), read in place, never copied in
_CANDIDATES = [
    *([Path(os.environ["SCHOOL_ACCEPTANCE_DIR"]) / "filled", Path(os.environ["SCHOOL_ACCEPTANCE_DIR"])] if os.environ.get("SCHOOL_ACCEPTANCE_DIR") else []),
    _ROOT / "real_data" / "school-acceptance-20261013",
    _ROOT / "real_data" / "school-acceptance-20261011-v2",
    Path.home() / "Downloads" / "95891 Project" / "filled",  # the filled copy; the folder above holds the blank templates
    Path.home() / "Downloads" / "95891 Project",
]


@pytest.fixture(scope="module")
def school_dir():
    for folder in _CANDIDATES:
        if (folder / "Conflict Sheets.xlsx").exists():
            return folder
    pytest.skip("school acceptance copy not present locally")


def test_conflict_sheets_preserve_reviews_and_sections(school_dir, tmp_path):
    bundle = load_school_bundle(conflict_sheets=school_dir / "Conflict Sheets.xlsx")
    assert bundle.report.ok, bundle.report.errors
    assert len(bundle.sections) >= 100
    # Review sessions (any track tab) become second meeting rows for the same course+section.
    dup = bundle.sections.groupby(["course", "section"]).size()
    assert (dup > 1).any(), "expected review meetings as extra rows for some sections"
    # Round-trip through the normal sections loader.
    path = tmp_path / "sections.csv"
    bundle.sections.to_csv(path, index=False)
    report = ImportReport()
    secs = load_sections(path, report)
    assert report.ok, report.errors
    assert any(len(s.meetings) > 1 for s in secs.values())


def test_curriculum_does_not_require_all_alternatives(school_dir):
    programs, choices = parse_curriculum_map(school_dir / "Curriculum map.xlsx")
    assert not programs.empty
    assert choices, "expected unresolved multi-course choices"
    # A known alternative set must appear as a choice, not as multiple required cores for one slot.
    econ = [c for c in choices if "90-710" in c.courses and "90-709" in c.courses]
    assert econ
    # Curriculum layout is the same for every track: a single course in parentheses is a
    # definite core even if that program has zero students in this Master cohort (e.g. BIDA).
    bida = set(programs.loc[programs["program"] == "BIDA", "course"])
    assert "95-703" in bida
    # Alternatives must not both be forced cores solely from the OR cell.
    assert not ({"90-710", "90-709"} <= bida)
    mism = set(programs.loc[programs["program"] == "MISM", "course"])
    assert "95-703" in mism  # same header/cell pattern as BIDA


def test_school_bundle_cli_files(school_dir, tmp_path):
    bundle = load_school_bundle(
        conflict_sheets=school_dir / "Conflict Sheets.xlsx",
        curriculum_map=school_dir / "Curriculum map.xlsx",
        room_capacity=school_dir / "Room capacity.xlsx",
        master_sheet=school_dir / "Master sheet.xlsx",
    )
    assert bundle.report.ok or bundle.sections is not None
    assert not bundle.rooms.empty
    assert bundle.summary()["unresolved_choices"] >= 1
    assert bundle.or_groups  # Conflict Sheets carry OR labels
    assert len(bundle.students) >= 600
    assert len(bundle.exemptions) >= 100
    # Track codes map into curriculum program buckets (MISMBI → BIDA, MISM16 → MISM).
    # Student rows keep the raw code; the derived map / counts use the program name.
    assert bundle.program_map.get("MISMBI") == "BIDA" or "BIDA" in bundle.students_by_program
    assert "BIDA" in bundle.students_by_program or "MISMBI" in set(bundle.students["program"])
    assert "MISM" in bundle.students_by_program or "MISM16" in set(bundle.students["program"])
    if bundle.unknown_tracks:
        assert all(bundle.program_map.get(c) == "" for c in bundle.unknown_tracks)


def test_op_school_bundle_requires_file():
    with pytest.raises(PayloadError):
        dispatch({"op": "school_bundle", "files": {}})


def test_op_school_bundle_roundtrip(school_dir):
    import base64

    raw = (school_dir / "Conflict Sheets.xlsx").read_bytes()
    out = dispatch(
        {
            "op": "school_bundle",
            "files": {
                "conflict_sheets": {
                    "name": "Conflict Sheets.xlsx",
                    "data": base64.b64encode(raw).decode(),
                }
            },
        }
    )
    assert out["ok"]
    assert "course,section" in out["sections_csv"]
    assert out["summary"]["sections"] > 0


def _core_keys_by_tab(src) -> dict[str, set[str]]:
    """Visible program tabs (Course No + Section headers) -> the `course section` keys they list."""
    from openpyxl import load_workbook

    wb = load_workbook(src, data_only=True, read_only=True)
    out: dict[str, set[str]] = {}
    for ws in wb.worksheets:
        if ws.sheet_state != "visible":
            continue
        rows = ws.iter_rows(values_only=True)
        header = [str(c or "").strip().lower() for c in next(rows, ())]
        if "course no" not in header or "section" not in header:
            continue
        ci, si = header.index("course no"), header.index("section")
        out[ws.title] = {f"{str(r[ci]).strip()} {str(r[si]).strip().upper()}" for r in rows
                         if len(r) > max(ci, si) and r[ci] and r[si]}
    wb.close()
    return out


def test_conflict_sheets_import_export_reimport_identity(school_dir):
    """#111: the export of a dataset converted from the office's files carries exactly the office's tab names (AIM-16
    rides on the AIM tab, so 12 programs make 11 tabs), every program is reached again through the tab aliases, and
    each exported tab lists every core section its office tab listed (less the TBA ones, which have no meeting). Loose
    round trip: the export also lists a core course's sections the office put on another tab, never fewer."""
    import io

    from scheduler.exports import conflict_sheets_workbook
    from scheduler.ingest import load_programs
    from scheduler.models import Dataset
    from scheduler.program_aliases import alias_program, related_programs

    bundle = load_school_bundle(conflict_sheets=school_dir / "Conflict Sheets.xlsx",
                                curriculum_map=school_dir / "Curriculum map.xlsx")
    assert bundle.report.ok, bundle.report.errors
    report = ImportReport()
    programs = load_programs(io.StringIO(bundle.programs.to_csv(index=False)), report=report)
    sections = load_sections(io.StringIO(bundle.sections.to_csv(index=False)), report)
    assert report.ok, report.errors
    ds = Dataset(sections=sections, students={}, programs=programs, exemptions={})
    original = _core_keys_by_tab(school_dir / "Conflict Sheets.xlsx")
    exported = _core_keys_by_tab(io.BytesIO(conflict_sheets_workbook(ds)))
    assert set(exported) == set(original) and len(original) < len(programs)
    assert {p for tab in exported for p in related_programs(alias_program(tab))} == set(programs)
    tba = set(bundle.tba_sections)
    for tab, keys in original.items():
        cores = {c for p in related_programs(alias_program(tab)) for c in programs[p].core_courses}
        assert {k for k in keys if k.split()[0] in cores} - tba <= exported[tab], tab
        assert all(k.split()[0] in cores for k in exported[tab]), tab
    # the export goes back through the importer: each program gets its office tab again, and every core section the
    # office listed (less TBA) is read again
    from scheduler.school_bundle import parse_conflict_sheets

    tabs: dict[str, str] = {}
    secs2, *_ = parse_conflict_sheets(io.BytesIO(conflict_sheets_workbook(ds)), tabs=tabs)
    assert tabs == {p: programs[p].sheet for p in programs}
    again = {f"{r.course} {r.section}" for r in secs2.itertuples()}
    for tab, keys in original.items():
        cores = {c for p in related_programs(alias_program(tab)) for c in programs[p].core_courses}
        assert {k for k in keys if k.split()[0] in cores} - tba <= again, tab
