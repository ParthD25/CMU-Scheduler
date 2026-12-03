"""Seeded generator of fully synthetic Heinz first-semester data (tests, local seed, demos).

No real students: Andrew IDs are random x + 8 hex strings, a shape no real Andrew ID has. The catalogue mirrors the shape the scheduling lead
described: scarce Intro to AI sections, ODI (94-700) required by every program and shared school-wide,
a mix of mini-1 / mini-2 / full-semester courses, and some evening sections. Capacities follow demand.

With ``pocket`` (and BIDA included) a few BIDA students also need a one-section bootcamp whose meetings
overlap every Intro to AI section, so a real run has a handful of true unplaced requests to review.

CLI: ``python -m scheduler synth --out DIR [--seed N] [--programs BIDA MISM]``.
"""
from __future__ import annotations

import math
import random
import string
from pathlib import Path

import pandas as pd

from .timeparse import mini_of

# course -> (title, units, mini or None (= read from the section letter, timeparse.mini_of), [(section, days, start, end)])
# A section listed twice has two meetings.
CATALOG = {
    "95-891": ("Introduction to Artificial Intelligence", 12, "F",
               [("A", "MW", "9:30AM", "10:50AM"), ("B", "MW", "2:00PM", "3:20PM"), ("C", "TR", "12:30PM", "1:50PM")]),
    "95-703": ("Database Management", 12, "F",
               [("A", "TR", "9:30AM", "10:50AM"), ("B", "MW", "11:00AM", "12:20PM"), ("C", "TR", "2:00PM", "3:20PM"),
                ("D", "MW", "3:30PM", "4:50PM"), ("E", "TR", "6:30PM", "7:50PM")]),
    "95-885": ("Data Science and Big Data", 12, "F",
               [("A", "TR", "11:00AM", "12:20PM"), ("B", "MW", "12:30PM", "1:50PM")]),
    "95-796": ("Statistics for IT Managers", 6, "1",
               [("A", "TR", "3:30PM", "4:50PM"), ("B", "MW", "9:30AM", "10:50AM"), ("C", "TR", "6:30PM", "7:50PM")]),
    "95-710": ("Economic Analysis", 6, "2",
               [("A", "TR", "2:00PM", "3:20PM"), ("B", "MW", "9:30AM", "10:50AM"), ("C", "MW", "6:30PM", "7:50PM"),
                ("D", "F", "9:00AM", "11:50AM")]),
    "95-718": ("Professional Speaking", 6, None,
               [("A1", "MW", "12:30PM", "1:50PM"), ("B1", "F", "1:00PM", "3:50PM"), ("A2", "TR", "12:30PM", "1:50PM"),
                ("B2", "MW", "5:00PM", "6:20PM")]),
    "95-717": ("Writing for Information Systems Management", 6, None,
               [("A1", "TR", "8:00AM", "9:20AM"), ("B1", "MW", "5:00PM", "6:20PM"), ("A2", "MW", "2:00PM", "3:20PM"),
                ("B2", "F", "9:00AM", "11:50AM")]),
    "95-828": ("Machine Learning for Problem Solving", 12, "F",
               [("A", "MW", "11:00AM", "12:20PM"), ("B", "TR", "3:30PM", "4:50PM")]),
    "90-711": ("Statistical Reasoning", 12, "F",
               [("A", "MW", "9:30AM", "10:50AM"), ("B", "TR", "11:00AM", "12:20PM"), ("C", "MW", "3:30PM", "4:50PM")]),
    "90-722": ("Management Science I", 6, "1", [("A", "TR", "9:30AM", "10:50AM"), ("B", "MW", "2:00PM", "3:20PM")]),
    "90-717": ("Writing for Public Policy", 6, "2", [("A", "TR", "12:30PM", "1:50PM"), ("B", "MW", "11:00AM", "12:20PM")]),
    "90-821": ("Health Care Systems", 12, "F", [("A", "TR", "2:00PM", "3:20PM")]),
    "95-752": ("Information Security Policy", 12, "F", [("A", "MW", "2:00PM", "3:20PM"), ("B", "TR", "9:30AM", "10:50AM")]),
    "93-802": ("Foundations of Arts Management", 12, "F", [("A", "MW", "3:30PM", "4:50PM")]),
    # The clash pocket: one section whose three meetings overlap every 95-891 section.
    "95-799": ("Data Foundations Bootcamp", 6, "1",
               [("A", "MW", "9:30AM", "10:50AM"), ("A", "MW", "2:00PM", "3:20PM"), ("A", "TR", "12:30PM", "1:50PM")]),
}
# ODI: many sections across both minis, shared with every Heinz program (and other schools).
ODI_TITLE = "Organizational Design and Implementation"
ODI_TIMES = [
    ("MW", "8:00AM", "9:20AM"), ("MW", "11:00AM", "12:20PM"), ("TR", "9:30AM", "10:50AM"), ("TR", "2:00PM", "3:20PM"),
    ("MW", "3:30PM", "4:50PM"), ("TR", "5:00PM", "6:20PM"), ("F", "9:00AM", "11:50AM"), ("F", "1:00PM", "3:50PM"),
]
# program -> (core courses, elective units); the core unit target is the sum of the core courses' units.
PROGRAMS = {
    "BIDA": (["95-891", "95-703", "95-885", "94-700", "95-796"], 6),
    "MISM": (["95-703", "94-700", "95-710", "95-718", "95-717"], 18),
    "AIM": (["95-891", "95-828", "94-700", "95-796", "95-710"], 12),
    "MSPPM": (["90-711", "90-722", "90-717", "94-700"], 18),
    "MSHCA": (["90-821", "90-711", "95-703", "94-700"], 12),
    "MSISPM": (["95-752", "95-703", "95-718", "94-700"], 12),
    "MAM": (["93-802", "95-717", "94-700"], 18),
}
DEFAULT_COUNTS = {"BIDA": 142, "MISM": 188, "AIM": 96, "MSPPM": 74, "MSHCA": 44, "MSISPM": 36, "MAM": 27}  # 607
EXEMPTABLE = {"95-796", "95-710", "95-703", "90-711"}  # placement-exam style courses
POCKET_COURSE, POCKET_SIZE = "95-799", 4


