"""The scheduling engine.

It works the way the scheduling office works by hand, but over every student at once:

0. **Rooms first** (the owner's rules, Parth; room_moves.py; PR 4b-1, 2026-11-11). The engine never moves a room on
   its own. Erin's saved room decisions (`decisions`) are applied first, each only while its meeting still matches
   the files and its target still fits (room_moves.apply_decisions); the dataset with them in is
   Schedule.moved_dataset (the one passed in is never changed). Then the rooms the office's own rows (kept locked rows
   plus prior enrollment) put past their seats are RECOMMENDED a move (room_moves.recommend, a simulation that changes
   nothing): Schedule.room_recommendations, said in the run's warnings. The Build page asks the same of
   webapi.op_room_check before a build and offers them pre-picked for Erin to accept.
1. **Hardest courses first.** Courses with the fewest sections (e.g. a single
   8 AM CS section, Intro to AI with 3) are placed before flexible ones (ODI).
2. **Most-constrained students first** within each course.
3. Each student gets the **conflict-free** section with the lowest soft cost:
   section loads in proportion to their typed max (a section with twice the max
   takes twice the students; balance.balance_weights for a section with none),
   2+2 mini balance, no very long days, and no stacking on the same days.
4. If no section fits, a **repair** step moves one of the student's earlier
   (unlocked) courses to another section — or, for an "either, fill by seats"
   pick, to another course of its group — to make room. From the second pass on
   the repair has a bounded second level: when a blocker's alternates all clash
   with one more of the student's courses, that course moves first.
5. A **rebalance** pass then evens each course out (PR 3, 2026-11-10; balance.py holds the rule): the targets split
   a course by typed max, capped at what each room lets its section reach, and past the maxes still by max up to the
   rooms; the engine moves toward them, never below a section's fixed rows (locked rows, prior enrollment, the rows of
   students outside the rebuild), until the course's gap (largest deviation from target less the smallest) is at most
   2. The owner's order: no room past its seats at a moment, then as even as possible, then the max as the planning
   target. Soft costs pick WHICH student moves (one that adds no long day first, then the cheapest), never WHETHER a
   move happens; a student moved against a conflict-sheet "avoid if" note or into a Friday overlap is flagged
   (Schedule.balance_flags). A section with no meeting time (DNM / TBA) joins the split like any other, with no room
   ceiling. It runs once more after the leftovers' retry, in time set aside for it (BALANCE_RESERVE_S).
6. Long days are shortened: a student moves to a sibling section with a free seat when that shortens their day and
   does not widen the course's gap above the band (nor push it past the band), and compatible section swaps between
   two students shorten days without changing section loads.
7. **The fire limit, narrowed** (the owner, 2026-11-20). Past a room's seats a build keeps only the Master sheet's own
   placements and rows a person saved with that room confirmed (`keep_past_room`: room_keep.protected_pairs). Any
   other locked row of a student the build covers that sits in a room past its seats is moved to another section of
   its course with space, at a time the student is free, never past a room and never into a section the build may not
   fill, and kept locked there; else it is left for a person with FIRE_REASON. Students outside the build's programs
   and prior enrollment are never moved. The build never adds a new student past a room. It runs on the kept rows,
   once the decisions are applied and before anyone is placed: a room past its seats at a moment is brought back to
   them, or to what the protected rows alone hold there, one student at a time, from the section furthest past its own
   max first, within it a student who has another section of the course with space at a time they are free first
   (transferred there and kept LOCKED), then by Andrew ID (taken out and released into the demand like a released lock,
   so the choice groups and the placement see it). A room left past its seats by protected rows, students outside the
   build's programs or prior enrollment stays as it is: Schedule.room_flags lists it, the run's notes name it
   (webapi.kept_over_note) and it shows as OVER ROOM. A room left past its seats by students outside the build's
   programs is also reported (Schedule.fire_outside). Everyone moved or left out is listed (Schedule.fire_limit) and
   the run's warnings tell the admin (webapi.fire_limit_note).

A room several courses meet in at one moment is shared by need during the placement pass
(_pool_reservations): the course placed first cannot take the whole room and leave the next
one "no seat" rows while its own students sit in it.

Capacity (the owner's rule, 2026-11-09; docs/HANDOFF.md "The capacity rule"): the section max is the planning and
even-fill target, and a room's seats limit how many students are in it at the same moment. Every chooser takes a
conflict-free seat under a max first; once a section is full, a student with no such seat may sit in it up to its
room's seats (Occupancy.raise_to_room), never past the room, and a room shared by several sections at one moment holds
no more than its seats in all (occupancy.Occupancy). A student whose course has no seat left in any section they can
take goes to needs-attention with a reason that names each full section. There is no switch past the room: the
"Allow seats over the max" setting and its last resort (a seat past the max AND past the room) were removed on
2026-11-10 (Set B seated 90-777 A1 at 58 in HBH 1202's 50 seats with it on). Past the max up to the room is the
default, so the switch had nothing left to allow but the room, which no setting may pass. An old client or a stored
term may still send ``allow_over_capacity``; Settings.from_dict and webapi.settings_from_json ignore it.

A "course A or course B" group nobody settled takes the first course of its cell (2026-11-20, the owner;
models.Dataset.required_courses): no pick is waited for. A student exempt from a course of a multi-course cell under
the saved answer "just the named course" is spread over the cell's other courses (fill_by_seats, _evenest; with the
preferences setting on, their preferred course first, _preferred), never into the seat another student waiting needs
while another pick leaves it (_Waiting, review 2026-11-21). One course per requirement, never two. A course the
spread gives that also sits in another, undecided cell of the student stands in for that cell's first course only once
it is placed: a student the build could not place in it takes the cell's own first course after the leftovers' retry,
or is listed for it (_settled_defaults, _fall_back; review 2026-11-21, round 3). The same holds between two cells a
student is spread over: a cell another request of theirs is sure to give a course of is not asked for on its own, so
the student is asked for a course once, counted once and listed once; options only that cell has are tried after the
retry when the student holds no course of it (_spread_cells, _spread_fall_back; round 4). A course held back that way
is skipped for everything else of the student that owes it, so the build's last step lists every requirement that
ended with no course and no row (UNMET, _list_unmet; review 2026-11-22): nothing is placed for it, a person decides.
The row's reason states what is known for certain and gives no advice (unmet_reason; round 2).

A build has a time limit (round 10, L1): given a ``deadline``, each stage checks the clock as it goes. Out of time
while placing, the requests not yet placed are listed as unplaced with STOPPED_REASON; out of time in a later stage,
the valid schedule so far is kept as it is. Either way the result names the stage in ``stopped_early``.
"""
from __future__ import annotations

import random
import time
from collections.abc import Callable, Collection
from dataclasses import asdict, dataclass, field, replace

from . import validator
from .balance import BALANCE_BAND, balance_seat, balance_weights, course_gap, even, move_targets, targets
from .limits import check_workload
from .models import (NEEDS_CHOICE, NEITHER_REASON, Z_ONLY, Dataset, PlacementGroup, Schedule, Section,  # noqa: F401
                     Unplaced, and_join, build_may_fill, z_only_reason)
from .occupancy import Occupancy, _room_of
from .preferences import WISH_COST, wished_sections
from .room_moves import (Decision, DecisionStatus, RoomPlan, _Rooms, over_moments, own_max, recommend, room_flags,
                         room_table, when_words, with_sheet_seats)

# Round 10 (L1): what a build that reached its time limit says, on the rows it never got to and in its warnings. No
# seconds: the limit is the server's (limits.ENGINE_BUDGET_S). A version with STOPPED_REASON rows can't be marked
# final (src/lib/final-check.ts, STOPPED_PREFIX).
STOPPED_REASON = "not placed: the build stopped at the time limit"
# 2026-11-05 (the owner's rule): how a needs-attention row starts when a seat, not a time, is what is missing: every
# section the student could take is at its limit (the smaller of the typed max and the room's seats, or the room's
# pooled seats). The row then names each section with its numbers. Retried like any other row: a seat may open later.
FULL_REASON = "no seat"
# 2026-11-11 (the fire limit, Parth; narrowed 2026-11-20, step 7): the end of the reason on a row the build left out of a
# room its unprotected locked rows put past its seats ("no seat: HBH A301 is full on F 11:00AM-12:20PM in Mini 1 (150 seats); the room can't be overfilled").
FIRE_REASON = "the room can't be overfilled"
# 2026-11-20 (the owner, 2026-11-19 late: the TBA question). The end of the reason on a row whose course has sections
# but none with a set time, when the term answered "no" to "place students in classes with no set time?". The row reads
# "<course> has no set time this term, and ...": it never names the student, so Needs attention shows one line per
# course (problems.ts groups by course and reason). TS twin: section-kind.ts TBA_LEFT_OUT.
TBA_LEFT_OUT = "has no set time this term, and this build does not place students in classes with no time"
NOT_OFFERED = "no sections offered this term"
# A Friday overlap is permitted (models.PERMITTED_OVERLAP_DAYS) but still avoided when another section fits as well:
# the soft cost of each one, about one long-day hour's worth, never a reason to leave a course unplaced.
FRIDAY_OVERLAP_COST = 5.0
# BALANCE_BAND (balance.py, imported above): a course is even when its gap from target is at most 2 seats. Until PR 3
# (2026-11-10) it was a band around each section's own target, so two sections could end 4 apart.
# PR 3 (2026-11-10, the brief's item 5): the seconds of a build's time limit set aside for balancing. Every other stage
# stops this long before the deadline; balancing (stage "balance") runs to the deadline itself, so a build that reached
# its limit while placing or improving still evens its courses out (before, every later check failed at once). Each
# balancing pass is cheap (well under a second on Set B).
BALANCE_RESERVE_S = 3.0
# 2026-11-19 (review of #140): the most times one balancing pass sweeps the courses. A pass stops at the first sweep
# that moves nobody (on Set B the first one); the cap is for a chain of courses sharing rooms, each waiting for the
# next to free a seat, and a build runs two passes.
BALANCE_SWEEPS = 5
# Candidate pairs the long-day swap search (_shorten_days) may check in one build, so a dense term cannot search
# forever; the budget ends the swapping, never the cheaper move rounds. Second pass (2026-11-05): 300,000, three times
# the first pass's, each check 40% cheaper (a partner's quality is cached), and no student may spend more than
# SWAP_CHECKS_PER_STUDENT of it, so the budget reaches every long-day student instead of the first few dozen (on the
# 3,765-student synthetic term 100,000 checks were spent on about 25 students). A build with a deadline stops the
# search at the deadline anyway.
SWAP_CHECKS = 300_000
SWAP_CHECKS_PER_STUDENT = 600  # 388 long-day students on that term against 499 with no cap, at the same budget
STOPPED_WARNING = ("The build stopped at the time limit; this is the best schedule so far. "
                   "Build again with fewer programs to finish.")


@dataclass
class Settings:
    # per seat ahead of the emptiest sibling, each measured against its typed max: ranks the FIRST placement only. Since
    # PR 3 (2026-11-10) it no longer vetoes a balancing move (evenness ranks above every soft cost)
    weight_balance: float = 10.0
    # per seat past a section's max: ranks the hand-move suggestions past the max (webapi.op_preview_move, a seat a
    # person confirms). The build never offers a seat with no room left, so its own choices never read it.
    weight_over_capacity: float = 60.0
    weight_mini: float = 3.0  # per 6 units of mini-1 / mini-2 imbalance
    weight_long_day: float = 4.0  # per hour a day runs past max_day_span
    max_day_span_minutes: int = 8 * 60  # 9:30-6:30 is 9h -> penalised
    weight_day_stack: float = 1.0  # discourages piling classes on the same days
    weight_avoid_if: float = 12.0  # conflict-sheet "avoid X if in Y" notes (soft only)
    rebalance: bool = True
    # 2026-11-20 (the owner, 2026-11-19 late): the term's answer to "place students in classes with no set time (TBA)?".
    # True: the behaviour before 2026-11-20. False: the build puts nobody new in a section with no meeting time
    # (models.build_may_fill); kept rows there stay, and each request left out is listed under needs attention with
    # TBA_LEFT_OUT. 2026-11-20 external review: the build never relies on this dataclass default — op_schedule forces an
    # absent wire value to False (exclude). True stays only the engine-level / display-neutral default, so every
    # Settings() in the tests and helpers (Set B runs included) is unchanged.
    place_tba: bool = True
    # 2026-11-20 (the build plan 4): the term's "Use students' preferred courses when nothing else decides". False until
    # Erin confirms the rule. The course pick is written by the app before the engine (preferences.apply_preferences /
    # src/lib/preferences.ts); here a preferred section, a soft wish (_State.wishes, WISH_COST in _State.cost), and
    # (review, 2026-11-21) the preferred course tried first for a student moved off an exempt course (_preferred).
    use_preferences: bool = False
    # 2026-11-09 (the owner's rule; module docstring): the max is the planning target and the room's seats at a moment
    # the limit; a student with no seat left in any section of a course they can take is listed under needs-attention
    # with the full sections named. The old `allow_over_capacity` switch is gone (2026-11-10): from_dict drops it.
    seed: int = 7

    def to_dict(self) -> dict:
        return asdict(self)

    @classmethod
    def from_dict(cls, d: dict) -> "Settings":
        d = dict(d)
        return cls(**{k: v for k, v in d.items() if k in cls.__dataclass_fields__})


@dataclass
class _State:
    ds: Dataset
    settings: Settings
    schedule: Schedule
    placed: dict[str, dict[str, Section]] = field(default_factory=dict)  # andrew -> course -> section
    load: dict[str, int] = field(default_factory=dict)  # section key -> enrolled + assigned
    # "either, fill by seats": (andrew, course tried first) -> the other options to try before giving up
    alternatives: dict[tuple[str, str], list[str]] = field(default_factory=dict)
    # review (2026-11-21): (andrew, course) for every option of a first-only student's even spread (group state
    # "remaining"): past the maxes their seats go to the option least past its max first (_place_any), so the spread
    # stays even once every remaining course is at its max
    even_spread: set[tuple[str, str]] = field(default_factory=set)
    # round 10 (L1): when the build must stop (a time on `clock`; None: no limit), and the stage that reached it first
    deadline: float | None = None
    clock: Callable[[], float] = time.perf_counter
    stopped: str | None = None
    # issue #114: the seat rule (own max AND the pooled limit of a shared room), built once from the dataset
    occ: Occupancy = field(init=False)
    # second pass (2026-11-05, finding b): section key -> the most it may hold during the placement pass, its share of
    # a shared room's open seats (_pool_reservations); empty from the second pass on
    reserve: dict[str, int] = field(default_factory=dict)
    # second pass (finding 4): whether a repair may move a second course of the student (_second_level); off during the
    # placement pass (a student it fails is retried in the second pass with it on), so the pass stays quick
    deep_repair: bool = False
    # effective_seats per section key between two changes of the loads (a pool binding is read per sibling per cost,
    # so one placement re-read it hundreds of times); cleared by add / remove
    seat_cache: dict[str, int] = field(default_factory=dict)
    # PR 3 (2026-11-10): section key -> the rows nobody may move (prior enrollment, kept locked rows, the rows of
    # students outside the rebuild): the floor of each move target (balance.move_targets). Set once the kept rows are in.
    fixed: dict[str, int] = field(default_factory=dict)
    # course -> its sections' balance weights (balance.balance_weights; they read the dataset only)
    weights: dict[str, dict[str, float]] = field(default_factory=dict)
    # PR 3 (the brief's item 5): seconds before the deadline every stage but "balance" stops (BALANCE_RESERVE_S)
    reserve_s: float = 0.0
    # PR 3: (andrew, course) -> the section the student held before a balancing pass first moved them; the flags are
    # read from it once the schedule is final (_flag_balance_moves)
    balance_origin: dict[tuple[str, str], str] = field(default_factory=dict)
    # 2026-11-11 (the fire limit): (andrew, course) rows the build leaves out and never retries: a row the fire limit took
    # out while the files ask for another course of its choice group (engine.run)
    hold: set[tuple[str, str]] = field(default_factory=set)
    # (andrew, course) rows the fire limit took out and released into the demand: an untimed section takes one only
    # while under its own max (_best_section), the rule the fire limit's own transfers follow (_fire_target_ok)
    fire_rows: set[tuple[str, str]] = field(default_factory=set)
    # round 7 (review, 2026-11-22): (andrew, course) -> each (kind, what it names) of the HELD_ALTERNATIVE rows this
    # build writes there (_held_row): "held" (held_alternative_reason) and "fire" (fire_held_reason) name the locked
    # section held, "released" (released_alternative_reason) the course the files give. One course can have two (a
    # required course held back and a fire limit row of it), so a row is matched by its words (_held_entry). Their
    # words are settled on the build's end state (_settle_held_rows), and _list_unmet reads which requirement each is about
    held_rows: dict[tuple[str, str], list[tuple[str, str]]] = field(default_factory=dict)
    # round 8 (review, 2026-11-23): andrew -> (course, reason) of each released row _settle_held_rows made the own row of
    # a requirement with no course (_released_words): _list_unmet reads it as about that requirement only, as a row its
    # second pass writes, so a requirement it is not about still gets a row of its own
    req_rows: dict[str, set[tuple[str, str]]] = field(default_factory=dict)
    # 2026-11-20 (the build plan 4): (andrew, course) -> the section the student prefers (preferences.wished_sections),
    # only with Settings.use_preferences on: every other section of that course costs WISH_COST more. A soft wish: the
    # choosers only ever offer sections with a seat, no clash and that the build may fill, and balancing still keeps
    # every course within the band.
    wishes: dict[tuple[str, str], str] = field(default_factory=dict)
    # QUESTIONS.md 2-5 (2026-11-23): andrew id -> the either-or sets that apply to them (Dataset.sets_for, the sets
    # Mark final reads), read once per student by _doubled_by
    cells: dict[str, list[PlacementGroup]] = field(default_factory=dict)

    def __post_init__(self) -> None:
        self.occ = Occupancy(self.ds)

    def options(self, course: str) -> list[Section]:
        """The course's sections the build may put a new student in (models.build_may_fill), a new list each call.
        Every chooser reads this, never ds.sections_for: a Z section is never in it, and with the term's TBA answer
        "no" neither is a section with no set time. The kept rows are added from ds.sections, so they stay where they
        are."""
        place_tba = self.settings.place_tba
        return [x for x in self.ds.sections_for(course) if build_may_fill(x, place_tba)]

    def offered_courses(self) -> dict[str, list[Section]]:
        """ds.courses() with each course's list cut to options (a course with none keeps an empty list)."""
        place_tba = self.settings.place_tba
        return {c: [x for x in secs if build_may_fill(x, place_tba)] for c, secs in self.ds.courses().items()}

    def out_of_time(self, stage: str) -> bool:
        """Round 10 (L1): True once the deadline has passed. The first stage to find that is kept in `stopped`; from
        then on every check is True without reading the clock, so each later stage ends at once.

        PR 3 (2026-11-10): every stage but "balance" stops `reserve_s` before the deadline, and "balance" reads the
        deadline itself whatever stopped before it, so the time set aside for balancing is there at the end. A stop in
        balancing is named "balance" only when nothing stopped earlier."""
        if self.deadline is None:
            return False
        if stage == "balance":
            if self.clock() < self.deadline:
                return False
            self.stopped = self.stopped or stage
            return True
        if self.stopped is not None:
            return True
        if self.clock() < self.deadline - self.reserve_s:
            return False
        self.stopped = stage
        return True

    def add(self, aid: str, sec: Section) -> Section | None:
        """Seat the student in `sec`. One section a course: when the student holds sec.course already, `sec` takes that
        seat's place and the section it replaced gives its seat back. Returns that section, None when the course is new
        to the student, so a repair's rollback can put it back as it was (_undo).

        Round 7 (review, 2026-11-22): the replaced section kept its load before, so a repair that worked with a switch
        onto a course the student held left a seat counted for nobody, and that seat said no to other students (a
        section with 1 of 2 seats taken read "C full (2 / 2)"). Now every load is the seats really taken: prior
        enrollment plus the students placed there."""
        mine = self.placed.setdefault(aid, {})
        before = mine.get(sec.course)
        mine[sec.course] = sec
        self.schedule.assignments[(aid, sec.course)] = sec.key
        if before is not None:
            self.load[before.key] -= 1
        self.load[sec.key] += 1
        self.seat_cache.clear()
        return before

    def restore(self, aid: str, sec: Section) -> None:
        """Round 6 (review, 2026-11-22): put back a seat an add() replaced. `sec` is the student's section of its course
        again, in the same spot when another section of the course holds it now, and it takes its seat again (round 7:
        the add gave it back). The caller gives back the seat of a section that holds the course now (_undo). Only a
        repair's rollback calls it (_undo, _second_level)."""
        self.placed.setdefault(aid, {})[sec.course] = sec
        self.schedule.assignments[(aid, sec.course)] = sec.key
        self.load[sec.key] += 1
        self.seat_cache.clear()

    def remove(self, aid: str, course: str) -> Section:
        sec = self.placed[aid].pop(course)
        del self.schedule.assignments[(aid, course)]
        self.load[sec.key] -= 1
        self.seat_cache.clear()
        return sec

    def is_locked(self, aid: str, course: str) -> bool:
        return validator.locked(self.schedule, aid, course)

    def conflicts(self, aid: str, sec: Section, ignore: set[str] = frozenset()) -> list[Section]:
        return validator.clashing(sec, self.placed.get(aid, {}), ignore)

    # ---- soft cost -------------------------------------------------------
    def cost(self, aid: str, sec: Section, ignore: set[str] = frozenset(), include_balance=True) -> float:
        s = self.settings
        total = 0.0
        if include_balance:
            siblings = self.options(sec.course) or [sec]
            total += s.weight_balance * _balance_gap(self, sec, siblings)
            # no over-capacity term (2026-11-10): every section the choosers cost has a seat (_best_section's pool is
            # sections with room), so the "Allow seats over the max" ranking it held could no longer be reached
        mine = [x for c, x in self.placed.get(aid, {}).items() if c not in ignore and c != sec.course]
        total += _personal_cost(mine + [sec], s) - _personal_cost(mine, s)
        total += FRIDAY_OVERLAP_COST * sum(1 for x in mine if validator.friday_overlap(sec, x))
        total += _soft_constraint_cost(self, aid, sec)
        want = self.wishes.get((aid, sec.course)) if self.wishes else None
        if want and want != sec.key:
            total += WISH_COST
        return total


