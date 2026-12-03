"""scripts/review-scheduling.py, the push review's seeded checks (the owner's review of PR 171, 2026-11-23). A check that
never fails proves nothing, so each rule is broken here on purpose and the checker has to say so, one test per rule:
two classes at once Monday to Thursday, a waived requirement asked for, a course the student is exempt from, the
required course, a Z section or a class with no set time, a request listed twice, a request both placed and listed, a
section of another course, the exported rosters (their students, the Index counts, the sheets), every room's seats
(a student moved into a B room that is already full: the review's own negative control, 7 students for 6 seats, passed)
and a requirement listed a second time in the same order or in the other order; the room and clash rules again on
hand-built rooms and weeks, what the fixed cases reach, and the run itself (every case is run, a failed or crashed
case fails it). A correct engine never trips these lines, so without these tests a check could go and the push review
would stay green. The schedule is the engine's own for a fixed case, changed in one place, and only the lines the
change adds count. Whether this branch's engine keeps the rules is the push review's job, not these tests'. Synthetic
data only."""
import importlib.util
import io
import sys
from collections import Counter, defaultdict
from itertools import combinations
from pathlib import Path

import pytest
from openpyxl import load_workbook

from scheduler.models import DAY_NAMES, Dataset, Meeting, PlacementGroup, Program, Schedule, Section, Student, Unplaced

spec = importlib.util.spec_from_file_location(
    "review_scheduling", Path(__file__).parents[1] / "scripts" / "review-scheduling.py")
review = importlib.util.module_from_spec(spec)
spec.loader.exec_module(review)

FIXED = range(1, 33)  # the push review's fixed cases: --seed 1 --cases 32


def _clash(section, other) -> bool:
    return any(set(a.days) & set(b.days) & set("MTWR") and a.start < b.end and b.start < a.end
               for a in section.meetings for b in other.meetings)


def _room_load(dataset, schedule, section) -> int:
    """Students in the section's room while it meets: every section there at an overlapping time, itself included."""
    load = Counter(schedule.assignments.values())
    meeting = section.meetings[0]
    return sum(other.enrolled + load[other.key] for other in dataset.sections.values()
               if other.room == section.room and any(set(m.days) & set(meeting.days) and m.start < meeting.end
                                                     and meeting.start < m.end for m in other.meetings))


def _move_into_full_b_room(dataset, schedule):
    """The review's negative control: one student moved, inside their own course, into a B section whose room is
    already at (or past) its seats, with no new time clash and from another room. Returns (andrew id, from, to,
    students in the room after the move, its seats), or None when the case has no such move."""
    sections = dataset.sections
    for key, target in sections.items():
        if target.section != "B" or not target.room_capacity or _room_load(dataset, schedule, target) < target.room_capacity:
            continue
        for (aid, course), held in sorted(schedule.assignments.items()):
            if course != target.course or held == key or sections[held].room == target.room:
                continue
            others = [sections[k] for (a, c), k in schedule.assignments.items() if a == aid and c != course]
            if any(_clash(target, other) for other in others):
                continue
            schedule.assignments[(aid, course)] = key
            return aid, held, key, _room_load(dataset, schedule, target), target.room_capacity
    return None


def test_a_student_moved_into_a_full_b_room_fails_the_check_and_the_workbook_check(monkeypatch):
    """Before this, capacity was counted for the shared A room only: one in-course move into a full B room (7 students
    for 6 seats) passed the checker and its workbook check."""
    real_run = review.run
    moves = []

    def overfill(dataset, settings=None):
        schedule = real_run(dataset, settings=settings)
        untouched = schedule.copy()
        move = _move_into_full_b_room(dataset, schedule)
        if move:
            moves.append((move, untouched, schedule, dataset.sections[move[2]].room))
        return schedule

    monkeypatch.setattr(review, "run", overfill)
    checked = 0
    for seed in range(1, 200):
        if checked == 5:
            break
        before = len(moves)
        try:
            review.check_case(seed)
            failed = ""
        except AssertionError as error:
            failed = str(error)
        if len(moves) == before:
            continue
        (aid, held, key, students, seats), untouched, moved, room = moves[-1]
        said = f"room {room}: {students} students for {seats} seats"
        assert any(line.startswith(said) for line in failed.splitlines()), (
            f"seed {seed}: {aid} moved from {held} to {key} puts {students} students in {room} ({seats} seats), and "
            "the check passed")
        assert any(line.startswith(f"workbook: {said}") for line in failed.splitlines()), (
            f"seed {seed}: the workbook check passed {students} students in {room} ({seats} seats)")
        # the move breaks that one room's limit and nothing else, in the schedule and in the exported rosters
        case = review.make_case(seed)
        added = Counter(review.problems(case, moved)) - Counter(review.problems(case, untouched))
        assert added and all(line.startswith((f"room {room}: ", f"workbook: room {room}: ")) for line in added), added
        checked += 1
    assert checked == 5, f"only {checked} cases had a full B room to move a student into"


