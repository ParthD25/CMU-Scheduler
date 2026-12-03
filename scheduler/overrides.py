"""Manual edits on top of an engine run: preview, apply, lock."""
from __future__ import annotations

import json
import re
from collections.abc import Collection
from dataclasses import dataclass, field

from . import validator
from .models import Dataset, PlacementGroup, Schedule, Section, Unplaced, build_may_fill
from .occupancy import Occupancy

# The words for a section's half of the semester in a pattern phrase (TS twin: alternates.ts MINI_WORDS).
_MINI_WORDS = {"1": "mini 1", "2": "mini 2", "F": "the full semester"}


def _days_of(sec: Section) -> list[str]:
    """The section's meeting-day strings once each, in meeting order: ["MW"], ["TR", "F"]."""
    return list(dict.fromkeys(m.days for m in sec.times()))


def _slots_of(sec: Section) -> list[tuple[int, int]]:
    return list(dict.fromkeys((m.start, m.end) for m in sec.times()))


def pattern_phrase(frm: Section | None, to: Section) -> str:
    """How `to` differs from `frm`, the section the student would leave, in the office's own words (the owner's
    direction, 2026-11-05): "same days, different time", "MW → TR", "once a week (R) instead of MW", "mini 2 instead
    of mini 1, same days and time". With no `frm` (the student is not in the course yet) it is `to`'s own pattern.
    Grounded in the meeting pattern on the sheets, never a guess. TS twin: alternates.ts patternPhrase (a parity
    test runs both on the same cases)."""
    if to.time_tba:
        return "no meeting time yet (TBA)"
    if frm is None or frm.time_tba:
        return to.describe_times() + ("" if to.mini == "F" else f", {_MINI_WORDS[to.mini]}")
    parts = []
    if frm.mini != to.mini:
        parts.append(f"{_MINI_WORDS[to.mini]} instead of {_MINI_WORDS[frm.mini]}")
    d_from, d_to = _days_of(frm), _days_of(to)
    same_days, same_times = d_from == d_to, _slots_of(frm) == _slots_of(to)
    if same_days and same_times:
        parts.append("same days and time")
    elif same_days:
        parts.append("same days, different time")
    else:
        once_from, once_to = len(d_from) == 1 and len(d_from[0]) == 1, len(d_to) == 1 and len(d_to[0]) == 1
        a, b = "/".join(d_from), "/".join(d_to)
        if once_to and not once_from:
            words = f"once a week ({b}) instead of {a}"
        elif once_from and not once_to:
            words = f"{b} instead of once a week ({a})"
        else:
            words = f"{a} → {b}"
        parts.append(words if same_times else f"{words}, different time")
    return ", ".join(parts)


# 2026-11-20 (the build plan's section 7): the fix for a request whose course has only Z sections. No search: the build
# never places a student in a Z section, and a person may.
Z_ONLY_FIX = {"kind": "none", "text": "Place the student in the Z section by hand in Review if they should take it."}
# review (2026-11-20): the fix when the run's TBA answer is "no" and the course's other sections are Z sections or have
# no set time: the same words as webapi.TBA_FIX (a person's own choice)
TBA_ONLY_FIX = {"kind": "none", "text": "Place the student by hand in Review if they should take it."}

# The plain fix: no search found a step, so it offers none. Round 6 (review, 2026-11-22): also every fix for a course
# Review refuses the student whatever the section (review_refuses).
NO_MOVE_FIX = {"kind": "none", "text": "No single move frees a section", "alternates": []}


def review_refuses(ds: Dataset, andrew_id: str, course: str, week: dict[str, str]) -> bool:
    """Round 6 (review, 2026-11-22): whether Review refuses `andrew_id` every section of `course`, whatever the seats and
    the times, given their week (`week`: course -> section key): they hold no section of it, and they are exempt from
    it or it would be a second course of one requirement with a course they hold. These are
    validator.check_placement's EXEMPT and SECOND_ALTERNATIVE, which no person's policy waives: apply_move refuses
    both, and so does the save gate (validator.ts). A fix that offers the course (a section to assign, a move or an
    unlock that frees one, a seat to ask for, a section to place by hand) would offer what Review then refuses: a kept
    row's "96-701 A has no conflict; assign it in Review" once the student took 96-702 of the same cell. Round 7: the
    check is validator.refuses_course, which validator.switch_refused reads too."""
    return validator.refuses_course(ds, andrew_id, course, week)


def alternates_for(ds: Dataset, sch: Schedule, andrew_id: str, course: str, counts: dict[str, int] | None = None,
                   placed: dict[str, str] | None = None, occ: Occupancy | None = None,
                   place_tba: bool = True) -> list[dict]:
    """Every other section of `course` for this student, read against their week and the seat rule (the owner's
    direction, 2026-11-05: a refused clash offers the real alternates; nothing is forced). One row per section:
    key, section, from (the section they hold now, or None), times, mini, fits (no Monday-to-Thursday clash with
    their other courses; a Friday overlap or a different mini never blocks), conflicts (the keys it clashes with),
    seat (the seat rule, with their own seat in the course given back), seats ("3 / 3" on the side that binds, ""
    with no max) and phrase (pattern_phrase from the section they hold). Sections that fit and have a seat come
    first, then those that fit but are full, then the clashing ones; by key within each. `counts`, `placed` and
    `occ` are the caller's when it has many rows (webapi._reports). TS twin: alternates.ts alternatesFor.
    2026-11-20 (the build plan's section 7): a Z section is never an alternate (Section.z_section). A person can still
    pick one by hand in Review; the move preview lists it with a note. `place_tba` false (review, 2026-11-20: a fix
    of a run whose term answered "no" to the TBA question) leaves out the sections with no set time too
    (models.build_may_fill)."""
    mine = sch.student_sections(andrew_id) if placed is None else placed
    current = mine.get(course)
    others = {c: k for c, k in mine.items() if c != course}
    counts = sch.section_counts() if counts is None else counts
    occ = occ or Occupancy(ds)
    loads = {k: s.enrolled + counts.get(k, 0) for k, s in ds.sections.items()}
    if current in loads:
        loads[current] -= 1  # the seat they hold goes back first, as preview_move counts a move
    frm = ds.sections.get(current) if current else None
    out = []
    for s in ds.sections_for(course):
        if s.key == current or not build_may_fill(s, place_tba):
            continue
        conflicts = sorted(validator.clashing_keys(ds, s, others))
        used, limit, _shared = occ.binding(loads, s.key)
        out.append({"key": s.key, "section": s.section, "from": current, "times": s.describe_times(), "mini": s.mini,
                    "fits": not conflicts, "conflicts": conflicts, "seat": validator.has_seat(occ, loads, s.key),
                    "seats": f"{used} / {limit}" if limit else "", "phrase": pattern_phrase(frm, s)})
    out.sort(key=lambda a: (not a["fits"], not a["seat"], a["key"]))
    return out


