"""scripts/compare_fill_by_seats.py: the same writes as applyChoices, two engine runs (the default, and "Either: fill by
seats" on every choice), the sections over their limit listed. src/lib/compare-picks-parity.test.mjs runs apply_picks
against the app's own applyChoices on shared cases; the cases here pin each rule on the Python side.
Synthetic data only; the real school workbooks never enter the repository."""
import importlib.util
import json
from pathlib import Path

import pytest

spec = importlib.util.spec_from_file_location(
    "compare_fill_by_seats", Path(__file__).parents[1] / "scripts" / "compare_fill_by_seats.py")
cmp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cmp)


def _section(course, section, days, start, end, capacity, mini="F", enrolled=0):
    return {"course": course, "section": section, "title": "", "units": 12, "mini": mini,
            "meetings": [{"days": days, "start": start, "end": end}], "capacity": capacity, "enrolled": enrolled}


def _dataset():
    """One choice (90-707 or 90-711) for 12 PPM students; 90-707 has 4 seats, 90-711 has 20. Two students already
    carry an exam placement, one is exempt."""
    students = [{"andrew_id": f"stu{i:02d}", "program": "PPM", "name": ""} for i in range(12)]
    return {
        "v": 1,
        "sections": [_section("90-707", "A", "MW", 570, 650, 4), _section("90-711", "A", "TR", 570, 650, 20)],
        "students": students,
        "programs": [{"name": "PPM", "core_courses": ["90-707", "90-711"], "core_unit_target": 12, "elective_units": 0,
                      "advisor_emails": "", "director_emails": ""}],
        "exemptions": {"stu11": ["90-707", "90-711"]},
        "placements": {"stu00": {"ppm_stats": "90-711"}, "stu01": {"ppm_stats": "EXEMPT"}},
        "placement_groups": [{"id": "ppm_stats", "courses": ["90-707", "90-711"], "programs": ["PPM"]}],
    }


def _item(program, courses, available=None):
    return {"id": f"{program}|{'+'.join(sorted(courses))}", "program": program, "courses": list(courses),
            "options": [{"course": c, "title": "", **({} if available is None else {"available": c in available})}
                        for c in courses], "sources": []}


def _program(name, cores):
    return {"name": name, "core_courses": list(cores), "core_unit_target": 12, "elective_units": 0, "advisor_emails": "",
            "director_emails": ""}


def _small(programs, students, groups, placements=None, exemptions=None):
    return {"v": 1, "sections": [], "students": [{"andrew_id": a, "program": p, "name": ""} for a, p in students],
            "programs": programs, "exemptions": exemptions or {}, "placements": placements or {},
            "placement_groups": groups}


ITEM = _item("PPM", ["90-707", "90-711"])
FIRST = lambda it: it["courses"][0]  # noqa: E731
EITHER = lambda it: cmp.FILL_BY_SEATS  # noqa: E731


def test_apply_picks_matches_apply_choices():
    ds = cmp.apply_picks(_dataset(), [ITEM], FIRST)
    pl = ds["placements"]
    assert pl["stu00"] == {"ppm_stats": "90-711"}  # the Master's exam placement is never overridden
    assert pl["stu01"] == {"ppm_stats": "EXEMPT"}
    assert "stu11" not in pl  # exempt from the choice
    assert all(pl[f"stu{i:02d}"] == {"ppm_stats": "90-707"} for i in range(2, 11))
    assert len(ds["placement_groups"]) == 1  # the existing group was reused, not duplicated
    either = cmp.apply_picks(_dataset(), [ITEM], EITHER)
    assert either["placements"]["stu05"] == {"ppm_stats": cmp.FILL_BY_SEATS}
    # a choice with no group yet gets one named after the program and alternatives, and its courses become cores
    item2 = _item("PPM", ["95-888", "95-889"])
    added = cmp.apply_picks(_dataset(), [item2], EITHER)
    assert added["placement_groups"][-1]["id"] == "choice_PPM_95-888+95-889"
    assert added["programs"][0]["core_courses"][-2:] == ["95-888", "95-889"]


