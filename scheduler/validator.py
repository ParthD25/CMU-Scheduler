"""The one validator every write path calls (step 1 of the November 2026 roadmap; docs/HANDOFF.md "The validator").

A placement is legal or it is not, and the answer must not depend on who asks: the engine while it builds, a hand
move or swap in Review, a change Ask proposes, the repair search to come. Each of those used to carry its own copy of
the checks. They now call this module, which holds the rules once and answers with a verdict and stable reason codes:

- **Time**: no overlap Monday to Thursday (or on a weekend day). A Friday overlap is permitted and reported as a
  note; two sections in different minis never meet; a section with no time yet (TBA) never clashes.
- **Seats** (the capacity rule, HANDOFF "The capacity rule"): the section max is the planning target; a full section
  takes students up to its room's seats, everyone in a shared room at one moment counted against it; never past the
  room. `occupancy.Occupancy` does the counting; this module names the outcome. A person may confirm a seat past a
  section's max (`over_max`). A seat past a room's seats (`over_room`) is its own confirmation, off by default
  (2026-11-19, build plan 8.2). The move op passes it for a person's confirmed move (2026-11-20).
- **Locks**: a locked placement (the Master sheet's own, or one a person locked) is not moved by a caller that did
  not say it may.
- **Exemptions**: a student is not placed in a course they are exempt from (`Dataset.exempt_courses`, the one source).
- **One of, never two** (2026-11-20, the build plan 3.6): a student is not placed in a second course of an either-or
  set that applies to them (`Dataset.sets_for`, the one definition) while they hold another of its courses. A switch
  drops the held course in the same change. No policy waives it.

Two layers. The *primitives* (`clash`, `clashing`, `has_seat`, `within_max`, `locked`) are what the engine's hot
loops call: the same test the engine always ran, kept as cheap. The *verdicts* (`check_placement`, `check_schedule`)
compose them for a caller that wants the whole answer with reasons.

A `Policy` says what a caller may override. The default allows nothing (the engine, the repair search). A person
working in Review may move their own locked row and may confirm a seat past the max; that is `staff_policy`, and what
it allowed is still returned, as a note, so the caller can record it. A person's policy can allow a seat past a
room's seats when the person confirmed that room (`staff_policy(confirm_room=True)`, 2026-11-19); the move op passes
it when the person ticked the room (webapi.op_apply_move `confirm_over_room`, 2026-11-20). No person's policy allows
a placement into an exempt course (2026-11-09), or a clash.
Nothing here writes: a caller applies the change after a passing verdict.

The codes are part of the contract (the API, the learning record, the TypeScript twin `src/lib/validator.ts`,
pinned by `src/lib/validator-parity.test.mjs`). Add a code; never rename one.

Imports models and occupancy only, so the engine, overrides, metrics and exports can all import it.
"""

from __future__ import annotations

from collections.abc import Collection, Mapping
from dataclasses import dataclass

from .models import Dataset, Schedule, Section
from .occupancy import Occupancy

# --- reason codes -----------------------------------------------------------------------------------------------------
# blocking: the change is not legal as asked
UNKNOWN_STUDENT = "unknown_student"  # the Andrew ID is not in this term's students
UNKNOWN_SECTION = "unknown_section"  # the section key is not in this term's sections
WRONG_COURSE = "wrong_course"  # the section is not a section of the course it is placed for
CLASH_MON_THU = "clash_mon_thu"  # meets another of the student's sections Monday to Thursday (or on a weekend day)
OVER_ROOM = "over_room"  # no seat left in the room (its own, or everyone in a shared room at that moment)
OVER_MAX = "over_max"  # the section max is reached and no larger room is known to seat past it
LOCKED = "locked"  # the student's placement in this course is locked
EXEMPT = "exempt"  # the student is exempt from this course
# 2026-11-20: the student already takes another course of an either-or set that applies to them (Dataset.sets_for)
SECOND_ALTERNATIVE = "second_alternative"
# informational: legal, worth saying
FRIDAY_OVERLAP = "friday_overlap"  # overlaps another of the student's sections on a Friday (permitted)
TIME_TBA = "time_tba"  # the section has no meeting time yet
PAST_MAX_WITHIN_ROOM = "past_max_within_room"  # a seat past the section max, inside the room's seats

BLOCKING = (UNKNOWN_STUDENT, UNKNOWN_SECTION, WRONG_COURSE, CLASH_MON_THU, OVER_ROOM, OVER_MAX, LOCKED, EXEMPT,
            SECOND_ALTERNATIVE)
