"""PR #135 review (Bugbot): the section report's targets read the room raises the build itself used."""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from scheduler.metrics import target_occupancy  # noqa: E402
from scheduler.models import Dataset, Meeting, Program, Schedule, Section, Student  # noqa: E402
from scheduler.occupancy import Occupancy  # noqa: E402


def _ds():
    """10-100 A (max 10) and 20-200 A (max 20) share HBH 1002 (60 seats) at the same moment."""
    a = Section("10-100", "A", title="10-100", mini="F", meetings=[Meeting("MW", 540, 620)], capacity=10, enrolled=0,
                room="HBH 1002", room_capacity=60, max_enrollment=10)
    b = Section("20-200", "A", title="20-200", mini="F", meetings=[Meeting("MW", 540, 620)], capacity=20, enrolled=0,
                room="HBH 1002", room_capacity=60, max_enrollment=20)
    students = {f"s{i}": Student(f"s{i}", "P") for i in range(35)}
    return Dataset({a.key: a, b.key: b}, students, {"P": Program("P", ["10-100", "20-200"])}, {})


def test_the_targets_take_the_engines_recorded_raise_when_the_build_left_one():
    ds = _ds()
    # 35 kept rows in 20-200 A, none locked (students of programs outside the rebuild). The engine counts them, keeps
    # 35 seats for 20-200 A and raises 10-100 A to 25; read from the locked rows alone it keeps 20 and reads 40.
    sch = Schedule({(f"s{i}", "20-200"): "20-200 A" for i in range(35)})
    engine_office = {"10-100 A": 0, "20-200 A": 35}
    recorded = Occupancy(ds).raise_to_room(ds, engine_office)
    assert recorded["10-100 A"][0] == 25
    assert target_occupancy(ds, sch).ceiling["10-100 A"] == 40  # nothing recorded: the locked rows' reading
    sch.room_ceilings = recorded
    assert target_occupancy(ds, sch).ceiling["10-100 A"] == 25


def test_a_schedule_with_no_recorded_raise_recomputes_it_from_its_locked_rows():
    ds = _ds()
    sch = Schedule({(f"s{i}", "20-200"): "20-200 A" for i in range(35)})
    sch.locked = set(sch.assignments)
    assert target_occupancy(ds, sch).ceiling["10-100 A"] == 25
