"""Room recommendations and room decisions (the owner's rules, Parth; PR 4b-1, 2026-11-11). The engine never moves a
room on its own: it recommends, Erin decides, and only her saved decisions change a room.

The problem: a room past its seats at one moment (a day letter, a mini half and a minute, Friday included: the
occupancy rule of occupancy.py). Mini 1 and Mini 2 at the same clock time never meet at once; a full-semester section
meets in both halves. On Set B the Master sheet's own locked rows put 96 students in HBH 1206 (60 seats) at MW 9:30 in
Mini 1 (95-796 D1 42, 95-896 A 54). Nothing the scheduler does inside the room can fix that.

  * **Recommendations** (plan_room_moves): a SIMULATION on a scratch copy of the dataset. For each room still past its
    seats it picks one unit to move to a room that fits at every moment of that meeting, applies it to the scratch copy
    only, and goes on, in order; each recommendation records the earlier ones it depends on (it fits only because one
    of them took a class out of its target room). The dataset passed in is never changed and the run's dataset is
    never the scratch copy: a recommendation changes nothing until Erin accepts it.
  * **A unit** is the sections of the SAME course meeting together in one room at the same times (one section, or
    90-710 A and B on Friday at 11:00 in HBH A301). Two different courses in one room at once are never merged: that
    is exactly what an over-full room looks like. A unit moves whole, with the needs of its members added together; a
    partner with no typed max can't be sized, so the unit is a RoomProblem ("set a max for X first"), never a guess.
  * **Fit**: a room fits a unit when, at every moment of the meeting, its seats less what every other class in it then
    may need is at least the unit's need. A class's need is the larger of its max and its students (the office's load:
    prior enrollment plus the kept rows, at room_check and before placement), so a move never takes seats a partner may
    still fill.
  * **The choice** (pinned by tests/test_room_moves.py): a move that clears the overage first (the room is then within
    its seats at that moment), then the unit that needs fewer seats, then the smallest room that fits (least waste),
    then one in the same building, then by name. A meeting is recommended once at most, and a meeting Erin has already
    decided counts as moved.
  * **Candidates**: every room the term knows with seats: the rooms named by sections (their seats as the build applies
    them, edited capacities included) and the Room capacity sheet's rows (Dataset.rooms), and a room one of Erin's
    decisions emptied (the dataset before the decisions: Codex review, #144). Placeholders (TBA, remote, online)
    never are.
  * **No room fits**: a RoomFlag in plain words. The build then leaves the protected rows in that room where they are
    (the Master sheet's own placements and rows saved with the room confirmed), moves the other locked rows out or
    leaves them for a person (the fire limit, narrowed 2026-11-20), and adds nobody to it (engine.py, step 7).
  * **Decisions** (apply_decisions): Erin's accepted recommendations, keyed by the section and the meeting's identity
    (days, start, end, mini and the room it moves from; never the row index). One is applied only while that meeting
    is still in that room and its target still fits: oldest first, each kept when it fits beside what is kept already,
    and after each one kept the earlier ones that did not fit are tried again before any later one; otherwise it reads "no longer matches the files" or "no longer fits", and is not applied. A unit's decisions stand or fall together. Applying one
    is _moved: the meeting's room changes, the section's room follows when none of its meetings is left in the old one,
    and a limit worked out from the room is worked out again.

engine.run applies the decisions passed to it, records the recommendations on what is left (on the office's own load,
before placement) and applies nothing else. webapi.op_room_check answers the same before a build, with a verdict the
decision write checks (src/lib/room-decisions-store.ts).
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field, replace

from .models import DAYS, Dataset, Section
from .occupancy import _room_of, is_placeholder_room, room_seats
from .rooms import normalize_room, section_limit
from .timeparse import fmt_time

# the fitting rooms a recommendation lists besides its pick ("Pick another room", 4b-2)
ALTERNATIVES_MAX = 8
# a decision's state on the dataset it is applied to (DecisionStatus.status)
APPLIES, DONE, STALE, NO_FIT = "applies", "done", "stale", "no_fit"
STATUS_WORDS = {
    STALE: "no longer matches the files; decide again",
    NO_FIT: "no longer fits; decide again",
}


def decision_id(section: str, days: str, start: int, end: int, mini: str, from_room: str) -> str:
    """The key of one meeting's decision: the section and the meeting's identity (days, start, end, the section's mini
    and the room it moves from, normalized), never the row index. TS twin: room-decisions.ts roomDecisionId."""
    return f"{section}|{days}|{start}|{end}|{mini}|{normalize_room(from_room)}"


def _when(days: str, start: int, end: int, mini: str) -> str:
    half = f" (Mini {mini})" if mini in ("1", "2") else ""
    return f"{days} {fmt_time(start)}-{fmt_time(end)}{half}"


def when_words(days: str, start: int, end: int, mini: str) -> str:
    """"F 11:00AM-12:20PM in Mini 1": a moment inside a sentence (the reason on a row the fire limit left out)."""
    half = f" in Mini {mini}" if mini in ("1", "2") else ""
    return f"{days} {fmt_time(start)}-{fmt_time(end)}{half}"


def _building(label: str) -> str:
    """"HBH 1206" -> "HBH": the letters a room name starts with (same building, the fourth tie-break)."""
    m = re.match(r"\s*([A-Za-z]+)", label)
    return m.group(1).upper() if m else ""


def _keys(keys) -> str:
    """"90-710 A", "90-710 A and 90-710 B", "a, b and c"."""
    keys = list(keys)
    return keys[0] if len(keys) == 1 else f"{', '.join(keys[:-1])} and {keys[-1]}"


@dataclass(frozen=True)
class Decision:
    """One accepted move of one meeting, as the term stores it (Term.roomDecisions): the section, the meeting's identity,
    the room it moves from and the room it moves to. `unit`: the ids of the unit's decisions, itself included (empty:
    alone); they stand or fall together."""
    section: str
    days: str
    start: int
    end: int
    mini: str
    from_room: str
    to_room: str
    unit: tuple[str, ...] = ()

    @property
    def id(self) -> str:
        return decision_id(self.section, self.days, self.start, self.end, self.mini, self.from_room)

    def as_dict(self) -> dict:
        return {"id": self.id, "section": self.section, "days": self.days, "start": self.start, "end": self.end,
                "mini": self.mini, "from_room": self.from_room, "to_room": self.to_room,
                **({"unit": list(self.unit)} if len(self.unit) > 1 else {})}


@dataclass(frozen=True)
class DecisionStatus:
    """What a decision did on one dataset: APPLIES, DONE, STALE or NO_FIT, and why in plain words."""
    id: str
    section: str
    status: str
    why: str

    def as_dict(self) -> dict:
        return {"id": self.id, "section": self.section, "status": self.status, "why": self.why}


@dataclass(frozen=True)
class Recommendation:
    """One recommended move: the unit's meetings (section key, meeting index, the section's mini), the meeting's time,
    the rooms as the files spell them with their seats, the unit's need, the room's occupancy at the moment that is over
    (`students`, with who was in it: `present`), whether moving the unit clears that moment (`clears`), the ids of the
    earlier recommendations it depends on, and the other rooms that fit, best first."""
    members: tuple[tuple[str, int, str], ...]
    days: str
    start: int
    end: int
    from_room: str
    from_seats: int
    to_room: str
    to_seats: int
    need: int
    students: int
    present: tuple[tuple[str, int], ...]
    clears: bool
    depends_on: tuple[str, ...] = ()
    alternatives: tuple[tuple[str, int], ...] = ()

    @property
    def mini(self) -> str:
        return self.members[0][2]

    @property
    def ids(self) -> list[str]:
        return [decision_id(k, self.days, self.start, self.end, mini, self.from_room) for k, _i, mini in self.members]

    @property
    def id(self) -> str:
        return self.ids[0]

    @property
    def sections(self) -> list[str]:
        return [k for k, _i, _m in self.members]

    def decisions(self, to_room: str | None = None) -> list[Decision]:
        """The decisions accepting it writes, one per member (to `to_room`, one of the alternatives, when given)."""
        unit = tuple(self.ids) if len(self.members) > 1 else ()
        return [Decision(k, self.days, self.start, self.end, mini, self.from_room, to_room or self.to_room, unit)
                for k, _i, mini in self.members]

    def words(self) -> str:
        """"Move 95-796 D1's MW 9:30AM-10:50AM (Mini 1) meeting from HBH 1206 to HBH A301 (150 seats): 96 students meet
        in HBH 1206 then (95-796 D1 42, 95-896 A 54) and it has 60 seats; HBH A301 has room for this class's 44." """
        who = ", ".join(f"{k} {n}" for k, n in self.present)
        whose = (f"{self.sections[0]}'s" if len(self.members) == 1
                 else f"{_keys(self.sections)}'s shared")  # a unit: they meet together
        cls = "this class's" if len(self.members) == 1 else "these classes'"
        tail = (f" It fits only once you accept {_keys(self.depends_on_sections)} first."
                if self.depends_on else "")
        return (f"Move {whose} {_when(self.days, self.start, self.end, self.mini)} meeting from {self.from_room} to "
                f"{self.to_room} ({self.to_seats} seats): {self.students} students meet in {self.from_room} then ({who}) "
                f"and it has {self.from_seats} seats; {self.to_room} has room for {cls} {self.need}.{tail}")

    @property
    def depends_on_sections(self) -> list[str]:
        return [i.split("|", 1)[0] for i in self.depends_on]

    def as_dict(self) -> dict:
        return {"id": self.id, "ids": self.ids, "sections": self.sections, "meetings": [i for _k, i, _m in self.members],
                "days": self.days, "start": self.start, "end": self.end, "mini": self.mini,
                "from_room": self.from_room, "from_seats": self.from_seats, "to_room": self.to_room,
                "to_seats": self.to_seats, "seats_needed": self.need, "students": self.students,
                "with": [{"section": k, "students": n} for k, n in self.present], "clears": self.clears,
                "depends_on": list(self.depends_on),
                "alternatives": [{"room": r, "seats": n} for r, n in self.alternatives],
                "decisions": [d.as_dict() for d in self.decisions()], "why": self.words()}