def _soft_constraint_cost(st: "_State", aid: str, sec: Section) -> float:
    """Nudge away from 'avoid X if in Y' notes. Never makes a seat infeasible."""
    constraints = getattr(st.ds, "soft_constraints", None) or []
    if not constraints:
        return 0.0
    key = sec.key
    student = st.ds.students.get(aid)
    required = set(st.ds.required_courses(aid)) if student else set()
    placed = set(st.placed.get(aid, {}))
    chosen = set((st.ds.placements.get(aid) or {}).values())
    held = required | placed | chosen
    cost = 0.0
    for sc in constraints:
        if sc.kind != "avoid_if":
            continue
        if sc.programs and student and student.program not in sc.programs:
            continue
        if key not in sc.avoid_sections and f"{sec.course} {sec.section}" not in sc.avoid_sections:
            continue
        if held & set(sc.if_courses):
            cost += st.settings.weight_avoid_if
    return cost


def _personal_cost(sections: list[Section], s: Settings) -> float:
    """Soft cost of one student's timetable (mini balance, long days, stacking)."""
    m1 = sum(x.units if x.mini == "1" else x.units / 2 if x.mini == "F" else 0 for x in sections)
    m2 = sum(x.units if x.mini == "2" else x.units / 2 if x.mini == "F" else 0 for x in sections)
    cost = s.weight_mini * abs(m1 - m2) / 6
    for mini in ("1", "2"):
        spans: dict[str, list[int]] = {}
        per_day: dict[str, int] = {}
        for x in sections:
            if mini not in x.minis():
                continue
            for m in x.meetings:
                for d in m.days:
                    lo_hi = spans.setdefault(d, [m.start, m.end])
                    lo_hi[0], lo_hi[1] = min(lo_hi[0], m.start), max(lo_hi[1], m.end)
                    per_day[d] = per_day.get(d, 0) + 1
        for lo, hi in spans.values():
            over = hi - lo - s.max_day_span_minutes
            if over > 0:
                cost += s.weight_long_day * over / 60
        cost += s.weight_day_stack * sum(n * n for n in per_day.values()) / 2
    return cost


def effective_seats(occ: Occupancy, load: dict[str, int], sec: Section, reserve: dict[str, int] | None = None) -> int:
    """The seats a section can really fill in this state (second engine pass, 2026-11-05, finding a): its own max, cut
    to its load plus what its room leaves it when the room's pooled seats are the side that binds (occupancy.binding),
    and during the placement pass to its reserved share of a shared room (_pool_reservations). A section whose pool
    another course has filled counts the seats it holds, not the max it was typed with, so the seats-proportional
    targets (proportional_targets) and the report's spread measure imbalance the engine could remove, not a room's
    pooled limit (two 58-seat sections, one in a full 150-seat pool, read 58 / 3 as spread 28 before). The own max
    alone when it is the side that binds (load + seats left = the max); 0 when the section has no max."""
    if not sec.capacity:
        return 0
    left = occ.seats_left(load, sec.key)
    seats = sec.capacity if left is None else min(sec.capacity, load[sec.key] + max(0, left))
    if reserve and sec.key in reserve:
        seats = min(seats, max(load[sec.key], reserve[sec.key]))
    return seats


def _seats(st: _State, sec: Section) -> int:
    """effective_seats for the engine's own state, cached until the loads change (_State.seat_cache)."""
    seats = st.seat_cache.get(sec.key)
    if seats is None:
        seats = st.seat_cache[sec.key] = effective_seats(st.occ, st.load, sec, st.reserve)
    return seats


def _weight(st: _State, sec: Section) -> float:
    """The section's balance weight (balance.balance_weights: its typed max), read once per course."""
    w = st.weights.get(sec.course)
    if w is None:
        w = st.weights[sec.course] = balance_weights(st.options(sec.course), st.occ)
    if sec.key not in w:  # a section the build does not fill (a kept row's): weighed on its own, never in the split
        return balance_weights([sec], st.occ)[sec.key]
    return w[sec.key]


def _fill(st: _State, sec: Section) -> float:
    """How full a section is against its share (PR 3, 2026-11-10): load / its balance weight (the typed max), so a
    max-40 section holding 20 and a max-20 one holding 10 are equally full. Clamped at the limit: a section with no seat
    left under its max (its own max, or what its room's pool leaves it: effective_seats) reads at least full, so it is
    never the emptiest sibling the others are measured against."""
    fill = st.load[sec.key] / _weight(st, sec)
    if sec.capacity and _seats(st, sec) <= st.load[sec.key]:
        fill = max(fill, 1.0)
    return fill


def _balance_gap(st: _State, sec: Section, siblings: list[Section]) -> float:
    """Seats this section is ahead of the emptiest sibling, each measured against its own share (PR 3: its typed max,
    balance.balance_weights): (fill(sec) - min sibling fill) * weight(sec), so a 40-max section holding 20 and a 20-max
    one holding 10 are equally full (gap 0, the owner's "2x the max, 2x the students" rule). With equal weights (no max
    and no room anywhere) it is load - min sibling load, the old even-counts rule."""
    return (_fill(st, sec) - min(_fill(st, x) for x in siblings)) * _weight(st, sec)


def proportional_targets(sections: list[Section], load: dict[str, int], occ: Occupancy | None = None,
                         reserve: dict[str, int] | None = None) -> dict[str, float]:
    """Per-section target load for one course, the one rule the engine balances toward and the report shows
    (balance.targets, PR 3, 2026-11-10): split by typed max, each capped at min(its max, what its room lets it reach at
    that moment), and past the sum of those caps still by max up to each room's reach. Without ``occ`` the rooms are
    not read (no reach, so the plain split by max). Kept under its old name: the tests, metrics and the move preview
    call it."""
    return targets(sections, load, occ, reserve)


def _has_room(st: _State, sec: Section) -> bool:
    # issue #114: a seat in a shared room is free only when the pool has one too (occupancy.Occupancy.has_seat); during
    # the placement pass, only while the section is under its reserved share of the room (_pool_reservations)
    if sec.key in st.reserve and st.load[sec.key] >= st.reserve[sec.key]:
        return False
    return validator.has_seat(st.occ, st.load, sec.key)


def _under_max(st: _State, sec: Section) -> bool:
    """A free seat under the section's OWN max: the ordinary seat every chooser takes first. A section raised to its
    room (occupancy.raise_to_room) still has room past its max, but that seat is the last resort (the Builder's
    room-seat rule, 2026-11-06): it is taken only when no section under its max fits (PR #131 review, Codex: the
    raised seats used to compete on soft cost alone, so a Monday section at 20 / 20 in a 40-seat room beat a Friday
    sibling at 39 / 40 whose Friday overlap cost more than the balance gap, 21 / 20 with a legal seat unused). A
    section with no max on file counts as under it."""
    if not _has_room(st, sec):
        return False
    return validator.within_max(st.occ, st.load, sec.key)


def _pool_reservations(st: _State, demand: dict[str, list[str]]) -> dict[str, int]:
    """Second pass (2026-11-05, finding b): the share of a shared room each section in it may fill during the placement
    pass. A room several courses meet in at one moment used to seat the course placed first (course_order) and leave
    the next one "no seat" rows while its own students sat in the room (Set B's Friday block, 163 / 150; the synthetic
    twin pair, 81 rows on the second course). Now the room's open seats (its pooled limit less what is in it already)
    are apportioned to the courses meeting there in proportion to what each NEEDS from the room: its demand less the
    open seats of its sections outside the room (a course that fits elsewhere needs nothing, so a single-section course
    is never starved for one with a free sibling), a course's own sections in the room splitting its need by their
    seats (evenly when one has no max), by largest remainder. A room with seats for every need reserves nothing, and a
    section in several pools keeps the tightest share. The reservation is lifted before the second pass (run), so
    seats a course does not use still go to whoever needs them. The reasons never mention it: a student it held back is
    retried without it, and a row that stays says the room is full."""
    reserve: dict[str, int] = {}
    seen: set[tuple[tuple[str, ...], int]] = set()
    for pools in st.occ.pools.values():
        for members, limit, _room, _seats, _name in pools:
            if len(members) < 2 or (members, limit) in seen:
                continue
            seen.add((members, limit))
            free = limit - sum(st.load[m] for m in members)
            by_course: dict[str, list[str]] = {}
            for m in members:
                by_course.setdefault(st.ds.sections[m].course, []).append(m)
            want: dict[str, float] = {}
            for course, mine in by_course.items():
                outside = 0.0  # open seats of the course's sections that are not in this room now
                for x in st.options(course):
                    if x.key in mine:
                        continue
                    left = st.occ.seats_left(st.load, x.key)
                    outside += float("inf") if left is None else max(0, left)
                need = max(0.0, len(demand.get(course, ())) - outside)
                # 2026-11-20: a section the build may not fill (a Z section; no set time with the TBA answer "no")
                # takes nobody new, so it wants none of the room's seats
                for m in mine:
                    want[m] = 0.0
                mine = [m for m in mine if build_may_fill(st.ds.sections[m], st.settings.place_tba)]
                if not mine:
                    continue
                caps = {m: st.ds.sections[m].capacity for m in mine}
                for m in mine:
                    share = need * caps[m] / sum(caps.values()) if all(caps.values()) else need / len(mine)
                    want[m] = min(share, max(0, caps[m] - st.load[m])) if caps[m] else share
            total = sum(want.values())
            if free <= 0 or total <= free:
                continue
            quota = {m: free * want[m] / total for m in members}
            whole = {m: int(quota[m]) for m in members}
            for m in sorted(members, key=lambda m: (whole[m] - quota[m], m))[: free - sum(whole.values())]:
                whole[m] += 1  # the seats the rounding left, to the largest remainders
            for m in members:
                reserve[m] = min(reserve.get(m, st.load[m] + whole[m]), st.load[m] + whole[m])
    return reserve


def _seat_text(st: _State, sec: Section) -> str:
    """The numbers of the side that binds, as the reports print them: "40 / 40", or "150 / 150 in HBH A301 (150
    seats)" when the room's pooled seats are the limit (occupancy.room_note)."""
    used, lim, _shared = st.occ.binding(st.load, sec.key)
    return f"{used} / {lim}{st.occ.room_note(st.load, sec.key)}"


def _fire_row_fits(st: _State, aid: str, x: Section) -> bool:
    """EGM review (2026-11-11): a row the fire limit released (_State.fire_rows) never takes an untimed section's seat
    past its max, whatever the lifted ceiling allows: a section with no meeting time has no room, so its max is the only
    limit it has (room-fix.ts, _fire_target_ok), and past it is the admin's override to make (Parth: "the admin is asked
    to override the SECTION max to add them, or to leave them flagged and unplaced"); one with no max on file never
    takes it. Every other row: True."""
    if x.meetings or (aid, x.course) not in st.fire_rows:
        return True
    cap = st.occ.own_max[x.key]
    return 0 < cap and st.load[x.key] < cap


def _best_section(st: _State, aid: str, options: list[Section], ignore=frozenset(), raised_ok=False) -> Section | None:
    """Lowest-cost conflict-free section with a free seat under its max; None when there is none. A seat a raised
    room ceiling opens past the max (_under_max) is used only when no section under its max fits, whatever the soft
    costs say. A section with no room left is never offered (2026-11-10: the "Allow seats over the max" fallback that
    took one, past the room, is gone)."""
    feasible = [x for x in options if not st.conflicts(aid, x, ignore)]
    roomy = [x for x in feasible if _has_room(st, x) and _fire_row_fits(st, aid, x)]
    # PR #131 review (Bugbot): a raised section's seat past its max is offered only when the caller says so
    # (`raised_ok`: _place_course and _place_any, AFTER the within-capacity repair failed to free a seat under a max),
    # never as the first answer when every under-max section merely clashes
    pool = [x for x in roomy if _under_max(st, x)] or (roomy if raised_ok else [])
    if not pool:
        return None
    return min(pool, key=lambda x: (st.cost(aid, x, ignore), x.key))


def _pick_alternatives(st: _State, aid: str, course: str) -> list[str]:
    """The other courses of an "either, fill by seats" pick (empty when `course` is not one). A course that already
    keys another pick of the same student is left out: switching onto it would overwrite that entry and the rollback
    would then drop it (a student in two "either" groups that share a course; not in the data, the engine assumes one
    pick per group course)."""
    held = _holds(st, aid) - {course}  # QUESTIONS.md 3: never an alternative that is a second course of a cell
    return [c for c in st.alternatives.get((aid, course), ())
            if (aid, c) not in st.alternatives and not _doubled_by(st, aid, c, held)]


def _switch_pick(st: _State, aid: str, old: str, new: str) -> list[str]:
    """An "either" pick now holds `new` instead of `old`: its alternatives follow it (the course left becomes one), so a
    later repair still sees them (issue #115: with the key left on `old` the next repair found no alternative). Both
    placers of a pick call it, _try_repair and _place_any. Returns the old list, for _try_repair's rollback."""
    rest = st.alternatives.pop((aid, old))
    st.alternatives[(aid, new)] = [old, *(c for c in rest if c != new)]
    return rest


# Second pass (2026-11-05, finding 4): candidate checks one repair may spend on its second level (_second_level), so a
# dense term's repairs stay bounded; a student's courses times their sibling sections is a few dozen, so the budget
# is rarely reached.
REPAIR_BUDGET = 400


# A repair's rollback log (_try_repair, _second_level): (section to put back, section to take out, the seat the take-out
# replaced) in the order the changes were made. The third is None unless the add found the student holding that course
# already (State.add keeps one section a course); with no take-out, it is a seat a probe of _second_level replaced and
# then took out.
_Undo = list[tuple[Section | None, Section | None, Section | None]]


def _undo(st: _State, aid: str, undo: _Undo) -> None:
    """Roll a repair back: each entry undone, the last one first. A take-out that had replaced the student's own seat in
    its course gives its own seat back and puts that seat back where it was (State.restore takes it again); an entry
    with only the third puts back a seat a probe took out (_second_level). Every load comes back as it was: round 7,
    the add gives the replaced seat back, so a repair that works leaves no seat counted for nobody.

    Round 6 (review, 2026-11-22): a repair may switch an "either" pick onto a course the student holds (the course the
    repair places among them, or a lifted course a switch has just placed again), and the new seat replaces their own
    (State.add). Its rollback took the course out once for the switch and once more for the seat it replaced: a
    KeyError when that was the repair's own course (tests/fixtures/repair_held_course_term.json, from
    tests/reconcile_cases.py seed 284), or a held course gone with its seat still counted. Now placed,
    schedule.assignments and the loads come back exactly as they were before the repair (the alternatives in
    _try_repair)."""
    for put_back, take_out, replaced in reversed(undo):
        if take_out is not None:
            if replaced is None:
                st.remove(aid, take_out.course)
            else:
                st.load[take_out.key] -= 1
                st.restore(aid, replaced)
        elif replaced is not None:
            st.restore(aid, replaced)
        if put_back is not None:
            st.add(aid, put_back)


def _second_level(st: _State, aid: str, course: str, alts: list[Section], budget: list[int],
                  undo: _Undo) -> Section | None:
    """Second pass (2026-11-05, finding 4): a blocker that has no free, clash-free alternate may still move when its
    alternate clashes with exactly ONE more of the student's unlocked courses and that course has a seat-respecting,
    clash-free alternate of its own (same course). The third course is moved first (recorded in `undo`) and the
    alternate returned for the caller to add, so a core whose placement needs two coordinated moves of the student's
    own courses is placed, not listed (the synthetic pocket: 13 of 42 such rows). Bounded by `budget` checks; never a
    seat past the limit, never a Monday-to-Thursday clash; None (state unchanged) when nothing fits."""
    fixed = {course, *(x.course for x in alts)}  # the course being placed and the blocker's own never move here
    # a seat under the max before one a raised ceiling opens past it (PR #131 review, Codex), then the emptier first
    for alt in sorted(alts, key=lambda x: (not _under_max(st, x), _fill(st, x), x.key)):
        if budget[0] <= 0:
            return None
        clash = st.conflicts(aid, alt)
        if len(clash) != 1 or st.is_locked(aid, clash[0].course) or clash[0].course in fixed:
            continue
        budget[0] -= 1
        third = clash[0]
        st.remove(aid, third.course)
        # the alternate's seat is checked AFTER the third course is lifted (PR #131 review, Codex): the third course can
        # be the very class that fills the alternate's room at that moment (95-702 A at 39 + 1 in the 40-seat room
        # 95-701 B shares), so the seat its move frees is the one the alternate takes; checked before, the repair was
        # refused and the core listed although every seat of the three-move answer is within its limit
        if not _has_room(st, alt):
            st.add(aid, third)
            continue
        # in place while the third course's alternates are checked against it. Round 6 (review, 2026-11-22): `held` is
        # the student's own seat in the alternate's course when they hold it (a pick's other course): the probe takes
        # the course out again, so that seat is put back when the probe fails, and kept in `undo` when it succeeds.
        # Round 7: the add gives that seat back, so the probe and the seat checks after it read the seats really taken
        held = st.add(aid, alt)
        moved = _best_section(st, aid, [x for x in st.options(third.course) if x.key != third.key])
        st.remove(aid, alt.course)
        if moved is None:
            if held is not None:
                st.restore(aid, held)
            st.add(aid, third)
            continue
        st.add(aid, moved)
        if not _has_room(st, alt):  # the third course's new seat took the alternate's room
            st.remove(aid, moved.course)
            if held is not None:
                st.restore(aid, held)
            st.add(aid, third)
            continue
        undo.append((third, moved, None))
        if held is not None:
            undo.append((None, None, held))
        return alt
    return None