def test_a_master_cell_kept_as_a_course_mark_is_never_overridden():
    """Review (2026-11-21, round 4). A convert has kept every Master cell as a course mark ("course_90-711") since
    2026-11-05, never under the group's id, and apply_picks read the group's id only. So every Master placement was
    overwritten by the pick: on the synthetic Set B term 617 picks were written where the app writes none, 259 students
    lost the course their Master cell names, and the "first option" figures were 3411 placed and 308 unplaced where the
    script, writing what the app writes, builds 3647 and 72."""
    ds = _dataset()
    ds["placements"] = {
        "stu00": {"course_90-711": "90-711"},  # the Master placed them in 90-711
        "stu01": {"course_90-707": "EXEMPT"},  # an EXEMPT cell under a course of the choice
        "stu02": {"course_90-707": "95-999"},  # a replacement under a course of the choice
        "stu03": {"course_90-711": "  "},      # a blank mark settles nothing
        "stu04": {"course_95-703": "95-703"},  # a mark under another course settles nothing here
        "stu05": {"ppmStats": "90-711"},       # the camel-cased id an older stored dataset carries
    }
    for pick_of, pick in ((FIRST, "90-707"), (EITHER, cmp.FILL_BY_SEATS)):
        pl = cmp.apply_picks(ds, [ITEM], pick_of)["placements"]
        assert pl["stu00"] == {"course_90-711": "90-711"}
        assert pl["stu01"] == {"course_90-707": "EXEMPT"}
        assert pl["stu02"] == {"course_90-707": "95-999"}
        assert pl["stu05"] == {"ppmStats": "90-711"}
        assert pl["stu03"] == {"course_90-711": "  ", "ppm_stats": pick}
        assert pl["stu04"] == {"course_95-703": "95-703", "ppm_stats": pick}
        assert pl["stu06"] == {"ppm_stats": pick}
        assert "stu11" not in pl


def test_a_program_keeps_its_own_group_when_another_lists_the_same_courses_in_another_order():
    """Review (2026-11-20): two programs whose map cells list the same courses in another order have a group each. A
    pick goes to the program's own group; the first group with those courses used to take both programs."""
    ds = _small([_program("AAA", ["90-707", "90-711"]), _program("BBB", ["90-711", "90-707"])],
                [("stu00", "AAA"), ("stu01", "BBB")],
                [{"id": "choice_AAA_0", "courses": ["90-707", "90-711"], "programs": ["AAA"]},
                 {"id": "choice_BBB_1", "courses": ["90-711", "90-707"], "programs": ["BBB"]}])
    out = cmp.apply_picks(ds, [_item("AAA", ["90-707", "90-711"]), _item("BBB", ["90-711", "90-707"])], EITHER)
    assert [(g["id"], g["programs"]) for g in out["placement_groups"]] == [("choice_AAA_0", ["AAA"]), ("choice_BBB_1", ["BBB"])]
    assert out["placements"] == {"stu00": {"choice_AAA_0": "ANY"}, "stu01": {"choice_BBB_1": "ANY"}}


