"""Engine ops through dispatch() and the api/engine.py handler (docs/API_CONTRACT.md §2)."""
import base64
import copy
import importlib.util
import io
import json
import time
from pathlib import Path

import pandas as pd
import pytest
from openpyxl import load_workbook

from scheduler import synth
from scheduler.exports import CONFLICT_SHEETS_REGENERATED, import_assignments
from scheduler.models import Meeting, Schedule, Unplaced
from scheduler.overrides import preview_move, suggest_fix
from scheduler.webapi import (
    UNMET_SAVED_FIX,
    PayloadError,
    dataset_from_json,
    dataset_to_json,
    dispatch,
    schedule_from_json,
    schedule_to_json,
)

ROOT = Path(__file__).resolve().parents[1]
KINDS = ("sections", "students", "programs", "program_settings", "exemptions")
RUN = {"term": "Fall 2027", "number": 3, "status": "draft", "practice": False, "data_mode": "synthetic"}


def _files(folder: Path) -> dict:
    return {k: {"name": f"{k}.csv", "data": base64.b64encode((folder / f"{k}.csv").read_bytes()).decode()}
            for k in KINDS}


def _schedule(dataset, **extra) -> dict:
    # a normal build models the browser, which always sends an explicit TBA answer; these op tests are about locks,
    # moves and reports, not the TBA question, so they run with place_tba true (include). A build whose wire omits
    # place_tba reads as exclude; that default is covered in test_place_tba.py. An `extra` settings value overrides this.
    return dispatch({"op": "schedule", "dataset": dataset, "settings": {"place_tba": True}, "programs": [],
                     "locks": "keep", "assignments": [], "unplaced": [], **extra})


def _state(dataset, result, **extra) -> dict:
    return {"dataset": dataset, "assignments": result["assignments"], "unplaced": result["unplaced"], "settings": {},
            **extra}


def _xlsx(file: dict) -> dict:
    return pd.read_excel(io.BytesIO(base64.b64decode(file["data"])), sheet_name=None, header=None)


@pytest.fixture(scope="module")
def dataset(sample_dir):
    out = dispatch({"op": "validate", "files": _files(sample_dir)})
    assert out["ok"], out["errors"]
    return out["dataset"]


@pytest.fixture(scope="module")
def first(dataset):
    return _schedule(dataset)


@pytest.fixture(scope="module")
def sch(dataset, first):
    return schedule_from_json(first["assignments"], first["unplaced"], dataset_from_json(dataset))[0]


def test_dataset_and_assignments_round_trip(sample_ds, dataset, first, sch):
    ds = dataset_from_json(dataset)
    assert dataset_to_json(ds) == dataset
    assert (ds.sections, ds.programs, ds.exemptions) == (sample_ds.sections, sample_ds.programs, sample_ds.exemptions)
    assert {a: s.program for a, s in ds.students.items()} == {a: s.program for a, s in sample_ds.students.items()}
    assert schedule_to_json(sch) == (first["assignments"], first["unplaced"])
    report = dispatch({"op": "report", **_state(dataset, first)})
    assert report["summary"] == first["summary"] and report["practice"] is False
    assert report["section_report"][0]["key"] == f"{report['section_report'][0]['course']} " \
                                                 f"{report['section_report'][0]['section']}"


def test_program_sheet_round_trips_and_is_absent_when_empty(dataset, sample_dir):
    """#111: a program's Conflict Sheets tab survives dataset JSON both ways and the validate op's fallback programs
    (the term's programs when no programs file is uploaded); a program with no tab has no `sheet` key, so an older
    dataset keeps its id. Fails before: _program dropped it and program_to_json never wrote it."""
    assert all("sheet" not in p for p in dataset["programs"])
    with_sheet = copy.deepcopy(dataset)
    with_sheet["programs"][0]["sheet"] = "HCAIT"
    back = dataset_to_json(dataset_from_json(with_sheet))
    assert back["programs"][0]["sheet"] == "HCAIT" and all("sheet" not in p for p in back["programs"][1:])
    files = {k: v for k, v in _files(sample_dir).items() if k in ("sections", "students")}
    out = dispatch({"op": "validate", "files": files, "fallback_programs": with_sheet["programs"]})
    assert out["ok"], out["errors"]
    assert {p["name"]: p.get("sheet") for p in out["dataset"]["programs"]} == {
        p["name"]: p.get("sheet") for p in with_sheet["programs"]}
    with pytest.raises(PayloadError):
        dispatch({"op": "validate", "files": files,
                  "fallback_programs": [{**with_sheet["programs"][0], "sheet": "x" * 41}]})


def test_locked_bida_rerun_through_json(dataset, first):
    """Same as test_engine's lock test, but through the JSON op: locks kept, MISM untouched."""
    ds = dataset_from_json(dataset)
    base = copy.deepcopy(first["assignments"])
    i = next(i for i, (a, c, _, _) in enumerate(base) if c == "95-891" and ds.students[a].program == "BIDA")
    aid, course, current, _ = base[i]
    other = next(s.key for s in ds.sections_for(course) if s.key != current)
    base[i] = [aid, course, other, True]
    out = _schedule(dataset, programs=["bida"], assignments=base, unplaced=first["unplaced"])
    assert [aid, course, other, True] in out["assignments"]
    mism = lambda rows: {(a, c): k for a, c, k, _ in rows if ds.students[a].program == "MISM"}  # noqa: E731
    assert mism(out["assignments"]) == mism(first["assignments"])
    assert out["summary"]["hard_conflicts"] == 0
    assert out["kept_locked"] == 1 and out["warnings"] == []  # keeping a lock is the normal outcome: a count, no warning
    assert set(out["timings"]) == {"inputs", "place", "second_pass", "rebalance", "verify", "reports"}
    ignored = _schedule(dataset, programs=["BIDA"], locks="ignore", assignments=base, unplaced=first["unplaced"])
    assert not any(locked for *_, locked in ignored["assignments"])
    assert ignored["kept_locked"] == 0 and not ignored["warnings"]
    assert first["kept_locked"] == 0 and not first["warnings"]  # no base: nothing kept, nothing said


def test_dropped_base_rows_warn(dataset, first):
    base = first["assignments"] + [["zzz99", "95-891", "95-891 A", True]]
    out = _schedule(dataset, assignments=base)
    assert any(w.startswith("1 assignment(s)") and "zzz99 95-891 A" in w for w in out["warnings"])
    with pytest.raises(PayloadError, match="does not match the dataset"):  # every other op refuses unknown rows
        dispatch({"op": "report", **_state(dataset, first), "assignments": base})


def test_settings_bounds_and_practice(dataset, sample_ds):
    stray = _schedule(dataset, settings={"some_retired_setting": True})  # unknown keys are ignored, never stored
    assert stray["summary"]["hard_conflicts"] == 0
    assert "some_retired_setting" not in stray["settings"]
    with pytest.raises(PayloadError, match="'weight_balance' must be a number from 1 to 30"):
        _schedule(dataset, settings={"weight_balance": 0})
    with pytest.raises(PayloadError, match="'seed' must be an integer"):
        _schedule(dataset, settings={"seed": 1.5})
    with pytest.raises(PayloadError, match="unknown program"):
        _schedule(dataset, programs=["NOPE"])
    assert _schedule({**dataset, "exemptions": {}})["practice"] is True


def test_preview_move_lists_every_section(dataset, first):
    ds = dataset_from_json(dataset)
    aid, course, current, _ = next(r for r in first["assignments"] if r[1] == "94-700")
    out = dispatch({"op": "preview_move", **_state(dataset, first), "andrew_id": aid, "course": course})
    assert [c["section_key"] for c in out["candidates"]] == [s.key for s in ds.sections_for(course)]
    assert out["current"] == current and [c["section_key"] for c in out["candidates"] if c["is_current"]] == [current]
    for c in out["candidates"]:
        assert (c["verdict"] == "blocked") == bool(c["conflicts"])
        assert c["load_after"] == c["load_before"] + (0 if c["is_current"] else 1)
    best = next(c for c in out["candidates"] if c["section_key"] == out["best"])
    assert best["verdict"] != "blocked" and "Best fit" in best["notes"]
    with pytest.raises(PayloadError, match="unknown student"):
        dispatch({"op": "preview_move", **_state(dataset, first), "andrew_id": "nobody", "course": course})


def test_suggest_fix_kinds(tiny_ds):
    aid = "stu00"  # 95-891 A clashes with 15-112 A; 95-891 B clashes with 94-700 A1
    sch = Schedule({(aid, "15-112"): "15-112 A", (aid, "94-700"): "94-700 A1"}, set(), [Unplaced(aid, "95-891", "")])
    fix = suggest_fix(tiny_ds, sch, aid, "95-891")
    assert fix["kind"] == "move" and fix["move"]["from"] == "94-700 A1" and fix["move"]["to"] in ("94-700 A2",
                                                                                                    "94-700 B1")
    # 2026-11-05: the move names how the section differs and lists every real alternate of the blocker that frees B
    assert fix["text"].startswith("Move 94-700 A1 → ") and fix["text"].endswith(", then 95-891 fits in B")
    assert "(" in fix["text"] and {a["frees"] for a in fix["alternates"]} == {"95-891 B"}
    assert {a["key"] for a in fix["alternates"]} == {"94-700 A2", "94-700 B1"} and fix["alternates"][0]["key"] == fix["move"]["to"]
    sch.locked.add((aid, "94-700"))
    fix = suggest_fix(tiny_ds, sch, aid, "95-891")
    assert (fix["kind"], fix["text"]) == ("unlock", "Unlock 94-700 A1 and re-run")
    assert {a["key"] for a in fix["alternates"]} == {"94-700 A2", "94-700 B1"}
    tiny_ds.sections["95-891 B"].meetings = [Meeting("MW", 600, 640)]  # both sections now hit the only 15-112
    sch = Schedule({(aid, "15-112"): "15-112 A"}, set(), [Unplaced(aid, "95-891", "")])
    assert suggest_fix(tiny_ds, sch, aid, "95-891") == {"kind": "none", "text": "No single move frees a section",
                                                        "alternates": []}


def _moves(ds, sch):
    """(andrew_id, course, current, conflict-free target, conflicting target) for students that have both."""
    for (aid, course), key in sorted(sch.assignments.items()):
        alts = [s.key for s in ds.sections_for(course) if s.key != key]
        free = [k for k in alts if preview_move(ds, sch, aid, course, k).ok]
        blocked = [k for k in alts if not preview_move(ds, sch, aid, course, k).ok]
        if free and blocked:
            yield aid, course, key, free[0], blocked[0]


def test_apply_move_refuses_a_clash_even_forced_and_adds_swaps_and_locks(dataset, first, sch):
    """Re-pinned 2026-11-10 (PR 2; review item 2): `force: true` used to save a Monday-to-Thursday clash through this
    op ("forced": true). The op now refuses it from the validator's verdict whatever the body says, with the real
    alternates, and its answer has no "forced"."""
    ds = dataset_from_json(dataset)
    aid, course, current, ok, clash = next(_moves(ds, sch))
    body = {"op": "apply_move", **_state(dataset, first), "andrew_id": aid, "course": course}
    with pytest.raises(PayloadError, match=f"{clash} conflicts with"):
        dispatch({**body, "to": clash, "lock": True, "force": True})
    moved = dispatch({**body, "to": ok, "lock": True, "force": True})  # a `force` an old client sends is ignored
    assert "forced" not in moved and [aid, course, ok, True] in moved["assignments"]
    extra = next(c for c in ds.sections if ds.sections[c].course != course
                 and (aid, ds.sections[c].course) not in sch.assignments)
    add_course = ds.sections[extra].course
    add_key = extra
    added = dispatch({"op": "apply_move", **_state(dataset, first), "andrew_id": aid, "course": add_course,
                      "to": add_key, "lock": True})
    assert added["from"] is None and [aid, add_course, add_key, True] in added["assignments"]
    other = next((c, k) for (a, c), k in sch.assignments.items() if a == aid and c != course)
    swapped = dispatch({"op": "apply_move", **_state(dataset, first), "andrew_id": aid, "course": add_course,
                        "to": add_key, "lock": True, "also_drop": other[0]})
    assert swapped["also_drop"] == other[0] and not any(r[0] == aid and r[1] == other[0] for r in swapped["assignments"])
    exempt = {**dataset, "exemptions": {**dataset.get("exemptions", {}), aid: [add_course]}}
    # 2026-11-09: the hand "override exemption" is gone: a placement into an exempt course is refused, so the move
    # op agrees with the save gate (store.ts createVersion); the exemption is removed on Upload first
    with pytest.raises(PayloadError, match=f"{aid} is exempt from {add_course} this term"):
        dispatch({"op": "apply_move", **_state(exempt, first), "andrew_id": aid, "course": add_course,
                  "to": add_key, "lock": True})
    locked_state = {"assignments": moved["assignments"], "unplaced": moved["unplaced"]}
    rerun = dispatch({"op": "schedule", "dataset": dataset, "settings": {}, "programs": [],
                      "assignments": locked_state["assignments"], "unplaced": locked_state["unplaced"],
                      "locks": "keep"})
    assert [aid, course, ok, True] in rerun["assignments"]