@dataclass(frozen=True)
class RoomFlag:
    """A room past its seats at a moment with no free room to take any class in it: for Erin, never overfilled."""
    room: str
    days: str
    start: int
    end: int
    mini: str
    students: int
    seats: int
    # the fewest seats any class that could move needs (one with students, not moved once already): no room had them
    # free; 0 when no class in it could move at all (each was moved once already, or has nobody in it)
    need: int
    members: tuple[tuple[str, int], ...]

    def words(self) -> str:
        """"HBH 1206, MW 9:30AM-10:50AM (Mini 1): 96 students in 60 seats (95-796 D1 42, 95-896 A 54) and no free room
        with 44 seats at that time. Move a class to a larger room or lower a max." """
        who = ", ".join(f"{k} {n}" for k, n in self.members)
        why = (f"no free room with {self.need} seats at that time" if self.need else
               "no class in it can move again (each was moved into this room already, or has nobody in it)")
        return (f"{self.room}, {_when(self.days, self.start, self.end, self.mini)}: {self.students} students in {self.seats} "
                f"seats ({who}) and {why}. Move a class to a larger room or lower a max.")

    def as_dict(self) -> dict:
        return {"room": self.room, "days": self.days, "start": self.start, "end": self.end, "mini": self.mini,
                "students": self.students, "seats": self.seats, "seats_needed": self.need,
                "with": [{"section": k, "students": n} for k, n in self.members], "why": self.words()}


