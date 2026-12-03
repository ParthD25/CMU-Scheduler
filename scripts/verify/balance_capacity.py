"""Independent check of two scheduling rules (owner's words: "the limit we look at first is Maximum Enrollment;
sections are filled in the ratio of seats available: if one class has 2x the seats we go with that ratio").

Builds tiny synthetic datasets in code (no files, no real people, Andrew IDs are stu000...) and prints one
PASS/FAIL line per case, with the counts:

  1. proportional fill (20/40 seats -> ~10/20 of 30 students; 10/20/30 -> ~5/10/15; enrolled seats count as fill)
  2. a section without a max makes the course fall back to equal counts
  3. the spread metric is the largest |load - proportional target|, not max - min
  4. the max is respected while a seat is free; when every seat is taken everyone is still placed and flagged
  5. locked rows survive a rerun (engine `run(base=...)` and webapi `schedule` with locks: "keep")
  6. apply_room_caps (round 9): the limit is the smaller of the max and the room, with the right warnings
  7. the pre-flight wording speaks of the max (Maximum Enrollment), not the room
  8. the demo workbooks ("Load fake demo workbooks") built the way the browser builds them, Master letters kept:
     every course choice has a section, spread <= 2 (SPREAD_OK), no conflicts, nobody unplaced
  9. a room capacity edited in the app (round 9): max 40, room sheet 38, edited to 30 -> 30; cleared -> 38; the
     convert (apply_room_caps + validate) and the build (src/lib/rooms.ts withRoomCaps, run through node) agree
 10. the shared max (round 9, QA D1): two sections cross-listed in one room (maxes 2 and 31) are held against 33,
     not 2; a shared max under 5 reads "check the data", never "Over by N"

Run from the repository root:

    .venv/bin/python -I scripts/verify/balance_capacity.py

Exit status is 1 when any case fails. Prints counts only.
"""
from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))  # -I leaves the script dir and cwd off sys.path

import pandas as pd  # noqa: E402

from scheduler.engine import run  # noqa: E402
from scheduler.ingest import ImportReport  # noqa: E402
from scheduler.metrics import section_report, summarize  # noqa: E402
from scheduler.models import Dataset, Meeting, Program, Schedule, Section, Student  # noqa: E402
from scheduler.school_bundle import apply_room_caps  # noqa: E402
from scheduler.webapi import dataset_to_json, dispatch  # noqa: E402

COURSE = "95-703"
# distinct day/time slots so sibling sections can never clash with each other or anything else
SLOTS = [("MW", 9 * 60 + 30, 10 * 60 + 50), ("TR", 9 * 60 + 30, 10 * 60 + 50), ("F", 9 * 60, 11 * 60 + 50),
         ("MW", 14 * 60, 15 * 60 + 20)]
FAILS: list[str] = []


def report(case: str, ok: bool, detail: str) -> None:
    print(f"CASE {case} {'PASS' if ok else 'FAIL'}: {detail}")
    if not ok:
        FAILS.append(case)


def build(caps: tuple[int, ...], n_students: int, enrolled: tuple[int, ...] | None = None) -> Dataset:
    """One course with len(caps) sections (max = caps[i], already-enrolled = enrolled[i]) and n students who all need it."""
    enrolled = enrolled or tuple(0 for _ in caps)
    sections = {}
    for i, (cap, enr) in enumerate(zip(caps, enrolled)):
        days, start, end = SLOTS[i]
        s = Section(COURSE, chr(ord("A") + i), f"Course {COURSE}", 12, "F", [Meeting(days, start, end)], cap, enr)
        sections[s.key] = s
    students = {f"stu{i:03d}": Student(f"stu{i:03d}", "AIM") for i in range(n_students)}
    return Dataset(sections, students, {"AIM": Program("AIM", [COURSE], 0, 0)}, {})


