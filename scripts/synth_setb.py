"""A scratch synthetic term at Set B's scale, and the engine figures on it (second engine pass, 2026-11-05).

Synthetic only: every student is ``synNNNN``, every program, course and room is made up here. Nothing in this file is
school data, and nothing it builds is written anywhere unless ``--json`` names a file.

Usage (from the repo root, the venv's python):
    python scripts/synth_setb.py [--seed 7] [--json OUT.json] [--quiet]

What the term has, so the engine's pressure points of Set B are all present:
  * about 3,765 students in 13 programs (seven large, six small), about 15,000 course requests;
  * most core courses with two or more sections at different times (Mon-Thu pairs, Friday blocks, an evening
    single-day section), minis 1 / 2 / full, 6- and 12-unit courses;
  * a school-wide course required by nine programs with twelve sections across the two minis;
  * two "either, fill by seats" groups (a three-course statistics group, a two-course economics group);
  * every section with a typed max and a room with seats (the limit is the smaller, as the convert reads it), some
    rooms smaller than the typed max, some prior enrollment, a few sections the Master already filled past the max;
  * courses whose seats are short of their demand (over-subscribed);
  * a six-section Friday block pooled in a 150-seat hall whose demand is past the hall's seats;
  * two cross-listed pairs (two courses in one room at one time), one of them tight;
  * one TBA offering (a section with no meeting time).

The figures it prints are the ones the owner reads on Review and the Dashboard, plus the per-course spread
distribution and the needs-attention reasons bucketed, so a change to the engine can be measured before / after.
"""
from __future__ import annotations

import argparse
import json
import math
import random
import sys
import time
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from scheduler.engine import FULL_REASON, HELD_ALTERNATIVE, STOPPED_REASON, Settings, run  # noqa: E402
from scheduler.metrics import (  # noqa: E402
    friday_overlaps,
    hard_conflicts,
    over_max_events,
    section_report,
    student_report,
    summarize,
    unresolved_times,
)
from scheduler.models import (  # noqa: E402
    FILL_BY_SEATS,
    NEEDS_CHOICE,
    Dataset,
    Meeting,
    PlacementGroup,
    Program,
    Section,
    Student,
)

# ---- the term's shape -------------------------------------------------------------------------------------------

# program -> students (seven large cohorts, six small ones; 3,765 in all, Set B's count)
PROGRAM_SIZES = {
    "ANALYTICS": 900, "SYSTEMS": 760, "POLICY": 620, "DATASCI": 500, "HEALTH": 380, "AIMGT": 260, "SECURITY": 180,
    "ARTS": 38, "MEDIA": 32, "PUBLIC": 28, "SERVICE": 25, "PARTTIME": 22, "EXEC": 20,
}
# Mon-Thu 80-minute slots (minutes after midnight): 8:00, 9:30, 11:00, 12:30, 2:00, 3:30, 5:00, 6:30
SLOTS = [(480, 560), (570, 650), (660, 740), (750, 830), (840, 920), (930, 1010), (1020, 1100), (1110, 1190)]
FRIDAY_BLOCKS = [(540, 710), (780, 950)]  # F 9:00-11:50, F 1:00-3:50
EVENING = (1080, 1250)  # one weekday evening 6:00-8:50
# rooms and their seats (synthetic names): about 120 rooms, most of them 40 to 90 seats, a few halls
ROOMS = [(f"SYN {100 + i}", seats) for i, seats in enumerate(
    [24, 28, 30, 32, 35, 36, 38, 40, 40, 42, 44, 45, 48, 48, 50, 52, 55, 58, 60, 60, 63, 66, 70, 75, 80, 85, 90, 95, 100,
     110, 120, 130, 140, 150, 150, 170, 200]
    + [40, 45, 50, 55, 60, 65, 70, 75, 80, 90] * 6 + [100, 110, 120, 140] * 3 + [30, 35, 48, 58] * 4)]
HALL = ("SYN 403", 150)  # the Friday seminar block's hall (its own name: never one of ROOMS)