def _check(seed) -> str:
    """check_case's problem lines for one seed ("" when it passes)."""
    try:
        review.check_case(seed)
    except AssertionError as error:
        return str(error)
    return ""


def test_every_room_of_the_fixed_cases_is_held_to_its_seats(monkeypatch):
    """Each room the build put two or more students in, given one seat fewer than it then holds (after the build, so the
    engine never saw it): the check names that room, in the schedule and in the exported rosters. Every kind of room
    is reached: the shared A room, a B section's own room, and the room several B sections share."""
    real_run = review.run
    plan = {}

    def tighten(dataset, settings=None):
        schedule = real_run(dataset, settings=settings)
        load = Counter(schedule.assignments.values())
        if plan.get("room") is None:  # the first run of a seed reads its rooms
            plan["rooms"] = {}
            for section in dataset.sections.values():
                if section.room:
                    here = [s for s in dataset.sections.values() if s.room == section.room
                            and (s.meetings[0].days, s.meetings[0].start) == (section.meetings[0].days, section.meetings[0].start)]
                    busiest, outside = plan["rooms"].get(section.room, (0, 0))
                    now = sum(s.enrolled + load[s.key] for s in here)
                    if now > busiest:
                        plan["rooms"][section.room] = (now, sum(s.enrolled for s in here))
        else:
            for section in dataset.sections.values():
                if section.room == plan["room"]:
                    section.room_capacity = plan["seats"]
        return schedule

    monkeypatch.setattr(review, "run", tighten)
    reached = Counter()
    for seed in FIXED:
        plan.clear()
        untouched = _check(seed).splitlines()
        for room, (busiest, outside) in sorted(plan["rooms"].items()):
            if busiest < 2 or busiest <= outside:
                continue
            plan.update(room=room, seats=busiest - 1)
            added = [line for line in _check(seed).splitlines() if line not in untouched]
            assert any(line.startswith(f"room {room}: {busiest} students for {busiest - 1} seats") for line in added), (
                f"seed {seed}: {busiest} students in {room} with {busiest - 1} seats, and the check passed: {added}")
            assert any(line.startswith(f"workbook: room {room}: ") for line in added), (seed, room, added)
            reached["shared" if room == "Demo Shared" else "pair" if room == "Demo Pair" else "own"] += 1
    assert reached["shared"] and reached["own"] and reached["pair"], reached


def test_the_fixed_cases_list_a_requirement_again_in_the_same_order_and_in_the_other_order(monkeypatch):
    """The generator used two requirements with no course in common, each listed once. The release has to hold a
    requirement listed twice to one course, so the fixed cases now list one again as it was and one reversed. Read from
    what the checker hands the engine; a case the engine fails is still a case sent (that failure is the push review's
    to report)."""
    real_run = review.run
    sent = []

    def record(dataset, settings=None):
        sent.append([group.courses for group in dataset.placement_groups])
        return real_run(dataset, settings=settings)

    monkeypatch.setattr(review, "run", record)
    for seed in FIXED:
        try:
            review.check_case(seed)
        except AssertionError:
            pass
    assert len(sent) == len(FIXED)
    repeated = [cells for cells in sent if len(cells) != len(set(cells))]
    reversed_ = [cells for cells in sent if any(a != b and set(a) == set(b) for a, b in combinations(cells, 2))]
    # the four shapes take turns by seed: 8 cases each, so 16 list one again as it was and 16 list one reversed
    assert len(repeated) == 16, f"{len(repeated)} of {len(FIXED)} fixed cases list a requirement again in the same order"
    assert len(reversed_) == 16, f"{len(reversed_)} of {len(FIXED)} fixed cases list a requirement again reversed"
    assert sum(1 for cells in sent if len({frozenset(c) for c in cells}) == len(cells) == 2) == 8


def _twice(groups, shape):
    """The courses of the requirement the dataset lists twice, as first listed, when the second listing is the way
    `shape` says (the same order for "repeated", the other order for "reversed"); None otherwise."""
    for a, b in combinations([group.courses for group in groups], 2):
        if set(a) == set(b) and (a == b) == (shape == "repeated"):
            return a
    return None