def _try_repair(st: _State, aid: str, course: str) -> bool:
    """Make room for `course` by moving the student's conflicting (unlocked) courses.

    Neither the target nor any moved course may land in a full section. A blocker with no free, clash-free alternate
    gets one more level (_second_level): the one course its alternate clashes with moves to its own alternate first."""
    siblings = st.options(course)
    # targets with a seat under their max first, then the emptier (a raised section's seats past the max are the last
    # resort: PR #131 review, Codex); the seat itself is checked once the blockers are lifted, below
    options = sorted(siblings, key=lambda x: (not _under_max(st, x), _fill(st, x), x.key))
    budget = [REPAIR_BUDGET]
    before = _holds(st, aid)
    for target in options:
        blockers = st.conflicts(aid, target)
        if any(st.is_locked(aid, b.course) for b in blockers):
            continue
        undo: _Undo = [(st.remove(aid, b.course), None, None) for b in blockers]
        removed = [old for old, _, _ in undo]
        # the seat check comes AFTER the blockers are lifted (PR #131 review): a blocker in the target's own room is
        # the very seat the move frees, so a within-capacity repair must see the room without it
        if not _has_room(st, target) or not _fire_row_fits(st, aid, target):
            _undo(st, aid, undo)
            continue
        undo.append((None, target, st.add(aid, target)))
        switched: list[tuple[str, str, list[str]]] = []  # (course given up, course taken, its old alternatives)
        placed = 0
        for old in removed:
            alts = [x for x in st.options(old.course) if x.key != old.key]
            # Issue #115: an unlocked "either, fill by seats" pick may make way as another course of its group, not
            # only as another section. Without this a single-section pick that sorted before a single-section core
            # (more demand, or the alphabetical tie) blocked it for good. A switch only takes a seat with room. It may
            # land on a course the student holds (the course this repair places among them): its seat then replaces
            # theirs (State.add), so one course meets both, and the rollback below puts the replaced seat back. Round
            # 7: the replaced section gives its seat back, so a repair that works leaves no seat counted for nobody.
            alts += [x for c in _pick_alternatives(st, aid, old.course) for x in st.options(c) if _has_room(st, x)]
            alt = _best_section(st, aid, alts)
            if alt is None and st.deep_repair:
                alt = _second_level(st, aid, course, alts, budget, undo)
            if alt is None:
                break
            undo.append((None, alt, st.add(aid, alt)))
            placed += 1
            if alt.course != old.course:
                switched.append((old.course, alt.course, _switch_pick(st, aid, old.course, alt.course)))
        # The pick filter sees the courses still in the week while blockers are lifted. A later blocker can restore
        # a course that makes an earlier switch a second member. Check the completed week before taking the repair.
        if placed == len(removed) and not any(
            taken not in before and _doubled_by(st, aid, taken, st.placed[aid]) for _, taken, _ in switched
        ):
            return True
        # roll back, the last switch first: a later switch can start from the course an earlier one took
        for given_up, taken, rest in reversed(switched):
            del st.alternatives[(aid, taken)]
            st.alternatives[(aid, given_up)] = rest
        _undo(st, aid, undo)
    return False


def _blocker_name(st: _State, aid: str, b: Section) -> str:
    """A blocker in the Why column. An unlocked "either" pick names the group courses the repair tried in its place
    (issue #115), so the row explains why switching the pick did not help either."""
    if st.is_locked(aid, b.course):
        return f"{b.key} (locked)"
    alts = st.alternatives.get((aid, b.course))
    if not alts:
        return b.key
    return f"{b.key} (an 'either' pick; {', '.join(alts)} {'does' if len(alts) == 1 else 'do'}n't fit either)"


def closed_reason(ds: Dataset, course: str, place_tba: bool = True) -> str | None:
    """Why a build places nobody in `course` at all, or None when it has a section the build may fill
    (models.build_may_fill): NOT_OFFERED when the dataset has none; models.z_only_reason when every section is a Z
    section (2026-11-20, the build plan's section 7); "<course> TBA_LEFT_OUT" when the rest have no set time and the
    term answered "no" to the TBA question. The words never name a student."""
    secs = ds.sections_for(course)
    if not secs:
        return NOT_OFFERED
    if any(build_may_fill(x, place_tba) for x in secs):
        return None
    if all(x.z_section for x in secs):
        return z_only_reason(course, [x.section for x in secs])
    return f"{course} {TBA_LEFT_OUT}"


def _closed_reason(st: _State, course: str) -> str | None:
    return closed_reason(st.ds, course, st.settings.place_tba)


LEFT_OUT_HEAD = " (not used by this build: "


def tba_left_out_course(u: Unplaced) -> str | None:
    """The course a needs-attention row was left out of because of the TBA answer "no" (2026-11-20, review): a reason
    with TBA_LEFT_OUT (the course has no other section; in an "either" group's reason, the option it names), or one
    whose left-out clause (_left_out_clause) names a section with no set time the build did not use. None otherwise."""
    if TBA_LEFT_OUT in u.reason:
        return u.reason[: u.reason.rindex(TBA_LEFT_OUT)].rsplit("; ", 1)[-1].strip()
    i = u.reason.rfind(LEFT_OUT_HEAD)
    if i >= 0 and (" has no set time" in u.reason[i:] or " have no set time" in u.reason[i:]):
        return u.course
    return None


def _left_out_clause(st: _State, course: str) -> str:
    """" (not used by this build: Z1 is a Z section)", " (not used by this build: B has no set time)" or both, after a
    course's full sections, when the build left some of its sections out (a Z section, or the TBA answer "no"); ""
    otherwise."""
    return left_out_clause(st.ds, course, st.settings.place_tba)


def left_out_clause(ds: Dataset, course: str, place_tba: bool = True) -> str:
    """_left_out_clause on a dataset and the term's TBA answer (round 9: overrides.request_reason writes it too)."""
    z = [x.section for x in ds.sections_for(course) if x.z_section]
    tba = [x.section for x in ds.sections_for(course) if not x.z_section and not build_may_fill(x, place_tba)]
    parts = []
    if z:
        parts.append(f"{and_join(z)} {'is a Z section' if len(z) == 1 else 'are Z sections'}")
    if tba:
        parts.append(f"{', '.join(tba)} {'has' if len(tba) == 1 else 'have'} no set time")
    return f"{LEFT_OUT_HEAD}{'; '.join(parts)})" if parts else ""


def _unplaced_reason(st: _State, aid: str, course: str) -> str:
    """Plain-language why this course stayed unplaced.

    Lists each *alternative* section of `course` and what keeps the student out of it: which *other* course(s)
    already on the student's week block it, or that it is full (the owner's rule: the max is a ceiling, so a
    conflict-free seat past it is no seat). Sibling sections of `course` are never blockers (a student takes at most
    one), so they must not appear as "conflicts with A, B, C".
    """
    closed = _closed_reason(st, course)
    if closed:
        return closed
    options = st.options(course)
    parts: list[str] = []
    free: list[str] = []
    full: list[str] = []
    for sec in options:
        # conflicts() already skips same-course siblings; filter again so messaging can't drift.
        blockers = [b for b in st.conflicts(aid, sec) if b.course != course]
        blocked = f"blocked by {', '.join(_blocker_name(st, aid, b) for b in blockers)}" if blockers else ""
        if _has_room(st, sec):
            if blocked:
                parts.append(f"{sec.section} {blocked}")
            else:
                free.append(sec.section)
            continue
        full.append(sec.section)  # a seat past the limit is no seat; a clash on top is named too (fixing it alone won't help)
        parts.append(f"{sec.section} full ({_seat_text(st, sec)}){', ' + blocked if blocked else ''}")
    if free:  # a seat that fits is open now: nothing the build left out kept this student out
        label = ", ".join(free)
        verb = "are" if len(free) != 1 else "is"
        return f"section{'s' if len(free) != 1 else ''} {label} {verb} free now"
    n = len(options)
    left_out = _left_out_clause(st, course)
    if len(full) == n:  # the course is out of seats: a time fix alone would not place this student
        return f"{FULL_REASON}: every section of {course} is full — {'; '.join(parts)}{left_out}"
    if full:
        return f"{FULL_REASON} for this student in {course} — {'; '.join(parts)}{left_out}"
    head = f"none of the {n} section{'s' if n != 1 else ''} fit around this student's other courses"
    return f"{head} — {'; '.join(parts)}{left_out}" if parts else f"{head}{left_out}"


def _place_with(st: _State, aid: str, course: str, options: list[Section]) -> bool:
    sec = _best_section(st, aid, options)
    if sec is not None:
        st.add(aid, sec)
        return True
    return _try_repair(st, aid, course)


def _place_course(st: _State, aid: str, course: str, options: list[Section]) -> bool:
    """Place `course` for a student: a conflict-free section with a free seat, else a repair that keeps every seat
    within capacity, then a raised section's seat past its max up to its room. That is the whole search under the
    owner's rule: False means the student goes to needs-attention with the full sections named, never a seat past a
    room (2026-11-10: the "Allow seats over the max" last resort that followed here is gone). (Before 2026-11-05 the
    first step already accepted a full section, so a student was seated past the max before any within-capacity repair
    was tried: the Set B over-max rows.)"""
    if _would_double(st, aid, course):
        return False
    sec = _best_section(st, aid, options)
    if sec is not None:
        st.add(aid, sec)
        return True
    if _try_repair(st, aid, course):
        return True
    # the room-seat rule's last resort (PR #131 review, Bugbot: only once no seat under a max can be freed): a raised
    # section's seat past its max, up to its ceiling
    sec = _best_section(st, aid, options, raised_ok=True)
    if sec is not None:
        st.add(aid, sec)
        return True
    return False


def _place_if_free(st: _State, aid: str, course: str) -> bool:
    """Place `course` in a conflict-free section (or repair). True when the student now has it."""
    if (aid, course) in st.schedule.assignments:
        return True
    if (aid, course) in st.alternatives:
        return _place_any(st, aid, course)
    options = st.options(course)
    return bool(options) and _place_course(st, aid, course, options)


def _free_seats(st: _State, course: str, provisional: dict[str, int]) -> float:
    """Seats still open across a course's sections, minus fill-by-seats picks already made in this pass. A course with
    no known max counts as open. Round 2 (#114): a section's open seats are the seat rule's (occupancy seats_left: its
    own max, or its room's seats when that is tighter), not its max alone. The Builder's room-seat rule (2026-11-06):
    a section raised to its room (occupancy.raise_to_room) counts its seats under the MAX here, none once the max is
    reached: the max stays the guide that splits students, the room is the last resort a placement may use."""
    left = [st.occ.seats_under_max(st.load, s.key) for s in st.options(course)]
    if all(x is None for x in left):
        return float("inf")
    return sum(max(0, x) for x in left if x is not None) - provisional.get(course, 0)


def _roomiest(st: _State, offered: list[str], provisional: dict[str, int], orig: dict[str, float]) -> str:
    """Split by available seats: the option whose free seats are the least used up (remaining / original free),
    so students spread in proportion to the seats each option has. A course with no known max counts as open;
    once every option is full the students are spread evenly over them. Ties keep the curriculum order."""
    def share(c: str) -> float:
        start = orig.setdefault(c, _free_seats(st, c, {}))
        taken = provisional.get(c, 0)
        if start == float("inf"):
            return 1.0 - taken * 1e-6
        if start <= 0:  # every option is full: the least over its max first
            return -1.0 + (start - taken) * 1e-3
        return (start - taken) / start

    return max(offered, key=lambda c: (share(c), -offered.index(c)))


def _place_any(st: _State, aid: str, course: str) -> bool:
    """"Either, fill by seats": a seat within the max in any option beats a repair, and a repair in any option beats
    a raised section's seat past its max in any option; a full section is never taken. The student ends up with
    exactly one of the options, or none."""
    opts = [course, *_pick_alternatives(st, aid, course)]
    if any((aid, c) in st.schedule.assignments for c in opts):
        return True
    opts = [c for c in opts if not _would_double(st, aid, c)]

    def placed(c: str) -> bool:  # the key follows the option taken, so a later repair can still switch the pick
        if c != course:
            _switch_pick(st, aid, course, c)
        return True

    # a seat under the max in any option first (PR #131 review, Codex), then a repair that frees one, and only then a
    # raised section's seat past its max in any option (the room-seat rule's last resort; PR #131 review, Bugbot)
    for c in opts:
        sec = _best_section(st, aid, st.options(c))
        if sec is not None:
            st.add(aid, sec)
            return placed(c)
    # review (2026-11-21): a first-only student's even spread, once no option has a seat under its max: the option least
    # past its max first (the pick on a tie), so the students past the maxes are spread evenly too, not all in the
    # course placed last (6 / 14 where 10 / 10 fits)
    if (aid, course) in st.even_spread:
        opts = sorted(opts, key=lambda c: (_past_max(st, c), opts.index(c)))
    for c in opts:
        if _try_repair(st, aid, c):
            return placed(c)
    for c in opts:
        sec = _best_section(st, aid, st.options(c), raised_ok=True)
        if sec is not None:
            st.add(aid, sec)
            return placed(c)
    return False


def _past_max(st: _State, course: str) -> int:
    """How far a course's sections are past their own maxes, all together (seats under a max count against it): the
    order _place_any gives a first-only student's options once none has a seat under its max. Sections with no max
    are left out."""
    return sum(st.load[s.key] - st.occ.capacity[s.key] for s in st.options(course) if st.occ.capacity.get(s.key))


# 2026-11-05 (MS-DA, 90-711 / 90-777): a required course is not placed on top of a locked course the files list as its
# alternative (one placement group); the row says so. Never retried, like a choice gap: placing it would double up.
HELD_ALTERNATIVE = "already has an alternative"


def held_alternative_reason(held: str, course: str, switch: bool = True) -> str:
    """2026-11-20 (the build plan 3.6: never two courses of one requirement): the needs-attention reason for a course
    whose alternative the student already holds locked. The prefix is HELD_ALTERNATIVE. Round 7 (review, 2026-11-22):
    the last sentence, "To switch, drop H and add K in Review.", only with `switch`: the build writes it only when
    Review takes that switch for the student as the build leaves them (_settle_held_rows); otherwise the row ends
    with its facts."""
    text = (f"{HELD_ALTERNATIVE}: {held}, an alternative to {course} in the files, is already placed (locked), so "
            f"{course} was not added: a student takes one of them.")
    return f"{text} To switch, drop {held} and add {course} in Review." if switch else text


def released_alternative_reason(other: str, course: str, switch: bool = True) -> str:
    """Review (2026-11-21): the needs-attention reason for a locked row the build released (a clash with another locked
    row) while the student's files ask for another course of the same cell (a pick): that course is placed instead,
    never both. The prefix is HELD_ALTERNATIVE, so the row is never retried. Round 7: "To switch, drop X and add K in
    Review." only with `switch`, as held_alternative_reason."""
    text = (f"{HELD_ALTERNATIVE}: the files give this student {other} in the same requirement, so the locked {course} "
            "row (left to the scheduler for a clash) was not added: a student takes one of them.")
    return f"{text} To switch, drop {other} and add {course} in Review." if switch else text


# Round 9 (review, 2026-11-23): what a released row says when the build never tried its locked course in another section
# (_released_words case 4): the files gave the student another course of its requirement, which the build did not place
# either. TS twin: build-schedule-seed.ts NOT_TRIED (the Build pages' warning counts these rows apart).
NOT_TRIED = "was not tried in another section"


def released_not_tried_reason(given: str, course: str, words: str) -> str:
    """Round 9 (review, 2026-11-23): the row of a locked `course` row the build released (a clash with another locked
    row) when the files give the student `given` in the same requirement and the build did not place `given` either:
    the build asked for `given`, never for `course`, so it says so, then `words`, the engine's words for a request of
    `course` on the end state (_final_reason). Facts only; whether the build should try `course` is QUESTIONS.md
    question 15."""
    return (f"the files give this student {given} in the same requirement, which the build did not place, so the locked "
            f"{course} row (left to the scheduler for a clash) {NOT_TRIED}; {words}")


def fire_held_reason(held: str, course: str) -> str:
    """Round 7 (review, 2026-11-22): the needs-attention reason for a locked row the fire limit took out of a full room
    with nowhere to go (step 7) while the student holds an alternative to it locked: it is not asked for again (never
    two courses of one requirement). Facts only: its first words, "add K by hand only if this student should take
    both", were advice Review always refuses (K would be a second course of one requirement)."""
    return (f"{HELD_ALTERNATIVE}: {held}, an alternative to {course} in the files, is already placed (locked), so the "
            f"locked {course} row (taken out of a full room) was not added again: a student takes one of them.")


def _held_alternative(st: _State, ds: Dataset, aid: str, course: str) -> str:
    """The section key of a locked placement in another course of a placement group containing `course`, or ""."""
    for g in ds.groups_for(ds.students[aid].program):  # this term's groups for the student's own program only
        if course not in g.courses:
            continue
        for other in g.courses:
            if other != course and validator.locked(st.schedule, aid, other):
                return st.schedule.assignments[(aid, other)]
    return ""


def _held_words(kind: str, name: str, course: str, switch: bool) -> str:
    """The words of a held row of `kind` (_State.held_rows) under `course` that names `name`."""
    if kind == "held":
        return held_alternative_reason(name, course, switch)
    if kind == "released":
        return released_alternative_reason(name, course, switch)
    return fire_held_reason(name, course)


def _held_row(st: _State, aid: str, course: str, kind: str, name: str) -> Unplaced:
    """Round 7 (review, 2026-11-22): a HELD_ALTERNATIVE row this build writes, kept in _State.held_rows, so its words
    are settled once the build's end state is known (_settle_held_rows): written with its switch for now."""
    written = st.held_rows.setdefault((aid, course), [])
    if (kind, name) not in written:
        written.append((kind, name))
    return Unplaced(aid, course, _held_words(kind, name, course, True))


def _held_entry(st: _State, u: Unplaced, switch: tuple[bool, ...] = (True, False)) -> tuple[str, str] | None:
    """Round 7: the (kind, what it names) of the held row `u` is (_State.held_rows), read by its words, written with
    its switch or without it (`switch`: which to read); None when `u` is no such row (a row a later step replaced)."""
    for got in st.held_rows.get((u.andrew_id, u.course), ()):
        if any(u.reason == _held_words(*got, u.course, s) for s in switch):
            return got
    return None


def _held_course(ds: Dataset, kind: str, name: str) -> str:
    """The course a held row names: the course of the locked section held, or the course the files give."""
    return ds.sections[name].course if kind in ("held", "fire") else name


def _released_preferences(ds: Dataset, aid: str, course: str, groups: list[PlacementGroup]) -> set[str]:
    """Courses actively requested in an either-or cell that could use the released course instead."""
    choices: set[str] = set()
    for group in groups:
        if course not in group.courses:
            continue
        state, pick = ds.group_state(aid, group)
        if state == "pick":
            choices.add(pick)
        elif state == "":
            choices.add(group.courses[0])
    choices.discard(course)
    return choices


def _retry_released_locks(st: _State) -> set[tuple[str, str]]:
    """Try the original course after its preferred alternative failed, without moving existing placements."""
    untried = {(u.andrew_id, u.course) for u in st.schedule.unplaced if u.reason == STOPPED_REASON}
    attempted: set[tuple[str, str]] = set()
    satisfied: set[tuple[str, str]] = set()
    for u in st.schedule.unplaced:
        entry = _held_entry(st, u, (True,))
        if entry is None or entry[0] != "released":
            continue
        aid, course, preferred = u.andrew_id, u.course, entry[1]
        pair = (aid, course)
        if (pair in st.schedule.assignments or pair in st.hold
                or (aid, preferred) in st.schedule.assignments or validator.exempt(st.ds, aid, course)
                or _would_double(st, aid, course)):
            continue
        # A demand from an overlapping cell alone cannot authorize placing a course of a waived or closed cell.
        groups = st.ds.groups_for(st.ds.students[aid].program)
        choices = _released_preferences(st.ds, aid, course, groups)
        if preferred not in choices or any((aid, c) in untried for c in choices) or st.out_of_time("improve"):
            continue
        attempted.add(pair)
        section = _best_section(st, aid, st.options(course))
        if section is not None:
            st.add(aid, section)
            satisfied.update((aid, c) for c in choices)
    if satisfied:
        # The fallback meets this choice. _list_unmet still lists any independent requirement the preferred
        # course was meant to meet, while explicit choice gaps and other held locks keep their own rows.
        st.schedule.unplaced = [u for u in st.schedule.unplaced
                                if (u.andrew_id, u.course) not in satisfied or _is_choice_gap(u)]
    return attempted


