"""Round 9 room limits: the typed max kept on its own, the limit = the smaller of the max and the room's seats, and
room capacities edited in the app winning over the room sheet at convert. Synthetic data only."""
from __future__ import annotations

import base64
import io

import pandas as pd
import pytest

from scheduler.ingest import ImportReport, load_sections
from scheduler.rooms import ROOM_OVERRIDES_MAX, normalize_room, room_overrides_from, section_limit
from scheduler.school_bundle import apply_room_caps, group_warnings
from scheduler.school_synth import workbooks_as_bytes
from scheduler.webapi import PayloadError, dataset_from_json, dataset_to_json, dispatch


def _file(data: bytes, name: str) -> dict:
    return {"name": name, "data": base64.b64encode(data).decode()}


@pytest.mark.parametrize("max_enr,seats,limit", [
    (40, 38, 38), (40, 63, 40), (40, 0, 40), (0, 38, 38), (0, 0, 0), (38, 38, 38), (-1, 30, 30), (30, -1, 30),
])
def test_section_limit_is_the_smaller_known_number(max_enr, seats, limit):
    assert section_limit(max_enr, seats) == limit


def test_normalize_room_matches_spellings_of_one_room():
    assert normalize_room("HBH 1002") == normalize_room("hbh-1002") == normalize_room("HBH\xa01002") == "HBH1002"
    assert normalize_room("  ") == ""


def test_room_overrides_from_checks_every_row():
    assert room_overrides_from(None) == {}
    assert room_overrides_from([{"room": " hbh 1006 ", "seats": 30}]) == {"HBH1006": ("hbh 1006", 30)}
    for bad, words in (
        ("x", "must be a list"),
        ([{"room": "", "seats": 3}], "room name"),
        ([{"room": "R" * 81, "seats": 3}], "room name"),
        ([{"room": "HBH 1", "seats": 0}], "from 1 to 2000"),
        ([{"room": "HBH 1", "seats": 2001}], "from 1 to 2000"),
        ([{"room": "HBH 1", "seats": True}], "from 1 to 2000"),
        ([{"room": "HBH 1", "seats": 3.5}], "from 1 to 2000"),
        ([{"room": "--", "seats": 3}], "no letters or digits"),
        ([{"room": "HBH 1", "seats": 3}] * (ROOM_OVERRIDES_MAX + 1), "more than 1000"),
    ):
        with pytest.raises(ValueError, match=words):
            room_overrides_from(bad)


def _sections() -> pd.DataFrame:
    return pd.DataFrame([
        {"course": "90-819", "section": "A", "room": "HBH 1006", "capacity": 40, "typed_capacity": 0, "enrolled": 0},
        {"course": "90-819", "section": "B", "room": "hbh-1006", "capacity": 0, "typed_capacity": 0, "enrolled": 0},
        {"course": "90-819", "section": "C", "room": "HBH 7777", "capacity": 40, "typed_capacity": 0, "enrolled": 0},
    ])


ROOMS = pd.DataFrame([{"room": "HBH 1006", "capacity": 38}])


def test_room_sheet_alone_caps_at_the_smaller_number():
    out = apply_room_caps(_sections(), ROOMS, ImportReport())
    limits = dict(zip(out["section"], out["capacity"]))
    assert limits == {"A": 38, "B": 38, "C": 40}  # C's room is unknown: the max stays
    assert dict(zip(out["section"], out["max_enrollment"])) == {"A": 40, "B": None, "C": 40}


def test_an_edited_room_wins_over_the_sheet_and_is_named():
    report = ImportReport()
    drift: list[dict] = []
    out = apply_room_caps(_sections(), ROOMS, report, overrides=room_overrides_from([{"room": "HBH 1006", "seats": 30}]),
                          drift=drift)
    assert dict(zip(out["section"], out["capacity"])) == {"A": 30, "B": 30, "C": 40}
    # room_capacity stays the files' number: a build applies the edits saved then, so clearing one goes back to 38
    assert set(out.loc[out["room"] != "HBH 7777", "room_capacity"]) == {38}
    # round 10 (K2): named as drift, the sheet's number against the saved one, once for the room (two spellings)
    assert "Room HBH 1006: the room sheet says 38, your saved capacity is 30; kept 30" in report.warnings
    assert drift == [{"room": "HBH 1006", "sheet": 38, "saved": 30, "typed": False}]
    groups = {g["type"]: g for g in group_warnings([], report.warnings)}
    assert groups["room_drift"]["count"] == 1

    # larger than the max: the max is the limit again; a room not on the sheet takes its edited seats
    report = ImportReport()
    edits = room_overrides_from([{"room": "HBH 1006", "seats": 45}, {"room": "hbh 7777", "seats": 12}])
    out = apply_room_caps(_sections(), ROOMS, report, overrides=edits)
    assert dict(zip(out["section"], out["capacity"])) == {"A": 40, "B": 45, "C": 12}
    # round 10 (K2): a room the files give no seats for has nothing to drift from: its saved seats, and no line
    assert not any("HBH 7777" in w and "saved capacity" in w for w in report.warnings)
    assert not any("is not in the room capacity sheet" in w for w in report.warnings)  # its seats are known now


