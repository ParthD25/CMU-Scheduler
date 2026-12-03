"""Issue #114: one seat rule for sections that share a room, used by every gate (the engine's seat check and capacity
relief, Review's move preview and apply, the final check) and re-exported by metrics for the reports. Imports only
models and rooms, so the engine can use it (metrics imports the engine, so the engine cannot import metrics).

The rule: a section has a seat only when BOTH hold: its own load is under its own max (when it has one), AND its room
has a seat at every moment the section meets. Round 2 (2026-10-31, #114, audit section 7): the room is a physical room,
counted apart from section enrollment. A room's occupancy at a moment is the load (enrolled elsewhere + placed, approved
overrides included) of every section in that room (the normalized name, rooms.normalize_room) meeting then: a day in
common, overlapping times, a mini in common (a full-semester section meets in both minis). Overlap is pairwise, not an
identical time signature, and each section is held to the busiest moment it meets in. The pooled limit is the ROOM'S
SEATS when any section in the room knows them (the smaller when they disagree). When nobody knows them it falls back to
round 9's shared max, the sum of the maxes of the sections meeting then (no pool when one of them has no max; "check
the data" when that sum is under SHARED_MAX_MIN), and the notes say "room seats unknown". Placeholder rooms (TBA,
remote, online) never pool. "Over" is either side over; "seats left" is the smaller remainder. These are conservative
defaults for the office to confirm (docs/CLIENT_GUIDE.md, "Shared rooms").
Round 2 review (2026-10-31): the room is per MEETING (Meeting.room, a row naming another room than the section's
first row; else Section.room), so a section whose rows name two rooms pools each meeting only in its own room.
TypeScript twin: src/lib/over-max.ts sectionGroupLoads / seatSide / hasSeat / seatsLeftOf.

The over-max FIGURE ("Sections over the max", Summary.over_capacity_sections; Builder's decision 4, 2026-11-05): one
count per physical over-capacity event, never once per co-enrolled section. Its events (Occupancy.over_max_events):
  * a SECTION event for every section whose own load is past its own Maximum Enrollment (one per section);
  * a ROOM event for every room+moment (a room and the sections in it at once) whose real occupancy, every section's
    whole load, is past the room's seats, counted ONCE however many sections meet there: the save gate's test
    (validator.ts roomPushes). 2026-11-09 (owner's rule): the max is the planning target and the room the limit, so a
    room past its seats is the room's event even when a class in it is past its own max too (that class is also its
    own section event). Until then each section was held to its own max first, and such a room showed no room event
    while every save into it was refused. A room whose seats nobody knows is held to the sum of its sections' maxes,
    which is not a room limit, so its overages are section events only; a suspect shared max ("check the data")
    never counts.
PR #131 review (Codex): the max the figure reads is the TYPED Maximum Enrollment (Section.max_enrollment) when the
dataset records one (Dataset.records_max, or any section carrying one), not `capacity`, which is the LIMIT
(rooms.section_limit: the smaller of the max and the room's seats). Read at the limit, a section in a room smaller than
its max was "over its max" at the room's size, so a room past its seats counted twice (41 + 1 in 40 seats with maxes of
60: a section event and a room event) and the reports asked to raise a max nobody had reached. Now that is the room's
event alone; a section with no typed max in such a dataset has no max to be over (its known-seat room is the event). A
dataset from before the typed max was recorded reads the limit as before (Occupancy.own_max). The GATES keep `capacity`.
The per-section over_capacity / over_by (the side that binds, what a gate refuses) stay for the tables and exports.
TypeScript twin: src/lib/over-max.ts overMaxEvents / overMaxCount / overMaxFigure.
"""
from __future__ import annotations

import re
from dataclasses import dataclass

from .models import Dataset
from .rooms import normalize_room

_PLACEHOLDER_ROOM = re.compile(r"\b(TBA|TBD|REMOTE|ONLINE)\b", re.I)


def is_placeholder_room(room: str) -> bool:
    """"TBA", "CMU REMOTE", "ONLINE": not a physical room, so sections listed there never share a max."""
    return not room.strip() or bool(_PLACEHOLDER_ROOM.search(room))