@dataclass(frozen=True)
class RoomProblem:
    """A unit no recommendation can size: sections of one course meeting together in a room past its seats, one of
    them with no typed max (its need is unknown before the build). Erin sets the max on Rooms › Sections first."""
    room: str
    days: str
    start: int
    end: int
    mini: str
    sections: tuple[str, ...]
    missing: tuple[str, ...]

    def words(self) -> str:
        return (f"{self.room}, {_when(self.days, self.start, self.end, self.mini)}: {_keys(self.sections)} meet together "
                f"there and the room is past its seats; set a max for {_keys(self.missing)} first (Rooms › Sections), so "
                f"the seats they need can be counted.")

    def as_dict(self) -> dict:
        return {"room": self.room, "days": self.days, "start": self.start, "end": self.end, "mini": self.mini,
                "sections": list(self.sections), "missing": list(self.missing), "why": self.words()}


@dataclass
class RoomPlan:
    """plan_room_moves' answer: the recommendations in order, the rooms still past their seats once every one of them
    is taken (no room fits: the build leaves their kept rows where they are and adds nobody) and the units that can't be
    sized."""
    recommendations: list[Recommendation] = field(default_factory=list)
    flags: list[RoomFlag] = field(default_factory=list)
    problems: list[RoomProblem] = field(default_factory=list)


def room_table(ds: Dataset) -> dict[str, tuple[str, int]]:
    """normalized room -> (the room as the files spell it, its seats) for every physical room the term knows: the
    sections' rooms with their seats (edited capacities included; occupancy.room_seats), then the Room capacity sheet's
    rows for rooms no section names. A section's spelling wins (the same-room count matches it). Placeholders are left
    out."""
    labels: dict[str, str] = {}
    for s in ds.sections.values():
        for room in [s.room] + [m.room for m in s.meetings]:
            if room and not is_placeholder_room(room):
                labels.setdefault(normalize_room(room), room.strip())
    out = {name: (labels.get(name, name), seats) for name, seats in room_seats(ds).items() if name in labels}
    for room, seats in ds.rooms:
        name = normalize_room(room)
        if name and name not in out and seats > 0 and not is_placeholder_room(room):
            out[name] = (room.strip(), seats)
    return out


def with_sheet_seats(ds: Dataset) -> Dataset:
    """`ds` with every row that names a physical room but carries no seats (the section's room, a meeting's own room)
    given that room's seats: the rows' (occupancy.room_seats, the smallest any row gives: the rows win, as in
    room_table), else the Room capacity sheet's (Dataset.rooms); and a section limit worked out from its room worked out
    again (rooms.section_limit). room_table already counts a sheet-only room at the sheet's seats (the flags, the
    recommendations), but the placement's seat rule (occupancy) reads only the rows, so without this the build would seat
    students in such a room past the sheet's seats (Codex review of #144, found on the fire limit of the time); and once a decision seats one row of such a
    room, the room's other rows must keep its seats too (EGM review of round 5). Placeholders (TBA, remote, online) on
    either side never get seats. The same object when nothing changes. Idempotent."""
    known = dict(room_seats(ds))
    for room, seats in ds.rooms:
        name = normalize_room(room)
        if name and seats > 0 and name not in known and not is_placeholder_room(room):
            known[name] = seats

    def seats_of(room: str) -> int:
        return 0 if not room or is_placeholder_room(room) else known.get(normalize_room(room), 0)

    if not known:
        return ds
    sections = dict(ds.sections)
    for key, s in ds.sections.items():
        meetings = [replace(m, room_capacity=seats_of(m.room)) if m.room_capacity <= 0 and seats_of(m.room) else m
                    for m in s.meetings]
        out = s if all(a is b for a, b in zip(meetings, s.meetings)) else replace(s, meetings=meetings)
        if s.room_capacity <= 0 and seats_of(s.room):
            seats = seats_of(s.room)
            derived = s.capacity == section_limit(s.max_enrollment, 0)
            out = replace(out, room_capacity=seats,
                          capacity=section_limit(s.max_enrollment, seats) if derived else s.capacity)
        if out is not s:
            sections[key] = out
    changed = any(sections[k] is not ds.sections[k] for k in sections)
    return replace(ds, sections=sections) if changed else ds


def _typed(ds: Dataset) -> bool:
    return ds.records_max or any(s.max_enrollment > 0 for s in ds.sections.values())


