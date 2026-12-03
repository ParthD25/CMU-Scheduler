"""Seeded synthetic scheduling checks for the push review.

Each seed makes one small synthetic term: up to 18 students of one program, one required course and two either-or
requirements. A case lists the requirements in one of four shapes (SHAPES, by seed): each once, one listed again with
the same courses in the same order ("repeated"), one listed again in the other order ("reversed"), or both. A
requirement listed twice is still one requirement: the student takes one of its courses, or none when the saved answer
waives it. Every listing of a requirement gets the same saved answer, so a case never asks which listing wins.

Every room has its own seats and a random number of students from outside the build (sometimes none), so any room can
be full, or already past its seats before the build: the A sections of every course meet at once in one shared room,
and each B section is in a room of its own or in a second room that several B sections share.

The checks on the engine's schedule:
  * each request is placed or listed for a person, once, and never both;
  * nobody is placed in a Z section, or in a class with no set time (the build answers "no" to that question);
  * no room holds more students than its seats at any time it is in use; a room already past its seats before the
    build gets nobody new;
  * the required course and each either-or requirement are met once: one course placed or listed, never two, never a
    course the student is exempt from, and nothing at all when the saved answer waives the whole requirement;
  * nobody has two classes at the same time Monday to Thursday.
The exported section rosters (s3_rosters_workbook) must list the students placed, section by section, and their counts
are held to every room's seats again. Each broken rule is one line; a case with any line fails, and the run names its
seed. Synthetic data only.
"""
from __future__ import annotations

import argparse
import io
import random
import sys
import traceback
from collections import Counter, defaultdict
from itertools import combinations
from typing import NamedTuple

from openpyxl import load_workbook

from scheduler.engine import Settings, run
from scheduler.exports import s3_rosters_workbook
from scheduler.models import (
    DAY_NAMES,
    EXEMPT_FIRST_ONLY,
    Dataset,
    Meeting,
    PlacementGroup,
    Program,
    Section,
    Student,
    exempt_rule_key,
)
from scheduler.occupancy import is_placeholder_room
from scheduler.rooms import normalize_room, section_limit
from scheduler.timeparse import fmt_time

PROGRAM = "REVIEW"
CORE = "94-700"
CELLS = (("90-711", "90-777"), ("90-710", "90-709"))  # two either-or requirements with no course in common
SHAPES = ("each once", "repeated", "reversed", "repeated and reversed")
SHARED_ROOM = "Demo Shared"  # every A section meets here at once
PAIR_ROOM = "Demo Pair"  # the B sections that do not have a room of their own


class Case(NamedTuple):  # not a dataclass: the tests load this file with importlib, outside sys.modules
    seed: int
    shape: str
    dataset: Dataset
    listings: list[tuple[str, ...]]  # every either-or listing in map order, a repeated one each time it is listed
    first_only: set[frozenset[str]]  # requirements whose saved answer is "just the named course"


def listings_for(shape: str, rng: random.Random) -> list[tuple[str, ...]]:
    """The either-or listings of one case: each requirement once, plus the shape's second listing(s), in random order."""
    listings = list(CELLS)
    again = rng.randrange(len(CELLS))
    if shape in ("repeated", "repeated and reversed"):
        listings.append(CELLS[again])
    if shape == "reversed":
        listings.append(tuple(reversed(CELLS[again])))
    if shape == "repeated and reversed":
        listings.append(tuple(reversed(CELLS[1 - again])))
    rng.shuffle(listings)
    return listings


def make_case(seed: int) -> Case:
    rng = random.Random(seed)
    shape = SHAPES[seed % len(SHAPES)]
    listings = listings_for(shape, rng)
    courses = [course for cell in CELLS for course in cell] + [CORE]
    students = {f"test{i:03d}": Student(f"test{i:03d}", PROGRAM) for i in range(rng.randint(1, 18))}
    # exempt from either course of a requirement; never from both
    waived = {aid: {rng.choice(cell) for cell in CELLS if rng.random() < 0.25} for aid in students}
    first_only = {frozenset(cell) for cell in CELLS if rng.random() < 0.5}
    # a saved answer is keyed by the listing's exact course order, so each listing of a requirement gets its own key
    rules = {exempt_rule_key(PROGRAM, listing): EXEMPT_FIRST_ONLY for listing in listings
             if frozenset(listing) in first_only}
    seats = {SHARED_ROOM: rng.randint(2, 8), PAIR_ROOM: rng.randint(1, 6)}
    sections: dict[str, Section] = {}
    for course in courses:
        if rng.random() < 0.2:
            continue  # not offered this term
        b_room = PAIR_ROOM if rng.random() < 0.3 else f"Demo {course}"
        seats.setdefault(b_room, rng.randint(1, 6))
        for letter, day, start, room in (("A", "M", 540, SHARED_ROOM),
                                         ("B", rng.choice("MTF"), rng.choice([540, 620, 700]), b_room)):
            typed_max = rng.randint(2, 6)
            # the limit as a convert writes it: the smaller of the typed max and the room's seats (rooms.section_limit).
            # Students from outside the build: at most one per A section, as five of them share one room
            section = Section(course, letter, meetings=[Meeting(day, start, start + 80)], room=room,
                              room_capacity=seats[room], capacity=section_limit(typed_max, seats[room]),
                              enrolled=rng.randint(0, 1 if letter == "A" else 2), max_enrollment=typed_max)
            sections[section.key] = section
        for letter, meetings in (("Z1", [Meeting("W", 540, 620)]), ("T", [])):
            section = Section(course, letter, meetings=meetings, capacity=6)
            sections[section.key] = section
    groups = [PlacementGroup(f"review{i}", listing, (PROGRAM,)) for i, listing in enumerate(listings)]
    dataset = Dataset(sections, students, {PROGRAM: Program(PROGRAM, courses)}, waived, placement_groups=groups,
                      records_max=True, exempt_rules=rules)
    return Case(seed, shape, dataset, listings, first_only)