def _room_of(s, m) -> str:
    """The normalized physical room one meeting is in (its own room, else the section's); "" for none or a placeholder.
    Round 2 review (2026-10-31, #114): per meeting, so a section whose rows name two rooms pools each meeting in its
    own room (it was the first row's room for every meeting: false pools, and real ones missed)."""
    room = m.room or s.room
    return normalize_room(room) if room and not is_placeholder_room(room) else ""


def room_moments(ds: Dataset) -> dict[str, list[tuple[str, tuple[str, ...]]]]:
    """section key -> every distinct (normalized room, set of sections in that room at one moment while it meets
    there) (itself included; sets of two or more only), keys in dataset order. A moment is a room, a day, a mini half
    and a minute; occupancy can only rise at a start time, so the sets are read at the section's own start and at
    each other start inside its meetings. Only the room column says two sections share a room; nothing is guessed
    from titles."""
    rooms: dict[str, dict[str, list]] = {}  # room -> section key -> (section, its meetings in that room)
    for s in ds.sections.values():
        for m in s.meetings:
            if name := _room_of(s, m):
                rooms.setdefault(name, {}).setdefault(s.key, (s, []))[1].append(m)
    out: dict[str, list[tuple[str, tuple[str, ...]]]] = {}
    for name, here_all in rooms.items():
        if len(here_all) < 2:
            continue
        for s, mine in here_all.values():
            seen = out.setdefault(s.key, [])
            for half in sorted(s.minis()):
                here = [(o, oms) for o, oms in here_all.values() if half in o.minis()]
                for m in mine:
                    for d in m.days:
                        points = {m.start} | {om.start for _, oms in here for om in oms
                                              if d in om.days and m.start < om.start < m.end}
                        for t in sorted(points):
                            at = tuple(o.key for o, oms in here
                                       if any(d in om.days and om.start <= t < om.end for om in oms))
                            if len(at) > 1 and (name, at) not in seen:
                                seen.append((name, at))
    return {k: ms for k, ms in out.items() if ms}


def shared_room_groups(ds: Dataset) -> dict[str, list[str]]:
    """section key -> the other sections in its room at some moment it meets (cross-listed offerings, or two classes
    booked into one room at overlapping times), in dataset order."""
    out = {}
    for k, moments in room_moments(ds).items():
        members = {o for _, m in moments for o in m}
        out[k] = [o for o in ds.sections if o in members and o != k]
    return out


SHARED_MAX_MIN = 5  # round 9 (QA D1): a shared max under this looks like bad cross-list data, not a real class


def room_seats(ds: Dataset) -> dict[str, int]:
    """normalized room -> its seats when a section (or a meeting naming its own room) there knows them; the smaller when
    two disagree (round 2)."""
    out: dict[str, int] = {}
    for s in ds.sections.values():
        for name, seats in [(s.room, s.room_capacity)] + [(m.room, m.room_capacity) for m in s.meetings if m.room]:
            name = normalize_room(name) if name else ""
            if name and seats > 0:
                out[name] = min(out.get(name, seats), seats)
    # Codex review (#144): on a dataset with Erin's decisions applied, a room keeps the seats it had before them
    # (Dataset.room_seats_before), so the placement, the flags and the reports never read more seats than the files
    for name, seats in ds.room_seats_before.items():
        if name in out:
            out[name] = min(out[name], seats)
    return out


def shared_max(ds: Dataset, members, seats: int = 0) -> int:
    """The limit a room's occupancy at one moment is counted against: the room's seats when known (round 2), else
    round 9's shared max, the sum of the maxes of the sections meeting then; 0 when one of those has no max on file
    (no shared max: never over). Before round 9 the group's load was held against one section's max ("33 / 2")."""
    if seats:
        return seats
    caps = [ds.sections[k].capacity for k in members]
    return sum(caps) if all(caps) else 0


def shared_max_suspect(limit: int, others: list[str], seats: int = 0) -> bool:
    """A shared room with unknown seats whose maxes add up to under SHARED_MAX_MIN: "check the data", not "Over by N"
    (round 9, QA D1). A room whose seats are known is never suspect: they are the limit (round 2)."""
    return bool(others) and not seats and 0 < limit < SHARED_MAX_MIN