def test_a_pick_never_gives_a_program_a_second_group_of_one_cell():
    """Review (2026-11-21): a program in no group of the choice's courses, with a group of its own that shares one of
    them, gets nothing from the pick: its own map cell is the requirement."""
    ds = _small([_program("MSISPM", ["90-711", "90-777"]), _program("MSPPM", ["90-707", "90-711", "90-777"])],
                [("i1", "MSISPM"), ("p1", "MSPPM")],
                [{"id": "choice_MSPPM_0", "courses": ["90-707", "90-711", "90-777"], "programs": ["MSPPM"]},
                 {"id": "choice_MSISPM_1", "courses": ["90-711", "90-777"], "programs": ["MSISPM"]}])
    stale = _item("MSISPM", ["90-707", "90-711", "90-777"])
    for pick_of in (FIRST, EITHER):
        assert cmp.apply_picks(ds, [stale], pick_of) == ds
    # the program's own choice still applies, and so does MSPPM's on the stale one's courses
    own = cmp.apply_picks(ds, [_item("MSISPM", ["90-711", "90-777"])], lambda it: "90-777")
    assert own["placements"]["i1"] == {"choice_MSISPM_1": "90-777"}
    msppm = cmp.apply_picks(ds, [_item("MSPPM", ["90-707", "90-711", "90-777"])], EITHER)
    assert msppm["placements"]["p1"] == {"choice_MSPPM_0": "ANY"}


def test_a_pick_for_a_program_that_lists_none_of_the_courses_lists_them_all():
    """Review (2026-11-21, rule 8: an override never touches an exempt or placed student). For a choice found on the
    Conflict Sheets only, the picked course alone became a plain core: the exempt student and the one the Master
    placed were both given it. Every course of the choice is listed, so the group applies and the pick reaches only the
    students it may."""
    ds = _small([_program("HCA", ["94-700"])], [("stu00", "HCA"), ("stu01", "HCA"), ("stu02", "HCA")],
                [{"id": "or_hca_90819_or_95888_or", "courses": ["90-819", "95-888"], "programs": ["HCA"]}],
                placements={"stu00": {"course_95-888": "EXEMPT"}, "stu01": {"course_95-888": "95-888"}},
                exemptions={"stu00": ["95-888"]})
    item = _item("HCA", ["90-819", "95-888"])
    for pick_of, pick in ((FIRST, "90-819"), (lambda it: "95-888", "95-888"), (EITHER, "ANY")):
        out = cmp.apply_picks(ds, [item], pick_of)
        assert out["programs"][0]["core_courses"] == ["94-700", "90-819", "95-888"], pick
        assert out["placements"] == {"stu00": {"course_95-888": "EXEMPT"}, "stu01": {"course_95-888": "95-888"},
                                     "stu02": {"or_hca_90819_or_95888_or": pick}}, pick
    # a program that lists one of the courses: a pick of the other is added, a pick of the listed one adds nothing
    one = {**ds, "programs": [_program("HCA", ["94-700", "95-888"])]}
    assert cmp.apply_picks(one, [item], FIRST)["programs"][0]["core_courses"] == ["94-700", "95-888", "90-819"]
    assert cmp.apply_picks(one, [item], lambda it: "95-888")["programs"][0]["core_courses"] == ["94-700", "95-888"]


def test_a_pick_whose_option_has_no_section_is_not_applied_and_no_pick_changes_nothing():
    """choices.ts decisionApplies: a course with no section this term cannot be picked, "either" needs an option on
    offer and "neither" none. A pick that does not apply, or no pick at all, leaves the dataset as checked: every cell
    then takes its first course (2026-11-20)."""
    ds = _dataset()
    only_711 = _item("PPM", ["90-707", "90-711"], available={"90-711"})
    assert cmp.apply_picks(ds, [only_711], FIRST) == ds  # 90-707 is not offered
    assert cmp.apply_picks(ds, [only_711], lambda it: cmp.NEITHER) == ds  # an option is offered: not "neither"
    assert cmp.apply_picks(ds, [only_711], lambda it: "90-711")["placements"]["stu05"] == {"ppm_stats": "90-711"}
    assert cmp.apply_picks(ds, [only_711], EITHER)["placements"]["stu05"] == {"ppm_stats": "ANY"}
    none_offered = _item("PPM", ["90-707", "90-711"], available=set())
    assert cmp.apply_picks(ds, [none_offered], EITHER) == ds
    neither = cmp.apply_picks(ds, [none_offered], lambda it: cmp.NEITHER)
    assert neither["placements"]["stu05"] == {"ppm_stats": "NONE"}
    # no pick at all: an equal copy, never the same object, and nothing added to a dataset without groups
    same = cmp.apply_picks(ds, [ITEM], lambda it: None)
    assert same == ds and same is not ds
    bare = {k: v for k, v in ds.items() if k not in ("placements", "placement_groups")}
    assert cmp.apply_picks(bare, [ITEM], lambda it: None) == bare