def own_max(ds: Dataset) -> dict[str, int]:
    """The max a class's need starts from: the typed Maximum Enrollment when the dataset records one, else the limit
    (Occupancy.own_max's rule)."""
    typed = _typed(ds)
    return {k: (s.max_enrollment if typed else s.capacity) for k, s in ds.sections.items()}


def needs(ds: Dataset, load: dict[str, int]) -> dict[str, int]:
    """section key -> the seats it may need: the larger of its max and its load."""
    floor = own_max(ds)
    return {k: max(floor[k], load.get(k, 0)) for k in ds.sections}


class _Rooms:
    """Who meets in each room, per day and mini half: room -> (day, half) -> [(section key, meeting index, meeting)]."""

    def __init__(self, ds: Dataset):
        self.at: dict[str, dict[tuple[str, str], list]] = {}
        for s in ds.sections.values():
            for i, m in enumerate(s.meetings):
                name = _room_of(s, m)
                if not name:
                    continue
                for half in s.minis():
                    for d in m.days:
                        self.at.setdefault(name, {}).setdefault((d, half), []).append((s.key, i, m))

    def moment(self, room: str, d: str, half: str, t: int) -> list[tuple[str, int]]:
        """(section key, meeting index) of every class in the room at that minute, each section once, in key order."""
        seen: dict[str, int] = {}
        for key, i, m in self.at.get(room, {}).get((d, half), ()):
            if m.start <= t < m.end and key not in seen:
                seen[key] = i
        return sorted(seen.items())

    def points(self, room: str, d: str, half: str, start: int, end: int) -> list[int]:
        """The minutes in [start, end) where the room's occupancy can change: `start` and every start inside."""
        return sorted({start} | {m.start for _k, _i, m in self.at.get(room, {}).get((d, half), ()) if start < m.start < end})


def _over_moments(rooms: _Rooms, table: dict[str, tuple[str, int]], load: dict[str, int]):
    """Every (room, day, half, minute, members) where the room's real occupancy is past its seats, in room-name, day,
    half and time order."""
    for room in sorted(rooms.at):
        if room not in table:
            continue
        seats = table[room][1]
        for d in DAYS:
            for half in ("1", "2"):
                here = rooms.at[room].get((d, half))
                if not here:
                    continue
                for t in sorted({m.start for _k, _i, m in here}):
                    members = rooms.moment(room, d, half, t)
                    if sum(load.get(k, 0) for k, _ in members) > seats:
                        yield room, d, half, t, tuple(members)


def over_moments(ds: Dataset, load: dict[str, int], table: dict[str, tuple[str, int]] | None = None,
                 rooms: _Rooms | None = None):
    """The rooms past their seats at `load`, in order: (the room as typed, its seats, the day, the half, the members'
    (section key, meeting index), and the minutes they are all in it together (start, end)). The schedule op's
    independent room check reads them (webapi.rooms_the_build_grew); a caller may pass the room table and index it
    built once for `ds` (only the load changes)."""
    table = table if table is not None else room_table(ds)
    rooms = rooms if rooms is not None else _Rooms(ds)
    for room, d, half, t, members in _over_moments(rooms, table, load):
        yield (table[room][0], table[room][1], d, half, members, *_span(rooms, room, d, half, t, members))


def _fits_unit(rooms: _Rooms, room: str, seats: int, unit: list[tuple[Section, object]], need: dict[str, int]) -> bool:
    """Whether `room` has the unit's need free at every moment of its meeting (the other classes there counted at their
    full need; a member counts in the halves its own section meets)."""
    keys = {s.key for s, _m in unit}
    for s, m in unit:
        for half in s.minis():
            here = sum(need[x.key] for x, _ in unit if half in x.minis())
            for d in m.days:
                for t in rooms.points(room, d, half, m.start, m.end):
                    taken = sum(need[k] for k, _ in rooms.moment(room, d, half, t) if k not in keys)
                    if taken + here > seats:
                        return False
    return True


def _moved(s: Section, idx: int, from_room: str, to_label: str, to_seats: int) -> Section:
    """The section with meeting `idx` in `to_label`. When none of its meetings is left in its own room (Section.room)
    that room moves too, with its seats, and a limit worked out from the room (rooms.section_limit) is worked out
    again from the new one; the meeting keeps the room on its own row as well, so a dataset read without the
    `meeting_rooms` mark (webapi.dataset_from_json) reads it the same. TS twin of the result: the run's dataset takes
    the sections the op sends back (build-choices.ts withEngineRooms)."""
    meetings = list(s.meetings)
    meetings[idx] = replace(meetings[idx], room=to_label, room_capacity=to_seats)
    out = replace(s, meetings=meetings)
    if s.room and normalize_room(s.room) == from_room and not any(_room_of(out, m) == from_room for m in meetings):
        derived = s.capacity == section_limit(s.max_enrollment, s.room_capacity)
        out = replace(out, room=to_label, room_capacity=to_seats,
                      capacity=section_limit(s.max_enrollment, to_seats) if derived else s.capacity)
    return out


def _span(rooms: _Rooms, room: str, d: str, half: str, t: int, members) -> tuple[int, int]:
    """The minutes every member is in the room together around `t` (the latest start, the earliest end)."""
    ms = [m for k, i, m in rooms.at[room][(d, half)] if (k, i) in set(members) and m.start <= t < m.end]
    return max(m.start for m in ms), min(m.end for m in ms)


