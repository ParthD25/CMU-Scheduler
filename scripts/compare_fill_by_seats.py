"""Compare the default build with "Either: fill by seats" on a folder of the four school workbooks.

Usage: .venv/bin/python scripts/compare_fill_by_seats.py FOLDER [--json OUT.json] [--seed N] [--exempt-rules FILE.json]

FOLDER holds "Master sheet.xlsx", "Curriculum map.xlsx", "Conflict Sheets.xlsx" and "Room capacity.xlsx" (the
names the Upload page recognises). The script runs the real pipeline the app runs (school_bundle -> validate ->
schedule) twice: (1) the files as checked, with no override, so every either-or cell takes its first course (the
default when nothing is picked on Upload; 2026-11-20, the owner. The app also locks the Master placements before its
first build, which this script does not, so its totals differ from the app's), (2) with the optional override "Either: fill by
seats" picked on every choice, written the way the app writes it (apply_picks). It prints the sections over their limit
after each run. Nothing is written to the folder and nothing leaves this machine. The data files are never part of the
repository.

Students marked exempt in a multi-course either-or cell follow the term's saved answer for that program and cell
("All of them" or "Just the named course"), which the app asks for before a build. --exempt-rules FILE.json gives the
answers, as {"PROGRAM|course;course": "whole" | "first_only"} (the keys a term stores). A cell with exempt students and
no answer is named, and the figures read it as "All of them" (the engine's fallback): the app would ask first.
"""
from __future__ import annotations

import argparse
import base64
import csv
import io
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from scheduler.models import COURSE_MARK, EXEMPT_RULES, FILL_BY_SEATS, NEITHER_OFFERED, parse_exempt_rule_key  # noqa: E402
from scheduler.webapi import dataset_from_json, dispatch  # noqa: E402

FILES = {
    "master_sheet": "Master sheet.xlsx",
    "curriculum_map": "Curriculum map.xlsx",
    "conflict_sheets": "Conflict Sheets.xlsx",
    "room_capacity": "Room capacity.xlsx",
}
NEITHER = NEITHER_OFFERED  # choices.ts NEITHER


def _b64(path: Path, name: str | None = None) -> dict:
    return {"name": name or path.name, "data": base64.b64encode(path.read_bytes()).decode()}


def _csv(name: str, text: str) -> dict:
    return {"name": name, "data": base64.b64encode(text.encode()).decode()}


def convert(folder: Path) -> dict:
    files = {k: _b64(folder / n) for k, n in FILES.items() if (folder / n).exists()}
    if not files:
        raise SystemExit(f"no school workbooks in {folder} (expected {', '.join(FILES.values())})")
    return dispatch({"op": "school_bundle", "files": files})


def apply_program_map(students_csv: str, program_map: dict) -> str:
    """applyProgramMap in src/app/(app)/upload/school-workbooks.ts: Master track codes -> curriculum program names.
    Parsed as CSV (round 4b, QA B16): a quoted name with a comma in it must not shift the program column."""
    if not students_csv.strip():
        return students_csv
    rows = [r for r in csv.reader(io.StringIO(students_csv)) if any(c.strip() for c in r)]
    header = rows[0] if rows else []
    pi = next((i for i, h in enumerate(header) if h.strip().lower() == "program"), -1)
    if pi < 0:
        return students_csv
    for cols in rows[1:]:
        if pi < len(cols):
            cols[pi] = program_map.get(cols[pi].strip()) or cols[pi]
    out = io.StringIO()
    csv.writer(out, lineterminator="\n").writerows(rows)
    return out.getvalue()


def validate(bundle: dict) -> dict:
    files = {}
    for kind, key in (("sections", "sections_csv"), ("programs", "programs_csv"), ("students", "students_csv"),
                      ("exemptions", "exemptions_csv")):
        if bundle.get(key):
            text = bundle[key]
            if kind == "students":
                text = apply_program_map(text, bundle.get("program_map") or {})
            files[kind] = _csv(f"{kind}.csv", text)
    return dispatch({
        "op": "validate", "files": files, "placements": bundle.get("placements") or {},
        "placement_groups": bundle.get("placement_groups") or [],
        "soft_constraints": bundle.get("soft_constraints") or [],
    })


def _key(courses) -> str:
    """choices.ts sameChoiceKey."""
    return "+".join(sorted(courses))


def _camel(key: str) -> str:
    """choices.ts camelOf: the camelCase form an older wire format gave a snake_case group id."""
    return re.sub(r"_([a-z0-9])", lambda m: m.group(1).upper(), key) if re.fullmatch(r"[a-z][a-z0-9_]*", key) else key