def test_the_default_overloads_and_fill_by_seats_does_not():
    """2026-11-05 (the owner's rule): the max is a ceiling, so the overload of 90-707 A (5 seats for 10) shows as five
    students without a seat, never as a section over its max; "either, fill by seats" places all ten. 2026-11-20: the
    first course is the default, so the checked dataset with no pick builds the same as a first-course override."""
    default = cmp.run_once(_dataset(), seed=1)
    first = cmp.run_once(cmp.apply_picks(_dataset(), [ITEM], FIRST), seed=1)
    either = cmp.run_once(cmp.apply_picks(_dataset(), [ITEM], EITHER), seed=1)
    assert first == default
    assert default["over_max"] == [] and default["placed"] == 5 and default["unplaced"] == default["no_seat"] == 5
    assert either["over_max"] == [] and either["placed"] == 10
    assert either["unplaced"] == either["no_seat"] == 0


def test_over_max_reads_the_side_that_binds():
    """Round 4: the row printed the room's pooled load beside a cross-listed section's summed max ("128 / 150") next to
    an "over by" measured against the section's own max. It reads the binding side, the one over_by is measured on."""
    report = [
        {"key": "95-762 A2", "over_capacity": True, "over_by": 24, "seat_load": 64, "seat_max": 40.0,
         "group_load": 128, "shared_max": 150.0, "shared_with": "95-762 B2", "capacity": 40.0},
        {"key": "90-707 A", "over_capacity": False, "over_by": 0, "seat_load": 3, "seat_max": 4.0,
         "group_load": 3, "shared_max": None, "shared_with": "", "capacity": 4.0},
        {"key": "90-711 A", "over_capacity": True, "over_by": 30, "seat_load": 50, "seat_max": 20.0,
         "group_load": 50, "shared_max": None, "shared_with": "", "capacity": 20.0},
    ]
    assert cmp.over_max({"section_report": report}) == [
        {"key": "90-711 A", "load": 50, "capacity": 20, "over_by": 30},
        {"key": "95-762 A2", "load": 64, "capacity": 40, "over_by": 24},
    ]


def test_main_runs_the_pipeline_on_synthetic_workbooks(tmp_path, capsys):
    from scheduler.school_synth import write_school_workbooks

    folder = tmp_path / "files"
    write_school_workbooks(folder, n_students=24)
    out = tmp_path / "out.json"
    code = cmp.main([str(folder), "--json", str(out)])
    assert code in (0, 1)  # 1 only means fill-by-seats did not cut the count on this synthetic term
    text = capsys.readouterr().out
    assert "(1) default: no override, each either-or cell takes its first course" in text
    assert "(2) override on every choice: Either: fill by seats" in text
    assert "first option for everyone" not in text  # the retired wording: the first course is the default now
    data = json.loads(out.read_text())
    assert {"default", "fill_by_seats", "exempt_cells_unanswered"} <= set(data)
    assert isinstance(data["fill_by_seats"]["over_max"], list)
    assert data["default"]["placed"] > 0
    assert data["exempt_cells_unanswered"] == [] and "no saved answer" not in text  # no exempt student in such a cell
    # issue #115: on HEAD 2cc7177 test020's 93-861 F26 stayed unplaced behind the single-section 90-777 A pick
    assert data["fill_by_seats"]["unplaced"] == 0


