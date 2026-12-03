"""Quality checks and reports for a schedule (used by the UI, exports and tests)."""
from __future__ import annotations

from dataclasses import dataclass

import pandas as pd

from . import validator
from .balance import SPREAD_MEASURE, course_gap, uneven_reasons
from .engine import Settings, _personal_cost, proportional_targets
from .models import Dataset, Schedule, Section, build_may_fill
# Issue #114: the room helpers moved to occupancy.py (the engine's seat rule needs them, and the engine cannot import
# this module); the names stay importable from here for the tests and the browser's twin tests.
from .occupancy import _PLACEHOLDER_ROOM, SHARED_MAX_MIN, Occupancy, RoomEvent, SectionEvent, is_placeholder_room, shared_max, shared_max_suspect, shared_room_groups  # noqa: F401


def section_loads(ds: Dataset, sch: Schedule, counts: dict[str, int] | None = None) -> dict[str, int]:
    """section key -> enrolled elsewhere + placed by this schedule: the load every capacity figure reads. ``counts``
    is sch.section_counts() when the caller has it already."""
    return validator.section_loads(ds, sch, counts)


def over_max_events(ds: Dataset, sch: Schedule) -> tuple[list[SectionEvent], list[RoomEvent]]:
    """The "Sections over the max" figure's events (Builder's decision 4, 2026-11-05; the rule in occupancy.py's
    docstring): the sections past their own Maximum Enrollment, one each, and the rooms past their seats with every
    section in them held to its own max, one per room+moment. Their total is Summary.over_capacity_sections, the
    preflight's count, and (TypeScript twin over-max.ts overMaxEvents) the Dashboard's, Results', the stored summary's
    and Ask's."""
    return Occupancy(ds).over_max_events(section_loads(ds, sch))


def over_max_count(ds: Dataset, sch: Schedule) -> int:
    """The figure's number for a dataset and schedule: Occupancy.over_max_count on the schedule's loads."""
    return Occupancy(ds).over_max_count(section_loads(ds, sch))


def hard_conflicts(ds: Dataset, sch: Schedule) -> list[tuple[str, str, str]]:
    """(andrew_id, section_a, section_b) for every clashing pair: an overlap Monday to Thursday (or a weekend day).
    A Friday overlap is permitted (models.PERMITTED_OVERLAP_DAYS) and listed by friday_overlaps instead."""
    return validator.clash_pairs(ds, sch)


def friday_overlaps(ds: Dataset, sch: Schedule) -> list[tuple[str, str, str]]:
    """(andrew_id, section_a, section_b) for every pair that overlaps on a Friday: permitted, reported on its own."""
    return validator.friday_pairs(ds, sch)


def unresolved_times(ds: Dataset, sch: Schedule) -> list[tuple[str, str]]:
    """(andrew_id, section) for every placement in a section whose meeting time is TBA on the sheets."""
    return sorted((aid, key) for (aid, _), key in sch.assignments.items() if ds.sections[key].time_tba)


def capacity_reason(ds: Dataset, sch: Schedule, sec: Section, counts: dict[str, int] | None = None,
                    occ: Occupancy | None = None) -> str:
    """Plain-language why `sec` is over its max. "" when it is not over (or has no known max).

    Looks at the students placed in it: could any of them move to another section of the course that has a free seat
    and no time clash with their other courses? If yes the section is over only because someone placed it by hand
    (or locked it); if not, says what stops them. 2026-11-05: a
    "free seat" is the seat rule's (``occ``, the own max AND the room's pooled seats), not the own max alone."""
    counts = counts if counts is not None else sch.section_counts()
    load = sec.enrolled + counts.get(sec.key, 0)
    if not sec.capacity or load <= sec.capacity:
        return ""
    siblings = [x for x in ds.sections_for(sec.course) if x.key != sec.key]
    others = [x for x in siblings if not x.z_section]  # 2026-11-20: a Z section is no place to move a student to
    over = load - sec.capacity
    head = f"Over its max by {over} ({load} / {sec.capacity})."
    if not others:
        if siblings:
            return f"{head} The other sections of {sec.course} are Z sections, where the scheduler does not place students."
        return f"{head} It is the only section of {sec.course} this term."
    occ = occ or Occupancy(ds)
    loads = section_loads(ds, sch, counts)
    free = [x for x in others if validator.has_seat(occ, loads, x.key)]
    if not free:
        return f"{head} Every other section of {sec.course} is also at its max."
    movable, locked = 0, 0
    for (aid, course), key in sch.assignments.items():
        if course != sec.course or key != sec.key:
            continue
        mine = [ds.sections[k] for c, k in sch.student_sections(aid).items() if c != sec.course]
        if any(not any(validator.clash(x, m) for m in mine) for x in free):
            if validator.locked(sch, aid, course):
                locked += 1
            else:
                movable += 1
    if movable:
        return (f"{head} {movable} student(s) here could move to another section with a free seat "
                f"({', '.join(x.key for x in free[:3])}); rerun the build or move them.")
    if locked:
        return f"{head} The students who could move are locked in place."
    return (f"{head} The sections of {sec.course} with free seats ({', '.join(x.key for x in free[:3])}) clash with "
            "these students' other courses, so nobody could move without a time conflict.")