INFORMATIONAL = (FRIDAY_OVERLAP, TIME_TBA, PAST_MAX_WITHIN_ROOM)
CODES = BLOCKING + INFORMATIONAL


@dataclass(frozen=True)
class Reason:
    """One finding. `keys` are the section keys it is about: the section first, then what it meets (a clash), or the
    two sections of a pair (`check_schedule`). `detail` is for a person; nothing reads it back."""

    code: str
    andrew_id: str = ""
    course: str = ""
    keys: tuple[str, ...] = ()
    detail: str = ""


@dataclass(frozen=True)
class Verdict:
    """`ok` is `not reasons`. `notes` are the informational findings and whatever the policy allowed."""

    reasons: tuple[Reason, ...] = ()
    notes: tuple[Reason, ...] = ()

    @property
    def ok(self) -> bool:
        return not self.reasons

    @property
    def codes(self) -> tuple[str, ...]:
        """The blocking codes, once each, in the order found."""
        return tuple(dict.fromkeys(r.code for r in self.reasons))

    @property
    def note_codes(self) -> tuple[str, ...]:
        return tuple(dict.fromkeys(r.code for r in self.notes))

    def keys(self, code: str) -> list[str]:
        """What the section met, for a clash code: every key after the first of each reason or note with `code`."""
        return [k for r in self.reasons + self.notes if r.code == code for k in r.keys[1:]]


@dataclass(frozen=True)
class Policy:
    """What the caller may override. Everything off: the engine and the repair search."""

    # seat past the SECTION max (a confirmed hand move): over_max only, never over_room. Not the engine's old
    # "Allow seats over the max" build setting (engine.Settings.allow_over_capacity, removed 2026-11-10): the name is
    # this policy's own, kept because the codes and the TypeScript twin read it
    allow_over_capacity: bool = False
    allow_locked: bool = False  # move a locked placement (the person who owns the lock, in Review)
    allow_exempt: bool = False  # place into an exempt course: no person's policy sets it since 2026-11-09
    # A seat past a ROOM's seats. Two uses. A WHOLE schedule read as it stands (check_schedule): Master-sheet rows
    # already past a room, or a run stored before 2026-11-10 that the old "Allow seats over the max" switch seated past
    # rooms. And, since 2026-11-19 (build plan 8.2: the office can approve an overage), a person who confirmed that
    # room: staff_policy(confirm_room=True), which the move op passes for a person's confirmed move (2026-11-20). No
    # build sets it. Its own flag: confirming a section max (allow_over_capacity) never sets it.
    allow_over_room: bool = False


STRICT = Policy()


def staff_policy(confirm_over: bool = False, confirm_room: bool = False) -> Policy:
    """A person's own move in Review: their lock is theirs to move (a Master-sheet lock asks first, on the save:
    store.ts createVersion), and a seat past the section max needs their confirmation (`confirm_over`). A seat past a
    room's seats needs its own confirmation (`confirm_room`, 2026-11-19, build plan 8.2): off by default, never set by
    `confirm_over`. The move op passes it when the person confirmed the room (2026-11-20). Never theirs to allow: a
    clash; a placement into a course the student is exempt from (2026-11-09: the exemption is removed on Upload first;
    the old "override exemption" is gone)."""
    return Policy(allow_over_capacity=confirm_over, allow_locked=True, allow_over_room=confirm_room)


# --- primitives: the engine's hot loops call these --------------------------------------------------------------------

def clash(a: Section, b: Section) -> bool:
    """The time rule for two sections: they meet at once on a day that is not a permitted one (Monday to Thursday, or
    a weekend day), in a mini they share. A Friday overlap, different minis and a TBA section are never a clash."""
    return a.conflicts_with(b)


def friday_overlap(a: Section, b: Section) -> bool:
    """The two sections overlap on a Friday: permitted, reported."""
    return a.friday_overlap_with(b)


def clashing(sec: Section, placed: Mapping[str, Section], ignore: Collection[str] = ()) -> list[Section]:
    """The sections of a student's week (`placed`: course -> section) that `sec` clashes with, in the week's order.
    The student's own section of `sec.course` is never one (it is the seat being replaced); `ignore` names more
    courses to leave out (the ones a repair is about to move)."""
    return [other for course, other in placed.items()
            if course not in ignore and course != sec.course and sec.conflicts_with(other)]


