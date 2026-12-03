"""2026-11-05, the owner's upload lifecycle rule (Codex review of PR #131): after the first upload the Curriculum map is
optional while the term's cores are on file. Those cores list both alternatives of every "course A or course B" cell,
so a convert without the map must also carry the term's choices on file (``school_bundle.choices_on_file``), or the
build would require both. The carried choices become this term's placement groups and choice items by the one rule
the map's own cells follow (the same item ids, so the overrides on file still apply; a pick saved under the old "which
default" question does not, 2026-11-21); a map in the slot is the whole truth.
Synthetic data only."""
from __future__ import annotations

import base64
import io

import pytest

from scheduler.school_bundle import CURRICULUM_ON_FILE, load_school_bundle
from scheduler.school_synth import workbooks_as_bytes
from scheduler.webapi import MAX_CHOICES_ON_FILE, PayloadError, choices_on_file_from, dataset_from_json, dispatch


def _bio(data: bytes, name: str) -> io.BytesIO:
    bio = io.BytesIO(data)
    bio.name = name
    return bio


def _file(data: bytes, name: str) -> dict:
    return {"name": name, "data": base64.b64encode(data).decode()}


def _books():
    books = workbooks_as_bytes(n_students=12)
    return {
        "conflict_sheets": _bio(books["conflict_sheets"], "Conflict Sheets.xlsx"),
        "curriculum_map": _bio(books["curriculum_map"], "Curriculum map.xlsx"),
        "room_capacity": _bio(books["room_capacity"], "Room capacity.xlsx"),
        "master_sheet": _bio(books["master_sheet"], "Master.xlsx"),
    }


def _groups(bundle) -> set[tuple[tuple[str, ...], tuple[str, ...]]]:
    return {(tuple(sorted(g.courses)), tuple(sorted(g.programs))) for g in bundle.placement_groups}


def _on_file(bundle) -> list[tuple[str, tuple[str, ...], str]]:
    """What the browser sends (choices.ts curriculumChoicesOnFile): the items with a Curriculum map source."""
    out = []
    for item in bundle.choice_items:
        src = next((s for s in item["sources"] if s["file"] in ("Curriculum map", CURRICULUM_ON_FILE)), None)
        if src is not None:
            out.append((item["program"], tuple(item["courses"]), src["label"]))
    return out


def test_choices_on_file_from_checks_the_shape():
    assert choices_on_file_from(None) == []
    assert choices_on_file_from([]) == []
    assert choices_on_file_from([{"program": " MAM ", "courses": ["90-710", "90-709", "90-710"], "label": "Economics"}]) == [
        ("MAM", ("90-710", "90-709"), "Economics")
    ]
    assert choices_on_file_from([{"program": "MAM", "courses": ["90-710", "90-709"]}]) == [("MAM", ("90-710", "90-709"), "90-710 or 90-709")]
    for bad, words in (
        ("x", "must be a list"),
        ([{"program": "MAM", "courses": ["90-710", "90-709"]}] * (MAX_CHOICES_ON_FILE + 1), "more than"),
        ([{"courses": ["90-710", "90-709"]}], "must be a list of"),
        ([{"program": "MAM"}], "must be a list of"),
        ([{"program": 3, "courses": ["90-710", "90-709"]}], "must be a list of"),
        ([{"program": "M" * 41, "courses": ["90-710", "90-709"]}], "must be a list of"),
        ([{"program": "MAM", "courses": "90-710"}], "must be a list of"),
        ([{"program": "MAM", "courses": ["90-710", 7]}], "must be a list of"),
        ([{"program": "MAM", "courses": ["90-710", "90-709"], "label": "x" * 201}], "must be a list of"),
        ([{"program": "MAM", "courses": ["90-710", "90-709", "1", "2", "3", "4", "5"]}], "must be a list of"),
        ([{"program": "", "courses": ["90-710", "90-709"]}], "two or more courses"),
        ([{"program": "MAM", "courses": ["90-710"]}], "two or more courses"),
        ([{"program": "MAM", "courses": ["90-710", "90-710"]}], "two or more courses"),
        ([{"program": "MAM", "courses": ["90-710", " "]}], "two or more courses"),
    ):
        with pytest.raises(ValueError, match=words):
            choices_on_file_from(bad)