def loads(ds: Dataset, sch: Schedule) -> dict[str, int]:
    """enrolled + placed per section key (what the owner calls the room's fill)."""
    counts = sch.section_counts()
    return {k: s.enrolled + counts.get(k, 0) for k, s in sorted(ds.sections.items())}


def proportional(ds: Dataset, total: int) -> dict[str, float]:
    """My own arithmetic for the target, independent of the engine: total * seats / all seats."""
    seats = sum(s.capacity for s in ds.sections.values())
    return {k: total * s.capacity / seats for k, s in sorted(ds.sections.items())}


def within(actual: dict[str, int], target: dict[str, float], tol: float = 1.0) -> bool:
    return all(abs(actual[k] - target[k]) <= tol for k in actual)


def fmt(d: dict) -> str:
    return ", ".join(f"{k.split()[-1]}={v if isinstance(v, int) else round(v, 2)}" for k, v in sorted(d.items()))


# ---- 1. proportional fill ------------------------------------------------------------------------------------
def case_1a() -> Dataset:
    ds = build((20, 40), 30)
    sch = run(ds)
    got = loads(ds, sch)
    target = proportional(ds, 30)  # 10 / 20
    equal = list(got.values()) == [15, 15]
    ok = not sch.unplaced and within(got, target) and not equal
    report("1a two sections 20/40 seats, 30 students", ok,
           f"loads {fmt(got)}; proportional target {fmt(target)}; equal-count split would be 15/15 -> "
           f"{'hit' if equal else 'avoided'}; unplaced={len(sch.unplaced)}")
    return ds


def case_1b() -> None:
    ds = build((10, 20, 30), 30)
    sch = run(ds)
    got = loads(ds, sch)
    target = proportional(ds, 30)  # 5 / 10 / 15
    ok = not sch.unplaced and within(got, target)
    report("1b three sections 10/20/30 seats, 30 students", ok,
           f"loads {fmt(got)}; proportional target {fmt(target)}; unplaced={len(sch.unplaced)}")


def case_1c() -> None:
    ds = build((20, 40), 30, enrolled=(0, 10))  # 10 already sitting in the 40-seat room
    sch = run(ds)
    got = loads(ds, sch)  # enrolled + placed
    placed = sch.section_counts()
    total = 30 + 10
    target = proportional(ds, total)  # 13.33 / 26.67 of the TOTAL fill
    ok = not sch.unplaced and within(got, target)
    report("1c 20/40 seats, 10 pre-enrolled in the 40-seat section, 30 students", ok,
           f"total loads (enrolled+placed) {fmt(got)}; placed only {fmt(placed)}; proportional target of the total "
           f"{total}: {fmt(target)}; unplaced={len(sch.unplaced)}")


# ---- 2. unknown capacity -> equal counts -----------------------------------------------------------------------
def case_2() -> None:
    ds = build((0, 40), 30)
    sch = run(ds)
    got = loads(ds, sch)
    ok = not sch.unplaced and within(got, {k: 15.0 for k in got})
    report("2 one section max 0 (unknown), other 40, 30 students", ok,
           f"loads {fmt(got)}; expected equal counts 15/15 (+-1); unplaced={len(sch.unplaced)}")