def _settle_held_rows(st: _State, ds: Dataset, retried_releases: set[tuple[str, str]]) -> None:
    """Round 7 (review, 2026-11-22): the words of each held row this build wrote, read on the build's end state, before
    _list_unmet. A row's "To switch, drop H and add K in Review." advised what Review refused (K a second course of one
    requirement with another course the build gave the student; the review's case: 90-701 an alternative to 90-703 A
    and to 90-704 A), and the fire limit's "add K by hand only if this student should take both" always did. Now a
    row keeps its switch only while the student holds what it names (H, locked; or a section of X) and Review takes
    the switch for them as the build leaves them (validator.switch_refused, the check the move op, overrides and the
    save gate make: not exempt from K, K no second course of one requirement once H is dropped, and a section of K
    that meets none of the rest Monday to Thursday). Otherwise it ends with its facts; the fire limit's row always
    does (fire_held_reason). A row a later step replaced (_fall_back) is not one any more: _State.held_rows keeps only
    the rows still standing. Each row is read on its own words, so two held rows under one course (a required course
    held back and a fire limit row of it) are each settled.

    Round 8 (review, 2026-11-23): a released row ("the files give this student X in the same requirement, so the locked
    K row ... was not added") is read on the end state too (_released_words), so no row of the build says the student
    holds a course they do not hold, and a saved change reads it as the build wrote it (overrides.held_claim)."""
    live: dict[tuple[str, str], list[tuple[str, str]]] = {}
    untried = {(u.andrew_id, u.course) for u in st.schedule.unplaced if u.reason == STOPPED_REASON}
    for i, u in enumerate(st.schedule.unplaced):
        got = _held_entry(st, u, (True,))
        if got is None:
            continue
        kind, name = got
        week = {c: s.key for c, s in st.placed.get(u.andrew_id, {}).items()}
        if kind == "released":
            words = _released_words(st, ds, u, name, week, untried, (u.andrew_id, u.course) in retried_releases)
            if words is not None:  # no held row any more: a row of the requirement, or of the request itself
                st.schedule.unplaced[i] = Unplaced(u.andrew_id, u.course, words)
                if words.startswith(UNMET):
                    st.req_rows.setdefault(u.andrew_id, set()).add((u.course, words))
                continue
            got = kind, name = "released", _given_held(ds, u.andrew_id, u.course, week, name)
        kept = live.setdefault((u.andrew_id, u.course), [])
        if got not in kept:
            kept.append(got)
        if kind == "fire":
            continue
        drop = _held_course(ds, kind, name)
        holds = (week.get(drop) == name and (u.andrew_id, drop) in st.schedule.locked) if kind == "held" else drop in week
        if not holds or validator.switch_refused(ds, u.andrew_id, u.course, week, drop):
            st.schedule.unplaced[i] = Unplaced(u.andrew_id, u.course, _held_words(kind, name, u.course, False))
        elif u.reason != _held_words(kind, name, u.course, True):  # a released row that now names the course held
            st.schedule.unplaced[i] = Unplaced(u.andrew_id, u.course, _held_words(kind, name, u.course, True))
    st.held_rows = live


def _given_held(ds: Dataset, aid: str, course: str, week: dict[str, str], given: str) -> str:
    """Round 8: the course a released row under `course` names: `given` (the course the files gave) while the student
    holds it, else the first course they hold of a cell of their program that holds `course` (cell order, then course
    order), or "" when they hold none."""
    if given in week:
        return given
    return next((c for g in ds.groups_for(ds.students[aid].program) if course in g.courses
                 for c in g.courses if c != course and c in week), "")


def _released_words(st: _State, ds: Dataset, u: Unplaced, given: str, week: dict[str, str],
                    untried: set[tuple[str, str]], retried: bool) -> str | None:
    """Round 8 (review, 2026-11-23): what a released row (run(): "the files give this student X in the same
    requirement, so the locked K row (left to the scheduler for a clash) was not added") says once the build ends, or
    None when it stays a released row. The files asked for X, so the build did not ask for K, the office's own lock; but
    X can end the build unplaced (no section, no seat, or a repair took the student off it), and the row then said they
    hold a course they do not hold. A saved change reads such a row as false (overrides.held_claim) and took it out, so
    the first change after the build changed rows the build had just written, and it could be the only row of a
    requirement with no course (about 742 requirements over 41,000 random builds). Now:

    1. They hold X: the row stays as it is (its switch settled as every held row's).
    2. Else a requirement of theirs with no course names K among the courses its row says they still need (its pick,
       else fill_options; Dataset.requirements): the row is that requirement's own "requirement not met" row, under K
       (_unmet_row's words; the first such requirement, a definite course first). Its sentences say which of its
       courses are alternatives to a course they hold and that the locked K row met it, clashed with another locked
       row and was not placed again. A saved change reads it as true (a held row under a course of a requirement with
       no course, it takes out). _list_unmet reads it as about that requirement only (_State.req_rows), so another
       requirement with no course that it is under still gets a row of its own there.
    3. Else they hold another course of a cell of their program that holds K (_given_held): the row names that course.
    4. Otherwise the row is K's own, as a request of its course (_final_reason: its sections, seats and clashes now).
       The row says whether K was tried after X failed (QUESTIONS.md question 15).

    K keeps its row in every case (a released lock is a request of its own course, never dropped), and one row a course
    stands: the row is replaced in its place, and nothing is added or placed."""
    aid, course = u.andrew_id, u.course
    if given in week:
        return None
    definite, cells = ds.requirements(aid)
    for members, cell in [((c,), None) for c in definite] + [(tuple(g.courses), g) for g in cells]:
        if course not in members or any(c in week for c in members):
            continue
        state, pick = ("pick", members[0]) if cell is None else ds.group_state(aid, cell)
        if course in ([pick] if state == "pick" else ds.fill_options(aid, cell)):
            # the words only (which course _unmet_row would pick, and so the rows already listed, play no part)
            return _unmet_row(st, ds, aid, members, cell, untried, st.schedule.released_locks, set())[1]
    if _given_held(ds, aid, course, week, given):
        return None
    reason = _final_reason(st, aid, course)
    return reason if retried else released_not_tried_reason(given, course, reason)


def _doubled_by(st: _State, aid: str, course: str, held) -> str:
    """QUESTIONS.md 2-5 (decided 2026-11-23: never two courses of one cell): a course of `held` (courses the student
    holds or is asked for) that shares an either-or set with `course` (Dataset.sets_for, the sets Mark final checks),
    other than `course` itself, or "". Giving `course` on top of it would be a second course of that cell."""
    cells = st.cells.get(aid)
    if cells is None:
        cells = st.cells[aid] = st.ds.sets_for(aid)
    for g in cells:
        if course in g.courses:
            for c in g.courses:
                if c != course and c in held:
                    return c
    return ""


def _would_double(st: _State, aid: str, course: str) -> bool:
    """Would seating this course add another member to a cell the student already holds?"""
    held = st.placed.get(aid, {})
    return course not in held and bool(_doubled_by(st, aid, course, held))


def _holds(st: _State, aid: str) -> set[str]:
    return set(st.placed.get(aid, {}))


def _settled_defaults(st: _State, ds: Dataset, aid: str, released: set[tuple[str, str]],
                      offered: dict[str, list[Section]]) -> tuple[set[str], dict[str, list[tuple[str, ...]]]]:
    """The default first courses of the student's undecided cells (group_state "") that run() does not ask for up
    front, as (settled, deferred).

    `settled` (review, 2026-11-20): the office's own row already settles the cell: the student holds another member (a
    kept locked row, such as a Master placement in 90-709 for "Economics (90-710; 90-709)"), or a released locked row
    of one is asked for below. Such a cell is met by any member (models.Dataset.requirements, final-check.ts
    requirementsOf), so its first course is not asked for on top: no false "already has an alternative" row, and never
    two courses of one requirement. A student who holds no member still takes the first course.

    `deferred` (review, 2026-11-21): first course -> the courses of its cell, when another cell of the student is
    spread (fill_by_seats) only over courses of this one (`offered`: the courses the build may fill): exempt from
    90-812 under "Just the named course" in "Python 1 or DFP (90-812; 95-888)", the student takes 95-888, which also
    meets an undecided "Python 2 or DFP (90-819; 95-888)", so 90-819 is not added on top (model rule 6). Round 3
    (Greptile, Bugbot): that holds only once 95-888 is placed. The first course is held back, not dropped: a student
    the build could not place in the spread's course takes the first course after all, or is listed for it
    (_fall_back). It was dropped here before, with nothing placed yet, so a full or clashing 95-888 left the student
    with no course of the second cell and 90-819 never tried. A Master replacement for a different requirement can
    also satisfy an undecided cell. Try the replacement first and keep the same fallback for the cell if it fails."""
    spread = []  # the courses each of the student's spread cells may give them, as sets
    for h in ds.fill_by_seats(aid):
        if not any((aid, c) in st.schedule.assignments for c in h.courses):
            options = {c for c in ds.fill_options(aid, h) if offered.get(c)}
            if options:
                spread.append(options)
    groups = [(g, *ds.group_state(aid, g)) for g in ds.groups_for(ds.students[aid].program)]
    replacements = set(ds.replacements(aid).values()) | {course for _, state, course in groups if state == "replaced"}
    replacements -= ds.exempt_courses(aid)
    explicit = replacements | {course for _, state, course in groups if state == "pick"}
    settled: set[str] = set()
    deferred: dict[str, list[tuple[str, ...]]] = {}
    for g, state, _ in groups:
        if state != "":
            continue
        first = g.courses[0]
        if any((aid, c) in st.schedule.assignments or (aid, c) in released for c in g.courses[1:]):
            settled.add(first)
        elif first not in explicit and any(c in replacements and offered.get(c) for c in g.courses[1:]):
            deferred.setdefault(first, []).append(tuple(g.courses))
        elif any(options <= set(g.courses) for options in spread):
            deferred.setdefault(first, []).append(tuple(g.courses))
    return settled, deferred


def _spread_cells(st: _State, ds: Dataset, aid: str, offered: dict[str, list[Section]], definite: set[str],
                  ) -> tuple[list[PlacementGroup], list[tuple[tuple[str, ...], list[str]]]]:
    """The student's cells run() spreads them over (fill_by_seats, no course of the cell held yet), as (asked, held back).

    Review (2026-11-21, round 4): one request per student and course. Each spread cell was asked for on its own, so a
    student whose two cells leave the same course was asked for it twice: exempt from 90-812 and from 90-819 under
    "Just the named course", "Python 1 or DFP (90-812; 95-888)" and "Python 2 or DFP (90-819; 95-888)" both leave
    95-888. Its seat was counted twice in the spread's numbers and, when it could not be placed, the same row was
    listed twice under Needs attention; cells sharing two courses could each get one (two courses of one cell).

    A cell is not asked for on its own when a request the student already makes is sure to give a course of it: every
    course that request can end in is one of the cell's options (`offered`: the courses the build may fill). Such a
    request is a definite one (`definite`: the courses asked for up front, such as a pick in another cell) or the
    spread of another cell, so the cells are read fewest options first; cells with as many keep the map's order, and
    the first is the one asked. Options of the cell that no request of the student covers are held back, as (the
    cell's courses, those options): tried after the last retry, only if the student then holds no course of the cell
    (_spread_fall_back). With none, the cell is left out whole: its request would be the same one again. One course
    then meets both cells (model rule 6), and it is asked for, counted and listed once.

    A cell none of whose options the build may fill stays in `asked`: run() lists it, once."""
    cells = [g for g in ds.fill_by_seats(aid) if not any((aid, c) in st.schedule.assignments for c in g.courses)]
    if not cells:
        return cells, []
    held = _holds(st, aid)  # QUESTIONS.md 2: never a second course of a cell the student holds a course of
    options = [[c for c in ds.fill_options(aid, g) if offered.get(c) and not _doubled_by(st, aid, c, held)]
               for g in cells]
    requests = [{c} for c in dict.fromkeys(c for mine in options for c in mine) if c in definite]
    left_out: set[int] = set()
    held: list[tuple[tuple[str, ...], list[str]]] = []
    for i in sorted(range(len(cells)), key=lambda i: len(options[i])):
        mine = options[i]
        if not mine:
            continue
        if not any(r <= set(mine) for r in requests):
            requests.append(set(mine))
            continue
        left_out.add(i)
        rest = [c for c in mine if not any(c in r for r in requests)]
        if rest:
            held.append((tuple(cells[i].courses), rest))
    return [g for i, g in enumerate(cells) if i not in left_out], held


def _evenest(offered: list[str], sent: dict[str, int], provisional: dict[str, int], orig: dict[str, float],
             pooled: dict[str, int] | None = None, spare: Callable[[str], bool] | None = None) -> str | None:
    """2026-11-20 (the owner): students moved off an exempt course under EXEMPT_FIRST_ONLY are spread EVENLY over the
    remaining courses, not by seats: the offered course with the fewest of them so far (`sent`, per program and cell),
    among those with a free seat left; a tie goes to the course with the fewest of them from every program and cell
    together (`pooled`, review 2026-11-21: programs that share a cell, one student each, no longer all land in its
    first remaining course), then the cell order. Review (2026-11-21): only among the courses `spare` allows when it
    allows any, so the even spread never takes the seat another student waiting needs while another course leaves it.
    None when every option is full (the caller then spreads by seats, _roomiest)."""
    open_ = [c for c in offered if orig.get(c, 0) - provisional.get(c, 0) > 0]
    if not open_:
        return None
    if spare is not None:
        open_ = [c for c in open_ if spare(c)] or open_
    pooled = pooled or {}
    return min(open_, key=lambda c: (sent.get(c, 0), pooled.get(c, 0), offered.index(c)))


def _preferred(ds: Dataset, aid: str, offered: list[str], provisional: dict[str, int], orig: dict[str, float],
               spare: Callable[[str], bool] | None = None) -> str | None:
    """Review (2026-11-21): the course a student moved off an exempt course under EXEMPT_FIRST_ONLY prefers, tried first
    when the term's preferences setting is on, in run()'s pass of its own before anyone is spread: the first preferred
    course among `offered` that still has a free seat after the definite demand and the preferences tried before it
    (as _evenest counts them), and whose seat `spare` says no other student needs. None when there is none, so the
    student is spread evenly instead. Never a hard pick: the other options stay the student's alternatives at
    placement (_place_any), so a full or clashing preferred course never leaves them with no course of the cell."""
    for value in ds.preferences.get(aid, ()):
        c = value.split(" ", 1)[0]
        if c in offered and orig.get(c, 0) - provisional.get(c, 0) > 0 and (spare is None or spare(c)):
            return c
    return None


def _seats_hold(waiting: list[tuple[str, ...]], free: dict[str, float]) -> int:
    """Review (2026-11-21): the most students still to be spread the free seats can hold at once, counting seats only
    (as _evenest does, no times): each entry of `waiting` is the courses one student may take, `free` the seats left
    per course (a course with no max holds any number). A maximum flow from the students to the courses, with the
    students who have the same options as one node, so it stays small."""
    kinds: dict[tuple[str, ...], int] = {}
    for options in waiting:
        kinds[options] = kinds.get(options, 0) + 1
    left: dict[object, dict[object, float]] = {"s": {}, "t": {}}  # what each edge can still carry

    def edge(u: object, v: object, cap: float) -> None:
        left.setdefault(u, {})[v] = left.get(u, {}).get(v, 0) + cap
        left.setdefault(v, {}).setdefault(u, 0)

    for i, (options, n) in enumerate(kinds.items()):
        edge("s", ("kind", i), n)
        for c in options:
            edge(("kind", i), ("course", c), n)
    for c in dict.fromkeys(c for options in kinds for c in options):
        edge(("course", c), "t", max(0, free.get(c, 0)))
    held = 0
    while True:  # the shortest path with room left, until there is none (Edmonds-Karp)
        back: dict[object, object] = {"s": None}
        queue: list[object] = ["s"]
        for u in queue:
            if "t" in back:
                break
            for v, room in left[u].items():
                if room > 0 and v not in back:
                    back[v] = u
                    queue.append(v)
        if "t" not in back:
            return held
        path = []
        v: object = "t"
        while back[v] is not None:
            path.append((back[v], v))
            v = back[v]
        push = min(left[u][v] for u, v in path)  # finite: each student node carries at most its count
        for u, v in path:
            left[u][v] -= push
            left[v][u] += push
        held += int(push)


class _Waiting:
    """Review (2026-11-21): the cells students are still to be spread over in run() (first-only, or "fill by seats"),
    each as the courses its student may take, and how many of them the free seats hold at most (_seats_hold), so a
    preferred or even pick never takes the seat another student waiting needs while another pick leaves it (spare).
    `free` is run()'s orig_free and `taken` its provisional: the same dicts, read as they change."""

    def __init__(self, free: dict[str, float], taken: dict[str, int]):
        self.free, self.taken = free, taken
        self.options: list[tuple[str, ...]] = []
        self.wanting: dict[str, int] = {}  # course -> how many entries of `options` hold it
        self.held: int | None = None  # how many of `options` (with `current`) the seats hold; None: work it out again
        self.current: tuple[str, ...] = ()  # the student being spread, out of `options`
        self.vetted: set[str] = set()  # the courses spare allowed `current`

    def add(self, options: tuple[str, ...]) -> None:
        self.options.append(options)
        for c in options:
            self.wanting[c] = self.wanting.get(c, 0) + 1

    def remove(self, options: tuple[str, ...]) -> None:
        """Take one student out to be spread now (`current`); `add` puts them back (a preference not given)."""
        self.options.remove(options)
        for c in options:
            self.wanting[c] -= 1
        self.current, self.vetted = options, set()

    def _seats(self, minus: str = "") -> dict[str, float]:
        return {c: n - self.taken.get(c, 0) - (c == minus) for c, n in self.free.items()}

    def spare(self, c: str, covers: Collection[tuple[str, ...]] = ()) -> bool:
        """Whether `current` may take a seat of c: the seats left then still hold as many of the others as they do now.
        `covers` are later cells this same seat also meets. Exclude those from demand before counting the other seats."""
        if covers:
            others = self.options.copy()
            for options in covers:
                others.remove(options)
            return _seats_hold(others, self._seats(c)) >= _seats_hold([*others, self.current], self._seats()) - 1
        if self.free.get(c, 0) - self.taken.get(c, 0) - 1 < self.wanting.get(c, 0):
            if self.held is None:
                self.held = _seats_hold([*self.options, self.current], self._seats())
            if _seats_hold(self.options, self._seats(c)) < self.held - 1:
                return False
        self.vetted.add(c)
        return True

    def took(self, c: str) -> None:
        """`current` has a seat of c, counted in `taken`: one fewer is held after a pick spare allowed; after any other
        (Erin's fill by seats, or every option short) the count is worked out again when next needed."""
        if c not in self.vetted:
            self.held = None
        elif self.held is not None:
            self.held -= 1
        self.current, self.vetted = (), set()


def _is_choice_gap(u: Unplaced) -> bool:
    """Rows the engine never retries: a missing pick, or a group Erin marked "neither" (nothing offered)."""
    return u.reason.startswith((NEEDS_CHOICE, NEITHER_REASON, HELD_ALTERNATIVE))


def _retry_unplaced(st: _State, in_scope: set[str]) -> None:
    """After rebalance/swaps, place leftovers that now have a free conflict-free section.

    A missing OR choice is never retried: placing "the first alternative" would be picking for Erin. Round 10 (L1):
    the clock is checked per row (and so per pass); out of time, the rows left keep their place in the list."""
    changed = True
    while changed:
        changed = False
        kept = []
        for u in st.schedule.unplaced:
            if u.andrew_id not in in_scope or _is_choice_gap(u) or (u.andrew_id, u.course) in st.hold:
                kept.append(u)
                continue
            if (u.andrew_id, u.course) in st.schedule.assignments:
                continue
            if not st.out_of_time("improve") and _place_if_free(st, u.andrew_id, u.course):
                changed = True
            else:
                kept.append(u)
        st.schedule.unplaced = kept


def _final_reason(st: _State, aid: str, course: str) -> str:
    reason = _unplaced_reason(st, aid, course)
    alts = st.alternatives.get((aid, course))
    if alts:
        reason += f"; the alternatives ({', '.join(alts)}) don't fit either"
    return reason