class Occupancy:
    """The seat rule over one dataset, built once per build or request; `load` is section key -> enrolled + placed
    (the engine's _State.load, or the counts a request works out). Keys with no partner never touch the pool."""

    def __init__(self, ds: Dataset):
        self.capacity = {k: s.capacity for k, s in ds.sections.items()}
        # the max the FIGURE reads (own_over_by, SectionEvent.capacity; PR #131 review,
        # Codex): the typed Maximum Enrollment when the dataset records one (records_max, or any section carrying
        # max_enrollment: rooms.ts recordsMaxOf's rule; 0 = none typed, never over), else the limit, the only max a
        # dataset from before round 9 carries. Twin: over-max.ts typedMaxOnFile / ownMaxOf.
        typed = ds.records_max or any(s.max_enrollment > 0 for s in ds.sections.values())
        self.own_max = {k: (s.max_enrollment if typed else s.capacity) for k, s in ds.sections.items()}
        # the own-side limit a seat check reads (binding / has_seat / seats_left / over_by): the section's limit, or the
        # room's seats once raise_to_room lifted it (the Builder's room-seat rule, 2026-11-06). The reports keep reading
        # `capacity`: a seat past the max is still over the max, flagged.
        self.ceiling = dict(self.capacity)
        # for a raised section: (the room that bound the ceiling as typed, its physical seats); room_note reads it
        self.ceiling_room: dict[str, tuple[str, int]] = {}
        moments = room_moments(ds)
        self.others = shared_room_groups(ds)
        # normalized room -> seats, built once: room_ceiling_for reads it per section (PR #131 review, Codex: rebuilding
        # it per section made raise_to_room quadratic, seconds on a 2,000-section term)
        self.room_seats = seats = room_seats(ds)
        # round 2 review (2026-10-31, #114): the room as this section types it, per normalized room it meets in
        typed: dict[str, dict[str, str]] = {}
        for k, s in ds.sections.items():
            for m in s.meetings:
                if name := _room_of(s, m):
                    typed.setdefault(k, {}).setdefault(name, (m.room or s.room).strip())
        # every moment as (members, limit, room as typed, the room's seats, the normalized room: the figure's room-event
        # identity with the members, 2026-11-05); `pools` keeps the ones that gate: a limit known and not suspect
        self.all_pools = {k: [(m, shared_max(ds, m, seats.get(r, 0)), typed[k][r], seats.get(r, 0), r) for r, m in ms]
                          for k, ms in moments.items()}
        # Round 2 review (2026-10-31, Codex P2): a section meeting in a room whose seats are known is held to those seats
        # even when no other section is there at that moment, so a later meeting in a smaller room cannot skip its limit.
        for k, rooms in typed.items():
            solo = [((k,), here, label, here, name) for name, label in rooms.items() if (here := seats.get(name, 0))]
            if solo:
                self.all_pools[k] = self.all_pools.get(k, []) + solo
        self.pools = {k: [p for p in ps if p[1] and not shared_max_suspect(p[1], list(p[0][1:]), p[3])]
                      for k, ps in self.all_pools.items()}
        self.pools = {k: ps for k, ps in self.pools.items() if ps}
        # the smallest pooled limit that gates, for keys with a partner or a known-seat room: 0 when no pool gates
        self.limit = {k: min((p[1] for p in self.pools.get(k, ())), default=0) for k in self.all_pools}

    def pool(self, load: dict[str, int], key: str, gating: bool = True) -> tuple[int, int, list[str], str, int] | None:
        """(occupancy, limit, the others in the room then, the room as typed, its seats (0 = unknown)) at the key's
        tightest moment; None when it has none. With `gating` False the moments whose limit does not gate count too
        (the report's "check the data")."""
        best = None
        for m, lim, room, seats, _name in (self.pools if gating else self.all_pools).get(key, ()):
            n = sum(load[o] for o in m)
            if best is None or lim - n < best[1] - best[0]:
                best = (n, lim, [o for o in m if o != key], room, seats)
        return best

    def group_load(self, load: dict[str, int], key: str) -> int:
        """The room's occupancy at the busiest moment the key meets; its own load when it shares nothing."""
        return max((sum(load[o] for o in p[0]) for p in self.all_pools.get(key, ())), default=load[key])

    def binding(self, load: dict[str, int], key: str) -> tuple[int, int, list[str]]:
        """(load, limit, shared_with) of the side that binds: the own max, or the room when it is the tighter side
        (a tie reads as the own max, today's wording). Limit 0: no max on either side."""
        cap = self.ceiling[key]
        p = self.pool(load, key) if key in self.pools else None  # fast path: no pool that gates
        if p and (not cap or p[1] - p[0] < cap - load[key]):
            return p[0], p[1], p[2]
        return load[key], cap, []

    def has_seat(self, load: dict[str, int], key: str) -> bool:
        used, lim, _ = self.binding(load, key)
        return not lim or used < lim

    def over_by(self, load: dict[str, int], key: str) -> int:
        """Seats past the binding side (0 within it, or with no max)."""
        used, lim, _ = self.binding(load, key)
        return max(0, used - lim) if lim else 0

    def seats_left(self, load: dict[str, int], key: str) -> int | None:
        used, lim, _ = self.binding(load, key)
        return lim - used if lim else None

    def seats_under_max(self, load: dict[str, int], key: str) -> int | None:
        """seats_left, but never past the section's own max: what an even-fill or a fill-by-seats split may count. A
        section raised to its room (raise_to_room) reads 0 here once its max is reached; the room's seats are only the
        placement's last resort (the Builder's room-seat rule, 2026-11-06). None when no limit binds."""
        left = self.seats_left(load, key)
        cap = self.capacity[key]
        if left is None:
            return None if not cap else cap - load[key]
        return min(left, cap - load[key]) if cap else left

    def room_note(self, load: dict[str, int], key: str) -> str:
        """" in HBH 1002 (10 seats)", or "(room seats unknown)", after a pooled side's numbers (the room of the moment
        that binds, round 2 review); "" for the own max. Round 2 review (Codex P2): a section alone in a room whose
        seats are known binds on the room the same way."""
        p = self.pool(load, key)
        if not p:
            return ""
        used, limit, _others, room, seats = p
        cap = self.ceiling[key]
        if cap != self.capacity[key]:  # raised past the max (raise_to_room): the room (less its other classes) is the limit
            label, phys = self.ceiling_room.get(key, (room, seats))
            if cap < phys:  # PR #131 review (Bugbot): the fraction reads the ceiling, so say what it is, not the room's seats
                return f" in {label} ({cap} of its {phys} seats this class may use beside its other classes; the max is {self.capacity[key]})"
            return f" in {label} ({phys} seats; the max is {self.capacity[key]})"
        if cap and not (limit - used < cap - load[key]):  # the own max is the binding side (a tie included)
            return ""
        return f" in {room} ({f'{seats} seats' if seats else 'room seats unknown'})"

    def room_ceiling_for(self, ds: Dataset, key: str, office_load: dict[str, int]) -> tuple[int | None, str]:
        """The Builder's room-seat rule (2026-11-06, broadened the same day) for one section: (the ceiling it may fill
        to once its max is full, why), with why one of "raised" (the ceiling is past the max: the smallest room it
        meets in, less the seats kept for the room's other classes), "no_max" (no max on file), "no_room" (no meeting,
        or a meeting in a placeholder or unknown room: the physical cap is not known, so the max holds), "no_bigger"
        (the smallest room it meets in holds no more than the max) or "partners" (the room's other classes may still
        need its seats up to their own maxes: PR #131 review, Bugbot; a raised section placed first could otherwise take
        seats a partner under its max had a right to, since the placement pass reserves nothing when every want fits).
        The office's own load no longer gates the raise (the Builder's follow-up: 90-777 A1 at 39 office rows + 1 of 40
        was left with 18 students unplaced while HBH 1202 had 50 seats): the max is full when it is full, whoever
        filled it, and the engine's choosers take a seat under the max first everywhere (engine._under_max), so the
        ceiling is reached only by students with no under-max seat. The ceiling is the smallest, over the rooms it
        meets in, of the room's seats less what every other section in that room at that moment may hold: its own
        max, or its office load (`office_load`: locked rows plus prior enrollment) when already past the max; the pools
        keep gating the live occupancy on top. The room that bound is kept in `ceiling_room` (room_note, the notes)."""
        cap = self.capacity[key]
        if not cap:
            return None, "no_max"
        s = ds.sections[key]
        if not s.meetings:
            return None, "no_room"
        typed = {_room_of(s, m): (m.room or s.room).strip() for m in s.meetings}
        seats = self.room_seats
        if "" in typed or not all(seats.get(r, 0) for r in typed):
            return None, "no_room"
        kept_in: dict[str, int] = {r: 0 for r in typed}
        for members, _limit, _label, room_here, name in self.all_pools.get(key, ()):
            if len(members) < 2 or not room_here or name not in kept_in:
                continue
            kept = sum(max(self.capacity[o], office_load.get(o, 0)) for o in members if o != key)
            kept_in[name] = max(kept_in[name], kept)
        room = min(typed, key=lambda r: (seats[r] - kept_in[r], seats[r]))
        self.ceiling_room[key] = (typed[room], seats[room])
        if min(seats[r] for r in typed) <= cap:
            return None, "no_bigger"
        ceiling = seats[room] - kept_in[room]
        if ceiling <= cap:
            return None, "partners"
        return ceiling, "raised"

    def raise_to_room(self, ds: Dataset, office_load: dict[str, int]) -> dict[str, tuple[int, int]]:
        """The Builder's room-seat rule (2026-11-06, PR #131; the live Set B QA): once a section's max is full, the
        scheduler may still seat students there up to the physical room's seats, never past the room, never past a
        room shared at that moment (the pools still gate), and never into the seats the room's other classes may still
        need up to their own maxes (room_ceiling_for). The max stays the planning target (effective_seats, the fill
        cost, the targets and seats_under_max read `capacity`, and every chooser takes a seat under the max first), so
        such a section takes a student only when no section under its max fits. Conservative: every room the section
        meets in must have known seats (the smallest counts; a meeting in a placeholder room, or a TBA section, is never
        raised), and the ceiling must hold more than the max. Returns key -> (the ceiling, the office's load: locked rows
        plus prior enrollment, for the build's notes) for every section with a ceiling past its max, and sets `ceiling`
        for them."""
        raised: dict[str, tuple[int, int]] = {}
        for key in ds.sections:
            ceiling, why = self.room_ceiling_for(ds, key, office_load)
            if why == "raised" and ceiling is not None:
                self.ceiling[key] = ceiling
                raised[key] = (ceiling, office_load.get(key, 0))
        return raised

    def lift_untimed(self, ds: Dataset) -> list[str]:
        """PR 3 (Parth, 2026-11-10): a section with no meeting time (a DNM row, or TBA, e.g. 95-796 Z1) has no room, so
        in a build nothing caps it: its ceiling is lifted (0, no limit). Its max stays the planning target
        (seats_under_max and within_max still read it), so, like a raised room's seats past the max, a seat past it is
        a last resort the choosers take only when no seat under a max fits, and the build never lists a student as
        "no seat" with the untimed section named full. The build's own Occupancy only (engine.run): a person's move in
        Review still asks to confirm a seat past the max. Returns the keys lifted."""
        lifted = [k for k, s in ds.sections.items() if not s.meetings and self.capacity[k]]
        for key in lifted:
            self.ceiling[key] = 0
        return lifted

    # ---------- the over-max figure (Builder's decision 4, 2026-11-05): one count per physical event ----------

    def own_over_by(self, load: dict[str, int], key: str) -> int:
        """Seats past the section's OWN Maximum Enrollment (`own_max`, the typed max when recorded: PR #131 review,
        Codex; 0 within it, or with no max on file), whatever its room holds: the figure's section event. Twin:
        over-max.ts ownOverBy / OverMaxSection.ownOverBy."""
        cap = self.own_max[key]
        return max(0, load[key] - cap) if cap else 0

    def room_events(self, load: dict[str, int]) -> list[RoomEvent]:
        """Every room+moment holding more students than its seats, ONCE (however many sections meet there), in the
        dataset order of the first section in it. The test is the room's real occupancy, every section's whole load,
        against its seats: the save gate's test (validator.ts roomPushes). 2026-11-09 (owner's rule; review finding):
        the max is the planning target and the room the limit, so a room past its seats is the room's event even when a
        section in it is past its own max too (that section is also its own section event). Before, each section was
        held to its own max first (the clamped load), so a section of 70 against a max of 40 alone in a 60-seat room was
        only a section event and the Dashboard said no room was over while every save into it was refused. A room whose
        seats nobody knows (the pooled limit is the sum of the maxes) and a suspect limit never make one. Twin:
        over-max.ts sectionGroupLoads' room events."""
        out: list[RoomEvent] = []
        seen: set[tuple[str, tuple[str, ...]]] = set()
        for key in self.capacity:  # dataset order
            pools = self.pools.get(key, ())
            # PR #131 review (Bugbot): the one-section pool a room with known seats adds for the gate is skipped when the
            # section shares that room at some moment: the shared moment's event is the room's, and a section whose
            # second meeting is in a smaller shared room (its own limit is its main room's) would otherwise count twice
            shared_rooms = {n for m, _l, _r, _s, n in pools if len(m) > 1}
            for members, limit, room, seats, name in pools:
                if not seats or (name, members) in seen or (len(members) == 1 and name in shared_rooms):
                    continue
                seen.add((name, members))
                n = sum(load[m] for m in members)
                if n > seats:
                    out.append(RoomEvent(room, members, n, seats, n - seats))
        return out

    def over_max_events(self, load: dict[str, int]) -> tuple[list[SectionEvent], list[RoomEvent]]:
        """The figure's events: the sections past their own Maximum Enrollment (one each, dataset order) and the rooms
        past their seats (room_events). Their total is the figure, Summary.over_capacity_sections (over_max_count).
        Twin: over-max.ts overMaxEvents."""
        sections = [SectionEvent(k, load[k], self.own_max[k], over) for k in self.capacity  # the typed max's numbers
                    if (over := self.own_over_by(load, k)) > 0]
        return sections, self.room_events(load)

    def over_max_count(self, load: dict[str, int]) -> int:
        """"Sections over the max": section events + room events (Builder's decision 4). Twin: over-max.ts overMaxCount."""
        sections, rooms = self.over_max_events(load)
        return len(sections) + len(rooms)

    def room_events_of(self, load: dict[str, int]) -> dict[str, list[RoomEvent]]:
        """section key -> the counted room events it is in (usually none or one), for the report's rows."""
        out: dict[str, list[RoomEvent]] = {}
        for e in self.room_events(load):
            for m in e.members:
                out.setdefault(m, []).append(e)
        return out


