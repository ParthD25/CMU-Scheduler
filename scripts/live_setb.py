"""Build the F26 Set B term from its four school workbooks exactly as the app does, and print the headline figures.

    python scripts/live_setb.py <dir with the four workbooks> [--json OUT] [--programs A,B]

The directory holds Master_F26_synthetic_SetB.xlsx, Conflict_Sheets_F26.xlsx, Room_Capacity_F26.xlsx and
Curriculum_Map_F26.xlsx (the Team 10 Drive folder's files; synthetic data). The steps are the Upload page's, through the
same engine ops the browser calls (webapi.dispatch): `school_bundle` (the four workbooks -> CSVs, placements, groups),
the program map (the bundle's guesses plus MS / MS-DC / MS3 -> MSPPM, as the office sets them on Upload), `validate`
(the CSVs -> the dataset), the 14 "Either: fill by seats" picks (every choice item; choices.ts applyChoices), the
programs ready to run (students and a core list: build-schedule-defaults.programsReadyToRun) and engine.run.

2026-11-05 (the Builder's live QA): the synthetic term scripts/synth_setb.py builds reported 15,794 / 166 while the live
Set B files went from 1 unplaced (90fa8bcc) to 69 (49f2c01); this script is the live files' figure, and
tests/test_live_setb.py pins it.
"""
from __future__ import annotations

import argparse
import base64
import io
import json
import sys
import time
from collections import Counter
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from scheduler import webapi  # noqa: E402
from scheduler.engine import Settings, room_check, run  # noqa: E402
from scheduler.metrics import friday_overlaps, hard_conflicts, over_max_events, summarize, unresolved_times  # noqa: E402
from scheduler.models import FILL_BY_SEATS, Dataset, PlacementGroup, Schedule  # noqa: E402
from scheduler.room_keep import protected_pairs  # noqa: E402
from scheduler.program_use import is_program_section, program_courses  # noqa: E402

FILES = {
    "master_sheet": "Master_F26_synthetic_SetB.xlsx",
    "conflict_sheets": "Conflict_Sheets_F26.xlsx",
    "room_capacity": "Room_Capacity_F26.xlsx",
    "curriculum_map": "Curriculum_Map_F26.xlsx",
}
# the office's program mappings on Upload (Set B QA, 2026-11-05): the Master's MS tracks are MSPPM
PROGRAM_MAP = {"MS": "MSPPM", "MS-DC": "MSPPM", "MS3": "MSPPM", "MSDC": "MSPPM"}


def _spec(name: str, data: bytes) -> dict:
    return {"name": name, "data": base64.b64encode(data).decode("ascii")}


def _csv_spec(kind: str, text: str) -> dict:
    return _spec(f"{kind}.csv", text.encode("utf-8"))


def apply_program_map(students_csv: str, mapping: dict[str, str]) -> str:
    """school-workbooks.ts applyProgramMap: rewrite the program column only; the code as uploaded stays as `track`."""
    df = pd.read_csv(io.StringIO(students_csv), dtype=str, keep_default_na=False)
    col = next((c for c in df.columns if c.strip().lower() == "program"), None)
    if col is None:
        return students_csv
    track = next((c for c in df.columns if c.strip().lower() == "track"), None)
    for i, raw in df[col].items():
        to = mapping.get(raw.strip())
        if to and to != raw.strip():
            if track is not None and not df.at[i, track].strip():
                df.at[i, track] = raw.strip()
            df.at[i, col] = to
    return df.to_csv(index=False, lineterminator="\n")