def alternate_words(a: dict) -> str:
    """One alternate as the refusal prints it: "A → B (same days, different time)", "B (same days, different time;
    full, 3 / 3)" when it has no seat, "D (TR 2:00PM-3:20PM, mini 2)" when the student holds no section yet."""
    frm = a["from"].split(" ", 1)[1] if a.get("from") else ""
    tail = "" if a["seat"] else (f"; full, {a['seats']}" if a["seats"] else "; full")
    return f"{frm + ' → ' if frm else ''}{a['section']} ({a['phrase']}{tail})"


def alternates_line(course: str, alts: list[dict], limit: int = 3) -> str:
    """The sentence a refused clash ends with: the sections of `course` that fit the week (alternate_words each,
    the first `limit`), or that none does. TS twin: alternates.ts alternatesLine."""
    fit = [a for a in alts if a["fits"]]
    if not fit:
        return f"No other section of {course} fits this student's week; move one of the clashing courses instead."
    shown = ", ".join(alternate_words(a) for a in fit[:limit]) + (f" and {len(fit) - limit} more" if len(fit) > limit else "")
    return f"Sections of {course} that fit this student's week: {shown}."


def fits_note(course: str, alts: list[dict]) -> str:
    """The move preview's note on a blocked section: "Fits instead: B (same days, different time), D (MW → TR)" or
    "No other section of 95-703 fits this week". TS twin: alternates.ts fitsNote."""
    fit = [a for a in alts if a["fits"]]
    if not fit:
        return f"No other section of {course} fits this week"
    return "Fits instead: " + ", ".join(f"{a['section']} ({a['phrase']}{'' if a['seat'] else '; full'})" for a in fit[:3]) \
        + (f" and {len(fit) - 3} more" if len(fit) > 3 else "")


@dataclass
class MovePreview:
    andrew_id: str
    course: str
    from_section: str | None
    to_section: str | None
    conflicts: list[str]  # section keys the new section would clash with
    from_load_after: int | None
    # issue #114: the load and limit of the side that binds after the move: the section's own, or its room's pool
    # (then `to_shared_with` names the partners counted with it)
    to_load_after: int | None
    to_capacity: int | None
    to_shared_with: list[str] = field(default_factory=list)
    # round 2 (#114): " in HBH 1002 (10 seats)" when the room binds, so a refusal names the room and its seats
    to_room: str = ""

    @property
    def ok(self) -> bool:
        return not self.conflicts

    def message(self) -> str:
        if self.conflicts:
            return f"{self.to_section} conflicts with {', '.join(self.conflicts)}"
        cap = f" / cap {self.to_capacity}" if self.to_capacity else ""
        over = " (OVER CAPACITY)" if self.to_capacity and self.to_load_after > self.to_capacity else ""
        shared = f", shared with {', '.join(self.to_shared_with)}{self.to_room}" if self.to_shared_with else self.to_room
        return f"OK: {self.to_section} load becomes {self.to_load_after}{cap}{over}{shared}"


def section_loads(ds: Dataset, sch: Schedule) -> dict[str, int]:
    """Every section's enrolled + placed, the `load` the seat rule reads (occupancy.Occupancy)."""
    return validator.section_loads(ds, sch)


def preview_move(ds: Dataset, sch: Schedule, andrew_id: str, course: str, to_section: str | None,
                 occ: Occupancy | None = None) -> MovePreview:
    """What happens if `andrew_id` is put in `to_section` (a section key) for `course`; None = drop. A caller with
    many previews of one dataset (webapi.op_preview_move) passes its `occ`; otherwise it is built here."""
    current = sch.assignments.get((andrew_id, course))
    conflicts: list[str] = []
    if to_section is not None:
        if to_section not in ds.sections or ds.sections[to_section].course != course:
            raise ValueError(f"{to_section!r} is not a section of {course}")
        new = ds.sections[to_section]
        conflicts = validator.clashing_keys(ds, new, sch.student_sections(andrew_id))
    load = section_loads(ds, sch)
    if current and current != to_section:  # the seats after the move; a move onto the same section changes nothing
        load[current] -= 1
        if to_section:
            load[to_section] += 1
    elif to_section and not current:
        load[to_section] += 1
    occ = occ or Occupancy(ds)
    to_load, to_limit, shared = occ.binding(load, to_section) if to_section else (None, None, [])
    return MovePreview(
        andrew_id,
        course,
        current,
        to_section,
        conflicts,
        load[current] if current else None,
        to_load,
        to_limit or None if to_section else None,
        shared,
        occ.room_note(load, to_section) if to_section else "",
    )


def apply_move(
    ds: Dataset, sch: Schedule, andrew_id: str, course: str, to_section: str | None, lock: bool = True
) -> MovePreview:
    """Apply a manual move. Refuses to create a conflict. Locks it by default.
    2026-11-05 (the owner's rule): a Monday-to-Thursday clash is refused with the real alternates named (the other
    sections of the course that fit the student's week, with how each differs), so the refusal is a choice, not a
    dead end. 2026-11-10: there is no ``force`` any more (Review's "Save anyway" went on 2026-11-05; the op's switch
    that still skipped this check is gone with it)."""
    pv = preview_move(ds, sch, andrew_id, course, to_section)
    if pv.conflicts:
        raise ValueError(f"{pv.message()}. {alternates_line(course, alternates_for(ds, sch, andrew_id, course))}")
    if to_section is None:
        sch.assignments.pop((andrew_id, course), None)
        sch.locked.discard((andrew_id, course))
    else:
        sch.assignments[(andrew_id, course)] = to_section
        sch.unplaced = [u for u in sch.unplaced if not (u.andrew_id == andrew_id and u.course == course)]
        if lock:
            sch.locked.add((andrew_id, course))
    return pv


def set_lock(sch: Schedule, andrew_id: str, course: str, locked: bool = True) -> None:
    if locked:
        if (andrew_id, course) not in sch.assignments:
            raise ValueError("can only lock an existing assignment")
        sch.locked.add((andrew_id, course))
    else:
        sch.locked.discard((andrew_id, course))