def test_apply_move_swap_checks_the_week_after_the_drop(tiny_ds):
    """PR #131 review (Codex): a swap whose new section clashes only with the course being dropped is clash-free once
    that course is gone, so it is saved in one step; a clash with a course the student keeps is still refused."""
    # stu00 holds 15-112 A (MW 9:30) and 95-891 B (TR 2:00); 95-891 A (MW 9:30) clashes with 15-112 A only
    sch = Schedule({("stu00", "15-112"): "15-112 A", ("stu00", "95-891"): "95-891 B"}, set(), [])
    rows, unplaced = schedule_to_json(sch)
    body = {"op": "apply_move", "dataset": dataset_to_json(tiny_ds), "assignments": rows, "unplaced": unplaced,
            "settings": {}, "andrew_id": "stu00", "course": "95-891", "to": "95-891 A", "lock": True}
    with pytest.raises(PayloadError, match="95-891 A conflicts with 15-112 A"):
        dispatch(body)  # without the drop the clash stands
    swapped = dispatch({**body, "also_drop": "15-112"})
    assert "forced" not in swapped and swapped["also_from"] == "15-112 A"
    mine = {r[1]: r[2] for r in swapped["assignments"] if r[0] == "stu00"}
    assert mine == {"95-891": "95-891 A"}
    # round 5 (review, 2026-11-22): the swap leaves 15-112 with no course, and the reconcile lists it (facts, no search)
    assert ["stu00", "15-112", "requirement not met: this student still needs 15-112, and had no course for it when a "
                               "change was saved."] in swapped["unplaced"]
    assert swapped["summary"]["hard_conflicts"] == 0
    # a clash with a course the student keeps is still refused, whatever is dropped
    sch2 = Schedule({("stu00", "15-112"): "15-112 A", ("stu00", "95-891"): "95-891 B", ("stu00", "94-700"): "94-700 B1"},
                    set(), [])
    rows2, unplaced2 = schedule_to_json(sch2)
    refused = {**body, "assignments": rows2, "unplaced": unplaced2, "also_drop": "94-700", "force": True}
    sent = copy.deepcopy(refused)
    with pytest.raises(PayloadError, match="95-891 A conflicts with 15-112 A"):
        dispatch(refused)
    # 2026-11-10: a refused swap leaves no trace of its drop: the op answers nothing but the refusal, and the state it
    # was sent is as it was (the drop happened on the request's own copy)
    assert refused == sent and ["stu00", "94-700", "94-700 B1", False] in refused["assignments"]


def test_apply_move_refuses_a_mon_thu_clash_from_the_verdict_with_the_alternates(tiny_ds):
    """2026-11-10 (PR 2; review item 2): the Python move op used to check only exempt, room and max and then let
    `force: true` past the clash. It now reads CLASH_MON_THU from the validator's verdict and refuses it like the save
    gate, naming the sections that fit instead; a Friday overlap is still allowed."""
    sch = Schedule({("stu00", "15-112"): "15-112 A", ("stu00", "95-891"): "95-891 B"}, set(), [])
    rows, unplaced = schedule_to_json(sch)
    body = {"op": "apply_move", "dataset": dataset_to_json(tiny_ds), "assignments": rows, "unplaced": unplaced,
            "settings": {}, "andrew_id": "stu00", "course": "95-891", "to": "95-891 A", "lock": True}
    for extra in ({}, {"force": True}, {"force": True, "confirm_over_capacity": True}):
        with pytest.raises(PayloadError) as err:
            dispatch({**body, **extra})
        assert str(err.value).startswith("95-891 A conflicts with 15-112 A") and "fit" in str(err.value), str(err.value)


def test_apply_move_and_drop(dataset, first, sch):
    aid, course, current, ok, clash = next(_moves(dataset_from_json(dataset), sch))
    body = {"op": "apply_move", **_state(dataset, first), "andrew_id": aid, "course": course}
    with pytest.raises(PayloadError, match=f"{clash} conflicts with"):
        dispatch({**body, "to": clash, "lock": True})
    out = dispatch({**body, "to": ok, "lock": True})
    assert out["from"] == current and out["diff_counts"] == {"changed": 1, "added": 0, "removed": 0}
    assert [aid, course, ok, True] in out["assignments"]
    dropped = dispatch({**body, "to": None, "lock": False})
    # round 5 (review, 2026-11-22): the row for what a drop leaves with no course is the reconcile's, and its fix is no
    # search (the "dropped by a manual change" row's search could offer a course Review refuses)
    assert dropped["diff_counts"]["removed"] == 1 and dropped["unplaced"] == [
        [aid, course, f"requirement not met: this student still needs {course}, and had no course for it when a change was "
                      "saved."]]
    assert dropped["suggest_fix"] == [UNMET_SAVED_FIX]


def test_reimport_rejects_with_rows_and_locks_changes(dataset, first, sch, tmp_path):
    ds = dataset_from_json(dataset)
    exported = dispatch({"op": "export", **_state(dataset, first), "file": "schedule.xlsx", "run": RUN})["file"]
    df = pd.read_excel(io.BytesIO(base64.b64decode(exported["data"])), sheet_name="Assignments")
    moves = _moves(ds, sch)
    good_aid, good_course, _, good_key, _ = next(moves)
    bad_aid, bad_course, _, _, bad_key = next(m for m in moves if m[0] != good_aid)
    row = lambda aid, course: int(df.index[(df.andrew_id == aid) & (df.course == course)][0])  # noqa: E731
    good, bad = row(good_aid, good_course), row(bad_aid, bad_course)
    unknown = next(i for i in df.index if df.andrew_id[i] not in (good_aid, bad_aid))
    df.loc[good, "section"], df.loc[bad, "section"] = ds.sections[good_key].section, ds.sections[bad_key].section
    df.loc[unknown, "section"] = "ZZ"
    df.to_excel(tmp_path / "edited.xlsx", sheet_name="Assignments", index=False)
    file = {"name": "edited.xlsx", "data": base64.b64encode((tmp_path / "edited.xlsx").read_bytes()).decode()}
    out = dispatch({"op": "reimport", **_state(dataset, first), "file": file})
    rejected = {r["row"]: r["reason"] for r in out["rejected"]}
    assert rejected.keys() == {unknown + 2, bad + 2}  # spreadsheet rows (header = row 1)
    assert rejected[unknown + 2] == f"unknown section {df.course[unknown]} ZZ"
    assert rejected[bad + 2].startswith("conflicts with ")
    assert out["accepted"] == [{"row": good + 2, "andrew_id": good_aid, "course": good_course,
                                "from": sch.assignments[(good_aid, good_course)], "to": good_key}]
    assert [good_aid, good_course, good_key, True] in out["proposed_assignments"]  # applied as a lock
    assert out["unchanged"] == len(df) - 3 and out["missing_from_file"] == 0 and out["problems"] == []
    with pytest.raises(PayloadError, match="missing column section"):
        dispatch({"op": "reimport", **_state(dataset, first),
                  "file": {"name": "x.csv", "data": base64.b64encode(b"andrew_id,course\n").decode()}})


def test_export_files_stamps_and_preflight(dataset, first, sch):
    ds = dataset_from_json(dataset)
    body = {"op": "export", **_state(dataset, first), "run": RUN}
    out = dispatch(body)
    assert out["file"] is None and out["preflight"]["ok"]
    assert [c["id"] for c in out["preflight"]["checks"]] == ["conflicts", "integrity", "unit_target", "unplaced",
                                                             "over_capacity", "over_room", "practice", "data_mode"]
    files = {f: dispatch({**body, "file": f})["file"] for f in ("s3_rosters.xlsx", "schedule.xlsx",
                                                               "assignments.xlsx", "cheat_sheet.xlsx",
                                                               "conflict_sheets.xlsx", "advisor_BIDA.xlsx")}
    assert files["advisor_BIDA.xlsx"]["name"] == "DEMO_advisor_BIDA_Fall_2027_run3.xlsx"  # run number: two runs a day differ
    sheets = _xlsx(files["schedule.xlsx"])
    assert list(sheets)[0] == "Cover" and "DRAFT · Run #3" in sheets["Cover"][0].tolist()
    schedule = io.BytesIO(base64.b64decode(files["schedule.xlsx"]["data"]))
    schedule.name = "schedule.xlsx"
    back, problems = import_assignments(schedule, ds)  # the Cover sheet doesn't break re-import
    assert not problems and back.assignments == sch.assignments
    assigned = _xlsx(files["assignments.xlsx"])
    assert "Assignments" in assigned and assigned["Assignments"].iloc[0, 0] == "andrew_id"
    assert "name" in assigned["Assignments"].iloc[0].tolist()
    assert "Unplaced" in assigned
    assert "name" in assigned["Unplaced"].iloc[0].tolist()
    schedule_students = _xlsx(files["schedule.xlsx"])["Students"]
    assert "name" in schedule_students.iloc[0].tolist()
    rosters = load_workbook(io.BytesIO(base64.b64decode(files["s3_rosters.xlsx"]["data"])))
    roster_sheet = next(n for n in rosters.sheetnames if n not in ("Cover", "Index"))
    assert [c.value for c in rosters[roster_sheet][1]][:2] == ["andrew_id", "name"]
    for gone in ("s3_rosters.txt", "assignments.csv"):
        with pytest.raises(PayloadError, match="unknown export"):
            dispatch({**body, "file": gone})
    cheat = load_workbook(io.BytesIO(base64.b64decode(files["cheat_sheet.xlsx"]["data"])))
    assert cheat.sheetnames == ["Cover", "Mini 1", "Mini 2"] and cheat["Mini 1"].merged_cells.ranges
    conflicts = load_workbook(io.BytesIO(base64.b64decode(files["conflict_sheets.xlsx"]["data"])))
    assert "Cover" in conflicts.sheetnames and "BIDA" in conflicts.sheetnames
    assert conflicts["BIDA"].cell(1, 2).value == "Course No"
    final = dispatch({**body, "file": "schedule.xlsx", "run": {**RUN, "status": "final", "data_mode": "real"}})
    assert "Cover" not in _xlsx(final["file"])
    for bad in ("nope.xlsx", "advisor_NOPE.xlsx"):
        with pytest.raises(PayloadError):
            dispatch({**body, "file": bad})


def test_test_term_is_stamped_and_warned(dataset, first):
    """A test term (a rehearsal with copies of school files) says so on every file and in the checks; real data
    carries no stamp at all."""
    body = {"op": "export", **_state(dataset, first), "run": {**RUN, "data_mode": "test"}}
    out = dispatch(body)
    mode = next(c for c in out["preflight"]["checks"] if c["id"] == "data_mode")
    assert mode["status"] == "warn" and "TEST DATA" in mode["detail"]
    cover = _xlsx(dispatch({**body, "file": "schedule.xlsx"})["file"])["Cover"][0].tolist()
    assert "TEST DATA" in cover and "DRAFT · Run #3" in cover
    final = dispatch({**body, "file": "schedule.xlsx", "run": {**RUN, "status": "final", "data_mode": "test"}})
    assert "TEST DATA" in _xlsx(final["file"])["Cover"][0].tolist()  # final or not, a test file says so
    real = dispatch({**body, "run": {**RUN, "data_mode": "real"}})
    assert next(c for c in real["preflight"]["checks"] if c["id"] == "data_mode")["status"] == "ok"
    # round 9 (QA D4): a mode this build doesn't know reads as real data (no stamp, no prefix), never a 400
    odd = {**body, "run": {**RUN, "status": "final", "data_mode": "rehearsal"}}
    assert next(c for c in dispatch(odd)["preflight"]["checks"] if c["id"] == "data_mode")["status"] == "ok"
    odd_file = dispatch({**odd, "file": "schedule.xlsx"})["file"]
    assert "Cover" not in _xlsx(odd_file) and not odd_file["name"].startswith(("TEST_", "DEMO_"))


def test_preflight_catches_injected_conflict(dataset, first, sch):
    aid, course, _, _, clash = next(_moves(dataset_from_json(dataset), sch))
    rows = [[a, c, clash if (a, c) == (aid, course) else k, lk] for a, c, k, lk in first["assignments"]]
    out = dispatch({"op": "export", **_state(dataset, first), "assignments": rows, "run": RUN})
    checks = {c["id"]: c for c in out["preflight"]["checks"]}
    assert not out["preflight"]["ok"] and checks["conflicts"]["status"] == "bad" and aid in checks["conflicts"]["detail"]


def test_diff(first):
    b = copy.deepcopy(first["assignments"])
    b[0][2], b[1][3] = "X", not b[1][3]  # a lock change alone is not a change
    changes = dispatch({"op": "diff", "a": first["assignments"], "b": b})["changes"]
    assert changes == [{"andrew_id": b[0][0], "course": b[0][1], "before": first["assignments"][0][2], "after": "X"}]


def test_scale_607_students_seven_programs(tmp_path):
    folder = synth.write(tmp_path)
    start = time.perf_counter()
    validated = dispatch({"op": "validate", "files": _files(folder)})
    out = _schedule(validated["dataset"])
    elapsed = time.perf_counter() - start
    assert validated["counts"]["students"] == 607 and validated["counts"]["programs"] == 7
    assert out["summary"]["hard_conflicts"] == 0 and elapsed < 10
    assert 3 <= len(out["unplaced"]) == len(out["suggest_fix"]) <= 5  # the deliberate clash pocket
    assert {course for _, course, _ in out["unplaced"]} == {"95-891"}


# ---------- api/engine.py handler ----------