def apply_fill_by_seats(ds: Dataset, choice_items: list[dict]) -> int:
    """choices.ts applyChoices with the pick FILL_BY_SEATS on every choice item (the Set B QA term's 14 picks, all
    "Either: fill by seats"). Returns how many students got a pick."""
    n = 0
    for item in choice_items:
        program, courses = item["program"], list(item["courses"])
        key = tuple(sorted(courses))
        # the program's own group with these courses first (choices.ts applyChoices; review, 2026-11-20)
        same = [g for g in ds.placement_groups if tuple(sorted(g.courses)) == key]
        g = next((x for x in same if program in x.programs), same[0] if same else None)
        if g is None:
            g = PlacementGroup(f"choice_{program}_{'+'.join(key)}"[:40], tuple(courses), (program,))
            ds.placement_groups.append(g)
        elif program not in g.programs:
            ng = PlacementGroup(g.id, g.courses, tuple(g.programs) + (program,))
            ds.placement_groups[ds.placement_groups.index(g)] = ng
            g = ng
        prog = ds.programs.get(program)
        if prog is not None:
            for c in courses:
                if c not in prog.core_courses:
                    prog.core_courses.append(c)
        for aid, st in ds.students.items():
            if st.program != program:
                continue
            if any(c in ds.exemptions.get(aid, []) for c in courses):
                continue
            mine = ds.placements.setdefault(aid, {})
            # settledOnFile: a placement for the group, or a Master mark on one of its courses, is never overridden
            if mine.get(g.id) or any(mine.get(f"course_{c}") for c in courses):
                continue
            mine[g.id] = FILL_BY_SEATS
            n += 1
    return n


def _fnv1a(text: str) -> str:
    """sheet-questions.ts fnv1a: FNV-1a 32-bit over the UTF-16 code units, as 8 hex digits."""
    h = 0x811C9DC5
    data = text.encode("utf-16-le")
    for i in range(0, len(data), 2):
        h ^= data[i] | (data[i + 1] << 8)
        h = (h * 0x01000193) & 0xFFFFFFFF
    return f"{h:08x}"


def map_questions(impact_rows: list[dict]) -> list[dict]:
    """sheet-questions.ts mapQuestions: the placement_impact rows that differ with exactly one listed course, one
    question per program, placed course (or EXEMPT with its column) and listed course, with the options "sheet" (they
    take the placed course) and "map" (they take the listed course)."""
    groups: dict[str, dict] = {}
    for r in impact_rows:
        if not r.get("differs") or len(r.get("listed") or []) != 1:
            continue
        placed = str(r["placed"])
        column = str(r.get("column") or "")
        part = f"EXEMPT:{column}" if placed == "EXEMPT" else placed
        qid = f"map|{r['program']}|{part}|{r['listed'][0]}"
        q = groups.setdefault(qid, {"id": qid, "kind": "map", "program": r["program"], "courses": list(r["options"]),
                                    "placed": placed, "listed": r["listed"][0], "column": column, "students": []})
        if r["andrew_id"] not in q["students"]:
            q["students"].append(r["andrew_id"])
    out = []
    for qid in sorted(groups):
        q = groups[qid]
        q["students"].sort()
        q["options"] = [{"id": "sheet"}, {"id": "map"}]
        q["fingerprint"] = _fnv1a("\n".join(q["students"]))
        out.append(q)
    return out


def _only_listed(ds: Dataset, aid: str, courses: list[str]) -> str:
    """sheet-questions.ts onlyListed: the one course of the set the student's program lists, when it lists exactly one
    and no group of the program holds it (MS-DA lists 90-777 of the statistics set); "" otherwise."""
    st = ds.students.get(aid)
    if st is None:
        return ""
    prog = ds.programs.get(st.program)
    cores = set(prog.core_courses) if prog else set()
    listed = [c for c in courses if c in cores]
    if len(listed) != 1 or any(listed[0] in g.courses for g in ds.groups_for(st.program)):
        return ""
    return listed[0]


