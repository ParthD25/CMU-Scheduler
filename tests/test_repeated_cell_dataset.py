"""Round 5 (review, 2026-11-22): a dataset saved before the convert read a program's repeated either-or cell once holds a
group for each listing, in opposite orders (tests/fixtures/repeated_cell_dataset.json: MSISPM lists (90-819; 95-888)
and again (95-888; 90-819); MSPPM has its own (95-888; 90-819)). Each undecided group added its first course
(required_courses), so the build placed a student in both courses of one cell, and Mark final let the version through
once a person confirmed the second course. The program now reads such a cell once, as listed first
(models.Dataset.groups_for), and the build says so in a warning that names what the listing left out carries and the
first does not (models.repeated_groups_notes). src/lib/repeated-cell.test.mjs pins the same facts for the TS twin.
Synthetic ids only."""
import copy
import json
from pathlib import Path

from scheduler import validator
from scheduler.models import repeated_groups_notes
from scheduler.webapi import dataset_from_json, dispatch, schedule_from_json

STORED = json.loads((Path(__file__).parent / "fixtures" / "repeated_cell_dataset.json").read_text())["dataset"]
HEAD = ("MSISPM: the either-or requirement (90-819; 95-888) is listed again as (95-888; 90-819). It is one requirement, "
        "so the build reads it once, as listed first: 90-819 is the first course, the one a student takes by default.")
TAIL = " Convert the term's files again to list it once."


def _build(wire: dict) -> dict:
    return dispatch({"op": "schedule", "dataset": wire, "settings": {"place_tba": True}, "locks": "keep",
                     "assignments": [], "unplaced": []})


def test_a_saved_dataset_reads_a_repeated_cell_once_per_program_and_the_build_gives_one_course():
    ds = dataset_from_json(STORED)
    assert [g.id for g in ds.groups_for("MSISPM")] == ["choice_MSISPM_3"]
    assert [g.id for g in ds.groups_for("MSPPM")] == ["choice_MSPPM_9"], "another program's own listing: never merged"
    assert [(p, a.id, b.id) for p, a, b in ds.repeated_groups()] == [("MSISPM", "choice_MSISPM_3", "choice_MSISPM_7")]
    assert [(g.id, g.courses, g.programs) for g in ds.placement_groups] == [
        ("choice_MSISPM_3", ("90-819", "95-888"), ("MSISPM",)), ("choice_MSISPM_7", ("95-888", "90-819"), ("MSISPM",)),
        ("choice_MSPPM_9", ("95-888", "90-819"), ("MSPPM",))], "the groups stay as saved"
    # one requirement each: the first listing for MSISPM, MSPPM's own for MSPPM (its first course is 95-888)
    assert ds.required_courses("s1") == ["94-700", "90-819"] and ds.required_courses("s3") == ["94-700", "95-888"]
    assert [[g.id for g in cells] for _definite, cells in (ds.requirements("s1"), ds.requirements("s3"))] == [
        ["choice_MSISPM_3"], ["choice_MSPPM_9"]]
    out = _build(STORED)
    held = {}
    for aid, course, _key, _locked in out["assignments"]:
        held.setdefault(aid, []).append(course)
    # before: s1 and s2 each held 90-819 and 95-888 (two courses of one requirement)
    assert held == {"s1": ["90-819", "94-700"], "s2": ["90-819", "94-700"], "s3": ["94-700", "95-888"],
                    "s4": ["94-700", "95-888"]}
    assert out["unplaced"] == []
    sch, _ = schedule_from_json(out["assignments"], out["unplaced"], ds)
    assert validator.second_alternative_pairs(ds, sch) == []
    # s2's pick is saved for the second listing only, and the two listings' saved exempt answers differ (s4 is exempt
    # from 90-819 and takes 95-888 by the first listing's "Just the named course"): the warning names both
    assert [w for w in out["warnings"] if "listed again" in w] == [
        HEAD + " 1 student of MSISPM has a pick saved for the second listing that the first does not have (e.g. s2: "
               '95-888); it is not read. The saved answer for students exempt in it is "All of them" for the second '
               'listing and "Just the named course" for the first; the second is not read.' + TAIL]