def test_the_choices_on_file_are_this_terms_groups_and_items_when_no_map_is_in_the_slot():
    books = _books()
    full = load_school_bundle(**books)
    assert full.report.ok, full.report.errors
    on_file = _on_file(full)
    assert len(on_file) >= 3, "the synthetic map has several A-or-B cells"
    curriculum_only = {(i["program"], tuple(i["courses"])) for i in full.choice_items if len(i["sources"]) == 1}
    assert curriculum_only, "some choices are on the map alone (no OR block on the Conflict Sheets)"

    # the defect (Codex): without the map only the Conflict Sheets' OR blocks are groups, so the term's cores on file
    # (both alternatives of every map cell) would be required in full
    books = _books()
    del books["curriculum_map"]
    dropped = load_school_bundle(**books)
    assert dropped.report.ok, dropped.report.errors
    assert _groups(dropped) < _groups(full)
    assert {(i["program"], tuple(i["courses"])) for i in dropped.choice_items}.isdisjoint(curriculum_only)

    books = _books()
    del books["curriculum_map"]
    carried = load_school_bundle(**books, choices_on_file=on_file)
    assert carried.report.ok, carried.report.errors
    assert _groups(carried) == _groups(full), "the same groups for the same programs as with the map"
    assert [i["id"] for i in carried.choice_items] == [i["id"] for i in full.choice_items], "the same ids: overrides on file still apply"
    by_id = {i["id"]: i for i in carried.choice_items}
    for item in full.choice_items:
        mine = by_id[item["id"]]
        assert mine["program"] == item["program"] and mine["courses"] == item["courses"]
        assert mine["options"] == item["options"], "titles and availability come from this term's sections"
        for src, theirs in zip(mine["sources"], item["sources"]):
            if theirs["file"] == "Curriculum map":
                assert src == {"file": CURRICULUM_ON_FILE, "sheet": "", "rows": [], "label": theirs["label"]}
            else:
                assert src == theirs, "a Conflict Sheets OR block is read from this term's file as before"
    assert all(c.on_file for c in carried.unresolved_choices)
    assert any("choice(s) on file for this term were kept" in w for w in carried.report.warnings)
    assert carried.summary()["choice_items"] == full.summary()["choice_items"]

    # a map in the slot is the whole truth: the choices on file are ignored
    again = load_school_bundle(**_books(), choices_on_file=[("MAM", ("95-703", "95-710"), "made up")])
    assert _groups(again) == _groups(full)
    assert again.choice_items == full.choice_items
    assert not any(c.on_file for c in again.unresolved_choices)
    assert not any("on file for this term were kept" in w for w in again.report.warnings)


def test_validate_requires_one_alternative_not_both_once_the_groups_are_carried():
    books = _books()
    with_map = dispatch({"op": "school_bundle", "files": {k: _file(v.getvalue(), v.name) for k, v in books.items()}})
    assert with_map["ok"], with_map["errors"]
    files = {k: _file(with_map[f"{k}_csv"].encode(), f"{k}.csv") for k in ("sections", "students", "programs")}
    checked = dispatch({"op": "validate", "files": files, "placement_groups": with_map["placement_groups"]})
    assert checked["ok"], checked["errors"]
    cores_on_file = checked["dataset"]["programs"]  # term.programs after the first upload
    choices_on_file = [
        {"program": i["program"], "courses": i["courses"], "label": i["sources"][0]["label"]}
        for i in with_map["choice_items"] if i["sources"][0]["file"] == "Curriculum map"
    ]
    # MS-DA: the Master's own code is a curriculum program (the browser maps MS, MISMBI, … to theirs before validate),
    # and its Economics choice is on the map alone (no OR block on the Conflict Sheets)
    student = next(s for s in checked["dataset"]["students"] if s["program"] == "MS-DA")
    group = next(c for c in choices_on_file if c["program"] == "MS-DA" and set(c["courses"]) == {"90-710", "90-709"})

    # the returning term: Master sheet and Conflict Sheets only, the cores on file as validate's fallback
    del books["curriculum_map"]
    sent = {k: _file(v.getvalue(), v.name) for k, v in books.items()}
    without = dispatch({"op": "school_bundle", "files": sent})
    assert without["ok"], without["errors"]
    files = {k: _file(without[f"{k}_csv"].encode(), f"{k}.csv") for k in ("sections", "students", "programs")}
    before = dispatch({"op": "validate", "files": files, "fallback_programs": cores_on_file,
                       "placement_groups": without["placement_groups"]})
    assert before["ok"], before["errors"]
    required = dataset_from_json(before["dataset"]).required_courses(student["andrew_id"])
    assert set(group["courses"]) <= set(required), "the defect: no group, so both alternatives are required"

    carried = dispatch({"op": "school_bundle", "files": sent, "choices_on_file": choices_on_file})
    assert carried["ok"], carried["errors"]
    same = lambda groups: {(tuple(sorted(g["courses"])), tuple(sorted(g["programs"]))) for g in groups}  # noqa: E731
    assert same(carried["placement_groups"]) == same(with_map["placement_groups"])
    assert [i["id"] for i in carried["choice_items"]] == [i["id"] for i in with_map["choice_items"]]
    assert all(c["on_file"] for c in carried["unresolved_choices"])
    files = {k: _file(carried[f"{k}_csv"].encode(), f"{k}.csv") for k in ("sections", "students", "programs")}
    after = dispatch({"op": "validate", "files": files, "fallback_programs": cores_on_file,
                      "placement_groups": carried["placement_groups"]})
    assert after["ok"], after["errors"]
    ds = dataset_from_json(after["dataset"])
    required = ds.required_courses(student["andrew_id"])
    # with the group carried it is ONE requirement, not both alternatives (the defect required both). 2026-11-20 (the
    # owner): an undecided group defaults to the FIRST course in the cell, so that one is required and the other is not.
    first, *rest = group["courses"]
    assert first in required and set(rest).isdisjoint(required), "the group is one requirement: the first course only"
    open_groups = {tuple(sorted(g.courses)) for g in ds.groups_for("MS-DA")}
    assert tuple(sorted(group["courses"])) in open_groups
    # the default is applied, so the group is not a 'choice needed' gap any more; nothing beyond the first is invented
    assert not any(label in group["courses"] for label, _ in ds.unresolved_placements(student["andrew_id"]))

    with pytest.raises(PayloadError, match="choices_on_file"):
        dispatch({"op": "school_bundle", "files": sent, "choices_on_file": [{"program": "MSPPM", "courses": ["90-710"]}]})