def _fall_back(st: _State, ds: Dataset, deferred: list[tuple[str, str, tuple[str, ...]]]) -> None:
    """Review (2026-11-21, round 3: Greptile, Bugbot): the first courses run() held back for a cell another cell's
    spread was to meet (_settled_defaults' `deferred`), each as (andrew id, first course, the cell's courses). Run once
    the leftovers' retry is over: the spread's course has had every chance by then, and nothing places a course after
    this, so the row of the spread's course is never retried on top of the first course (never two courses of one cell).

    A student who holds a course of the cell is done: the spread's course met it, and the first course is dropped as
    before. One who holds none takes the cell's own first course the way a retried row is placed (_place_if_free: a
    seat with no clash, a repair, never past a room), or is listed with the reason, so the cell is never left neither
    placed nor listed. The same checks the request would have met up front: a locked course of another cell that holds
    the first course (HELD_ALTERNATIVE), and the time limit (STOPPED_REASON: owed, not tried).

    Two cases are left as they are. The time limit left the spread's course untried (its row keeps STOPPED_REASON): that
    request has not failed and its row already lists the cell, so the first course is not listed as well (the next
    build tries the spread's course first; a second STOPPED row could not be cleared by placing it once a person has
    placed the spread's course). And the fire limit left the first course out for the spread's course (_State.hold,
    never retried): its row stays. A row the first course already has (a released lock listed for the spread's course,
    released_alternative_reason) is replaced, so no request is listed twice."""
    if not deferred:
        return
    untried = {(u.andrew_id, u.course) for u in st.schedule.unplaced if u.reason == STOPPED_REASON}
    done: set[tuple[str, str]] = set()
    rows: list[Unplaced] = []
    for aid, first, cell in deferred:
        if ((aid, first) in done or (aid, first) in st.hold
                or any((aid, c) in st.schedule.assignments or (aid, c) in untried for c in cell)):
            continue
        done.add((aid, first))
        held = _held_alternative(st, ds, aid, first)
        if held:
            rows.append(_held_row(st, aid, first, "held", held))
        elif _would_double(st, aid, first):
            continue  # _list_unmet explains the requirement using the finished schedule
        elif st.out_of_time("improve"):
            rows.append(Unplaced(aid, first, STOPPED_REASON))
        elif not _place_if_free(st, aid, first):
            rows.append(Unplaced(aid, first, _final_reason(st, aid, first)))
    if done:
        st.schedule.unplaced = [u for u in st.schedule.unplaced if (u.andrew_id, u.course) not in done] + rows


# Review (2026-11-22): how the reason starts on a row for a requirement that has no course and no row: the row the
# build's last step adds (_list_unmet), and the row added when a hand change to one student is saved (round 4:
# overrides.reconcile_requirements). It describes a requirement after all applicable placement attempts are over.
# Its suggested fix is webapi.UNMET_FIX, or webapi.UNMET_SAVED_FIX on a row a
# saved change wrote: no search, and no advice.
UNMET = "requirement not met"
# How the first sentence of such a reason ends: on a row the build writes (unmet_reason), and on a row written when a
# hand change is saved (unmet_saved_reason; TS twin: advisor-scope.ts UNMET_SAVED_END). That sentence says the courses
# still needed; the sentences after it say what is known about why.
UNMET_HEAD_END = ", and the build added no course for it."
UNMET_SAVED_END = ", and had no course for it when a change was saved."


def _taken_sentences(taken: list[tuple[list[str], list[str]]] | None) -> str:
    """One sentence per (courses of a requirement, the courses the student holds that each of them is an alternative
    to): adding one would be a second course of one requirement. Shared by unmet_reason and unmet_saved_reason."""
    text = ""
    for courses, held in taken or ():
        are, each = ("is an alternative", "it") if len(courses) == 1 else ("are alternatives", "each")
        text += (f" {and_join(courses)} {are} to {and_join(held)}, which the student already takes, so {each} would be "
                 "a second course of one requirement.")
    return text


def unmet_saved_reason(options: list[str], taken: list[tuple[list[str], list[str]]] | None = None) -> str:
    """Round 4 (review, 2026-11-22): the needs-attention reason for a requirement a saved hand change left with no
    course and no row (overrides.reconcile_requirements). The courses that meet it (`options`), that the student had no
    course for it when the change was saved, and the `taken` sentences of unmet_reason: facts true when the change was
    saved, and no advice. Nothing about a build: none wrote this row. TS twin: advisor-scope.ts unmetSavedReason."""
    return f"{UNMET}: this student still needs {' or '.join(options)}{UNMET_SAVED_END}" + _taken_sentences(taken)


def unmet_reason(options: list[str], taken: list[tuple[list[str], list[str]]] | None = None,
                 released: list[tuple[str, str]] | None = None, untried: list[tuple[str, str]] | None = None,
                 default: str = "", closed: list[str] | None = None) -> str:
    """The needs-attention reason for a requirement the build left with no course and no row: the courses that meet it
    (`options`), that the build added none, and what is known for certain about why, each as a sentence of its own.

    Facts only, true when the build ended. It never says what a person can do (review, 2026-11-22, round 2): the first
    words here ("A person can add X in Review", "To switch, drop H and add X") were written from two facts, a section
    the build may fill and no held alternative, and Review refused them for a clash, a full room or a second held
    alternative. Whether a hand change is accepted is Review's to say, on the week and the seats as they are then.

    `taken`: (courses of it, the courses the student holds that each of them is an alternative to), one entry per such
    set of held courses: adding one would be a second course of one requirement, which is what the save gate refuses
    (validator.SECOND_ALTERNATIVE). `released`: (a course, "") for a locked row in a course of
    the requirement that the build left to the scheduler for a clash (Schedule.released_locks) and did not place
    again; (a course, the asked course) when that row is in another undecided cell with the same first course, which
    the build counted as met by it (_settled_defaults). `untried`: (a course, the asked course) for a course the asked
    one was held back for (_fall_back) that the time limit left untried. `default`: an undecided cell's first course,
    when that one is taken as above and another course of the cell is not: the build gives only the first. `closed`:
    the courses of it with no section this build may fill. Never names a student. The first sentence says the courses
    still needed and that the build added none; the later ones say what is known about why. Every row keeps all of its
    sentences, also when the rows of one course differ: Needs attention puts two such rows on one line only when
    their whole reasons agree (problems.ts groupProblems)."""
    text = f"{UNMET}: this student still needs {' or '.join(options)}{UNMET_HEAD_END}" + _taken_sentences(taken)
    for course, alternative_to in released or ():
        row = (f"row, an alternative to {alternative_to} in the files," if alternative_to
               else "row met this requirement, but it")
        text += (f" The student's locked {course} {row} clashed with another locked row, was left to the scheduler and "
                 "was not placed again.")
    for course, alternative_to in untried or ():
        text += (f" {course}, an alternative to {alternative_to} in the files, was not tried: the build stopped at the "
                 "time limit.")
    if default:
        text += f" Nothing is decided for this requirement, so the build gives only its first course, {default}."
    if closed:
        text += f" {and_join(closed)} {'has' if len(closed) == 1 else 'have'} no section this build may fill."
    return text


def _taken_alternatives(ds: Dataset, aid: str, course: str, mine: dict[str, Section]) -> list[str]:
    """Every course the student holds (`mine`) that the files list as an alternative to `course`: an either-or set that
    applies to them (Dataset.sets_for) holds both. In the sets' order, each once; validator.held_alternative, the save
    gate's rule, names the first of them."""
    out: list[str] = []
    for g in ds.sets_for(aid):
        if course in g.courses:
            out += [c for c in g.courses if c != course and c in mine and c not in out]
    return out


def _list_unmet(st: _State, ds: Dataset, in_scope: set[str]) -> None:
    """Review (2026-11-22): the last step of a build. Every requirement of a student the build covers that ended with no
    course and no row gets a row, so none is left neither placed nor listed. Nothing is placed here.

    The steps before it ask for a course once per student, and hold a cell's first course back while another cell is to
    give a course that meets both (_settled_defaults, _fall_back). That is right for the cell held back for, but the
    course is then skipped for everything else that owes it: a second cell with the same first course, a pick or a
    Master replacement naming it (QUESTIONS.md, question 4); and a cell counted as settled by a released lock is left
    with nothing when that course is not placed again (question 5). Such a version had a requirement nobody could see,
    and Mark final refused it ("neither placed nor listed"). _cover_cells tries the permitted fallbacks first.

    A requirement is read as Mark final reads it (Dataset.requirements, the twin of final-check.ts requirementsOf): a
    definite course is met by itself, a cell by any of its courses, and a row under any of them lists it. The courses
    that meet a cell here are its pick, else the ones the student may take (fill_options), in the cell's order.

    The reason states facts only (unmet_reason; round 2): the courses that meet the requirement, and what is known for
    certain about why the build added none. Each is read from the build's own end state: the courses the student holds
    (_taken_alternatives), the locks the build released (Schedule.released_locks), the rows the time limit left untried
    and the sections the build may fill. It gives no advice: nothing here reads the student's week or the seats, so a
    hand change it named could be refused in Review.

    Which course the row is under is a rule, not a promise. Among the courses with a section this build may fill: the
    first that is no alternative to a course the student holds; when each of them is one, the first. With no such
    section at all, the first course that is no such alternative, else the first. So the row is under the cell's first
    course unless that one is an alternative to a course the student holds while another is not, or it has no such
    section. Two unmet cells that hold the row's course are listed by the one row. It runs after the reasons are final
    (run()), so its words are kept, and nothing retries it.

    Every row keeps its whole reason (round 4). A reason's words are its own student's: the courses they hold, their
    released lock. Round 3 cut the rows of one course to their first sentence when their words differed, so that one
    Needs attention line could not show a student under another's words. The table now puts two such rows on one line
    only when their whole reasons agree (problems.ts groupProblems; a long reason's id carries a digest of all of it),
    so the cut is not needed for a line to be true, and it hid why on every row it cut. A row kept from an earlier
    build (a student outside this build) is never changed, whatever a new row of its course says.

    Round 7 (review, 2026-11-22): a held row (_State.held_rows) is about a requirement that holds the course it names
    (held or given) as well as its own. "90-701 was not added: 90-703 A, an alternative to it in the files, is placed
    (locked)" is about (90-703; 90-701), which 90-703 meets; it says nothing of (90-701; 90-702), the undecided cell
    90-701 was asked for, which was left with that row as its only one (about 11,400 requirements over 78,000 builds of
    six random generators at 039248a). So, after the rows above (which a held row still lists, as before), a second
    pass gives each requirement left with no course whose every row is a held row about another requirement a row of
    its own, worded the same way, under a course of it with no row of the student (the rule above, among those). When
    every course of it has a row, the held row under the course the rule picks, among those with one, gives way (when
    that course has two held rows, the last one), and the new row's sentences say what the held row did (the course
    is an alternative to one the student takes). A row this pass adds is about each requirement whose own row it
    would be, word for word (a definite course and a pick of that course read the same), and about no other. Nothing
    else of a row changes, and nothing is placed. Round 8: a released row the build made a requirement's own row
    (_settle_held_rows, _released_words) is read the same way as a row this pass adds."""
    listed = {(u.andrew_id, u.course) for u in st.schedule.unplaced}
    untried = {(u.andrew_id, u.course) for u in st.schedule.unplaced if u.reason == STOPPED_REASON}
    released = st.schedule.released_locks
    # round 8 (review, 2026-11-23): each student's rows by their place in the list, read once. The second pass read
    # every row of the build twice for each requirement it looked at (4,500 students and 17,960 rows: 22.65 s, past
    # the build's time limit, where 0.08 s had done). A row is only ever added for, or put in place of a row of, the
    # student being read, so their list stays in the list's order
    rows_of: dict[str, list[int]] = {}
    for i, u in enumerate(st.schedule.unplaced):
        rows_of.setdefault(u.andrew_id, []).append(i)

    def add(aid: str, course: str, reason: str) -> None:
        rows_of.setdefault(aid, []).append(len(st.schedule.unplaced))
        st.schedule.unplaced.append(Unplaced(aid, course, reason))
        listed.add((aid, course))

    for aid in sorted(in_scope):
        definite, cells = ds.requirements(aid)
        mine = st.placed.get(aid, {})
        # each requirement as (the courses that meet it, its cell or None), a definite course first: its row lists
        # every cell that holds it. Read one at a time, so a row added here counts for the requirements after it
        reqs = [((c,), None) for c in definite] + [(tuple(g.courses), g) for g in cells]
        for members, cell in reqs:
            if any(c in mine or (aid, c) in listed for c in members):
                continue
            course, reason, _open = _unmet_row(st, ds, aid, members, cell, untried, released, listed)
            add(aid, course, reason)
        # round 7: then each requirement left with no course whose every row is a held row about another requirement
        # (one that names, held or given, a course outside it) gets its own row, read the same way; a row added here
        # is about each requirement whose own row it would be, word for word (a definite course and a pick of it
        # read the same), and about no other. When every course of it has a row, the held row under the course the
        # rule picks gives way
        # (course, reason) of each row this pass wrote for the student, and of each released row the build made a
        # requirement's own row (round 8: _State.req_rows)
        ours: set[tuple[str, str]] = set(st.req_rows.get(aid, ()))
        for members, cell in reqs:
            if any(c in mine for c in members):
                continue
            under = [st.schedule.unplaced[i] for i in rows_of.get(aid, ()) if st.schedule.unplaced[i].course in members]
            # round 8: a row about it lists it, so its own row's words are worked out only when every row under it may
            # be about another requirement (_about_another without those words), as for a seat or clash row they never
            # are
            if not under or not all(_about_another(st, ds, u, members, None, ours) for u in under):
                continue
            # the held rows that may give way: under a course of it, when every course of it has a row (when a course
            # has two, the last one)
            held_at = {st.schedule.unplaced[i].course: i for i in rows_of[aid]
                       if st.schedule.unplaced[i].course in members and _held_entry(st, st.schedule.unplaced[i]) is not None}
            course, reason, open_ = _unmet_row(st, ds, aid, members, cell, untried, released, listed, held_at)
            if not all(_about_another(st, ds, u, members, reason, ours) for u in under):
                continue
            if open_:
                add(aid, course, reason)
            elif course in held_at:
                st.schedule.unplaced[held_at[course]] = Unplaced(aid, course, reason)
            else:  # every course of it has this pass's row of another requirement: those list it
                continue
            ours.add((course, reason))


def _about_another(st: _State, ds: Dataset, u: Unplaced, members: tuple[str, ...], reason: str | None,
                   ours: set[tuple[str, str]]) -> bool:
    """Round 7: whether a row of a student, under a course of a requirement (`members`, whose own row would say
    `reason`), is about another requirement: a held row this build wrote whose named course is outside it, or a row
    _list_unmet's second pass wrote (`ours`: course and reason; round 8: also a released row the build made a
    requirement's own, _State.req_rows) whose words are not that requirement's own. Every other
    row is about each requirement its course belongs to. Round 8: `reason` None reads a row of that pass as one that
    may be (its words are not compared), so False then means the row is about the requirement whatever its own row
    would say."""
    got = _held_entry(st, u)
    if got is not None:
        return _held_course(ds, *got) not in members
    return (u.course, u.reason) in ours and (reason is None or u.reason != reason)


def _unmet_row(st: _State, ds: Dataset, aid: str, members: tuple[str, ...], cell: PlacementGroup | None,
               untried: set[tuple[str, str]], released: set[tuple[str, str]], listed: set[tuple[str, str]],
               gives_way: Collection[str] = ()) -> tuple[str, str, list[str]]:
    """_list_unmet's row for one requirement with no course: (the course it is under, its reason, the courses of it with
    no row of the student). The course: the rule in _list_unmet's docstring, among the courses with no row when there
    is one, else among `gives_way` (the courses whose held row may give way) when there is one."""
    mine = st.placed.get(aid, {})
    state, pick = ("pick", members[0]) if cell is None else ds.group_state(aid, cell)
    options = [pick] if state == "pick" else ds.fill_options(aid, cell)
    taken = {c: _taken_alternatives(ds, aid, c, mine) for c in options}
    fillable = [c for c in options if st.options(c)]
    free = [c for c in fillable if not taken[c]]
    open_ = [c for c in options if (aid, c) not in listed]
    among = open_ or [c for c in options if c in gives_way] or options
    can = [c for c in among if st.options(c)]
    course = ([c for c in can if not taken[c]] or can or [c for c in among if not taken[c]] or among)[0]
    # the facts. `ask`: the one course the build asks for by its own rules (the course owed as itself, a pick, an
    # undecided cell's first course); "" for a cell the student is spread over, which has no such course
    ask = options[0] if state in ("pick", "") else ""
    # the undecided cells with that first course: a lock released in another course of one of them counted it as met
    # (_settled_defaults), and an untried course of one of them is what it was held back for (_fall_back)
    others = list(dict.fromkeys(
        c for g in ds.groups_for(ds.students[aid].program)
        if ask and g.courses[0] == ask and ds.group_state(aid, g)[0] == "" for c in g.courses[1:]))
    gone = [(c, "") for c in members if (aid, c) in released and c not in mine]
    gone += [(c, ask) for c in others if (aid, c) in released and c not in mine and c not in members]
    waited = [(c, ask) for c in others if (aid, c) in untried] if ask and not taken[ask] and not gone else []
    by_held: dict[tuple[str, ...], list[str]] = {}
    for c in options:
        if taken[c]:
            by_held.setdefault(tuple(taken[c]), []).append(c)
    reason = unmet_reason(options, [(cs, list(held)) for held, cs in by_held.items()], gone, waited,
                          default=ask if cell is not None and state == "" and taken[ask] and free else "",
                          closed=[c for c in options if c not in fillable])
    return course, reason, open_


def _spread_fall_back(st: _State, held_back: list[tuple[str, tuple[str, ...], list[str]]]) -> None:
    """Review (2026-11-21, round 4): the spread cells run() did not ask for on their own, because another request of
    the student was to give a course of them, that have options that request does not cover (_spread_cells), each as
    (andrew id, the cell's courses, those options). Run after the leftovers' retry and before _fall_back: a spread
    comes before a cell's default, so a course placed here still stands in for an undecided cell's first course.

    A student who holds a course of the cell is done: the other request met it. One who holds none is placed in one of
    the options left the way a spread request is (_place_any: the first, then the others; never past a room), or
    listed once, under the first, with the reason. As in _fall_back, a course of the cell the time limit left untried
    means the other request has not failed and its row lists the cell, so nothing is added; and out of time here, the
    option is listed with STOPPED_REASON (owed, not tried). An option the fire limit holds (_State.hold) or that
    already keys a pick of the student is not tried again."""
    if not held_back:
        return
    untried = {(u.andrew_id, u.course) for u in st.schedule.unplaced if u.reason == STOPPED_REASON}
    for aid, cell, options in held_back:
        if any((aid, c) in st.schedule.assignments or (aid, c) in untried for c in cell):
            continue
        rest = [c for c in options if (aid, c) not in st.hold and (aid, c) not in st.alternatives]
        if not rest:
            continue
        # QUESTIONS.md 3 (2026-11-23): never an option that would be a second course of a cell the student now holds
        # a course of; with none left, the student is listed so a person decides
        fit = [c for c in rest if not _would_double(st, aid, c)]
        if not fit:
            continue
        rest = fit
        first = rest[0]
        st.alternatives[(aid, first)] = rest[1:]
        if st.out_of_time("improve"):
            reason = STOPPED_REASON
        elif _place_any(st, aid, first):
            continue
        else:
            reason = _final_reason(st, aid, first)
        st.schedule.unplaced = [u for u in st.schedule.unplaced if (u.andrew_id, u.course) != (aid, first)]
        st.schedule.unplaced.append(Unplaced(aid, first, reason))