def test_load_sections_applies_the_same_rule_and_keeps_the_typed_max():
    csv = io.StringIO("course,section,days,start,end,Max Enrollment,Room Capacity\n"
                      "90-819,A,MW,9:30AM,10:50AM,40,38\n90-819,B,TR,9:30AM,10:50AM,,38\n"
                      "90-819,C,F,9:30AM,10:50AM,40,63\n")
    secs = load_sections(csv)
    assert [(s.capacity, s.max_enrollment, s.room_capacity) for s in secs.values()] == [
        (38, 40, 38), (38, 0, 38), (40, 40, 63)]


def test_bundle_sections_csv_reads_back_with_the_same_limits():
    """The convert's sections CSV has its limit (section_limit, the edits applied) next to the typed max_enrollment
    and the files' room_capacity: validate keeps the limit, the typed max and the files' seats."""
    from scheduler.webapi import _sections_csv

    report = ImportReport()
    out = apply_room_caps(_sections(), ROOMS, report, overrides=room_overrides_from([{"room": "HBH 1006", "seats": 30}]))
    text = _sections_csv(out.assign(days="MW", start="9:30AM", end="10:50AM"))
    assert text.splitlines()[0].split(",")[:6] == ["course", "section", "room", "section_limit", "typed_capacity", "enrolled"]
    rep = ImportReport()
    secs = load_sections(io.StringIO(text), rep)
    assert {k: (s.capacity, s.max_enrollment, s.room_capacity) for k, s in secs.items()} == {
        "90-819 A": (30, 40, 38), "90-819 B": (30, 0, 38), "90-819 C": (40, 40, 0)}
    assert rep.ok and not rep.warnings


def test_a_typed_zero_max_is_reported_once_by_the_convert_not_again_by_validate():
    """Round 9 review: the convert warns about a typed 0 max; its sections CSV (limit beside max_enrollment 0) reads
    back without validate's own "max of 0" warning. A hand-typed sheet still gets that one."""
    from scheduler.webapi import _sections_csv

    report = ImportReport()
    out = apply_room_caps(_sections(), ROOMS, report, zero_max={"90-819 B"})
    assert sum("has a Maximum Enrollment of 0" in w for w in report.warnings) == 1
    text = _sections_csv(out.assign(days="MW", start="9:30AM", end="10:50AM"))
    rep = ImportReport()
    secs = load_sections(io.StringIO(text), rep)
    assert (secs["90-819 B"].capacity, secs["90-819 B"].max_enrollment) == (38, 0)
    assert not any("max of 0" in w for w in rep.warnings), rep.warnings
    hand = ImportReport()
    load_sections(io.StringIO("course,section,days,start,end,Max Enrollment,Room Capacity\n"
                              "90-819,B,TR,9:30AM,10:50AM,0,38\n"), hand)
    assert any("have a max of 0" in w for w in hand.warnings)


def test_a_max_above_the_apps_bound_is_no_max_named_on_its_row():
    """Round 9 review: the app stores no max above 100,000 (store.ts MAX_ENROLLMENT_MAX), so a sentinel such as
    999999 is read as none, with a warning naming the row, instead of the whole upload being refused on save."""
    rep = ImportReport()
    csv = io.StringIO("course,section,days,start,end,Max Enrollment,Room Capacity\n"
                      "90-819,A,MW,9:30AM,10:50AM,999999,38\n90-819,B,TR,9:30AM,10:50AM,999999,\n"
                      "90-819,C,F,9:30AM,10:50AM,100000,\n")
    secs = load_sections(csv, rep)
    assert {k: (s.capacity, s.max_enrollment) for k, s in secs.items()} == {
        "90-819 A": (38, 0), "90-819 B": (0, 0), "90-819 C": (100000, 100000)}
    assert "sections row 2: 90-819 A max 999999 is above 100,000; treated as no max" in rep.warnings
    assert "sections row 3: 90-819 B max 999999 is above 100,000; treated as no max" in rep.warnings
    assert not any("90-819 C" in w for w in rep.warnings)
    from scheduler.models import Dataset

    js = dataset_to_json(Dataset(secs, {}, {}, {}))
    assert all(s.get("max_enrollment", 0) <= 100_000 for s in js["sections"])


