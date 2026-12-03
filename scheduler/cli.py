"""Command line: `python -m scheduler <command>`."""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from .engine import Settings, run
from .exports import export_bundle, import_assignments
from .history import DEFAULT_DB, History
from .ingest import load_folder, read_table
from .metrics import summarize
from .overrides import validate_schedule
from .privacy import anonymize_frame
from .webapi import room_lines


def _load(folder: str):
    ds, report = load_folder(folder)
    for w in report.warnings:
        print("warning:", w, file=sys.stderr)
    if not report.ok:
        for e in report.errors:
            print("error:", e, file=sys.stderr)
        sys.exit(2)
    return ds


def cmd_run(a) -> int:
    ds = _load(a.data)
    settings = Settings()
    base = None
    if a.base:
        base, problems = import_assignments(a.base, ds)
        for p in problems:
            print("warning:", p, file=sys.stderr)
    programs = set(p.upper() for p in a.programs) if a.programs else None
    # 2026-11-20 (the owner): the CLI has no Master seed and no room confirms, so nothing is protected past a room: a
    # locked row of the base in a room past its seats goes to the fire limit (engine.py step 7)
    sch = run(ds, settings, base=base, programs=programs)
    # PR 4b-1: the CLI saves no room decisions, so the engine moves no room (no moved_dataset); it recommends, and a room
    # left past its seats is named (webapi.kept_over_note), with the fire limit's moves (webapi.fire_limit_note)
    for line in room_lines(sch):
        print("warning:", line, file=sys.stderr)
    summary = summarize(ds, sch, settings)
    print(json.dumps(summary.as_dict(), indent=2))
    for path in export_bundle(ds, sch, a.out, settings):
        print("wrote", path)
    if a.term:
        h = History(a.db)
        run_id = h.save_run(sch, a.term, a.label, sorted(programs or []), ds, settings.to_dict(), summary.as_dict())
        print(f"saved run #{run_id} for {a.term} in {a.db}")
    return 0 if summary.hard_conflicts == 0 else 1


def cmd_validate(a) -> int:
    ds = _load(a.data)
    sch, problems = import_assignments(a.schedule, ds)
    problems += validate_schedule(ds, sch)
    for p in problems:
        print(p)
    print(f"{len(problems)} problem(s)")
    return 0 if not problems else 1


def cmd_anonymize(a) -> int:
    try:
        # Preserve headers so ambiguous ID columns cannot be hidden by importer deduplication.
        df = read_table(a.input, derive=False, normalize_headers=False)
        out = anonymize_frame(df, id_column=a.id_column, secret=a.secret)
    except ValueError as exc:
        print(f"anonymize: {exc}", file=sys.stderr)
        return 1
    out.to_csv(a.output, index=False)
    print(f"wrote {a.output} ({len(out)} rows, columns: {', '.join(out.columns)})")
    return 0


def cmd_history(a) -> int:
    for r in History(a.db).list_runs(a.term):
        print(f"#{r['id']}  {r['created_at']}  {r['term']}  {r['label'] or ''}  programs={r['programs'] or 'all'}"
              f"  conflicts={r['metrics'].get('hard_conflicts')} unplaced={r['metrics'].get('unplaced')}")
    return 0


def cmd_school_synth(a) -> int:
    from .school_synth import write_school_workbooks

    files = write_school_workbooks(a.out, n_students=max(1, min(a.students, 200)))
    print(f"wrote {len(files)} fake school workbooks (no real students) to {Path(a.out)}")
    return 0


def cmd_synth(a) -> int:
    from . import synth

    programs = [p.upper() for p in a.programs] if a.programs else list(synth.DEFAULT_COUNTS)
    unknown = [p for p in programs if p not in synth.DEFAULT_COUNTS]
    if unknown:
        print(f"error: unknown program(s) {', '.join(unknown)}; choose from {', '.join(synth.DEFAULT_COUNTS)}",
              file=sys.stderr)
        return 2
    counts = {p: synth.DEFAULT_COUNTS[p] for p in programs}
    folder = synth.write(a.out, counts=counts, seed=a.seed)
    print(f"wrote synthetic data for {sum(counts.values())} students ({', '.join(counts)}) to {folder}")
    return 0