def _settled_on_file(mine: dict, group_id: str, courses: list[str]) -> bool:
    """choices.ts settledOnFile: the Master already settles the choice for this student, by a placement under the
    group's id (either spelling) or a mark under one of its courses' columns (COURSE_MARK, how a convert has kept every
    Master cell since 2026-11-05). A pick never overrides it."""
    placed = mine.get(group_id)
    if placed is None:
        placed = mine.get(_camel(group_id))
    if placed:
        return True
    marks = {k[len(COURSE_MARK):] for k, v in mine.items()
             if k.startswith(COURSE_MARK) and isinstance(v, str) and v.strip()}
    return any(c in marks for c in courses)


def _pick_applies(item: dict, pick: str) -> bool:
    """choices.ts decisionApplies for an override: an offered course, "either" with an option offered, or "neither"
    while none is. An option is offered unless the convert marked it `available: false`."""
    off = {o["course"] for o in item.get("options") or [] if o.get("available") is False}
    offered = [c for c in item["courses"] if c not in off]
    if pick == FILL_BY_SEATS:
        return bool(offered)
    if pick == NEITHER:
        return not offered
    return pick in offered


def apply_picks(dataset: dict, items: list[dict], pick_of) -> dict:
    """choices.ts applyChoices in Python, on the wire dataset: `pick_of(item)` is the override picked for that choice
    (a course, FILL_BY_SEATS, NEITHER) or None for none, as if the office had saved it on Upload.
    src/lib/compare-picks-parity.test.mjs runs both on the same cases, so a change to either copy fails it.

    The same writes, in the same order: a pick that does not apply is skipped; the program's own group with these
    courses first, never a second group for one cell (a program in no such group, with another group of its own that
    shares a course, gets nothing); the picked course becomes a core, or every course of the choice for "either",
    "neither" and a program whose curriculum lists none of them; and the pick is the placement of each student of the
    program with no exemption for the choice whom the Master has not already settled (_settled_on_file).
    With no pick that applies the dataset comes back as an equal copy: every cell then takes its first course."""
    ds = json.loads(json.dumps(dataset))
    live = [(item, pick) for item, pick in ((item, pick_of(item)) for item in items)
            if pick is not None and _pick_applies(item, pick)]
    if not live:
        return ds
    ds.setdefault("placements", {})
    ds.setdefault("placement_groups", [])
    programs = {p["name"]: p for p in ds["programs"]}
    for item, pick in live:
        program, courses = item["program"], list(item["courses"])
        key = _key(courses)
        groups = ds["placement_groups"]
        same = [g for g in groups if _key(g["courses"]) == key]
        mine = next((g for g in same if program in (g.get("programs") or [])), None)
        if mine is None and any(_key(g["courses"]) != key and (not g.get("programs") or program in g["programs"])
                                and any(c in courses for c in g["courses"]) for g in groups):
            continue  # its own map cell is the requirement: never a second group of one cell
        group = mine or (same[0] if same else None)
        if group is None:
            group = {"id": f"choice_{program}_{key}"[:40], "courses": courses, "programs": [program]}
            groups.append(group)
        elif program not in (group.get("programs") or []):
            group["programs"] = [*(group.get("programs") or []), program]
        prog = programs.get(program)
        if prog is not None:
            lists_none = not any(c in prog["core_courses"] for c in courses)
            for c in (courses if pick in (FILL_BY_SEATS, NEITHER) or lists_none else [pick]):
                if c not in prog["core_courses"]:
                    prog["core_courses"] = [*prog["core_courses"], c]
        for st in ds["students"]:
            if st["program"] != program:
                continue
            if any(c in courses for c in ds["exemptions"].get(st["andrew_id"], [])):
                continue
            placed = ds["placements"].setdefault(st["andrew_id"], {})
            if _settled_on_file(placed, group["id"], courses):
                continue  # an exam result or EXEMPT on file is never overridden
            placed[group["id"]] = pick
    return ds


def read_exempt_rules(path: Path) -> dict[str, str]:
    """The term's saved exempt answers from a JSON file: {"PROGRAM|course;course": "whole" | "first_only"}."""
    raw = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(raw, dict):
        raise SystemExit(f"--exempt-rules: {path.name} must hold one JSON object of key: answer")
    for key, rule in raw.items():
        if parse_exempt_rule_key(key) is None or rule not in EXEMPT_RULES:
            raise SystemExit(f"--exempt-rules: {key!r}: the key is PROGRAM|course;course and the answer is "
                             f"{' or '.join(EXEMPT_RULES)}")
    return raw