@dataclass(frozen=True)
class SectionEvent:
    """One section past its own Maximum Enrollment: its load, its max and the seats past it (over-max.ts SectionOverEvent)."""
    key: str
    load: int
    capacity: int
    over_by: int


@dataclass(frozen=True)
class RoomEvent:
    """One room past its seats at one moment (over-max.ts RoomOverEvent): the room as the first section in it types it,
    the sections in it then (dataset order), the room's occupancy (every section's whole load), its seats, and the
    seats past them. Counted once, however many sections meet there."""
    room: str
    members: tuple[str, ...]
    load: int
    seats: int
    over_by: int

    @property
    def label(self) -> str:
        """"HBH 1002 · 94-704 A + 94-804 A": the one spelling of a room event (the problem table's id, the preflight,
        the report's room_event column). Twin: over-max.ts roomEventLabel."""
        return f"{self.room} · {' + '.join(self.members)}"


def over_max_check(ds: Dataset, load: dict[str, int]) -> dict:
    """The figure as the TypeScript twin test compares it (rooms.test.mjs): the count, the section events, the room
    events, and each section's own overage and room events."""
    occ = Occupancy(ds)
    sections, rooms = occ.over_max_events(load)
    of = occ.room_events_of(load)
    return {
        "count": len(sections) + len(rooms),
        "sections": [{"key": e.key, "load": e.load, "capacity": e.capacity, "over_by": e.over_by} for e in sections],
        "rooms": [{"key": e.label, "room": e.room, "members": list(e.members), "load": e.load, "seats": e.seats, "over_by": e.over_by}
                  for e in rooms],
        "by_section": {k: {"own_over_by": occ.own_over_by(load, k), "room_events": [e.label for e in of.get(k, [])]}
                       for k in ds.sections},
    }


def seat_check(ds: Dataset, load: dict[str, int]) -> dict[str, dict]:
    """Every section's seat decision as the TypeScript twin test compares it (rooms.test.mjs)."""
    occ = Occupancy(ds)
    out = {}
    for key in ds.sections:
        used, lim, shared = occ.binding(load, key)
        out[key] = {"load": used, "limit": lim, "seats_left": occ.seats_left(load, key),
                    "has_seat": occ.has_seat(load, key), "shared_with": shared}
    return out