def _units(ds: Dataset, members) -> list[list[tuple[str, int]]]:
    """The members of one over-full moment grouped into units: the sections of one course whose meeting there has the
    same days and times (the files have no cross-list mark, so two courses are never one unit), in key order."""
    groups: dict[tuple, list[tuple[str, int]]] = {}
    for key, idx in members:
        s = ds.sections[key]
        m = s.meetings[idx]
        groups.setdefault((s.course, m.days, m.start, m.end), []).append((key, idx))
    return sorted(groups.values())


def _with_moves(ds: Dataset, moves: list[tuple[str, int, str, str, int]]) -> Dataset:
    """`ds` with each (key, meeting index, from room normalized, to label, to seats) applied in order (_moved). The
    sections are copied once, however many moves."""
    if not moves:
        return ds
    sections = dict(ds.sections)
    for key, idx, frm, label, seats in moves:
        sections[key] = _moved(sections[key], idx, frm, label, seats)
    return replace(ds, sections=sections)


def plan_room_moves(ds: Dataset, load: dict[str, int], decided: list[tuple[Decision, int]] | None = None,
                    base: Dataset | None = None, avoid: frozenset[tuple[str, str]] = frozenset()) -> RoomPlan:
    """The room recommendations for one load (section key -> prior enrollment + kept rows): a simulation on a scratch
    copy, in order (module docstring). `ds` is never changed (it has Erin's decisions applied already). `decided`: the
    decisions applied to it with their meeting index (apply_decisions' answer); their meetings count as moved, and a
    recommendation that fits only because one of them took a class out of its target room depends on it too. `base`:
    the dataset before the decisions: its rooms, with their seats, are the catalogue (Codex review, #144: a room
    known only through the class a decision moved out of it is still a room, now an empty one, and a room keeps its
    seats whatever a decision moved out of it). `avoid`: (recommendation id, room) pairs never offered (recommend)."""
    decided = decided or []
    moved = {(d.section, i) for d, i in decided}
    typed = _typed(ds)
    # the catalogue apply_decisions judges every decision on (the files before the decisions: verify review, #144), so a
    # recommendation is never offered on seats its decision would then be refused (every room a decision moved a class
    # into is already in it)
    table = room_table(base if base is not None else ds)
    need = needs(ds, load)
    floor = own_max(ds)
    plan = RoomPlan()
    problem_seen: set[tuple] = set()
    # (room, members) with no room to move any of them to, for now: cleared after every move, since a move out of
    # another room can free the seats one of them needs (review finding: a room looked at first stayed flagged although
    # a later move had made room for its class). 2026-11-19 (review of #135): the members are (section, meeting) pairs,
    # so a meeting with nowhere to go never hides another meeting of the same sections in that room (the mark named
    # the sections only: Monday's rows stuck, Thursday's rows of the same classes were never looked at)
    stuck: set[tuple[str, tuple[tuple[str, int], ...]]] = set()
    current = ds
    # every move taken so far, for the dependencies: (its decision ids, the room it left as typed, that room's seats,
    # the (section, meeting) pairs it moved); Erin's decisions first, then each recommendation of the scratch copy
    done: list[tuple[list[str], str, int, list[tuple[str, int]]]] = [
        ([d.id], *table.get(normalize_room(d.from_room), (d.from_room, 0)), [(d.section, i)]) for d, i in decided]
    meetings = sum(len(s.meetings) for s in ds.sections.values())
    for _ in range((meetings + 1) * (meetings * len(DAYS) * 2 + 1)):
        rooms = _Rooms(current)
        event = next((e for e in _over_moments(rooms, table, load) if (e[0], e[4]) not in stuck), None)
        if event is None:
            break
        room, d, half, t, members = event
        total = sum(load.get(k, 0) for k, _ in members)
        options = []
        for unit in _units(current, members):
            if any(x in moved for x in unit) or sum(load.get(k, 0) for k, _ in unit) <= 0:
                continue  # decided already, or nobody in it (moving it frees no seat)
            if typed and len(unit) > 1 and any(not floor[k] for k, _ in unit):
                start, end = _span(rooms, room, d, half, t, members)
                tag = (room, tuple(k for k, _ in unit), start, end)
                if tag not in problem_seen:
                    problem_seen.add(tag)
                    full = all(current.sections[k].mini == "F" for k, _ in unit)  # a full-semester unit: both halves
                    plan.problems.append(RoomProblem(table[room][0], current.sections[unit[0][0]].meetings[unit[0][1]].days,
                                                     start, end, "F" if full else half, tuple(k for k, _ in unit),
                                                     tuple(k for k, _ in unit if not floor[k])))
                continue
            secs = [(current.sections[k], current.sections[k].meetings[i]) for k, i in unit]
            unit_need = sum(need[k] for k, _ in unit)

            def need_in(label: str, seats: int, unit=unit) -> dict[str, int]:
                """The needs once the unit is in that room (Codex review, #144): with no typed max a limit worked out
                from the room is worked out again from the new one (_moved), exactly as apply_decisions counts it, so a
                move is never recommended that its decision would then read as no longer fitting."""
                if typed:
                    return need
                after = dict(need)
                for k, i in unit:
                    after[k] = max(_moved(current.sections[k], i, room, label, seats).capacity, load.get(k, 0))
                return after

            fit = []
            uid = decision_id(unit[0][0], current.sections[unit[0][0]].meetings[unit[0][1]].days,
                              current.sections[unit[0][0]].meetings[unit[0][1]].start,
                              current.sections[unit[0][0]].meetings[unit[0][1]].end, current.sections[unit[0][0]].mini, room)
            for name, (label, seats) in table.items():
                if name == room or (uid, name) in avoid:
                    continue
                there = need_in(label, seats)
                # with no typed max a raised limit counts in the section's other rooms too (as apply_decisions checks)
                if (seats >= sum(there[k] for k, _ in unit) and _fits_unit(rooms, name, seats, secs, there)
                        and all(_others_fit(current.sections, rooms, table, k, {i}, there)
                                for k, i in unit if there[k] > need[k])):
                    fit.append((seats, _building(label) != _building(table[room][0]), label, name))
            fit.sort()
            if fit:
                clears = total - sum(load.get(k, 0) for k, _ in unit) <= table[room][1]
                # the owner's order: a move that clears the overage, then the unit that needs fewer seats, then the
                # smallest room that fits, the same building, the name
                options.append((not clears, unit_need, unit[0][0], unit[0][1], fit, unit, clears, need_in))
        if not options:
            stuck.add((room, members))
            continue
        _nc, _need, _k, _i, fit, unit, clears, need_in = min(options, key=lambda o: o[:5])
        to_seats, _other, to_label, to_name = fit[0]
        there = need_in(to_label, to_seats)
        unit_need = sum(there[k] for k, _ in unit)  # what the class may hold in the room it goes to
        first = current.sections[unit[0][0]].meetings[unit[0][1]]
        steps = [(k, i, room, to_label, to_seats) for k, i in unit]
        # the earlier recommendations it depends on: one that took a class out of its target room, without which the
        # unit no longer fits there
        secs = [(current.sections[k], current.sections[k].meetings[i]) for k, i in unit]
        depends: list[str] = []
        for ids, left, left_seats, pairs in done:
            if normalize_room(left) != to_name or not left_seats:
                continue
            back = _with_moves(current, [(k, i, to_name, left, left_seats) for k, i in pairs])
            if not _fits_unit(_Rooms(back), to_name, to_seats, secs, there):
                depends.extend(x for x in ids if x not in depends)
        rec = Recommendation(
            tuple((k, i, current.sections[k].mini) for k, i in unit), first.days, first.start, first.end,
            table[room][0], table[room][1], to_label, to_seats, unit_need, total,
            tuple((k, load.get(k, 0)) for k, _ in members), clears, tuple(depends),
            tuple((label, seats) for seats, _o, label, _n in fit[1:ALTERNATIVES_MAX + 1]))
        current = _with_moves(current, steps)
        moved.update(unit)
        done.append((rec.ids, table[room][0], table[room][1], list(unit)))
        plan.recommendations.append(rec)
        # a dataset with no typed max reads the limit as the max, and _moved works a room-derived limit out again from
        # the new room: the class's need follows (review finding), so later fit checks count what it may now hold
        if not typed:
            for k, _ in unit:
                need[k] = max(current.sections[k].capacity, load.get(k, 0))
        stuck.clear()
    plan.flags = room_flags(current, load, table, moved)
    return plan