@pytest.mark.parametrize("shape", ["repeated", "reversed"])
def test_a_requirement_listed_twice_is_checked_as_one(shape, monkeypatch):
    """A student listed for one course of a requirement listed twice meets both listings; listed for both courses, or
    for neither, is one problem line. The rows are written over the engine's own rows for that student and requirement,
    so the lines are about the checker, not the engine."""
    real_run = review.run
    rows = {}

    def rewrite(dataset, settings=None):
        schedule = real_run(dataset, settings=settings)
        twice = _twice(dataset.placement_groups, shape)
        free = [aid for aid in sorted(dataset.students) if twice and not dataset.exemptions.get(aid, set()) & set(twice)]
        if not free:
            return schedule
        aid = free[0]
        for course in twice:
            schedule.assignments.pop((aid, course), None)
        schedule.unplaced = [row for row in schedule.unplaced if not (row.andrew_id == aid and row.course in twice)]
        schedule.unplaced += [Unplaced(aid, course, "test row") for course in rows["listed"]]
        rows["found"] = aid, twice
        return schedule

    monkeypatch.setattr(review, "run", rewrite)

    def lines(seed, *listed):
        rows.update(listed=listed, found=None)
        message = _check(seed)
        aid, twice = rows["found"]
        return [line for line in message.splitlines()
                if line.startswith(f"{aid}: ") and "either-or requirement" in line and twice[0] in line]

    seed = None
    for candidate in FIXED:
        rows.update(listed=(), found=None)
        _check(candidate)
        if rows["found"]:
            seed = candidate
            break
    assert seed is not None, f"no fixed case lists a requirement again ({shape})"
    _aid, twice = rows["found"]
    for course in twice:
        assert lines(seed, course) == []
    both = lines(seed, *twice)
    assert len(both) == 1 and both[0].startswith(f"{_aid}: 2 courses of one either-or requirement"), both
    none = lines(seed)
    assert len(none) == 1 and none[0].startswith(f"{_aid}: 0 courses of one either-or requirement"), none


# ---- one test per rule: the engine's schedule for a fixed case, changed in one place --------------------------------

def _built(seed):
    """A fixed case and the engine's schedule for it."""
    case = review.make_case(seed)
    return case, review.run(case.dataset, settings=review.Settings(place_tba=False))


def _added(case, before, after, workbook=True) -> list[str]:
    """The problem lines `after` has and the engine's own schedule `before` does not (this branch's engine fails some
    fixed cases; those lines are not the change's)."""
    return list((Counter(review.problems(case, after, workbook)) - Counter(review.problems(case, before, workbook))).elements())


def _break(change, workbook=True):
    """The first fixed case `change` can break. It gets the case and a copy of the engine's schedule, changes the copy in
    one place and says what it did (None when the case has nothing to change). Returns (seed, what, lines added)."""
    for seed in FIXED:
        case, schedule = _built(seed)
        broken = schedule.copy()
        what = change(case, broken)
        if what is not None:
            return seed, what, _added(case, schedule, broken, workbook)
    raise AssertionError(f"no fixed case has a place for {change.__name__}")


def _requirements(case) -> list[frozenset[str]]:
    """Each either-or requirement once (a requirement listed twice is one)."""
    return sorted({frozenset(listing) for listing in case.listings}, key=sorted)


def _drop(schedule, aid, courses) -> None:
    """Takes out the student's rows for these courses: their placements and their listings."""
    for course in courses:
        schedule.assignments.pop((aid, course), None)
    schedule.unplaced = [row for row in schedule.unplaced if not (row.andrew_id == aid and row.course in courses)]


def _section(case, course):
    """A section of the course the build may fill (an A or B section, with a set time), or None."""
    keys = [key for key, s in sorted(case.dataset.sections.items()) if s.course == course and s.section in ("A", "B")]
    return keys[0] if keys else None


def test_two_classes_at_once_monday_to_thursday_is_a_line():
    def clash(case, schedule):
        sections = case.dataset.sections
        held = sorted(schedule.assignments.items())
        for (aid, course), key in held:
            for (other, other_course), other_key in held:
                if other != aid or other_course == course:
                    continue
                # the other course moved, inside itself, to a section that meets when this one does
                for target in sorted(sections):
                    if sections[target].course == other_course and target != other_key and _clash(sections[key], sections[target]):
                        schedule.assignments[(aid, other_course)] = target
                        return aid, key, target
        return None

    seed, (aid, key, target), added = _break(clash)
    assert any(line.startswith(f"{aid}: ") and key in line and target in line and " meet at the same time on " in line
               for line in added), (seed, added)


