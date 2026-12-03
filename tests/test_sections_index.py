"""Dataset.sections_for reads a course -> sections index built once (issue #67, 2026-11-19). Until then every call
scanned and sorted every section of the dataset, and the repair loops and the reports call it per student and per
course: 245,000 calls in one build of the 3,765-student synthetic term (scripts/synth_setb.py), about 2 of its 17
seconds. Speed only: the answer must be the scan's, whatever was done to the dataset since the index was built."""
from __future__ import annotations

import copy
import sys
from dataclasses import replace
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

import synth_setb  # noqa: E402
from tests.conftest import sec  # noqa: E402


def scan(ds, course):
    """sections_for as it was: every section of the course, by section letter."""
    return sorted((s for s in ds.sections.values() if s.course == course), key=lambda s: s.section)


def same(ds) -> bool:
    """The index gives the scan's answer for every course (and for one the dataset does not have): the same Section
    objects in the same order."""
    for course in {s.course for s in ds.sections.values()} | {"00-000"}:
        got, want = ds.sections_for(course), scan(ds, course)
        assert len(got) == len(want) and all(a is b for a, b in zip(got, want)), course
    return True


class Counted(dict):
    """A sections dict that counts how often all of it is read."""
    reads = 0

    def values(self):
        self.reads += 1
        return super().values()

    def items(self):
        self.reads += 1
        return super().items()


def test_the_index_gives_the_scans_answer_for_every_course_of_the_synthetic_term():
    ds = synth_setb.build(7)
    assert len(ds.sections) > 300 and same(ds)
    assert ds.sections_for("00-000") == []
    one = next(iter(ds.sections.values())).course
    assert [s.section for s in ds.sections_for(one)] == sorted(s.section for s in ds.sections_for(one))


def test_a_thousand_calls_read_the_sections_once(tiny_ds):
    tiny_ds.sections = Counted(tiny_ds.sections)
    for _ in range(1000):
        assert [s.key for s in tiny_ds.sections_for("95-891")] == ["95-891 A", "95-891 B"]
        assert [s.key for s in tiny_ds.sections_for("94-700")] == ["94-700 A1", "94-700 A2", "94-700 B1"]
    assert tiny_ds.sections.reads == 1, "the scan read every section on every call"


def test_each_call_answers_a_new_list(tiny_ds):
    first = tiny_ds.sections_for("95-891")
    first.clear()
    assert [s.key for s in tiny_ds.sections_for("95-891")] == ["95-891 A", "95-891 B"]


def test_the_index_follows_a_section_added_replaced_changed_or_taken_out(tiny_ds):
    ds = tiny_ds
    assert same(ds), "the index is built"
    # added: a new key of a course it has (between A and B) and of a course it does not have
    ds.sections["95-891 AB"] = sec("95-891", "AB", "F", 600, 680)
    ds.sections["80-100 A"] = sec("80-100", "A", "F", 600, 680)
    assert [s.key for s in ds.sections_for("95-891")] == ["95-891 A", "95-891 AB", "95-891 B"]
    assert [s.key for s in ds.sections_for("80-100")] == ["80-100 A"] and same(ds)
    # replaced under its own key: the new object is the one read
    new = replace(ds.sections["95-891 B"], capacity=7)
    ds.sections["95-891 B"] = new
    assert ds.sections_for("95-891")[2] is new and same(ds)
    # changed in place: the same object, read as it is now
    ds.sections["95-891 A"].capacity = 3
    assert ds.sections_for("95-891")[0].capacity == 3
    # taken out
    del ds.sections["95-891 AB"]
    assert [s.key for s in ds.sections_for("95-891")] == ["95-891 A", "95-891 B"] and same(ds)
    # one taken out and another added: the same size, another set of keys
    size = len(ds.sections)
    del ds.sections["80-100 A"]
    ds.sections["95-891 C"] = sec("95-891", "C", "F", 700, 780)
    assert len(ds.sections) == size
    assert ds.sections_for("80-100") == [] and [s.section for s in ds.sections_for("95-891")] == ["A", "B", "C"]
    assert same(ds)
    # another dict altogether, the same size
    ds.sections = {k: s for k, s in ds.sections.items() if k != "95-891 C"} | {"15-112 B": sec("15-112", "B", "F", 600, 680)}
    assert len(ds.sections) == size and [s.section for s in ds.sections_for("15-112")] == ["A", "B"] and same(ds)


def test_a_copy_of_the_dataset_has_an_index_of_its_own(tiny_ds):
    ds = tiny_ds
    assert same(ds)
    # dataclasses.replace, as the room decisions and the sheet's seats copy a dataset (room_moves._with_moves)
    sections = dict(ds.sections)
    sections["95-891 B"] = replace(sections["95-891 B"], room="R 9")
    del sections["94-700 A2"]
    other = replace(ds, sections=sections)
    assert other._by_course is None, "a copy starts without an index"
    assert [s.key for s in other.sections_for("94-700")] == ["94-700 A1", "94-700 B1"]
    assert other.sections_for("95-891")[1].room == "R 9" and ds.sections_for("95-891")[1].room == ""
    assert [s.key for s in ds.sections_for("94-700")] == ["94-700 A1", "94-700 A2", "94-700 B1"]
    assert same(ds) and same(other)
    assert other == replace(ds, sections=sections), "the index is never part of a comparison"
    # a deep copy reads its own sections, never the original's
    deep = copy.deepcopy(ds)
    assert same(deep) and deep.sections_for("95-891")[0] is deep.sections["95-891 A"]
    assert deep.sections_for("95-891")[0] is not ds.sections["95-891 A"]
