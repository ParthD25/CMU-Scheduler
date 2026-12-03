"""The check after a build (2026-11-20; the owner, 2026-11-19 late: "the rule-based system does the work, then the AI
comes in at the end to validate and make minor changes so Erin has minimum modification").

The engine stays the scheduler. This module only READS a finished schedule, with the engine's own measures, and adds
no rule of its own:

* ``figures``: the numbers a small fix must improve (unplaced requests, Monday to Thursday clashes, how far courses
  sit past the balance band, seats past a room, seats past a section's own max, long days, Friday overlaps);
* ``facts``: what the rules could not settle, as short rows the app turns into the model's prompt (each list capped);
* ``score``: candidate changes (from the model, already checked by the app's hand-change gates) applied greedily, in
  the order given, to a working copy; one is kept only when no figure gets worse and at least one gets better.

The op ("check", webapi.op_check) never writes, never changes its input and never places anyone it was not given.
"""
from __future__ import annotations

from collections.abc import Mapping
from time import perf_counter

from . import validator
from .balance import BALANCE_BAND, course_gap, targets, uneven_reasons
from .engine import Settings, _State, _long_count, _rebalance
from .metrics import friday_overlaps, hard_conflicts, target_occupancy
from .models import DAY_NAMES, NEEDS_CHOICE, NEITHER_REASON, Dataset, Schedule, Section, build_may_fill
from .occupancy import Occupancy
from .overrides import reconcile_batch
from .preferences import wished_sections

EPS = 1e-9
# The order every figure is reported in (and compared in: all of them, none may get worse).
FIGURES = ("unplaced", "clashes", "uneven", "room_over", "max_over", "long_days", "friday")
# How many rows each list of facts holds at most when the request names no limit.
DEFAULT_LIMITS = {"unplaced": 40, "uneven": 16, "rooms": 12, "long_days": 20, "friday": 20, "questions": 12, "wishes": 12}
LIMIT_MAX = 200
OPTIONS_MAX = 3


def withdrawal_preview(ds: Dataset, sch: Schedule, settings: Settings, withdrawals: list[str],
                       programs: list[str], rebalance: bool) -> dict:
    """Compare a saved draft, its withdrawals and optional same-course moves without writing any of them."""
    covered = {aid for aid, student in ds.students.items() if not programs or student.program in programs}
    in_draft = covered | {aid for aid, _ in sch.assignments} | {row.andrew_id for row in sch.unplaced}
    requested = set(withdrawals)
    removed = requested & in_draft
    rows = {pair: key for pair, key in sch.assignments.items() if pair[0] not in removed}
    courses = {course for aid, course in sch.assignments if aid in removed}
    pending = [row for row in sch.unplaced if row.andrew_id not in removed]
    locked = {pair for pair in sch.locked if pair in rows}
    without = Schedule(rows, locked, pending)
    before = validator.section_loads(ds, sch)
    after_removal = validator.section_loads(ds, without)
    current, stopped = without, False
    if rebalance and courses:
        st = _State(ds, settings, Schedule(locked=set(locked), unplaced=pending),
                    load={key: s.enrolled for key, s in ds.sections.items()}, deadline=perf_counter() + 5)
        st.fixed = dict(st.load)
        st.wishes = wished_sections(ds) if settings.use_preferences else {}
        for (aid, course), key in rows.items():
            st.add(aid, ds.sections[key])
            if (aid, course) in locked or aid not in covered:
                st.fixed[key] += 1
        _rebalance(st, covered - removed, preview_courses=courses)
        current, stopped = st.schedule, st.stopped is not None
    after_rebalance = validator.section_loads(ds, current)
    occ = Occupancy(ds)
    return {
        "matched": sorted(removed), "unmatched": sorted(requested - removed),
        "removed_assignments": len(sch.assignments) - len(rows), "removed_requests": len(sch.unplaced) - len(pending),
        "moves": [{"andrew_id": aid, "course": course, "from": key, "to": current.assignments[(aid, course)]}
                  for (aid, course), key in sorted(rows.items()) if current.assignments[(aid, course)] != key],
        "sections": [{"key": key, "before": before[key], "after_removal": after_removal[key],
                      "after_rebalance": after_rebalance[key]}
                     for key, sec in sorted(ds.sections.items()) if sec.course in courses],
        "rooms_over": [len(occ.room_events(loads)) for loads in (before, after_removal, after_rebalance)],
        "stopped_early": stopped,
    }