@pytest.mark.parametrize("placed", [False, True])
def test_a_requirement_the_saved_answer_waives_placed_or_listed_is_a_line(placed):
    def waived(case, schedule):
        for aid in sorted(case.dataset.students):
            exempt = case.dataset.exemptions.get(aid, set())
            for requirement in _requirements(case):
                if not exempt & requirement or requirement in case.first_only:
                    continue
                course = sorted(requirement - exempt)[0]  # the course they would take if nothing waived it
                if placed and _section(case, course) is None:
                    continue
                if placed:
                    schedule.assignments[(aid, course)] = _section(case, course)
                else:
                    schedule.unplaced.append(Unplaced(aid, course, "test row"))
                return aid, course
        return None

    seed, (aid, course), added = _break(waived)
    assert any(line.startswith(f"{aid}: the saved answer waives ") and line.endswith(f", yet {course} is placed or listed")
               for line in added), (seed, added)


@pytest.mark.parametrize("placed", [False, True])
def test_a_course_the_student_is_exempt_from_placed_or_listed_is_a_line(placed):
    """Under "just the named course" the other course is owed and the one they are exempt from is never asked for. Before
    this, a listing of that course passed the checker (the review's probe: seed 4, test001 exempt from 90-711 and listed
    for it)."""
    def exempt_course(case, schedule):
        for aid in sorted(case.dataset.students):
            for requirement in _requirements(case):
                skipped = case.dataset.exemptions.get(aid, set()) & requirement
                if not skipped or requirement not in case.first_only:
                    continue
                course = sorted(skipped)[0]
                if placed and _section(case, course) is None:
                    continue
                _drop(schedule, aid, requirement)  # the course they owe, out: still one course of the requirement
                if placed:
                    schedule.assignments[(aid, course)] = _section(case, course)
                else:
                    schedule.unplaced.append(Unplaced(aid, course, "test row"))
                return aid, course
        return None

    seed, (aid, course), added = _break(exempt_course)
    said = f"placed in {course}" if placed else f"listed for {course} as not placed"
    assert f"{aid}: {said}, a course they are exempt from" in added, (seed, added)


def test_the_required_course_neither_placed_nor_listed_or_both_is_a_line():
    def neither(case, schedule):
        listed = {(row.andrew_id, row.course) for row in schedule.unplaced}
        for aid in sorted(case.dataset.students):
            if (aid, review.CORE) in schedule.assignments or (aid, review.CORE) in listed:
                _drop(schedule, aid, {review.CORE})
                return aid
        return None

    def both(case, schedule):
        for aid, course in sorted(schedule.assignments):
            if course == review.CORE:
                schedule.unplaced.append(Unplaced(aid, course, "test row"))
                return aid
        return None

    seed, aid, added = _break(neither)
    assert f"{aid}: {review.CORE} is neither placed nor listed" in added, (seed, added)
    seed, aid, added = _break(both)
    assert f"{aid}: {review.CORE} is both placed and listed" in added, (seed, added)


@pytest.mark.parametrize("letter", ["Z1", "T"])
def test_a_z_section_or_a_class_with_no_set_time_is_a_line(letter):
    """The build answers "no" to placing students in classes with no set time, and never fills a Z section."""
    def move(case, schedule):
        for (aid, course), key in sorted(schedule.assignments.items()):
            if f"{course} {letter}" in case.dataset.sections:
                schedule.assignments[(aid, course)] = f"{course} {letter}"
                return aid, course
        return None

    seed, (aid, course), added = _break(move)
    assert f"{aid} {course}: placed in {course} {letter}, which the build may not fill" in added, (seed, added)


def test_a_request_listed_twice_as_not_placed_is_a_line():
    def twice(case, schedule):
        listed = Counter((row.andrew_id, row.course) for row in schedule.unplaced)
        for (aid, course), times in sorted(listed.items()):
            if times == 1:
                schedule.unplaced.append(Unplaced(aid, course, "test row"))
                return aid, course
        return None

    seed, (aid, course), added = _break(twice)
    assert f"{aid} {course}: listed 2 times as not placed" in added, (seed, added)


def test_a_request_both_placed_and_listed_is_a_line():
    def both(case, schedule):
        for aid, course in sorted(schedule.assignments):
            if course != review.CORE:
                schedule.unplaced.append(Unplaced(aid, course, "test row"))
                return aid, course
        return None

    seed, (aid, course), added = _break(both)
    assert f"{aid} {course}: both placed and listed as not placed" in added, (seed, added)