def test_section_limit_header_is_never_guessed():
    from scheduler.ingest import SECTION_ALIASES, suggest_mapping

    mapping = suggest_mapping(["course", "section", "days", "time", "section_title", "section_time"], SECTION_ALIASES)
    assert mapping["limit"] == {"column": None, "match": "missing"}
    assert suggest_mapping(["section_limit"], SECTION_ALIASES)["limit"] == {"column": "section_limit", "match": "auto"}


def test_dataset_json_carries_max_enrollment_only_when_typed(sample_dir):
    csv = io.StringIO("course,section,days,start,end,Max Enrollment,Room Capacity\n"
                      "90-819,A,MW,9:30AM,10:50AM,40,38\n90-819,B,TR,9:30AM,10:50AM,,38\n")
    secs = load_sections(csv)
    from scheduler.models import Dataset

    ds = Dataset(secs, {}, {}, {})
    js = dataset_to_json(ds)
    assert js["sections"][0]["max_enrollment"] == 40 and js["sections"][0]["capacity"] == 38
    assert "max_enrollment" not in js["sections"][1]  # none typed: no field, so an older dataset keeps its id
    back = dataset_from_json(js)
    assert back.sections["90-819 A"].max_enrollment == 40 and back.sections["90-819 B"].max_enrollment == 0
    js["sections"][0]["max_enrollment"] = -3
    with pytest.raises(PayloadError):
        dataset_from_json(js)


def test_validate_marks_its_dataset_as_recording_the_max(sample_dir, tmp_path):
    """Round 9 review: a sections file with no Max Enrollment column gives no section a max_enrollment, so validate's
    dataset carries records_max and a build still works its limits out again (an edit can raise one, a cleared one
    goes); dataset_to_json on its own stays as before, so an older dataset keeps its hash."""
    kinds = ("sections", "students", "programs", "program_settings", "exemptions")
    df = pd.read_csv(sample_dir / "sections.csv")
    cap_col = next(c for c in df.columns if c.lower() in ("capacity", "max_enrollment", "cap", "enrl_cap"))
    df.rename(columns={cap_col: "room_capacity"}).to_csv(tmp_path / "sections.csv", index=False)
    body = {"op": "validate", "files": {k: _file((sample_dir / f"{k}.csv").read_bytes(), f"{k}.csv") for k in kinds}}
    body["files"]["sections"] = _file((tmp_path / "sections.csv").read_bytes(), "sections.csv")
    out = dispatch(body)
    assert out["ok"], out["errors"]
    assert out["dataset"]["records_max"] is True
    assert not any("max_enrollment" in s for s in out["dataset"]["sections"])
    assert dataset_to_json(dataset_from_json(out["dataset"])) == out["dataset"]  # kept through a round trip
    del out["dataset"]["records_max"]
    assert "records_max" not in dataset_to_json(dataset_from_json(out["dataset"]))  # an older dataset keeps its hash


def test_school_bundle_op_takes_room_overrides():
    books = workbooks_as_bytes(n_students=4)
    files = {"master_sheet": _file(books["master_sheet"], "Master sheet.xlsx"),
             "room_capacity": _file(books["room_capacity"], "Room capacity.xlsx")}
    plain = dispatch({"op": "school_bundle", "files": files})
    edited = dispatch({"op": "school_bundle", "files": files, "room_overrides": [{"room": "HBH 1002", "seats": 20}]})

    def limits(res):
        df = pd.read_csv(io.StringIO(res["sections_csv"]))
        return {f"{r.course} {r.section}": (int(r.section_limit), r.room) for r in df.itertuples()}

    before, after = limits(plain), limits(edited)
    in_1002 = [k for k, (_, room) in before.items() if normalize_room(room) == "HBH1002"]
    assert in_1002 and all(after[k][0] == min(before[k][0], 20) for k in in_1002)
    assert all(after[k] == before[k] for k in before if k not in in_1002)
    assert any("the room sheet says 63, your saved capacity is 20; kept 20" in w for w in edited["warnings"])
    # round 10 (K2): the answer names the drift for Upload's notice; the plain convert has none
    assert edited["room_drift"] == [{"room": "HBH 1002", "sheet": 63, "saved": 20, "typed": False}]
    assert plain["room_drift"] == []
    with pytest.raises(PayloadError, match="from 1 to 2000"):
        dispatch({"op": "school_bundle", "files": files, "room_overrides": [{"room": "HBH 1002", "seats": 0}]})