class _Term:
    """The term under construction: sections keyed, rooms booked per (room, day, half, start) so no two sections land
    in one room at one time by accident (the pools are built on purpose)."""

    def __init__(self, rng: random.Random):
        self.rng = rng
        self.sections: dict[str, Section] = {}
        self.booked: set[tuple[str, str, str, int]] = set()
        self.exempt_rate: dict[str, float] = {}

    def free(self, room: str, meetings: list[Meeting], mini: str) -> bool:
        halves = ("1", "2") if mini == "F" else (mini,)
        return not any((room, d, h, m.start) in self.booked for m in meetings for d in m.days for h in halves)

    def book(self, room: str, meetings: list[Meeting], mini: str) -> None:
        halves = ("1", "2") if mini == "F" else (mini,)
        for m in meetings:
            for d in m.days:
                for h in halves:
                    self.booked.add((room, d, h, m.start))

    def pick_room(self, want: int, meetings: list[Meeting], mini: str, smaller: bool) -> tuple[str, int]:
        """A room with at least `want` seats (the smallest that fits, among the free ones), or with `smaller` a room
        a little short of the max so the room binds."""
        fits = [(n, s) for n, s in ROOMS if want * 0.75 <= s < want] if smaller else []
        if not fits:
            fits = [(n, s) for n, s in ROOMS if s >= want] or [max(ROOMS, key=lambda r: r[1])]
        self.rng.shuffle(fits)
        for n, s in sorted(fits, key=lambda r: r[1]):  # the smallest free room that fits
            if self.free(n, meetings, mini):
                self.book(n, meetings, mini)
                return n, s
        n, s = fits[0]  # every candidate is booked: take one anyway (a pool, as a real term has)
        self.book(n, meetings, mini)
        return n, s


def _meetings(rng: random.Random, kind: str, slot_i: int | None = None) -> list[Meeting]:
    if kind == "F":
        return [Meeting("F", *rng.choice(FRIDAY_BLOCKS))]
    if kind == "E":
        return [Meeting(rng.choice("MTWR"), *EVENING)]
    days = rng.choice(["MW", "TR"]) if kind == "P" else kind
    start, end = SLOTS[slot_i if slot_i is not None else rng.randrange(len(SLOTS))]
    return [Meeting(days, start, end)]