def test_a_section_of_another_course_or_of_nobody_is_a_line():
    def other_course(case, schedule):
        for (aid, course), key in sorted(schedule.assignments.items()):
            for target in sorted(case.dataset.sections):
                if case.dataset.sections[target].course != course:
                    schedule.assignments[(aid, course)] = target
                    return aid, course, target
        return None

    def nobody(case, schedule):
        # a section the term does not have, and a student the term does not have (no export: it reads both)
        for (aid, course), key in sorted(schedule.assignments.items()):
            schedule.assignments[(aid, course)] = f"{course} Q9"
            schedule.assignments[("test999", course)] = key
            return aid, course, key
        return None

    seed, (aid, course, target), added = _break(other_course)
    assert f"{aid} {course}: placed in {target}, which is not a section of that course" in added, (seed, added)
    seed, (aid, course, key), added = _break(nobody, workbook=False)
    assert f"{aid} {course}: placed in {course} Q9, which is not a section of that course" in added, (seed, added)
    assert f"test999 {course}: placed in {key}, which is not a section of that course" in added, (seed, added)


def _export_changed(monkeypatch, change, *, empty=False):
    """The lines a change to the exported rosters adds, for the first fixed case with a student placed: the real
    s3_rosters_workbook, then `change` on the workbook it wrote. Returns (seed, what the change did, lines added)."""
    for seed in FIXED:
        case, schedule = _built(seed)
        if schedule.assignments:
            break
    if empty:
        schedule = Schedule()
    before = review.workbook_problems(case, schedule)
    real = review.s3_rosters_workbook
    did = []

    def export(dataset, sch):
        workbook = load_workbook(io.BytesIO(real(dataset, sch)))
        did.append(change(workbook))
        out = io.BytesIO()
        workbook.save(out)
        return out.getvalue()

    monkeypatch.setattr(review, "s3_rosters_workbook", export)
    added = list((Counter(review.workbook_problems(case, schedule)) - Counter(before)).elements())
    assert len(did) == 1, did
    return seed, did[0], added


def test_a_roster_that_lists_other_students_is_a_workbook_line(monkeypatch):
    def other_student(workbook):
        sheet = next(ws for ws in workbook.worksheets if ws.title != "Index")
        column = [cell.value for cell in sheet[1]].index("andrew_id") + 1
        sheet.cell(row=2, column=column).value = "test999"
        return sheet.title

    seed, title, added = _export_changed(monkeypatch, other_student)
    assert f"workbook: the {title} roster lists other students than the schedule" in added, (seed, added)


def test_an_index_count_that_is_not_the_students_placed_is_a_workbook_line(monkeypatch):
    def one_more(workbook):
        sheet = workbook["Index"]
        column = [cell.value for cell in sheet[1]].index("students") + 1
        sheet.cell(row=2, column=column).value += 1
        return sheet.cell(row=2, column=1).value

    seed, _, added = _export_changed(monkeypatch, one_more)
    assert "workbook: the Index counts are not the students placed" in added, (seed, added)


def test_a_repeated_index_section_is_a_workbook_line(monkeypatch):
    def duplicate_section(workbook):
        sheet = workbook["Index"]
        values = [cell.value for cell in sheet[2]]
        sheet.append(values)
        column = [cell.value for cell in sheet[1]].index("section")
        return values[column]

    seed, section, added = _export_changed(monkeypatch, duplicate_section)
    assert f"workbook: the Index lists {section} more than once" in added, (seed, added)


def test_wrong_existing_enrollment_is_a_workbook_line(monkeypatch):
    def fewer_existing(workbook):
        sheet = workbook["Index"]
        columns = [cell.value for cell in sheet[1]]
        sheet.cell(2, columns.index("existing_enrolled") + 1).value = -1
        return sheet.cell(2, columns.index("section") + 1).value

    seed, section, added = _export_changed(monkeypatch, fewer_existing)
    assert f"workbook: the Index existing enrollment for {section} does not match the dataset" in added, (seed, added)


def test_an_empty_schedule_does_not_get_index_section_rows(monkeypatch):
    def add_section(workbook):
        sheet = workbook["Index"]
        sheet.append(["section", "students", "existing_enrolled"])
        sheet.append(["90-999 A", 1, 0])

    seed, _, added = _export_changed(monkeypatch, add_section, empty=True)
    assert "workbook: the Index counts are not the students placed" in added, (seed, added)


def test_a_sheet_that_is_not_a_section_placed_is_a_workbook_line(monkeypatch):
    seed, _, added = _export_changed(monkeypatch, lambda workbook: workbook.create_sheet("90-999 A").title)
    assert "workbook: the sheets are not the sections placed" in added, (seed, added)


# ---- the exported rosters, changed in one more place each ----------------------------------------------------------