# ---------- round 10 (K2): the drift notice ----------
def test_a_saved_capacity_the_sheet_agrees_with_says_nothing():
    report = ImportReport()
    drift: list[dict] = []
    out = apply_room_caps(_sections(), ROOMS, report, overrides=room_overrides_from([{"room": "hbh 1006", "seats": 38}]),
                          drift=drift)
    assert dict(zip(out["section"], out["capacity"])) == {"A": 38, "B": 38, "C": 40}
    assert drift == []
    assert not any("saved capacity" in w for w in report.warnings)
    assert "room_drift" not in {g["type"] for g in group_warnings([], report.warnings)}


def test_drift_from_the_courses_tabs_typed_capacity_when_no_room_sheet_names_the_room():
    sections = pd.DataFrame([
        {"course": "90-819", "section": "A", "room": "POS 151", "capacity": 40, "typed_capacity": 60, "enrolled": 0},
        {"course": "90-819", "section": "B", "room": "pos-151", "capacity": 0, "typed_capacity": 60, "enrolled": 0},
        {"course": "90-819", "section": "C", "room": "HBH 1006", "capacity": 40, "typed_capacity": 0, "enrolled": 0},
    ])
    report = ImportReport()
    drift: list[dict] = []
    edits = room_overrides_from([{"room": "POS 151", "seats": 45}, {"room": "HBH 1006", "seats": 50}])
    out = apply_room_caps(sections, ROOMS, report, overrides=edits, drift=drift)
    assert dict(zip(out["section"], out["capacity"])) == {"A": 40, "B": 45, "C": 40}
    assert set(out.loc[out["room"].str.upper().str.startswith("POS"), "room_capacity"]) == {60}  # the files' number
    assert drift == [
        {"room": "HBH 1006", "sheet": 38, "saved": 50, "typed": False},
        {"room": "POS 151", "sheet": 60, "saved": 45, "typed": True},
    ]
    assert "Room POS 151: the courses tab says 60, your saved capacity is 45; kept 45" in report.warnings
    assert "Room HBH 1006: the room sheet says 38, your saved capacity is 50; kept 50" in report.warnings
    groups = {g["type"]: g for g in group_warnings([], report.warnings)}
    assert groups["room_drift"]["count"] == 2
    assert "2 rooms have a capacity saved in the app" in groups["room_drift"]["message"]


def test_apply_room_caps_without_a_drift_list_still_names_the_drift():
    report = ImportReport()
    apply_room_caps(_sections(), ROOMS, report, overrides=room_overrides_from([{"room": "HBH 1006", "seats": 30}]))
    assert sum("your saved capacity is 30" in w for w in report.warnings) == 1


# ---------- round 11: the room sheet on the dataset ----------
def test_school_bundle_op_answers_the_room_sheet_rows_and_dataset_json_keeps_them():
    books = workbooks_as_bytes(n_students=4)
    files = {"master_sheet": _file(books["master_sheet"], "Master sheet.xlsx"),
             "room_capacity": _file(books["room_capacity"], "Room capacity.xlsx")}
    res = dispatch({"op": "school_bundle", "files": files})
    sheet = pd.read_csv(io.StringIO(res["rooms_csv"]))
    assert res["rooms"] == [{"room": r, "seats": int(c)} for r, c in zip(sheet["room"], sheet["capacity"])]
    assert res["rooms"] and all(1 <= r["seats"] <= 100_000 and 0 < len(r["room"]) <= 80 for r in res["rooms"])
    # without a room sheet: an empty list, never a missing key
    assert dispatch({"op": "school_bundle", "files": {"master_sheet": files["master_sheet"]}})["rooms"] == []
    # the app stores the rows on the dataset (Dataset.rooms). 2026-11-09: the engine reads them (the room moves may
    # offer a room no section uses) and writes them back as they came; a dataset without them reads and writes as before
    csv = lambda key: {"name": f"{key}.csv", "data": base64.b64encode(res[f"{key}_csv"].encode()).decode()}  # noqa: E731
    out = dispatch({"op": "validate", "files": {"sections": csv("sections"), "students": csv("students"), "programs": csv("programs")}})
    assert "rooms" not in out["dataset"] and dataset_to_json(dataset_from_json(out["dataset"])) == out["dataset"]
    ds = dataset_from_json({**out["dataset"], "rooms": res["rooms"]})
    assert ds.rooms == [(r["room"], r["seats"]) for r in res["rooms"]]
    assert dataset_to_json(ds) == {**out["dataset"], "rooms": res["rooms"]}
    # a row the room moves cannot use is skipped, never a 400 for the whole term (review finding: store.ts keeps any
    # trimmed name of 1 to 80 characters, "-" included); only a list that is not one, or too long, is refused
    rows = [{"room": "-", "seats": 40}, {"room": "HBH 1002", "seats": 0}, "x", {"room": "HBH 1003", "seats": 30},
            {"room": "hbh-1003", "seats": 50}]
    assert dataset_from_json({**out["dataset"], "rooms": rows}).rooms == [("HBH 1003", 30)]
    assert dataset_from_json({**out["dataset"], "rooms": [{"room": "HBH 1003", "seats": 50}, {"room": "hbh-1003", "seats": 30}]}).rooms == [("HBH 1003", 30)]
    with pytest.raises(PayloadError, match="dataset.rooms"):
        dataset_from_json({**out["dataset"], "rooms": {"room": "HBH 1002", "seats": 40}})