def build(seed: int = 7) -> Dataset:
    """The synthetic term as a Dataset, deterministic for a seed."""
    rng = random.Random(seed)
    term = _Term(rng)
    programs = {p: Program(p, [], 0, 0) for p in PROGRAM_SIZES}
    students: dict[str, Student] = {}
    i = 0
    for p, n in PROGRAM_SIZES.items():
        for _ in range(n):
            i += 1
            aid = f"syn{i:04d}"
            students[aid] = Student(aid, p, f"Synthetic Student {i:04d}")
    big = [p for p in PROGRAM_SIZES if PROGRAM_SIZES[p] >= 100]
    small = [p for p in PROGRAM_SIZES if PROGRAM_SIZES[p] < 100]

    # the course plan: course -> (title, units, mini ("M": one half of the sections in each mini), sections (0 = from
    # the demand at `size` seats a section), programs requiring it, seat factor (under 1: short of seats), exempt rate,
    # section size)
    plan: dict[str, tuple] = {}
    code = iter(range(100, 999))

    def course(title, units, mini, n_sections, progs, factor=1.15, exempt=0.06, size=None):
        c = f"9{len(plan) % 7}-{next(code)}"
        plan[c] = (title, units, mini, n_sections, list(progs), factor, exempt, size or rng.choice([45, 60, 60, 75, 90]))
        return c

    # a school-wide 6-unit course: seven programs, its sections split across the two minis
    odi = course("Organizations", 6, "M", 0, ["POLICY", "DATASCI", "HEALTH", "AIMGT", "SECURITY", *small[:2]], 1.12, 0.03, 75)
    # a database course shared by three programs
    course("Databases", 12, "F", 0, ["ANALYTICS", "SYSTEMS", "DATASCI"], 1.1, 0.1, 90)
    # a statistics group (three courses, "either, fill by seats") for four programs, an economics group for three
    stats = [course("Statistics A", 12, "F", 0, [], 1.15, 0.0, 60), course("Statistics B", 12, "F", 0, [], 1.15, 0.0, 60),
             course("Statistics C", 12, "F", 0, [], 1.15, 0.0, 45)]
    econ = [course("Economics A", 12, "F", 0, [], 1.12, 0.0, 75), course("Economics B", 12, "F", 0, [], 1.12, 0.0, 45)]
    groups = [PlacementGroup("stats", tuple(stats), ("ANALYTICS", "POLICY", "HEALTH", "DATASCI")),
              PlacementGroup("econ", tuple(econ), ("POLICY", "ARTS", "MEDIA"))]
    # the share of a group's students each member is planned to seat (the engine splits them by free seats)
    share = {stats[0]: 0.45, stats[1]: 0.4, stats[2]: 0.15, econ[0]: 0.65, econ[1]: 0.35}
    # each large program's own cores, two or more sections each (the third one a short course)
    own_counts = {"ANALYTICS": 2, "SYSTEMS": 2, "POLICY": 1, "DATASCI": 1, "HEALTH": 1, "AIMGT": 3}
    for p in big:
        for k in range(own_counts.get(p, 0)):
            mini = "F" if k < 2 else rng.choice(["1", "2"])
            factor = rng.choice([1.08, 1.12, 1.15, 1.2, 0.97, 1.25])  # 0.97: short of seats
            course(f"{p.title()} core {k + 1}", 12 if mini == "F" else 6, mini, 0, [p], factor, 0.08)
    # the deadlock pocket (one program's four own cores, two Mon/Wed sections each, five 80-minute slots): the
    # placement order B, C, D, T leaves some students with B at 9:30, C at 11:00 and D at 12:30, so both T sections
    # are blocked and each blocker's alternate either clashes with a third course of theirs (B -> 12:30 against D)
    # or is full (C -> 2:00); a seat-respecting placement exists for all of them, through a two-step move of their
    # own courses or a sibling's move out of the full section. Fixed sections, built below.
    pocket = {c: course(f"Security {c}", 12, "F", 2, ["SECURITY"], 1.11, 0.0, 100) for c in "BCDT"}
    # two cross-listed pairs: two courses in one room at one time (one pair tight, the room short of the two maxes)
    xa = course("Cross-listed A", 12, "F", 2, ["AIMGT"], 1.05, 0.0, 150)
    xb = course("Cross-listed B", 12, "F", 2, ["SECURITY"], 1.05, 0.0, 100)
    ya = course("Twin A", 6, "1", 2, ["HEALTH"], 1.3, 0.0, 200)
    yb = course("Twin B", 6, "1", 2, ["AIMGT"], 1.3, 0.0, 150)
    # a TBA offering: the Master lists it with no time yet
    tba = course("Reading seminar", 12, "F", 1, ["MEDIA"], 1.5, 0.0)
    # the small programs: two cores each (one or two sections) and a Friday seminar pooled in the hall
    seminars: dict[str, str] = {}  # seminar course -> its program
    for p in small:
        course(f"{p.title()} core 1", 12, "F", rng.choice([1, 2]), [p], 1.2, 0.05, 30)
        course(f"{p.title()} core 2", 6, rng.choice(["1", "2"]), 1, [p], 1.3, 0.05, 40)
        seminars[course(f"{p.title()} seminar", 0, "F", 1, [p], 1.0, 0.0)] = p
    # labs whose first section is an evening one and whose second is at 8 AM: long days for the two biggest programs
    course("Analytics lab", 6, "2", 0, ["ANALYTICS"], 1.2, 0.0, 120)
    course("Systems lab", 6, "1", 0, ["SYSTEMS"], 1.2, 0.0, 120)

    # programs' core lists
    for c, (_t, _u, _m, _n, progs, _f, _e, _s) in plan.items():
        for p in progs:
            programs[p].core_courses.append(c)
    for g in groups:
        for p in g.programs:
            programs[p].core_courses.extend(g.courses)

    # exemptions and "either" picks
    exemptions: dict[str, set[str]] = {}
    placements: dict[str, dict[str, str]] = {}
    rate = {c: v[6] for c, v in plan.items()}
    for aid, s in students.items():
        for c in programs[s.program].core_courses:
            if rate.get(c, 0) and rng.random() < rate[c]:
                exemptions.setdefault(aid, set()).add(c)
        for g in groups:
            if s.program in g.programs:
                if rng.random() < 0.05:  # a placement exam: exempt from the group
                    exemptions.setdefault(aid, set()).add(g.courses[0])
                else:
                    placements.setdefault(aid, {})[g.id] = FILL_BY_SEATS

    # demand per course (a group's demand split over its members by their planned share)
    demand: Counter = Counter()
    for aid, s in students.items():
        ex = exemptions.get(aid, set())
        for c in programs[s.program].core_courses:
            if c in ex:
                continue
            g = next((g for g in groups if c in g.courses), None)
            if g:
                if any(x in ex for x in g.courses):
                    continue
                demand[c] += share[c]
            else:
                demand[c] += 1

    def fixed(c: str, label: str, title: str, units: int, mini: str, meetings: list[Meeting], mx: int,
              room: tuple[str, int] | None = None, enrolled: int = 0) -> Section:
        """A section built by hand: a room of its own (booked), or the one given (a pool on purpose)."""
        name, seats = room or term.pick_room(mx, meetings, mini, smaller=False)
        if room:
            term.book(name, meetings, mini)
        sec = Section(c, label, title, units, mini, meetings, min(mx, seats), enrolled, name, seats, mx)
        term.sections[sec.key] = sec
        return sec

    # the pocket: B at 9:30 / 12:30, C at 11:00 / 2:00, D at 12:30 / 3:30, T at 9:30 / 11:00 (Mon/Wed), 100 seats each
    for c, slots in (("B", (1, 3)), ("C", (2, 4)), ("D", (3, 5)), ("T", (1, 2))):
        for label, slot in zip("AB", slots):
            fixed(pocket[c], label, f"Security {c}", 12, "F", [Meeting("MW", *SLOTS[slot])], 100)
    # the cross-listed pairs: the A sections in one room at one time; the tight pair's room is short of the two maxes
    # together (150 + 100 typed seats in 170), so the pool binds before either max
    for a, b, room, mt, mx in ((xa, xb, ("SYN 401", 170), [Meeting("MW", 840, 920)], (150, 100)),
                               (ya, yb, ("SYN 402", 200), [Meeting("TR", 660, 740)], (0, 0))):
        for c, m in zip((a, b), mx):
            title, units, mini = plan[c][0], plan[c][1], plan[c][2]
            total = math.ceil(demand[c] * plan[c][5])
            fixed(c, "A", title, units, mini, mt, m or math.ceil(total / 2), room)
            fixed(c, "B", title, units, mini, _meetings(rng, "P", 5 if mini == "F" else 6), math.ceil(total / 2))
    # the Friday seminar block: six 0-unit sections of six courses in the 150-seat hall at one time
    for c, prog in seminars.items():
        fixed(c, "A", f"{prog.title()} seminar", 0, "F", [Meeting("F", 720, 770)], PROGRAM_SIZES[prog], HALL)
    # the TBA offering
    term.sections[f"{tba} A"] = Section(tba, "A", plan[tba][0], 12, "F", [], 60, 0, "TBA", 0, 60)

    # every other course: sections from the demand
    done = {tba, xa, xb, ya, yb, *seminars, *pocket.values()}

    def make_section(c: str, k: int, n_sec: int, mx: int) -> Section:
        title, units, mini = plan[c][0], plan[c][1], plan[c][2]
        letter = chr(65 + k) if k < 26 else f"A{chr(65 + k - 26)}"
        sec_mini = ("1" if k < n_sec / 2 else "2") if mini == "M" else mini
        label = f"{letter}{sec_mini}" if mini == "M" else letter
        if "lab" in title:
            kind, slot = ("E", None) if k == 0 else ("P", 0)  # an evening section, then 8 AM ones
        elif c == odi:
            kind, slot = rng.choice([("P", None), ("P", None), ("P", None), ("F", None)])
        elif rng.random() < 0.1:
            kind, slot = "F", None
        elif rng.random() < 0.06:
            kind, slot = "E", None
        else:
            kind, slot = "P", None
        if kind == "P" and slot is None:
            slot = (k * 3 + rng.randrange(2)) % len(SLOTS)  # a course's sections avoid each other's slot
        meetings = _meetings(rng, kind, slot)
        room, seats = term.pick_room(mx, meetings, sec_mini, smaller=n_sec > 1 and rng.random() < 0.15)
        enrolled = 0
        if rng.random() < 0.2:
            enrolled = int(mx * rng.choice([0.1, 0.2, 0.3]))
        if rng.random() < 0.02:
            enrolled = mx + rng.randint(1, 4)  # the Master already filled it past its max
        sec = Section(c, label, title, units, sec_mini, meetings, min(mx, seats), enrolled, room, seats, mx)
        term.sections[sec.key] = sec
        return sec

    for c, (_title, _units, _mini, n_sec, _progs, factor, _e, size) in plan.items():
        if c in done:
            continue
        total = max(1, math.ceil(demand[c] * factor))
        if not n_sec:
            n_sec = max(2, math.ceil(total / size))
        base = math.ceil(total / n_sec)
        secs = []
        for k in range(n_sec):
            # the section's own max: uneven on purpose (a big and a small section of one course)
            mx = total if n_sec == 1 else max(5, int(base * rng.choice([0.8, 0.9, 1.0, 1.0, 1.1, 1.2])))
            secs.append(make_section(c, k, n_sec, mx))
        # the plan is honest about seats: the course's open seats (its limits less the prior enrollment, a section the
        # Master over-filled counting none) reach the planned total, by raising a max into its room's spare seats, else
        # by one more section. A plan under 1.0 stays short on purpose.
        while sum(max(0, x.capacity - x.enrolled) for x in secs) < total:
            spare = [x for x in secs if x.room_capacity > x.capacity and x.enrolled <= x.capacity]
            if spare:
                x = max(spare, key=lambda x: x.room_capacity - x.capacity)
                x.capacity = x.max_enrollment = min(x.room_capacity, x.capacity + total - sum(max(0, y.capacity - y.enrolled) for y in secs))
            else:
                secs.append(make_section(c, len(secs), n_sec + 1, base))
    return Dataset(sections=term.sections, students=students, programs=programs, exemptions=exemptions,
                   placements=placements, placement_groups=groups)


