"""How even a course's sections should be, and how far they are from it (PR 3, 2026-11-10: balancing in the owner's
order). One module for the target, the gap and the reasons, read by the engine's balancing passes (engine._rebalance,
engine._shorten_days, the placement's fill cost), the section report (metrics.section_report), the move preview
(webapi.op_preview_move) and the run's warnings, so no two of them can disagree about what "even" means.

The owner's order (Parth, 2026-11-09/10): a room's seats at one moment are never passed (occupancy.Occupancy, the gates)
> the sections of a course are even > the section max is the planning target. Below the maxes a course splits by each
section's typed max (maxes 20 / 40 -> 10 / 20); past them, still by max, up to what each room lets its section reach.

* **Weight** (balance_weights): the typed Maximum Enrollment (Occupancy.own_max). A section with no max: the smaller of
  its course's average typed max and its room's seats; with neither, an equal share. `capacity` (the smaller of the max
  and the room) is not the weight: maxes 20 / 40 in rooms of 50 / 30 would split 20 / 30 by it, not 10 / 20.
* **Target** (targets), in two stages that meet at the switch-over, so nothing jumps:
  stage 1, up to the sum of the caps: weight x lambda, capped at min(typed max, the room's reach at that moment);
  stage 2, past it: weight x mu, held between that cap and the reach.
  The reach is the section's load plus the seats the seat rule leaves it (its room at the moment, a raised ceiling).
* **Untimed sections** (Parth, 2026-11-10): a section with no meeting time (the Master's DNM rows, or TBA, e.g. 95-796
  Z1) has no room and no time, so it joins its course's split like any section, by its typed max, never clashes and has
  no room ceiling: its reach has no end. Since 2026-11-20 only when the build may fill it (models.build_may_fill): a
  term that answered "no" to the TBA question leaves it out of the split, and a Z section (95-796 Z1 is one) is
  always left out, timed or not.
* **Move target** (move_targets): the target, but never below a section's fixed rows (prior enrollment, locked rows and
  the rows of students outside the rebuild, which nobody may move); the rest is spread by weight within reach. The
  engine moves toward it. The report shows the plain target.
* **Gap** (course_gap): deviation = load - target; the gap is the largest deviation less the smallest. A course is even
  when its gap is at most BALANCE_BAND (2). A raw "max - min <= 2" would break the 10 / 20 split by max.
* **Reasons** (uneven_reasons): for a course still above the band on the final schedule, the first of five plain
  sentences that holds, computed from (dataset, schedule) alone so a stored or reimported run reads the same thing.

Imports models, occupancy and validator only, so the engine and metrics can both import it.
"""
from __future__ import annotations

from collections.abc import Collection, Iterable, Mapping
from dataclasses import dataclass

from . import validator
from .models import Dataset, Schedule, Section, build_may_fill
from .occupancy import Occupancy, _room_of

# A course is even when its gap (largest deviation from target less the smallest) is at most this many seats. 2
# (the owner's "a difference of 1-2 is fine, never 40 / 2"; the Build page's "within 2 seats").
BALANCE_BAND = 2.0
# 2026-11-10 (PR 3): the meaning of "spread" a run's summary carries. 1: the largest |load - target| of one section,
# targets by `capacity` (until PR 3); 2: the gap from target, targets by typed max; 3 (2026-11-20): measure 2 read over
# the sections a build may fill (models.build_may_fill: never a Z section, and no class with no set time when the term
# answered "no"). History compares like with like, and marks a run of another measure as not comparable.
SPREAD_MEASURE = 3
_INF = float("inf")
_EPS = 1e-9


def untimed(sec: Section) -> bool:
    """No in-person meeting: no meeting times at all (a DNM row, or TBA). No room and no time, so no room ceiling and
    never a clash (Parth, 2026-11-10)."""
    return not sec.meetings


def _room_seats_of(sec: Section, occ: Occupancy | None) -> int:
    """The smallest known seats of the rooms the section meets in; 0 when none is known."""
    seats = []
    for m in sec.meetings:
        name = _room_of(sec, m)
        n = occ.room_seats.get(name, 0) if occ is not None and name else (m.room_capacity or sec.room_capacity)
        if n:
            seats.append(n)
    if not seats and sec.room_capacity and sec.meetings:
        seats.append(sec.room_capacity)
    return min(seats) if seats else 0


def typed_max(sec: Section, sections: Iterable[Section], occ: Occupancy | None) -> int:
    """The section's own max as the figure reads it (Occupancy.own_max: the typed Maximum Enrollment when the dataset
    records one, else the limit an older dataset carries); without an Occupancy, the typed max when any sibling has one."""
    if occ is not None:
        return occ.own_max.get(sec.key, 0)
    typed = any(s.max_enrollment > 0 for s in sections)
    return sec.max_enrollment if typed else sec.capacity