def _cover_cells(st: _State, ds: Dataset, in_scope: set[str]) -> None:
    """QUESTIONS.md 4 and 5 (decided 2026-11-23): the last step that places a course. A cell of a student the build
    covers that is spread (fill_by_seats) or undecided (group_state "") is met by any course of it (validate_schedule,
    final-check.ts requirementsOf). One the student still holds no course of, with no row listed for any of its
    courses, would be neither placed nor listed, and Mark final would refuse the version. Two shapes reach here: a
    first course held back for a cell that a course of another cell was to meet, when that course met only the other
    cell (question 4), and a cell settled by a released lock the build did not place again (question 5).

    Try its first course (undecided) or an eligible spread option with the normal seat and conflict rules. The final
    requirement pass explains any remaining gaps against the finished schedule. Out of time, an otherwise eligible
    request is listed with STOPPED_REASON (owed, not tried)."""
    listed = {(u.andrew_id, u.course) for u in st.schedule.unplaced}
    for aid in sorted(in_scope):
        cells = ds.fill_by_seats(aid) + [g for g in ds.groups_for(ds.students[aid].program)
                                         if ds.group_state(aid, g)[0] == ""]
        for g in cells:
            options = ds.fill_options(aid, g) if ds.group_state(aid, g)[0] else [g.courses[0]]
            if not options:
                continue
            held = _holds(st, aid)
            if held & set(g.courses) or any((aid, c) in listed or (aid, c) in st.hold for c in g.courses):
                continue
            fit = [c for c in options if st.options(c) and not _would_double(st, aid, c)]
            if not fit:
                continue
            first = fit[0]
            if st.stopped is not None:
                continue  # earlier stopped rows retain their relationship to this cell in _list_unmet
            if st.out_of_time("improve"):
                st.schedule.unplaced.append(Unplaced(aid, first, STOPPED_REASON))
                listed.add((aid, first))
            elif len(fit) > 1:
                st.alternatives[(aid, first)] = fit[1:]
                _place_any(st, aid, first)
            else:
                _place_course(st, aid, first, st.options(first))


@dataclass(frozen=True)
class BalanceFlag:
    """PR 3 (2026-11-10, Parth's decision 1): a student a balancing move put against a conflict-sheet "avoid if" note
    or into a Friday overlap. Evenness ranks above both, so the move is made and the student named, never hidden."""
    andrew_id: str
    course: str
    from_key: str
    to_key: str
    avoid_if: bool
    friday: bool

    def why(self) -> str:
        parts = (["against an 'avoid if' note"] if self.avoid_if else []) + (["into a Friday overlap"] if self.friday else [])
        return " and ".join(parts)

    def words(self) -> str:
        return f"{self.andrew_id} {self.from_key} -> {self.to_key} ({self.why()})"


def _long_count(sections: list[Section], settings: Settings) -> int:
    """Long mini-days in one timetable: a day (per mini) whose first class starts more than max_day_span_minutes before
    its last one ends."""
    long = 0
    for mini in ("1", "2"):
        spans: dict[str, tuple[int, int]] = {}
        for sec in sections:
            if mini in sec.minis():
                for m in sec.meetings:
                    for day in m.days:
                        lo, hi = spans.get(day, (m.start, m.end))
                        spans[day] = (min(lo, m.start), max(hi, m.end))
        long += sum(hi - lo > settings.max_day_span_minutes for lo, hi in spans.values())
    return long


def _rebalance(st: _State, students: set[str], stage: str = "balance", *,
               preview_courses: set[str] | None = None) -> int:
    """Even each course out (PR 3, 2026-11-10; the rule is balance.py's).

    The engine moves toward each course's move target (balance.move_targets: by typed max within each room's reach,
    never below a section's fixed rows) until the course's gap, the largest deviation from target less the smallest, is
    at most BALANCE_BAND. A move takes one unlocked student of `students` from a section at the top of the course (or
    into one at the bottom) to a section at least a seat further below its target, so each move narrows the pair and
    the sum of squared deviations falls: a sweep ends (the targets are read once per sweep, so this holds inside one
    sweep, not across them). The destination needs a balancing seat (balance.balance_seat: a
    seat under its max; past the max only when its target is, and then only a seat its room has at that moment; an
    untimed section past its max on evenness alone), and the student no Monday-to-Thursday clash there. The courses
    are swept in order, again and again until a sweep moves nobody (BALANCE_SWEEPS at most): one course's moves can
    free a seat in a room another course meets in at that time. A sweep that brings every section back to a count an
    earlier sweep of this pass had also ends the pass: the sweeps were going round in a circle.

    Soft costs no longer veto a move (until PR 3 a move whose cost passed weight_balance was refused, so an "avoid if"
    note kept a course at 30 / 12): among the holders of every narrowing pair, one whose day gets no longer moves first,
    then the cheapest. Each moved student's first section is kept (_State.balance_origin); once the schedule is final,
    a student whose balancing left their cost higher is counted (Schedule.balance_costly) and one it left against an
    "avoid if" note or in a Friday overlap is flagged (Schedule.balance_flags, decision 1: _flag_balance_moves). Locked
    rows and exempt students never move (an exempt student has no row). The clock is checked per move, stage "balance" (time set aside
    at the end: BALANCE_RESERVE_S); out of time, every move made so far stands."""
    moves = 0
    # the unlocked students of `students` in each section, read once (second pass, 2026-11-05: every candidate pair
    # read the whole assignment list before, a scan of the term per pair on a 15,000-row build) and kept up to date
    holders: dict[str, list[str]] = {}
    for (aid, c), key in st.schedule.assignments.items():
        if aid in students and not st.is_locked(aid, c):
            holders.setdefault(key, []).append(aid)
    courses = st.offered_courses()
    if preview_courses is not None:
        courses = {c: sections for c, sections in courses.items() if c in preview_courses}
    # 2026-11-19 (review of #140): the sweep over the courses is repeated until one moves nobody (BALANCE_SWEEPS at
    # most, and never once the time is up). It ran once: a course held by a room a later course then moved students
    # out of stayed uneven, and the report said a move was left ("build again") that a rebuild never made
    # the counts each sweep of this pass ended on. Targets follow the counts, so two sweeps can undo each other (a
    # section held at its room's seats gives a student away, the seat is free again, the next sweep moves one back):
    # a sweep that ends on counts seen before ends the pass, or the same moves were made BALANCE_SWEEPS times over
    loads_seen = {tuple(sorted(st.load.items()))}
    for _sweep in range(BALANCE_SWEEPS):
        before = moves
        for course, sections in courses.items():
            if len(sections) < 2:
                continue
            keys = [x.key for x in sections]
            # the course's total and its fixed rows do not change while its own students move inside it, so the
            # targets are read once per sweep. Another course's moves in a room it shares change what a section can
            # reach, so they are read again on the next sweep
            target = move_targets(sections, st.load, st.occ, st.fixed)
            # (student, from, to) -> _judge_move's answer: a student's timetable changes only when they move, so their
            # entries are dropped then
            seen: dict[tuple[str, str, str], tuple[bool, float, bool, bool]] = {}

            def judge(aid: str, hi: Section, lo: Section) -> tuple[bool, float, bool, bool]:
                got = seen.get((aid, hi.key, lo.key))
                if got is None:
                    got = seen[(aid, hi.key, lo.key)] = _judge_move(st, aid, course, hi, lo)
                return got

            for _ in range(10_000):
                # `stage`: the pass in the middle of the build stops at the reserve like the other improve steps
                # (PR #140 review, Bugbot: reading "balance" there let it spend the reserved seconds and starve
                # capacity relief, long-day shortening and the retry); only the last pass uses the time set aside
                if st.out_of_time(stage):  # the moves made so far stand, and are judged below
                    break
                dev = {k: st.load[k] - target[k] for k in keys}
                top, bottom = max(dev.values()), min(dev.values())
                if even(top - bottom):
                    break
                best = None
                for hi in sections:
                    for lo in sections:
                        d = dev[hi.key] - dev[lo.key]
                        # a gap-narrowing pair: more than a seat apart (a pair a seat apart would swap its deviations
                        # and move straight back), with the source at the top of the course or the destination at its
                        # bottom
                        if d <= 1 + 1e-9 or (dev[hi.key] < top - 1e-9 and dev[lo.key] > bottom + 1e-9):
                            continue
                        if not holders.get(hi.key) or not balance_seat(st.occ, st.load, lo, target):
                            continue
                        if preview_courses is not None and (hi.units != lo.units or hi.mini != lo.mini or
                                (st.occ.seats_left(st.load, lo.key) or 0) <= 0):
                            continue
                        for aid in holders[hi.key]:
                            if st.conflicts(aid, lo):
                                continue
                            adds_long, delta, adds_avoid, _adds_friday = judge(aid, hi, lo)
                            if preview_courses is not None and (adds_long or adds_avoid or
                                    any(validator.friday_overlap(lo, other) and not validator.friday_overlap(hi, other)
                                        for held, other in st.placed[aid].items() if held != course) or
                                    st.wishes.get((aid, course)) == hi.key or validator.exempt(st.ds, aid, course)):
                                continue
                            rank = (adds_long, delta, -d, hi.key, lo.key, aid)
                            if best is None or rank < best[0]:
                                best = (rank, aid, hi, lo)
                if best is None:
                    break
                _rank, aid, hi, lo = best
                # judged on the final schedule (_flag_balance_moves)
                st.balance_origin.setdefault((aid, course), hi.key)
                st.remove(aid, course)
                st.add(aid, lo)
                holders[hi.key].remove(aid)
                holders.setdefault(lo.key, []).append(aid)
                for k in [k for k in seen if k[0] == aid]:
                    del seen[k]
                moves += 1
        loads = tuple(sorted(st.load.items()))
        if moves == before or loads in loads_seen or st.out_of_time(stage):
            break
        loads_seen.add(loads)
    return moves


def _judge_move(st: _State, aid: str, course: str, frm: Section, to: Section) -> tuple[bool, float, bool, bool]:
    """What moving `aid` from `frm` to `to` in `course` does to their week, the rest of it as it stands: (adds a long
    day, the change in their soft cost, puts them against an "avoid if" note, puts them into a Friday overlap)."""
    rest = [x for c, x in st.placed[aid].items() if c != course]
    adds_long = _long_count(rest + [to], st.settings) > _long_count(rest + [frm], st.settings)
    ignore = {course}
    delta = st.cost(aid, to, ignore, include_balance=False) - st.cost(aid, frm, ignore, include_balance=False)
    avoid = _soft_constraint_cost(st, aid, to) > _soft_constraint_cost(st, aid, frm)
    friday = sum(validator.friday_overlap(to, x) for x in rest) > sum(validator.friday_overlap(frm, x) for x in rest)
    return adds_long, delta, avoid, friday


def _flag_balance_moves(st: _State) -> None:
    """PR 3 (Parth's decision 1), read once on the final schedule: every student a balancing pass moved, judged from the
    section they held before their first balancing move to the one they end in (a later pass, the capacity relief or a
    shorter-day move may have moved them again, or back), so each flag names the section the student is really in and
    a student moved by both balancing passes is one change. Sets Schedule.balance_costly and balance_flags."""
    st.schedule.balance_costly = 0
    st.schedule.balance_flags = []
    for (aid, course), was_key in sorted(st.balance_origin.items()):
        now = st.placed.get(aid, {}).get(course)
        if now is None or now.key == was_key:
            continue
        was = st.ds.sections[was_key]
        _long, delta, avoid, friday = _judge_move(st, aid, course, was, now)
        if delta > 1e-9:
            st.schedule.balance_costly += 1
        if avoid or friday:
            st.schedule.balance_flags.append(BalanceFlag(aid, course, was.key, now.key, avoid, friday))


def _friday_pairs(sections: list[Section]) -> int:
    """Permitted Friday overlaps in one timetable (each pair once), the soft cost the swaps and moves weigh too."""
    return sum(1 for i, a in enumerate(sections) for b in sections[i + 1:] if validator.friday_overlap(a, b))


def _shorten_days(st: _State, students: set[str]) -> int:
    """Shorten long days (the owner's invariant 3: spread a student's day times when an alternate exists), with two
    kinds of change per round, never a Mon–Thu conflict and never a seat past the limit.

    1. A **move** (2026-11-05): a student with a long day goes to a sibling section with a free seat when that gives
       them fewer long days, lowers their own timetable cost (long day, stacking, Friday overlaps, conflict-sheet
       notes), and keeps the course even: PR 3 (2026-11-10) reads the course's gap from its move target
       (balance.course_gap, the rebalance pass's own measure), and a move may not widen a gap that is above
       BALANCE_BAND, nor take one within it past it (evenness, the owner's second rule, comes before a shorter day).
       "May not leave it above 2" would freeze the courses locked rows keep above 2. Until PR 3 each section kept its
       own band around its share, so two sections could end 4 apart and this pass could undo the rebalance (10 / 10 ->
       8 / 12). Before this the pass only swapped, so a student alone with a long day stayed long while
       a sibling had seats (on a 3,800-student synthetic term 709 of 762 long days had such a seat).
    2. A **swap** of unlocked sections of the same course between two students, preserving every section load, when
       the combined timetable cost falls and neither student gets more long mini-days. The timetable cost counts
       permitted Friday overlaps (FRIDAY_OVERLAP_COST) as the placement does, so a swap never trades a long day for
       Friday overlaps unknowingly.
    Bound candidate checks so dense terms cannot search forever, and (round 10, L1) check the clock with each one and
    each student.
    """
    if st.settings.weight_long_day <= 0:
        return 0
    checks, changes = 0, 0

    def quality(sections):
        return (_long_count(sections, st.settings),
                _personal_cost(sections, st.settings) + FRIDAY_OVERLAP_COST * _friday_pairs(sections))

    def try_move(aid: str, mine: list[Section], before: tuple[int, float]) -> bool:
        """One move for `aid` that cuts their long days at a lower timetable cost and does not widen the course's gap
        above the band; the loads of the two sections change by one."""
        for old in sorted(mine, key=lambda x: x.key):
            if st.is_locked(aid, old.course):
                continue
            siblings = st.options(old.course)
            if len(siblings) < 2 or all(x.key != old.key for x in siblings):
                continue
            target = move_targets(siblings, st.load, st.occ, st.fixed)  # the course's total does not change in a move
            keys = [x.key for x in siblings]
            gap = course_gap(st.load, target, keys)
            rest = [x for x in mine if x.course != old.course]
            st.remove(aid, old.course)  # both costs read the timetable without this course
            keep = st.cost(aid, old, include_balance=False)
            best: tuple[bool, float, str, Section] | None = None
            for alt in siblings:
                if alt.key == old.key or not _under_max(st, alt) or st.conflicts(aid, alt):  # never past a max for a shorter day
                    continue
                after = {k: st.load[k] for k in keys}  # the student is lifted out above: the loads read without them
                after[alt.key] += 1
                if course_gap(after, target, keys) > max(gap, BALANCE_BAND) + 1e-9 or quality(rest + [alt])[0] >= before[0]:
                    continue
                c = st.cost(aid, alt, include_balance=False)
                # a seat under the max before a raised section's seat past it (PR #131 review, Codex), then the cost
                rank = (not _under_max(st, alt), c, alt.key)
                if c < keep - 1e-9 and (best is None or rank < best[:3]):
                    best = (*rank, alt)
            st.add(aid, best[3] if best else old)
            if best:
                current.pop(aid, None)  # the swap phase reads each student's quality from a cache
                return True
        return False

    current: dict[str, tuple[int, float]] = {}  # each student's quality as they stand (a partner's is read per check)

    def current_quality(a: str) -> tuple[int, float]:
        q = current.get(a)
        if q is None:
            q = current[a] = quality(list(st.placed.get(a, {}).values()))
        return q

    def try_swap(aid: str, holders: dict[str, set[str]], stop_at: int) -> bool:
        """One swap for `aid` (a long-day student) with a student of a sibling section; False when none helps or the
        check budget (the build's, or this student's share of it, `stop_at`) is spent."""
        nonlocal checks
        mine = list(st.placed.get(aid, {}).values())
        before = current_quality(aid)
        for old in sorted(mine, key=lambda x: x.key):
            if st.is_locked(aid, old.course):
                continue
            rest = [x for x in mine if x.course != old.course]
            for target in st.options(old.course):
                if target.key == old.key or st.conflicts(aid, target):
                    continue
                # the mover's own outcome depends on the target alone (second pass: it was recomputed per partner, and
                # partners of a target that gives the student more long days were checked for nothing)
                after = quality(rest + [target])
                if after[0] > before[0]:
                    continue
                for other in sorted(holders.get(target.key, ())):
                    if other == aid or st.is_locked(other, old.course):
                        continue
                    checks += 1
                    if checks > min(SWAP_CHECKS, stop_at) or st.out_of_time("improve"):
                        return False
                    if st.conflicts(other, old):
                        continue
                    other_before = current_quality(other)
                    theirs = list(st.placed[other].values())
                    other_after = quality([x for x in theirs if x.course != old.course] + [old])
                    if (other_after[0] <= other_before[0]
                            and after[1] + other_after[1] < before[1] + other_before[1] - 1e-8):
                        st.remove(aid, old.course)
                        st.remove(other, old.course)
                        st.add(aid, target)
                        st.add(other, old)
                        holders[old.key].discard(aid)
                        holders[target.key].discard(other)
                        holders.setdefault(target.key, set()).add(aid)
                        holders.setdefault(old.key, set()).add(other)
                        current[aid], current[other] = after, other_after
                        return True
        return False

    for _ in range(3):
        changed = False
        # 1. moves, for every student with a long day (cheap: their courses times the sibling sections)
        for aid in sorted(students):
            if st.out_of_time("improve"):
                return changes
            mine = list(st.placed.get(aid, {}).values())
            before = quality(mine)
            while before[0] and try_move(aid, mine, before):
                changes += 1
                changed = True
                mine = list(st.placed[aid].values())
                before = quality(mine)
        # 2. swaps, each long-day student against the students of the sibling sections only (2026-11-05: against
        # every student before, so the check budget ran out within the first few students of a large term and the
        # rest were never looked at), while the check budget lasts. Second pass (2026-11-05): a spent budget ends the
        # swapping, not the rounds: the next round's moves still run (it returned from here before, so on the
        # synthetic term 96 students kept a long day a later move pass shortened).
        if checks <= SWAP_CHECKS:
            holders: dict[str, set[str]] = {}
            for other, courses in st.placed.items():
                if other in students:
                    for sec in courses.values():
                        holders.setdefault(sec.key, set()).add(other)
            for aid in sorted(students):
                if st.out_of_time("improve"):
                    return changes
                if checks > SWAP_CHECKS:
                    break
                stop_at = checks + SWAP_CHECKS_PER_STUDENT  # this student's share, so the first few do not spend it all
                while current_quality(aid)[0] and try_swap(aid, holders, stop_at):
                    changes += 1
                    changed = True
        if not changed:
            break
    return changes


def _relieve_capacity(st: _State, students: set[str]) -> int:
    """Move unlocked students out of over-capacity sections wherever a seat-respecting placement exists.

    Each student is lifted out of the full section and placed again with capacity as a hard limit (a free seat in
    another section, or a repair that moves one of their other courses). If that is impossible they go back.
    Round 10 (L1): the clock is checked per section and per student; out of time, the moves made so far stand."""
    moved = 0
    for _ in range(5):  # a move frees a seat that may let another student out of a different full section
        round_moves = 0
        for course, sections in st.offered_courses().items():
            for sec in sections:
                if not st.occ.over_by(st.load, sec.key):  # issue #114: over its own max or its room's pooled limit
                    continue
                if st.out_of_time("improve"):
                    return moved + round_moves
                for aid in sorted(a for (a, c), k in st.schedule.assignments.items() if c == course and k == sec.key):
                    if not st.occ.over_by(st.load, sec.key):
                        break
                    if st.out_of_time("improve"):
                        return moved + round_moves
                    if aid not in students or st.is_locked(aid, course):
                        continue
                    st.remove(aid, course)
                    if _place_with(st, aid, course, sections):
                        round_moves += 1
                    else:
                        st.add(aid, sec)
        moved += round_moves
        if not round_moves:
            break
    return moved