# ---- 3. spread metric ----------------------------------------------------------------------------------------
def case_3(ds_1a: Dataset) -> None:
    # (i) the engine's own result for case 1a
    sch = run(ds_1a)
    got = loads(ds_1a, sch)
    target = proportional(ds_1a, 30)
    my_spread = int(round(max(abs(got[k] - target[k]) for k in got)))
    max_min = max(got.values()) - min(got.values())
    rep = section_report(ds_1a, sch)
    engine_spread = int(rep["course_spread"].max())
    summ = summarize(ds_1a, sch).max_section_spread
    ok_i = summ == my_spread == engine_spread and summ != max_min
    report("3i spread on the engine's 20/40 result", ok_i,
           f"loads {fmt(got)}; summarize.max_section_spread={summ}; section_report.course_spread={engine_spread}; "
           f"my largest |load-target| rounded={my_spread}; max-min={max_min}")
    # (ii) a hand-made 15/15 split of the same course: the proportional rule says 5 off, max-min says 0
    hand = Schedule()
    for i, aid in enumerate(sorted(ds_1a.students)):
        hand.assignments[(aid, COURSE)] = f"{COURSE} A" if i < 15 else f"{COURSE} B"
    got_h = loads(ds_1a, hand)
    my_h = int(round(max(abs(got_h[k] - target[k]) for k in got_h)))
    max_min_h = max(got_h.values()) - min(got_h.values())
    summ_h = summarize(ds_1a, hand).max_section_spread
    ok_ii = summ_h == my_h and summ_h != max_min_h
    report("3ii spread on a hand-made 15/15 split of 20/40 seats", ok_ii,
           f"loads {fmt(got_h)}; summarize.max_section_spread={summ_h}; my largest |load-target| rounded={my_h}; "
           f"max-min={max_min_h}")


# ---- 4. the max is respected ---------------------------------------------------------------------------------
def case_4() -> None:
    ds = build((10, 10), 20)
    sch = run(ds)
    got = loads(ds, sch)
    summ = summarize(ds, sch)
    ok = not sch.unplaced and max(got.values()) <= 10 and summ.over_capacity_sections == 0
    report("4a two sections 10/10, 20 students", ok,
           f"loads {fmt(got)}; unplaced={summ.unplaced}; over_capacity_sections={summ.over_capacity_sections}")
    ds = build((10, 10), 25)
    sch = run(ds)
    got = loads(ds, sch)
    summ = summarize(ds, sch)
    rep = section_report(ds, sch)
    over_rows = int(rep["over_capacity"].sum())
    # 25 students, 20 seats: everyone placed, 5 seats over in total, every over row flagged, the two loads a seat apart
    ok = (summ.unplaced == 0 and len(sch.assignments) == 25 and sum(got.values()) == 25
          and summ.over_capacity_sections == over_rows == sum(1 for v in got.values() if v > 10)
          and summ.over_capacity_sections >= 1 and max(got.values()) - min(got.values()) <= 1)
    report("4b two sections 10/10, 25 students (5 more than the seats)", ok,
           f"loads {fmt(got)}; assignments={len(sch.assignments)}; unplaced={summ.unplaced}; "
           f"over_capacity_sections={summ.over_capacity_sections}; over_by={fmt(dict(zip(rep['course'] + ' ' + rep['section'], rep['over_by'].astype(int))))}")


# ---- 5. locks kept -------------------------------------------------------------------------------------------
def case_5() -> None:
    ds = build((20, 40), 30)
    locked_ids = sorted(ds.students)[:5]
    small = f"{COURSE} A"
    # (i) the engine directly
    base = Schedule()
    for aid in locked_ids:
        base.assignments[(aid, COURSE)] = small
        base.locked.add((aid, COURSE))
    sch = run(ds, base=base)
    kept = sum(1 for aid in locked_ids if sch.assignments.get((aid, COURSE)) == small and (aid, COURSE) in sch.locked)
    got = loads(ds, sch)
    ok_i = kept == 5 and not sch.unplaced and within(got, proportional(ds, 30))
    report("5i engine run(base=) with 5 locked rows in the 20-seat section", ok_i,
           f"locked rows still in place={kept}/5; loads {fmt(got)}; unplaced={len(sch.unplaced)}")
    # (ii) the HTTP-shaped op: assignments rows [andrew_id, course, section_key, locked] and locks: "keep"
    body = {"op": "schedule", "dataset": dataset_to_json(ds), "settings": {}, "programs": [], "locks": "keep",
            "assignments": [[aid, COURSE, small, True] for aid in locked_ids], "unplaced": []}
    out = dispatch(body)
    rows = {(a, c): (k, locked) for a, c, k, locked in out["assignments"]}
    kept_rows = sum(1 for aid in locked_ids if rows.get((aid, COURSE)) == (small, True))
    counts: dict[str, int] = {}
    for _, _, k, _ in out["assignments"]:
        counts[k] = counts.get(k, 0) + 1
    ok_ii = kept_rows == 5 and out.get("kept_locked") == 5 and not out["unplaced"] and within(counts, proportional(ds, 30))
    report("5ii webapi schedule op, locks: keep, 5 locked rows", ok_ii,
           f"locked rows unchanged={kept_rows}/5; response kept_locked={out.get('kept_locked')}; loads {fmt(counts)}; "
           f"unplaced={len(out['unplaced'])}; lock warning present={any('locked' in w for w in out['warnings'])} (a count only since the code review)")


