import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from scheduler import synth  # noqa: E402
from scheduler.ingest import load_folder  # noqa: E402
from scheduler.models import Dataset, Meeting, Program, Section, Student  # noqa: E402


@pytest.fixture(scope="session")
def sample_dir(tmp_path_factory):
    """BIDA + MISM pilot without the clash pocket, so a clean run places everyone."""
    return synth.write(tmp_path_factory.mktemp("sample"), counts={"BIDA": 120, "MISM": 200}, pocket=False)


@pytest.fixture
def sample_ds(sample_dir):
    ds, report = load_folder(sample_dir)
    assert report.ok, report.errors
    return ds


def sec(course, section, days, start, end, mini="F", units=None, capacity=0, enrolled=0):
    return Section(course, section, f"Course {course}", units or (12 if mini == "F" else 6), mini,
                   [Meeting(days, start, end)], capacity, enrolled)


@pytest.fixture
def tiny_ds():
    """Hand-built case: one fixed-time course forces the others around it."""
    sections = [
        sec("15-112", "A", "MW", 9 * 60 + 30, 10 * 60 + 50),  # single section, fixed
        sec("95-891", "A", "MW", 9 * 60 + 30, 10 * 60 + 50),  # clashes with 15-112
        sec("95-891", "B", "TR", 14 * 60, 15 * 60 + 20),
        sec("94-700", "A1", "TR", 14 * 60, 15 * 60 + 20, mini="1"),  # clashes with 95-891 B
        sec("94-700", "B1", "F", 9 * 60, 11 * 60 + 50, mini="1"),
        sec("94-700", "A2", "MW", 13 * 60, 14 * 60 + 20, mini="2"),
    ]
    students = {f"stu{i:02d}": Student(f"stu{i:02d}", "AIM") for i in range(12)}
    return Dataset(
        sections={s.key: s for s in sections},
        students=students,
        programs={"AIM": Program("AIM", ["15-112", "95-891", "94-700"], 30, 6)},
        exemptions={},
    )