def apply_sheet_answers(ds: Dataset, questions: list[dict], answers: dict[str, str]) -> int:
    """sheet-questions.ts applySheetAnswers, in place: Erin's answers on Upload written as Master marks (COURSE_MARK),
    before the program picks, so a pick never reaches an answered student. ``answers``: question id -> option id.
    "exempt" marks the exempt cell's course EXEMPT (and lists the exemption); "takes:C" writes course_C = C;
    "instead:A:B" writes course_A = B; "not_listed" writes nothing. When the program lists one course L of the set
    (_only_listed), "exempt" also marks L EXEMPT and a course B of the set other than L also writes course_L = B. A map question: "sheet" writes course_<listed> =
    placed for each student (EXEMPT: the listed course is exempt too); "map" writes course_<placed> = listed (nothing
    for an EXEMPT row). Returns how many marks were written."""
    n = 0

    def mark(aid: str, course: str, value: str) -> None:
        nonlocal n
        ds.placements.setdefault(aid, {})[f"course_{course}"] = value
        if value == "EXEMPT":
            ds.exemptions.setdefault(aid, set()).add(course)
        n += 1

    for q in questions:
        answer = answers.get(q["id"])
        if answer is None or answer not in {o["id"] for o in q.get("options") or []}:
            continue
        if q.get("kind") == "map":
            for aid in q["students"]:
                if answer == "sheet":
                    mark(aid, q["listed"], "EXEMPT" if q["placed"] == "EXEMPT" else q["placed"])
                elif q["placed"] != "EXEMPT":
                    mark(aid, q["placed"], q["listed"])
            continue
        aid = q["andrew_id"]
        only = _only_listed(ds, aid, list(q.get("courses") or []))
        if answer == "exempt":
            cells = q.get("cells") or []
            # the course the exempt cell names (school_bundle.mark_course; review, 2026-11-21), else its column
            col = next((c.get("named") or c["course"] for c in cells
                        if c.get("read") == "exempt" and (c.get("named") or c.get("course"))), "") \
                or next((c["course"] for c in cells if c.get("course")), "") or q["courses"][0]
            mark(aid, col, "EXEMPT")
            if only and only != col:
                mark(aid, only, "EXEMPT")
        elif answer.startswith("takes:"):
            course = answer[len("takes:"):]
            mark(aid, course, course)
            if only and course != only:
                mark(aid, only, course)
        elif answer.startswith("instead:"):
            _, col, course = answer.split(":", 2)
            mark(aid, col, course)
            if only and course != only and col != only and course in (q.get("courses") or []):
                mark(aid, only, course)
    return n


def master_seed(ds: Dataset, rows: list[list[str]]) -> Schedule:
    """build-schedule-seed.ts seedFromMaster: the Master sheet's Students-tab letters as LOCKED rows for a first build.
    A row is kept when its student is in the dataset, its section is on the courses tab, it is the student's first
    row for that course, and the student still needs the course: not exempt from it, not replaced by another course,
    and (for a choice group) the group not settled another way (EXEMPT / neither / a pick of another course / an
    "either" group already met by an earlier row). Then two locked rows of one student that meet at once Monday to
    Thursday are not both kept: the side that is easier to move is unlocked (releaseLockedClashes; the engine's own
    clashing_locks_to_release does the same, so the base is the same whichever side runs first)."""
    keys = set(ds.sections)
    seen: set[tuple[str, str]] = set()
    met: set[tuple[str, str]] = set()
    assignments: dict[tuple[str, str], str] = {}
    for aid, course, key in rows:
        st = ds.students.get(aid)
        if st is None or key not in keys or not key.startswith(f"{course} ") or (aid, course) in seen:
            continue
        seen.add((aid, course))
        exempt = ds.exempt_courses(aid)
        if course in exempt or course in ds.replacements(aid):
            continue
        # 2026-11-20 (build-schedule-seed.ts settledGroups): a mark under the letter's own course that names another
        # course (an answered map question: course_90-711 = 90-777) means the letter is not needed
        mark = ds.course_marks(aid).get(course, "")
        if mark and mark.upper() != "EXEMPT" and mark != course:
            continue
        settles: list[tuple[str, str]] = []
        skip = False
        for g in ds.groups_for(st.program):
            if course not in g.courses:
                continue
            state, pick = ds.group_state(aid, g)
            if not state:
                continue
            # 2026-11-20 (the owner): "either, fill by seats" ("any") and a first-only exemption ("remaining") both
            # spread the student over members; a letter for one of those members is its placement, one per group.
            spread = state in ("any", "remaining")
            if state in ("exempt", "neither") or (spread and (aid, g.id) in met) or (not spread and pick != course):
                skip = True
                break
            if spread:
                settles.append((aid, g.id))
        if skip:
            continue
        met.update(settles)
        assignments[(aid, course)] = key
    base = Schedule(assignments=dict(assignments), locked=set(assignments))
    try:
        from scheduler.engine import clashing_locks_to_release
        released = clashing_locks_to_release(ds, base, set(ds.students))
    except ImportError:  # an engine from before the rule: release the side with more sections (a tie: the later key)
        released = _release_clashes(ds, base)
    base.locked -= released
    return base