def _load_handler():
    spec = importlib.util.spec_from_file_location("api_engine", ROOT / "api" / "engine.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class _FakeRequest:
    """Drives BaseHTTPRequestHandler.do_POST without a socket."""

    def __init__(self, mod, body: bytes, auth: str | None, length: int | None = None, headers: dict | None = None):
        self.h = mod.handler.__new__(mod.handler)
        self.h.path = "/api/engine"
        self.h.headers = {"Content-Length": str(len(body) if length is None else length),
                          **({"Authorization": auth} if auth else {}), **(headers or {})}
        self.h.rfile = io.BytesIO(body)
        self.h.wfile = io.BytesIO()
        self.status = None
        self.h.send_response = lambda code: setattr(self, "status", code)
        self.h.send_header = lambda *a: None
        self.h.end_headers = lambda: None

    def post(self, method: str = "do_POST"):
        getattr(self.h, method)()
        return self.status, json.loads(self.h.wfile.getvalue())


def test_http_handler(monkeypatch, capsys):
    monkeypatch.delenv("FIREBASE_AUTH_EMULATOR_HOST", raising=False)  # no Host header here: check_host must be off
    monkeypatch.delenv("FIRESTORE_EMULATOR_HOST", raising=False)
    mod = _load_handler()
    status, body = _FakeRequest(mod, b'{"op": "diff"}', None).post()
    assert status == 401 and "sign in" in body["error"].lower()
    monkeypatch.setattr(mod.cloud, "verify_request",
                        lambda h: {"uid": "u", "email": "lead@x.edu", "role": "editor", "download": True})
    assert _FakeRequest(mod, b'{"op": "diff", "a": [], "b": []}', "Bearer t").post() == (200, {"changes": []})
    assert _FakeRequest(mod, b"not json", "Bearer t").post()[0] == 400
    assert _FakeRequest(mod, b'{"op": "nope"}', "Bearer t").post()[0] == 400
    assert _FakeRequest(mod, b"{}", "Bearer t", length=4_400_001).post()[0] == 413

    def boom(body):
        raise RuntimeError("".join(["abc", "12"]))  # stands in for a message quoting an Andrew ID

    monkeypatch.setattr(mod, "dispatch", boom)
    status, body = _FakeRequest(mod, b'{"op": "diff"}', "Bearer t").post()
    log = capsys.readouterr().err
    assert status == 500 and "ref" in body["error"] and "RuntimeError" in log and body["error"][-10:-2] in log
    assert "abc12" not in log and "abc12" not in body["error"]


def test_the_handler_signs_the_room_check_verdict_and_writes_nothing(monkeypatch):
    """PR 4b-1: room_check's verdict leaves the handler signed with a key derived from the activity log's (EGM review:
    audit_chain.room_check_key, never the key itself; sign_room_verdict), so the app's decision write can check it; with
    no key it goes out unsigned (and the app refuses to save from it)."""
    from scheduler import audit_chain
    from tests.test_room_moves import MW930, dataset, ids, locked_in, section

    monkeypatch.delenv("FIREBASE_AUTH_EMULATOR_HOST", raising=False)
    monkeypatch.delenv("FIRESTORE_EMULATOR_HOST", raising=False)
    mod = _load_handler()
    monkeypatch.setattr(mod.cloud, "verify_request", lambda h: {"uid": "u", "email": "ed@x.edu", "role": "editor", "download": True})
    ds = dataset([section("10-100", "A", "R 1", 60, 44, MW930), section("20-200", "A", "R 1", 60, 45, MW930)],
                 ids("a", 40) + ids("b", 54), rooms=[("R 2", 50)])
    base = Schedule()
    locked_in(base, "10-100 A", ids("a", 40))
    locked_in(base, "20-200 A", ids("b", 54))
    assignments, unplaced = schedule_to_json(base)
    body = json.dumps({"op": "room_check", "dataset": dataset_to_json(ds), "locks": "keep", "assignments": assignments,
                       "unplaced": unplaced, "stamp": {"dataset_id": "d1"}}).encode()
    monkeypatch.setenv("AUDIT_HMAC_KEYS", "t1:" + "ab" * 32)
    status, answer = _FakeRequest(mod, body, "Bearer t").post()
    assert status == 200 and [r["to_room"] for r in answer["recommendations"]] == ["R 2"]
    v = answer["verdict"]
    assert v["kid"] == "t1" and v["sig"] == audit_chain.sign_room_verdict(v, {"AUDIT_HMAC_KEYS": "t1:" + "ab" * 32})["sig"]
    monkeypatch.delenv("AUDIT_HMAC_KEYS")
    assert _FakeRequest(mod, body, "Bearer t").post()[1]["verdict"]["sig"] is None


@pytest.fixture
def chain_db(monkeypatch):
    """The activity log on the in-memory transactional Firestore of tests/test_audit_chain.py (the engine's only
    writes), with a test signing key: every file the engine hands back must leave an entry here first."""
    from scheduler import audit_chain, cloud
    from tests.test_audit_chain import FakeDb, fake_transactional

    db = FakeDb()
    monkeypatch.setattr(audit_chain, "_transactional", fake_transactional)
    monkeypatch.setattr(cloud, "_firestore", lambda: db)
    monkeypatch.setenv("AUDIT_HMAC_KEYS", "t1:" + "ab" * 32)
    monkeypatch.setenv("DEVICE_KEY", "engine-test-device-key")
    monkeypatch.delenv("VERCEL", raising=False)
    return db


@pytest.fixture
def signed_in(monkeypatch, chain_db):
    """The real verify_request -> role_for chain with Firebase stubbed out: `rows` stands in for access/{email} and
    `who["email"]` is whoever the token says is signed in."""
    from firebase_admin import auth

    from scheduler import cloud

    rows, who = {}, {"email": "staff@school.edu"}
    monkeypatch.setattr(auth, "verify_id_token", lambda token, app=None, check_revoked=False:
                        {"uid": "u1", "email": who["email"], "email_verified": True})
    monkeypatch.setattr(cloud, "_app", lambda: None)
    monkeypatch.setattr(cloud, "_read_access_doc", lambda email: rows.get(email))
    monkeypatch.setattr(cloud, "_read_owner_doc", lambda: rows.get("system/owner"))
    monkeypatch.setattr(cloud, "_no_access", {})
    for var in ("SUPER_ADMIN_EMAILS", "FIREBASE_AUTH_EMULATOR_HOST", "FIRESTORE_EMULATOR_HOST"):
        monkeypatch.delenv(var, raising=False)
    return rows, who


def test_engine_refuses_file_ops_when_the_staff_row_has_download_off(signed_in, dataset, first):
    """R5: viewers may call the engine. With download off, `export` with a file and `school_bundle` answer 403; the
    pre-flight export (no file) still runs because Mark final needs it. Advisors are still refused outright."""
    rows, who = signed_in
    mod = _load_handler()
    no_download = (403, {"error": "Your access doesn't include downloads. Ask the program office if you need the file."})
    preflight = {"op": "export", **_state(dataset, first), "run": RUN}
    with_file = {**preflight, "file": "schedule.xlsx"}
    bundle = {"op": "school_bundle", "files": {}}  # past the download gate this is the op's own 400 (no files)

    def post(body):
        return _FakeRequest(mod, json.dumps(body).encode(), "Bearer t").post()

    for role in ("viewer", "editor", "admin"):
        rows["staff@school.edu"] = {"role": role, "download": False}
        assert post(with_file) == no_download, role
        assert post(bundle) == no_download, role
    status, out = post(preflight)  # still a download-off admin
    assert status == 200 and out["file"] is None and "preflight" in out
    assert post({"op": "diff", "a": [], "b": []}) == (200, {"changes": []})

    rows["staff@school.edu"] = {"role": "viewer", "download": True}
    status, out = post(with_file)
    assert status == 200 and out["file"]["name"].startswith("DEMO_schedule_")
    for row in ({"role": "editor"},  # legacy row: no download field, so today's behaviour (downloads on)
                {"role": "superadmin", "download": False}):  # a super admin always has downloads
        rows["staff@school.edu"] = row
        status, out = post(bundle)
        assert status == 400 and "provide at least one" in out["error"], row
    rows["system/owner"] = {"email": "owner@example.edu", "uid": "u1", "googleSub": "sub-owner", "gen": 1}
    who["email"] = "owner@example.edu"  # the App owner (round 6) has no row at all: system/owner by uid and email
    assert post(bundle)[0] == 400

    rows["advisor@school.edu"] = {"role": "advisor", "access": "edit", "download": True}
    rows["viewer@example.com"] = {"role": "viewer", "download": True}  # viewer, but not a .edu address
    for outsider in ("advisor@school.edu", "viewer@example.com"):
        who["email"] = outsider
        status, out = post(preflight)
        assert status == 403 and "doesn't have access" in out["error"], outsider


# ---------- round 6 §9.36: the engine's files leave a chain entry first ----------
CHAIN_KEY = bytes.fromhex("ab" * 32)
BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36"


def _device_cookie(random: str = "0123456789abcdef0123456789abcdef", key: str = "engine-test-device-key") -> str:
    import hashlib
    import hmac

    return f"hz_dev={random}.{hmac.new(key.encode(), random.encode(), hashlib.sha256).hexdigest()[:32]}"


def _school_files() -> dict:
    """The four synthetic school workbooks (school_synth: test001…, Test Student 001; never real people)."""
    out = dispatch({"op": "school_synth", "students": 6})
    return {key: {"name": f["name"], "data": f["data"]} for key, f in out["files"].items()}


def test_dispatch_calls_before_file_only_for_files_and_before_building(dataset, first, monkeypatch):
    """webapi stays pure: the hook is the handler's. It reaches the two file ops only, once the request is checked
    and before anything is built; a hook that raises means nothing is built."""
    from scheduler import webapi

    built, events = [], []
    real = webapi.schedule_workbook
    monkeypatch.setattr(webapi, "schedule_workbook", lambda *a, **k: (built.append(len(events)), real(*a, **k))[1])
    body = {"op": "export", **_state(dataset, first), "run": RUN}
    out = dispatch({**body, "file": "schedule.xlsx"}, before_file=events.append)
    assert out["file"]["name"] == "DEMO_schedule_Fall_2027_run3.xlsx" and built == [1]
    assert events == [{"type": "data.export", "target": {"file": "DEMO_schedule_Fall_2027_run3.xlsx"},
                       "details": {"op": "export", "file": "schedule.xlsx", "program": None, "term": "Fall 2027",
                                   "run": 3, "status": "draft"}}]
    events.clear()
    dispatch({**body, "file": "cheat_sheet.xlsx", "program": "BIDA"}, before_file=events.append)
    dispatch({**body, "file": "advisor_MISM.xlsx"}, before_file=events.append)
    assert [e["target"] for e in events] == [{"file": "DEMO_cheat_sheet_BIDA_Fall_2027_run3.xlsx", "program": "BIDA"},
                                             {"file": "DEMO_advisor_MISM_Fall_2027_run3.xlsx", "program": "MISM"}]
    events.clear()
    assert dispatch(body, before_file=events.append)["file"] is None  # the pre-flight alone: nothing to log
    assert dispatch({"op": "diff", "a": [], "b": []}, before_file=events.append) == {"changes": []}
    for bad in ({**body, "file": "nope.xlsx"}, {**body, "file": "cheat_sheet.xlsx", "program": "NOPE"}):
        with pytest.raises(PayloadError):
            dispatch(bad, before_file=events.append)  # a bad request is refused before the hook: no entry
    assert events == []

    def refuse(_event):
        raise RuntimeError("the chain can't be written")

    built.clear()
    with pytest.raises(RuntimeError):
        dispatch({**body, "file": "schedule.xlsx"}, before_file=refuse)
    assert built == []


def test_engine_export_with_a_file_writes_the_chain_entry_before_building_it(signed_in, chain_db, dataset, first,
                                                                            monkeypatch):
    from scheduler import audit_chain, webapi

    rows, _who = signed_in
    rows["staff@school.edu"] = {"role": "viewer", "download": True}
    mod = _load_handler()
    seen_at_build = []
    real = webapi.schedule_workbook
    monkeypatch.setattr(webapi, "schedule_workbook",
                        lambda *a, **k: (seen_at_build.append(len(chain_db.entries())), real(*a, **k))[1])
    body = {"op": "export", **_state(dataset, first), "run": RUN, "file": "schedule.xlsx"}
    headers = {"User-Agent": BROWSER_UA, "X-Vercel-Id": "iad1::engine-1", "Cookie": f"theme=x; {_device_cookie()}",
               "X-Forwarded-For": "198.51.100.9"}
    status, out = _FakeRequest(mod, json.dumps(body).encode(), "Bearer t", headers=headers).post()
    assert status == 200 and out["file"]["name"] == "DEMO_schedule_Fall_2027_run3.xlsx"
    assert seen_at_build == [1], "the entry was committed before the workbook was built"
    assert (chain_db.reads, chain_db.writes) == (1, 2)
    [entry] = chain_db.entries()
    assert entry["type"] == "data.export" and entry["seq"] == 1 and entry["prevHash"] == "0" * 64
    assert entry["actor"] == {"email": "staff@school.edu", "uid": "u1", "role": "viewer", "kind": "user"}
    assert entry["target"] == {"file": "DEMO_schedule_Fall_2027_run3.xlsx"}
    assert entry["details"] == {"op": "export", "file": "schedule.xlsx", "program": None, "term": "Fall 2027", "run": 3,
                                "status": "draft"}
    assert (entry["route"], entry["method"], entry["requestId"]) == ("/api/engine", "POST", "iad1::engine-1")
    assert (entry["ip"], entry["ipSource"]) == ("local", "local"), "off Vercel a client-sent X-Forwarded-For is ignored"
    assert entry["device"] == {"id": "0123456789abcdef0123456789abcdef", "idStatus": "valid", "ua": BROWSER_UA,
                               "browser": "Chrome", "browserVersion": "130", "os": "Windows", "deviceType": "desktop"}
    assert entry["keyId"] == "t1" and entry["hash"] == audit_chain.entry_hash(entry, CHAIN_KEY)
    assert chain_db.head()["seq"] == 1 and chain_db.head()["hash"] == entry["hash"]
    # on Vercel the entry has the address Vercel saw
    monkeypatch.setenv("VERCEL", "1")
    advisor = {**body, "file": "advisor_BIDA.xlsx"}
    status, out = _FakeRequest(mod, json.dumps(advisor).encode(), "Bearer t",
                               headers={"X-Vercel-Forwarded-For": "203.0.113.7", "X-Forwarded-For": "1.2.3.4"}).post()
    assert status == 200 and out["file"]["name"] == "DEMO_advisor_BIDA_Fall_2027_run3.xlsx"
    second = chain_db.entries()[1]
    assert (second["ip"], second["ipSource"]) == ("203.0.113.7", "x-vercel-forwarded-for")
    assert second["target"] == {"file": "DEMO_advisor_BIDA_Fall_2027_run3.xlsx", "program": "BIDA"}
    assert second["prevHash"] == entry["hash"] and second["device"]["idStatus"] == "missing"  # never issued here


def test_engine_school_bundle_writes_the_chain_entry_before_converting(signed_in, chain_db, monkeypatch):
    import scheduler.school_bundle as school_bundle

    rows, _who = signed_in
    rows["staff@school.edu"] = {"role": "admin", "download": True}
    mod = _load_handler()
    seen_at_build = []
    real = school_bundle.load_school_bundle
    monkeypatch.setattr(school_bundle, "load_school_bundle",
                        lambda **k: (seen_at_build.append(len(chain_db.entries())), real(**k))[1])
    files = _school_files()
    status, out = _FakeRequest(mod, json.dumps({"op": "school_bundle", "files": files}).encode(), "Bearer t").post()
    assert status == 200 and out["sections_csv"], out.get("error")
    assert seen_at_build == [1]
    [entry] = chain_db.entries()
    names = ["Conflict Sheets.xlsx", "Curriculum map.xlsx", "Room capacity.xlsx", "Master sheet.xlsx"]
    assert entry["type"] == "data.export" and entry["target"] == {"file": ", ".join(names)}
    assert entry["details"] == {"op": "school_bundle", "program": None,
                                "inputs": ["conflict_sheets", "curriculum_map", "room_capacity", "master_sheet"],
                                "files": names}
    assert entry["actor"]["role"] == "admin" and entry["hash"] == audit_chain_hash(entry)


def audit_chain_hash(entry: dict) -> str:
    from scheduler import audit_chain

    return audit_chain.entry_hash(entry, CHAIN_KEY)


def test_engine_hands_back_no_file_when_the_chain_cant_be_written(signed_in, chain_db, dataset, first, monkeypatch):
    """§9.36 fail closed: quota, an outage, the day's limit or a missing key: 503/429 in plain words, no "file", no
    CSVs, nothing built, nothing written."""
    from google.api_core import exceptions as gexc

    from scheduler import audit_chain, cloud, webapi

    rows, _who = signed_in
    rows["staff@school.edu"] = {"role": "editor", "download": True}
    mod = _load_handler()
    built = []
    real = webapi.schedule_workbook
    monkeypatch.setattr(webapi, "schedule_workbook", lambda *a, **k: (built.append(1), real(*a, **k))[1])
    export = {"op": "export", **_state(dataset, first), "run": RUN, "file": "schedule.xlsx"}
    bundle = {"op": "school_bundle", "files": _school_files()}

    def post(body):
        return _FakeRequest(mod, json.dumps(body).encode(), "Bearer t").post()

    def refused(expect_status, expect_error):
        for body in (export, bundle):
            status, out = post(body)
            assert (status, out) == (expect_status, {"error": expect_error}), body["op"]
            assert "file" not in out and "sections_csv" not in out
        assert built == []
        assert chain_db.entries() == []

    chain_db.fail_write = (lambda p: p == audit_chain.HEAD_DOC, gexc.ResourceExhausted("Quota exceeded."))
    refused(503, cloud.QUOTA_MESSAGE)
    chain_db.fail_write = (lambda p: True, gexc.ServiceUnavailable("backend went away"))
    refused(503, "The activity log couldn't be written, so nothing was changed.")
    chain_db.fail_write = None
    chain_db.seed(audit_chain.HEAD_DOC, {"seq": 0, "hash": "0" * 64, "keyId": "t1", "day": audit_chain.chain_day(audit_chain.now_ms()),
                                         "dayCount": 0, "dayActors": {"u1": {"n": 1_000, "lastAuthTime": None}},
                                         "deniedToday": 0})
    refused(429, "You've reached today's activity limit; it resets at midnight Eastern time.")
    del chain_db.docs[audit_chain.HEAD_DOC]
    monkeypatch.delenv("AUDIT_HMAC_KEYS")
    reads = chain_db.reads
    refused(503, audit_chain.CHAIN_KEY_MISSING)
    assert chain_db.reads == reads, "no key: Firestore isn't even read"
    # and once the log can be written again, the same request goes through with its entry
    monkeypatch.setenv("AUDIT_HMAC_KEYS", "t1:" + "ab" * 32)
    status, out = post(export)
    assert status == 200 and out["file"] and len(chain_db.entries()) == 1 and built == [1]


def test_engine_preflight_refusals_and_other_ops_write_nothing(signed_in, chain_db, dataset, first):
    rows, _who = signed_in
    rows["staff@school.edu"] = {"role": "editor", "download": True}
    mod = _load_handler()

    def post(body):
        return _FakeRequest(mod, json.dumps(body).encode(), "Bearer t").post()

    preflight = {"op": "export", **_state(dataset, first), "run": RUN}
    assert post(preflight)[0] == 200  # the Mark-final gate: no file, no entry
    assert post({"op": "diff", "a": [], "b": []}) == (200, {"changes": []})
    assert post({"op": "ping"}) == (200, {"ok": True})
    assert post({"op": "report", **_state(dataset, first)})[0] == 200
    assert post({"op": "school_synth", "students": 3})[0] == 200  # fake demo workbooks, not data leaving
    assert post({**preflight, "file": "nope.xlsx"})[0] == 400  # refused before the entry
    assert post({"op": "school_bundle", "files": {}})[0] == 400
    rows["staff@school.edu"] = {"role": "editor", "download": False}
    assert post({**preflight, "file": "schedule.xlsx"})[0] == 403  # download off: refused before the entry
    assert (chain_db.reads, chain_db.writes, chain_db.entries()) == (0, 0, [])


def test_the_owners_engine_entries_say_so(signed_in, chain_db, dataset, first):
    rows, who = signed_in
    rows["system/owner"] = {"email": "owner@example.edu", "uid": "u1", "googleSub": "sub-owner", "gen": 1}
    who["email"] = "owner@example.edu"
    mod = _load_handler()
    body = {"op": "export", **_state(dataset, first), "run": RUN, "file": "assignments.xlsx"}
    status, out = _FakeRequest(mod, json.dumps(body).encode(), "Bearer t").post()
    assert status == 200 and out["file"]
    assert chain_db.entries()[0]["actor"] == {"email": "owner@example.edu", "uid": "u1", "role": "superadmin",
                                              "kind": "user", "owner": True}
    # the owner's daily cap is 3,000, not 1,000
    chain_db.seed("system/audit_head", {**chain_db.head(), "dayActors": {"u1": {"n": 1_500, "lastAuthTime": None}}})
    assert _FakeRequest(mod, json.dumps(body).encode(), "Bearer t").post()[0] == 200


def test_http_errors_are_contract_json():
    """Methods without a handler and requests http.server rejects itself: 405/400 JSON, never its HTML page."""
    import http.client
    import socket
    import threading
    from http.server import ThreadingHTTPServer

    srv = ThreadingHTTPServer(("127.0.0.1", 0), _load_handler().handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    port = srv.server_address[1]
    try:
        for method in ("GET", "HEAD", "OPTIONS", "TRACE", "PUT", "FOO"):
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
            conn.request(method, "/api/engine")
            res = conn.getresponse()
            body = res.read()
            conn.close()
            assert res.status == 405 and res.getheader("Content-Type") == "application/json", method
            assert res.getheader("Allow") == "POST" and "Python" not in (res.getheader("Server") or "")
            assert body == b"" if method == "HEAD" else json.loads(body) == {"error": "use POST"}
        with socket.create_connection(("127.0.0.1", port), timeout=5) as sock:
            sock.sendall(b"GET / / HTTP/1.1\r\n\r\n")  # malformed request line
            raw = b""
            while chunk := sock.recv(4096):
                raw += chunk
        head, _, body = raw.partition(b"\r\n\r\n")
        assert b" 400 " in head.split(b"\r\n")[0] and json.loads(body) == {"error": "bad request"}
    finally:
        srv.shutdown()
        srv.server_close()


# ---------- regressions: program scope, locks, re-import, hostile files ----------

@pytest.fixture(scope="module")
def all_programs(tmp_path_factory):
    """607 students in 7 programs, scheduled for BIDA + MISM only (the pilot)."""
    validated = dispatch({"op": "validate", "files": _files(synth.write(tmp_path_factory.mktemp("all"), seed=7))})
    dataset = validated["dataset"]
    return dataset, _schedule(dataset, programs=["BIDA", "MISM"])


def test_scoped_run_edits_and_preflight_stay_in_scope(all_programs):
    dataset, scoped = all_programs
    ds = dataset_from_json(dataset)
    aid, course, *_ = next(r for r in scoped["assignments"] if ds.students[r[0]].program == "BIDA")
    out = dispatch({"op": "apply_move", **_state(dataset, scoped), "andrew_id": aid, "course": course, "to": None,
                    "lock": False, "programs": ["BIDA", "MISM"]})
    assert {ds.students[a].program for a, *_ in out["unplaced"]} <= {"BIDA", "MISM"}
    assert len(out["unplaced"]) == len(scoped["unplaced"]) + 1
    checks = lambda programs: {c["id"]: c for c in dispatch({  # noqa: E731
        "op": "export", **_state(dataset, out), "run": RUN, "programs": programs})["preflight"]["checks"]}
    scoped_checks, all_checks = checks(["BIDA", "MISM"]), checks([])
    assert scoped_checks["integrity"]["status"] == "ok" and all_checks["integrity"]["status"] == "bad"
    below = lambda c: int(c["unit_target"]["detail"].split()[0])  # noqa: E731
    assert below(scoped_checks) <= len(out["unplaced"]) < 10 < below(all_checks)


def test_ignore_locks_keeps_out_of_scope_locks(all_programs):
    dataset, scoped = all_programs
    ds = dataset_from_json(dataset)
    rows = [[a, c, k, ds.students[a].program in ("BIDA", "MISM")] for a, c, k, _ in scoped["assignments"]]
    out = _schedule(dataset, programs=["BIDA"], locks="ignore", assignments=rows, unplaced=scoped["unplaced"])
    locked = {ds.students[a].program for a, _, _, lk in out["assignments"] if lk}
    assert locked == {"MISM"}  # BIDA's locks released, MISM's kept


def _swap_dataset() -> dict:
    """Two courses, each with a Monday and a Tuesday section; one student, both courses required."""
    mk = lambda c, s, d: {"course": c, "section": s, "title": c, "units": 6, "mini": "F",  # noqa: E731
                          "meetings": [{"days": d, "start": 540, "end": 620}], "capacity": 0, "enrolled": 0}
    return {"v": 1, "sections": [mk("10-001", "A", "M"), mk("10-001", "B", "T"), mk("10-002", "A", "M"),
                                 mk("10-002", "B", "T"), mk("10-003", "A", "T")],
            "students": [{"andrew_id": "xa", "program": "P"}, {"andrew_id": "xb", "program": "P"}],
            "programs": [{"name": "P", "core_courses": ["10-001", "10-002"], "core_unit_target": 12,
                          "elective_units": 0, "advisor_emails": "", "director_emails": ""}],
            "exemptions": {}}


def _reimport(dataset, assignments, csv: str, **extra) -> dict:
    return dispatch({"op": "reimport", "dataset": dataset, "assignments": assignments, "unplaced": [], "settings": {},
                     "file": {"name": "edited.csv", "data": base64.b64encode(csv.encode()).decode()}, **extra})


def test_reimport_rejects_a_row_whose_course_cell_names_a_different_course_than_its_section():
    """2026-11-19 (review of #134). A row "ABC" / "DEF X" names the section "ABC DEF X" of course "ABC DEF", not a
    section of "ABC". The save refuses that row (store.ts checkAssignments), so the preview rejects it in the same
    words: it is not accepted, not proposed, and its reason is the course, never a clash with itself."""
    mk = lambda c, s, d: {"course": c, "section": s, "title": c, "units": 6, "mini": "F",  # noqa: E731
                          "meetings": [{"days": d, "start": 540, "end": 620}], "capacity": 0, "enrolled": 0}
    dataset = {"v": 1, "sections": [mk("ABC DEF", "X", "M"), mk("10-002", "A", "T")],
               "students": [{"andrew_id": "xa", "program": "P"}],
               "programs": [{"name": "P", "core_courses": ["10-002"], "core_unit_target": 6, "elective_units": 0,
                             "advisor_emails": "", "director_emails": ""}],
               "exemptions": {}}
    out = _reimport(dataset, [["xa", "10-002", "10-002 A", False]], "andrew_id,course,section\nxa,ABC,DEF X\n")
    assert out["accepted"] == []
    assert [(r["andrew_id"], r["course"], r["section_key"], r["reason"]) for r in out["rejected"]] == [
        ("xa", "ABC", "ABC DEF X", "ABC DEF X is not a section of ABC")]
    assert "conflicts with" not in out["rejected"][0]["reason"]
    assert out["proposed_assignments"] == [["xa", "10-002", "10-002 A", False]] and out["problems"] == []
    # the same row with the course typed in full is the section's own course: accepted as before
    full = _reimport(dataset, [["xa", "10-002", "10-002 A", False]], "andrew_id,course,section\nxa,ABC DEF,X\n")
    assert full["rejected"] == [] and [(a["andrew_id"], a["to"]) for a in full["accepted"]] == [("xa", "ABC DEF X")]


def test_reimport_swap_and_locked_column():
    dataset = _swap_dataset()
    base = [["xa", "10-001", "10-001 A", False], ["xa", "10-002", "10-002 B", True],
            ["xb", "10-001", "10-001 A", False], ["xb", "10-002", "10-002 B", False]]
    for rows in (["xa,10-001,B", "xa,10-002,A"], ["xa,10-002,A", "xa,10-001,B"]):  # a swap, in either row order
        out = _reimport(dataset, base, "\n".join(["andrew_id,course,section", *rows, "xb,10-001,B"]))
        assert [(a["andrew_id"], a["to"]) for a in out["accepted"]] in (
            [("xa", "10-001 B"), ("xa", "10-002 A")], [("xa", "10-002 A"), ("xa", "10-001 B")])
        assert [(r["andrew_id"], r["reason"]) for r in out["rejected"]] == [("xb", "conflicts with 10-002 B")]
    out = _reimport(dataset, base, "andrew_id,course,section,locked\nxa,10-001,A,TRUE\nxa,10-002,B,FALSE\n"
                                   "xb,10-001,A,false\n")
    assert out["unchanged"] == 1 and len(out["accepted"]) == 2
    assert {(a, c): lk for a, c, _, lk in out["proposed_assignments"]} == {
        ("xa", "10-001"): True, ("xa", "10-002"): False, ("xb", "10-001"): False, ("xb", "10-002"): False}
    no_column = _reimport(dataset, base, "andrew_id,course,section\nxa,10-002,B\n")
    assert no_column["unchanged"] == 1 and ["xa", "10-002", "10-002 B", True] in no_column["proposed_assignments"]


def test_reimport_keep_conflicts_keeps_and_reports_clashing_rows():
    """A stored past year is a record of what happened: with keep_conflicts the clashing rows stay (locked), each clash
    is listed once in warnings, and the summary still counts it. The default path is unchanged."""
    dataset = _swap_dataset()
    csv = "andrew_id,course,section\nxa,10-001,A\nxa,10-002,A\n"  # both Monday 9:00: a clash
    kept = _reimport(dataset, [], csv, keep_conflicts=True)
    assert [(a["andrew_id"], a["to"]) for a in kept["accepted"]] == [("xa", "10-001 A"), ("xa", "10-002 A")]
    assert kept["rejected"] == []
    assert kept["warnings"] == [{"row": 3, "message": "10-002 A conflicts with 10-001 A"}]  # once, on the later row
    assert {(a, c): lk for a, c, _, lk in kept["proposed_assignments"]} == {("xa", "10-001"): True, ("xa", "10-002"): True}
    assert kept["summary"]["hard_conflicts"] == 1
    assert any("conflicts with" in p for p in kept["problems"])
    # the default: the later row is rejected, nothing is flagged, no conflict is stored
    default = _reimport(dataset, [], csv)
    assert [(a["andrew_id"], a["to"]) for a in default["accepted"]] == [("xa", "10-001 A")]
    assert [(r["row"], r["reason"]) for r in default["rejected"]] == [(3, "conflicts with 10-001 A")]
    assert default["warnings"] == [] and default["summary"]["hard_conflicts"] == 0
    assert _reimport(dataset, [], csv, keep_conflicts=False) == default
    with pytest.raises(PayloadError, match="'keep_conflicts' must be true or false"):
        _reimport(dataset, [], csv, keep_conflicts="yes")
    # a clash with a base row the file leaves alone is reported; a base row the file replaces is not held against it
    base = [["xa", "10-001", "10-001 A", False], ["xb", "10-001", "10-001 A", False]]
    out = _reimport(dataset, base, "andrew_id,course,section\nxa,10-001,B\nxa,10-002,A\nxb,10-002,A\n", keep_conflicts=True)
    assert out["rejected"] == []
    assert out["warnings"] == [{"row": 4, "message": "10-002 A conflicts with 10-001 A"}]  # xb only: xa moved to Tuesday
    assert out["summary"]["hard_conflicts"] == 1


def _room_dataset(seats: int, max_: int = 2) -> dict:
    """10-001 A (Monday, max `max_`) and B (Tuesday, max 5) share nothing; A is alone in R 1 with `seats` seats. xa and
    xb hold B; both are moved to A by the file."""
    ds = _swap_dataset()
    for s in ds["sections"]:
        if (s["course"], s["section"]) == ("10-001", "A"):
            s.update({"capacity": min(max_, seats), "max_enrollment": max_, "room": "R 1", "room_capacity": seats})
        elif (s["course"], s["section"]) == ("10-001", "B"):
            s.update({"capacity": 5, "max_enrollment": 5})
    return ds


def test_reimport_refuses_a_row_that_puts_a_room_past_its_seats_and_accepts_one_past_the_max_inside_it():
    """2026-11-10 (PR 2; review item 12): the preview used to accept rows the save gate then refused with over_room.
    On the running loads in file order: the first row into a 1-seat room fits, the second would be 2 / 1 and is
    refused with the room named; with a 3-seat room and a max of 1 both fit (past the max, a warning). A stored past year
    (keep_conflicts) keeps every row, as its baseline save does."""
    base = [["xa", "10-001", "10-001 B", False], ["xb", "10-001", "10-001 B", False]]
    csv = "andrew_id,course,section\nxa,10-001,A\nxb,10-001,A\n"
    out = _reimport(_room_dataset(1), base, csv)
    assert [(a["andrew_id"], a["to"]) for a in out["accepted"]] == [("xa", "10-001 A")]
    [r] = out["rejected"]
    assert (r["row"], r["andrew_id"]) == (3, "xb")
    # 2026-11-20: a re-import is still refused at a full room (it asks nothing); only the closing words changed, now
    # that a person's own save may confirm a room ("A room's seats can't be confirmed away" was no longer true)
    assert r["reason"] == ("10-001 A has no seat left in its room (1 / 1 seats in R 1). "
                           "Pick another section, or ask the office for a larger room.")
    assert ["xb", "10-001", "10-001 B", False] in out["proposed_assignments"], "the refused row keeps the old section"
    roomy = _reimport(_room_dataset(3, max_=1), base, csv)
    assert len(roomy["accepted"]) == 2 and roomy["rejected"] == []
    assert roomy["warnings"] == [{"row": 3, "message": "10-001 A is over capacity (2 / 1)"}]
    kept = _reimport(_room_dataset(1), base, csv, keep_conflicts=True)
    assert len(kept["accepted"]) == 2 and kept["rejected"] == []


def test_reimport_refuses_a_row_placing_a_student_in_an_exempt_course_but_not_a_move_within_it():
    """2026-11-10 (PR 2; review item 6): a changed row that newly places a student into a course they are exempt from
    is refused with the save gate's words; a row that only moves them within a course they already hold (a Master
    row in an exempt course) places nobody new and is accepted, as the save gate counts added pairs only."""
    ds = {**_swap_dataset(), "exemptions": {"xa": ["10-002"]}}
    out = _reimport(ds, [], "andrew_id,course,section\nxa,10-001,A\nxa,10-002,B\n")
    assert [(a["andrew_id"], a["to"]) for a in out["accepted"]] == [("xa", "10-001 A")]
    assert [(r["row"], r["reason"]) for r in out["rejected"]] == [
        (3, "xa is exempt from 10-002 this term, so it can't be placed there. Remove the exemption on Upload first.")]
    moved = _reimport(ds, [["xa", "10-002", "10-002 A", True]], "andrew_id,course,section\nxa,10-002,B\n")
    assert [(a["andrew_id"], a["to"]) for a in moved["accepted"]] == [("xa", "10-002 B")] and moved["rejected"] == []


def test_reimport_a_refused_row_unwinds_a_swap_that_needed_it():
    """xa swaps 10-001 A -> B and 10-002 B -> A (a swap, clash-free only together). When the 10-001 row is refused for
    the room, the student keeps 10-001 A, so the 10-002 row now clashes with it and is refused too: the preview never
    accepts a row the save gate would refuse as a new clash."""
    ds = _swap_dataset()
    for s in ds["sections"]:
        if (s["course"], s["section"]) == ("10-001", "B"):
            s.update({"capacity": 1, "max_enrollment": 1, "room": "R 2", "room_capacity": 1})
    base = [["xa", "10-001", "10-001 A", False], ["xa", "10-002", "10-002 B", False],
            ["xb", "10-001", "10-001 B", True]]
    out = _reimport(ds, base, "andrew_id,course,section\nxa,10-001,B\nxa,10-002,A\n")
    assert out["accepted"] == []
    assert [(r["row"], r["reason"].split(" (")[0]) for r in out["rejected"]] == [
        (2, "10-001 B has no seat left in its room"), (3, "conflicts with 10-001 A")]
    assert out["summary"]["hard_conflicts"] == 0


def test_reimport_a_swap_between_two_full_rooms_is_accepted_in_either_order():
    """Review finding (PR 2): the rows were judged on the running loads in file order, so a swap between two full
    rooms refused both rows though it adds nobody to either room and the save gate (roomPushes, before vs after)
    accepts it. The file's rows are now read together."""
    ds = _swap_dataset()
    for s in ds["sections"]:
        if s["course"] == "10-001" and s["section"] in ("A", "B"):
            s.update({"capacity": 1, "max_enrollment": 1, "room": "R " + s["section"], "room_capacity": 1})
    base = [["xa", "10-001", "10-001 A", False], ["xb", "10-001", "10-001 B", False]]
    for csv in ("andrew_id,course,section\nxa,10-001,B\nxb,10-001,A\n", "andrew_id,course,section\nxb,10-001,A\nxa,10-001,B\n"):
        out = _reimport(ds, base, csv)
        assert out["rejected"] == [] and len(out["accepted"]) == 2


def test_reimport_reconsiders_a_row_refused_for_a_full_room():
    """PR #139 LOW 7: a later row into a 1-seat empty room stays refused after the retry; the first row still fits.
    The retry must not accept both (that would overflow) and must not drop the row that already fit."""
    base = [["xa", "10-001", "10-001 B", False], ["xb", "10-001", "10-001 B", False]]
    csv = "andrew_id,course,section\nxa,10-001,A\nxb,10-001,A\n"
    out = _reimport(_room_dataset(1), base, csv)
    assert [(a["andrew_id"], a["to"]) for a in out["accepted"]] == [("xa", "10-001 A")]
    assert [(r["row"], r["andrew_id"]) for r in out["rejected"]] == [(3, "xb")]
    assert "no seat left in its room" in out["rejected"][0]["reason"]


def test_reimport_a_row_refused_for_a_full_room_is_taken_once_a_later_refusal_frees_the_seat():
    """PR #154 review (LOW 7): R 1 (10-001 A) and R 2 (10-002 B) have one seat each. xa's rows 2 (10-001 A) and 5
    (10-002 B) take both seats first, so xb's row 3 is refused for R 1 and xa's row 5 for R 2. Once row 5 is out, xa's
    row 2 clashes with xa's 10-002 A and is refused, which frees R 1: the retry then takes row 3. Nothing overflows,
    and no row that went through is given up for it."""
    mk = lambda c, s, d: {"course": c, "section": s, "title": c, "units": 6, "mini": "F",  # noqa: E731
                          "meetings": [{"days": d, "start": 540, "end": 620}], "capacity": 0, "enrolled": 0}
    secs = [mk("10-001", "A", "M"), mk("10-001", "B", "T"), mk("10-002", "A", "M"), mk("10-002", "B", "T")]
    secs[0].update(room="R 1", room_capacity=1)
    secs[3].update(room="R 2", room_capacity=1)
    ds = {"v": 1, "sections": secs, "students": [{"andrew_id": a, "program": "P"} for a in ("xa", "xb", "xc")],
          "programs": [{"name": "P", "core_courses": ["10-001", "10-002"], "core_unit_target": 12, "elective_units": 0,
                        "advisor_emails": "", "director_emails": ""}],
          "exemptions": {}}
    base = [["xa", "10-001", "10-001 B", False], ["xa", "10-002", "10-002 A", False],
            ["xb", "10-001", "10-001 B", False], ["xc", "10-002", "10-002 A", False]]
    csv = "andrew_id,course,section\nxa,10-001,A\nxb,10-001,A\nxc,10-002,B\nxa,10-002,B\n"
    out = _reimport(ds, base, csv)
    assert [(a["row"], a["andrew_id"], a["to"]) for a in out["accepted"]] == [(3, "xb", "10-001 A"), (4, "xc", "10-002 B")]
    assert [(r["row"], r["andrew_id"]) for r in out["rejected"]] == [(2, "xa"), (5, "xa")]
    assert out["rejected"][0]["reason"].startswith("conflicts with")
    assert "no seat left in its room" in out["rejected"][1]["reason"]
    assert out["summary"]["hard_conflicts"] == 0


def test_reimport_a_clash_with_a_row_refused_for_the_room_is_not_a_refusal():
    """Review finding (PR 2): xa moves 10-001 A -> B (a full room: refused) and 10-002 C -> B. The second row clashed
    only with the first row's 10-001 B, which the student never gets; it was refused as a clash anyway. The clash
    refusals are now worked out again once a row is refused for its room, so it is accepted (xa keeps 10-001 A)."""
    ds = _swap_dataset()
    ds["sections"].append({"course": "10-002", "section": "C", "title": "10-002", "units": 6, "mini": "F",
                           "meetings": [{"days": "W", "start": 540, "end": 620}], "capacity": 0, "enrolled": 0})
    for s in ds["sections"]:
        if (s["course"], s["section"]) == ("10-001", "B"):
            s.update({"capacity": 1, "max_enrollment": 1, "room": "R 2", "room_capacity": 1})
    base = [["xa", "10-001", "10-001 A", False], ["xa", "10-002", "10-002 C", False], ["xb", "10-001", "10-001 B", True]]
    out = _reimport(ds, base, "andrew_id,course,section\nxa,10-001,B\nxa,10-002,B\n")
    assert [(a["row"], a["to"]) for a in out["accepted"]] == [(3, "10-002 B")]
    assert [(r["row"], r["reason"].split(" (")[0]) for r in out["rejected"]] == [(2, "10-001 B has no seat left in its room")]
    assert out["summary"]["hard_conflicts"] == 0


def test_exports_never_contain_formulas(dataset, first):
    import zipfile

    hostile = copy.deepcopy(dataset)
    hostile["sections"][0]["title"] = '=HYPERLINK("https://attacker.invalid/","x")'
    hostile["programs"] = [{**p, "advisor_emails": "=1+2"} for p in hostile["programs"]]
    body = {"op": "export", **_state(hostile, first), "run": {**RUN, "term": "=1+2"}}
    for name in ("schedule.xlsx", "advisor_BIDA.xlsx", "s3_rosters.xlsx", "cheat_sheet.xlsx", "assignments.xlsx"):
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(dispatch({**body, "file": name})["file"]["data"]))) as z:
            xml = "".join(z.read(n).decode() for n in z.namelist() if n.startswith("xl/worksheets/"))
        assert "<f>" not in xml and "<f " not in xml, name