def validate_schedule(ds: Dataset, sch: Schedule, students=None) -> list[str]:
    """Problems in an imported / hand-edited schedule. `students` limits the missing-course check (None = all).

    2026-11-20 (the owner): an undecided cell defaults to its FIRST course for the engine (required_courses adds it),
    but the requirement is met by ANY of its courses, so a student holding another of them is not "missing required
    course <first>". Round 4 (review, 2026-11-22): every requirement is read as Mark final reads it (_owed): a cell
    with a pick is met by any of its courses too (a switch away from the pick to another course of the cell left
    "missing required course <pick>" here, and the Export page held Mark final back for it, while Mark final found
    nothing missing). A pick or a Master replacement whose course is also an undecided cell's first course is checked
    too, and so is a cell staff marked "neither": both were left out before."""
    problems = []
    problems = [r.detail for r in validator.structure(ds, sch)]
    if problems:
        return problems
    problems += [f"{a}: {x} conflicts with {y}" for a, x, y in validator.clash_pairs(ds, sch)]
    occ, load = Occupancy(ds), section_loads(ds, sch)
    for key in ds.sections:  # issue #114: over its own max, or its room's pooled limit when that is the tighter side
        if occ.over_by(load, key):  # round 2: the room's seats when known, named with the room
            n, limit, shared = occ.binding(load, key)
            partners = f", shared with {', '.join(shared)}" if shared else ""
            problems.append(f"{key}: over capacity ({n}/{limit}{partners}{occ.room_note(load, key)})")
    for aid in (a for a in ds.students if students is None or a in students):  # dataset order: deterministic
        # round 4 (review, 2026-11-22): the requirements Mark final reads (_owed), each met by a course or a row
        # under any course of it, so this check and Mark final (final-check.ts missingRequiredDetail) find the same
        # students missing. Review (2026-11-21): a cell names the courses the student may take (fill_options): a
        # student moved off a course they are exempt from ("remaining") is never told to take that course. Round 4:
        # once per student and line (two cells that leave the same courses are one miss: one course meets both)
        have = set(sch.student_sections(aid))
        listed = {u.course for u in sch.unplaced if u.andrew_id == aid}
        for course, named in _misses(ds, aid, have, listed, add=False):
            line = f"{aid}: missing required course {course}" if named is None else f"{aid}: missing one of {' / '.join(named)}"
            if line not in problems:
                problems.append(line)
    return problems


def mark_missing_as_unplaced(ds: Dataset, sch: Schedule, students=None) -> None:
    """After importing an edited sheet, record required courses with no section as unplaced.

    `students` limits it to the students the schedule covers (None = all), so a program-scoped run doesn't
    flag every out-of-scope student."""
    for aid in (a for a in ds.students if students is None or a in students):  # dataset order: deterministic
        # round 4 (review, 2026-11-22): the requirements Mark final reads (_owed), as validate_schedule reads them.
        # Review (2026-11-21): a cell's row is under a course the student may take (fill_options, as engine.run's own
        # rows are), never the one a first-only student is exempt from, so its fix offers a real seat. Round 4: the row
        # just added lists every later cell that holds its course too (two cells that share a course are met by the
        # one course), so a student is never listed twice for one course
        have = set(sch.student_sections(aid))
        listed = {u.course for u in sch.unplaced if u.andrew_id == aid}
        for course, named in _misses(ds, aid, have, listed, add=True):
            sch.unplaced.append(Unplaced(aid, course, "not assigned in imported schedule" if named is None
                                         else f"not assigned in imported schedule (either of {' / '.join(named)})"))


def _owed(ds: Dataset, aid: str) -> list[tuple[tuple[str, ...], PlacementGroup | None]]:
    """The student's requirements as Mark final reads them (Dataset.requirements, the twin of final-check.ts
    requirementsOf), each as (the courses that meet it, its cell or None): a definite course first, met by itself,
    then each cell, met by any of its courses. A row under any of those courses lists the requirement."""
    definite, cells = ds.requirements(aid)
    return [((c,), None) for c in definite] + [(tuple(g.courses), g) for g in cells]


# the order _misses reads the cells in: a pick first, then a cell spread by seats, then an undecided cell, then the
# rest ("neither"), as these checks read them before round 4 (required_courses, then fill_by_seats, then the undecided)
_MISS_ORDER = {"pick": 0, "any": 1, "remaining": 1, "": 2}


def _misses(ds: Dataset, aid: str, have: set[str], listed: set[str], add: bool):
    """Each requirement of the student (_owed: the definite courses, then the cells in _MISS_ORDER) with no course in
    `have` and no row under a course of it in `listed`, as (the course a row for it is under, the courses a line names):
    (the course, None) for a definite course or a cell's pick, which is owed as itself; (its first course the student
    may take, fill_options) for any other cell. `add`: the row's course is added to `listed` as it goes, so one row
    lists every later requirement that holds its course (mark_missing_as_unplaced); without it each requirement is read
    on its own (validate_schedule, as Mark final counts)."""
    owed = [(members, cell, ("pick", members[0]) if cell is None else ds.group_state(aid, cell))
            for members, cell in _owed(ds, aid)]
    owed.sort(key=lambda r: -1 if r[1] is None else _MISS_ORDER.get(r[2][0], 3))  # a stable sort: _owed's order within
    for members, cell, (state, pick) in owed:
        if any(c in have or c in listed for c in members):
            continue
        if state == "pick":
            found: tuple[str, list[str] | None] = (pick, None)
        else:
            opts = ds.fill_options(aid, cell)
            found = (opts[0], opts)
        if add:
            listed.add(found[0])
        yield found


def row_for_met_requirement(ds: Dataset, sch: Schedule, aid: str, course: str) -> bool:
    """Round 4 (review, 2026-11-22): whether a row of `aid` under `course` lists only requirements the student already
    holds a course of: its course meets at least one of their requirements (_owed), and each of those has a course
    the student holds. A row under a course no requirement holds (an elective, a released lock of another course)
    is never one. TS twin: advisor-scope.ts rowForMetRequirement."""
    mine = sch.student_sections(aid)
    holders = [members for members, _cell in _owed(ds, aid) if course in members] if aid in ds.students else []
    return bool(holders) and all(any(c in mine for c in members) for members in holders)


@dataclass
class _Unmet:
    """Round 5 (review, 2026-11-22): one requirement of a student with no course now (_owed). `members`: the courses
    that meet it; `options`: the courses a row for it names (the course itself, a cell's pick, else fill_options, as
    engine._list_unmet reads them); `taken`: for each option, the courses the student holds that it is an alternative
    to (engine._taken_alternatives); `held`: the same, one entry per set of held courses, as the row's sentences read
    them."""
    members: tuple[str, ...]
    options: list[str]
    taken: dict[str, list[str]]
    held: list[tuple[list[str], list[str]]]