def loads(dataset: Dataset, schedule) -> tuple[dict[str, int], dict[str, int]]:
    """(each section's students from outside the build, the same plus the students the schedule places there)."""
    before = {key: section.enrolled for key, section in dataset.sections.items()}
    after = dict(before)
    for key in schedule.assignments.values():
        if key in after:
            after[key] += 1
    return before, after


def room_problems(dataset: Dataset, before: dict[str, int], after: dict[str, int]) -> list[str]:
    """One line for each room and time where the room holds more students than its seats and more than it held before
    the build. A room is read at every time a class in it starts, on each day and in each half of the term, as the
    sections in it then (a full-semester section is in both halves). Rooms with no known seats and placeholder rooms
    (TBA, remote, online) have no limit here."""
    held: dict[str, list[tuple[Section, Meeting]]] = defaultdict(list)
    seats: dict[str, int] = {}
    typed: dict[str, str] = {}
    for section in dataset.sections.values():
        for meeting in section.meetings:
            room = (meeting.room or section.room).strip()
            if not room or is_placeholder_room(room):
                continue
            name = normalize_room(room)
            held[name].append((section, meeting))
            typed.setdefault(name, room)
            known = meeting.room_capacity if meeting.room else section.room_capacity
            if known > 0:
                seats[name] = min(seats.get(name, known), known)
    out = []
    for name, here in held.items():
        if name not in seats:
            continue
        worst: dict[tuple[str, int], tuple[int, int, list[str]]] = {}
        starts = {(day, half, meeting.start) for section, meeting in here for day in meeting.days
                  for half in section.minis()}
        for day, half, minute in sorted(starts):
            members = sorted({section.key for section, meeting in here if day in meeting.days
                              and half in section.minis() and meeting.start <= minute < meeting.end})
            now, then = sum(after[key] for key in members), sum(before[key] for key in members)
            if now > seats[name] and now > then and now > worst.get((day, minute), (0, 0, []))[0]:
                worst[(day, minute)] = (now, then, members)
        for (day, minute), (now, then, members) in sorted(worst.items()):
            out.append(f"room {typed[name]}: {now} students for {seats[name]} seats on {DAY_NAMES[day]} at "
                       f"{fmt_time(minute)} ({' + '.join(members)}), {then} before the build")
    return out


def workbook_problems(case: Case, schedule) -> list[str]:
    """The exported section rosters (s3_rosters_workbook) against the schedule: one sheet per section placed, its counts
    and IDs, and every room limit read again from the exported counts."""
    dataset = case.dataset
    out = []
    workbook = load_workbook(io.BytesIO(s3_rosters_workbook(dataset, schedule)), read_only=True)
    try:
        rosters: dict[str, list[str]] = defaultdict(list)
        for (aid, _), key in schedule.assignments.items():
            rosters[key].append(aid)
        if set(workbook.sheetnames) != {"Index", *rosters}:
            out.append("workbook: the sheets are not the sections placed")
        before = {key: section.enrolled for key, section in dataset.sections.items()}
        exported = dict(before)  # a section the Index does not list has nobody placed in it
        if "Index" in workbook.sheetnames:
            rows = workbook["Index"].values
            columns = next(rows, ())
            required = ("section", "students", "existing_enrolled")
            if (rosters or columns) and not all(name in columns for name in required):
                out.append("workbook: the Index is missing its section and enrollment columns")
            elif columns:
                section_col, students_col, existing_col = (columns.index(name) for name in required)
                counts = {}
                for row in rows:
                    key, students, existing = row[section_col], row[students_col], row[existing_col]
                    if key in counts:
                        out.append(f"workbook: the Index lists {key} more than once")
                    counts[key] = students
                    if key not in before:
                        continue
                    if existing != before[key]:
                        out.append(f"workbook: the Index existing enrollment for {key} does not match the dataset")
                    if type(existing) is int and type(students) is int:
                        exported[key] = existing + students
                if counts != {key: len(aids) for key, aids in rosters.items()}:
                    out.append("workbook: the Index counts are not the students placed")
        for key, aids in rosters.items():
            if key not in workbook.sheetnames:
                continue
            rows = workbook[key].values
            id_col = next(rows).index("andrew_id")
            if sorted(row[id_col] for row in rows) != sorted(aids):
                out.append(f"workbook: the {key} roster lists other students than the schedule")
        out += [f"workbook: {line}" for line in room_problems(dataset, before, exported)]
    finally:
        workbook.close()
    return out