def _weeks(sch: Schedule) -> dict[str, dict[str, str]]:
    """andrew_id -> course -> section key."""
    out: dict[str, dict[str, str]] = {}
    for (aid, course), key in sch.assignments.items():
        out.setdefault(aid, {})[course] = key
    return out


def _long_of(ds: Dataset, week: Mapping[str, str], settings: Settings) -> int:
    return _long_count([ds.sections[k] for k in week.values()], settings)


def _gaps(ds: Dataset, sch: Schedule, settings: Settings, tocc: Occupancy, loads: Mapping[str, int]) -> dict[str, float]:
    """course -> its gap from target (balance.course_gap) over the sections a build may fill, for courses of 2 or more."""
    out: dict[str, float] = {}
    for course, secs in ds.courses().items():
        secs = [s for s in secs if build_may_fill(s, settings.place_tba)]
        if len(secs) < 2:
            continue
        out[course] = course_gap(loads, targets(secs, loads, tocc), [s.key for s in secs])
    return out


def figures(ds: Dataset, sch: Schedule, settings: Settings, target_occ: Occupancy | None = None) -> dict:
    """The schedule's figures. `target_occ`: the seat rule the balance targets read (metrics.target_occupancy of the
    schedule the check started from, so every candidate is measured against the same targets)."""
    return _figures(ds, sch, settings, target_occ)[0]


def _figures(ds: Dataset, sch: Schedule, settings: Settings, target_occ: Occupancy | None = None) -> tuple[dict, dict, dict]:
    """(figures, course gaps, rooms past their seats by label)."""
    loads = validator.section_loads(ds, sch)
    occ = Occupancy(ds)
    tocc = target_occ or target_occupancy(ds, sch)
    gaps = _gaps(ds, sch, settings, tocc, loads)
    uneven = sum(max(0.0, g - BALANCE_BAND) for g in gaps.values())
    section_events, room_events = occ.over_max_events(loads)
    long_days = sum(_long_of(ds, week, settings) for week in _weeks(sch).values())
    out = {
        "unplaced": len(sch.unplaced),
        "clashes": len(hard_conflicts(ds, sch)),
        "uneven": round(uneven, 1),
        "room_over": sum(e.over_by for e in room_events),
        "max_over": sum(e.over_by for e in section_events),
        "long_days": long_days,
        "friday": len(friday_overlaps(ds, sch)),
    }
    return out, gaps, {e.label: e.over_by for e in room_events}


def _times(sec: Section) -> str:
    return sec.describe_times()


def _option(sec: Section, occ: Occupancy, loads: Mapping[str, int]) -> dict:
    left = occ.seats_left(dict(loads), sec.key)
    return {"key": sec.key, "times": _times(sec), "free": None if left is None else max(0, int(left))}


def _options(ds: Dataset, sch: Schedule, settings: Settings, occ: Occupancy, loads: Mapping[str, int], aid: str,
             course: str, week: Mapping[str, str], better=None) -> list[dict]:
    """Up to OPTIONS_MAX sections of `course` the student could take instead: a seat, no Monday to Thursday clash with
    the rest of the week, never a Z section, and a section the build may fill (the term's TBA answer). `better(key)`:
    a further test (the move must shorten a day, end a Friday overlap)."""
    current = week.get(course)
    rest = {c: k for c, k in week.items() if c != course}
    out: list[dict] = []
    for sec in ds.sections_for(course):
        if sec.key == current or not build_may_fill(sec, settings.place_tba):
            continue
        if not validator.has_seat(occ, loads, sec.key):
            continue
        if validator.clashing_keys(ds, sec, rest, course):
            continue
        if better is not None and not better(sec.key):
            continue
        out.append(_option(sec, occ, loads))
        if len(out) >= OPTIONS_MAX:
            break
    return out


