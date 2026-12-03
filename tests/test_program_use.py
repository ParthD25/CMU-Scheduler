"""'A class the programs use' (scheduler/program_use.py) on the cases the TS twin reads too
(src/lib/program-use.test.mjs, tests/fixtures/program_use_vectors.json)."""

import json
from pathlib import Path

import pytest

from scheduler.program_use import course_of, is_program_section, program_courses

VECTORS = json.loads((Path(__file__).parent / "fixtures" / "program_use_vectors.json").read_text())["cases"]


@pytest.mark.parametrize("case", VECTORS, ids=[c["name"] for c in VECTORS])
def test_shared_vectors(case):
    use = program_courses(case["dataset"], case["rows"])
    assert (None if use is None else sorted(use)) == case["expect"]
    for key, expected in case["sections"].items():
        assert is_program_section(use, key) is expected, key


def test_vectors_cover_every_rule():
    names = " ".join(c["name"] for c in VECTORS)
    for word in ("cores", "either-or", "placement cell", "EXEMPT", "row of the term", "no programs"):
        assert word in names


def test_reads_a_models_dataset_too():
    from scheduler.models import Dataset, PlacementGroup, Program

    ds = Dataset(sections={}, students={}, programs={"MSIT": Program("MSIT", ["95-703"])}, exemptions={},
                 placements={"abc1": {"course_95-810": "95-813", "course_90-898": "EXEMPT"}},
                 placement_groups=[PlacementGroup("python", ("95-888", "90-819"), ("MSIT",))])
    assert program_courses(ds, [("abc1", "94-700", "94-700 A1", True)]) == {"95-703", "95-813", "95-888", "90-819",
                                                                          "94-700"}
    assert course_of("95-703 A") == "95-703" and course_of("") == ""