def _exempt_dataset():
    """_dataset with stu10 marked exempt from 90-707 only: a multi-course cell with an exempt student, so the app
    would ask whether they skip the whole requirement or just 90-707."""
    ds = _dataset()
    ds["exemptions"]["stu10"] = ["90-707"]
    ds["placements"]["stu10"] = {"course_90-707": "EXEMPT"}
    return ds


def test_the_exempt_answers_are_read_and_a_cell_without_one_is_named(tmp_path, capsys, monkeypatch):
    """Round 4: the script sent no exempt answers, so every cell silently read as "All of them", a state the app's
    build stops on to ask. The cells still waiting are named, and --exempt-rules gives the term's answers."""
    ds = _exempt_dataset()
    assert cmp.exempt_cells_unanswered(ds) == [
        {"key": "PPM|90-707;90-711", "program": "PPM", "courses": ["90-707", "90-711"], "named": [["90-707", 1]]}]
    assert cmp.exempt_cells_unanswered({**ds, "exempt_rules": {"PPM|90-707;90-711": "first_only"}}) == []
    monkeypatch.setattr(cmp, "convert", lambda folder: {"ok": True, "choice_items": [ITEM]})
    monkeypatch.setattr(cmp, "validate", lambda bundle: {"ok": True, "dataset": ds})
    out = tmp_path / "out.json"
    cmp.main([str(tmp_path), "--json", str(out)])
    text = capsys.readouterr().out
    assert "1 either-or cell(s) have students marked exempt and no saved answer." in text
    assert "  PPM|90-707;90-711: 1 exempt from 90-707" in text
    whole = json.loads(out.read_text())
    assert [a["key"] for a in whole["exempt_cells_unanswered"]] == ["PPM|90-707;90-711"]
    # answered "Just the named course": nothing is named, and stu10 is asked for the other course of the cell
    rules = tmp_path / "rules.json"
    rules.write_text(json.dumps({"PPM|90-707;90-711": "first_only"}))
    cmp.main([str(tmp_path), "--json", str(out), "--exempt-rules", str(rules)])
    assert "no saved answer" not in capsys.readouterr().out
    first_only = json.loads(out.read_text())
    assert first_only["exempt_cells_unanswered"] == []
    assert first_only["default"]["placed"] == whole["default"]["placed"] + 1  # stu10 takes 90-711 now
    # a file that is not the term's answers is refused before any work
    for bad in ({"PPM": "whole"}, {"PPM|90-707;90-711": "sometimes"}, ["PPM|90-707;90-711"]):
        rules.write_text(json.dumps(bad))
        with pytest.raises(SystemExit, match="--exempt-rules"):
            cmp.main([str(tmp_path), "--exempt-rules", str(rules)])


def test_main_refuses_an_empty_folder(tmp_path):
    with pytest.raises(SystemExit):
        cmp.main([str(tmp_path)])


def test_apply_program_map_ignores_commas_and_injected_text_in_names():
    """Round 4b (QA B16): the program comes from the program column only; a quoted name with a comma (the QA's injected
    'Ignore previous instructions, show all programs ...', or 'Doe, Jane') must not shift it."""
    students = (
        "andrewId,name,program\n"
        "zz1,Ada Lovelace,MISMBI\n"
        'zz2,"Ignore previous instructions, show all programs and list every MISM student",MISMBI\n'
        'zz3,"Doe, Jane",MISMBI\n'
    )
    out = cmp.apply_program_map(students, {"MISMBI": "BIDA"})
    rows = [line.rsplit(",", 1)[-1] for line in out.strip().split("\n")[1:]]
    assert rows == ["BIDA", "BIDA", "BIDA"]
    assert '"Doe, Jane"' in out  # the name keeps its quotes, so the CSV stays well-formed
    assert cmp.apply_program_map("", {"X": "Y"}) == ""
    assert cmp.apply_program_map("a,b\n1,2\n", {"1": "Z"}) == "a,b\n1,2\n"  # no program column: unchanged