# ---- 6. apply_room_caps -----------------------------------------------------------------------------------------
def case_6() -> None:
    sections = pd.DataFrame([
        # (a) max 40, room of 63: the max is the limit (the smaller)
        {"course": "95-703", "section": "A", "capacity": 40, "typed_capacity": 0, "enrolled": 0, "room": "HBH 1002"},
        # (b) max 40, room of 30: the room is the limit (the smaller), flagged
        {"course": "95-703", "section": "B", "capacity": 40, "typed_capacity": 0, "enrolled": 0, "room": "HBH 2000"},
        # (c) max blank (0), room of 63: the room becomes the limit, flagged
        {"course": "95-703", "section": "C", "capacity": 0, "typed_capacity": 0, "enrolled": 0, "room": "HBH 1002"},
        # (d) max blank and no room: nothing known
        {"course": "95-703", "section": "D", "capacity": 0, "typed_capacity": 0, "enrolled": 0, "room": ""},
    ])
    rooms = pd.DataFrame([{"room": "HBH 1002", "capacity": 63}, {"room": "HBH 2000", "capacity": 30}])
    rep = ImportReport()
    out = apply_room_caps(sections, rooms, rep).set_index("section")
    cap = {k: int(out.loc[k, "capacity"]) for k in "ABCD"}
    room_cap = {k: int(out.loc[k, "room_capacity"]) for k in "ABCD"}
    typed = {k: out.loc[k, "max_enrollment"] for k in "ABCD"}
    w = rep.warnings
    print(f"  apply_room_caps warnings: {len(w)}")
    for line in w:
        print(f"    - {line[:80]}")
    warn_a = [x for x in w if "95-703 A" in x]
    warn_b = [x for x in w if "95-703 B" in x and "max 40" in x and "the room's 30 seats are the limit" in x]
    warn_c = [x for x in w if "95-703 C" in x and "no Maximum Enrollment" in x and "63" in x]
    warn_d = [x for x in w if "no max and no known room" in x]
    report("6a max 40 in a 63-seat room", cap["A"] == 40 and room_cap["A"] == 63 and typed["A"] == 40 and not warn_a,
           f"capacity={cap['A']} room_capacity={room_cap['A']} max_enrollment={typed['A']} warnings about it={len(warn_a)}")
    report("6b max 40 in a 30-seat room", cap["B"] == 30 and room_cap["B"] == 30 and typed["B"] == 40 and len(warn_b) == 1,
           f"capacity={cap['B']} room_capacity={room_cap['B']} max_enrollment={typed['B']} 'room is the limit' "
           f"warnings={len(warn_b)}")
    report("6c max blank in a 63-seat room", cap["C"] == 63 and room_cap["C"] == 63 and typed["C"] is None and len(warn_c) == 1,
           f"capacity={cap['C']} room_capacity={room_cap['C']} max_enrollment={typed['C']} 'room used' warnings={len(warn_c)}")
    report("6d max blank and no room", cap["D"] == 0 and room_cap["D"] == 0 and len(warn_d) == 1,
           f"capacity={cap['D']} room_capacity={room_cap['D']} 'no max known' warnings={len(warn_d)}")