NEAR_CAPACITY = 0.9  # "near max" from 90% full


def over_room_why(e: RoomEvent, key: str, load: int, own_max: int, own_over: int) -> str:
    """The Why of a section in a room past its seats (PR 4a.1, GAP 2): "OVER ROOM: 50 / 45 in HBH 1202 (+5); also
    over the max 50 / 40 (+10)"; a room shared at that moment names the others ("..., with 94-804 A at the same
    time"). Twin: capacity.ts reads this text from the report (capacityNote)."""
    others = [m for m in e.members if m != key]
    text = f"OVER ROOM: {e.load} / {e.seats} in {e.room} (+{e.over_by})"
    if others:
        text += f", with {', '.join(others)} at the same time"
    if own_over:
        text += f"; also over the max {load} / {own_max} (+{own_over})"
    return text + "."


def capacity_status(load: int, capacity: int, over_room: bool = False) -> str:
    """over_room / over / full (exactly at max) / near (>= 90%) / ok / unknown (no max on file). PR 4a.1 (2026-11-10,
    Parth's rule: a room's seats are never overridden): "over_room" when the section is in one of the figure's room
    events (`over_room`, Occupancy.room_events: the room's real occupancy past its known seats, the Dashboard's rule),
    whatever side binds; never from the binding side, which mixes in the sum of the pooled sections' maxes."""
    if over_room:
        return "over_room"
    if not capacity:
        return "unknown"
    if load > capacity:
        return "over"
    if load == capacity:
        return "full"
    return "near" if load >= NEAR_CAPACITY * capacity else "ok"


def section_programs(ds: Dataset, sch: Schedule) -> dict[str, str]:
    """section key -> "BIDA, MISM": the programs of the students this run placed there (for the Program filter)."""
    found: dict[str, set[str]] = {}
    for (aid, _), key in sch.assignments.items():
        st = ds.students.get(aid)
        if st:
            found.setdefault(key, set()).add(st.program)
    return {k: ", ".join(sorted(v)) for k, v in found.items()}


def target_occupancy(ds: Dataset, sch: Schedule) -> Occupancy:
    """An Occupancy with the build's room raises put back (the office's load: locked rows plus prior enrollment, as
    webapi.room_raised_note reads it), for the balance targets only: a course past its maxes is shared up to what each
    room lets its section reach (the owner's balancing order, 2026-11-09; engine.proportional_targets). The seat
    readings (over_by, the binding side) keep the plain Occupancy: a seat past the max is still over the max."""
    occ = Occupancy(ds)
    if sch.room_ceilings:
        # the engine's own raises (engine.run: the kept rows, unlocked rows of programs outside the rebuild included,
        # plus prior enrollment), so the targets read the reach the build used (PR #135 review, Bugbot). A schedule
        # with none recorded (a reimport, a stored run read back) recomputes it from its locked rows below.
        for key, (ceiling, _office) in sch.room_ceilings.items():
            if key in occ.ceiling:
                occ.ceiling[key] = ceiling
        return occ
    office = {k: s.enrolled for k, s in ds.sections.items()}
    for pair, key in sch.assignments.items():
        if pair in sch.locked and key in office:
            office[key] += 1
    occ.raise_to_room(ds, office)
    return occ


# 2026-11-20 (the TBA question): the Why of a section with no set time when the run did not place students in such
# classes. Its target is its own load, and the course's spread leaves it out.
TBA_NOT_FILLED_NOTE = "No set time: this build did not place students here."
# 2026-11-20 (the build plan's section 7): the Why of a Z section. Its target is its own load, and the course's spread
# leaves it out. Rows of this schedule kept there are counted after it ("Kept as placed: 2 students.").
Z_SECTION_NOTE = "Z section: the scheduler does not place students here."