def cmd_school_bundle(a) -> int:
    """Extract sections/programs from school Conflict Sheets + curriculum map (no invented cores)."""
    from .school_bundle import load_school_bundle, write_bundle_csvs

    bundle = load_school_bundle(
        conflict_sheets=a.conflict_sheets,
        curriculum_map=a.curriculum_map,
        room_capacity=a.room_capacity,
        master_sheet=a.master_sheet,
    )
    for w in bundle.report.warnings:
        print("warning:", w, file=sys.stderr)
    for e in bundle.report.errors:
        print("error:", e, file=sys.stderr)
    written = write_bundle_csvs(bundle, a.out)
    print(json.dumps(bundle.summary(), indent=2))
    for p in written:
        print("wrote", p)
    return 0 if bundle.report.ok else 2


def main(argv=None) -> int:
    p = argparse.ArgumentParser(prog="python -m scheduler", description="CMU Heinz first-semester scheduler")
    sub = p.add_subparsers(dest="cmd", required=True)

    r = sub.add_parser("run", help="build schedules and write exports")
    r.add_argument("--data", required=True, help="folder with sections/students/programs[/exemptions] files")
    r.add_argument("--out", default="output")
    r.add_argument("--programs", nargs="*", help="only schedule these programs, e.g. BIDA")
    r.add_argument("--base", help="earlier assignments file; locked rows are kept")
    r.add_argument("--term", help="save the run to history under this term, e.g. 'Fall 2027'")
    r.add_argument("--label", default="")
    r.add_argument("--db", default=str(DEFAULT_DB))
    r.set_defaults(func=cmd_run)

    v = sub.add_parser("validate", help="check an edited assignments file")
    v.add_argument("schedule")
    v.add_argument("--data", required=True)
    v.set_defaults(func=cmd_validate)

    n = sub.add_parser("anonymize", help="pseudonymise IDs and drop name/email columns before sharing")
    n.add_argument("input")
    n.add_argument("output")
    n.add_argument("--id-column", default="andrew_id")
    n.add_argument("--secret", help="or set SCHEDULER_ANON_SECRET")
    n.set_defaults(func=cmd_anonymize)

    h = sub.add_parser("history", help="list saved runs")
    h.add_argument("--term")
    h.add_argument("--db", default=str(DEFAULT_DB))
    h.set_defaults(func=cmd_history)

    w = sub.add_parser("school-synth", help="write fake school-format workbooks (Test Student 001 / test001 — no real people)")
    w.add_argument("--out", required=True, help="folder for Conflict Sheets / Curriculum map / Room capacity / Master sheet")
    w.add_argument("--students", type=int, default=12)
    w.set_defaults(func=cmd_school_synth)

    s = sub.add_parser("synth", help="write fully synthetic demo CSVs (no real students)")
    s.add_argument("--out", required=True, help="folder to write sections/students/programs/... .csv into")
    s.add_argument("--seed", type=int, default=42)
    s.add_argument("--programs", nargs="*", help="only these programs, e.g. BIDA MISM for the pilot")
    s.set_defaults(func=cmd_synth)

    b = sub.add_parser(
        "school-bundle",
        help="parse school Conflict Sheets / curriculum map / room capacity into CSVs (does not invent OR cores)",
    )
    b.add_argument("--out", required=True, help="folder for sections.csv / programs.csv / meta")
    b.add_argument("--conflict-sheets", help="path to Conflict Sheets.xlsx")
    b.add_argument("--curriculum-map", help="path to Curriculum map.xlsx")
    b.add_argument("--room-capacity", help="path to Room capacity.xlsx")
    b.add_argument("--master-sheet", help="path to Master sheet.xlsx (Students + EXEMPT cells)")
    b.set_defaults(func=cmd_school_bundle)

    a = p.parse_args(argv)
    return a.func(a)


if __name__ == "__main__":
    sys.exit(main())