def balance_weights(sections: list[Section], occ: Occupancy | None = None) -> dict[str, float]:
    """Each section's share of its course, as a weight: its typed max; with no max, the smaller of the course's average
    typed max and the section's room seats (whichever is known); with neither, the average of the others' weights, or 1
    each when no section has one (an equal share)."""
    maxes = {s.key: float(typed_max(s, sections, occ)) for s in sections}
    known = [m for m in maxes.values() if m > 0]
    avg = sum(known) / len(known) if known else 0.0
    out: dict[str, float] = {}
    for s in sections:
        if maxes[s.key] > 0:
            out[s.key] = maxes[s.key]
            continue
        found = [x for x in (avg, float(_room_seats_of(s, occ))) if x > 0]
        out[s.key] = min(found) if found else 0.0
    have = [w for w in out.values() if w > 0]
    fill = sum(have) / len(have) if have else 1.0
    return {k: (w if w > 0 else fill) for k, w in out.items()}


def limits(sections: list[Section], load: Mapping[str, int], occ: Occupancy | None = None,
           reserve: Mapping[str, int] | None = None) -> tuple[dict[str, float], dict[str, float]]:
    """(cap, reach) per section: the reach is its load plus the seats the seat rule leaves it (a room at its tightest
    moment, a raised ceiling; no end without an Occupancy, or for an untimed section), cut to a placement-pass room
    reservation; the cap is min(typed max, reach), the reach alone with no max."""
    cap: dict[str, float] = {}
    reach: dict[str, float] = {}
    for x in sections:
        if occ is None or untimed(x):
            r = _INF
        else:
            left = occ.seats_left(load, x.key)
            r = _INF if left is None else float(load[x.key] + max(0, left))
            if reserve and x.key in reserve:
                r = min(r, float(max(load[x.key], reserve[x.key])))
        m = typed_max(x, sections, occ)
        reach[x.key] = r
        cap[x.key] = min(float(m), r) if m else r
    return cap, reach


def _clamp(v: float, lo: float, hi: float) -> float:
    return min(hi, max(lo, v))


def _split(total: float, w: Mapping[str, float], lo: Mapping[str, float], hi: Mapping[str, float]) -> dict[str, float]:
    """clamp(level * w, lo, hi) per key at the one level whose shares add up to `total` (exact: the sum is piecewise
    linear in the level, so the level is read off the segment between two breakpoints)."""
    keys = list(w)

    def at(level: float) -> float:
        return sum(_clamp(level * w[k], lo[k], hi[k]) for k in keys)

    if total <= at(0.0) + _EPS:
        return {k: lo[k] for k in keys}
    points = sorted({lo[k] / w[k] for k in keys} | {hi[k] / w[k] for k in keys if hi[k] != _INF})
    prev, f_prev = 0.0, at(0.0)
    level = None
    for p in points:
        f_p = at(p)
        if f_p >= total - _EPS:
            level = p if f_p - f_prev <= _EPS else prev + (total - f_prev) * (p - prev) / (f_p - f_prev)
            break
        prev, f_prev = p, f_p
    if level is None:  # past the last breakpoint: only the sections with no upper end still grow
        slope = sum(w[k] for k in keys if hi[k] == _INF and lo[k] / w[k] <= prev + _EPS)
        if slope <= 0:
            return {k: hi[k] for k in keys}
        level = prev + (total - f_prev) / slope
    return {k: _clamp(level * w[k], lo[k], hi[k]) for k in keys}


def targets(sections: list[Section], load: Mapping[str, int], occ: Occupancy | None = None,
            reserve: Mapping[str, int] | None = None, floor: Mapping[str, int] | None = None) -> dict[str, float]:
    """Each section's target load (the module docstring's two stages). With `floor` (move_targets) no section's target
    is below its floor and the rest is spread the same way."""
    if not sections:
        return {}
    w = balance_weights(sections, occ)
    cap, reach = limits(sections, load, occ, reserve)
    lo = {x.key: float(floor.get(x.key, 0)) if floor else 0.0 for x in sections}
    cap = {k: max(c, lo[k]) for k, c in cap.items()}
    reach = {k: max(r, cap[k]) for k, r in reach.items()}
    total = float(sum(load[x.key] for x in sections))
    if total <= sum(cap.values()) + _EPS:
        return _split(total, w, lo, cap)  # stage 1: by max, each capped at what it can hold under its max
    return _split(total, w, cap, reach)  # stage 2: past the caps, still by max, up to each room's reach