def clashing_locks_to_release(ds: Dataset, base: Schedule, in_scope: set[str]) -> set[tuple[str, str]]:
    """Of a student's locked base rows that meet at once Monday to Thursday (Section.conflicts_with: a Friday overlap
    or two minis at one clock time are no clash), the (andrew_id, course) pairs to release (the Builder's decision 1,
    2026-11-05): for each clashing pair the side that is easier to move, the course with more sections this term or,
    on a tie, the later section key (the clients' sideToMove rule, build-schedule-seed.ts releaseLockedClashes, so both
    sides pick the same row), unless only the OTHER side has another section clear of the student's rows still locked
    (seats aside): then that side is released instead (the clients' "fits" flip; PR #131 review: the two rules read the
    same pairs the same way, tests/test_locked_clashes.py pins the flip). One pass over the pairs in key order:
    releasing a row never makes a clash, so the locked rows left are pairwise clash-free. Students outside the run's
    scope are left alone (their rows are kept as-is)."""
    by_student: dict[str, list[tuple[str, str]]] = {}
    for (aid, course), key in base.assignments.items():
        if (aid, course) in base.locked and aid in in_scope and aid in ds.students and key in ds.sections:
            by_student.setdefault(aid, []).append((course, key))
    # 2026-11-20: a Z section is no alternate (the build never places a student there), so it counts neither in the
    # section count nor in fits; twin of the clients' alternatesFor and sideToMove
    courses = {c: [s for s in secs if not s.z_section] for c, secs in ds.courses().items()}
    n_sections = {c: len(secs) for c, secs in courses.items()}
    out: set[tuple[str, str]] = set()

    def fits(aid: str, rows: list[tuple[str, str]], course: str, key: str) -> bool:
        # another section of the course clear of the student's other rows still locked (the clients' alternatesFor fits)
        others = [ds.sections[k] for c, k in rows if c != course and (aid, c) not in out]
        return any(not any(validator.clash(s, o) for o in others) for s in courses.get(course, []) if s.key != key)

    for aid, rows in by_student.items():
        rows.sort(key=lambda r: r[1])
        for i, (ca, ka) in enumerate(rows):
            for cb, kb in rows[i + 1:]:
                if (aid, ca) in out or (aid, cb) in out or not validator.clash(ds.sections[ka], ds.sections[kb]):
                    continue
                na, nb = n_sections.get(ca, 0), n_sections.get(cb, 0)
                move, other = ((ca, ka), (cb, kb)) if na > nb or (na == nb and ka >= kb) else ((cb, kb), (ca, ka))
                if not fits(aid, rows, *move) and fits(aid, rows, *other):
                    move = other
                out.add((aid, move[0]))
    return out


def kept_rows(ds: Dataset, base: Schedule | None, in_scope: set[str]
              ) -> tuple[set[tuple[str, str]], set[tuple[str, str]], list[tuple[tuple[str, str], str]]]:
    """The base rows a build keeps as they are: (the locks released because two of one student's locked rows clash
    Monday to Thursday, the locks kept, the kept rows (pair, section key) in pair order: every kept lock and every row
    of a student outside the build's scope). engine.run and room_check read the same rows (PR 4b-1: room_check runs on
    exactly what the build will use)."""
    if base is None:
        return set(), set(), []
    # 2026-11-05 (the Builder's decision 1): two locked rows of one student that meet at once Monday to Thursday are
    # not both kept. The side that is easier to move is left to the placement like any unlocked row; the other stays
    # locked. The Build pages work out the same side for their question and warnings, and send the rows still locked
    # (round 8: build-schedule-seed.ts lockedStart), so this is where a released row becomes a request of its own course;
    # it is also the engine's own guarantee that its answer never carries a clash the files could avoid.
    released = clashing_locks_to_release(ds, base, in_scope)
    locked = base.locked - released
    kept = [(pair, key) for pair, key in sorted(base.assignments.items())
            if (pair in locked or pair[0] not in in_scope) and key in ds.sections and pair[0] in ds.students]
    return released, locked, kept


def office_load(ds: Dataset, kept: list[tuple[tuple[str, str], str]]) -> dict[str, int]:
    """section key -> the office's own load: prior enrollment plus the kept rows (kept_rows)."""
    office = {k: s.enrolled for k, s in ds.sections.items()}
    for _pair, key in kept:
        office[key] += 1
    return office


@dataclass
class RoomCheck:
    """PR 4b-1: what the next build will do with rooms, before it runs (webapi.op_room_check): each saved decision's
    status, the recommendations, the rooms no room fits and the units that can't be sized, on the office's own load."""
    statuses: list[DecisionStatus]
    plan: RoomPlan
    dataset: Dataset  # the dataset with the decisions that still apply applied


def room_check(ds: Dataset, base: Schedule | None = None, programs: set[str] | None = None,
               decisions: list[Decision] | None = None) -> RoomCheck:
    """The rooms as the next build will find them: the same kept rows (kept_rows) and the same decisions engine.run
    applies, then the recommendations on what is left (room_moves.plan_room_moves, report-only)."""
    ds = with_sheet_seats(ds)  # the seats the build reads (engine.run)
    in_scope = {a for a, s in ds.students.items() if programs is None or s.program in programs}
    _released, _locked, kept = kept_rows(ds, base, in_scope)
    office = office_load(ds, kept)
    moved, statuses, plan = recommend(ds, decisions or [], office)
    return RoomCheck(statuses, plan, moved)


@dataclass(frozen=True)
class FireOut:
    """2026-11-11 (the fire limit, Parth): one student the build took out of a room its kept rows put past its seats.
    `to_key`: the section of the course they were transferred to, where they stay LOCKED (Parth's process: "transfer
    students to a section with space"; his answers: locked students stay, and the admin is told); None: left unplaced
    in that course, with reason(). Every one was a locked row that is neither the Master sheet's own nor
    saved with the room confirmed (2026-11-20, the owner; those stay where they are). `avoid_if` /
    `friday`: the transfer put them against a conflict-sheet "avoid if" note or into a Friday overlap, read on the final
    schedule (never a Monday-to-Thursday clash). `instead`: left out while the files ask for another course of the same
    choice group, which the build asked for instead (never both)."""
    andrew_id: str
    course: str
    from_key: str
    to_key: str | None
    room: str
    seats: int
    days: str
    start: int
    end: int
    mini: str
    avoid_if: bool = False
    friday: bool = False
    instead: str | None = None

    def reason(self) -> str:
        """"no seat: HBH A301 is full on F 11:00AM-12:20PM in Mini 1 (150 seats); the room can't be overfilled"."""
        tail = f"; {self.instead}, its alternative in the files, is asked for instead" if self.instead else ""
        return (f"{FULL_REASON}: {self.room} is full on {when_words(self.days, self.start, self.end, self.mini)} "
                f"({self.seats} seats); {FIRE_REASON}{tail}")

    def as_dict(self) -> dict:
        return {"andrew_id": self.andrew_id, "course": self.course, "from": self.from_key, "to": self.to_key,
                "room": self.room, "seats": self.seats, "days": self.days, "start": self.start,
                "end": self.end, "mini": self.mini, "avoid_if": self.avoid_if, "friday": self.friday,
                "instead": self.instead}


@dataclass(frozen=True)
class FireOutside:
    """A room still past its seats once the fire limit has taken every student of the build's programs it could: the
    rest are students OUTSIDE the build's programs (kept as they are, never this build's to move) and prior
    enrollment. Reported, never changed (`students`: (andrew ID, section key) of those outside rows)."""
    room: str
    seats: int
    days: str
    start: int
    end: int
    mini: str
    students: tuple[tuple[str, str], ...]

    def as_dict(self) -> dict:
        return {"room": self.room, "seats": self.seats, "days": self.days, "start": self.start, "end": self.end,
                "mini": self.mini, "students": [{"andrew_id": a, "section": k} for a, k in self.students]}


def _fire_target_ok(st: _State, x: Section, own: dict[str, int]) -> bool:
    """Whether section `x` may take one more student the fire limit moves. A timed section: the build's seat rule (its
    room's seats and every shared moment; _has_room). A section with no meeting time (TBA, DNM) has no room or time
    limits (Parth's rule: balance.py, occupancy.lift_untimed, room-fix.ts #143), so only its own max holds it: a target
    while under it, and never one with no max on file (nothing would stop the whole room landing there)."""
    if not x.meetings:
        return 0 < own[x.key] and st.load[x.key] < own[x.key]
    return _has_room(st, x)


def _fire_limit(st: _State, in_scope: set[str],
                keep_past_room: frozenset[tuple[str, str]] = frozenset()) -> tuple[list[FireOut], list[FireOutside]]:
    """The fire limit (module docstring, step 7), run on the kept rows before anyone is placed: every room they put
    past its seats at a moment is brought back to them, one student at a time, from the rows of students the build
    covers (`in_scope`; a student outside the build's programs is never moved: FireOutside reports what is left).
    2026-11-20 (the owner): a pair in `keep_past_room` (the Master sheet's own placement, or a row a person saved with
    the room confirmed: room_keep.protected_pairs) is never chosen. It still counts in the room's load, so a room the
    protected rows alone fill past its seats stays there, and only the other locked rows are moved out of it. A
    transfer goes only to a section the build may fill (models.build_may_fill: never a Z section, never a TBA class
    when the term said no). The
    section to take from is the one furthest past its own max (its typed max when the dataset records one, else its
    limit; a section with no max is never past it), then the larger, then by key; within it, a student with another
    section of the course that has a seat (_fire_target_ok) and meets at a time they are free is transferred there
    first, LOCKED (one under its max first, then the least past its own max, then by key); else the first by Andrew ID
    is taken out, unlocked, for engine.run to release into the demand (the placement may still seat them; a row it
    can't keeps FireOut.reason()). Prior enrollment is never moved: a room its enrolled students alone fill past its
    seats stays (room_flags names it). Returns everyone moved or taken out in order, and the rooms left past their seats
    by rows outside the build's programs once it took the build's own students from them (a moment it never took from is
    left to room_flags).

    Codex review (#144): it ran 71 s on 3,000 students locked in a 10-seat section (every removal rebuilt the room
    index and searched every student against the whole section list). The room table and index are built once (the
    dataset does not change here, only the load); each over-full moment is brought back to its seats in one go, in the
    same order as one student at a time (a transfer never fills a room, so the first over-full moment stays the first
    until it is fixed); for each student taken, the sections of the course that could take one more are worked out
    once (none: the first by Andrew ID is taken out at once, no student is searched), and each student's clash-free
    sections are kept until that student moves (a take-out can free a seat in a sibling, through a room it shares or the
    student's own week, so nothing about the siblings is remembered: EGM review of round 4). A transfer must also fit
    the room seats the fire limit counts, so it never refills a room and the pass always ends (since round 5 the
    sheet's seats are on the rows, room_moves.with_sheet_seats, so this agrees with _has_room; it stays as a cheap
    second guard). Past the deadline it stops looking
    for transfers but still takes every student it must, so no room is ever left past its seats."""
    own = own_max(st.ds)
    table, rooms = room_table(st.ds), _Rooms(st.ds)
    holders: dict[str, set[str]] = {}
    outside: dict[str, set[str]] = {}
    for (aid, course), key in st.schedule.assignments.items():
        if aid in in_scope and (aid, course) in keep_past_room:
            continue  # protected: counted in the room, never chosen
        (holders if aid in in_scope else outside).setdefault(key, set()).add(aid)
    sections_of: dict[str, list[Section]] = {}
    clash_free: dict[str, dict[str, frozenset[str]]] = {}  # student -> course -> the sections they don't clash with

    def siblings(course: str) -> list[Section]:
        if course not in sections_of:
            # only a section the build may fill takes a transfer (never a Z section, never a TBA class after a No)
            sections_of[course] = [x for x in st.ds.sections_for(course) if build_may_fill(x, st.settings.place_tba)]
        return sections_of[course]

    def fits_one_more(x: Section) -> bool:
        """Whether one more student in `x` keeps every room it meets in (the fire limit's own table) within its seats."""
        for m in x.meetings:
            name = _room_of(x, m)
            if name not in table:
                continue
            for half in x.minis():
                for d in m.days:
                    for t in rooms.points(name, d, half, m.start, m.end):
                        if sum(st.load[k] for k, _ in rooms.moment(name, d, half, t)) + 1 > table[name][1]:
                            return False
        return True

    def free_for(aid: str, course: str) -> frozenset[str]:
        mine = clash_free.setdefault(aid, {})
        if course not in mine:
            mine[course] = frozenset(x.key for x in siblings(course) if not st.conflicts(aid, x, {course}))
        return mine[course]

    out: list[FireOut] = []
    touched: set[tuple] = set()  # the moments the pass took students from
    budget = 2 * len(st.schedule.assignments) + 10  # a bound the pass never reaches (each step fixes a seat)
    while budget > 0:
        event = next(((room, seats, half, start, end, members)
                      for room, seats, _d, half, members, start, end in over_moments(st.ds, st.load, table, rooms)
                      if any(holders.get(k) for k, _ in members)), None)
        if event is None:
            break
        room, seats, half, start, end, members = event
        touched.add((room, start, end, tuple(k for k, _ in members)))
        at = dict(members)
        # the words name the section's meeting days there ("MW") and the half only when a mini makes the room full in
        # that half alone (a moment of full-semester sections is full in both)
        mini = half if any(st.ds.sections[k].mini != "F" for k in at) else "F"
        ordered = {k: sorted(holders.get(k, ())) for k in at}  # by Andrew ID, once for this moment
        while sum(st.load[k] for k in at) > seats and budget > 0:
            budget -= 1
            here = [k for k in at if ordered[k]]
            if not here:
                break  # only students outside the build's programs (or prior enrollment) are left past the seats
            key = min(here, key=lambda k: (-((st.load[k] - own[k]) if own[k] else 0), -st.load[k], k))
            sec = st.ds.sections[key]
            ids = ordered[key]
            late = st.deadline is not None and st.clock() >= st.deadline - st.reserve_s
            # the sections of the course that could take one more now (whoever it is)
            room_in = {x.key: x for x in siblings(sec.course)
                       if x.key != key and _fire_target_ok(st, x, own) and fits_one_more(x)} if not late else {}
            found = None
            for a in ids if room_in else ():
                free = [room_in[k] for k in free_for(a, sec.course) if k in room_in]
                if free:
                    # one under its max first, then the one least past its own max (the course stays as even as it
                    # can: the owner's order spreads a course evenly first), then by key
                    found = (a, min(free, key=lambda x: (not _under_max(st, x),
                                                        st.load[x.key] - own[x.key] if own[x.key] else st.load[x.key], x.key)))
                    break
            aid, to = found or (ids[0], None)
            clash_free.pop(aid, None)  # their week changes
            pair = (aid, sec.course)
            st.remove(aid, sec.course)
            holders[key].discard(aid)
            ids.remove(aid)
            if to is not None:
                st.add(aid, to)  # still locked: the pair stays in Schedule.locked, in its new section
                holders.setdefault(to.key, set()).add(aid)
            else:
                st.schedule.locked.discard(pair)
            out.append(FireOut(aid, sec.course, key, to.key if to else None, room, seats,
                               sec.meetings[at[key]].days, start, end, mini))
    # what is still past its seats with rows outside the build's programs in it, once per room, set of classes and time
    left: dict[tuple, dict] = {}
    for room, seats, d, half, members, start, end in over_moments(st.ds, st.load, table, rooms):
        rows = sorted((a, k) for k, _ in members for a in outside.get(k, ()))
        # only a moment the pass took students from and had to leave past its seats: one it never touched holds only
        # protected rows, outside rows and prior enrollment, and webapi.kept_over_note names it with its amount
        if not rows or (room, start, end, tuple(k for k, _ in members)) not in touched:
            continue
        g = left.setdefault((room, seats, tuple(k for k, _ in members), start, end), {"days": [], "halves": set(), "rows": rows})
        if d not in g["days"]:
            g["days"].append(d)
        g["halves"].add(half)
    kept = [FireOutside(room, seats, "".join(g["days"]), start, end,
                        "1" if g["halves"] == {"1"} else "2" if g["halves"] == {"2"} else "F", tuple(g["rows"]))
            for (room, seats, _keys, start, end), g in left.items()]
    return out, kept