def test_sparse_xlsx_reads_fast(sample_dir):
    """A cell in column XFD on every row is refused from the cell coordinates (xlsx.check_workbook) before any reader
    opens the sheet, in well under the time python-calamine would take to allocate the dense range."""
    from openpyxl import Workbook

    wb = Workbook()
    ws = wb.active
    students = pd.read_csv(sample_dir / "students.csv")
    ws.append(["andrew_id", "program", "student_name"])
    ws.cell(1, 16384, "far")
    for i, r in enumerate(students.itertuples(), start=2):
        ws.append([r.andrew_id, r.program, "A Person"])
        ws.cell(i, 16384, "x")  # a cell in column XFD on every row
    buf = io.BytesIO()
    wb.save(buf)
    files = _files(sample_dir)
    files["students"] = {"name": "students.xlsx", "data": base64.b64encode(buf.getvalue()).decode()}
    start = time.perf_counter()
    out = dispatch({"op": "validate", "files": files})
    assert time.perf_counter() - start < 5 and not out["ok"]
    assert out["errors"] == [{"file": "students", "row": None, "message": "students.xlsx: a tab reaches column XFD; "
                              "200 columns at most. Delete the columns past the data and choose it again"}]
    assert "far" not in json.dumps(out)  # the refusal names the coordinate, never a cell