def _unmet_now(ds: Dataset, aid: str, mine: dict[str, str]) -> list[_Unmet]:
    """The student's requirements (_owed order) with no course in `mine` (course -> section key)."""
    from .engine import _taken_alternatives  # engine never imports this module: no cycle

    out = []
    for members, cell in _owed(ds, aid):
        if any(c in mine for c in members):
            continue
        state, pick = ("pick", members[0]) if cell is None else ds.group_state(aid, cell)
        options = [pick] if state == "pick" else ds.fill_options(aid, cell)
        taken = {c: _taken_alternatives(ds, aid, c, mine) for c in options}
        by_held: dict[tuple[str, ...], list[str]] = {}
        for c in options:
            if taken[c]:
                by_held.setdefault(tuple(taken[c]), []).append(c)
        out.append(_Unmet(members, options, taken, [(cs, list(h)) for h, cs in by_held.items()]))
    return out


# Every sentence engine._taken_sentences writes holds these words, and no other sentence of a "requirement not met"
# reason does (a build's later ones: a released lock, an untried course, the default, a course with no section).
_TAKEN_WORDS = "which the student already takes"


def _unmet_words(reason: str) -> str | None:
    """A row's "requirement not met" words: its reason from engine.UNMET on (a Build page puts a released row's clash in
    front of them: build-schedule-seed.ts markReleasedUnplaced), or None for any other row."""
    from .engine import UNMET

    at = reason.find(f"{UNMET}:")
    return None if at < 0 else reason[at:]


def _names(words: str, r: _Unmet) -> bool:
    """Whether a row's "requirement not met" words are true of requirement `r` now: they say the student still needs
    exactly its options, and what they say about the courses the student takes is what is true now (r.held). A build's
    row may say more after that (a released lock, an untried course, the default, a course with no section: facts about
    that build); a row a saved change wrote says nothing more."""
    from .engine import UNMET, UNMET_HEAD_END, UNMET_SAVED_END, _taken_sentences

    head, said = f"{UNMET}: this student still needs {' or '.join(r.options)}", _taken_sentences(r.held)
    if words == head + UNMET_SAVED_END + said:
        return True
    lead = head + UNMET_HEAD_END + said
    return words.startswith(lead) and _TAKEN_WORDS not in words[len(lead):]


def _locked_courses(sch: Schedule, aid: str) -> frozenset[str]:
    """The courses of `aid` whose placement is locked."""
    return frozenset(c for a, c in sch.locked if a == aid)


def held_claim(mine: dict[str, str], locked: Collection[str], course: str, reason: str) -> bool | None:
    """Round 6 (review, 2026-11-22): whether what a row under `course` says the student holds is true now (`mine`: course
    -> section key; `locked`: the courses of theirs that are locked), or None when it says nothing of the kind. The
    engine's rows that say so are its HELD_ALTERNATIVE ones, wherever they start (a Build page puts a released row's
    clash in front): "{H}, an alternative to {course} in the files, is already placed (locked)"
    (engine.held_alternative_reason, and the fire limit's row: engine.fire_held_reason, or its words before round 7) is
    true while the student holds section H, locked; "the files give this student {X} in the same requirement, so the
    locked {course} row" (engine.released_alternative_reason, whose "To switch, drop X" says they hold X) while they
    hold a section of X. Each is read with its switch or without (round 7: the build writes a switch only when Review
    takes it). TS twin: advisor-scope.ts heldClaim."""
    from .engine import HELD_ALTERNATIVE

    at = reason.find(f"{HELD_ALTERNATIVE}: ")
    if at < 0:
        return None
    words = reason[at + len(HELD_ALTERNATIVE) + 2:]
    given = "the files give this student "
    if words.startswith(given):
        end = words.find(f" in the same requirement, so the locked {course} row")
        return None if end < 0 else words[len(given):end] in mine
    end = words.find(f", an alternative to {course} in the files, is already placed (locked)")
    if end < 0:
        return None
    held = words[:end]
    return any(key == held and c in locked for c, key in mine.items())


_BLOCKED_BY = "blocked by "
_LOCKED_NOTE = " (locked)"
_PICK_NOTE = " (an 'either' pick; "
# Round 8 (J7): how a Build page names the locked row a released one clashed with
# (build-schedule-seed.ts markReleasedUnplaced: "{from} from the Master sheet clashed with {clashWith} ({overlap}) and was
# not kept; ...", or "the locked {from} clashed with ...")
_CLASHED_WITH = " clashed with "


def _key_at(keys: Collection[str], text: str, at: int) -> str | None:
    """The longest section key of `keys` that `text` holds from `at` on, followed by its end or by a character that is
    no ASCII letter or digit (so "90-777 A" is never read out of "90-777 A1"); None when there is none."""
    found = None
    for k in keys:
        end = at + len(k)
        if (text.startswith(k, at) and (end == len(text) or not (text[end].isascii() and text[end].isalnum()))
                and (found is None or len(k) > len(found))):
            found = k
    return found


def named_blockers(keys: Collection[str], reason: str) -> list[str]:
    """Round 7 (review, 2026-11-22): every section key the "blocked by" lists of a reason name, in their order: what
    engine._unplaced_reason writes, in a seat row ("C full (2 / 2), blocked by 90-705 B") and a clash row ("A blocked
    by 94-700 A (locked)"), each blocker as engine._blocker_name writes it: its key, then " (locked)" or " (an
    'either' pick; ...)", and ", " before the next. `keys`: the dataset's section keys; a list ends at the first word
    that is not one. Round 8 (J7): first, the locked row a Build page's released row says it clashed with ("90-713 A
    from the Master sheet clashed with 94-700 A (...) and was not kept; ..."): that row kept its section from the
    released one, so it is read the same way. TS twin: advisor-scope.ts namedBlockers."""
    keys = [k for k in keys if k in reason]
    out: list[str] = []
    at = reason.find(_CLASHED_WITH)
    if at >= 0 and (key := _key_at(keys, reason, at + len(_CLASHED_WITH))) is not None:
        out.append(key)
    at = reason.find(_BLOCKED_BY)
    while at >= 0:
        i = at + len(_BLOCKED_BY)
        while (key := _key_at(keys, reason, i)) is not None:
            out.append(key)
            i += len(key)
            if reason.startswith(_LOCKED_NOTE, i):
                i += len(_LOCKED_NOTE)
            elif reason.startswith(_PICK_NOTE, i):
                close = reason.find(")", i)
                if close < 0:
                    break
                i = close + 1
            if not reason.startswith(", ", i):
                break
            i += 2
        at = reason.find(_BLOCKED_BY, at + 1)
    return out