def _andrew_id(rng: random.Random, taken: set[str]) -> str:
    """x + 8 hex (9 characters): a shape no real Andrew ID (at most 8 characters) has, so synthetic terms can
    refuse anything else (SYNTH_ID_RE in src/lib/types.ts)."""
    while True:
        aid = "x" + "".join(rng.choices(string.hexdigits[:16], k=8))
        if aid not in taken:
            taken.add(aid)
            return aid


def generate(counts: dict[str, int] | None = None, seed: int = 42, pocket: bool = True) -> dict[str, pd.DataFrame]:
    """Frames sections, students, exemptions, programs, program_settings for `counts` students per program."""
    counts = dict(DEFAULT_COUNTS if counts is None else counts)
    unknown = sorted(set(counts) - set(PROGRAMS))
    if unknown:
        raise ValueError(f"unknown program(s): {', '.join(unknown)}; choose from {', '.join(PROGRAMS)}")
    rng = random.Random(seed)
    all_programs = set(counts) == set(PROGRAMS)
    odi_enrolled = [rng.randint(0, 6) if all_programs else rng.randint(8, 16) for _ in range(len(ODI_TIMES) * 2)]
    core = {p: PROGRAMS[p][0] + ([POCKET_COURSE] if pocket and p == "BIDA" else []) for p in counts}

    taken: set[str] = set()
    students, exemptions = [], []
    for program, n in counts.items():
        ids = [_andrew_id(rng, taken) for _ in range(n)]
        in_pocket = set(rng.sample(ids, min(POCKET_SIZE, n))) if POCKET_COURSE in core[program] else set(ids)
        exemptable = [c for c in core[program] if c in EXEMPTABLE]
        for aid in ids:
            students.append(dict(andrew_id=aid, program=program, name=f"Student {aid}"))
            if exemptable and rng.random() < 0.15:
                exemptions.append(dict(andrew_id=aid, program=program, course=rng.choice(exemptable)))
            if aid not in in_pocket:  # everyone but the pocket tested out of the bootcamp
                exemptions.append(dict(andrew_id=aid, program=program, course=POCKET_COURSE))

    exempt = {(e["andrew_id"], e["course"]) for e in exemptions}
    demand: dict[str, int] = {}
    for s in students:
        for c in core[s["program"]]:
            if (s["andrew_id"], c) not in exempt:
                demand[c] = demand.get(c, 0) + 1

    def capacity(course: str, n_sections: int, enrolled: int) -> int:
        return math.ceil(1.15 * (demand.get(course, 0) + enrolled) / n_sections)

    rows = []
    for course in sorted({c for cs in core.values() for c in cs} - {"94-700"}):
        title, units, mini, secs = CATALOG[course]
        n = len({s[0] for s in secs})
        for sec, days, start, end in secs:
            rows.append(dict(course=course, section=sec, title=title, units=units, days=days, start=start, end=end,
                             mini=mini or mini_of(sec), capacity=capacity(course, n, 0), enrolled=0))
    odi_cap = capacity("94-700", len(odi_enrolled), sum(odi_enrolled))
    for i, (days, start, end) in enumerate(ODI_TIMES * 2):
        mini = "1" if i < len(ODI_TIMES) else "2"
        rows.append(dict(course="94-700", section=f"{chr(65 + i % len(ODI_TIMES))}{mini}", title=ODI_TITLE, units=6,
                         days=days, start=start, end=end, mini=mini, capacity=odi_cap, enrolled=odi_enrolled[i]))

    units = {c: CATALOG[c][1] for c in CATALOG} | {"94-700": 6}
    programs = pd.DataFrame([dict(program=p, course=c) for p in counts for c in core[p]])
    settings = pd.DataFrame(
        [dict(program=p, core_unit_target=sum(units[c] for c in core[p]), elective_units=PROGRAMS[p][1],
              advisor_emails=f"{p.lower()}-advisor@example.edu", director_emails=f"{p.lower()}-director@example.edu")
         for p in counts]
    )
    return {
        "sections": pd.DataFrame(rows),
        "students": pd.DataFrame(students),
        "exemptions": pd.DataFrame(exemptions, columns=["andrew_id", "program", "course"]),
        "programs": programs,
        "program_settings": settings,
    }


def write(folder: str | Path, **kwargs) -> Path:
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    for name, df in generate(**kwargs).items():
        df.to_csv(folder / f"{name}.csv", index=False)
    return folder