def _first_roster(workbook):
    return next(ws for ws in workbook.worksheets if ws.title != "Index")


def test_a_missing_roster_sheet_is_a_workbook_line(monkeypatch):
    def drop_sheet(workbook):
        title = _first_roster(workbook).title
        del workbook[title]
        return title

    seed, _, added = _export_changed(monkeypatch, drop_sheet)
    assert "workbook: the sheets are not the sections placed" in added, (seed, added)


def test_a_roster_that_lists_a_student_twice_is_a_workbook_line(monkeypatch):
    """The same students, one of them twice: compared as a set, the roster would pass."""
    def twice(workbook):
        sheet = _first_roster(workbook)
        sheet.append([cell.value for cell in sheet[2]])
        return sheet.title

    seed, title, added = _export_changed(monkeypatch, twice)
    assert f"workbook: the {title} roster lists other students than the schedule" in added, (seed, added)


def test_an_index_without_its_count_column_is_a_workbook_line(monkeypatch):
    def rename(workbook):
        sheet = workbook["Index"]
        column = [cell.value for cell in sheet[1]].index("students") + 1
        sheet.cell(row=1, column=column).value = "count"

    seed, _, added = _export_changed(monkeypatch, rename)
    assert "workbook: the Index is missing its section and enrollment columns" in added, (seed, added)


def test_the_room_limits_are_read_again_from_the_exported_counts(monkeypatch):
    """An Index count that puts a room past its seats is a room line of the workbook's own, read from the export and
    not from the schedule (the schedule keeps that room's seats)."""
    def crowd(workbook):
        sheet = workbook["Index"]
        columns = [cell.value for cell in sheet[1]]
        sheet.cell(2, columns.index("students") + 1).value = 100
        return sheet.cell(2, columns.index("section") + 1).value

    seed, key, added = _export_changed(monkeypatch, crowd)
    room = review.make_case(seed).dataset.sections[key].room
    assert any(line.startswith(f"workbook: room {room}: ") and key in line for line in added), (seed, key, added)


def test_the_order_of_the_placements_does_not_matter_to_the_roster_check():
    """The export sorts each roster; the schedule's placements come in any order."""
    case, schedule = _built(next(seed for seed in FIXED if len(_built(seed)[1].assignments) > 2))
    shuffled = schedule.copy()
    shuffled.assignments = dict(reversed(list(schedule.assignments.items())))
    assert review.workbook_problems(case, shuffled) == review.workbook_problems(case, schedule)


def test_a_workbook_that_cannot_be_read_never_passes(monkeypatch):
    """A crash reading the export counts as a failed case (main), so either a crash or a line is right; silence is not."""
    case, schedule = _built(next(seed for seed in FIXED if _built(seed)[1].assignments))
    monkeypatch.setattr(review, "s3_rosters_workbook", lambda dataset, sch: b"not a workbook")
    try:
        found = review.workbook_problems(case, schedule)
    except Exception:  # noqa: BLE001 - any crash is a failure the run reports
        return
    assert found, "an unreadable workbook passed the workbook check"


# ---- the clash rule, on a hand-built week ---------------------------------------------------------------------------

BASE_WEEK = {review.CORE: ("M", 540, 620), review.CELLS[0][0]: ("T", 540, 620), review.CELLS[1][0]: ("F", 700, 780)}


def _week_lines(**changes):
    """The problem lines for one hand-built student, placed in the required course and the first course of each
    either-or requirement, each a section of its own with no room. `changes`: "core", "first" (the first requirement's
    course) or "second", as (days, start, end[, mini]). Only the clash rule can speak: nothing else is broken."""
    names = {"core": review.CORE, "first": review.CELLS[0][0], "second": review.CELLS[1][0]}
    week = dict(BASE_WEEK, **{names[k]: v for k, v in changes.items()})
    sections, assignments = {}, {}
    for course, (days, start, end, *mini) in week.items():
        section = Section(course, "A", mini=mini[0] if mini else "F", meetings=[Meeting(days, start, end)])
        sections[section.key] = section
        assignments[("test001", course)] = section.key
    groups = [PlacementGroup(f"review{i}", cell, (review.PROGRAM,)) for i, cell in enumerate(review.CELLS)]
    courses = [course for cell in review.CELLS for course in cell] + [review.CORE]
    dataset = Dataset(sections, {"test001": Student("test001", review.PROGRAM)},
                      {review.PROGRAM: Program(review.PROGRAM, courses)}, {}, placement_groups=groups)
    case = review.Case(0, "each once", dataset, list(review.CELLS), set())
    return review.problems(case, Schedule(assignments), workbook=False)