def _release_clashes(ds: Dataset, base: Schedule) -> set[tuple[str, str]]:
    by_student: dict[str, list[tuple[str, str]]] = {}
    for (aid, course), key in base.assignments.items():
        by_student.setdefault(aid, []).append((course, key))
    n = {c: len(secs) for c, secs in ds.courses().items()}
    out: set[tuple[str, str]] = set()
    for aid, rows in by_student.items():
        rows.sort(key=lambda r: r[1])
        for i, (ca, ka) in enumerate(rows):
            for cb, kb in rows[i + 1:]:
                if (aid, ca) in out or (aid, cb) in out or not ds.sections[ka].conflicts_with(ds.sections[kb]):
                    continue
                na, nb = n.get(ca, 0), n.get(cb, 0)
                move = ka if na > nb else kb if nb > na else max(ka, kb)
                out.add((aid, ca if move == ka else cb))
    return out


def programs_ready(ds: Dataset) -> list[str] | None:
    counts = Counter(s.program for s in ds.students.values())
    ready = sorted(p for p, pr in ds.programs.items() if counts.get(p) and pr.core_courses)
    return None if set(ready) == set(ds.programs) else ready


def build_dataset(folder: Path, program_map: dict[str, str] | None = None,
                  msda_answer: str = "map") -> tuple[Dataset, dict, Schedule]:
    """The Upload page's convert and check, through the engine ops: (dataset with the picks in, notes).
    2026-11-20: Upload asks about the Master cells the Curriculum map does not list (``map_questions``: on Set B, 19
    MS-DA students with a 90-711 letter, whose map lists 90-777 only). ``msda_answer`` is the answer given to every
    such question ("map": they take the listed course; "sheet": they take the placed one), the way the QA term records
    its picks; it is written in before the picks, as datasetForBuild does."""
    files = {k: _spec(n, (folder / n).read_bytes()) for k, n in FILES.items()}
    bundle = webapi.dispatch({"op": "school_bundle", "files": files})
    if bundle["errors"]:
        raise SystemExit("convert errors: " + "; ".join(bundle["errors"][:5]))
    mapping = {**{k: v for k, v in bundle.get("program_map", {}).items() if v}, **(program_map or PROGRAM_MAP)}
    students_csv = apply_program_map(bundle["students_csv"], mapping)
    body = {
        "files": {
            "sections": _csv_spec("sections", bundle["sections_csv"]),
            "students": _csv_spec("students", students_csv),
            "programs": _csv_spec("programs", bundle["programs_csv"]),
        },
        "placements": bundle.get("placements") or {},
        "placement_groups": bundle.get("placement_groups") or [],
        "soft_constraints": bundle.get("soft_constraints") or [],
    }
    if bundle.get("program_settings_csv"):
        body["files"]["program_settings"] = _csv_spec("program_settings", bundle["program_settings_csv"])
    if bundle.get("exemptions_csv"):
        body["files"]["exemptions"] = _csv_spec("exemptions", bundle["exemptions_csv"])
    checked = webapi.dispatch({"op": "validate", **body})
    if not checked["ok"]:
        raise SystemExit("check errors: " + "; ".join(str(e) for e in checked["errors"][:5]))
    # the Upload page writes the room sheet's rows onto the dataset (Dataset.rooms), so rooms no section uses are known
    ds = webapi.dataset_from_json({**checked["dataset"], **({"rooms": bundle["rooms"]} if bundle.get("rooms") else {})})
    questions = map_questions(checked.get("placement_impact") or [])
    sheet_qs = bundle.get("sheet_questions") or []
    apply_sheet_answers(ds, questions, {q["id"]: msda_answer for q in questions})
    picked = apply_fill_by_seats(ds, bundle.get("choice_items") or [])
    base = master_seed(ds, bundle["schedule"]["rows"])
    notes = {
        "master_rows": len(bundle["schedule"]["rows"]),
        "seeded_locked": len(base.locked),
        "seeded_released": len(base.assignments) - len(base.locked),
        "convert_warnings": len(bundle["warnings"]),
        "check_warnings": len(checked["warnings"]),
        # 2026-11-20: the lines the convert marks as about one section's inventory, and the check's warning rows (a
        # marked one carries `about`), so the fold Upload and Results make can be measured (tests/test_live_setb.py)
        "convert_inventory": list(bundle.get("inventory") or []),
        "check_warning_rows": list(checked["warnings"]),
        "choice_items": len(bundle.get("choice_items") or []),
        "students_picked": picked,
        "placement_impact": len(checked.get("placement_impact") or []),
        "map_questions": len(questions),
        "map_question_students": sum(len(q["students"]) for q in questions),
        "sheet_questions": len(sheet_qs),
        "students": len(ds.students),
        "programs": len(ds.programs),
        "students_by_program": dict(Counter(s.program for s in ds.students.values())),
    }
    return ds, notes, base