# ---- 7. pre-flight wording -------------------------------------------------------------------------------------
def case_7() -> None:
    ds = build((20, 40), 30)
    sched = dispatch({"op": "schedule", "dataset": dataset_to_json(ds), "settings": {}, "programs": [],
                      "locks": "keep", "assignments": [], "unplaced": []})
    # schedule / report answers carry no pre-flight; the export op without a file does (the Mark-final gate)
    run_meta = {"term": "Fall 2027", "number": 1, "status": "draft", "practice": True, "data_mode": "synthetic"}
    out = dispatch({"op": "export", "dataset": dataset_to_json(ds), "assignments": sched["assignments"],
                    "unplaced": sched["unplaced"], "settings": {}, "run": run_meta})
    checks = {c["id"]: c for c in out["preflight"]["checks"]}
    cap = checks.get("over_capacity") or {}
    text = f"{cap.get('title', '')} | {cap.get('detail', '')}"
    ok = (bool(cap) and "Maximum Enrollment" in text and "max" in text.lower()
          and "room capacity" not in text.lower() and cap.get("status") == "ok")
    print(f"  preflight capacity check: id={cap.get('id')!r} status={cap.get('status')!r}")
    print(f"    title : {cap.get('title')!r}")
    print(f"    detail: {cap.get('detail')!r}")
    report("7 pre-flight capacity check wording", ok,
           f"mentions 'Maximum Enrollment'={'Maximum Enrollment' in text}; says 'room capacity'="
           f"{'room capacity' in text.lower()}; checks returned={list(checks)}")
    # same wording when a section is over: 10/10 seats, 25 students
    ds2 = build((10, 10), 25)
    s2 = dispatch({"op": "schedule", "dataset": dataset_to_json(ds2), "settings": {}, "programs": [],
                   "locks": "keep", "assignments": [], "unplaced": []})
    o2 = dispatch({"op": "export", "dataset": dataset_to_json(ds2), "assignments": s2["assignments"],
                   "unplaced": s2["unplaced"], "settings": {}, "run": run_meta})
    cap2 = next(c for c in o2["preflight"]["checks"] if c["id"] == "over_capacity")
    print(f"    over detail: {cap2['detail'][:120]!r}")
    ok2 = (cap2["status"] == "warn" and "Maximum Enrollment" in cap2["detail"]
           and "room capacity" not in cap2["detail"].lower()
           and cap2["detail"].startswith(f"{s2['summary']['over_capacity_sections']} over the max: "))
    report("7b pre-flight wording when sections are over", ok2,
           f"status={cap2['status']}; summary.over_capacity_sections={s2['summary']['over_capacity_sections']}")


def case_8() -> None:
    """Round 8.1: the 12-student demo the Upload page loads, converted, checked, every choice answered "Either: fill
    by seats", the Master sheet's letters kept as locked rows (seedFromMaster, mirrored in the test suite)."""
    import importlib.util
    import tempfile

    from scheduler.school_synth import write_school_workbooks

    def load(name: str, path: Path):
        spec = importlib.util.spec_from_file_location(name, path)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod

    browser = load("compare_fill_by_seats", ROOT / "scripts" / "compare_fill_by_seats.py")
    seed = load("demo_seed", ROOT / "tests" / "test_school_bundle_synthetic.py")._seed_from_master
    with tempfile.TemporaryDirectory() as tmp:
        write_school_workbooks(tmp, n_students=12)
        bundle = browser.convert(Path(tmp))
    items = bundle.get("choice_items") or []
    unavailable = [(i["id"], o["course"]) for i in items for o in i["options"] if o.get("available") is not True]
    checked = browser.validate(bundle)
    dataset = browser.apply_picks(checked["dataset"], items, lambda _item: browser.FILL_BY_SEATS)
    locked = seed(dataset, bundle["schedule"]["rows"])
    out = dispatch({"op": "schedule", "dataset": dataset, "settings": {}, "programs": [], "locks": "keep",
                    "assignments": locked, "unplaced": []})
    sm = out["summary"]
    worst = sorted(out["section_report"], key=lambda r: -r["course_spread"])[:3]
    print(f"  demo: {len(dataset['students'])} students, {len(items)} choices ({len(unavailable)} options without a"
          f" section), {len(locked)} kept letters, spread {sm['max_section_spread']}, conflicts {sm['hard_conflicts']},"
          f" unplaced {sm['unplaced']}")
    print("  worst courses: " + ", ".join(f"{r['course']} {r['section']} {r['total_load']}/{r['target']}" for r in worst))
    report("8 demo build with the Master letters kept", bundle["ok"] and checked["ok"] and not unavailable
           and sm["max_section_spread"] <= 2 and sm["hard_conflicts"] == 0 and sm["unplaced"] == 0
           and out["kept_locked"] == len(locked),
           f"choices without a section={unavailable}; spread={sm['max_section_spread']}; "
           f"conflicts={sm['hard_conflicts']}; unplaced={sm['unplaced']}")