def test_room_rows_keep_at_most_the_apps_bound():
    from scheduler.rooms import DATASET_ROOMS_MAX
    from scheduler.webapi import _room_rows

    sheet = pd.DataFrame([{"room": f"R {i}", "capacity": 30} for i in range(DATASET_ROOMS_MAX + 5)])
    rows = _room_rows(sheet)
    assert len(rows) == DATASET_ROOMS_MAX and rows[-1]["room"] == f"R {DATASET_ROOMS_MAX - 1}"


def _listed(warnings: list[str]) -> list[str]:
    return [w for w in warnings if " is listed with " in w]


def test_duplicate_room_rows_keep_the_smaller_seats():
    """The engine and the app agree: a room listed twice keeps the smaller seats (filesSeatsByRoom / roomSheetRooms)."""
    from scheduler.webapi import _room_rows

    rooms = pd.DataFrame([
        {"room": "HBH 1006", "capacity": 38},
        {"room": "hbh-1006", "capacity": 99},
        {"room": "HBH 7777", "capacity": 12},
    ])
    report = ImportReport()
    out = apply_room_caps(_sections(), rooms, report)
    assert dict(zip(out["section"], out["room_capacity"])) == {"A": 38, "B": 38, "C": 12}
    assert _room_rows(rooms) == [{"room": "HBH 1006", "seats": 38}, {"room": "HBH 7777", "seats": 12}]
    assert _listed(report.warnings) == ["room capacity: HBH 1006 is listed with 99, 38 seats; kept the smallest, 38"]

    bigger_first = pd.DataFrame([
        {"room": "HBH 1006", "capacity": 99},
        {"room": "hbh-1006", "capacity": 38},
        {"room": "HBH 7777", "capacity": 12},
    ])
    report2 = ImportReport()
    out2 = apply_room_caps(_sections(), bigger_first, report2)
    assert dict(zip(out2["section"], out2["room_capacity"])) == {"A": 38, "B": 38, "C": 12}
    assert _room_rows(bigger_first) == [{"room": "HBH 1006", "seats": 38}, {"room": "HBH 7777", "seats": 12}]
    assert _listed(report2.warnings) == ["room capacity: HBH 1006 is listed with 99, 38 seats; kept the smallest, 38"]

    # PR #154 review: three rows warn once with the number kept (not the first pair's), the convert and the Room
    # capacity upload say it the same way, and a room listed twice with the same seats is no warning
    three = pd.DataFrame([
        {"room": "HBH 1006", "capacity": 99},
        {"room": "hbh-1006", "capacity": 50},
        {"room": "HBH1006", "capacity": 38},
        {"room": "HBH 7777", "capacity": 12},
        {"room": "HBH 7777", "capacity": 12},
    ])
    report3 = ImportReport()
    apply_room_caps(_sections(), three, report3)
    upload: list[str] = []
    assert _room_rows(three, upload) == [{"room": "HBH 1006", "seats": 38}, {"room": "HBH 7777", "seats": 12}]
    assert _listed(report3.warnings) == upload == ["room capacity: HBH 1006 is listed with 99, 50, 38 seats; kept the smallest, 38"]