def section_report(ds: Dataset, sch: Schedule, occ: Occupancy | None = None,
                   loads: dict[str, int] | None = None, place_tba: bool = True) -> pd.DataFrame:
    """One row per section. `target` is the section's share of the course's students (balance.targets: by typed max,
    within what each room lets it reach), `fill_ratio` load / max, and `course_spread` the course's gap from target
    (PR 3, 2026-11-10: the largest deviation, load - target, less the smallest, balance.course_gap; one decimal): the
    same rule the engine balances toward. A course above the band carries its reason (balance.uneven_reasons) in every
    row's `capacity_note`, with its code in `balance_reason`; a section a balancing move put a student in against an
    "avoid if" note or into a Friday overlap says so there too (Schedule.balance_flags, a fresh run only). ``occ`` /
    ``loads`` are the dataset's Occupancy and section_loads when the caller (summarize) has built them already; both are
    built here otherwise. ``place_tba`` (2026-11-20): the run's answer to the TBA question; with False a section with no
    set time is outside the split (models.build_may_fill): its target is its own load and the course's spread is read
    over the other sections. A Z section is always outside the split, the same way (Z_SECTION_NOTE)."""
    counts = sch.section_counts()
    programs = section_programs(ds, sch)
    occ = occ or Occupancy(ds)
    all_loads = loads if loads is not None else section_loads(ds, sch, counts)
    # the figure's room events each row is in (Builder's decision 4, 2026-11-05), so the table can mark a room once
    room_events = occ.room_events_of(all_loads)
    raised = target_occupancy(ds, sch)  # the targets read the rooms' reach past the max (2026-11-09)
    reasons = uneven_reasons(ds, sch, occ, all_loads, raised, sch.kept_outside, place_tba=place_tba)
    flagged: dict[str, list[str]] = {}
    for f in sch.balance_flags:
        flagged.setdefault(f.to_key, []).append(f"{f.andrew_id} ({f.why()})")
    rows = []
    for course, secs in ds.courses().items():
        loads = {s.key: all_loads[s.key] for s in secs}
        # second pass (2026-11-05, finding a): the targets split the course's students by the seats each section can
        # really fill (engine.effective_seats: its max, or what its room's pool leaves it), the rule the engine
        # balances toward, so a section another course's pool has filled is not reported as far below a share it
        # could never hold
        fill = [s for s in secs if build_may_fill(s, place_tba)]
        targets = proportional_targets(fill, all_loads, raised) if fill else {}
        spread = round(course_gap(loads, targets, targets), 1)
        for s in secs:
            targets.setdefault(s.key, float(loads[s.key]))  # a section the build did not fill: its own load
        why = reasons.get(course)
        for s in secs:
            load = loads[s.key]
            # round 9 (QA D1): a shared room's pooled load is held against its pooled limit, never against this one
            # section's max ("33 / 2"); issue #114: over is the side that binds, the own max or the room (Occupancy.
            # binding, the gates' rule), so the figure counts what a gate refuses. Round 2 (2026-10-31): the room's
            # pooled limit is its seats when known, the busiest overlapping moment counted; group_load / shared_with /
            # shared_max are that moment's. seat_load / seat_max are the binding side's, the ones exports and the
            # preflight print.
            pool = occ.pool(all_loads, s.key) or occ.pool(all_loads, s.key, gating=False)
            group_load, limit, others, room, seats = pool if pool else (load, 0, [], "", 0)
            suspect = shared_max_suspect(limit, others, seats)
            seat_load, seat_max, pool_binds = occ.binding(all_loads, s.key)
            over_by = occ.over_by(all_loads, s.key)
            if suspect:  # a suspect pool does not gate, but the row keeps its "check the data" reading whole (10 / 4, +6)
                seat_load, seat_max, over_by = group_load, limit, max(0, group_load - limit)
            note = "" if pool_binds else capacity_reason(ds, sch, s, counts, occ)
            if suspect:
                note = (f"Shared max of {limit} looks wrong — check the data: it is cross-listed with "
                        f"{', '.join(others)} (same room, same time, room seats unknown) and their maxes add up to "
                        f"{limit} ({group_load} / {limit}).")
            elif pool_binds and over_by and seats:
                note = (f"Over the room's seats by {over_by} ({seat_load} / {seat_max}): {room} has {seats} "
                        f"seats, shared with {', '.join(pool_binds)} at the same time, counted together.")
            elif pool_binds and over_by:
                note = (f"Over the shared max by {over_by} ({seat_load} / {seat_max}): it is cross-listed with "
                        f"{', '.join(pool_binds)} (same room, same time, room seats unknown), counted together against "
                        "the sum of their maxes.")
            extra = []
            if why:  # PR 3: why the course is still above the band, in plain words
                extra.append(f"Uneven by {why.gap:.1f}: {why.sentence}")
            if s.key in flagged:  # PR 3 (decision 1): evenness ranked above these students' notes and Fridays
                extra.append(f"Balancing moved {len(flagged[s.key])} student(s) here: {', '.join(flagged[s.key])}.")
            # PR 4a.1 (GAP 2): a section in a room past its seats says so first, with its own overage after it
            # ("OVER ROOM: 50 / 45 in HBH 1202 (+5); also over the max 50 / 40 (+10)"), in place of the binding
            # side's note, which named the max when the max was the more-over side and never the room
            in_room = room_events.get(s.key, [])
            if in_room:
                note = over_room_why(max(in_room, key=lambda e: e.over_by), s.key, load, occ.own_max[s.key],
                                     occ.own_over_by(all_loads, s.key))
            if s.z_section:
                kept = counts.get(s.key, 0)
                extra[:0] = [Z_SECTION_NOTE] + ([f"Kept as placed: {kept} student{'s' if kept != 1 else ''}."]
                                               if kept else [])
            elif not build_may_fill(s, place_tba):
                extra.insert(0, TBA_NOT_FILLED_NOTE)
            note = " ".join([note, *extra]).strip()
            rows.append(
                {
                    "course": course,
                    "title": s.title,
                    "section": s.section,
                    "mini": s.mini,
                    "times": s.describe_times(),
                    "assigned": counts.get(s.key, 0),
                    "existing_enrolled": s.enrolled,
                    "total_load": load,
                    "group_load": group_load,
                    "shared_with": ", ".join(others),
                    "shared_max": (limit or None) if others else None,
                    "room_seats_unknown": bool(others) and not seats,
                    "check_data": suspect,
                    "seat_load": seat_load,
                    "seat_max": seat_max or None,
                    "target": round(targets[s.key], 1),
                    "fill_ratio": round(load / s.capacity, 2) if s.capacity else None,
                    "capacity": s.capacity or None,
                    "room_capacity": s.room_capacity or None,
                    "over_capacity": over_by > 0,
                    "over_by": over_by,
                    # the figure's two events (Builder's decision 4, 2026-11-05): seats past this section's OWN max,
                    # and the room event(s) it is in ("HBH 1002 · 94-704 A + 94-804 A"; "" for none), each room counted
                    # once in Summary.over_capacity_sections however many rows carry it
                    "own_over_by": occ.own_over_by(all_loads, s.key),
                    "room_event": "; ".join(e.label for e in room_events.get(s.key, [])),
                    "capacity_status": capacity_status(seat_load, seat_max, bool(in_room)),
                    "programs": programs.get(s.key, ""),
                    "capacity_note": note,
                    "course_spread": spread,
                    "balance_reason": why.code if why else "",
                }
            )
    return pd.DataFrame(rows)