def clashing_keys(ds: Dataset, sec: Section, week: Mapping[str, str], course: str | None = None) -> list[str]:
    """`clashing` for a week held as course -> section key (a schedule's rows): the keys, in the week's order.
    `course` is the week's own name for the seat being replaced when it is not `sec.course` (a re-imported row names
    its course itself)."""
    course = sec.course if course is None else course
    return [k for c, k in week.items() if c != course and sec.conflicts_with(ds.sections[k])]


def friday_keys(ds: Dataset, sec: Section, week: Mapping[str, str]) -> list[str]:
    return [k for c, k in week.items() if c != sec.course and sec.friday_overlap_with(ds.sections[k])]


def has_seat(occ: Occupancy, load: Mapping[str, int], key: str) -> bool:
    """One more student fits `key` at these loads: under its ceiling (the max, or the room once a build raised it) and
    under the seats of every shared room it meets in."""
    return occ.has_seat(load, key)


def within_max(occ: Occupancy, load: Mapping[str, int], key: str) -> bool:
    """One more student fits `key` without passing the section max (the planning target): what even fill and every
    first-choice placement read. A section with no max and no room limit is always within."""
    left = occ.seats_under_max(load, key)
    return left is None or left > 0


def full_room(occ: Occupancy, load: Mapping[str, int], key: str, past: bool = False,
              leaving: str | None = None) -> tuple[int, int, list[str], str] | None:
    """The fullest moment `key` meets in a room whose seats are KNOWN that has no seat for one more student (with
    `past`: that already holds more than its seats), as (occupancy, seats, the others in it then, the room as typed);
    None when every such room has a seat. A room whose seats nobody knows is held to the sum of its sections' maxes,
    which is not a room limit here: it stays a confirmable over_max, "room seats unknown" (2026-11-09).
    `leaving`: the section the student moves out of. A moment it is in too holds the same number after the move, so
    the move does not fill it (the save gate's rule, validator.ts roomPushes: only a moment that grows is refused).
    Twin: validator.ts fullRoom."""
    best = None
    for members, _limit, room, seats, _name in occ.pools.get(key, ()):
        if not seats or (leaving is not None and leaving in members):
            continue
        n = sum(load[o] for o in members)
        if (n > seats if past else n >= seats) and (best is None or n - seats > best[0] - best[1]):
            best = (n, seats, [o for o in members if o != key], room)
    return best


def room_binds(occ: Occupancy, load: Mapping[str, int], key: str, past: bool = False) -> bool:
    """The seat that ran out is a ROOM's: a room with known seats that `key` meets in is full at a moment it meets
    there (with `past`: past its seats), or the section's own ceiling is a build's room raise. Otherwise it is the
    section max. 2026-11-09 (owner's rule): a tie between the max and the room reads as the room, the limit no
    confirmation passes; so a section alone in a room smaller than its typed max (its limit is the room's seats) is
    over_room with the room named. Before, a tie read as the max."""
    return full_room(occ, load, key, past) is not None or occ.ceiling[key] > occ.capacity[key]


def seat(occ: Occupancy, load: Mapping[str, int], key: str) -> str:
    """The code for seating ONE MORE student in `key` at these loads: "" (a seat under the max),
    PAST_MAX_WITHIN_ROOM (a seat, past the max, inside the room: legal, flagged), or no seat on the side that binds:
    OVER_ROOM (a room: `room_binds`) or OVER_MAX (the section max)."""
    if occ.has_seat(load, key):
        return "" if within_max(occ, load, key) else PAST_MAX_WITHIN_ROOM
    return OVER_ROOM if room_binds(occ, load, key) else OVER_MAX


def locked(sch: Schedule, andrew_id: str, course: str) -> bool:
    """The student's placement in `course` is locked: the Master sheet's own, or one a person locked."""
    return (andrew_id, course) in sch.locked


def exempt_message(andrew_id: str, course: str) -> str:
    """The one refusal for a placement into an exempt course (2026-11-09). Twin: validator.ts exemptMessage."""
    return f"{andrew_id} is exempt from {course} this term, so it can't be placed there. Remove the exemption on Upload first."


def exempt(ds: Dataset, andrew_id: str, course: str) -> bool:
    """The student is exempt from `course` (the uploaded exemptions and the Master sheet's EXEMPT marks, merged)."""
    return course in ds.exempt_courses(andrew_id)


