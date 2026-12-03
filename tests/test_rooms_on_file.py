"""2026-11-05, the owner's upload lifecycle rule: after the first upload the Room capacity workbook is optional. The
workspace's rooms on file (the workbook as last uploaded) go with a convert as ``room_sheet`` and are the room sheet
when no workbook is in the slot; a workbook in the slot wins. And the term's cores on file (``fallback_programs``) are
merged into a programs table the convert filled from seminar cores alone. Synthetic data only."""
from __future__ import annotations

import base64
import io

import pandas as pd
import pytest

from scheduler.rooms import DATASET_ROOMS_MAX, MAX_ENROLLMENT_MAX, normalize_room, room_sheet_from
from scheduler.school_bundle import load_school_bundle
from scheduler.school_synth import workbooks_as_bytes
from scheduler.webapi import PayloadError, _merge_fallback_programs, dispatch
from scheduler.models import Program


def _file(data: bytes, name: str) -> dict:
    return {"name": name, "data": base64.b64encode(data).decode()}


def _bio(data: bytes, name: str) -> io.BytesIO:
    bio = io.BytesIO(data)
    bio.name = name
    return bio


def test_room_sheet_from_checks_every_row_and_keeps_the_smaller_of_a_room():
    assert room_sheet_from(None) == []
    assert room_sheet_from([{"room": " HBH 1006 ", "seats": 38}, {"room": "hbh-1006", "seats": 40}]) == [("HBH 1006", 38)]
    assert room_sheet_from([{"room": "HBH 1006", "seats": 99}, {"room": "hbh-1006", "seats": 38}]) == [("HBH 1006", 38)]
    assert room_sheet_from([{"room": "HBH A301", "seats": MAX_ENROLLMENT_MAX}]) == [("HBH A301", MAX_ENROLLMENT_MAX)]
    for bad, words in (
        ("x", "must be a list"),
        ([{"room": "", "seats": 3}], "room name"),
        ([{"room": "R" * 81, "seats": 3}], "room name"),
        ([{"room": "HBH 1", "seats": 0}], "from 1 to"),
        ([{"room": "HBH 1", "seats": MAX_ENROLLMENT_MAX + 1}], "from 1 to"),
        ([{"room": "HBH 1", "seats": True}], "from 1 to"),
        ([{"room": "HBH 1", "seats": 3.5}], "from 1 to"),
        ([{"room": "--", "seats": 3}], "no letters or digits"),
        ([{"room": "HBH 1", "seats": 3}] * (DATASET_ROOMS_MAX + 1), f"more than {DATASET_ROOMS_MAX}"),
    ):
        with pytest.raises(ValueError, match=words):
            room_sheet_from(bad)


def _limits(sections: pd.DataFrame) -> dict[str, tuple[int, int, str]]:
    return {f"{r.course} {r.section}": (int(r.capacity), int(r.room_capacity), str(r.room)) for r in sections.itertuples()}


def test_the_rooms_on_file_are_the_room_sheet_when_no_workbook_is_in_the_slot():
    books = workbooks_as_bytes(n_students=4)
    with_file = load_school_bundle(master_sheet=_bio(books["master_sheet"], "Master.xlsx"),
                                   room_capacity=_bio(books["room_capacity"], "Room capacity.xlsx"))
    assert with_file.rooms_source == "workbook"
    on_file = [(r, int(c)) for r, c in zip(with_file.rooms["room"], with_file.rooms["capacity"])]
    assert on_file

    reused = load_school_bundle(master_sheet=_bio(books["master_sheet"], "Master.xlsx"), room_sheet=on_file)
    assert reused.rooms_source == "on_file"
    assert list(reused.rooms.columns) == ["room", "capacity"]
    assert [(r, int(c)) for r, c in zip(reused.rooms["room"], reused.rooms["capacity"])] == on_file
    # every section joins the same seats and gets the same limit as with the workbook
    assert _limits(reused.sections) == _limits(with_file.sections)
    assert any("the %d room(s) on file for the workspace were used" % len(on_file) in w for w in reused.report.warnings)
    assert not any("replaces" in w for w in reused.report.warnings)

    # nothing in the slot and nothing on file: today's behaviour, the typed Capacity alone (no join, no room list)
    bare = load_school_bundle(master_sheet=_bio(books["master_sheet"], "Master.xlsx"))
    assert bare.rooms_source == "" and bare.rooms.empty
    assert _limits(bare.sections) != _limits(with_file.sections)


def test_a_workbook_in_the_slot_wins_over_the_rooms_on_file_and_says_so():
    books = workbooks_as_bytes(n_students=4)
    stale = [("HBH 1002", 10), ("HBH 9998", 5)]  # the rooms on file say something else
    out = load_school_bundle(master_sheet=_bio(books["master_sheet"], "Master.xlsx"),
                             room_capacity=_bio(books["room_capacity"], "Room capacity.xlsx"), room_sheet=stale)
    assert out.rooms_source == "workbook"
    seats = {normalize_room(r): int(c) for r, c in zip(out.rooms["room"], out.rooms["capacity"])}
    assert seats["HBH1002"] == 63 and "HBH9998" not in seats
    assert any("this workbook replaces the 2 room(s) on file" in w for w in out.report.warnings)