def room_flags(ds: Dataset, load: dict[str, int], table: dict[str, tuple[str, int]] | None = None,
               moved: set[tuple[str, int]] | None = None) -> list[RoomFlag]:
    """The rooms past their seats in `ds` at `load`, one flag per room, set of classes and time (its days joined:
    "MW"; the same classes over-full at another time are a flag of their own, so the times printed are the ones it is
    over at: review finding), in room and time order. After plan_room_moves these are the ones no free room could take
    a class from. The seats a flag names are the fewest any class that could have moved needs: one with students whose
    meeting there was not moved once already (`moved`; review finding)."""
    table = table if table is not None else room_table(ds)
    moved = moved or set()
    rooms = _Rooms(ds)
    floor = own_max(ds)
    groups: dict[tuple[str, tuple[str, ...], int, int], dict] = {}
    for room, d, half, t, members in _over_moments(rooms, table, load):
        keys = tuple(k for k, _ in members)
        start, end = _span(rooms, room, d, half, t, members)
        g = groups.setdefault((room, keys, start, end), {"days": [], "halves": set(), "movable": set()})
        if d not in g["days"]:
            g["days"].append(d)
        g["halves"].add(half)
        g["movable"].update(k for k, i in members if (k, i) not in moved and load.get(k, 0) > 0)
    out = []
    for (room, keys, start, end), g in groups.items():
        mini = "1" if g["halves"] == {"1"} else "2" if g["halves"] == {"2"} else "F"  # the half(s) it is over in
        need = min((max(floor[k], load.get(k, 0)) for k in g["movable"]), default=0)
        out.append(RoomFlag(table[room][0], "".join(g["days"]), start, end, mini, sum(load.get(k, 0) for k in keys),
                            table[room][1], need, tuple((k, load.get(k, 0)) for k in keys)))
    return out


def _meeting_fits(sections: dict[str, Section], rooms: _Rooms, table: dict[str, tuple[str, int]], key: str, idx: int,
                  need: dict[str, int]) -> bool:
    """Whether meeting `idx` of `key` leaves its room within its seats at every moment of the meeting, every class
    there (itself included) counted at its need. A room with unknown seats: False."""
    s = sections[key]
    m = s.meetings[idx]
    room = _room_of(s, m)
    if room not in table:
        return False
    seats = table[room][1]
    for half in s.minis():
        for d in m.days:
            for t in rooms.points(room, d, half, m.start, m.end):
                if sum(need[k] for k, _ in rooms.moment(room, d, half, t)) > seats:
                    return False
    return True