def _names_section_gone(ds: Dataset, mine: dict[str, str], reason: str) -> bool:
    """Round 7 (G3): whether a row's words name, as what blocks its course, a section the student does not hold now
    (`mine`: course -> section key)."""
    return any(mine.get(ds.sections[k].course) != k for k in named_blockers(ds.sections, reason))


# Round 9 (review, 2026-11-23): how engine._unplaced_reason says that sections of the row's course are open to the
# student ("section B is free now", "sections B, C are free now"), at the start of the engine's words or after a "; "
# (a Build page's clash in front of them; engine._final_reason's alternatives after them)
_FREE_NOW = re.compile(r"(?:^|; )sections? (.+?) (?:is|are) free now(?=$|;)")


def _free_now_false(ds: Dataset, sch: Schedule, aid: str, course: str, reason: str, place_tba: bool = True) -> bool:
    """Round 9 (review, 2026-11-23): whether a row's words call a section of `course` free now ("section B is free now")
    that the student could not take now: it meets their week Monday to Thursday, it has no seat, or it is no section
    the build may fill (a Z section; one with no set time when the term answered "no" to the TBA question,
    `place_tba`), by alternates_for (the move op's own reading). A row that says nothing of the kind: False. TS twin:
    advisor-scope.ts freeNowFalse."""
    m = _FREE_NOW.search(reason)
    if m is None:
        return False
    alts = {a["key"]: a for a in alternates_for(ds, sch, aid, course, place_tba=place_tba)}
    return any(not (a := alts.get(f"{course} {letter}")) or not (a["fits"] and a["seat"])
               for letter in m.group(1).split(", "))


_SWITCH_HEAD = "To switch, drop "


def _advice_refused(ds: Dataset, aid: str, mine: dict[str, str], course: str, reason: str) -> bool:
    """Round 7 (review, 2026-11-22): whether a held row under `course` advises a hand action Review refuses the student
    now: "To switch, drop X and add {course} in Review." (X a section key or a course) when validator.switch_refused
    refuses that switch on their week (`mine`), or the fire limit's words before round 7, "add {course} by hand only if
    this student should take both", when it refuses the add. A row with no advice: False."""
    at = reason.find(_SWITCH_HEAD)
    end = reason.find(f" and add {course} in Review.", at) if at >= 0 else -1
    if end >= 0:
        what = reason[at + len(_SWITCH_HEAD):end]
        return validator.switch_refused(ds, aid, course, mine, ds.sections[what].course if what in ds.sections else what)
    if f"add {course} by hand only if this student should take both" in reason:
        return validator.switch_refused(ds, aid, course, mine, None)
    return False


def fit_line(course: str, alts: list[dict], limit: int = 3) -> str:
    """Round 8 (J7): the sentence a Build page's released row ends with, facts only: the sections of `course` that fit
    the student's week (alternate_words each, the first `limit`), or that none does. alternates_line's words without
    its "move one of the clashing courses instead", which named no move and could be one Review refuses. TS twin:
    advisor-scope.ts fitLine."""
    if not any(a["fits"] for a in alts):
        return f"No other section of {course} fits this student's week."
    return alternates_line(course, alts, limit)


def _split_line(course: str, reason: str) -> tuple[str, bool]:
    """Round 8 (J7): a row's words without the sentence a Build page put after them (build-schedule-seed.ts
    markReleasedUnplaced: "... . Sections of {course} that fit this student's week: ..." or "... . No other section of
    {course} fits this student's week..."), and whether it had one."""
    at = max(reason.rfind(f". Sections of {course} that fit this student's week: "),
             reason.rfind(f". No other section of {course} fits this student's week"))
    return (reason, False) if at < 0 else (reason[:at], True)


def _with_line(ds: Dataset, sch: Schedule, aid: str, course: str, mine: dict[str, str], core: str, line: bool,
               place_tba: bool) -> str:
    """Round 8 (J7): a kept row's words with its Build page sentence read again on the student's week now (fit_line),
    so it names the sections that fit now; none when Review refuses every section of the course
    (validator.refuses_course), as a Build page writes none then. A row with no such sentence keeps its words."""
    if not line or validator.refuses_course(ds, aid, course, mine):
        return core
    return f"{core}. {fit_line(course, alternates_for(ds, sch, aid, course, place_tba=place_tba))}"


def request_reason(ds: Dataset, sch: Schedule, aid: str, course: str, place_tba: bool = True) -> str:
    """Round 8 (J1): what the engine writes for a request of `course` that no requirement of the student owes (an
    elective the office locked, a released lock of a course nobody owes), read on a saved schedule: the reason a saved
    change gives such a row once its words are no longer true. A locked section of another course of a cell of their
    program that holds `course`: engine.held_alternative_reason, with its switch only when Review takes it
    (validator.switch_refused), as the build writes it (engine._settle_held_rows). Otherwise engine._unplaced_reason's
    words on the week now: each section of the course the build may fill, and what keeps the student out of it (the
    sections of theirs it meets Monday to Thursday, "(locked)" after a locked one; or full, with the seats on the side
    that binds), by alternates_for, the move op's own reading of the week and the seats (a room past its seats is not
    named, and an "either" pick's note is not known after the build). Facts only. Round 9 (review, 2026-11-23): with the
    term's answer to the TBA question (`place_tba`, the move op's settings), as the build reads it: "no" leaves out a
    section with no set time, and the words say so (engine.left_out_clause, engine.closed_reason). TS twin:
    advisor-scope.ts requestReason."""
    from .engine import FULL_REASON, closed_reason, held_alternative_reason, left_out_clause

    mine = sch.student_sections(aid)
    held = next((mine[c] for g in ds.groups_for(ds.students[aid].program) if course in g.courses
                 for c in g.courses if c != course and c in mine and (aid, c) in sch.locked), "")
    if held:
        return held_alternative_reason(held, course, not validator.switch_refused(ds, aid, course, mine,
                                                                                  ds.sections[held].course))
    closed = closed_reason(ds, course, place_tba)
    if closed:
        return closed
    alts = {a["key"]: a for a in alternates_for(ds, sch, aid, course, place_tba=place_tba)}
    options = [s for s in ds.sections_for(course) if s.key in alts]
    parts: list[str] = []
    free: list[str] = []
    full: list[str] = []
    for s in options:
        a = alts[s.key]
        names = [k + (_LOCKED_NOTE if (aid, ds.sections[k].course) in sch.locked else "") for k in a["conflicts"]]
        blocked = f"blocked by {', '.join(names)}" if names else ""
        if a["seat"]:
            if blocked:
                parts.append(f"{s.section} {blocked}")
            else:
                free.append(s.section)
            continue
        full.append(s.section)
        parts.append(f"{s.section} full ({a['seats']}){', ' + blocked if blocked else ''}")
    if free:
        return f"section{'s' if len(free) != 1 else ''} {', '.join(free)} {'are' if len(free) != 1 else 'is'} free now"
    left_out = left_out_clause(ds, course, place_tba)
    n = len(options)
    if len(full) == n:
        return f"{FULL_REASON}: every section of {course} is full — {'; '.join(parts)}{left_out}"
    if full:
        return f"{FULL_REASON} for this student in {course} — {'; '.join(parts)}{left_out}"
    head = f"none of the {n} section{'s' if n != 1 else ''} fit around this student's other courses"
    return f"{head} — {'; '.join(parts)}{left_out}"