def test_school_bundle_op_takes_the_rooms_on_file_and_drifts_against_them():
    books = workbooks_as_bytes(n_students=4)
    master = {"master_sheet": _file(books["master_sheet"], "Master sheet.xlsx")}
    with_file = dispatch({"op": "school_bundle", "files": {**master, "room_capacity": _file(books["room_capacity"], "Rooms.xlsx")}})
    assert with_file["rooms_source"] == "workbook" and with_file["rooms"]
    reused = dispatch({"op": "school_bundle", "files": master, "room_sheet": with_file["rooms"]})
    assert reused["rooms_source"] == "on_file"
    assert reused["rooms"] == with_file["rooms"], "Dataset.rooms is the same list again (the store is not rewritten)"
    assert reused["rooms_csv"] == with_file["rooms_csv"]
    assert reused["sections_csv"] == with_file["sections_csv"]
    assert reused["summary"]["rooms"] == with_file["summary"]["rooms"]
    assert reused["room_drift"] == []
    # a capacity saved in the app still drifts against the rooms on file, as it does against the sheet (round 10, K2)
    edited = dispatch({"op": "school_bundle", "files": master, "room_sheet": with_file["rooms"],
                       "room_overrides": [{"room": "HBH 1002", "seats": 20}]})
    assert edited["room_drift"] == [{"room": "HBH 1002", "sheet": 63, "saved": 20, "typed": False}]
    assert any("the room sheet says 63, your saved capacity is 20; kept 20" in w for w in edited["warnings"])
    # no workbook and nothing on file: the slot is simply empty, as before
    bare = dispatch({"op": "school_bundle", "files": master})
    assert bare["rooms_source"] == "" and bare["rooms"] == []
    with pytest.raises(PayloadError, match="from 1 to"):
        dispatch({"op": "school_bundle", "files": master, "room_sheet": [{"room": "HBH 1002", "seats": 0}]})
    with pytest.raises(PayloadError, match="must be a list"):
        dispatch({"op": "school_bundle", "files": master, "room_sheet": {"room": "HBH 1002"}})


# ---------- the term's cores on file merged into a programs table the convert filled from seminar cores alone ----------
def test_merge_fallback_programs_fills_what_the_file_lacks():
    file_programs = {"BIDA": Program("BIDA", ["94-700"], sheet="BIDA tab")}  # a seminar core only
    on_file = {
        "BIDA": Program("BIDA", ["95-703", "95-791", "94-700"], 48, 12, "a@school.edu", "d@school.edu"),
        "MISM": Program("MISM", ["95-702"], 36, 6),
    }
    merged = _merge_fallback_programs(file_programs, on_file)
    assert list(merged) == ["BIDA", "MISM"]
    assert merged["BIDA"].core_courses == ["94-700", "95-703", "95-791"], "the file's first, then the cores on file"
    assert (merged["BIDA"].core_unit_target, merged["BIDA"].elective_units) == (48, 12)
    assert merged["BIDA"].advisor_emails == "a@school.edu" and merged["BIDA"].sheet == "BIDA tab"
    assert merged["MISM"] is on_file["MISM"]
    # a file's own values win where it has them
    file_programs = {"BIDA": Program("BIDA", ["94-700"], 60, 0, "x@school.edu")}
    merged = _merge_fallback_programs(file_programs, on_file)
    assert (merged["BIDA"].core_unit_target, merged["BIDA"].elective_units, merged["BIDA"].advisor_emails) == (60, 12, "x@school.edu")
    assert _merge_fallback_programs({}, on_file) == on_file
    assert _merge_fallback_programs(file_programs, {}) == file_programs


def test_validate_merges_the_cores_on_file_into_a_partial_programs_file(sample_dir):
    kinds = ("sections", "students", "programs")
    files = {k: _file((sample_dir / f"{k}.csv").read_bytes(), f"{k}.csv") for k in kinds}
    full = dispatch({"op": "validate", "files": files})
    assert full["ok"], full["errors"]
    on_file = full["dataset"]["programs"]
    assert len(on_file) >= 2
    # the convert filled the programs slot from one seminar core: the term's cores on file are merged in
    partial = f"program,course\n{on_file[0]['name']},94-700\n".encode()
    files["programs"] = _file(partial, "programs.csv")
    alone = dispatch({"op": "validate", "files": files})
    assert [p["name"] for p in alone["dataset"]["programs"]] == [on_file[0]["name"]], "without the fallback: the file alone (as before)"
    assert any("has no requirements defined" in w["message"] for w in alone["warnings"])
    merged = dispatch({"op": "validate", "files": files, "fallback_programs": on_file})
    assert merged["ok"], merged["errors"]
    got = {p["name"]: p for p in merged["dataset"]["programs"]}
    assert set(got) == {p["name"] for p in on_file}
    first = got[on_file[0]["name"]]
    assert first["core_courses"][0] == "94-700" and set(on_file[0]["core_courses"]) <= set(first["core_courses"])
    assert first["core_unit_target"] == on_file[0]["core_unit_target"]
    for p in on_file[1:]:
        assert got[p["name"]] == p
    assert not any("has no requirements defined" in w["message"] for w in merged["warnings"])