def _long_detail(ds: Dataset, week: Mapping[str, str], settings: Settings) -> list[tuple[str, str, int]]:
    """(day name, mini, span minutes) for each long mini-day, as engine._long_count counts them."""
    out: list[tuple[str, str, int]] = []
    sections = [ds.sections[k] for k in week.values()]
    for mini in ("1", "2"):
        spans: dict[str, tuple[int, int]] = {}
        for sec in sections:
            if mini in sec.minis():
                for m in sec.meetings:
                    for day in m.days:
                        lo, hi = spans.get(day, (m.start, m.end))
                        spans[day] = (min(lo, m.start), max(hi, m.end))
        for day, (lo, hi) in spans.items():
            if hi - lo > settings.max_day_span_minutes:
                out.append((DAY_NAMES.get(day, day), mini, hi - lo))
    return out


def _cap(limits: Mapping, name: str) -> int:
    raw = limits.get(name, DEFAULT_LIMITS[name]) if isinstance(limits, Mapping) else DEFAULT_LIMITS[name]
    try:
        n = int(raw)
    except (TypeError, ValueError):
        n = DEFAULT_LIMITS[name]
    return max(0, min(LIMIT_MAX, n))


def _choice_gap(reason: str) -> bool:
    """Match a choice gap even after a Build page prepended its released-lock explanation."""
    markers = (NEEDS_CHOICE, NEITHER_REASON)
    return reason.startswith(markers) or any(f" and was not kept; {marker}" in reason for marker in markers)