def _kept_reason(ds: Dataset, sch: Schedule, aid: str, mine: dict[str, str], locked: Collection[str],
                 unmet: list[_Unmet], course: str, reason: str, place_tba: bool = True,
                 true_stays: bool = False) -> str | None:
    """reconcile_takes_out and reconcile_requirements' rule for one row of the student, once their sections (`mine`),
    their locked courses (`locked`) and requirements with no course (`unmet`) are read: None when the row goes, else the
    words it keeps. Both paths keep true held-alternative rows with valid advice. A batch can also keep other rows
    under a course Review refuses (`true_stays`)."""
    from .engine import STOPPED_REASON, _taken_alternatives

    core, line = _split_line(course, reason)
    holders = [members for members, _cell in _owed(ds, aid) if course in members]
    if not holders:
        # round 8 (J1): a row of a course no requirement of theirs owes is never taken out (a released lock or an
        # elective the office locked is a request of its own course). Once what it says is not true, it says what the
        # engine writes for that request now. Round 9: also once a section it calls free is not free for them now
        if (_names_section_gone(ds, mine, core) or held_claim(mine, locked, course, core) is False
                or _advice_refused(ds, aid, mine, course, core) or _free_now_false(ds, sch, aid, course, core, place_tba)):
            return request_reason(ds, sch, aid, course, place_tba)
        return _with_line(ds, sch, aid, course, mine, core, line, place_tba)
    if all(any(c in mine for c in members) for members in holders):
        return None
    # round 7: what it says blocks the course is gone. Round 9: or a section it calls free is not free for them now
    if _names_section_gone(ds, mine, core) or _free_now_false(ds, sch, aid, course, core, place_tba):
        return None
    claim = held_claim(mine, locked, course, core)
    if claim is not None:
        # Keep a true explanation even when its course also belongs to an unmet requirement.
        if not claim or _advice_refused(ds, aid, mine, course, core):
            return None
        return _with_line(ds, sch, aid, course, mine, core, line, place_tba)
    words = _unmet_words(core)
    if words is not None:
        return reason if any(course in r.members and _names(words, r) for r in unmet) else None
    if (not true_stays and any(course in r.members for r in unmet) and not core.startswith(STOPPED_REASON)
            and (course in ds.exempt_courses(aid) or _taken_alternatives(ds, aid, course, mine))):
        return None
    return _with_line(ds, sch, aid, course, mine, core, line, place_tba)


def reconcile_takes_out(ds: Dataset, sch: Schedule, aid: str, course: str, reason: str, place_tba: bool = True) -> bool:
    """Round 5 (review, 2026-11-22): whether reconcile_requirements takes a row of `aid` (under `course`, with `reason`)
    out once a hand change to them is saved. True when the row:

    1. lists only requirements the student holds a course of (row_for_met_requirement);
    2. names, as what blocks its course, a section the student does not hold now (round 7: named_blockers, the
       "blocked by" lists of a seat row or a clash row; a swap of 90-705 B for 94-702 A kept "A blocked by 90-705 B"
       on three rows). Rows about other students' sections or seat counts are not read: another student's change can
       make those stale too;
    3. says they hold a section or course that they do not hold now (held_claim; round 6: a build's "already has an
       alternative: H A ... is already placed (locked)" row stayed word for word once a change dropped H or moved it
       to another section, and as a row under a course of the cell the change left with no course it kept that cell
       from getting a row of its own), or it advises a hand action Review refuses now
       (_advice_refused: its switch, validator.switch_refused). Otherwise 4 and 5 never take it out;
    4. is a "requirement not met" row that is not true now: no requirement of theirs with no course is one it names
       (the courses it says they still need are not exactly that requirement's, or its row is under no course of it),
       or what it says about the courses they take is not what is true now;
    5. is any other row of a requirement they have no course for, under a course Review refuses them now: one they are
       exempt from, or one that would be a second course of one requirement with a course they take. Its fix offered
       a hand action Review refuses (round 6: suggest_fix gives such a row the plain fix now), and the reconcile's own
       row names the requirement instead. A row the time limit left (engine.STOPPED_REASON) offers none and stays.

    Other rows stay, including an accurate held-alternative explanation whose advice is still allowed.

    Round 8 (review, 2026-11-23): a row of no requirement of theirs (an elective the office locked, a released lock of
    a course nobody owes) is never taken out. Round 7's rule 2 took such a row out once its blocker was gone, and
    nothing took its place: the request was neither placed nor listed (60 such rows on the round 7 review's random
    changes). It stays, and once it names as its blocker a section they no longer hold, says they hold what they do
    not hold, or advises a switch Review refuses, it says instead what the engine writes for that request now
    (request_reason). Rule 2 reads the locked row a Build page says a released row clashed with too ("... clashed with
    94-700 A (...) and was not kept"), and a kept row's Build page sentence ("Sections of X that fit this student's
    week: ...") is read again on the week now (_with_line), so it names the sections that fit now and nothing Review
    refuses. TS twin: advisor-scope.ts reconcileTakesOut, which the save gate reads (store.ts checkEdit)."""
    if aid not in ds.students:
        return False
    mine = sch.student_sections(aid)
    return _kept_reason(ds, sch, aid, mine, _locked_courses(sch, aid), _unmet_now(ds, aid, mine), course, reason,
                        place_tba) is None