def test_the_hand_built_week_keeps_every_rule():
    assert _week_lines() == []


@pytest.mark.parametrize("day", "MTWR")
def test_two_classes_at_once_on_any_day_monday_to_thursday_is_a_line(day):
    lines = _week_lines(core=(day, 540, 620), first=(day, 540, 620))
    assert lines == [f"test001: {review.CELLS[0][0]} A and {review.CORE} A meet at the same time on {DAY_NAMES[day]}"]


def test_two_classes_that_overlap_in_part_is_a_line():
    lines = _week_lines(core=("T", 540, 620), first=("T", 600, 680))
    assert lines == [f"test001: {review.CELLS[0][0]} A and {review.CORE} A meet at the same time on Tue"]


@pytest.mark.parametrize("change", [
    {"core": ("T", 540, 620), "first": ("T", 620, 700)},  # one ends as the other starts
    {"core": ("F", 540, 620), "first": ("F", 540, 620)},  # a Friday overlap is permitted
    {"core": ("T", 540, 620, "1"), "first": ("T", 540, 620, "2")},  # different halves of the term
], ids=["back to back", "friday", "other half"])
def test_classes_that_do_not_clash_are_not_a_line(change):
    assert _week_lines(**change) == []


# ---- the room rule, on hand-built rooms -----------------------------------------------------------------------------

def _room_lines(*rows):
    """room_problems for hand-built sections, each row (course, room, seats, days, start, mini, outside, placed); each
    class lasts 80 minutes."""
    sections, before, after = {}, {}, {}
    for course, room, seats, days, start, mini, outside, placed in rows:
        section = Section(course, "A", mini=mini, meetings=[Meeting(days, start, start + 80)], room=room,
                          room_capacity=seats, enrolled=outside)
        sections[section.key] = section
        before[section.key], after[section.key] = outside, outside + placed
    return review.room_problems(Dataset(sections, {}, {}, {}), before, after)


def test_a_room_is_held_to_its_seats_and_not_one_fewer():
    assert _room_lines(("90-801", "R1", 3, "M", 540, "F", 1, 2)) == []
    assert _room_lines(("90-801", "R1", 3, "M", 540, "F", 1, 3)) == [
        "room R1: 4 students for 3 seats on Mon at 9:00AM (90-801 A), 1 before the build"]


def test_a_room_past_its_seats_before_the_build_gets_nobody_new():
    assert _room_lines(("90-801", "R1", 3, "M", 540, "F", 5, 0)) == []
    assert _room_lines(("90-801", "R1", 3, "M", 540, "F", 5, 1)) == [
        "room R1: 6 students for 3 seats on Mon at 9:00AM (90-801 A), 5 before the build"]


def test_classes_in_one_room_at_overlapping_times_share_its_seats():
    lines = _room_lines(("90-801", "R2", 3, "T", 540, "F", 0, 2), ("90-802", "R2", 3, "T", 580, "F", 0, 2))
    assert lines == ["room R2: 4 students for 3 seats on Tue at 9:40AM (90-801 A + 90-802 A), 0 before the build"]


def test_classes_in_other_halves_of_the_term_do_not_share_a_room():
    assert _room_lines(("90-801", "R3", 3, "W", 540, "1", 0, 2), ("90-802", "R3", 3, "W", 540, "2", 0, 2)) == []
    # a full-semester class is in both halves
    assert len(_room_lines(("90-801", "R3", 3, "W", 540, "F", 0, 2), ("90-802", "R3", 3, "W", 540, "2", 0, 2))) == 1


def test_the_smaller_seat_count_of_a_room_counts():
    lines = _room_lines(("90-801", "R4", 3, "R", 540, "F", 0, 1), ("90-802", "R4", 5, "R", 700, "F", 0, 4))
    assert [line.split(" on ")[0] for line in lines] == ["room R4: 4 students for 3 seats"]


def test_placeholder_rooms_and_rooms_with_no_known_seats_have_no_limit():
    assert _room_lines(("90-801", "TBA", 1, "M", 540, "F", 0, 3), ("90-802", "CMU REMOTE", 1, "M", 540, "F", 0, 3),
                       ("90-803", "R5", 0, "M", 540, "F", 0, 9)) == []


def test_a_meeting_in_a_room_of_its_own_is_held_to_that_room():
    """A section whose second row names another room: that meeting counts in its own room, with that room's seats."""
    section = Section("90-801", "A", meetings=[Meeting("M", 540, 620), Meeting("W", 540, 620, room="R7", room_capacity=2)],
                      room="R6", room_capacity=9)
    lines = review.room_problems(Dataset({section.key: section}, {}, {}, {}), {section.key: 0}, {section.key: 3})
    assert lines == ["room R7: 3 students for 2 seats on Wed at 9:00AM (90-801 A), 0 before the build"]