def test_gender_is_rejected_in_dataset_json(sample_ds):
    from scheduler.exports import assignments_frame, schedule_workbook
    import io
    import pandas as pd
    data = dataset_to_json(sample_ds)
    assert "name" in data["students"][0]
    data["students"][0]["gender"] = "F"
    with pytest.raises(PayloadError, match="Gender"):
        dataset_from_json(data)
    result = _schedule(dataset_to_json(sample_ds))
    sch = schedule_from_json(result["assignments"], result["unplaced"], sample_ds)[0]
    frame = assignments_frame(sample_ds, sch)
    assert "gender" not in frame.columns
    workbook = schedule_workbook(sample_ds, sch)
    assignments = pd.read_excel(io.BytesIO(workbook), sheet_name="Assignments", keep_default_na=False)
    assert "gender" not in assignments.columns
    students = pd.read_excel(io.BytesIO(workbook), sheet_name="Students", keep_default_na=False)
    assert set(students["andrew_id"]) == set(sample_ds.students)
    assert "gender" not in students.columns


def test_validate_keeps_placements_and_soft_constraints(sample_dir):
    extras = {
        "placements": {"x00000001": {"ppm_stats": "90-711"}},
        "placement_groups": [{"id": "ppm_stats", "courses": ["90-707", "90-711", "90-777"], "programs": ["MSPPM"]}],
        "soft_constraints": [{
            "kind": "avoid_if",
            "avoid_sections": ["94-700 B1"],
            "if_courses": ["90-707"],
            "text": "avoid B1 if in 90-707",
            "programs": ["MSPPM"],
        }],
    }
    out = dispatch({"op": "validate", "files": _files(sample_dir), **extras})
    assert out["ok"], out["errors"]
    ds = out["dataset"]
    assert ds["placements"]["x00000001"]["ppm_stats"] == "90-711"
    assert any(g["id"] == "ppm_stats" for g in ds["placement_groups"])
    assert ds["soft_constraints"][0]["avoid_sections"] == ["94-700 B1"]
    again = dataset_from_json(ds)
    assert dataset_to_json(again)["soft_constraints"][0]["kind"] == "avoid_if"
    scheduled = _schedule(ds)
    assert scheduled["settings"]["weight_avoid_if"] == 12
    leftover = _schedule(ds, settings={"weight_avoid_if": 0})
    assert leftover["settings"]["weight_avoid_if"] == 0