def held_alternative(ds: Dataset, andrew_id: str, course: str,
                     week: Mapping[str, str]) -> tuple[str, str, tuple[str, ...]] | None:
    """The other course of an either-or set that applies to the student (Dataset.sets_for) that their week (course ->
    section key) already holds, as (that course, its section key, the set's courses); None when there is none. The
    sets in sets_for's order, each set's courses in its own order: the first one held. Twin: validator.ts
    heldAlternative."""
    for g in ds.sets_for(andrew_id):
        if course not in g.courses:
            continue
        for c in g.courses:
            if c != course and c in week:
                return c, week[c], tuple(g.courses)
    return None


def refuses_course(ds: Dataset, andrew_id: str, course: str, week: Mapping[str, str]) -> bool:
    """Round 7 (review, 2026-11-22): whether Review refuses the student every section of `course`, whatever the seats
    and the times, given their week (course -> section key): they hold no section of it, and they are exempt from it
    (EXEMPT) or it would be a second course of one requirement with a course they hold (SECOND_ALTERNATIVE). No
    person's policy waives either: the move op refuses both (check_placement), and so does the save gate
    (validator.ts). overrides.review_refuses is this check. TS twin: advisor-scope.ts refusesCourse."""
    if course in week:
        return False
    return exempt(ds, andrew_id, course) or held_alternative(ds, andrew_id, course, week) is not None


def switch_refused(ds: Dataset, andrew_id: str, course: str, week: Mapping[str, str], drop: str | None) -> bool:
    """Round 7 (review, 2026-11-22): whether Review refuses every change that drops course `drop` (None: drops
    nothing) from the student's week (course -> section key) and adds a section of `course`, the way a row's "To
    switch, drop H and add K in Review." reads: refuses_course on the week without `drop`, or every section of `course`
    meets one of the rest Monday to Thursday (CLASH_MON_THU, never confirmed). A course they still hold (once `drop`
    is gone) is no switch, and a course with no section can't be added. A seat past a max or a room is a person's to
    confirm (staff_policy), so the seats are not read. The engine writes a held row's switch only when this is False
    (engine._settle_held_rows), and a change takes out a kept row whose advice it refuses
    (overrides.reconcile_takes_out). TS twin: advisor-scope.ts switchRefused."""
    rest = {c: k for c, k in week.items() if c != drop}
    if course in rest or refuses_course(ds, andrew_id, course, rest):
        return True
    return all(clashing_keys(ds, s, rest) for s in ds.sections_for(course))


def second_alternative_message(andrew_id: str, course: str, held: str, held_key: str, courses) -> str:
    """The one refusal for a second course of one either-or requirement (2026-11-20). Twin: validator.ts
    secondAlternativeMessage."""
    from .models import and_join

    return (f"{andrew_id} already takes {held} ({held_key}). {and_join(list(courses))} are one requirement, so a "
            f"student takes one of them, not two. To switch, drop {held} and add {course} in one change.")


def second_alternative_pairs(ds: Dataset, sch: Schedule) -> list[tuple[str, tuple[str, ...], tuple[str, ...]]]:
    """(andrew_id, the courses held, their section keys) for every student who holds two or more courses of one
    either-or set that applies to them (Dataset.sets_for), by student; each held combination once (two sets that
    share courses name it once). The courses in the set's order. Mark final lists them. Twin: validator.ts
    secondAlternativePairs."""
    weeks: dict[str, dict[str, str]] = {}
    for (aid, course), key in sch.assignments.items():
        weeks.setdefault(aid, {})[course] = key
    out: list[tuple[str, tuple[str, ...], tuple[str, ...]]] = []
    for aid in sorted(weeks):
        week = weeks[aid]
        seen: set[tuple[str, ...]] = set()
        for g in ds.sets_for(aid):
            held = tuple(c for c in g.courses if c in week)
            if len(held) >= 2 and held not in seen:
                seen.add(held)
                out.append((aid, held, tuple(week[c] for c in held)))
    return out


def section_loads(ds: Dataset, sch: Schedule, counts: Mapping[str, int] | None = None) -> dict[str, int]:
    """section key -> enrolled elsewhere + placed by this schedule: the load every seat check reads."""
    counts = counts if counts is not None else sch.section_counts()
    return {k: s.enrolled + counts.get(k, 0) for k, s in ds.sections.items()}


# --- verdicts ---------------------------------------------------------------------------------------------------------

def _waived(policy: Policy, code: str) -> bool:
    """Each confirmation waives its own code only: the section max (allow_over_capacity), a room past its seats
    (allow_over_room: a whole schedule read as it stands, or a person who confirmed that room)."""
    return (code == OVER_MAX and policy.allow_over_capacity) or (code == OVER_ROOM and policy.allow_over_room)