# ---- what the fixed cases reach -------------------------------------------------------------------------------------

def test_the_fixed_cases_fill_every_kind_of_room_and_start_some_past_their_seats():
    """The capacity rule only proves something where the build meets a room's limit: across the fixed cases the build
    fills the shared A room, a B section's own room and the room B sections share to their seats, and some room is past
    its seats before the build. Read from the engine's own schedules."""
    reached = Counter()
    for seed in FIXED:
        case, schedule = _built(seed)
        before, after = review.loads(case.dataset, schedule)
        moments = defaultdict(list)
        for section in case.dataset.sections.values():
            if section.room:
                moments[(section.room, section.meetings[0].days, section.meetings[0].start)].append(section)
        for (room, _, _), here in moments.items():
            seats = min(section.room_capacity for section in here)
            then, now = sum(before[s.key] for s in here), sum(after[s.key] for s in here)
            kind = "shared" if room == review.SHARED_ROOM else "pair" if room == review.PAIR_ROOM else "own"
            if then > seats:
                reached["past its seats before the build"] += 1
            if now >= seats and now > then:
                reached[f"{kind} room filled by the build"] += 1
    assert set(reached) == {"past its seats before the build", "shared room filled by the build",
                            "own room filled by the build", "pair room filled by the build"}, reached


def test_the_fixed_cases_exempt_students_from_either_course_under_either_saved_answer():
    """Exempt from the first course or the second, in a requirement the saved answer waives and in one answered "just
    the named course": each of the four is in the fixed cases."""
    reached = set()
    for seed in FIXED:
        case = review.make_case(seed)
        for exempt in case.dataset.exemptions.values():
            for cell in review.CELLS:
                reached |= {(frozenset(cell) in case.first_only, cell.index(course)) for course in exempt & set(cell)}
    assert reached == {(False, 0), (False, 1), (True, 0), (True, 1)}, reached


# ---- the run: every case, and a failed or crashed one fails the run ------------------------------------------------

def _run(monkeypatch, argv, check) -> list[int]:
    """main() with check_case stubbed by `check`; the seeds it was called for, in order (filled in as it runs, so a
    caller that expects SystemExit still reads them)."""
    seen = []

    def record(seed):
        seen.append(seed)
        check(seed)

    monkeypatch.setattr(review, "check_case", record)
    monkeypatch.setattr(sys, "argv", ["review-scheduling.py", *argv])
    return seen


def test_the_run_fails_when_a_case_fails_or_crashes_and_checks_every_case(monkeypatch, capsys):
    def check(seed):
        if seed == 3:
            raise AssertionError("test001: a broken rule")
        if seed == 5:
            raise RuntimeError("the engine crashed")

    seen = _run(monkeypatch, ["--seed", "2", "--cases", "5"], check)
    with pytest.raises(SystemExit) as stopped:
        review.main()
    assert seen == [2, 3, 4, 5, 6]
    assert stopped.value.code not in (None, 0)  # a message: the process exits 1
    assert str(stopped.value.code).endswith("seeds 3, 5"), stopped.value.code
    err = capsys.readouterr().err
    assert "seed 3 (" in err and "failed. Reproduce with --seed 3 --cases 1\ntest001: a broken rule" in err, err
    assert "seed 5 (" in err and "crashed" in err and "RuntimeError: the engine crashed" in err, err


def test_the_run_checks_every_case_and_passes_when_they_all_pass(monkeypatch, capsys):
    seen = _run(monkeypatch, ["--seed", "2", "--cases", "5"], lambda seed: None)
    review.main()
    assert seen == [2, 3, 4, 5, 6]
    assert capsys.readouterr().out == "5 synthetic scheduling cases passed, starting at seed 2\n"


@pytest.mark.parametrize("cases", ["0", "-1"])
def test_a_run_of_no_cases_is_refused(monkeypatch, cases):
    """A run that checks nothing would pass."""
    seen = _run(monkeypatch, ["--seed", "1", "--cases", cases], lambda seed: None)
    with pytest.raises(SystemExit) as stopped:
        review.main()
    assert stopped.value.code == 2 and seen == []


def test_an_engine_crash_is_not_swallowed_by_check_case(monkeypatch):
    def crash(dataset, settings=None):
        raise RuntimeError("the engine crashed")

    monkeypatch.setattr(review, "run", crash)
    with pytest.raises(RuntimeError, match="the engine crashed"):
        review.check_case(1)