# ---- /api/engine 400 regression: the export calls the app makes after every build ---------------------------

def test_every_advisor_export_the_app_files_after_a_build_is_accepted(dataset, first):
    """After a build the app files advisor_{PROGRAM}.xlsx for each program. Those calls used to send `program` along
    with the advisor file and the engine answered 400 for every one of them (12 programs, 12 failures)."""
    ds = dataset_from_json(dataset)
    body = {"op": "export", **_state(dataset, first), "run": RUN, "programs": []}
    for program in ds.programs:
        out = dispatch({**body, "file": f"advisor_{program}.xlsx"})  # as the client now sends it: no `program`
        assert out["file"]["name"].startswith(f"DEMO_advisor_{program}_")
    with pytest.raises(PayloadError, match="only for cheat_sheet.xlsx"):  # the exact request that failed with 400
        dispatch({**body, "file": f"advisor_{next(iter(ds.programs))}.xlsx", "program": next(iter(ds.programs))})
    with pytest.raises(PayloadError, match="only for cheat_sheet.xlsx"):
        dispatch({**body, "file": "schedule.xlsx", "program": next(iter(ds.programs))})
    cheat = dispatch({**body, "file": "cheat_sheet.xlsx", "program": next(iter(ds.programs))})  # still valid
    assert cheat["file"]["name"].startswith("DEMO_cheat_sheet_")


def test_section_capacity_export_lists_every_section_over_and_near_first(dataset):
    ds = dataset_from_json(dataset)
    sections = json.loads(json.dumps(dataset))["sections"]
    sections[0]["capacity"] = 1  # force one section well over its max
    capped = {**dataset, "sections": sections}
    sch = _schedule(capped)
    f = dispatch({"op": "export", **_state(capped, sch), "run": RUN, "file": "section_capacity.xlsx"})["file"]
    assert f["name"] == "DEMO_section_capacity_Fall_2027_run3.xlsx"
    wb = load_workbook(io.BytesIO(base64.b64decode(f["data"])))
    ws = wb["Section capacity"]
    header = [c.value for c in ws[1]]
    assert header[:3] == ["Course", "Title", "Section"] and "Enrolled" in header and "Max" in header
    rows = list(ws.iter_rows(min_row=2, values_only=True))
    assert len(rows) == len(ds.sections)
    status = header.index("Status")
    ranks = [r[status] for r in rows]
    assert ranks[0] == "OVER MAX"  # over-cap rows come first
    first_ok = next((i for i, v in enumerate(ranks) if v in ("OK", "No max on file")), len(ranks))
    assert all(v in ("OVER MAX", "At max", "Near max") for v in ranks[:first_ok])
    assert ws.cell(2, 1).fill.fgColor.rgb.endswith("F8C9C9")  # highlighted red


def test_apply_move_over_capacity_needs_explicit_confirmation(dataset, first):
    ds = dataset_from_json(dataset)
    rep = dispatch({"op": "report", **_state(dataset, first)})["section_report"]
    # pick a course with two sections and cap the target at its current load
    by_course: dict[str, list[dict]] = {}
    for r in rep:
        by_course.setdefault(r["course"], []).append(r)
    course, (a, b) = next((c, rows[:2]) for c, rows in by_course.items() if len(rows) >= 2 and rows[0]["assigned"] and rows[1]["assigned"])
    key_a, key_b = f"{course} {a['section']}", f"{course} {b['section']}"
    mover = next(aid for (aid, c), k in schedule_from_json(first["assignments"], first["unplaced"], ds)[0].assignments.items()
                 if c == course and k == key_a)
    sections = json.loads(json.dumps(dataset))["sections"]
    for s in sections:
        if f"{s['course']} {s['section']}" == key_b:
            s["capacity"] = b["total_load"]  # exactly full: one more is over the max
    capped = {**dataset, "sections": sections}
    move = {"op": "apply_move", **_state(capped, first), "andrew_id": mover, "course": course, "to": key_b}
    with pytest.raises(PayloadError, match="over its max"):
        dispatch(move)
    out = dispatch({**move, "confirm_over_capacity": True})
    assert out["to"] == key_b


def test_program_workbook_lists_over_max_sections_for_advisors(dataset):
    """B2.6: the per-program file carries an 'Over max' sheet (and a Cover line) so advisors don't promise a seat."""
    ds = dataset_from_json(dataset)
    sections = json.loads(json.dumps(dataset))["sections"]
    sections[0]["capacity"] = 1
    capped = {**dataset, "sections": sections}
    sch = _schedule(capped)
    program = ds.students[sch["assignments"][0][0]].program
    f = dispatch({"op": "export", **_state(capped, sch), "run": RUN, "file": f"advisor_{program}.xlsx"})["file"]
    wb = load_workbook(io.BytesIO(base64.b64decode(f["data"])))
    assert "Over max" in wb.sheetnames
    over = wb["Over max"]
    header = [c.value for c in over[1]]
    assert header[:3] == ["Course", "Section", "Title"] and "Why" in header
    rows = [[c.value for c in r] for r in over.iter_rows(min_row=2)]
    assert rows and rows[0][0] == sections[0]["course"] and rows[0][1] == sections[0]["section"]
    cover = [c.value for c in wb["Cover"]["A"]]
    assert any("Over max" in str(v) for v in cover)


def test_export_names_are_safe_and_versioned_for_odd_program_codes(dataset):
    """B1.2 / B1.4: a program code with spaces or odd characters gives a safe file name; the run number and FINAL
    keep two runs of the same day apart."""
    data = json.loads(json.dumps(dataset))
    odd = "MPM PT/α"
    for st in data["students"]:
        if st["program"] == "BIDA":
            st["program"] = odd
    for p in data["programs"]:
        if p["name"] == "BIDA":
            p["name"] = odd
    sch = _schedule(data)
    f = dispatch({"op": "export", **_state(data, sch), "run": RUN, "file": f"advisor_{odd}.xlsx"})["file"]
    assert f["name"] == "DEMO_advisor_MPM_PT_Fall_2027_run3.xlsx"
    final = dispatch({"op": "export", **_state(data, sch), "run": {**RUN, "status": "final"}, "file": f"advisor_{odd}.xlsx"})["file"]
    assert final["name"] == "DEMO_advisor_MPM_PT_Fall_2027_run3_FINAL.xlsx"


def test_section_capacity_and_advisor_exports_survive_a_section_without_a_max(dataset, first):
    """Round 3 P1: with one section whose max is unknown, pandas carries NaN in the capacity column and
    section_capacity.xlsx raised `cannot convert float NaN to integer`, so the engine answered 500 and the file was
    never filed after a build. Both school-wide and per-program exports must work for such a term."""
    ds_json = json.loads(json.dumps(dataset))
    ds_json["sections"][0]["capacity"] = 0  # 0 = no max on file
    body = {"op": "export", **_state(ds_json, first), "run": RUN, "programs": []}
    cap = dispatch({**body, "file": "section_capacity.xlsx"})["file"]
    assert cap["name"].startswith("DEMO_section_capacity_")
    books = pd.read_excel(io.BytesIO(base64.b64decode(cap["data"])), sheet_name=None)
    table = next(df for df in books.values() if "Course" in df.columns and "Seats left" in df.columns)
    first_sec = ds_json["sections"][0]
    row = table[(table["Course"] == first_sec["course"]) & (table["Section"].astype(str) == first_sec["section"])].iloc[0]
    assert pd.isna(row["Max"]) and pd.isna(row["Seats left"]) and row["Status"] == "Max unknown"
    program = next(iter(dataset_from_json(dataset).programs))
    assert dispatch({**body, "file": f"advisor_{program}.xlsx"})["file"]["name"].startswith(f"DEMO_advisor_{program}_")


# ---- round 8: the max rule in the pre-flight, room seats, the track as uploaded, no empty unit-target columns ----

def test_preflight_section_max_names_the_rule_and_agrees_with_the_summary(dataset, first):
    """The check counts the figure's section events (Builder's decision 4, 2026-11-05: a section past its own Maximum
    Enrollment once), the way the summary and the browser count them. PR 4a.1: a room past its seats is its own check,
    "Room seats" (over_room). 2026-11-19 (build plan 8.2): that check is a warning a person accepts."""
    ok = {c["id"]: c for c in dispatch({"op": "export", **_state(dataset, first), "run": RUN})["preflight"]["checks"]}
    assert ok["over_capacity"]["title"] == "Section max" and ok["over_capacity"]["status"] == "ok"
    assert ok["over_capacity"]["detail"] == "No section is past its Maximum Enrollment."
    assert (ok["over_room"]["title"], ok["over_room"]["status"]) == ("Room seats", "ok")
    assert ok["over_room"]["detail"] == "No room holds more students than its seats."
    sections = json.loads(json.dumps(dataset))["sections"]
    # PR #131 review (Codex): the figure reads the TYPED max (validate records it), so the max is lowered, and the
    # limit (`capacity`, the smaller of the max and the room's seats) with it
    sections[0]["capacity"] = sections[0]["max_enrollment"] = 1
    capped = {**dataset, "sections": sections}
    sch = _schedule(capped)
    out = dispatch({"op": "export", **_state(capped, sch), "run": RUN})
    over = next(c for c in out["preflight"]["checks"] if c["id"] == "over_capacity")
    room = next(c for c in out["preflight"]["checks"] if c["id"] == "over_room")
    n = sch["summary"]["over_capacity_sections"]
    secs = int(over["detail"].split(" ", 1)[0])
    assert room["status"] in ("ok", "warn"), "a room past its seats warns, never blocks"
    rooms = int(room["detail"].split(" ", 1)[0]) if room["status"] == "warn" else 0
    assert n >= 1 and over["status"] == "warn" and secs + rooms == n, "the two checks add up to the figure"
    assert over["detail"].startswith(f"{secs} section(s) past Maximum Enrollment: ")
    assert f"{sections[0]['course']} {sections[0]['section']} (" in over["detail"]


def test_room_seats_travel_to_the_section_report_and_the_capacity_export(sample_ds):
    """`capacity` stays the limit; the room's seats are a second, display-only column ("Room seats")."""
    from scheduler.exports import section_capacity_rows, section_capacity_workbook
    from scheduler.metrics import section_report

    ds = copy.deepcopy(sample_ds)
    key = next(iter(ds.sections))
    ds.sections[key].room_capacity = 63
    ds.sections[key].capacity = 40  # the registrar's max wins; the room is only shown
    sch = schedule_from_json(_schedule(dataset_to_json(ds))["assignments"], [], ds)[0]
    rep = section_report(ds, sch)
    rep = rep.set_index(rep["course"] + " " + rep["section"])
    assert int(rep.loc[key, "room_capacity"]) == 63 and int(rep.loc[key, "capacity"]) == 40
    assert pd.isna(rep["room_capacity"].drop(key)).all()  # unknown everywhere else
    rows = {f"{r['Course']} {r['Section']}": r for r in section_capacity_rows(ds, sch)}
    assert rows[key]["Room seats"] == 63 and rows[key]["Max"] == 40
    assert all(r["Room seats"] is None for k, r in rows.items() if k != key)
    ws = load_workbook(io.BytesIO(section_capacity_workbook(ds, sch)))["Section capacity"]
    header = [c.value for c in ws[1]]
    assert header.index("Room seats") == header.index("Max") + 1
    row = next(r for r in ws.iter_rows(min_row=2, values_only=True) if f"{r[0]} {r[2]}" == key)
    assert row[header.index("Room seats")] == 63 and row[header.index("Max")] == 40