def _others_fit(sections: dict[str, Section], rooms: _Rooms, table: dict[str, tuple[str, int]], key: str, skip: set[int],
                need: dict[str, int]) -> bool:
    """With no typed max, a move can raise a section's limit (worked out again from its new room: _moved), and the
    raised need counts wherever its other meetings are: whether each of those rooms with known seats still holds every
    class there at its need (review of #144). `skip`: the meetings already checked."""
    s = sections[key]
    return all(_meeting_fits(sections, rooms, table, key, j, need) for j, m in enumerate(s.meetings)
               if j not in skip and _room_of(s, m) in table)


class _Working:
    """apply_decisions' dataset while decisions are tried: the sections, who meets in each room and each class's need,
    changed in place and put back when a decision does not fit, so a try costs the rooms it touches, never a rebuild
    (review of #144: rebuilding per try took 22 s at the 1,000-decision cap)."""

    def __init__(self, ds: Dataset, load: dict[str, int]):
        self.load = load
        self.typed = _typed(ds)
        self.sections = dict(ds.sections)
        self.rooms = _Rooms(ds)
        self.need = needs(ds, load)

    def _place(self, key: str, idx: int, s: Section, add: bool) -> None:
        m = s.meetings[idx]
        room = _room_of(s, m)
        if not room:
            return
        for half in s.minis():
            for d in m.days:
                bucket = self.rooms.at.setdefault(room, {}).setdefault((d, half), [])
                if add:
                    bucket.append((key, idx, m))
                else:
                    bucket.remove((key, idx, m))

    def move(self, key: str, idx: int, from_room: str, to_label: str, to_seats: int) -> tuple:
        """_moved on the working state; the step to undo it. (A section's room follows only when none of its meetings
        is left in the old room, so no other meeting changes room: _moved.)"""
        before = self.sections[key]
        after = _moved(before, idx, from_room, to_label, to_seats)
        self._place(key, idx, before, False)
        self._place(key, idx, after, True)
        self.sections[key] = after
        step = (key, idx, before, after, self.need[key])
        if not self.typed:  # a limit worked out from the room follows the room (needs)
            self.need[key] = max(after.capacity, self.load.get(key, 0))
        return step

    def undo(self, step: tuple) -> None:
        key, idx, before, after, need = step
        self._place(key, idx, after, False)
        self._place(key, idx, before, True)
        self.sections[key] = before
        self.need[key] = need


def apply_decisions(ds: Dataset, decisions: list[Decision], load: dict[str, int]
                    ) -> tuple[Dataset, list[DecisionStatus], list[tuple[Decision, int]]]:
    """Erin's decisions on `ds` at `load` (the office's load): (the dataset with every decision that still applies
    applied, each decision's status in the order given, the decisions applied with their meeting index). `ds` is never
    changed; it is returned as is when nothing applies. A decision applies while its meeting is still in its from-room
    (else STALE, or DONE when the meeting is already in the target room) and its target, a room with known seats, still
    fits (else NO_FIT). They are tried oldest first, a unit as one group, each kept when it fits beside what is kept
    already; after each one kept, the earlier ones that did not fit are tried again, oldest first, before any later one
    (a move it made out of their room may be what they needed: a recommendation accepted in the same click as the one
    it depends on). What is kept is never taken back, so it always fits as a whole, a later decision never pushes out
    an earlier one that fits, and one that no longer fits never pushes out a newer one that does (review and fuzz of
    #144). A unit is every decision linked by the units they name (a member re-decided with other partners joins both
    groups into one). The answer carries the rooms' seats before the decisions (Dataset.room_seats_before)."""
    table = room_table(ds)
    status: dict[str, tuple[str, str]] = {}
    order: list[Decision] = []
    seen: set[str] = set()
    for d in decisions:
        if d.id not in seen:
            seen.add(d.id)
            order.append(d)
    found: dict[str, int] = {}
    for d in order:
        s = ds.sections.get(d.section)
        same = [i for i, m in enumerate(s.meetings) if (m.days, m.start, m.end) == (d.days, d.start, d.end)] if s and s.mini == d.mini else []
        frm, to = normalize_room(d.from_room), normalize_room(d.to_room)
        here = [i for i in same if _room_of(s, s.meetings[i]) == frm]
        if not here:
            status[d.id] = (DONE, f"already in {d.to_room}") if any(_room_of(s, s.meetings[i]) == to for i in same) else (STALE, STATUS_WORDS[STALE])
        elif to not in table or to == frm:
            status[d.id] = (NO_FIT, f"{d.to_room} is not a room with known seats; decide again") if to != frm else (DONE, f"already in {d.to_room}")
        else:
            found[d.id] = here[0]
    # the groups: decisions linked by the units they name (connected components, so each decision is in exactly one)
    parent = {d.id: d.id for d in order}

    def root(x: str) -> str:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for d in order:
        for x in d.unit:
            if x in parent:
                parent[root(x)] = root(d.id)
    groups: dict[str, list[Decision]] = {}
    for d in order:
        groups.setdefault(root(d.id), []).append(d)
    # a unit stands or falls whole: a member gone (no longer matching, or not in the list at all), all gone
    for members in groups.values():
        lost = any(status.get(x.id, ("",))[0] in (STALE, NO_FIT) for x in members)
        missing = any(x not in seen for d in members for x in d.unit)
        if lost or missing:
            for x in members:
                if x.id in found:
                    del found[x.id]
                    status[x.id] = (STALE, STATUS_WORDS[STALE])
    w = _Working(ds, load)

    def fits(item: list[Decision]) -> bool:
        """Try `item` on the working state: kept (True) when every decision of it fits and no other room a raised limit
        counts in goes past its seats; else put back (False)."""
        steps = [w.move(x.section, found[x.id], normalize_room(x.from_room), *table[normalize_room(x.to_room)])
                 for x in item]
        moved: dict[str, set[int]] = {}
        need_before: dict[str, int] = {}
        for (key, idx, _before, _after, need) in steps:
            moved.setdefault(key, set()).add(idx)
            need_before.setdefault(key, need)  # before this group's first move of the section
        raised = [key for key, need in need_before.items() if w.need[key] > need]
        ok = (all(_meeting_fits(w.sections, w.rooms, table, x.section, found[x.id], w.need) for x in item)
              and all(_others_fit(w.sections, w.rooms, table, key, moved[key], w.need) for key in raised))
        if not ok:
            for step in reversed(steps):
                w.undo(step)
        return ok

    kept: set[str] = set()
    waiting: list[list[Decision]] = []  # groups that did not fit yet, oldest first
    for members in groups.values():
        item = [x for x in members if x.id in found]
        if not item:
            continue
        if not fits(item):
            waiting.append(item)
            continue
        kept.update(x.id for x in item)
        # the earlier groups that did not fit may now (this one moved a class out of their room): oldest first, again
        # until none does, before any later group can take the room
        again = True
        while again:
            again = False
            for j, old in enumerate(waiting):
                if fits(old):
                    kept.update(x.id for x in old)
                    del waiting[j]
                    again = True
                    break
    applied: list[tuple[Decision, int]] = []
    for d in order:
        if d.id in kept:
            status[d.id] = (APPLIES, f"moves to {table[normalize_room(d.to_room)][0]}")
            applied.append((d, found[d.id]))
        elif d.id in found:
            status[d.id] = (NO_FIT, STATUS_WORDS[NO_FIT])
    # the rooms keep the seats they had before the decisions (Codex review, #144: Dataset.room_seats_before)
    current = replace(ds, sections=w.sections, room_seats_before=room_seats(ds)) if applied else ds
    return current, [DecisionStatus(d.id, d.section, *status[d.id]) for d in order], applied


