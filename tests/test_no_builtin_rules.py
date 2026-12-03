"""2026-11-05 (the owner's rule: every term is read from its own files). Nothing in the engine freezes a course or
program rule in code: no built-in choice groups (KNOWN_PLACEMENT_GROUPS is gone and no fallback re-creates it), no
course list, no program set outside the alias table. A dataset stored before the change (one EXEMPT under the group's
id, every sibling listed as exempt) still reads, is flagged on the next build, and is never silently wrong. Twin of
src/lib/no-builtin-rules.test.mjs. Synthetic ids and programs only."""
from __future__ import annotations

import io
import re
from pathlib import Path

from openpyxl import Workbook

from scheduler.engine import run
from scheduler.ingest import placement_impact, validate_dataset
from scheduler.metrics import student_report
from scheduler.models import COURSE_MARK, Dataset, Meeting, PlacementGroup, Program, Section, Student, legacy_exemptions_note
from scheduler.school_bundle import _groups_from_choices, load_school_bundle
from scheduler.webapi import dataset_from_json, dataset_to_json, op_schedule

ROOT = Path(__file__).resolve().parents[1]
ENGINE_FILES = [p for p in (ROOT / "scheduler").glob("*.py") if "synth" not in p.name]
COURSE_LIST = re.compile(r'[\[({]\s*["\']\d{2}-\d{3}["\']')
PROGRAM_LIST = re.compile(r'[\[({]\s*["\'](?:MSPPM|PPM|MISM|BIDA|MEIM|HCA|AIM|AIM-16|MS-DA|MSDA|MPM|MAM|MSISPM|MSHCPM|MS|MS3|MS-DC|MSDC)["\']')


def _code(path: Path) -> str:
    """The file with its docstrings and comments blanked (docstrings first: a `#` inside one would eat its quotes)."""
    text = path.read_text(encoding="utf-8")
    text = re.sub(r'"""[\s\S]*?"""', lambda m: re.sub(r"[^\n]", "", m.group(0)), text)
    return re.sub(r"#[^\n]*", "", text)


def test_no_builtin_groups_course_lists_or_program_sets_in_the_engine():
    assert len(ENGINE_FILES) > 15
    hits = []
    for path in ENGINE_FILES:
        code = _code(path)
        for word in ("KNOWN_PLACEMENT_GROUPS", "ppm_stats", "ppm_econ", "da_hca_python"):
            if word in code:
                hits.append(f"{path.name}: {word}")
        for i, line in enumerate(code.split("\n"), 1):
            if COURSE_LIST.search(line):
                hits.append(f"{path.name}:{i}: {line.strip()[:100]}")
            if path.name != "program_aliases.py" and PROGRAM_LIST.search(line):
                hits.append(f"{path.name}:{i}: {line.strip()[:100]}")
    assert hits == [], hits
    # the guard bites
    assert COURSE_LIST.search('STATS = ("90-707", "90-711")') and PROGRAM_LIST.search('programs = {"MSPPM", "PPM"}')
    assert not COURSE_LIST.search('raise PayloadError("name a section, e.g. \\"95-703 A\\"")')


def _sec(course: str, day: str, units: int = 12) -> Section:
    return Section(course, "A", course, units, "F", [Meeting(day, 540, 620)], 40)


def _ds(placements: dict, groups: list[PlacementGroup], exemptions: dict | None = None) -> Dataset:
    return Dataset(
        sections={s.key: s for s in [_sec("90-707", "M", 6), _sec("90-711", "T"), _sec("90-777", "W"), _sec("94-700", "R")]},
        students={"s1": Student("s1", "MSPPM"), "s2": Student("s2", "MSPPM")},
        programs={"MSPPM": Program("MSPPM", ["90-707", "90-711", "90-777", "94-700"], 36)},
        exemptions={k: set(v) for k, v in (exemptions or {}).items()},
        placements=placements,
        placement_groups=groups,
    )