def fold_figures(ds: Dataset, notes: dict, base: Schedule | None) -> dict:
    """2026-11-20 (the owner: Erin does not need notes about classes no program uses): how many classes and sections
    are classes the programs use (scheduler/program_use.py, on the dataset and the Master seed rows, as Upload reads
    it), and how many marked lines Upload folds at the convert and at the check, by kind (src/lib/warning-fold.ts)."""
    seed = [(a, c, k) for (a, c), k in base.assignments.items()] if base is not None else []
    use = program_courses(ds, seed)
    courses = {s.course for s in ds.sections.values()}

    def folded(about: dict) -> bool:
        if use is None:
            return False
        if about["kind"] == "room_unknown":
            return not any(is_program_section(use, k) for k in about.get("sections") or ())
        return not is_program_section(use, about.get("section") or "")

    convert = Counter(m["kind"] for m in notes["convert_inventory"] if folded(m))
    check = Counter(w["about"]["kind"] for w in notes["check_warning_rows"] if w.get("about") and folded(w["about"]))
    return {
        "program_courses": len(courses if use is None else use & courses),
        "courses": len(courses),
        "program_sections": sum(is_program_section(use, k) for k in ds.sections),
        "sections": len(ds.sections),
        "convert_folded": dict(sorted(convert.items())),
        "check_folded": dict(sorted(check.items())),
    }


def requests(ds: Dataset) -> int:
    return sum(len(ds.required_courses(a)) + len(ds.fill_by_seats(a)) + len(ds.unresolved_placements(a)) for a in ds.students)