def test_the_warning_says_only_what_differs_and_a_cell_listed_by_two_programs_is_two():
    def notes(edit) -> list[str]:
        wire = copy.deepcopy(STORED)
        edit(wire)
        return repeated_groups_notes(dataset_from_json(wire))

    def same(wire):  # the same pick for both listings, and the same answer
        wire["placements"]["s2"] = {"choice_MSISPM_3": "95-888", "choice_MSISPM_7": "95-888"}
        wire["exempt_rules"]["MSISPM|95-888;90-819"] = "first_only"

    assert notes(same) == [HEAD + TAIL]

    def first_only(wire):  # a pick for the first listing only is read; an answer for the second only: asked again
        wire["placements"]["s2"] = {"choice_MSISPM_3": "95-888"}
        del wire["exempt_rules"]["MSISPM|90-819;95-888"]

    assert notes(first_only) == [HEAD + ' The saved answer for students exempt in it is "All of them" for the second '
                                        "listing and none for the first, so the build asks for one; the second is not "
                                        "read." + TAIL]
    ds = dataset_from_json(STORED)
    del ds.exempt_rules["MSISPM|90-819;95-888"]
    assert [q[0] for q in ds.exempt_rule_questions(["MSISPM"])] == ["MSISPM|90-819;95-888"], "asked for the first only"

    def nobody_exempt(wire):  # the answers differ, but nobody of the program is exempt in the cell: nothing to say
        wire["exemptions"], wire["placements"]["s4"] = {}, {}

    assert notes(nobody_exempt)[0] == HEAD + " 1 student of MSISPM has a pick saved for the second listing that the " \
                                             "first does not have (e.g. s2: 95-888); it is not read." + TAIL

    def two_programs(wire):  # one cell for each program, in opposite orders: two requirements, no warning
        wire["placement_groups"] = [wire["placement_groups"][0], wire["placement_groups"][2]]

    assert notes(two_programs) == []

    def for_every_program(wire):  # a listing for every program first: each program reads that one
        wire["placement_groups"].insert(0, {"id": "any", "courses": ["95-888", "90-819"], "programs": []})

    wire = copy.deepcopy(STORED)
    for_every_program(wire)
    ds = dataset_from_json(wire)
    assert [g.id for g in ds.groups_for("MSISPM")] == ["any"] and [g.id for g in ds.groups_for("MSPPM")] == ["any"]
    assert [(p, a.id, b.id) for p, a, b in ds.repeated_groups()] == [
        ("MSISPM", "any", "choice_MSISPM_3"), ("MSISPM", "any", "choice_MSISPM_7"), ("MSPPM", "any", "choice_MSPPM_9")]


def test_a_dataset_the_convert_writes_now_has_no_repeated_cell(tmp_path):
    """The synthetic school workbooks: the convert reads a program's repeated cell once itself
    (school_bundle._groups_from_choices), so the build leaves nothing out and says nothing."""
    from scheduler.models import Dataset, Program
    from scheduler.school_bundle import load_school_bundle
    from scheduler.school_synth import write_school_workbooks

    files = write_school_workbooks(tmp_path, n_students=12)
    bundle = load_school_bundle(**{k: files[k] for k in ("conflict_sheets", "curriculum_map", "room_capacity",
                                                         "master_sheet")})
    cores: dict[str, list[str]] = {}
    for row in bundle.programs.to_dict("records"):
        cores.setdefault(row["program"], []).append(row["course"])
    ds = Dataset(sections={}, students={}, programs={p: Program(p, c) for p, c in cores.items()}, exemptions={},
                 placement_groups=list(bundle.placement_groups))
    assert len(ds.placement_groups) == 6 and ds.repeated_groups() == [] and repeated_groups_notes(ds) == []