def facts(ds: Dataset, sch: Schedule, settings: Settings, limits: Mapping | None = None) -> dict:
    """What the rules could not settle, each list capped by `limits` (DEFAULT_LIMITS), with each list's full count."""
    limits = limits or {}
    loads = validator.section_loads(ds, sch)
    occ = Occupancy(ds)
    tocc = target_occupancy(ds, sch)
    weeks = _weeks(sch)
    totals: dict[str, int] = {}

    # unplaced requests, with seats the student could take
    unplaced: list[dict] = []
    blocked = {(u.andrew_id, u.course) for u in sch.unplaced if _choice_gap(u.reason)}
    rows = [u for u in sch.unplaced if u.andrew_id in ds.students and (u.andrew_id, u.course) not in blocked]
    totals["unplaced"] = len(rows)
    for u in rows[:_cap(limits, "unplaced")]:
        week = weeks.get(u.andrew_id, {})
        held = validator.held_alternative(ds, u.andrew_id, u.course, week)
        exempt = validator.exempt(ds, u.andrew_id, u.course)
        options = [] if held or exempt else _options(ds, sch, settings, occ, loads, u.andrew_id, u.course, week)
        unplaced.append({"andrew_id": u.andrew_id, "course": u.course, "reason": u.reason, "options": options})

    # courses past the band, by the engine's own reasons
    reasons = uneven_reasons(ds, sch, occ, loads, target_occ=tocc, place_tba=settings.place_tba)
    uneven: list[dict] = []
    for course in sorted(reasons, key=lambda c: (-reasons[c].gap, c)):
        secs = [s for s in ds.sections_for(course) if build_may_fill(s, settings.place_tba)]
        t = targets(secs, loads, tocc)
        uneven.append({"course": course, "gap": round(reasons[course].gap, 1), "band": BALANCE_BAND,
                       "code": reasons[course].code,
                       "sections": [{"key": s.key, "load": loads[s.key], "target": round(t[s.key], 1)} for s in secs]})
    totals["uneven"] = len(uneven)
    uneven = uneven[:_cap(limits, "uneven")]

    # Give the reviewer an actual student and destination when the same course has an
    # under-target section with the same timetable. Aggregate counts alone cannot identify a student.
    for item in uneven:
        course = item["course"]
        excess = {r["key"] for r in item["sections"] if r["load"] > r["target"]}
        spare = [ds.sections[r["key"]] for r in item["sections"] if r["load"] < r["target"] and
                 occ.seats_left(loads, r["key"]) is not None and validator.has_seat(occ, loads, r["key"])]
        for (aid, held), key in sch.assignments.items():
            if held != course or key not in excess or (aid, held) in sch.locked:
                continue
            src = ds.sections[key]
            times = sorted((m.days, m.start, m.end) for m in src.meetings)
            # the same title too: two topics can share one course number (2026-11-25 review)
            dst = next((sec for sec in spare if times and sec.units == src.units and sec.mini == src.mini and
                        sec.title == src.title and
                        sorted((m.days, m.start, m.end) for m in sec.meetings) == times), None)
            if dst:
                item["move"] = {"andrew_id": aid, "from": key, "option": _option(dst, occ, loads)}
                break

    # rooms past their seats
    _sec_events, room_events = occ.over_max_events(loads)
    totals["rooms"] = len(room_events)
    rooms = [{"room": e.room, "when": _times(ds.sections[e.members[0]]), "seats": e.seats, "load": e.load,
              "sections": list(e.members)} for e in room_events[:_cap(limits, "rooms")]]

    def unlocked(aid: str, course: str) -> bool:
        return (aid, course) not in sch.locked

    # students with long days, and a section that shortens one
    long_rows: list[dict] = []
    long_total = 0
    cap_long = _cap(limits, "long_days")
    for aid in sorted(weeks):
        week = weeks[aid]
        detail = _long_detail(ds, week, settings)
        if not detail:
            continue
        long_total += 1
        if len(long_rows) >= cap_long:
            continue
        now = _long_of(ds, week, settings)
        options: list[dict] = []
        for course in week:
            if not unlocked(aid, course) or len(options) >= OPTIONS_MAX:
                continue

            def shorter(key: str, course: str = course, week: dict = week) -> bool:
                return _long_of(ds, {**week, course: key}, settings) < now

            for o in _options(ds, sch, settings, occ, loads, aid, course, week, shorter):
                if len(options) < OPTIONS_MAX:
                    options.append({**o, "course": course, "from": week[course]})
        day, mini, span = detail[0]
        long_rows.append({"andrew_id": aid, "day": day, "mini": mini, "span": span, "options": options})
    totals["long_days"] = long_total

    # Friday overlaps, and a section that ends one
    fri_all = friday_overlaps(ds, sch)
    totals["friday"] = len(fri_all)
    friday: list[dict] = []
    for aid, a, b in fri_all[:_cap(limits, "friday")]:
        week = weeks.get(aid, {})
        options = []
        for key, other in ((a, b), (b, a)):
            course = ds.sections[key].course
            if not unlocked(aid, course):
                continue

            def apart(k: str, other: str = other) -> bool:
                return not validator.friday_overlap(ds.sections[k], ds.sections[other])

            for o in _options(ds, sch, settings, occ, loads, aid, course, week, apart):
                if len(options) < OPTIONS_MAX:
                    options.append({**o, "course": course, "from": key})
        friday.append({"andrew_id": aid, "a": a, "b": b, "options": options})

    # questions only Erin answers: two courses of one either-or set, a placement in an exempt course
    questions: list[dict] = []
    for aid, held, keys in validator.second_alternative_pairs(ds, sch):
        questions.append({"andrew_id": aid, "kind": "second_course", "courses": list(held), "sections": list(keys)})
    for (aid, course), key in sorted(sch.assignments.items()):
        if aid in ds.students and validator.exempt(ds, aid, course):
            questions.append({"andrew_id": aid, "kind": "exempt", "courses": [course], "sections": [key]})
    totals["questions"] = len(questions)
    questions = questions[:_cap(limits, "questions")]

    # 2026-11-20 (the build plan 4): a preferred section the student is not in, only with the term's setting on. A wish,
    # never a rule: why the build kept the student elsewhere, and the section when a seat there is free now
    wishes: list[dict] = []
    if settings.use_preferences:
        for (aid, course), want in sorted(wished_sections(ds).items()):
            has = sch.assignments.get((aid, course))
            if has is None or has == want:
                continue
            sec = ds.sections[want]
            rest = {c: k for c, k in weeks.get(aid, {}).items() if c != course}
            if (aid, course) in sch.locked:
                why = "locked"
            elif not build_may_fill(sec, settings.place_tba):
                why = "not_filled"
            elif validator.clashing_keys(ds, sec, rest, course):
                why = "clash"
            elif not validator.has_seat(occ, loads, sec.key):
                why = "full"
            else:
                why = "even"
            options = [_option(sec, occ, loads)] if why == "even" else []
            wishes.append({"andrew_id": aid, "course": course, "wanted": want, "has": has, "why": why,
                           "options": options})
    totals["wishes"] = len(wishes)
    wishes = wishes[:_cap(limits, "wishes")]

    return {"unplaced": unplaced, "uneven": uneven, "rooms": rooms, "long_days": long_rows, "friday": friday,
            "questions": questions, "wishes": wishes, "totals": totals}