def figures(ds: Dataset, sch, settings: Settings, elapsed_ms: float) -> dict:
    summ = summarize(ds, sch, settings)
    by_program = Counter(ds.students[u.andrew_id].program for u in sch.unplaced)
    by_course = Counter(u.course for u in sch.unplaced)
    return {
        "students": len(ds.students),
        "requests": requests(ds),
        "placed": len(sch.assignments),
        "unplaced": len(sch.unplaced),
        "unplaced_by_program": dict(sorted(by_program.items())),
        "unplaced_by_course": dict(by_course.most_common(12)),
        "unplaced_rows": [[u.andrew_id, u.course, u.reason[:160]] for u in sch.unplaced[:80]],
        "mon_thu_conflicts": len(hard_conflicts(ds, sch)),
        "friday_overlaps": len(friday_overlaps(ds, sch)),
        "tba_kept": len(unresolved_times(ds, sch)),
        "over_the_max": summ.over_capacity_sections,
        # 2026-11-10 (the room ceiling): every room moment past its seats, as "room · sections, students / seats"
        "rooms_past_seats": [f"{e.label}, {e.load} / {e.seats}" for e in over_max_events(ds, sch)[1]],
        "max_section_spread": summ.max_section_spread,
        "stopped_early": sch.stopped_early,
        "build_ms": round(elapsed_ms, 1),
    }


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("folder")
    p.add_argument("--json")
    # 2026-11-10: "Allow seats over the max" is gone; the flag is still read (and passed as the old setting, which the
    # engine drops) so an old command line runs and shows it changes nothing
    p.add_argument("--allow-over", action="store_true", help="ignored: the 'Allow seats over the max' switch is gone")
    p.add_argument("--no-seed", action="store_true", help="build without the Master letters as locked rows")
    # PR 4b-1: the engine never moves a room on its own; "all" accepts every recommendation the room check gives (the
    # Build page's one click), "none" accepts nothing (each room left as it is: the Master rows stay and the room is named past its seats)
    p.add_argument("--accept", choices=("none", "all"), default="none", help="room recommendations to accept")
    p.add_argument("--quiet", action="store_true")
    # 2026-11-20 (the owner: past a room's seats a build keeps only the Master sheet's own placements and rows saved
    # with the room confirmed): "master" passes the seed's rows as the Master sheet's own, as the app does on a first
    # build (the dataset's stored masterSeed); "hand" passes nothing protected, so the same locks read as a person's,
    # a rebuild's or an Ask lock with no room confirm, and the fire limit moves the ones in a room past its seats
    p.add_argument("--locks-as", choices=("master", "hand"), default="master",
                   help="whether the seed's locks are the Master sheet's own (protected past a room) or hand locks")
    p.add_argument("--map-answer", choices=("map", "sheet"), default="map",
                   help="the answer to each 'the Curriculum map lists one course, the sheet another' question")
    a = p.parse_args(argv)
    ds, notes, base = build_dataset(Path(a.folder), msda_answer=a.map_answer)
    programs = programs_ready(ds)
    settings = Settings.from_dict({"allow_over_capacity": True} if a.allow_over else {})
    seed = None if a.no_seed else base
    decisions = []
    if a.accept == "all":
        decisions = [d for r in room_check(ds, seed, set(programs) if programs else None).plan.recommendations
                     for d in r.decisions()]
    keep = (protected_pairs(seed, [(aid, c, k) for (aid, c), k in seed.assignments.items()], [])
            if seed is not None and a.locks_as == "master" else frozenset())
    t = time.perf_counter()
    sch = run(ds, settings, programs=programs, base=seed, decisions=decisions, keep_past_room=keep)
    elapsed = (time.perf_counter() - t) * 1000
    ds = sch.moved_dataset or ds  # PR 4b-1: read against the rooms the accepted decisions moved meetings to
    fold = fold_figures(ds, notes, base)
    notes = {k: v for k, v in notes.items() if k not in ("convert_inventory", "check_warning_rows")}
    out = {**notes, **fold, "programs_run": programs or "all", **figures(ds, sch, settings, elapsed),
           "room_decisions": [f"{d.section}: {d.why}" for d in sch.room_decisions],
           "room_recommendations": [r.words() for r in sch.room_recommendations],
           "fire_limit": [f"{f.andrew_id} {f.from_key} -> {f.to_key or 'unplaced'}" for f in sch.fire_limit],
           "fire_moved": sum(1 for f in sch.fire_limit if f.to_key), "fire_left": sum(1 for f in sch.fire_limit if not f.to_key),
           "room_flags": [f.words() for f in sch.room_flags]}
    text = json.dumps(out, indent=1)
    if a.json:
        Path(a.json).write_text(text + "\n", encoding="utf-8", newline="\n")
    if not a.quiet:
        print(text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