def test_track_as_uploaded_column_appears_only_when_a_track_differs(sample_ds):
    """F14: the Master sheet's program code travels as `track`; the reports show it as "track (as uploaded)" next to
    the program only when it differs from the program the mapping chose."""
    from scheduler.exports import assignments_frame, program_workbook, schedule_workbook
    from scheduler.metrics import student_report

    ds = copy.deepcopy(sample_ds)
    sch = schedule_from_json(_schedule(dataset_to_json(ds))["assignments"], [], ds)[0]
    assert "track" not in student_report(ds, sch).columns and "track (as uploaded)" not in assignments_frame(ds, sch).columns
    plain = pd.read_excel(io.BytesIO(schedule_workbook(ds, sch)), sheet_name="Students")
    assert "track (as uploaded)" not in plain.columns
    aid = next(a for a, s in ds.students.items() if s.program == "BIDA")
    ds.students[aid].track = "BIDA-TRACK"  # the code as uploaded, mapped to BIDA
    stu = student_report(ds, sch)
    assert list(stu.columns)[:4] == ["andrew_id", "name", "program", "track"]
    by_id = stu.set_index("andrew_id")
    assert by_id.loc[aid, "track"] == "BIDA-TRACK" and (by_id["track"].drop(aid) == by_id["program"].drop(aid)).all()
    students = pd.read_excel(io.BytesIO(schedule_workbook(ds, sch)), sheet_name="Students")
    assert list(students.columns)[:4] == ["andrew_id", "name", "program", "track (as uploaded)"]
    advisor = pd.read_excel(io.BytesIO(program_workbook(ds, sch, "BIDA")), sheet_name=None)
    details = advisor["Details"]
    assert list(details.columns)[:4] == ["andrew_id", "name", "program", "track (as uploaded)"]
    assert set(details[details["andrew_id"] == aid]["track (as uploaded)"]) == {"BIDA-TRACK"}
    assert "track (as uploaded)" in advisor["Units & flags"].columns
    assert "track" not in advisor["Units & flags"].columns


def test_unit_target_columns_vanish_when_no_program_has_a_target(dataset, first):
    """F17: the curriculum map carries no unit targets. Instead of empty columns and a check that says every student
    meets a target that does not exist, the columns are dropped and the check says so."""
    data = json.loads(json.dumps(dataset))
    for p in data["programs"]:
        p["core_unit_target"] = 0
    out = dispatch({"op": "report", **_state(data, first)})
    assert out["student_report"] and all("core_unit_target" not in r and "units_vs_target" not in r for r in out["student_report"])
    with_targets = dispatch({"op": "report", **_state(dataset, first)})["student_report"]
    assert all("core_unit_target" in r and "units_vs_target" in r for r in with_targets)
    checks = {c["id"]: c for c in dispatch({"op": "export", **_state(data, first), "run": RUN})["preflight"]["checks"]}
    assert checks["unit_target"] == {"id": "unit_target", "status": "ok", "title": "Unit targets",
                                     "detail": "No unit targets on file (the curriculum map carries none)."}
    old = {c["id"]: c for c in dispatch({"op": "export", **_state(dataset, first), "run": RUN})["preflight"]["checks"]}
    assert old["unit_target"]["detail"] == "Every student meets their core unit target (exemptions count toward it)."
    f = dispatch({"op": "export", **_state(data, first), "run": RUN, "file": "schedule.xlsx"})["file"]
    students = pd.read_excel(io.BytesIO(base64.b64decode(f["data"])), sheet_name="Students")
    assert "core_unit_target" not in students.columns and "units_vs_target" not in students.columns
    assert "scheduled_units" in students.columns


def test_conflict_sheets_pick_the_main_meeting_and_list_the_rest(dataset, first):
    """F07 / F09: the Day columns hold the meeting with the most class time per week (then the one on more days, then
    the file's order), Review the next one, a third meeting goes under "Also meets", and the Cover says the workbook is
    regenerated."""
    data = json.loads(json.dumps(dataset))
    target = data["sections"][0]
    target["meetings"] = [{"days": "T", "start": 700, "end": 760},  # listed first in the file, but 60 minutes a week
                          {"days": "F", "start": 540, "end": 700},  # 160 minutes on one day: the review
                          {"days": "MW", "start": 600, "end": 680}]  # 160 minutes on two days: the main meeting
    course, section = target["course"], target["section"]
    program = next(p["name"] for p in data["programs"] if course in p["core_courses"])
    body = {"op": "export", **_state(data, first), "run": RUN, "file": "conflict_sheets.xlsx"}
    wb = load_workbook(io.BytesIO(base64.b64decode(dispatch(body)["file"]["data"])))
    ws = wb[program]
    headers = [ws.cell(1, c).value for c in range(2, 13)]
    assert headers == ["Course No", "Section", "Course Title", "Units", "Day", "Begin Time", "End Time",
                       "Review Day", "Review Begin Time", "Review End Time", "Also meets"]
    row = next(r for r in ws.iter_rows(min_row=2, values_only=True) if r[1] == course and str(r[2]) == section)
    assert row[5:8] == ("MW", "10:00AM", "11:20AM")
    assert row[8:11] == ("F", "9:00AM", "11:40AM")
    assert row[11] == "T 11:40AM-12:40PM"
    # a one-day evening lecture with a shorter, earlier one-day review keeps the lecture in the Day columns
    target["meetings"] = [{"days": "W", "start": 1110, "end": 1280}, {"days": "F", "start": 540, "end": 590}]
    wb2 = load_workbook(io.BytesIO(base64.b64decode(dispatch({"op": "export", **_state(data, first), "run": RUN, "file": "conflict_sheets.xlsx"})["file"]["data"])))
    row2 = next(r for r in wb2[program].iter_rows(min_row=2, values_only=True) if r[1] == course and str(r[2]) == section)
    assert row2[5:8] == ("W", "6:30PM", "9:20PM") and row2[8:11] == ("F", "9:00AM", "9:50AM")
    others = [r for r in ws.iter_rows(min_row=2, values_only=True) if r[1] and (r[1], str(r[2])) != (course, section)]
    assert others and all(r[11] in (None, "") for r in others)  # one meeting: nothing else to list
    cover = [c.value for c in wb["Cover"]["A"] if c.value]
    assert cover[-1] == CONFLICT_SHEETS_REGENERATED  # #111: the office's tab names are kept, the colours are not
    assert "DRAFT · Run #3" in cover and "SYNTHETIC DEMO DATA" in cover
    # a final file of real data has no stamps, but still says it is regenerated
    final = dispatch({**body, "run": {**RUN, "status": "final", "data_mode": "real"}})["file"]
    cover = [c.value for c in load_workbook(io.BytesIO(base64.b64decode(final["data"])))["Cover"]["A"] if c.value]
    assert cover == [CONFLICT_SHEETS_REGENERATED]


def test_export_names_carry_the_data_mode_prefix(dataset, first):
    """F10 / G03: every file the engine hands back says what data it holds in its name. Demo data from the app is
    DEMO_, a test term's copies TEST_; real and anonymized data carry no prefix. The run tag stays as it was."""
    body = {"op": "export", **_state(dataset, first), "file": "schedule.xlsx"}
    names = {mode: dispatch({**body, "run": {**RUN, "data_mode": mode}})["file"]["name"]
             for mode in ("synthetic", "test", "anonymized", "real")}
    assert names == {"synthetic": "DEMO_schedule_Fall_2027_run3.xlsx", "test": "TEST_schedule_Fall_2027_run3.xlsx",
                     "anonymized": "schedule_Fall_2027_run3.xlsx", "real": "schedule_Fall_2027_run3.xlsx"}
    final = dispatch({**body, "run": {**RUN, "data_mode": "test", "status": "final"}})["file"]["name"]
    assert final == "TEST_schedule_Fall_2027_run3_FINAL.xlsx"
    advisor = dispatch({**body, "file": "advisor_BIDA.xlsx", "run": {**RUN, "data_mode": "test"}})["file"]["name"]
    assert advisor == "TEST_advisor_BIDA_Fall_2027_run3.xlsx"
    events = []
    dispatch({**body, "run": {**RUN, "data_mode": "test"}}, before_file=events.append)
    assert events[0]["target"] == {"file": "TEST_schedule_Fall_2027_run3.xlsx"}  # the chain names the file as sent


def test_schedule_counts_the_locked_placements_it_kept(dataset, first):
    """F03: the office's own placements come in locked; the build says how many it kept so Upload can show it."""
    ds = dataset_from_json(dataset)
    base = copy.deepcopy(first["assignments"])
    rows = [i for i, (a, c, _, _) in enumerate(base) if ds.students[a].program == "BIDA"][:3]
    for i in rows:
        base[i][3] = True
    out = _schedule(dataset, assignments=base, unplaced=first["unplaced"])
    assert out["kept_locked"] == 3 and out["warnings"] == []
    assert all([a, c, k, True] in out["assignments"] for a, c, k, _ in (base[i] for i in rows))
    gone = copy.deepcopy(base)
    gone.append(["zzz99", "95-891", "95-891 A", True])  # a locked row for a student not in this dataset: dropped, not kept
    out = _schedule(dataset, assignments=gone, unplaced=first["unplaced"])
    assert out["kept_locked"] == 3 and len(out["warnings"]) == 1
    assert out["warnings"][0].startswith("1 assignment(s) from the previous version were dropped")


def test_preview_move_best_fit_follows_the_seats_proportional_rule():
    """Review's "Best fit" ranks sections the way the engine balances them: by fill ratio when every section has a
    max. 20 seats holding 10 (half full) is a worse fit than 40 seats holding 18 (under half), even though it has
    fewer students; with a section without a max the old head-count rule is back."""
    mk = lambda s, d, cap: {"course": "10-001", "section": s, "title": "T", "units": 12, "mini": "F",  # noqa: E731
                            "meetings": [{"days": d, "start": 540, "end": 620}], "capacity": cap, "enrolled": 0}
    data = {"v": 1, "sections": [mk("A", "M", 20), mk("B", "T", 40)],
            "students": [{"andrew_id": f"s{i:02d}", "program": "P"} for i in range(29)],
            "programs": [{"name": "P", "core_courses": ["10-001"], "core_unit_target": 12, "elective_units": 0,
                          "advisor_emails": "", "director_emails": ""}], "exemptions": {}}
    rows = [[f"s{i:02d}", "10-001", "10-001 A" if i < 10 else "10-001 B", False] for i in range(28)]  # s28 has no seat yet
    body = {"op": "preview_move", "assignments": rows, "unplaced": [], "settings": {}, "andrew_id": "s28", "course": "10-001"}
    out = dispatch({**body, "dataset": data})
    assert out["best"] == "10-001 B" and [c["load_before"] for c in out["candidates"]] == [10, 18]
    assert out["targets"] == {"10-001 A": 9.3, "10-001 B": 18.7}  # the seats-proportional share the panel shows
    counts = {**data, "sections": [mk("A", "M", 0), mk("B", "T", 40)]}  # no max on A: equal counts, so A is emptier
    again = dispatch({**body, "dataset": counts})
    assert again["best"] == "10-001 A" and again["targets"] == {"10-001 A": 14.0, "10-001 B": 14.0}


def test_a_negative_max_or_seat_count_is_refused():
    """A negative section max made the seats-proportional targets divide by zero (round 8 code review)."""
    import pytest

    from scheduler.webapi import PayloadError
    mk = lambda cap, enrolled=0: {"course": "10-001", "section": "A", "title": "T", "units": 12, "mini": "F",  # noqa: E731
                                  "meetings": [{"days": "M", "start": 540, "end": 620}], "capacity": cap, "enrolled": enrolled}
    base = {"v": 1, "students": [{"andrew_id": "s01", "program": "P"}],
            "programs": [{"name": "P", "core_courses": ["10-001"], "core_unit_target": 12, "elective_units": 0,
                          "advisor_emails": "", "director_emails": ""}], "exemptions": {}}
    for section in (mk(-20), mk(20, -1)):
        with pytest.raises(PayloadError):
            dispatch({"op": "schedule", "dataset": {**base, "sections": [section]}, "settings": {}})


# ---- round 9: per-section rosters for professors, one section or all of them in a zip ----

def _roster_key(first) -> str:
    counts: dict[str, int] = {}
    for _aid, _course, key, _locked in first["assignments"]:
        counts[key] = counts.get(key, 0) + 1
    return max(sorted(counts), key=lambda k: counts[k])


def test_section_roster_rows_emails_and_stamps(dataset, first, sch):
    from openpyxl import load_workbook

    from scheduler.exports import ROSTER_COLUMNS, cmu_email

    key = _roster_key(first)
    out = dispatch({"op": "export", **_state(dataset, first), "run": RUN, "file": "section_roster.xlsx", "section": key})
    f = out["file"]
    assert f["name"] == f"DEMO_{key} roster_Fall_2027_run3.xlsx"
    wb = load_workbook(io.BytesIO(base64.b64decode(f["data"])))
    assert wb.sheetnames == ["Cover", "Section", "Roster"]
    cover = [r[0] for r in wb["Cover"].iter_rows(values_only=True)]
    assert cover[0] == "Fall 2027 · Run #3 (draft)" and "SYNTHETIC DEMO DATA" in cover and "DRAFT · Run #3" in cover
    roster = list(wb["Roster"].iter_rows(values_only=True))
    assert list(roster[0]) == ROSTER_COLUMNS
    ids = sorted(a for a, _c, k, _l in first["assignments"] if k == key)
    assert [r[0] for r in roster[1:]] == ids
    assert all(r[2] == f"{r[0]}@andrew.cmu.edu" for r in roster[1:])
    ds = dataset_from_json(dataset)
    sec = ds.sections[key]
    assert {(r[3], r[4]) for r in roster[1:]} <= {(ds.students[a].program, sec.describe_times()) for a in ids}
    section = list(wb["Section"].iter_rows(values_only=True))
    assert section[0] == ("Course", "Section", "Title", "Mini", "Units", "Meets", "Room", "Students")
    assert section[1][:2] == (sec.course, sec.section) and section[1][-1] == len(ids)
    assert cmu_email("row0012") == "" and cmu_email(" AB12 ") == "ab12@andrew.cmu.edu" and cmu_email("") == ""