def exempt_cells_unanswered(dataset: dict) -> list[dict]:
    """The either-or cells the Build page would still ask about (Dataset.exempt_rule_questions): a multi-course cell
    with a student marked exempt and no saved answer. Each as {key, program, courses, named: [[course, students]]}."""
    ds = dataset_from_json(json.loads(json.dumps(dataset)))
    return [{"key": key, "program": program, "courses": list(courses), "named": [[c, n] for c, n in named]}
            for key, program, courses, named in ds.exempt_rule_questions()]


def over_max(result: dict) -> list[dict]:
    rows = [r for r in result["section_report"] if r.get("over_capacity")]
    # the side that binds (metrics.section_report seat_load / seat_max: the section's own max, or its room's seats
    # with everything meeting there at that moment), the side over_by is measured on. The pooled load beside a
    # cross-listed section's summed max was printed here before, next to an over_by from the other side.
    whole = lambda n: int(n) if isinstance(n, float) and n.is_integer() else n  # noqa: E731 (40.0 from the report's table)
    return sorted(({"key": r["key"], "load": whole(r["seat_load"]), "capacity": whole(r["seat_max"]), "over_by": r["over_by"]}
                   for r in rows), key=lambda r: (-r["over_by"], r["key"]))


def run_once(dataset: dict, seed: int) -> dict:
    res = dispatch({"op": "schedule", "dataset": dataset, "settings": {"seed": seed}, "programs": []})
    summary = res["summary"]
    # 2026-11-05 (the owner's rule): the max is a ceiling, so a course a bulk pick overloads shows as students without
    # a seat (needs attention, reason "no seat …"), not as a section over its max
    no_seat = sum(1 for _aid, _course, reason in res["unplaced"] if reason.startswith("no seat"))
    return {"over_max": over_max(res), "placed": summary.get("assignments"), "unplaced": summary.get("unplaced"),
            "no_seat": no_seat, "requests": summary.get("requests") or summary.get("required_requests")}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("folder", type=Path)
    ap.add_argument("--json", type=Path, help="write the comparison as JSON here")
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--exempt-rules", type=Path,
                    help='the term\'s saved exempt answers, a JSON object {"PROGRAM|course;course": "whole" | "first_only"}')
    args = ap.parse_args(argv)

    rules = read_exempt_rules(args.exempt_rules) if args.exempt_rules else None  # a bad file stops before any work
    bundle = convert(args.folder)
    if not bundle["ok"]:
        print("convert failed:", *bundle["errors"][:5], sep="\n  ")
        return 2
    checked = validate(bundle)
    if not checked["ok"] or not checked.get("dataset"):
        print("validate failed:", *[e.get("message", e) for e in checked["errors"][:5]], sep="\n  ")
        return 2
    items = bundle["choice_items"]
    dataset = checked["dataset"]
    if rules:
        dataset = {**dataset, "exempt_rules": rules}
    print(f"{len(dataset['students'])} students, {len(dataset['sections'])} sections, {len(items)} choice(s)")
    for it in items:
        print(f"  {it['program']}: {' or '.join(it['courses'])}")

    either_ds = apply_picks(dataset, items, lambda it: FILL_BY_SEATS)
    # the cells of either run (an override can make a choice found on the Conflict Sheets only a cell of the program)
    asks = list({a["key"]: a for d in (dataset, either_ds) for a in exempt_cells_unanswered(d)}.values())
    if asks:
        print(f"\n{len(asks)} either-or cell(s) have students marked exempt and no saved answer. The app asks before a "
              'build; these figures read each as "All of them" (no course for those students). Give the answers with '
              "--exempt-rules FILE.json:")
        for a in asks:
            named = ", ".join(f"{n} exempt from {c}" for c, n in a["named"])
            print(f"  {a['key']}: {named}")

    default = run_once(dataset, args.seed)
    either = run_once(either_ds, args.seed)
    out = {"default": default, "fill_by_seats": either, "exempt_cells_unanswered": asks}
    for label, r in (("(1) default: no override, each either-or cell takes its first course", default),
                     ("(2) override on every choice: Either: fill by seats", either)):
        print(f"\n{label}: {r['placed']} placed, {r['unplaced']} unplaced ({r['no_seat']} without a seat), "
              f"{len(r['over_max'])} section(s) over their limit")
        for s in r["over_max"]:
            print(f"  {s['key']}: {s['load']} / {s['capacity']} (over by {s['over_by']})")
    if args.json:
        args.json.write_text(json.dumps(out, indent=1))
        print(f"\nwritten to {args.json}")
    seats_short = lambda r: len(r["over_max"]) + r["no_seat"]  # noqa: E731
    return 0 if seats_short(either) < seats_short(default) else 1


if __name__ == "__main__":
    sys.exit(main())