class CandidateError(ValueError):
    """A candidate names a student, course or section the schedule cannot take as given."""


def _apply(ds: Dataset, sch: Schedule, changes: list, place_tba: bool = True,
           confirmed_drops: frozenset[str] = frozenset()) -> Schedule:
    """A copy of `sch` with the changes made; raises CandidateError for a change it cannot make. Round 9 (review,
    2026-11-23): made as the save makes them (assistant-plan.ts applyAssistantActions: a place is locked), then each
    changed student's rows read again as the save reads them (overrides.reconcile_batch, TS twin advisor-scope.ts
    reconcileBatch: a row the change made false goes), so the score counts the rows the save keeps."""
    out = Schedule(dict(sch.assignments), set(sch.locked), list(sch.unplaced))
    for ch in changes:
        if not isinstance(ch, Mapping):
            raise CandidateError("a change must be an object")
        aid, course, to = ch.get("andrew_id"), ch.get("course"), ch.get("to")
        if not all(isinstance(x, str) for x in (aid, course, to)):
            raise CandidateError("a change needs andrew_id, course and to")
        if aid not in ds.students or to not in ds.sections or ds.sections[to].course != course:
            raise CandidateError("unknown student or section")
        pair = (aid, course)
        if pair in out.locked:
            raise CandidateError("locked")
        if pair in out.assignments:
            out.assignments[pair] = to
            continue
        waiting = [u for u in out.unplaced if u.andrew_id == aid and u.course == course]
        if not waiting:
            raise CandidateError("the student has no such request")
        out.unplaced = [u for u in out.unplaced if not (u.andrew_id == aid and u.course == course)]
        out.assignments[pair] = to
        out.locked.add(pair)
    reconcile_batch(ds, sch, out, place_tba, confirmed_drops)
    return out


def score(ds: Dataset, sch: Schedule, settings: Settings, candidates: list,
          confirmed_drops: frozenset[str] = frozenset()) -> dict:
    """Each candidate applied greedily, in order, to a working copy: kept only when every figure is no higher than now
    and at least one is lower. `before` / `after` are the figures around each kept candidate; `gaps` the courses whose
    gap it changed ({course, before, after}, rounded to 0.1), `rooms` the rooms it brought back within their seats (by
    the room's label, "HBH 1002 · 95-703 A")."""
    tocc = target_occupancy(ds, sch)
    base, base_gaps, base_rooms = _figures(ds, sch, settings, tocc)
    current, now, gaps_now, rooms_now = sch, base, base_gaps, base_rooms
    accepted: list[dict] = []
    rejected: list[dict] = []
    for i, cand in enumerate(candidates):
        cid = cand.get("id") if isinstance(cand, Mapping) and isinstance(cand.get("id"), str) else str(i)
        changes = cand.get("changes") if isinstance(cand, Mapping) else None
        if not isinstance(changes, list) or not changes:
            rejected.append({"id": cid, "worse": ["invalid"]})
            continue
        try:
            trial = _apply(ds, current, changes, settings.place_tba, confirmed_drops)
        except CandidateError:
            rejected.append({"id": cid, "worse": ["invalid"]})
            continue
        after, gaps, rooms = _figures(ds, trial, settings, tocc)
        worse = [f for f in FIGURES if after[f] > now[f] + EPS]
        better = any(after[f] < now[f] - EPS for f in FIGURES)
        if worse or not better:
            rejected.append({"id": cid, "worse": worse or ["none_better"]})
            continue
        changed = [{"course": c, "before": round(gaps_now.get(c, 0.0), 1), "after": round(g, 1)}
                   for c, g in sorted(gaps.items()) if abs(g - gaps_now.get(c, 0.0)) > EPS]
        fixed = [label for label in rooms_now if label not in rooms]
        accepted.append({"id": cid, "before": now, "after": after, "gaps": changed, "rooms": fixed,
                         "max_section_spread": round(max(gaps.values(), default=0.0), 1)})
        current, now, gaps_now, rooms_now = trial, after, gaps, rooms
    return {"base": base, "accepted": accepted, "rejected": rejected}