def tracks_differ(ds: Dataset) -> bool:
    """True when some student's program code as uploaded (the track) was mapped to another program: the reports then
    carry a "track (as uploaded)" column so the office can see what the Master sheet said."""
    return any(s.track and s.track != s.program for s in ds.students.values())


def units_vs_target(units: int, freed: int, target: int | None) -> int | None:
    """Units against the core unit target (round 9): ONE formula, units + freed - target, where freed are the units of
    the courses the student is exempt from (an exemption counts toward the target). None without a target (0 or none
    on file). Browser twin: src/lib/units.ts unitsVsTarget (units.test.mjs runs both)."""
    return units + freed - target if target and target > 0 else None


def student_report(ds: Dataset, sch: Schedule, settings: Settings | None = None) -> pd.DataFrame:
    """One row per student. The `core_unit_target` / `units_vs_target` columns exist only when some program has a
    unit target (the curriculum map carries none); `track` only when a student's uploaded program code differs
    from the program it was mapped to."""
    settings = settings or Settings()
    unplaced: dict[str, list[str]] = {}
    for u in sch.unplaced:
        unplaced.setdefault(u.andrew_id, []).append(u.course)
    # round 10 (L1): each student's sections from one pass over the assignments (in their order, as
    # sch.student_sections gives them), not one pass per student: that made a large build's reports grow with the
    # square of its size and overrun the time the engine's budget leaves them
    keys: dict[str, list[str]] = {}
    for (aid, _course), key in sch.assignments.items():
        keys.setdefault(aid, []).append(key)
    show_track = tracks_differ(ds)
    rows = []
    for aid, st in sorted(ds.students.items()):
        prog = ds.programs.get(st.program)
        secs = [ds.sections[k] for k in keys.get(aid, [])]
        units = sum(s.units for s in secs)
        m1 = sum(s.units for s in secs if s.mini in ("1", "F"))
        m2 = sum(s.units for s in secs if s.mini in ("2", "F"))
        target = prog.core_unit_target if prog and prog.core_unit_target else None
        exempt = sorted(ds.exemptions.get(aid, set()))
        # review (2026-11-21): only an exemption that waives its course frees units (Dataset.freed_courses): a student
        # moved off it to another course of the cell, or whose pick decides the cell, still takes that requirement
        exempt_units = sum(
            (ds.sections_for(c)[0].units if ds.sections_for(c) else 0) for c in ds.freed_courses(aid)
        )
        long_days = 0
        for mini in ("1", "2"):
            spans: dict[str, list[int]] = {}
            for s in secs:
                if mini in s.minis():
                    for m in s.meetings:
                        for d in m.days:
                            lo_hi = spans.setdefault(d, [m.start, m.end])
                            lo_hi[0], lo_hi[1] = min(lo_hi[0], m.start), max(lo_hi[1], m.end)
            long_days += sum(1 for lo, hi in spans.values() if hi - lo > settings.max_day_span_minutes)
        rows.append(
            {
                "andrew_id": aid,
                "name": st.name or "",
                "program": st.program,
                **({"track": st.track or st.program} if show_track else {}),
                "scheduled_units": units,
                "core_unit_target": target,
                "units_vs_target": units_vs_target(units, exempt_units, target),
                "elective_units_open": prog.elective_units if prog else None,
                "exemptions": ", ".join(exempt),
                "freed_units_from_exemptions": exempt_units,
                "mini1_units": m1,
                "mini2_units": m2,
                "long_days": long_days,
                "unplaced_courses": ", ".join(unplaced.get(aid, [])),
                "soft_cost": round(_personal_cost(secs, settings), 1),
            }
        )
    df = pd.DataFrame(rows)
    if all(r["core_unit_target"] is None for r in rows):  # no unit targets on file: no empty columns pretending otherwise
        df = df.drop(columns=["core_unit_target", "units_vs_target"], errors="ignore")
    return df