def move_targets(sections: list[Section], load: Mapping[str, int], occ: Occupancy | None,
                 fixed: Mapping[str, int]) -> dict[str, float]:
    """The target the engine moves toward: never below a section's fixed rows (`fixed`: prior enrollment, locked rows,
    rows of students outside the rebuild), the rest spread by weight within reach. Max 40 each, 60 students, A with 30
    locked, B 20 free, C 10: A's target is 30 and B / C share the other 30 (15 / 15), so B gives C five."""
    return targets(sections, load, occ, floor=fixed)


def course_gap(load: Mapping[str, int | float], target: Mapping[str, float], keys: Iterable[str]) -> float:
    """The largest deviation from target (load - target) less the smallest: 0 when every section is as far from its
    share as the others, whatever the shares are (10 / 20 against 10 / 20 is 0, not 10)."""
    devs = [load[k] - target[k] for k in keys]
    return max(devs) - min(devs) if devs else 0.0


def even(gap: float) -> bool:
    return gap <= BALANCE_BAND + _EPS


# ---------- why a course is still uneven ----------------------------------------------------------------------------

LOCKED_FLOOR = "locked_floor"
ROOM_FULL = "room_full"
HOLDERS_CLASH = "holders_clash"
NEEDS_CHAIN = "needs_chain"
STOPPED = "stopped"
MOVABLE = "movable"


@dataclass(frozen=True)
class Uneven:
    """One course above the band on a schedule: its gap from the report's target, the reason code (an internal test key)
    and the sentence Erin reads in the section report's note."""
    course: str
    gap: float
    code: str
    sentence: str


def fixed_loads(ds: Dataset, sch: Schedule, outside: Collection[tuple[str, str]] = ()) -> dict[str, int]:
    """section key -> the rows nobody may move: prior enrollment, the locked rows, and `outside` (the rows of students a
    rebuild left as they were; a stored run read back does not know them, and counts its locked rows only)."""
    out = {k: s.enrolled for k, s in ds.sections.items()}
    for pair, key in sch.assignments.items():
        if key in out and (pair in sch.locked or pair in outside):
            out[key] += 1
    return out


def _movable_holders(sch: Schedule, key: str, course: str, outside: Collection[tuple[str, str]]) -> list[str]:
    return sorted(a for (a, c), k in sch.assignments.items()
                  if c == course and k == key and (a, c) not in sch.locked and (a, c) not in outside)


def balance_seat(occ: Occupancy, load: Mapping[str, int], sec: Section, target: Mapping[str, float]) -> bool:
    """A balancing move may put one more student in `sec`: a seat under its max; or, when its target is past the max, a
    seat its room has at that moment (never past the room); or, untimed, past the max on evenness alone (no room)."""
    if validator.has_seat(occ, load, sec.key) and validator.within_max(occ, load, sec.key):
        return True
    if untimed(sec):
        own = occ.own_max.get(sec.key, 0) or sec.capacity
        return target[sec.key] > own + _EPS
    return validator.has_seat(occ, load, sec.key) and target[sec.key] > sec.capacity + _EPS


def _names(secs: list[Section]) -> str:
    """"70-700 A", "70-700 A and B", "70-700 A, B and C": one course's sections by key, the course said once."""
    letters = [s.section for s in secs]
    head = f"{secs[0].course} " if secs else ""
    return head + (letters[0] if len(letters) == 1 else f"{', '.join(letters[:-1])} and {letters[-1]}")