def problems(case: Case, schedule, workbook: bool = True) -> list[str]:
    """Every rule the schedule breaks, one plain line each; empty when it keeps them all."""
    dataset = case.dataset
    sections, students = dataset.sections, dataset.students
    out = []
    pending = [(row.andrew_id, row.course) for row in schedule.unplaced]
    for (aid, course), times in sorted(Counter(pending).items()):
        if times > 1:
            out.append(f"{aid} {course}: listed {times} times as not placed")
    for aid, course in sorted(set(schedule.assignments) & set(pending)):
        out.append(f"{aid} {course}: both placed and listed as not placed")
    for (aid, course), key in sorted(schedule.assignments.items()):
        section = sections.get(key)
        if aid not in students or section is None or section.course != course:
            out.append(f"{aid} {course}: placed in {key}, which is not a section of that course")
        elif not section.meetings or section.z_section:
            out.append(f"{aid} {course}: placed in {key}, which the build may not fill")
    out += room_problems(dataset, *loads(dataset, schedule))

    requirements: dict[frozenset[str], tuple[str, ...]] = {}  # each requirement once, in the words of its first listing
    for listing in case.listings:
        requirements.setdefault(frozenset(listing), listing)
    for aid in students:
        week = [sections[key] for (student, _), key in sorted(schedule.assignments.items())
                if student == aid and key in sections]
        held = {section.course for section in week}
        listed = {course for student, course in pending if student == aid}
        if (CORE in held) == (CORE in listed):
            out.append(f"{aid}: {CORE} is {'both placed and listed' if CORE in held else 'neither placed nor listed'}")
        exempt = dataset.exemptions.get(aid, set())
        for requirement, words in requirements.items():
            name = " or ".join(words)
            given, asked, skipped = held & requirement, listed & requirement, exempt & requirement
            if skipped and requirement not in case.first_only:
                if given or asked:
                    out.append(f"{aid}: the saved answer waives {name}, yet {', '.join(sorted(given | asked))} is "
                               "placed or listed")
                continue
            # "just the named course": the other course is owed, and the one they are exempt from is never asked for
            for course in sorted(given & skipped):
                out.append(f"{aid}: placed in {course}, a course they are exempt from")
            for course in sorted(asked & skipped):
                out.append(f"{aid}: listed for {course} as not placed, a course they are exempt from")
            if len(given) + len(asked) != 1:
                out.append(f"{aid}: {len(given) + len(asked)} courses of one either-or requirement ({name}) placed or "
                           f"listed: {', '.join(sorted(given | asked)) or 'none'}")
        for left, right in combinations(week, 2):
            if not left.minis() & right.minis():
                continue
            for a in left.meetings:
                for b in right.meetings:
                    days = set(a.days) & set(b.days) & set("MTWR")
                    if days and a.start < b.end and b.start < a.end:
                        out.append(f"{aid}: {left.key} and {right.key} meet at the same time on "
                                   f"{', '.join(DAY_NAMES[d] for d in sorted(days, key='MTWR'.index))}")
    if workbook:
        out += workbook_problems(case, schedule)
    return out


def check_case(seed: int) -> None:
    case = make_case(seed)
    schedule = run(case.dataset, settings=Settings(place_tba=False))
    found = problems(case, schedule)
    if found:
        raise AssertionError("\n".join(found))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--seed", type=int, required=True)
    parser.add_argument("--cases", type=int, default=128)
    args = parser.parse_args()
    if args.cases < 1:
        parser.error("--cases must be positive")
    failed = []
    for seed in range(args.seed, args.seed + args.cases):
        try:
            check_case(seed)
        except AssertionError as error:
            failed.append(seed)
            print(f"seed {seed} ({SHAPES[seed % len(SHAPES)]}) failed. Reproduce with --seed {seed} --cases 1\n{error}\n",
                  file=sys.stderr)
        except Exception:  # an engine crash is a failed case too, with its traceback
            failed.append(seed)
            print(f"seed {seed} ({SHAPES[seed % len(SHAPES)]}) crashed. Reproduce with --seed {seed} --cases 1\n"
                  f"{traceback.format_exc()}", file=sys.stderr)
    if failed:
        raise SystemExit(f"{len(failed)} of {args.cases} synthetic scheduling cases failed, starting at seed {args.seed}: "
                         f"seeds {', '.join(map(str, failed))}")
    print(f"{args.cases} synthetic scheduling cases passed, starting at seed {args.seed}")


if __name__ == "__main__":
    main()