def _seat_reason(occ: Occupancy, load: Mapping[str, int], key: str, code: str, andrew_id: str, course: str,
                 past: bool = False, leaving: str | None = None) -> Reason:
    """A seat reason with the numbers of the side it names: the room's occupancy and seats ("in HBH 1002") when a
    room with known seats is that side, else the side Occupancy.binding reads. `leaving` (a move within the course):
    the room named is one the move grows, never a full room the student's old section is in too (PR #135 review,
    Bugbot), the same moments the refusal was decided on."""
    room = (full_room(occ, load, key, past, leaving=leaving) or full_room(occ, load, key, past)) if code == OVER_ROOM else None
    if room:
        n, seats, others, label = room
        return Reason(code, andrew_id, course, (key, *others), f"{key}: {n} / {seats} seats in {label}")
    used, limit, shared = occ.binding(load, key)
    return Reason(code, andrew_id, course, (key, *shared), f"{key}: {used} / {limit}" if limit else key)


def _sort(policy_allows: bool, reason: Reason, reasons: list[Reason], notes: list[Reason]) -> None:
    (notes if policy_allows else reasons).append(reason)


def check_placement(ds: Dataset, sch: Schedule, andrew_id: str, key: str, *, course: str | None = None,
                    occ: Occupancy | None = None, load: Mapping[str, int] | None = None,
                    week: Mapping[str, str] | None = None, policy: Policy = STRICT) -> Verdict:
    """May `andrew_id` sit in section `key` for `course` (the section's own course when not given), given `sch`?

    A move within the course gives the held seat back first, and a placement onto the section already held changes no
    seat. `load` is the caller's loads BEFORE the change when it has them (`section_loads`), `week` the student's
    course -> key when it has that, `occ` its occupancy; each is built here otherwise. The clash reasons keep the
    week's order. An unknown student, section or course ends the check: nothing else can be read."""
    sec = ds.sections.get(key)
    if sec is None:
        return Verdict((Reason(UNKNOWN_SECTION, andrew_id, course or "", (key,), f"{key!r} is not a section"),))
    course = sec.course if course is None else course
    if sec.course != course:
        return Verdict((Reason(WRONG_COURSE, andrew_id, course, (key,), f"{key!r} is not a section of {course}"),))
    if andrew_id not in ds.students:
        return Verdict((Reason(UNKNOWN_STUDENT, andrew_id, course, (key,), f"{andrew_id}: unknown student"),))
    reasons: list[Reason] = []
    notes: list[Reason] = []
    week = sch.student_sections(andrew_id) if week is None else week
    current = week.get(course)
    if current != key and locked(sch, andrew_id, course):
        _sort(policy.allow_locked, Reason(LOCKED, andrew_id, course, (key, current) if current else (key,),
                                          f"{andrew_id}'s {course} placement is locked"), reasons, notes)
    if exempt(ds, andrew_id, course) and current is None:  # a move within the course places nobody new in it
        _sort(policy.allow_exempt, Reason(EXEMPT, andrew_id, course, (key,), exempt_message(andrew_id, course)),
              reasons, notes)
    if current is None and (held := held_alternative(ds, andrew_id, course, week)):  # 2026-11-20: never waived
        reasons.append(Reason(SECOND_ALTERNATIVE, andrew_id, course, (key, held[1]),
                              second_alternative_message(andrew_id, course, *held)))
    for other in clashing_keys(ds, sec, week):
        reasons.append(Reason(CLASH_MON_THU, andrew_id, course, (key, other), f"{key} conflicts with {other}"))
    for other in friday_keys(ds, sec, week):
        notes.append(Reason(FRIDAY_OVERLAP, andrew_id, course, (key, other), f"{key} overlaps {other} on a Friday"))
    if sec.time_tba:
        notes.append(Reason(TIME_TBA, andrew_id, course, (key,), f"{key} has no meeting time yet"))
    if current != key:
        occ = occ or Occupancy(ds)
        before = dict(load) if load is not None else section_loads(ds, sch)
        if current in before:
            before[current] -= 1
        code = seat(occ, before, key)
        if code == OVER_ROOM and current and full_room(occ, before, key, leaving=current) is None                 and occ.ceiling[key] <= occ.capacity[key]:
            # every full room moment holds the section the student leaves too: the move adds nobody to that room, so
            # what is left to ask is the section's own max (confirmable), as the save gate reads it
            code = OVER_MAX
        if code:
            r = _seat_reason(occ, before, key, code, andrew_id, course, leaving=current)
            _sort(code == PAST_MAX_WITHIN_ROOM or _waived(policy, code), r, reasons, notes)
    return Verdict(tuple(reasons), tuple(notes))