@dataclass
class Summary:
    students: int
    assignments: int
    hard_conflicts: int  # Mon–Thu (and weekend) overlaps: never permitted
    unplaced: int
    # PR 3 (2026-11-10): the largest course gap from target (balance.course_gap, one decimal); `spread_measure` says
    # which meaning a saved run's figure has (balance.SPREAD_MEASURE), so History compares like with like
    max_section_spread: float
    # "Sections over the max" (Builder's decision 4, 2026-11-05): one count per physical event, over_max_events: each
    # section past its own Maximum Enrollment, plus each room past its seats with its sections held to their maxes,
    # counted once however many sections meet there (it counted every section of an over-full room before)
    over_capacity_sections: int
    students_with_long_days: int
    mean_mini_imbalance_units: float
    spread_measure: int = SPREAD_MEASURE

    def as_dict(self) -> dict:
        return self.__dict__.copy()


def summarize(ds: Dataset, sch: Schedule, settings: Settings | None = None) -> Summary:
    # one Occupancy and one load map for the section report and the over-the-max figure alike
    occ, loads = Occupancy(ds), section_loads(ds, sch)
    sec = section_report(ds, sch, occ, loads, place_tba=settings.place_tba if settings else True)
    stu = student_report(ds, sch, settings)
    scheduled = stu[stu["scheduled_units"] > 0] if len(stu) else stu  # a dataset with no students has no columns to index
    return Summary(
        students=len(ds.students),
        assignments=len(sch.assignments),
        hard_conflicts=len(hard_conflicts(ds, sch)),
        unplaced=len(sch.unplaced),
        max_section_spread=float(sec["course_spread"].max()) if len(sec) else 0.0,
        over_capacity_sections=occ.over_max_count(loads),
        students_with_long_days=int((stu["long_days"] > 0).sum()) if len(stu) else 0,
        mean_mini_imbalance_units=round(float((scheduled["mini1_units"] - scheduled["mini2_units"]).abs().mean()), 2)
        if len(scheduled)
        else 0.0,
    )