def test_a_dataset_whose_files_gave_no_groups_has_none_and_a_stored_group_id_settles_nothing():
    assert _groups_from_choices([], []) == []
    ds = _ds({"s1": {"ppm_stats": "90-711"}}, [])  # an older dataset's pick under a group id the files no longer carry
    assert ds.groups_for("MSPPM") == []
    assert ds.required_courses("s1") == ["90-707", "90-711", "90-777", "94-700"]  # every listed core, as the map says
    assert placement_impact(ds) == []  # nothing is re-created to judge it by
    # with the group in the dataset, the stored pick settles it
    stats = PlacementGroup("ppm_stats", ("90-707", "90-711", "90-777"), ("MSPPM", "PPM", "MS", "MS3", "MS-DC"))
    ds.placement_groups = [stats]
    assert ds.group_state("s1", stats) == ("pick", "90-711")
    assert ds.required_courses("s1") == ["94-700", "90-711"]
    # another program's group never applies, whatever its id says
    ds.placement_groups = [PlacementGroup("ppm_stats", stats.courses, ("MEIM",))]
    assert ds.groups_for("MSPPM") == []


def test_an_exempt_exempts_its_own_course_once_and_a_convert_since_is_never_flagged():
    stats = PlacementGroup("choice_MSPPM_0", ("90-707", "90-711", "90-777"), ("MSPPM",))
    ds = _ds({"s1": {f"{COURSE_MARK}90-707": "EXEMPT"}}, [stats], {"s1": ["90-707"]})
    assert ds.exempt_courses("s1") == {"90-707"}
    assert ds.required_courses("s1") == ["94-700"]  # the group is waived; its siblings are not exempt
    assert ds.legacy_group_exemptions() == [] and legacy_exemptions_note(ds) == ""
    sch = run(ds)
    row = student_report(ds, sch).set_index("andrew_id").loc["s1"]
    assert row["freed_units_from_exemptions"] == 6  # 90-707's units once, never 90-711's or 90-777's
    assert validate_dataset(ds).errors == []


def test_a_dataset_converted_before_2026_11_05_still_reads_and_the_build_says_its_freed_units_are_over_counted():
    stats = PlacementGroup("ppm_stats", ("90-707", "90-711", "90-777"), ("MSPPM", "PPM", "MS", "MS3", "MS-DC"))
    # as the old convert stored it: the EXEMPT under the group id, every sibling in the exemptions
    ds = _ds({"s1": {"ppm_stats": "EXEMPT"}, "s2": {"ppm_stats": "90-711"}}, [stats],
             {"s1": ["90-707", "90-711", "90-777"], "s2": ["90-711"]})
    ds = dataset_from_json(dataset_to_json(ds))  # the stored form round-trips as it is
    assert ds.legacy_group_exemptions() == [("s1", "ppm_stats", ("90-707", "90-711", "90-777"))]
    assert ds.required_courses("s1") == ["94-700"]  # the waiver is honoured as before
    sch = run(ds)
    assert student_report(ds, sch).set_index("andrew_id").loc["s1", "freed_units_from_exemptions"] == 30  # over-counted
    note = legacy_exemptions_note(ds)
    assert note.startswith("1 student carry an exemption an older convert expanded to every alternative of a choice group "
                           "(e.g. s1: 90-707, 90-711, 90-777 for one EXEMPT)")
    out = op_schedule({"dataset": dataset_to_json(ds)})
    assert note in out["warnings"]  # the run carries it until the files are converted again
    # a pick is not an exemption (s2 is not flagged), and a group the dataset does not carry is not judged
    ds.placement_groups = []
    assert ds.legacy_group_exemptions() == []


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
    bio = io.BytesIO()
    wb.save(bio)
    bio.seek(0)
    bio.name = "upload.xlsx"
    return bio


def test_the_bundle_keeps_an_exempt_cell_to_its_own_course_and_invents_no_group():
    master = _xlsx({"Students": [["Andrew ID", "Name", "Program", "90-707", "90-711"],
                                 ["test001", "Test Student 001", "MS", "EXEMPT", ""]]})
    bundle = load_school_bundle(master_sheet=master)
    assert set(zip(bundle.exemptions["andrew_id"], bundle.exemptions["course"])) == {("test001", "90-707")}
    assert bundle.placement_groups == []  # no choice cell, no OR note: no group, and none from a built-in list
    assert bundle.placements == {"test001": {f"{COURSE_MARK}90-707": "EXEMPT"}}