def _student_pairs(ds: Dataset, sch: Schedule, test) -> list[tuple[str, str, str]]:
    by_student: dict[str, list[Section]] = {}
    for (aid, _), key in sch.assignments.items():
        by_student.setdefault(aid, []).append(ds.sections[key])
    out = []
    for aid, secs in sorted(by_student.items()):
        secs.sort(key=lambda s: s.key)
        for i, a in enumerate(secs):
            for b in secs[i + 1:]:
                if test(a, b):
                    out.append((aid, a.key, b.key))
    return out


def clash_pairs(ds: Dataset, sch: Schedule) -> list[tuple[str, str, str]]:
    """(andrew_id, section_a, section_b) for every clashing pair in the schedule, by student then key."""
    return _student_pairs(ds, sch, clash)


def friday_pairs(ds: Dataset, sch: Schedule) -> list[tuple[str, str, str]]:
    """(andrew_id, section_a, section_b) for every pair that overlaps on a Friday: permitted, reported."""
    return _student_pairs(ds, sch, friday_overlap)


def structure(ds: Dataset, sch: Schedule) -> list[Reason]:
    """The rows nothing else can be read from: an unknown student, an unknown section, a section of another course.
    In the order of the sorted rows."""
    out = []
    for (aid, course), key in sorted(sch.assignments.items()):
        if aid not in ds.students:
            out.append(Reason(UNKNOWN_STUDENT, aid, course, (key,), f"{aid}: unknown student"))
        if key not in ds.sections:
            out.append(Reason(UNKNOWN_SECTION, aid, course, (key,), f"{aid}: unknown section {key}"))
        elif ds.sections[key].course != course:
            out.append(Reason(WRONG_COURSE, aid, course, (key,), f"{aid}: section {key} is not a section of {course}"))
    return out


def over_seats(ds: Dataset, occ: Occupancy, load: Mapping[str, int]) -> list[Reason]:
    """The sections past the side that binds (the ceiling, or the room when it is tighter) at these loads, in the
    dataset's order: OVER_ROOM when a room with known seats is past them at a moment the section meets there (or a
    build raised it to its room), OVER_MAX when only the section's own max is."""
    out = []
    for key in ds.sections:
        if occ.over_by(load, key):
            code = OVER_ROOM if room_binds(occ, load, key, past=True) else OVER_MAX
            out.append(_seat_reason(occ, load, key, code, "", ds.sections[key].course, past=True))
    return out


def check_schedule(ds: Dataset, sch: Schedule, occ: Occupancy | None = None, policy: Policy = STRICT) -> Verdict:
    """The whole schedule against the time and seat rules: the engine's final answer, an imported schedule, a version
    about to be saved. Structural reasons end the check (nothing else can be read). Locks and exemptions are about a
    CHANGE, so `check_placement` reads them; here every row is as it stands."""
    reasons = structure(ds, sch)
    if reasons:
        return Verdict(tuple(reasons))
    notes: list[Reason] = []
    for aid, a, b in clash_pairs(ds, sch):
        reasons.append(Reason(CLASH_MON_THU, aid, ds.sections[a].course, (a, b), f"{aid}: {a} conflicts with {b}"))
    for r in over_seats(ds, occ or Occupancy(ds), section_loads(ds, sch)):
        _sort(_waived(policy, r.code), r, reasons, notes)
    for aid, a, b in friday_pairs(ds, sch):
        notes.append(Reason(FRIDAY_OVERLAP, aid, ds.sections[a].course, (a, b), f"{aid}: {a} overlaps {b} on a Friday"))
    for (aid, course), key in sorted(sch.assignments.items()):
        if ds.sections[key].time_tba:
            notes.append(Reason(TIME_TBA, aid, course, (key,), f"{key} has no meeting time yet"))
    return Verdict(tuple(reasons), tuple(notes))


__all__ = [
    "BLOCKING", "CODES", "INFORMATIONAL", "STRICT", "Policy", "Reason", "Verdict", "check_placement", "check_schedule",
    "clash", "clash_pairs", "clashing", "clashing_keys", "exempt", "exempt_message", "friday_keys", "friday_overlap",
    "friday_pairs", "full_room", "has_seat", "held_alternative", "locked", "over_seats", "room_binds", "seat",
    "second_alternative_message", "second_alternative_pairs", "section_loads", "staff_policy", "structure", "within_max",
    *[c.upper() for c in CODES],
]