# ---- the figures ------------------------------------------------------------------------------------------------

def bucket(reason: str) -> str:
    if reason.startswith(FULL_REASON):
        return "no seat"
    if reason.startswith(NEEDS_CHOICE):
        return "choice needed"
    if reason.startswith(HELD_ALTERNATIVE):
        return "held alternative"
    if reason == STOPPED_REASON:
        return "stopped"
    if "no sections offered" in reason:
        return "no sections"
    if "fit around" in reason:
        return "mon-thu block"
    if "free now" in reason:
        return "free now (stale)"
    return "other"


def requests(ds: Dataset) -> int:
    n = 0
    for aid in ds.students:
        n += len(ds.required_courses(aid)) + len(ds.fill_by_seats(aid)) + len(ds.unresolved_placements(aid))
    return n


def measure(ds: Dataset, sch, settings: Settings, elapsed_ms: float, timings: dict) -> dict:
    summ = summarize(ds, sch, settings)
    rep = section_report(ds, sch)
    stu = student_report(ds, sch, settings)
    reasons = Counter(bucket(u.reason) for u in sch.unplaced)
    multi = sum(1 for u in sch.unplaced if bucket(u.reason) == "mon-thu block" and len(ds.sections_for(u.course)) >= 2)
    spreads = rep.groupby("course")["course_spread"].first()
    hist = Counter()
    for v in spreads:
        v = int(v)
        hist["0" if v == 0 else "1" if v == 1 else "2" if v == 2 else "3-5" if v <= 5 else "6-10" if v <= 10 else ">10"] += 1
    over = rep[rep["over_capacity"]]
    prior = sum(1 for r in over.itertuples() if ds.sections[f"{r.course} {r.section}"].enrolled > (r.capacity or 0))
    # the figure (Builder's decision 4, 2026-11-05): section events + room events, a room once however many sections
    # meet there; `over_max_rows_refused` is the rows a gate refuses (every member of an over-full room), the figure
    # before 2026-11-05, for the before / after
    secs, rooms = over_max_events(ds, sch)
    no_seat = Counter(u.course for u in sch.unplaced if bucket(u.reason) == "no seat")
    return {
        "students": len(ds.students),
        "requests": requests(ds),
        "placed": len(sch.assignments),
        "needs_attention": len(sch.unplaced),
        "needs_attention_reasons": dict(sorted(reasons.items())),
        "mon_thu_block_with_2plus_sections": multi,
        "no_seat_by_course": dict(no_seat.most_common(10)),
        "mon_thu_conflicts": len(hard_conflicts(ds, sch)),
        "friday_overlaps": len(friday_overlaps(ds, sch)),
        "tba_kept": len(unresolved_times(ds, sch)),
        "sections_over_max": summ.over_capacity_sections,
        "over_max_section_events": len(secs),
        "over_max_room_events": [f"{e.label} ({e.load} / {e.seats} seats)" for e in rooms],
        "over_max_rows_refused": int(rep["over_capacity"].sum()),
        "sections_over_max_prior_enrollment": prior,
        "max_section_spread": summ.max_section_spread,
        "spread_mean": round(float(spreads.mean()), 2),
        "spread_histogram": dict(sorted(hist.items(), key=lambda kv: ["0", "1", "2", "3-5", "6-10", ">10"].index(kv[0]))),
        "courses_spread_over_2": sorted(f"{c} ({int(v)})" for c, v in spreads.items() if v > 2),
        "students_with_long_days": summ.students_with_long_days,
        "long_days": int(stu["long_days"].sum()),
        "mean_mini_imbalance_units": summ.mean_mini_imbalance_units,
        "stopped_early": sch.stopped_early,
        "build_ms": round(elapsed_ms, 1),
        "stage_ms": timings,
    }


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--seed", type=int, default=7)
    # 2026-11-10: "Allow seats over the max" is gone (engine.Settings); the flag is still read so an old command line
    # runs, and changes nothing
    p.add_argument("--allow-over", action="store_true", help="ignored: the 'Allow seats over the max' switch is gone")
    p.add_argument("--json", help="write the figures to this file")
    p.add_argument("--rows", type=int, default=12, help="needs-attention rows to print")
    p.add_argument("--quiet", action="store_true")
    a = p.parse_args(argv)
    ds = build(a.seed)
    settings = Settings()
    timings: dict = {}
    t = time.perf_counter()
    sch = run(ds, settings, timings=timings)
    elapsed = (time.perf_counter() - t) * 1000
    out = measure(ds, sch, settings, elapsed, timings)
    text = json.dumps(out, indent=1)
    if a.json:
        Path(a.json).write_text(text + "\n")
    if not a.quiet:
        print(text)
        shown = [u for u in sch.unplaced if bucket(u.reason) != "no seat"] + [u for u in sch.unplaced if bucket(u.reason) == "no seat"]
        for u in shown[: a.rows]:
            print(f"- {u.andrew_id} {u.course}: {u.reason}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