def test_section_rosters_zip_has_one_workbook_per_section_with_students(dataset, first):
    import zipfile

    from openpyxl import load_workbook

    out = dispatch({"op": "export", **_state(dataset, first), "run": {**RUN, "data_mode": "test"},
                    "file": "section_rosters.zip"})["file"]
    assert out["name"] == "TEST_section_rosters_Fall_2027_run3.zip" and out["content_type"] == "application/zip"
    zf = zipfile.ZipFile(io.BytesIO(base64.b64decode(out["data"])))
    keys = sorted({k for _a, _c, k, _l in first["assignments"]})
    assert sorted(zf.namelist()) == sorted(f"TEST_{k} roster.xlsx" for k in keys)
    total = 0
    for name in zf.namelist():
        wb = load_workbook(io.BytesIO(zf.read(name)))
        assert "TEST DATA" in [r[0] for r in wb["Cover"].iter_rows(values_only=True)]
        total += wb["Roster"].max_row - 1
    assert total == len(first["assignments"]), "every placement is on exactly one roster"


def test_section_roster_refusals(dataset, first):
    base = {"op": "export", **_state(dataset, first), "run": RUN}
    for body, words in (
        ({**base, "file": "section_roster.xlsx"}, "'section' must be a section this schedule places students in"),
        ({**base, "file": "section_roster.xlsx", "section": "99-999 Z"}, "'section' must be a section"),
        ({**base, "file": "section_roster.xlsx", "section": 3}, "'section' must be a section"),
        ({**base, "file": "schedule.xlsx", "section": _roster_key(first)}, "'section' is only for section_roster.xlsx"),
        ({**base, "section": _roster_key(first)}, "'section' is only for section_roster.xlsx"),
    ):
        with pytest.raises(PayloadError, match=words):
            dispatch(body)


def test_section_roster_leaves_its_chain_entry_and_is_refused_without_downloads(signed_in, chain_db, dataset, first):
    rows, _who = signed_in
    mod = _load_handler()
    key = _roster_key(first)
    body = {"op": "export", **_state(dataset, first), "run": RUN, "file": "section_roster.xlsx", "section": key}
    rows["staff@school.edu"] = {"role": "editor", "download": False}
    status, out = _FakeRequest(mod, json.dumps(body).encode(), "Bearer t").post()
    assert status == 403 and chain_db.entries() == []
    rows["staff@school.edu"] = {"role": "editor", "download": True}
    status, out = _FakeRequest(mod, json.dumps(body).encode(), "Bearer t").post()
    assert status == 200
    [entry] = chain_db.entries()
    assert entry["type"] == "data.export" and entry["target"] == {"file": f"DEMO_{key} roster_Fall_2027_run3.xlsx"}
    assert entry["details"] == {"op": "export", "file": "section_roster.xlsx", "program": None, "term": "Fall 2027",
                                "run": 3, "status": "draft", "section": key}


def test_preview_and_apply_move_count_a_shared_room_together():
    """Issue #114: Review's move preview and the apply gate read a section sharing its room and time against the pair.
    95-452 A alone is 2 / 3; with 95-752 A (51 in the same room at the same time) the pair is 53 / 38. Pinned
    counterexample: on HEAD the candidate read 2 → 3 / 3, verdict ok, and apply_move saved it without a word."""
    mw = [{"days": "MW", "start": 1020, "end": 1100}]
    mk = lambda course, s, cap, enrolled, room: {"course": course, "section": s, "title": "T", "units": 12, "mini": "F",  # noqa: E731
                                                 "meetings": mw, "capacity": cap, "enrolled": enrolled, "room": room}
    data = {"v": 1, "sections": [mk("95-452", "A", 3, 2, "HBH 1206"), mk("95-452", "B", 40, 0, "HBH 1007"), mk("95-752", "A", 35, 51, "hbh 1206")],
            "students": [{"andrew_id": "s01", "program": "P"}],
            "programs": [{"name": "P", "core_courses": ["95-452"], "core_unit_target": 12, "elective_units": 0,
                          "advisor_emails": "", "director_emails": ""}], "exemptions": {}}
    body = {"dataset": data, "assignments": [], "unplaced": [["s01", "95-452", "no seat"]], "settings": {}, "andrew_id": "s01", "course": "95-452"}
    out = dispatch({"op": "preview_move", **body})
    a, b = (next(c for c in out["candidates"] if c["section_key"] == k) for k in ("95-452 A", "95-452 B"))
    assert (a["load_before"], a["load_after"], a["capacity"], a["shared_with"], a["verdict"]) == (53, 54, 38, ["95-752 A"], "warn")
    assert "Over capacity (54 / 38)" in a["notes"]
    assert (b["load_before"], b["load_after"], b["capacity"], b["shared_with"], b["verdict"]) == (0, 1, 40, [], "ok")
    assert out["best"] == "95-452 B"
    with pytest.raises(PayloadError, match=r"95-452 A would be over its max \(54 / 38, shared with 95-752 A in HBH 1206 \(room seats unknown\)\)"):
        dispatch({"op": "apply_move", **body, "to": "95-452 A"})
    assert dispatch({"op": "apply_move", **body, "to": "95-452 A", "confirm_over_capacity": True})["to"] == "95-452 A"
    # the import check reads the same rule (on HEAD 95-452 A at 3 / 3 alone passed in silence); a preview onto the
    # section the student is already in changes no load (from_load_after is the current load, not one less)
    from scheduler.overrides import validate_schedule
    ds, sch = dataset_from_json(data), Schedule({("s01", "95-452"): "95-452 A"})
    assert validate_schedule(ds, sch) == ["95-452 A: over capacity (54/38, shared with 95-752 A in HBH 1206 (room seats unknown))", "95-752 A: over capacity (51/35)"]
    pv = preview_move(ds, sch, "s01", "95-452", "95-452 A")
    assert (pv.from_load_after, pv.to_load_after, pv.to_capacity, pv.to_shared_with) == (3, 54, 38, ["95-752 A"])
    # the own max still gates inside a roomy pool: 2 / 2 with a pool of 16 / 32 reads as today
    data["sections"][0].update(capacity=2, enrolled=2)
    data["sections"][2].update(capacity=30, enrolled=14)
    a = next(c for c in dispatch({"op": "preview_move", **body})["candidates"] if c["section_key"] == "95-452 A")
    assert (a["load_before"], a["load_after"], a["capacity"], a["shared_with"]) == (2, 3, 2, [])
    with pytest.raises(PayloadError, match=r"over its max \(3 / 2\)\."):
        dispatch({"op": "apply_move", **body, "to": "95-452 A"})
    # 2026-11-20: the same shared room with KNOWN seats (38, holding 53) is the room's own question, counted together:
    # the preview says "Room full" with the pair's numbers as a warning, never the best fit; apply asks for the room's
    # own confirmation (the section-max flag does not answer for it) and saves with it
    data["sections"][0].update(capacity=3, enrolled=2, room_capacity=38)
    data["sections"][2].update(capacity=35, enrolled=51, room_capacity=38)
    out = dispatch({"op": "preview_move", **body})
    a = next(c for c in out["candidates"] if c["section_key"] == "95-452 A")
    assert a["room_full"] and a["verdict"] == "warn" and out["best"] == "95-452 B"
    assert a["notes"] == ["Room full (53 / 38 seats in HBH 1206)"]
    with pytest.raises(PayloadError, match=r"95-452 A has no seat left in its room \(53 / 38 seats in HBH 1206, with 95-752 A\)\. "
                                           r"Confirm that you want to go past the room's seats\."):
        dispatch({"op": "apply_move", **body, "to": "95-452 A", "confirm_over_capacity": True})
    assert dispatch({"op": "apply_move", **body, "to": "95-452 A", "confirm_over_room": True})["to"] == "95-452 A"


# --- one of, never two (2026-11-20, the build plan 3.6) -------------------------------------------------------------

SWITCH = ("xa already takes 90-711 (90-711 A). 90-707, 90-711 and 90-777 are one requirement, so a student takes one of "
          "them, not two. To switch, drop 90-711 and add 90-707 in one change.")


def _stats_dataset() -> dict:
    """The stats set 90-707 / 90-711 / 90-777, every member listed by P; xa holds 90-711 A (a test-built term)."""
    mk = lambda c, s, d: {"course": c, "section": s, "title": c, "units": 6, "mini": "F",  # noqa: E731
                          "meetings": [{"days": d, "start": 540, "end": 620}], "capacity": 0, "enrolled": 0}
    return {"v": 1, "sections": [mk("90-707", "A", "M"), mk("90-707", "B", "W"), mk("90-711", "A", "T"),
                                 mk("90-777", "A1", "R"), mk("10-001", "A", "F")],
            "students": [{"andrew_id": "xa", "program": "P"}, {"andrew_id": "xb", "program": "P"}],
            "programs": [{"name": "P", "core_courses": ["90-707", "90-711", "90-777", "10-001"], "core_unit_target": 12,
                          "elective_units": 0, "advisor_emails": "", "director_emails": ""}],
            "exemptions": {}, "placements": {"xa": {"stats": "90-711"}},
            "placement_groups": [{"id": "stats", "courses": ["90-707", "90-711", "90-777"], "programs": []}]}


def test_apply_move_refuses_a_second_course_of_one_set_and_the_switch_passes():
    ds = _stats_dataset()
    base = {"dataset": ds, "assignments": [["xa", "90-711", "90-711 A", False]], "unplaced": [], "settings": {}}
    with pytest.raises(PayloadError) as err:
        dispatch({"op": "apply_move", **base, "andrew_id": "xa", "course": "90-707", "to": "90-707 A"})
    assert str(err.value) == SWITCH
    out = dispatch({"op": "apply_move", **base, "andrew_id": "xa", "course": "90-707", "to": "90-707 A",
                    "also_drop": "90-711"})
    assert [a[:3] for a in out["assignments"]] == [["xa", "90-707", "90-707 A"]]
    # the switch leaves the requirement met: no "dropped by a manual change" row for 90-711, no row for 90-707
    assert [u for u in out["unplaced"] if u[0] == "xa" and u[1] in ("90-707", "90-711", "90-777")] == []
    # a move within the held course is not a second course
    ds2 = copy.deepcopy(ds)
    ds2["sections"].append({**ds2["sections"][2], "section": "B", "meetings": [{"days": "W", "start": 700, "end": 780}]})
    dispatch({"op": "apply_move", **{**base, "dataset": ds2}, "andrew_id": "xa", "course": "90-711", "to": "90-711 B"})


def test_preview_move_notes_the_switch_and_never_rates_it_best_fit():
    ds = _stats_dataset()
    out = dispatch({"op": "preview_move", "dataset": ds, "assignments": [["xa", "90-711", "90-711 A", False]],
                    "unplaced": [], "settings": {}, "andrew_id": "xa", "course": "90-707"})
    note = "Already takes 90-711 (90-711 A). Choosing this switches: 90-711 is dropped."
    for c in out["candidates"]:
        assert note in c["notes"] and "Best fit" not in c["notes"] and c["verdict"] == "warn", c
    assert out["best"] is None


def test_reimport_refuses_a_row_placing_a_second_course_of_one_set_and_keeps_the_others():
    ds = _stats_dataset()
    out = _reimport(ds, [["xa", "90-711", "90-711 A", False]],
                    "andrew_id,course,section\nxa,90-707,A\nxa,10-001,A\nxb,90-707,A\nxb,90-777,A1\n")
    assert sorted((a["andrew_id"], a["to"]) for a in out["accepted"]) == [("xa", "10-001 A"), ("xb", "90-707 A")]
    assert [(r["row"], r["reason"]) for r in out["rejected"]] == [
        (2, SWITCH),
        (5, "xb already takes 90-707 (90-707 A). 90-707, 90-711 and 90-777 are one requirement, so a student takes one "
            "of them, not two. To switch, drop 90-707 and add 90-777 in one change.")]
    # a stored past year keeps every row, as before
    kept = _reimport(ds, [["xa", "90-711", "90-711 A", False]], "andrew_id,course,section\nxa,90-707,A\n",
                     keep_conflicts=True)
    assert kept["rejected"] == [] and len(kept["accepted"]) == 1


def test_reimport_never_refuses_a_second_course_for_a_row_that_is_itself_refused():
    # 2026-11-20 review: xb holds neither course; row 2 (90-707 A, Monday) clashes with a kept course, row 3
    # (90-777 A1, Thursday) is clash-free. Row 3 goes through; row 2 is refused for the clash only.
    ds = _stats_dataset()
    ds["sections"].append({**ds["sections"][4], "course": "10-002", "section": "A",
                           "meetings": [{"days": "M", "start": 540, "end": 620}]})
    ds["programs"][0]["core_courses"].append("10-002")
    out = _reimport(ds, [["xa", "90-711", "90-711 A", False], ["xb", "10-002", "10-002 A", False]],
                    "andrew_id,course,section\nxb,90-707,A\nxb,90-777,A1\n")
    assert [(a["row"], a["to"]) for a in out["accepted"]] == [(3, "90-777 A1")]
    assert [(r["row"], r["reason"]) for r in out["rejected"]] == [(2, "conflicts with 10-002 A")]