def run(
    ds: Dataset,
    settings: Settings | None = None,
    base: Schedule | None = None,
    programs: set[str] | None = None,
    timings: dict | None = None,
    deadline: float | None = None,
    clock: Callable[[], float] = time.perf_counter,
    balance_reserve: float | None = None,
    decisions: list[Decision] | None = None,
    keep_past_room: frozenset[tuple[str, str]] = frozenset(),
) -> Schedule:
    """Build a schedule.

    ``base``: an earlier schedule. Its locked assignments are kept as-is, and
    every assignment of a student outside ``programs`` is kept and counted
    against section loads (so shared courses like ODI stay balanced).
    ``programs``: limit the run to these programs (e.g. {"BIDA"} for the pilot).
    ``timings``: if given, filled with milliseconds per stage (inputs, place, second_pass, rebalance).
    ``deadline`` (round 10, L1): a time on ``clock`` (perf_counter seconds unless a test passes its own) by which
    the build stops with the best valid schedule so far; the result's ``stopped_early`` names the stage. None: no
    limit (the CLI and the tests). ``balance_reserve`` (PR 3): the seconds before the deadline set aside for balancing
    (BALANCE_RESERVE_S when None; a test with a fake clock passes its own). ``decisions`` (PR 4b-1): Erin's saved room
    decisions, applied first (room_moves.apply_decisions; the only room changes a build makes). ``keep_past_room``
    (2026-11-20): the (andrew, course) rows a room past its seats keeps (room_keep.protected_pairs: the Master sheet's
    own placements and rows saved with the room confirmed); every other locked row there goes to the fire limit (step 7).
    Empty (the CLI with no seed, a test): no locked row is protected.
    """
    check_workload(ds)
    # Codex review of #144: a room only the Room capacity sheet seats is seated on its rows, so the placement's seat
    # rule counts the seats the fire limit keeps it at (webapi.dataset_from_json does the same for every op)
    ds = with_sheet_seats(ds)
    since = [time.perf_counter()]  # the stage timings (`clock` is the deadline's)

    def lap(stage: str) -> None:
        now = time.perf_counter()
        if timings is not None:
            timings[stage] = round((now - since[0]) * 1000, 1)
        since[0] = now

    settings = settings or Settings()
    rng = random.Random(settings.seed)
    in_scope = {a for a, s in ds.students.items() if programs is None or s.program in programs}
    # the base rows the run keeps as they are (kept_rows: the clashing locks released first)
    released, locked, kept = kept_rows(ds, base, in_scope)
    # PR 4b-1 (the owner's rules, 2026-11-11): the engine never moves a room on its own. Erin's saved decisions are
    # applied (each only while it still matches the files and fits, on the office's own load: the kept rows plus prior
    # enrollment), so the engine places into the rooms she chose; the rooms still past their seats are recommended a
    # move (a simulation that changes nothing). Only rooms change: times and every kept row stay as they are.
    office = office_load(ds, kept)
    uploaded = ds
    # the same as room_check: the decisions, then the recommendations checked the way accepting them will be judged
    ds, statuses, plan = recommend(ds, decisions or [], office)
    st = _State(ds, settings, Schedule(), load={k: s.enrolled for k, s in ds.sections.items()}, deadline=deadline,
                clock=clock, reserve_s=BALANCE_RESERVE_S if balance_reserve is None else balance_reserve)
    st.wishes = wished_sections(ds) if settings.use_preferences else {}
    if base is not None:
        st.schedule.released_locks = released  # the op's warning reads it (webapi.op_schedule), never infers it
        for (aid, course), key in kept:
            if (aid, course) in locked:
                st.schedule.locked.add((aid, course))
            else:  # a student outside the run's programs: kept as they were, so nobody moves them (balance.fixed_loads)
                st.schedule.kept_outside.add((aid, course))
            st.add(aid, ds.sections[key])
        st.schedule.unplaced = [u for u in base.unplaced if u.andrew_id not in in_scope]
    # the Builder's room-seat rule (2026-11-06): a section the office's own placements (the kept locked rows above, plus
    # prior enrollment) already filled to or past its max may still take students up to its room's seats, never past
    # the room (occupancy.raise_to_room; the room pools keep gating shared moments). The max stays the planning
    # target, so such a section is taken only when no section under its max fits.
    office_rows = dict(st.load)
    st.schedule.room_ceilings = st.occ.raise_to_room(ds, office_rows)
    st.occ.lift_untimed(ds)  # PR 3 (Parth, 2026-11-10): a section with no meeting time has no room to cap it
    st.seat_cache.clear()
    # 2026-11-11 (the fire limit, step 7; EGM review: it ran last, after the choice groups, the scope and the balance
    # flags had read the rows it then moved; narrowed 2026-11-20 to the locked rows that are not protected): a room the
    # kept rows put past its seats is brought back to them here, before anyone is placed, from the unprotected rows of
    # the students the build covers only. A student transferred to another section of
    # the course stays locked there; one with nowhere to go is released into the demand below like a released lock,
    # so the placement, the choice groups, the flags and the final reasons all see where they really are.
    fire, st.schedule.fire_outside = _fire_limit(st, in_scope, frozenset(keep_past_room))
    fire_out = {(f.andrew_id, f.course): f for f in fire if f.to_key is None}
    st.fire_rows = set(fire_out)
    if fire:
        # the room ceilings were worked out on the rows before the fire limit took some out: again, on the rows now
        office_rows = dict(st.load)
        st.occ.ceiling = dict(st.occ.capacity)
        st.occ.ceiling_room.clear()
        st.schedule.room_ceilings = st.occ.raise_to_room(ds, office_rows)
        st.occ.lift_untimed(ds)
        st.seat_cache.clear()
    # PR 3 (2026-11-10): the rows nobody may move, the floor of every move target (balance.move_targets)
    st.fixed = dict(office_rows)

    courses = st.offered_courses()  # the sections the build may fill (the TBA answer); kept rows are in already
    demand: dict[str, list[str]] = {}
    provisional: dict[str, int] = {}  # fill-by-seats picks made in this pass, per course
    orig_free: dict[str, float] = {}  # free seats per course before those picks
    even_sent: dict[tuple[str, str], dict[str, int]] = {}  # first-only students sent to each course, per (program, cell)
    even_pooled: dict[str, int] = {}  # the same, every program and cell together: the tie-break (review, 2026-11-21)
    group_closed: set[tuple[str, str]] = set()  # an "either" group none of whose options the build may fill
    # review (2026-11-21, round 3): (andrew id, first course, its cell's courses) for each first course held back for a
    # cell another cell's spread is to meet; asked for after the retry only if that course was not placed (_fall_back)
    deferred: list[tuple[str, str, tuple[str, ...]]] = []
    # review (2026-11-21, round 4): one request per student and course across their spread cells (_spread_cells): the
    # courses each student is asked for up front, the cells each is spread over, and (andrew id, the cell's courses,
    # options) for each cell another request of theirs is to meet, tried after the retry (_spread_fall_back)
    definite: dict[str, set[str]] = {}
    spread: dict[str, list[PlacementGroup]] = {}
    spread_later: list[tuple[str, tuple[str, ...], list[str]]] = []
    scope = sorted(in_scope)
    for aid in scope:
        settled, held_back = _settled_defaults(st, ds, aid, released, courses)
        for course in ds.required_courses(aid):
            if (aid, course) in st.schedule.assignments or course in settled:
                continue
            if course in held_back:
                deferred.extend((aid, course, cell) for cell in held_back[course])
                continue
            held = _held_alternative(st, ds, aid, course)
            if held:  # never two courses of one "either" group (two stats courses): staff decide whether both
                st.schedule.unplaced.append(_held_row(st, aid, course, "held", held))
                continue
            demand.setdefault(course, []).append(aid)
            definite.setdefault(aid, set()).add(course)
        for course, reason in ds.unresolved_placements(aid):  # never picked by the engine: see NEEDS_CHOICE
            if (aid, course) not in st.schedule.assignments:
                st.schedule.unplaced.append(Unplaced(aid, course, reason))
    # Erin's "either, fill by seats": decided per student once the definite demand is known, so the seats a course
    # owes to students who have no alternative (another program's core, an exam placement) are not handed to
    # students who do. Free seats = capacity - taken elsewhere - definite requests; a course with no max is open.
    # Review (2026-11-21): every cell a student is still to be spread over (first-only, or "fill by seats"), as the
    # courses they may take (_Waiting). A preferred or even pick is made only where the seats left still hold as many of
    # the others waiting, when some pick does (_Waiting.spare): it never takes the seat another student needs, such as
    # the one seat a student's only open option has (that student would be pushed past a max, and at placement into a
    # seat an exam placement is owed).
    waiting = _Waiting(orig_free, provisional)

    def may_take_for(aid: str, g: PlacementGroup) -> tuple[str, ...]:
        """The courses a spread cell may give the student: the options the build may fill, less any that would be a
        second course of a cell the student already holds a course of (a kept row; QUESTIONS.md 2, 2026-11-23)."""
        held = _holds(st, aid)
        return tuple(c for c in ds.fill_options(aid, g) if courses.get(c) and not _doubled_by(st, aid, c, held))

    for aid in scope:
        spread[aid], later = _spread_cells(st, ds, aid, courses, definite.get(aid, set()))
        spread_later.extend((aid, cell, options) for cell, options in later)
        for g in spread[aid]:
            may_take = may_take_for(aid, g)
            for c in may_take:
                orig_free.setdefault(c, _free_seats(st, c, {}) - len(demand.get(c, [])))
            if may_take:
                waiting.add(may_take)
    # Review (2026-11-21): with the preferences setting on, every student moved off an exempt course under
    # EXEMPT_FIRST_ONLY tries their preferred course first, in a pass of its own BEFORE anyone is spread (the owner,
    # 2026-11-20 point 4: a student's preferred course, then the even spread for the rest), so a student with no
    # preference earlier in Andrew ID order never takes the last seat of a course another student prefers, and a
    # preference never takes the seat another student needs (_Waiting.spare).
    preferred: dict[tuple[str, str], str] = {}  # (andrew id, group id) -> the preferred course taken (_preferred)
    if settings.use_preferences:
        for aid in scope:
            for g in spread[aid]:
                if ds.group_state(aid, g)[0] != "remaining" or not ds.preferences.get(aid):
                    continue
                may_take = may_take_for(aid, g)
                if not may_take:
                    continue
                waiting.remove(may_take)
                pick = _preferred(ds, aid, list(may_take), provisional, orig_free, waiting.spare)
                if pick is None:
                    waiting.add(may_take)
                    continue
                preferred[(aid, g.id)] = pick
                provisional[pick] = provisional.get(pick, 0) + 1
                waiting.took(pick)
    for aid in scope:
        picked: set[str] = set()  # the courses this student's cells have asked for so far in this pass
        for index, g in enumerate(spread[aid]):
            # 2026-11-20 (the owner): "either, fill by seats" spreads over every member by seats; a student exempt from
            # the named course under EXEMPT_FIRST_ONLY is spread EVENLY over the members they are not exempt from
            # (fill_options, _evenest).
            members = ds.fill_options(aid, g)
            offered = [c for c in members if courses.get(c)]
            if not offered:
                # round 4: one row per student and course. A second closed cell that leaves the same course, or a
                # course the student is asked for up front (that request's own row says why), is not listed again
                if (aid, members[0]) in group_closed or members[0] in definite.get(aid, ()):
                    continue
                closed = [_closed_reason(st, c) for c in members]
                # every option has sections but none the build may fill: each option's own words (one text per group),
                # a class left out for the TBA answer last, so the reason still ends with TBA_LEFT_OUT (review)
                words = list(dict.fromkeys(r for r in closed if r and r != NOT_OFFERED))
                words.sort(key=lambda r: r.endswith(TBA_LEFT_OUT))
                why = "; ".join(words) or None
                st.schedule.unplaced.append(Unplaced(aid, members[0], why or f"no sections offered this term for {' or '.join(members)}"))
                group_closed.add((aid, members[0]))  # nothing the build does can change it: final_reasons keeps it
                continue
            # QUESTIONS.md 2 (2026-11-23): every option left would be a second course of a cell the student already
            # has a course of (a locked 90-819 next to "Just the named course" leaving only 95-888): nothing is added,
            # and the student is listed so a person decides
            fit = list(may_take_for(aid, g))
            if not fit:
                continue
            offered = fit
            for c in offered:
                orig_free.setdefault(c, _free_seats(st, c, {}) - len(demand.get(c, [])))
            pick = preferred.get((aid, g.id))  # its seat is counted in `provisional` already (the pass above)
            if pick is None:
                waiting.remove(tuple(offered))
            # QUESTIONS.md 3 (2026-11-23): against what the student is asked for so far (up front, and by their earlier
            # cells in this pass). A course an earlier cell asked for that is also this cell's meets both (model rule 6,
            # asked for once); otherwise never an option that would be a second course of a cell one of those requests
            # is in. With no such option the cell waits for the fall-back, which reads what was really placed
            asked = picked | definite.get(aid, set())
            choices = [c for c in offered if not _doubled_by(st, aid, c, asked)]
            again = next((c for c in choices if c in picked), None)
            if pick is not None and (pick not in choices or again is not None):
                provisional[pick] -= 1  # the preference is not taken: its seat goes back
                del preferred[(aid, g.id)]
                pick = None
            if not choices or again is not None:
                # asked for and listed once: that request keeps its own alternatives, and this cell's other options wait
                # for the fall-back (_spread_fall_back), tried only if the student then holds no course of the cell and
                # never as a second course of a cell they then hold a course of
                waiting.current, waiting.vetted, waiting.held = (), set(), None
                spread_later.append((aid, tuple(g.courses), [c for c in offered if c != again]))
                continue
            offered = choices
            if pick is None:
                # QUESTIONS.md 3: prefer a feasible shared course to two separate picks. A kept placement, an
                # existing request or a seat another student needs still takes priority.
                later = [may_take_for(aid, other) for other in spread[aid][index + 1:]
                         if asked.isdisjoint(other.courses) and (aid, other.id) not in preferred]
                for c in offered:
                    covers = [options for options in later if c in options]
                    if (covers and orig_free[c] - provisional.get(c, 0) > 0
                            and _best_section(st, aid, courses[c]) is not None and waiting.spare(c, covers)):
                        pick = c
                        break
            if ds.group_state(aid, g)[0] == "remaining":  # first-only: even, not by seats (the owner, 2026-11-20)
                # review (2026-11-21): the student's preferred course when it had a seat (preferences on), else the
                # even spread; a soft first try, not a pick (_preferred)
                sent = even_sent.setdefault((ds.students[aid].program, g.id), {})
                if pick is None:
                    pick = _evenest(offered, sent, provisional, orig_free, even_pooled, waiting.spare)
                if pick is not None and (aid, g.id) not in preferred:
                    sent[pick] = sent.get(pick, 0) + 1
                    even_pooled[pick] = even_pooled.get(pick, 0) + 1
                st.even_spread.update((aid, c) for c in offered)
            if pick is None:
                pick = _roomiest(st, offered, provisional, orig_free)
            if (aid, g.id) not in preferred:
                provisional[pick] = provisional.get(pick, 0) + 1
                waiting.took(pick)
            picked.add(pick)
            demand.setdefault(pick, []).append(aid)
            st.alternatives[(aid, pick)] = [c for c in offered if c != pick]
    # 2026-11-05 (PR #131 review, Codex): a released locked row is a request of its own course. The office locked it, so
    # the student takes that course whether or not the files require it (an elective, a row added by hand); the loops
    # above ask only for the files' required courses, so a released elective was neither placed nor listed before this.
    # Already asked for (a required course, or an "either, fill by seats" group that holds it, which asks for the group
    # on its own) or already placed: nothing to add. The locked side of an "either" group holds the choice (HELD_ALTERNATIVE).
    for aid, course in sorted(released):
        if aid not in in_scope or (aid, course) in st.schedule.assignments or aid in demand.get(course, ()):
            continue
        if any(course in g.courses for g in ds.fill_by_seats(aid)):
            continue
        held = _held_alternative(st, ds, aid, course)
        if held:
            st.schedule.unplaced.append(_held_row(st, aid, course, "held", held))
            continue
        # review (2026-11-21): the files already ask for another course of its cell for this student (a pick, as the
        # fire-limit rows below check): that one is placed, and this row is listed, never added too (never two courses
        # of one cell; model rule 6)
        groups = ds.groups_for(ds.students[aid].program)
        others = [c for g in groups if course in g.courses
                  for c in g.courses if c != course and aid in demand.get(c, ())]
        if not others:
            demand.setdefault(course, []).append(aid)
            continue
        preferred = _released_preferences(ds, aid, course, groups)
        other = next((c for c in others if c in preferred), others[0])
        st.schedule.unplaced.append(_held_row(st, aid, course, "released", other))
    # 2026-11-11 (the fire limit): a row it took out with nowhere to go is a request of its own course too, as a released
    # lock is. Unless the files ask for another course of its choice group for this student: that one is asked for (the
    # loop above saw the row unlocked), and this row is left out with the fire limit's words, never retried (never both
    # courses of one "either" group)
    for aid, course in sorted(fire_out):
        if (aid, course) in st.schedule.assignments or aid in demand.get(course, ()):
            continue
        if any(course in g.courses for g in ds.fill_by_seats(aid)):
            continue
        held = _held_alternative(st, ds, aid, course)
        if held:  # round 7: facts only (fire_held_reason); "add K by hand" was advice Review always refused
            st.schedule.unplaced.append(_held_row(st, aid, course, "fire", held))
            continue
        other = next((c for g in ds.groups_for(ds.students[aid].program) if course in g.courses
                      for c in g.courses if c != course and aid in demand.get(c, ())), None)
        if other:
            fire_out[(aid, course)] = replace(fire_out[(aid, course)], instead=other)
            st.hold.add((aid, course))
            st.schedule.unplaced.append(Unplaced(aid, course, fire_out[(aid, course)].reason()))
            continue
        demand.setdefault(course, []).append(aid)
    # second pass (2026-11-05, finding b): a shared room's open seats are reserved across the courses meeting in it in
    # proportion to their demand for the placement pass, so the course placed first cannot take the whole room
    st.reserve = _pool_reservations(st, demand)
    st.seat_cache.clear()  # effective seats read the reservations (PR #131 review)
    lap("inputs")

    def course_order(c: str):
        n_sections = len(courses.get(c, []))
        return (n_sections == 0, n_sections, -len(demand[c]), c)

    pending: list[tuple[str, str]] = []
    for course in sorted(demand, key=course_order):
        options = courses.get(course, [])
        if not options:
            why = _closed_reason(st, course) or NOT_OFFERED
            for aid in demand[course]:
                st.schedule.unplaced.append(Unplaced(aid, course, why))
            continue
        if st.out_of_time("place"):  # round 10 (L1): the courses not reached are listed, not placed
            st.schedule.unplaced.extend(Unplaced(aid, course, STOPPED_REASON) for aid in demand[course])
            continue
        students = demand[course][:]
        rng.shuffle(students)  # avoid alphabetical bias, then sort by flexibility
        students.sort(key=lambda a: sum(1 for x in options if not st.conflicts(a, x)))
        for aid in students:
            if st.out_of_time("place"):  # per student: the rest of this course is listed, not placed
                st.schedule.unplaced.append(Unplaced(aid, course, STOPPED_REASON))
                continue
            placed = _place_any(st, aid, course) if (aid, course) in st.alternatives else _place_course(st, aid, course, options)
            if not placed:
                pending.append((aid, course))
    lap("place")

    st.reserve = {}  # the reservations end with the placement pass: open pooled seats go to whoever still needs them
    st.seat_cache.clear()  # the cache held the reserved shares (PR #131 review: the second pass read them as the limit)
    st.deep_repair = True  # and the rows it could not place get the two-level repair from here on (finding 4)
    for aid, course in pending:  # second chance after everything else has settled (never a full section)
        if st.out_of_time("second_pass"):  # round 10 (L1): no second chance once the time is up
            st.schedule.unplaced.append(Unplaced(aid, course, STOPPED_REASON))
            continue
        placed = _place_any(st, aid, course) if (aid, course) in st.alternatives else _place_course(st, aid, course, courses[course])
        if not placed:
            st.schedule.unplaced.append(Unplaced(aid, course, _final_reason(st, aid, course)))
    lap("second_pass")

    if settings.rebalance:
        _rebalance(st, in_scope, stage="improve")
    _relieve_capacity(st, in_scope)
    _shorten_days(st, in_scope)
    lap("rebalance")
    _retry_unplaced(st, in_scope)
    _spread_fall_back(st, spread_later)  # after the last retry: a spread cell no other request met tries its own options
    _fall_back(st, ds, deferred)  # then: a cell the spread's course did not meet takes its first course
    retried_releases = _retry_released_locks(st)
    _cover_cells(st, ds, in_scope)  # last: no cell left neither placed nor listed (QUESTIONS.md 4, 5)
    # second pass (2026-11-05, finding 3): the retried rows' repairs move their earlier courses to whichever sibling
    # section is cheapest for each of them, so a course could end lopsided after the balance pass (the synthetic term:
    # two sections at 100 / 80 for a 90 / 90 share). Balance once more, over the few courses the retry unsettled.
    before = dict(st.schedule.assignments)
    # PR 3 (the brief's item 5): in the time set aside for balancing, so a build that ran out of time earlier still
    # evens its courses out
    if settings.rebalance and _rebalance(st, in_scope):
        # the students it moved only: the rest kept the days the first pass left them
        _shorten_days(st, {aid for (aid, c), key in st.schedule.assignments.items() if before.get((aid, c)) != key})
    _flag_balance_moves(st)  # on the final placements: every move after a balancing pass is in

    fire = list({(f.andrew_id, f.course): fire_out.get((f.andrew_id, f.course), f) for f in fire}.values())
    listed = {(u.andrew_id, u.course) for u in st.schedule.unplaced}
    for i, f in enumerate(fire):
        pair = (f.andrew_id, f.course)
        now = st.placed.get(f.andrew_id, {}).get(f.course)
        if now is None and pair not in listed:
            mine = st.placed.get(f.andrew_id, {})
            other = next((c for g in ds.fill_by_seats(f.andrew_id) if f.course in g.courses for c in g.courses
                          if c != f.course and (c in mine or (f.andrew_id, c) in listed)), None)
            fire[i] = f = replace(f, instead=f.instead or other)
            st.hold.add(pair)
            st.schedule.unplaced.append(Unplaced(f.andrew_id, f.course, f.reason()))
            listed.add(pair)
        if now is None or pair in st.hold:
            continue
        st.schedule.locked.add(pair)
        _long, _delta, avoid, friday = _judge_move(st, f.andrew_id, f.course, ds.sections[f.from_key], now)
        fire[i] = replace(f, to_key=now.key, avoid_if=avoid, friday=friday)
    fire_reason = {(f.andrew_id, f.course): f.reason() for f in fire if f.to_key is None}

    def final_reasons() -> None:
        # Repairs/swaps can change blockers: reasons must describe the final schedule. A row the time limit left keeps
        # STOPPED_REASON (round 10, L1): it was never tried, so no section "blocks" it
        st.schedule.unplaced = [
            (Unplaced(u.andrew_id, u.course, fire_reason[(u.andrew_id, u.course)])
             if (u.andrew_id, u.course) in fire_reason else
             Unplaced(u.andrew_id, u.course, _final_reason(st, u.andrew_id, u.course)))
            if u.andrew_id in in_scope and not _is_choice_gap(u) and u.reason != STOPPED_REASON
            and (u.andrew_id, u.course) not in group_closed else u
            for u in st.schedule.unplaced
            if (u.andrew_id, u.course) not in st.schedule.assignments
            # If an open, clash-free seat would add a second member, _list_unmet explains the remaining requirement.
            # Keep actual seat/time failures and explicitly tracked lock rows with their own explanations.
            and not (u.andrew_id in in_scope and not _is_choice_gap(u) and u.reason != STOPPED_REASON
                     and (u.andrew_id, u.course) not in fire_reason and (u.andrew_id, u.course) not in group_closed
                     and _would_double(st, u.andrew_id, u.course)
                     and _best_section(st, u.andrew_id, st.options(u.course), raised_ok=True) is not None)
        ]

    final_reasons()
    # round 7 (review, 2026-11-22): a held row's words on the end state: its switch only when Review takes it
    _settle_held_rows(st, ds, retried_releases)
    # review (2026-11-22): last, on the final rows and reasons: a requirement left with no course and no row is listed
    # for a person, never placed here (QUESTIONS.md, questions 4 and 5)
    _list_unmet(st, ds, in_scope)
    st.schedule.fire_limit = fire
    final = {k: s.enrolled for k, s in ds.sections.items()}
    for key in st.schedule.assignments.values():
        final[key] += 1
    # what is still past its seats: a room its prior enrollment alone fills past them (nobody to move), flagged
    st.schedule.room_flags = room_flags(ds, final)
    st.schedule.room_decisions = statuses
    st.schedule.room_recommendations = plan.recommendations
    st.schedule.room_problems = plan.problems
    st.schedule.unfit_rooms = plan.flags
    st.schedule.moved_dataset = ds if ds is not uploaded else None
    st.schedule.stopped_early = st.stopped
    return st.schedule