def uneven_reasons(ds: Dataset, sch: Schedule, occ: Occupancy | None = None, loads: Mapping[str, int] | None = None,
                   target_occ: Occupancy | None = None,
                   outside: Collection[tuple[str, str]] = (), place_tba: bool = True) -> dict[str, Uneven]:
    """course -> why it is still above the band, for every course whose gap from the report's target is more than
    BALANCE_BAND on this schedule. The first check that holds is the reason:
      1. the fixed rows alone keep it uneven (its gap against the move target is within the band);
      2. the low section's room has no seat at that time;
      3. every student who could move out of the fullest section(s) has a Monday-to-Thursday class at the time of every
         low section with a seat;
      4. no single move evens it out (one would need a chain of moves, or a seat another course holds);
      5. the build reached its time limit (a single move exists, but the time limit cut the balancing step; any stage
         named in stopped_early counts, as the first stage to stop is the one named);
    and, for a schedule the engine did not balance last (a hand move in Review, a build with balancing off), a single
    move that would help is said as such rather than blamed on anything above.
    `target_occ` is the seat rule as the build applied it (metrics.target_occupancy: the build's room raises), read for
    the reach past the max and the low section's seat; `occ` (the plain rule) when not given. `place_tba` (2026-11-20):
    the run's answer to the TBA question; with False a section with no set time is left out of its course's split
    (models.build_may_fill), as the build left it out."""
    occ = occ or Occupancy(ds)
    target_occ = target_occ or occ
    if loads is None:
        loads = validator.section_loads(ds, sch)
    fixed = fixed_loads(ds, sch, outside)
    placed: dict[str, list[Section]] = {}
    for (aid, _c), key in sch.assignments.items():
        placed.setdefault(aid, []).append(ds.sections[key])
    out: dict[str, Uneven] = {}
    for course, secs in ds.courses().items():
        secs = [s for s in secs if build_may_fill(s, place_tba)]
        if len(secs) < 2:
            continue
        keys = [s.key for s in secs]
        plain = targets(secs, loads, target_occ)
        gap = course_gap(loads, plain, keys)
        if even(gap):
            continue
        move = targets(secs, loads, target_occ, floor=fixed)
        if even(course_gap(loads, move, keys)):
            out[course] = Uneven(course, gap, LOCKED_FLOOR,
                                 "Set by the Master sheet: the rows nobody may move (locked rows, seats taken before "
                                 "this run, students outside this build) alone keep it uneven.")
            continue
        dev = {k: loads[k] - move[k] for k in keys}
        top, bottom = max(dev.values()), min(dev.values())
        high = [s for s in secs if dev[s.key] >= top - _EPS]
        low = [s for s in secs if dev[s.key] <= bottom + _EPS]
        open_low = [s for s in low if balance_seat(target_occ, loads, s, move)]  # the build's gate: its room raises
        if not open_low:
            names = ", ".join(s.key for s in low)
            out[course] = Uneven(course, gap, ROOM_FULL,
                                 f"The low section's room is full at that time ({names}).")
            continue
        holders = [(a, h) for h in high for a in _movable_holders(sch, h.key, course, outside)]

        def fits(aid: str, to: Section) -> bool:
            mine = [x for x in placed.get(aid, []) if x.course != course]
            return not validator.clashing(to, {x.course: x for x in mine})

        single = any(fits(a, lo) for a, _h in holders for lo in open_low)
        if holders and not single:
            # what was checked, said as such: the students of the fullest section(s) against every low section with a
            # seat (the engine also tries pairs between middle sections, which this does not claim to cover)
            out[course] = Uneven(course, gap, HOLDERS_CLASH,
                                 f"Every student who could leave {_names(high)} has a Mon-Thu class at the time of "
                                 f"{_names(open_low)}.")
        elif not single:
            out[course] = Uneven(course, gap, NEEDS_CHAIN, "No single move evens this out.")
        elif sch.stopped_early is not None:
            # the build reached its time limit: the stage that reached it first is the one named (an earlier stage
            # may have, and balancing then ran out in its own time too), so any stop explains a move left unmade
            out[course] = Uneven(course, gap, STOPPED, "The build reached its time limit before balancing finished.")
        else:  # a schedule the engine did not balance last (a hand move in Review, or a build with balancing off)
            out[course] = Uneven(course, gap, MOVABLE,
                                 "One move would even this out: build again, or move a student in Review.")
    return out


# 2026-11-19 (review of #140): the words the run's one line counts each reason code under (uneven_summary). Fixed per
# code, never the sentence: the clash sentence names its sections, so every course was a group of its own and 46 of
# them made a line past the 4,000 characters a warning keeps (warning-collapse.ts WARNING_MAX_CHARS).
_SUMMARY_LABEL = {
    LOCKED_FLOOR: "Set by the Master sheet",
    ROOM_FULL: "The low section's room is full at that time",
    HOLDERS_CLASH: "Students' Mon-Thu classes at the low section's time",
    NEEDS_CHAIN: "No single move evens this out",
    STOPPED: "The build reached its time limit before balancing finished",
    MOVABLE: "One move would even this out",
}


def uneven_summary(reasons: Mapping[str, Uneven]) -> str | None:
    """The run's one line: "3 courses uneven, all explained (Set by the Master sheet: 2; ...)"; None when every course
    is even. The courses are counted by reason code, each under its fixed words (_SUMMARY_LABEL), so the line stays
    short however many courses there are."""
    if not reasons:
        return None
    counts: dict[str, int] = {}
    for u in reasons.values():
        head = _SUMMARY_LABEL.get(u.code) or u.sentence.split(":")[0].split(" (")[0].rstrip(".")
        counts[head] = counts.get(head, 0) + 1
    n = len(reasons)
    parts = "; ".join(f"{h}: {c}" for h, c in counts.items())
    return (f"{n} course{'s' if n != 1 else ''} uneven, all explained ({parts}). The section report's note says why "
            "for each.")