def reconcile_requirements(ds: Dataset, sch: Schedule, aid: str, place_tba: bool = True) -> None:
    """Round 4 (review, 2026-11-22): one student's rows after a hand change to them, read as Mark final reads them
    (_owed). It ends two known limits of a hand change: a switch that met one cell could leave another cell the
    dropped course met with no course and no row (Mark final then refused the version), and a row stayed after a
    person met its cell with another course of it (apply_move takes a row out only when its own course is placed).
    Round 5: every "requirement not met" row of the student is true of the requirement it names, and every row for a
    requirement they have no course for offers no hand action Review refuses.

    1. Every row of the student reconcile_takes_out names goes, whatever wrote it (the build or an earlier change): a
       row that lists only requirements they hold a course of, a row that names a section they no longer hold as what
       blocks its course, a row that says they hold a section or course they do not hold now, a held row under a
       course of a requirement with no course or with advice Review refuses, a "requirement not met" row that is not
       true now, and any other row of a requirement with no course under a course Review refuses them. Round 8: a row
       of no requirement of theirs stays, with the engine's words for that request now once its own are not true
       (request_reason), and a kept row's Build page sentence is read again on the week now (_with_line); each such
       row stays in its place.
    2. Every requirement still with no course gets a "requirement not met" row naming it (engine.unmet_saved_reason),
       unless a row of theirs names it already (a "requirement not met" row true of it), or another row of theirs is
       under a course of it (a row of the build's own: a seat, a clash, the time limit). The row says the courses that
       meet it (its pick, else fill_options, as engine._list_unmet reads them) and which of them are alternatives to a
       course the student holds. Facts true when the change is saved, and no advice: its fix is no search
       (webapi.UNMET_SAVED_FIX). It is under the first of those courses with no row of the student that is no such
       alternative, else the first with no row. A student has one row a course, so the requirements are read in order
       of how many courses they name, fewest first (_owed order on a tie): a requirement of one course is not left
       without its row because one of several took that course first. When every one of its courses has a row (each
       naming another requirement), none is added: those rows list it, as Mark final reads a row under any course of a
       requirement. A row added here counts for the requirements read after it; the rows added go at the end, in
       _owed order.

    Nothing is placed and no course is chosen. Every other student's rows are left as they are. Round 9 (review,
    2026-11-23): `place_tba` is the term's answer to the TBA question (the move op's settings), so a row's words are
    read and rewritten with the sections the build may fill. TS twin: advisor-scope.ts reconcileRequirements
    (src/lib/reconcile-parity.test.mjs runs both on the same cases)."""
    from .engine import unmet_saved_reason  # engine never imports this module: no cycle

    if aid not in ds.students:
        return
    mine = sch.student_sections(aid)
    locked = _locked_courses(sch, aid)
    unmet = _unmet_now(ds, aid, mine)
    kept: list[Unplaced] = []
    for u in sch.unplaced:
        words = u.reason if u.andrew_id != aid else _kept_reason(ds, sch, aid, mine, locked, unmet, u.course, u.reason,
                                                                 place_tba)
        if words is not None:
            kept.append(u if words == u.reason else Unplaced(aid, u.course, words))
    sch.unplaced = kept
    rows = [u for u in sch.unplaced if u.andrew_id == aid]
    added: dict[int, Unplaced] = {}
    for i in sorted(range(len(unmet)), key=lambda i: len(unmet[i].options)):  # stable: _owed order on a tie
        r = unmet[i]
        if any(u.course in r.members and ((words := _unmet_words(u.reason)) is None or _names(words, r)) for u in rows):
            continue
        free = [c for c in r.options if all(u.course != c for u in rows)]
        if free:
            added[i] = Unplaced(aid, next((c for c in free if not r.taken[c]), free[0]), unmet_saved_reason(r.options, r.held))
            rows.append(added[i])
    sch.unplaced += [added[i] for i in sorted(added)]


def batch_rows(ds: Dataset, sch: Schedule, aid: str, place_tba: bool = True,
               confirmed_drops: Collection[str] = ()) -> None:
    """Round 9 (review, 2026-11-23): one student's rows once a batch changed their placements (an Ask plan, the check's
    suggestion, Review's room fix or swap with another student, Results' drop: the TS batch path, which applies the
    actions and reads no row; the check's score applies its candidates here the same way, check._apply).

    1. A row whose words are not true now goes, as reconcile_requirements takes it out (_kept_reason with
       `true_stays`): a row of requirements they now have a course of, one that names as what blocks its course a
       section they no longer hold or calls free a section that is not, one that says they hold what they do not, a held
       row whose switch Review refuses, a "requirement not met" row that is not true now. A row of a course no
       requirement of theirs owes is rewritten instead (request_reason), and a kept row's Build page sentence is read
       again, each in its place. A true row stays, also where reconcile_requirements would put a requirement's own row
       in its place (QUESTIONS.md question 12 asks which reading should win).
    2. A requirement with no course that the batch's rows listed (a row under a course of it, as Mark final reads it)
       and that no row lists once those rows are out gets its own row (engine.unmet_saved_reason), as
       reconcile_requirements writes it. A requirement the batch leaves with no course and no row gets none: whether a
       batch should list it (an Ask drop may mean to drop a requirement) is QUESTIONS.md question 13.

    Nothing is placed and no course is chosen; every other student's rows are left as they are. TS twin: advisor-scope.ts
    batchRows."""
    from .engine import unmet_saved_reason  # engine never imports this module: no cycle

    if aid not in ds.students:
        return
    mine = sch.student_sections(aid)
    locked = _locked_courses(sch, aid)
    unmet = _unmet_now(ds, aid, mine)
    kept: list[Unplaced] = []
    for u in sch.unplaced:
        words = u.reason if u.andrew_id != aid else _kept_reason(ds, sch, aid, mine, locked, unmet, u.course, u.reason,
                                                                 place_tba, true_stays=True)
        if words is not None:
            kept.append(u if words == u.reason else Unplaced(aid, u.course, words))
    sch.unplaced = kept
    rows = [u for u in sch.unplaced if u.andrew_id == aid]
    added: dict[int, Unplaced] = {}
    for i in sorted(range(len(unmet)), key=lambda i: len(unmet[i].options)):  # stable: _owed order on a tie
        r = unmet[i]
        if confirmed_drops:
            key = json.dumps([aid, sorted(set(r.members))], ensure_ascii=False, separators=(",", ":"))
            if key in confirmed_drops:
                continue
        if any(u.course in r.members and ((words := _unmet_words(u.reason)) is None or _names(words, r)) for u in rows):
            continue
        free = [c for c in r.options if all(u.course != c for u in rows)]
        if free:
            added[i] = Unplaced(aid, next((c for c in free if not r.taken[c]), free[0]), unmet_saved_reason(r.options, r.held))
            rows.append(added[i])
    sch.unplaced += [added[i] for i in sorted(added)]