# how many times recommend plans again without a move its accept would not apply (each time at least one fewer)
PLAN_CHECKS = 8


def recommend(ds: Dataset, decisions: list[Decision], load: dict[str, int]
              ) -> tuple[Dataset, list[DecisionStatus], RoomPlan]:
    """Erin's decisions applied (apply_decisions), then the recommendations on what is left (plan_room_moves), checked
    the way accepting them will be judged: the saved decisions and every recommended one, in the order the term will
    keep them (the new ones accepted together, after the saved ones, by id; one with a saved one's id replaces it), go
    through apply_decisions, and a recommendation whose decisions would not all apply is planned again without that
    room (at most PLAN_CHECKS times). So Accept recommendations and build never saves a move that then reads "no longer
    fits" (verify review and fuzz, #144: a move that frees a room can let an older saved decision fit again and take the
    room first). engine.room_check and engine.run both use it, so the check and the build agree."""
    moved, statuses, applied = apply_decisions(ds, decisions, load)

    def failing(plan: RoomPlan) -> list[Recommendation]:
        """The recommendations whose decisions would not all apply once every one of them is accepted."""
        new = [d for r in plan.recommendations for d in r.decisions()]
        if not new:
            return []
        ids = {d.id for d in new}
        # the order the term will keep them (room-decisions.ts decisionList: the oldest first, one click's by id in
        # code-unit order, which Python's sort is); a new one with a saved one's id replaces it
        trial = [d for d in decisions if d.id not in ids] + sorted(new, key=lambda d: d.id)
        ok = {s.id for s in apply_decisions(ds, trial, load)[1] if s.status == APPLIES}
        return [r for r in plan.recommendations if not set(r.ids) <= ok]

    avoid: set[tuple[str, str]] = set()
    plan = plan_room_moves(moved, load, applied, base=ds)
    for _ in range(PLAN_CHECKS):
        bad = failing(plan)
        if not bad:
            return moved, statuses, plan
        avoid |= {(r.id, normalize_room(r.to_room)) for r in bad}
        plan = plan_room_moves(moved, load, applied, base=ds, avoid=frozenset(avoid))
    # shortcut: after PLAN_CHECKS re-plans, a recommendation that would still not apply once accepted is left out with
    # the ones that depend on it (never offered; the build leaves its room's kept rows as they are and the run flags
    # it). Raise PLAN_CHECKS if a real term ever gets here.
    gone = {i for r in failing(plan) for i in r.ids}
    keep: list[Recommendation] = []
    for r in plan.recommendations:
        if set(r.ids) & gone or set(r.depends_on) & gone:
            gone.update(r.ids)
        else:
            keep.append(r)
    plan.recommendations = keep
    return moved, statuses, plan


def moved_sections(before: Dataset, after: Dataset) -> list[Section]:
    """The sections whose rooms the decisions changed, in key order (what the op sends back)."""
    return [after.sections[k] for k in sorted(after.sections) if after.sections[k] is not before.sections.get(k)]