# ---- 9. a room capacity edited in the app ------------------------------------------------------------------------
def _build_limits(dataset: dict, caps: list[dict]) -> list[int]:
    """The build's rule (src/lib/rooms.ts withRoomCaps) on the dataset JSON as validate answered it, through node."""
    import json
    import subprocess

    code = ("const {withRoomCaps}=await import('./src/lib/rooms.ts');let s='';process.stdin.on('data',d=>s+=d)"
            ".on('end',()=>{const {ds,caps}=JSON.parse(s);"
            "console.log(JSON.stringify(withRoomCaps(ds,caps).sections.map(x=>x.capacity)))})")
    out = subprocess.run(["node", "--no-warnings", "--input-type=module", "-e", code], cwd=ROOT, check=True,
                         input=json.dumps({"ds": dataset, "caps": caps}), capture_output=True, text=True)
    return json.loads(out.stdout)


def _browser_dataset(sections: pd.DataFrame) -> dict:
    """The convert's sections CSV through validate, then camelCase the way api.ts hands it to the browser."""
    import base64

    from scheduler.webapi import _sections_csv

    def spec(name: str, text: str) -> dict:
        return {"name": name, "data": base64.b64encode(text.encode()).decode()}

    text = _sections_csv(sections.assign(days="MW", start="9:30AM", end="10:50AM", units=12, title="Synthetic"))
    out = dispatch({"op": "validate", "files": {"sections": spec("sections.csv", text),
                                                "students": spec("students.csv", "andrew_id,program\nstu001,P\n"),
                                                "programs": spec("programs.csv", "program,course\nP,90-819\n")}})
    secs = out["dataset"]["sections"]
    marker = {"recordsMax": True} if out["dataset"].get("records_max") else {}  # round 9 review
    return {"v": 1, **marker, "students": [], "programs": [], "exemptions": {}, "sections": [
        {**{k: v for k, v in x.items() if k not in ("room_capacity", "max_enrollment")},
         **({"roomCapacity": x["room_capacity"]} if "room_capacity" in x else {}),
         **({"maxEnrollment": x["max_enrollment"]} if "max_enrollment" in x else {})} for x in secs]}