def reconcile_batch(ds: Dataset, before: Schedule, sch: Schedule, place_tba: bool = True,
                    confirmed_drops: Collection[str] = ()) -> None:
    """Round 9 (review, 2026-11-23): batch_rows for each student whose placements the batch changed (`before` to `sch`:
    a section or a lock), in dataset order. TS twin: advisor-scope.ts reconcileBatch, which the versions route reads
    for every batch but an Ask undo (store.ts createVersion)."""
    pairs = set(before.assignments) | set(sch.assignments)
    changed = {a for a, c in pairs if before.assignments.get((a, c)) != sch.assignments.get((a, c))
               or ((a, c) in before.locked) != ((a, c) in sch.locked)}
    for aid in ds.students:
        if aid in changed:
            batch_rows(ds, sch, aid, place_tba, confirmed_drops)


def suggest_fix(ds: Dataset, sch: Schedule, andrew_id: str, course: str, counts: dict[str, int] | None = None,
                placed: dict[str, str] | None = None, occ: Occupancy | None = None, place_tba: bool = True) -> dict:
    """One-step fix for an unplaced (andrew_id, course): {kind: "unlock"|"move"|"none", text, move?}.

    A section blocked only by a locked course -> unlock it and re-run. Else a section blocked by one unlocked
    course that can move to another conflict-free section (one level, like the engine's repair; verified with
    preview_move on a copy) -> that move. Else none.
    Round 10 (L1): a caller with many rows of one schedule (webapi._reports) passes ``counts`` (sch.section_counts())
    and ``placed`` (the student's sch.student_sections) worked out once, since each is a pass over every assignment.
    2026-11-05 (the owner's rule, the max is a ceiling): a conflict-free section is a fix only while it has a seat
    (``occ``, the seat rule, built here when the caller has none); when every conflict-free section is full the
    fix is a seat, not a move, and the text says so.
    2026-11-05 (the owner's direction, needs-attention UX): a fix names how the suggested section differs from the
    one the student holds (pattern_phrase: "A1 → A2 (same days, different time)") and carries ``alternates``, every
    real alternate the student may pick among instead (alternates_for rows; for a move, each one of the blocker's
    sections that frees the target, with ``frees`` naming it). Nothing is forced into a Monday-to-Thursday overlap.
    2026-11-20 (the build plan's section 7): a Z section is never suggested; a course with only Z sections gets
    Z_ONLY_FIX (a person can still place the student there by hand). Review (2026-11-20): with `place_tba` false (the
    run's TBA answer "no") a section with no set time is never suggested either (models.build_may_fill).
    Round 6 (review, 2026-11-22): a course Review refuses the student whatever the section (review_refuses: exempt, or
    a second course of one requirement with a course they hold) gets NO_MOVE_FIX: every other fix would offer it.
    """
    every = ds.sections_for(course)
    if not every:
        return {"kind": "none", "text": "No sections offered this term"}
    week = sch.student_sections(andrew_id) if placed is None else placed
    if review_refuses(ds, andrew_id, course, week):  # round 6: no fix offers what Review refuses
        return {**NO_MOVE_FIX, "alternates": []}
    options = [s for s in every if build_may_fill(s, place_tba)]
    if not options:
        return dict(Z_ONLY_FIX) if all(s.z_section for s in every) else dict(TBA_ONLY_FIX)
    mine = {c: k for c, k in week.items() if c != course}

    def blockers(sec, placed: dict[str, str]) -> list[str]:
        return sorted(validator.clashing_keys(ds, sec, placed))

    counts = sch.section_counts() if counts is None else counts
    load = lambda s: s.enrolled + counts.get(s.key, 0)  # noqa: E731
    ranked = sorted(((blockers(s, mine), s) for s in options), key=lambda bs: (len(bs[0]), load(bs[1]), bs[1].key))
    occ = occ or Occupancy(ds)
    if not ranked[0][0]:
        loads = {k: s.enrolled + counts.get(k, 0) for k, s in ds.sections.items()}
        open_ = [s for b, s in ranked if not b and validator.has_seat(occ, loads, s.key)]
        if open_:
            alts = alternates_for(ds, sch, andrew_id, course, counts=counts, placed={**mine}, occ=occ, place_tba=place_tba)
            return {"kind": "none", "text": f"{open_[0].key} has no conflict; assign it in Review",
                    "alternates": [a for a in alts if a["fits"]]}
        full = [s for b, s in ranked if not b]
        used, lim, _shared = occ.binding(loads, full[0].key)
        where = f"{full[0].key} ({used} / {lim}{occ.room_note(loads, full[0].key)})"
        more = f" and {len(full) - 1} more" if len(full) > 1 else ""
        return {"kind": "none", "text": f"No conflict, but every section that fits is full: {where}{more}. "
                                        "Ask to raise the max in the Student Services Suite, or move a student out first"}
    single = [(ds.sections[b[0]], s) for b, s in ranked if len(b) == 1]

    def frees(blocker: Section, target: Section) -> list[dict]:
        """The blocker's other sections that free `target` for this student: fit around the rest of the week and let
        `target` fit too, each verified with preview_move on a copy (the alternates the student may pick among)."""
        rows = []
        for a in alternates_for(ds, sch, andrew_id, blocker.course, counts=counts, placed={**mine}, occ=occ,
                                place_tba=place_tba):
            alt = ds.sections[a["key"]]
            trial = {**mine, blocker.course: alt.key}
            if blockers(alt, trial) or blockers(target, trial):
                continue
            moved = sch.copy()
            moved.assignments[(andrew_id, blocker.course)] = alt.key
            if preview_move(ds, sch, andrew_id, blocker.course, alt.key).ok and \
                    preview_move(ds, moved, andrew_id, course, target.key).ok:
                rows.append({**a, "frees": target.key})
        return rows

    for blocker, target in single:
        if validator.locked(sch, andrew_id, blocker.course):
            return {"kind": "unlock", "text": f"Unlock {blocker.key} and re-run", "alternates": frees(blocker, target)}
    for blocker, target in single:
        rows = frees(blocker, target)
        if rows:
            # the engine's own order: a seat first, then the emptiest section (load, then key)
            rows.sort(key=lambda a: (not a["seat"], load(ds.sections[a["key"]]), a["key"]))
            first = rows[0]
            return {"kind": "move",
                    "text": f"Move {blocker.key} → {first['section']} ({first['phrase']}), then {course} fits in {target.section}",
                    "move": {"andrew_id": andrew_id, "course": blocker.course, "from": blocker.key, "to": first["key"]},
                    "alternates": rows}
    return {**NO_MOVE_FIX, "alternates": []}