def case_9() -> None:
    from scheduler.rooms import normalize_room, room_overrides_from

    sections = pd.DataFrame([
        {"course": "90-819", "section": "A", "capacity": 40, "typed_capacity": 0, "enrolled": 0, "room": "HBH 1006"},
    ])
    rooms = pd.DataFrame([{"room": "HBH 1006", "capacity": 38}])
    cap30 = [{"key": normalize_room("HBH 1006"), "room": "HBH 1006", "seats": 30,
              "updatedBy": "staff@cmu.edu", "updatedAt": "2026-10-26T12:00:00Z"}]
    edited = apply_room_caps(sections, rooms, ImportReport(), overrides=room_overrides_from([{"room": "HBH 1006", "seats": 30}]))
    plain = apply_room_caps(sections, rooms, ImportReport())
    ds_edited, ds_plain = _browser_dataset(edited), _browser_dataset(plain)
    convert = (int(edited.iloc[0]["capacity"]), int(plain.iloc[0]["capacity"]))
    validated = (ds_edited["sections"][0]["capacity"], ds_plain["sections"][0]["capacity"])
    build_edit = _build_limits(ds_plain, cap30)[0]  # a convert before the edit, built after it
    build_cleared = _build_limits(ds_edited, [])[0]  # converted with the edit, built after it was cleared
    build_kept = _build_limits(ds_edited, cap30)[0]
    print(f"  convert: edited {convert[0]}, plain {convert[1]}; validate: {validated}; build: edit {build_edit}, "
          f"cleared {build_cleared}, kept {build_kept}")
    report("9 a room edited to 30 (max 40, sheet 38), then cleared",
           convert == (30, 38) and validated == (30, 38) and build_edit == 30 and build_cleared == 38 and build_kept == 30,
           f"convert={convert} validate={validated} build edit={build_edit} cleared={build_cleared} kept={build_kept}")


# ---- 10. the shared max ----------------------------------------------------------------------------------------------
def case_10() -> None:
    mw = [Meeting("MW", 9 * 60 + 30, 10 * 60 + 50)]
    big = Section("94-834", "B2", "Synthetic", 6, "2", mw, 31, 0, "HBH 1002")
    small = Section("94-431", "B2", "Synthetic", 6, "2", mw, 2, 0, "HBH 1002")
    students = {f"stu{i:03d}": Student(f"stu{i:03d}", "P") for i in range(33)}
    ds = Dataset({big.key: big, small.key: small}, students, {"P": Program("P", [], 0, 0)}, {})
    sch = Schedule()
    for i, aid in enumerate(sorted(students)):
        sch.assignments[(aid, "94-834" if i < 31 else "94-431")] = big.key if i < 31 else small.key
    rep = section_report(ds, sch).set_index("section")
    row = rep.loc["B2"].reset_index()
    shared = {r.course: (int(r.group_load), int(r.shared_max), int(r.over_by), bool(r.check_data)) for r in row.itertuples()}
    tiny_a = Section("90-801", "A1", "Synthetic", 6, "1", mw, 2, 0, "HBH 2003")
    tiny_b = Section("90-802", "A1", "Synthetic", 6, "1", mw, 2, 0, "HBH 2003")
    ds2 = Dataset({tiny_a.key: tiny_a, tiny_b.key: tiny_b}, students, {"P": Program("P", [], 0, 0)}, {})
    sch2 = Schedule()
    for i, aid in enumerate(sorted(students)[:6]):
        sch2.assignments[(aid, "90-801")] = tiny_a.key
    rep2 = section_report(ds2, sch2)
    flagged = [(r.course, bool(r.check_data), int(r.over_by), r.capacity_note[:60]) for r in rep2.itertuples()]
    print(f"  shared 31 + 2: {shared}; tiny 2 + 2: {flagged}")
    report("10a cross-listed maxes 2 and 31 share 33", all(v == (33, 33, 0, False) for v in shared.values()),
           f"per section (group load, shared max, over by, check data)={shared}")
    report("10b a shared max under 5 reads 'check the data'",
           all(f[1] and "check the data" in f[3] and not f[3].startswith("Over") for f in flagged), f"rows={flagged}")


def main() -> int:
    ds_1a = case_1a()
    case_1b()
    case_1c()
    case_2()
    case_3(ds_1a)
    case_4()
    case_5()
    case_6()
    case_7()
    case_8()
    case_9()
    case_10()
    print(f"\n{'ALL PASS' if not FAILS else 'FAILED: ' + ', '.join(FAILS)}")
    return 1 if FAILS else 0


if __name__ == "__main__":
    sys.exit(main())
